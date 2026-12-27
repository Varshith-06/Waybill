"""Kill runs at random moments and check that every one still finishes right.

    python demo/tests/crash_fuzz.py ws://127.0.0.1:8791/api/ws [runs] [seed]

Each run is crashed one to three times. Half of the resumes come on a new
connection with only the signed copy, as if from another machine. A run passes
if it finishes, its answer is the one an uninterrupted run gives, and no model
call was sent twice.
"""

from __future__ import annotations

import asyncio
import json
import random
import sys
from collections import Counter

import websockets

PROMPT = "Should a small startup pick Postgres or SQLite?"


class Run:
    def __init__(self, url: str, n: int, seed: int, crashes: int) -> None:
        self.url, self.n = url, n
        self.rng = random.Random(seed * 1000 + n)
        self.crashes = crashes
        self.sent: Counter = Counter()
        self.answered: set = set()
        self.replays = self.adopted = 0
        self.flags: list[str] = []
        self.sid = self.token = self.copy = self.seal = None
        self.done: dict | None = None
        self.notes: list[str] = []

    def take(self, msg: dict) -> None:
        kind = msg["type"]
        if kind == "session":
            self.sid, self.token = msg["sid"], msg["token"]
        elif kind == "copy":
            self.copy, self.seal = msg["copy"], msg["seal"]
        elif kind in ("error", "refused"):
            self.notes.append(f"{kind}: {msg['message']} {msg.get('detail', '')}")
        elif kind == "trace":
            for e in msg["events"]:
                if e["k"] in ("journal", "replay") and e["op"] == "request_model":
                    self.answered.add((e["pid"], e["req"]))
                if e["k"] == "courier":
                    self.sent[(e["pid"], e["req"])] += 1
                elif e["k"] == "replay":
                    self.replays += 1
                elif e["k"] == "adopt":
                    self.adopted += 1
                elif e["k"] == "log" and e["kind"] in ("ambiguous", "deadlock", "denied"):
                    self.flags.append(e["message"])
                elif e["k"] == "done":
                    self.done = e

    async def until(self, ws, *kinds: str, limit: float = 60) -> str:
        async with asyncio.timeout(limit):
            while True:
                msg = json.loads(await ws.recv())
                self.take(msg)
                if msg["type"] in ("error", "refused"):
                    raise RuntimeError("stopped")
                if msg["type"] in kinds and (msg["type"] != "copy" or msg.get("final")):
                    return msg["type"]

    async def go(self) -> "Run":
        ws = await websockets.connect(self.url, max_size=None, open_timeout=30)
        try:
            await ws.send(json.dumps({"type": "start", "prompt": PROMPT}))
            for _ in range(self.crashes):
                try:
                    if await self.until(ws, "finished", limit=self.rng.uniform(0.2, 9)):
                        return self
                except TimeoutError:
                    pass
                await ws.send(json.dumps({"type": "crash"}))
                if await self.until(ws, "crashed", "finished") == "finished":
                    return self
                back = {"type": "resume", "sid": self.sid, "token": self.token, "prompt": PROMPT}
                if self.rng.random() < 0.5:  # elsewhere, later, with only the copy
                    await self.until(ws, "copy")
                    await ws.close()
                    ws = await websockets.connect(self.url, max_size=None, open_timeout=30)
                    back |= {"copy": self.copy, "seal": self.seal}
                await ws.send(json.dumps(back))
            await self.until(ws, "finished")
        except Exception as exc:
            self.notes.append(f"{type(exc).__name__}: {exc}")
        finally:
            await ws.close()
        return self


async def main() -> int:
    url = sys.argv[1]
    runs = int(sys.argv[2]) if len(sys.argv) > 2 else 12
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    clean = await Run(url, 0, seed, 0).go()
    want = clean.done and clean.done["answer"]
    print("clean run:", "ok" if want else clean.notes, f"{len(clean.answered)} answers", flush=True)
    gate = asyncio.Semaphore(5)

    async def one(n: int) -> Run:
        async with gate:
            return await Run(url, n, seed, 1 + n % 3).go()

    bad = 0
    for next_run in asyncio.as_completed([one(n) for n in range(1, runs + 1)]):
        r = await next_run
        twice = {k: v for k, v in r.sent.items() if v > 1}
        ok = bool(r.done) and r.done["answer"] == want and not twice and not r.notes
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} run {r.n:<3} crashes={r.crashes} "
              f"answers={len(r.answered)} replayed={r.replays} adopted={r.adopted}"
              + (f" twice={twice}" if twice else "") + (f" flags={r.flags}" if r.flags else "")
              + (f" notes={r.notes}" if r.notes else "")
              + ("" if r.done and r.done["answer"] else f" done={str(r.done)[:300]}"),
              flush=True)
    print(f"{runs - bad} of {runs} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
