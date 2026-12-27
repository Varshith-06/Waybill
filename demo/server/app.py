"""The demo server: a WebSocket in front of a real Waybill kernel.

One run is one kernel process (engine.py) in a folder of its own. "Stop" is a
SIGKILL to that whole process group. What is left is what Waybill had already
written down, plus any courier still carrying a call. The page is handed a
signed copy of it, so a run can be resumed later, on another machine, or after
the tab was closed.

An API key is held in memory for the length of a run and passed to the kernel
in its environment. It is never written to disk, logged, or put in the copy.
"""

from __future__ import annotations

import asyncio
import base64
import gzip
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

import offline

HERE = Path(__file__).resolve().parent
ROOT = Path(tempfile.gettempdir()) / "waybill-demo"
SECRET = os.environ.get("DEMO_SECRET", "").encode() or secrets.token_bytes(32)

MAX_PROMPT = 600
MAX_COPY = 3_000_000  # bytes of a returned copy, as sent
MAX_RUNS = int(os.environ.get("DEMO_MAX_RUNS", "6"))  # kernels at once on this instance
LIFE = 280.0  # a hosted connection is cut at 300 s; hand over before that
KEEP = 15 * 60.0  # how long a dead run's folder stays, in seconds
BUDGET_USD = 0.50

OPENAI_URL = "https://api.openai.com/v1/chat/completions"

# USD per million tokens (input, output), read from each provider's docs on
# 27 Dec 2026. Gemini's is the price from 1 Jan 2027.
PROVIDERS: dict[str, dict[str, Any]] = {
    "groq": {"provider": "openai", "base_url": "https://api.groq.com/openai/v1",
             "model": "openai/gpt-oss-120b", "cost_per_mtok": [0.33, 0.71],
             "params": {"max_tokens": 4096}},
    "gemini": {"provider": "openai",
               "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
               "model": "gemini-3.8-flash", "cost_per_mtok": [1.50, 7.50],
               "params": {"max_tokens": 4096}},
    "anthropic": {"provider": "anthropic", "model": "claude-haiku-5-5",
                  "cost_per_mtok": [0.10, 0.50], "params": {"max_tokens": 4096}},
    "openai": {"provider": "openai", "base_url": "{local}/openai/v1",
               "model": "gpt-6-luna", "cost_per_mtok": [0.10, 0.50],
               "params": {"max_tokens": 4096}},
    "openrouter": {"provider": "openai", "base_url": "https://openrouter.ai/api/v1",
                   "model": "openai/gpt-oss-120b", "cost_per_mtok": [0.33, 0.71],
                   "params": {"max_tokens": 4096}},
}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
_runs: set[str] = set()
_live: dict[str, "Session"] = {}  # who holds each run right now


class Local(BaseHTTPRequestHandler):
    """Loopback only: the offline model, and an adapter for OpenAI.

    It lives in this process, not the kernel's, so like any real provider it
    does not notice when the kernel is killed.
    """

    def log_message(self, *args: Any) -> None:
        pass

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path.startswith("/openai/"):
            status, raw = self._openai(body)
        else:
            said = {m["role"]: m["content"] for m in body.get("messages", [])}
            time.sleep(offline.think_time(said.get("system", ""), said.get("user", "")))
            status, raw = 200, json.dumps(offline.completion(body)).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _openai(self, body: dict[str, Any]) -> tuple[int, bytes]:
        # OpenAI's current models refuse max_tokens, which Waybill sends.
        body["max_completion_tokens"] = body.pop("max_tokens", 4096)
        req = urllib.request.Request(
            OPENAI_URL, data=json.dumps(body).encode(), method="POST",
            headers={"Content-Type": "application/json",
                     "Authorization": self.headers.get("Authorization", "")})
        try:
            with urllib.request.urlopen(req, timeout=110) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read()
        except urllib.error.URLError as exc:
            return 502, json.dumps({"error": str(exc.reason)}).encode()


_local = ThreadingHTTPServer(("127.0.0.1", 0), Local)
_local.daemon_threads = True
threading.Thread(target=_local.serve_forever, daemon=True).start()
LOCAL = f"http://127.0.0.1:{_local.server_address[1]}"


def sign(*parts: bytes) -> str:
    mac = hmac.new(SECRET, digestmod=hashlib.sha256)
    for part in parts:
        mac.update(len(part).to_bytes(8, "big") + part)
    return mac.hexdigest()


