"""Teams wired the way real models wire them, not the way the script does.

    python demo/tests/odd_teams.py [crashes per team] [seed] [team ...]

The offline model always builds the same tidy team. A real one picks its own
event names, forgets to announce things, or waits for an event that has already
been. This runs the real server against a stand-in provider that does all of
that, uninterrupted and then stopped and resumed. A run passes if it finishes
with the answer and the provider never saw the same request twice.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import random
import re
import sys
import threading
import time
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import uvicorn
import websockets

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import app as demo  # noqa: E402

ANSWER = "Eggs, oats and fruit."
LAST = "last"  # stop while the last agent is about to announce that it is done
asked: Counter = Counter()  # what reached the provider


def spawn(role, publishes=(), subscribes=(), job=""):
    return {"action": "spawn", "role": role, "goal": f"{job} [team {{team}}]", "tools": ["filesystem"],
            "publishes": list(publishes), "subscribes": list(subscribes)}


def wait(*events):
    return {"action": "wait", **({"events": list(events)} if events else {})}


def write(path, text):
    return {"action": "tool", "capability": "filesystem", "op": "write", "params": {"path": path, "content": text}}


def say(event):
    return {"action": "publish", "event": event, "payload": {"by": "the team"}}


DONE = {"action": "done", "result": "All set."}
NOTES = [write("notes.md", "Protein first."), say("NotesReady"), DONE]
CHEF = [write("answer.md", ANSWER), say("AnswerReady"), DONE]

# What each agent says, in order. Seconds are how long each reply takes.
TEAMS = {
    # The run a visitor reported: the lead waits for the last event by name.
    "by-name": {"Planner": [spawn("Chef", ["AnswerReady"], ["NotesReady"]), spawn("Scout", ["NotesReady"]), wait("AnswerReady"), DONE],
                "Scout": NOTES, "Chef": CHEF},
    # Announced before anyone was listening.
    "too-late": {"Planner": [spawn("Scout", ["NotesReady"]), wait(), spawn("Chef", ["AnswerReady"], ["NotesReady"]), wait(), wait("AnswerReady"), DONE],
                 "Scout": NOTES, "Chef": CHEF},
    # The work is done, but the agent never says so.
    "silent": {"Planner": [spawn("Chef", ["AnswerReady"]), wait("AnswerReady"), DONE],
               "Chef": [write("answer.md", ANSWER), DONE]},
    # Names that do not match.
    "typo": {"Planner": [spawn("Chef", ["AnswerReady"], ["NotesDone"]), spawn("Scout", ["NotesReady"]), wait("FinalAnswer"), DONE],
             "Scout": NOTES, "Chef": CHEF},
    # Two agents, each waiting for the other.
    "circle": {"Planner": [spawn("Chef", ["AnswerReady"], ["NotesReady"]), spawn("Scout", ["NotesReady"], ["AnswerReady"]), wait(), DONE],
               "Scout": NOTES, "Chef": CHEF},
}


class Provider(BaseHTTPRequestHandler):
    """Answers from the request alone, like the offline model, so a resumed run gets the same replies."""

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        said = {m["role"]: m["content"] for m in body["messages"]}
        role = re.search(r"^You are (.*?), one agent in", said["system"])[1]
        tag = re.search(r"\[team (\S+?)\]", said["system"])[1]
        asked[tag, role, said["user"]] += 1
        lines = TEAMS[tag.split("#")[0]][role]
        # One observation is added for every step taken, and one line of context comes first.
        seen = sum(line.startswith("- ") for line in said["user"].splitlines())
        seen -= "Context from whoever created you" in said["user"]
        seen -= "The events you were waiting for arrived" in said["user"]
        time.sleep(0.25 + (hash_of(said["user"]) % 100) / 250)
        text = json.dumps(lines[min(seen, len(lines) - 1)]).replace("{team}", tag)
        raw = json.dumps({"choices": [{"message": {"role": "assistant", "content": text}}],
                          "usage": {"prompt_tokens": 100, "completion_tokens": 20}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def hash_of(text: str) -> int:
    return sum(i * ord(c) for i, c in enumerate(text[-200:], 1))


async def play(url: str, tag: str, stops: list) -> tuple[bool, str]:
    notes: list[str] = []
    done = sid = token = None
    model = {"provider": "groq", "key": "not-a-real-key"}
    prompt = f"make me breakfast [team {tag}]"

    async def until(ws, *kinds, limit):
        nonlocal done, sid, token
        async with asyncio.timeout(limit):
            while True:
                msg = json.loads(await ws.recv())
                if msg["type"] == "session":
                    sid, token = msg["sid"], msg["token"]
                for e in msg.get("events", []) if msg["type"] == "trace" else []:
                    if e["k"] == "tool" and e["path"] == "answer.md" and "last" in kinds:
                        return "last"
                    if e["k"] == "log" and e["kind"] == "deadlock":
                        notes.append(e["message"])
                    elif e["k"] == "done":
                        done = e
                if msg["type"] in ("error", "refused"):
                    raise RuntimeError(f"{msg['message']} {msg.get('detail', '')}")
                if msg["type"] in kinds:
                    return msg["type"]

    try:
        async with websockets.connect(url, max_size=None) as ws:
            await ws.send(json.dumps({"type": "start", "prompt": prompt, **model}))
            for stop in stops:
                try:
                    if await until(ws, "finished", *[LAST] * (stop == LAST), limit=20 if stop == LAST else stop) == "finished":
                        break
                    await asyncio.sleep(0.15)  # its next request is on its way
                except TimeoutError:
                    pass
                await ws.send(json.dumps({"type": "crash"}))
                if await until(ws, "crashed", "finished", limit=20) == "finished":
                    break
                if stop == LAST:
                    await asyncio.sleep(1)  # the reply comes home while everything is dead
                await ws.send(json.dumps({"type": "resume", "sid": sid, "token": token, "prompt": prompt, **model}))
            else:
                await until(ws, "finished", limit=45)
    except (TimeoutError, RuntimeError, websockets.WebSocketException) as exc:
        notes.append(f"{type(exc).__name__}: {exc}")
    twice = sum(n > 1 for (who, *_), n in asked.items() if who == tag)
    ok = bool(done) and done["state"] == "Finished" and done["answer"] == ANSWER and not twice
    why = "" if ok else f" | {done and (done['state'], done['reason'], done['answer'])} twice={twice} {notes}"
    return ok, why


async def main() -> int:
    crashes = int(sys.argv[1]) if len(sys.argv) > 1 else 4
    rng = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 1)
    provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    threading.Thread(target=provider.serve_forever, daemon=True).start()
    demo.PROVIDERS["groq"]["base_url"] = f"http://127.0.0.1:{provider.server_address[1]}/v1"
    demo.MAX_RUNS = 12
    server = uvicorn.Server(uvicorn.Config(demo.app, port=0, log_level="warning"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.05)
    url = f"ws://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}/api/ws"

    gate, number, bad, total = asyncio.Semaphore(4), itertools.count(), 0, 0

    async def one(team: str, stops: list):
        async with gate:
            count = next(number)
            return team, stops, await play(url, f"{team}#{count}", stops)

    teams = sys.argv[3:] or list(TEAMS)
    plans = [one(team, []) for team in teams]
    plans += [one("by-name", [LAST]) for _ in range(crashes) if "by-name" in teams]
    plans += [one("by-name", [rng.uniform(0.0, 0.8)]) for _ in range(crashes) if "by-name" in teams]
    plans += [one(team, [rng.uniform(1.0, 7.0) for _ in range(1 + k % 2)]) for team in teams for k in range(crashes)]
    for nxt in asyncio.as_completed(plans):
        team, stops, (ok, why) = await nxt
        total, bad = total + 1, bad + (not ok)
        print(f"{'ok  ' if ok else 'FAIL'} {team:<9} stops={[s if s == LAST else round(s, 1) for s in stops]}{why}", flush=True)
    print(f"{total - bad} of {total} passed")
    server.should_exit = True
    await serving
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
