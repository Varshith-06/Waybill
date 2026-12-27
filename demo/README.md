# The live demo

A 3D model wired to a real Waybill kernel: https://waybill-engine.vercel.app

| Shape | What it is |
|---|---|
| Sphere | An agent. It pops up when it is created, and sits left to right in the order the work flows |
| Cube | The kernel. The ring above it is the permission check |
| Crystal | The AI model. The small gems on its wire are couriers |
| Cylinder | Shared memory |
| Pyramid | The scheduler |
| Tiles | Files |
| Wave of bars | The journal, one bar for each saved step |

Send a prompt, watch every part work, press Stop at any moment, and resume from the same step.

## What is real
- Each run is one Waybill kernel process on the server, and each agent is a process of its own.
- Every light follows an event the kernel reported. Before you press Run, the scene is only a preview.
- Stop is a `SIGKILL` to the kernel and all of its agents. Nothing gets to tidy up.
- "Calls repeated" is counted from the model calls that were actually sent.

The **offline model** is a script. It has written answers for the three examples and a template for anything else, and the page says so. With your own API key, a real model does the talking.

## How it fits together
- `server/app.py`: the WebSocket, one kernel per run, Stop, Resume, and a signed copy of the run for the browser
- `server/engine.py`: runs the kernel and reports what it does, one JSON line per event
- `server/offline.py`: the scripted model
- `web/src/scene/`: the 3D model (three.js), and `web/src/run/`: events turned into state and words

## Run it here
```
cd demo/server && pip install . && uvicorn app:app --port 8791
cd demo/web && npm install && npm run dev
```

## Check it
```
python demo/tests/crash_fuzz.py ws://127.0.0.1:8791/api/ws 5
```
It kills runs at random moments, then checks that each one finishes with the right answer and that no model call was sent twice.

`tests/drop_line.py` cuts the connection instead, with no warning. If you come back on a different server, a call that was still in the air has to be asked again: its courier is on the old one. The page counts that as a repeated call.

## Deploy
From `demo/`: `vercel deploy --prod`. Set `DEMO_SECRET` to a long random value first. It signs the saved copies, and without it a run can't be resumed on another server.