def models_for(provider: str, model: str | None) -> dict[str, Any]:
    if provider == "offline":
        cand: dict[str, Any] = {
            "provider": "openai", "base_url": f"{LOCAL}/offline/v1",
            "api_key_env": None, "model": offline.MODEL}
    else:
        cand = {**PROVIDERS[provider], "api_key_env": "WAYBILL_DEMO_KEY",
                "timeout": 100, "rate_limit_retries": 2}
        if "base_url" in cand:
            cand["base_url"] = cand["base_url"].format(local=LOCAL)
        if model and model != cand["model"]:
            cand["model"] = model
            cand["cost_per_mtok"] = [0, 0]  # a price nobody told us is not guessed
    return {"classes": {"fast": [cand]}}


def pack(folder: Path) -> bytes:
    """Everything Waybill had written down, as one compressed blob."""
    files: dict[str, str] = {}
    for name in ("runtime.db", "couriers.db"):
        if not (folder / name).exists():
            continue
        copy = folder / f"{name}.copy"
        copy.unlink(missing_ok=True)
        src, dst = sqlite3.connect(folder / name, timeout=10), sqlite3.connect(copy)
        try:
            src.backup(dst)
        finally:
            src.close()
            dst.close()
        files[name] = base64.b64encode(copy.read_bytes()).decode()
        copy.unlink(missing_ok=True)
    work = folder / "work"
    if work.exists():
        for path in work.rglob("*"):
            if path.is_file():
                rel = path.relative_to(folder).as_posix()
                files[rel] = base64.b64encode(path.read_bytes()).decode()
    return gzip.compress(json.dumps(files).encode(), 6)


def unpack(blob: bytes, folder: Path) -> None:
    """Only ever called on a blob this server signed."""
    files = json.loads(gzip.decompress(blob))
    for rel, data in files.items():
        path = (folder / rel).resolve()
        if folder.resolve() not in path.parents:
            raise ValueError("path outside the run")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(base64.b64decode(data))


def sweep() -> None:
    if not ROOT.exists():
        return
    for folder in ROOT.iterdir():
        try:
            if folder.name not in _runs and time.time() - folder.stat().st_mtime > KEEP:
                shutil.rmtree(folder, ignore_errors=True)
        except OSError:
            continue


class Refused(Exception):
    """Something the visitor should be told, in words meant for them."""


