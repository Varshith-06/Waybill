"""Cut the connection with no warning, then come back and resume.

    python demo/tests/drop_line.py ws://127.0.0.1:8791/api/ws [runs]

Unlike Stop, nobody gets to hand over a last copy. A run passes if it finishes
with every answer, repeats nothing on the same server, and on another server
repeats only what was still in the air.
"""

from __future__ import annotations

import asyncio
import json
import random
import sys
import time
from collections import Counter

import websockets

PROMPT = "Should a small startup pick Postgres or SQLite?"
ANSWERS = 21


async def one(url: str, n: int) -> bool:
    rng = random.Random(100 + n)
    sent: Counter = Counter()
    answered: set = set()
    held: dict[str, str] = {}
    state = {"moved": False, "done": False, "copied": time.monotonic()}

    def take(msg: dict) -> None:
        kind = msg["type"]
        if kind == "session":
            held.update(sid=msg["sid"], token=msg["token"])
        elif kind == "copy":
            held.update(copy=msg["copy"], seal=msg["seal"])
            state["copied"] = time.monotonic()
        elif kind == "restored":
            state["moved"] = True
        elif kind in ("error", "refused"):
            raise RuntimeError(msg["message"])
        elif kind == "trace":
            for e in msg["events"]:
                if e["k"] == "courier":
                    sent[(e["pid"], e["req"])] += 1
                elif e["k"] in ("journal", "replay") and e["op"] == "request_model":
                    answered.add((e["pid"], e["req"]))
                elif e["k"] == "ledger":
                    answered.update((r["pid"], r["req"]) for r in e["entries"]
                                    if r["op"] == "request_model")
                elif e["k"] == "done":
                    state["done"] = True

    ws = await websockets.connect(url, max_size=None, open_timeout=30)
    await ws.send(json.dumps({"type": "start", "prompt": PROMPT}))
    end = time.monotonic() + rng.uniform(7, 16)
    while (left := end - time.monotonic()) > 0:
        try:
            take(json.loads(await asyncio.wait_for(ws.recv(), left)))
        except TimeoutError:
            break
    age = time.monotonic() - state["copied"]
    flying = len(sent) - len(answered)
    ws.transport.abort()
    await asyncio.sleep(rng.uniform(0.0, 2))

    ws = await websockets.connect(url, max_size=None, open_timeout=30)
    await ws.send(json.dumps({"type": "resume", **held}))
    async with asyncio.timeout(50):
        while not state["done"]:
            take(json.loads(await ws.recv()))
    await ws.close()
    again = sum(c - 1 for c in sent.values())
    ok = len(answered) == ANSWERS and again <= (flying + 1 if state["moved"] else 0)
    print("ok  " if ok else "FAIL", f"run {n}: {'another server' if state['moved'] else 'same server':14} "
          f"copy {age:.1f}s old, {flying} in the air, {len(answered)} answers, {again} repeated", flush=True)
    return ok


async def main() -> int:
    url, runs = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 5
    results = await asyncio.gather(*(one(url, n) for n in range(runs)), return_exceptions=True)
    for r in results:
        if isinstance(r, BaseException):
            print("FAIL", repr(r)[:300])
    good = sum(r is True for r in results)
    print(f"{good} of {runs} passed")
    return 0 if good == runs else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