class Session:
    def __init__(self, ws: WebSocket) -> None:
        self.ws = ws
        self.sid = ""
        self.folder = ROOT
        self.proc: asyncio.subprocess.Process | None = None
        self.pump: asyncio.Task | None = None
        self.settling: asyncio.Task | None = None
        self.agents: dict[int, int] = {}  # waybill pid -> os pid
        self.finished = False
        self.killed = False
        self.opened = time.monotonic()
        self._sending = asyncio.Lock()

    async def send(self, kind: str, **data: Any) -> None:
        async with self._sending:
            await self.ws.send_text(json.dumps({"type": kind, **data}))

    # -- starting -----------------------------------------------------------

    def _checked(self, msg: dict[str, Any]) -> tuple[str, str, str | None]:
        provider = msg.get("provider") or "offline"
        if provider != "offline" and provider not in PROVIDERS:
            raise Refused("That model provider isn't available here.")
        key = str(msg.get("key") or "").strip()
        if provider != "offline" and not re.fullmatch(r"[\x21-\x7e]{8,400}", key):
            raise Refused("That doesn't look like an API key. Check it and try again.")
        model = str(msg.get("model") or "").strip() or None
        if model and not re.fullmatch(r"[\w./:@-]{1,100}", model):
            raise Refused("That model name has characters a model name can't have.")
        return provider, key, model

    @staticmethod
    def _prompt(msg: dict[str, Any]) -> str:
        return str(msg.get("prompt") or "").strip()[:MAX_PROMPT]

    def _begun(self) -> bool:
        """Did the kernel live long enough to write down its first agent?"""
        if not (self.folder / "runtime.db").exists():
            return False
        db = sqlite3.connect(self.folder / "runtime.db", timeout=5)
        try:
            return db.execute("SELECT 1 FROM processes LIMIT 1").fetchone() is not None
        except sqlite3.OperationalError:  # killed before it had made the table
            return False
        finally:
            db.close()

    async def start(self, msg: dict[str, Any]) -> None:
        self._idle()
        prompt = self._prompt(msg)
        if not prompt:
            raise Refused("Type a prompt first.")
        provider, key, model = self._checked(msg)
        self.sid = secrets.token_hex(12)
        self.folder = ROOT / self.sid
        self.folder.mkdir(parents=True)
        await self._launch(prompt, provider, key, model, recover=False)

    async def resume(self, msg: dict[str, Any]) -> None:
        self._idle()
        provider, key, model = self._checked(msg)
        sid = str(msg.get("sid") or "")
        if not re.fullmatch(r"[0-9a-f]{24}", sid) or not hmac.compare_digest(
                str(msg.get("token") or ""), sign(b"sid", sid.encode())):
            raise Refused("This run can't be verified, so it can't be resumed.")
        other = _live.get(sid)
        if other is not None and other is not self:
            # Same visitor, new line: the token proves it. Usually the old one
            # dropped and this server has not noticed yet. Two kernels must
            # never share a folder, so the old one goes first.
            await other.close()
        if self.settling is not None:
            self.settling.cancel()
            self.settling = None
        self.sid, self.folder = sid, ROOT / sid
        prompt = self._prompt(msg)
        if not (self.folder / "runtime.db").exists() and (msg.get("copy") or not prompt):
            await self._restore(msg)
        self.folder.mkdir(parents=True, exist_ok=True)
        # Stopped before anything was written down: there is nothing to recover,
        # so the same prompt starts from the top.
        recover = await asyncio.to_thread(self._begun)
        if not recover and not prompt:
            raise Refused("The saved copy of this run is missing, so it can't be resumed.")
        await self._launch(prompt, provider, key, model, recover=recover)

    async def _restore(self, msg: dict[str, Any]) -> None:
        copy = str(msg.get("copy") or "")
        if not copy or len(copy) > MAX_COPY:
            raise Refused("The saved copy of this run is missing, so it can't be resumed.")
        blob = base64.b64decode(copy)
        if not hmac.compare_digest(
                str(msg.get("seal") or ""), sign(b"copy", self.sid.encode(), blob)):
            raise Refused("The saved copy of this run was changed, so it can't be resumed.")
        self.folder.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(unpack, blob, self.folder)
        await self.send("restored", bytes=len(blob))

    def _idle(self) -> None:
        if self.proc is not None and self.proc.returncode is None:
            raise Refused("A run is already going.")
        if len(_runs - {self.sid}) >= MAX_RUNS:
            raise Refused("The server is busy with other visitors. Try again in a minute.")

    async def _launch(self, prompt: str, provider: str, key: str, model: str | None,
                      recover: bool) -> None:
        self.finished = self.killed = False
        self.agents.clear()
        _runs.add(self.sid)
        _live[self.sid] = self
        env = {k: v for k, v in os.environ.items() if k != "DEMO_SECRET"}
        env["PYTHONPATH"] = os.pathsep.join(p for p in sys.path if p)
        env["PYTHONUNBUFFERED"] = "1"
        if key:
            env["WAYBILL_DEMO_KEY"] = key
        group = {} if os.name == "nt" else {"start_new_session": True}
        self.proc = await asyncio.create_subprocess_exec(
            sys.executable, "-X", "utf8", str(HERE / "engine.py"),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, env=env, cwd=str(HERE), limit=2**20, **group)
        job = {"dir": str(self.folder), "recover": recover, "prompt": prompt,
               "models": models_for(provider, model),
               "budget_usd": BUDGET_USD if provider != "offline" else None}
        self.proc.stdin.write((json.dumps(job) + "\n").encode())
        await self.proc.stdin.drain()
        await self.send("session", sid=self.sid, token=sign(b"sid", self.sid.encode()),
                        kernel=self.proc.pid, recovered=recover, provider=provider)
        self.pump = asyncio.create_task(self._pump(self.proc))

    # -- running ------------------------------------------------------------

    async def _pump(self, proc: asyncio.subprocess.Process) -> None:
        tail = asyncio.create_task(proc.stderr.read())
        started = time.monotonic()
        batch: list[dict[str, Any]] = []
        saved, fresh = time.monotonic(), False
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            try:
                event = json.loads(line)
            except ValueError:
                continue
            event["t"] = round(time.monotonic() - started, 3)
            if event["k"] == "os":
                self.agents[event["pid"]] = event["os_pid"]
            elif event["k"] == "proc" and event["state"] in ("Finished", "Failed"):
                self.agents.pop(event["pid"], None)
            elif event["k"] == "done":
                self.finished = True
            elif event["k"] == "journal" and event["op"] == "request_model":
                fresh = True
            batch.append(event)
            # Whatever else is already waiting goes in the same message.
            if len(batch) < 40 and b"\n" in getattr(proc.stdout, "_buffer", b""):
                continue
            await self.send("trace", events=batch)
            batch = []
            # A paid answer goes into the visitor's copy at once. If they come
            # back on another server, only calls still in the air are re-asked.
            since = time.monotonic() - saved
            if not self.finished and (since > 5 or (fresh and since > 0.25)):
                saved, fresh = time.monotonic(), False
                await self._copy()
        if batch:
            await self.send("trace", events=batch)
        code = await proc.wait()
        if self.finished:
            _runs.discard(self.sid)
            await self.send("finished", code=code)
        elif not self.killed:
            _runs.discard(self.sid)
            detail = (await tail).decode("utf-8", "replace").strip()[-300:]
            await self.send("error", message="The kernel stopped by itself.", detail=detail)
        else:
            tail.cancel()

    async def crash(self, why: str = "stop") -> None:
        """kill -9: the kernel and every agent, all at once."""
        proc = self.proc
        if proc is None or proc.returncode is not None or self.finished:
            return
        agents = dict(self.agents)
        self.killed = True
        try:
            if os.name == "nt":
                proc.kill()
            else:
                os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        code = await proc.wait()
        if self.pump is not None:
            await asyncio.wait({self.pump}, timeout=2)
        await self.send("crashed", why=why, code=code, kernel=proc.pid,
                        agents=[{"pid": p, "os_pid": o} for p, o in sorted(agents.items())])
        self.settling = asyncio.create_task(self._settle())

    async def _settle(self) -> None:
        """Couriers outlive the crash. Watch them home, then hand over the copy."""
        await self._copy()
        known: dict[str, str] = {}
        until = time.monotonic() + 110
        while time.monotonic() < until:
            rows = await asyncio.to_thread(self._couriers)
            for key, state, pid in rows:
                if known.get(key) not in (None, state) or (
                        known.get(key) is None and state == "running"):
                    await self.send("courier", key=key, state=state, os_pid=pid)
                known[key] = state
            if not any(state in ("running", "dispatched") for _, state, _ in rows):
                break
            await asyncio.sleep(0.08)
        await self._copy(final=True)
        _runs.discard(self.sid)

    def _couriers(self) -> list[tuple[str, str, int]]:
        try:
            db = sqlite3.connect(self.folder / "couriers.db", timeout=5)
            try:
                return db.execute("SELECT key, state, pid FROM calls").fetchall()
            finally:
                db.close()
        except sqlite3.Error:
            return []

    async def _copy(self, final: bool = False) -> None:
        try:
            blob = await asyncio.to_thread(pack, self.folder)
        except (OSError, sqlite3.Error):
            return
        await self.send("copy", copy=base64.b64encode(blob).decode(), final=final,
                        seal=sign(b"copy", self.sid.encode(), blob), bytes=len(blob))

    def approve(self, msg: dict[str, Any]) -> None:
        if self.proc is not None and self.proc.returncode is None:
            line = json.dumps({"cmd": "approve", "pid": int(msg["pid"]),
                               "role": str(msg["role"])[:100]})
            self.proc.stdin.write((line + "\n").encode())

    async def close(self) -> None:
        """The visitor left, or time is up. The kernel must not outlive them."""
        if self.proc is not None and self.proc.returncode is None:
            self.killed = True
            try:
                if os.name == "nt":
                    self.proc.kill()
                else:
                    os.killpg(self.proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await self.proc.wait()
        for task in (self.pump, self.settling):
            if task is not None:
                task.cancel()
        if _live.get(self.sid) is self:
            del _live[self.sid]
            _runs.discard(self.sid)


def same_site(ws: WebSocket) -> bool:
    origin = ws.headers.get("origin")
    if origin is None:
        return True  # not a browser, so not another site's page
    host = ws.headers.get("x-forwarded-host") or ws.headers.get("host") or ""
    name = origin.split("://", 1)[-1]
    return name == host or name.split(":")[0] in ("localhost", "127.0.0.1")


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "running": len(_runs), "providers": {
        name: spec["model"] for name, spec in PROVIDERS.items()}}


@app.websocket("/api/ws")
async def run(ws: WebSocket) -> None:
    if not same_site(ws):
        await ws.close(code=4403)
        return
    await ws.accept()
    sweep()
    session = Session(ws)
    try:
        while True:
            left = LIFE - (time.monotonic() - session.opened)
            try:
                msg = json.loads(await asyncio.wait_for(ws.receive_text(), max(left, 0.1)))
            except asyncio.TimeoutError:
                # The host is about to cut the line. That is a crash like any
                # other: stop, hand over the copy, and let the page resume.
                await session.crash(why="time")
                if session.settling is not None:
                    await asyncio.wait({session.settling}, timeout=12)
                await ws.close(code=4000)
                break
            try:
                match msg.get("type"):
                    case "start":
                        await session.start(msg)
                    case "resume":
                        await session.resume(msg)
                    case "crash":
                        await session.crash()
                    case "approve":
                        session.approve(msg)
            except Refused as exc:
                await session.send("refused", message=str(exc))
    except (WebSocketDisconnect, RuntimeError):
        pass
    except (ValueError, KeyError, TypeError):
        await ws.close(code=4400)
    finally:
        await session.close()
