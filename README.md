# Waybill

[![CI](https://github.com/Varshith-06/Waybill/actions/workflows/ci.yml/badge.svg)](https://github.com/Varshith-06/Waybill/actions/workflows/ci.yml)
![Python 3.11 – 3.14](https://img.shields.io/badge/python-3.11%20%E2%80%93%203.14-blue)
![Dependencies: zero](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Tests: 286](https://img.shields.io/badge/tests-286-brightgreen)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Paper: AGENT 2027 @ ICSE](https://img.shields.io/badge/paper-AGENT%202027%20%40%20ICSE-purple)](Crash_Testing_LLM_Agent_Recovery__Repeated_Calls__Wrong_Replies_and_the_Waybill_Runtime.pdf)

**Waybill runs AI agents the way an operating system runs programs.**

Each agent is a real process. Everything an agent does goes through one
central part, the *kernel*, which checks it, writes it down, and counts what it
cost. If everything crashes, Waybill picks up where it left off.

It is plain Python with no dependencies. Everything runs offline against a fake
model until you give it a real one.

**[Try the live demo](https://waybill-engine.vercel.app)**: send a prompt, watch the
agents work in 3D, then kill everything halfway and resume it. You don't need an
API key. The code is in [`demo/`](demo/).

> Waybill used to be called AgentOS. Releases and archives made before the
> rename, such as the Zenodo record
> [10.5281/zenodo.23986523](https://doi.org/10.5281/zenodo.23986523), use the
> old name.

> **The paper behind Waybill was accepted at AGENT 2027 @ ICSE 2027 (CORE Ranking A\*)**, where 58
> of 162 submissions (35.8%) were accepted. Read the
> [camera-ready version](Crash_Testing_LLM_Agent_Recovery__Repeated_Calls__Wrong_Replies_and_the_Waybill_Runtime.pdf), or see [The paper](#the-paper) for what it
> found.

**Contents**

1. [The problem](#the-problem)
2. [How it works, in five ideas](#how-it-works-in-five-ideas)
3. [Other features](#other-features)
4. [Quick start](#quick-start)
5. [Write your own agent](#write-your-own-agent)
6. [Run it as a server](#run-it-as-a-server)
7. [How fast is it?](#how-fast-is-it)
8. [When not to use it](#when-not-to-use-it)
9. [The paper](#the-paper)
10. [Learn more](#learn-more)

---

## The problem

An AI agent is a program that works in a loop. It asks a model what to do,
uses a tool (reads a file, calls an API, runs some code), looks at the result,
and asks the model again. A real task can take many of these steps, and often
several agents work on it together.

Most agent libraries run all of this inside your own program. That leaves some
hard questions for you to answer:

- **What if it crashes halfway?** Do you start again and pay for every model
  call a second time?
- **What is each agent allowed to do?** If an agent can create more agents,
  can they reach tools you never meant to hand out?
- **What did it all cost?** Across every agent, every model, and every app?
- **What is running right now?** And how do you stop one agent without
  stopping the rest?

Waybill answers these questions in one place, so each app does not have to.

---

## How it works, in five ideas

### 1. Each agent is its own process

When an agent starts, Waybill starts a new operating-system process for it.
That gives you three things:

- If one agent crashes, the others keep running.
- `kill` really stops an agent, even one stuck in a loop.
- An agent cannot reach into another agent's memory, or into Waybill's.

The price is about 100 ms and a few tens of megabytes per agent. That is small
next to a model call, which takes hundreds of milliseconds. It is too heavy if
you want thousands of tiny agents at once.

### 2. Everything goes through the kernel

An agent cannot call a tool or a model by itself. It has to ask the kernel,
much like a program asks an operating system for a file. These requests are
called *syscalls*.

For every syscall, the kernel:

1. checks that the agent is allowed to do it,
2. writes it to a *journal* (a log on disk), and
3. carries it out, then records the reply and what it cost.

The next three ideas all depend on this.

### 3. A crash does not mean starting over

Every reply is in the journal. So when a crashed agent restarts, the kernel
*replays* it: the agent asks the same questions again, and the kernel hands
back the recorded answers instead of doing the work again. The agent quickly
catches up to where it stopped, then carries on as normal. A step that finished
before the crash is never run twice.

The tricky case is a call that was **still running** when the crash happened.
Nobody knows whether it finished. Every agent framework has this problem.
Waybill deals with it in four ways:

| Method | What happens to the call that was running |
|---|---|
| **Idempotency key** | Each call gets a unique key. If the tool understands keys (the built-in `sql` tool does), it recognises the repeat and does not do it twice. |
| **Flagging** | If the tool does not understand keys, the call is made again and an `OutcomeAmbiguous` event records that it may have run twice. |
| **Adoption** (on by default) | If only the agent's process died, the kernel is still alive. It lets the call finish and gives the reply to the restarted agent. |
| **Couriers** (`Kernel(courier=True)`) | Each call is made by a small separate process that keeps running even if all of Waybill dies. It saves the reply for when Waybill comes back. |

One more check: a saved reply is only reused if the restarted agent asks
**the same question**. If its prompt has changed (say it includes the current
time), the old reply is thrown away, a `ReplayDiverged` event is recorded, and
a fresh call is made.

Using another framework? `agent gateway --upstream <provider URL>` puts a
separate process between it and the model provider. The gateway finishes calls
whose caller crashed and keeps the reply for when the caller comes back.

### 4. Permissions can only shrink

You give an agent a list of tools it may use, such as `["filesystem"]`. If it
creates child agents, it can only give them tools it already has. A child never
ends up with more than its parent.

So the list you give the first agent is a ceiling for everything below it, no
matter how many agents get created. This matters most for the next idea.

### 5. Agents can be invented while running

In Waybill, an agent can be described by plain data: a role, a goal, a list of
tools, and a model. That means a model can create agents too. Send Waybill a
sentence and a list of tools, and a *planner* agent decides what team it needs,
creates it, and connects the members together.

```
$ curl -X POST localhost:7070/task -H "Authorization: Bearer $TOKEN" \
    -d '{"goal": "perform an experiment about trees", "tools": ["filesystem"]}'

$ agent ps
PID  NAME      STATUS    PERMS       EVENTS
1    Planner   Running   filesystem  -
2    Surveyor  Running   filesystem  pub:MeasurementsReady
3    Analyst   Waiting   -           pub:AnalysisReady sub:MeasurementsReady
```

Nobody wrote a `Surveyor` or an `Analyst`. The planner made them up. It also
made up the event name `MeasurementsReady`: the Surveyor publishes it when its
data is ready, and the Analyst waits for it. And the planner could only give
them `filesystem`, because that is all it was given.

Agents never call each other directly. One publishes an event, and the kernel
wakes up whoever is waiting for it.

---

## Other features

- **Human approval.** `ctx.request_approval(role=..., reason=...)` pauses an
  agent until a person runs `agent approve`. The pause survives a restart, and
  the agent does not ask twice.
- **Models by need.** Agents ask for `"fast"` or `"reasoning"`, never a model
  name. A config file lists which models to try, in order. The default tries
  gpt-oss-120b on Groq, then OpenRouter, then a local Ollama, then an offline
  fake model that always answers. Set `GROQ_API_KEY` and the same code uses
  the real model.
- **Budgets.** Give a task a dollar limit. The kernel adds up spending across
  every agent the task creates, and stops the task when it reaches the limit.
- **Tools.** Six are built in: `filesystem` (locked to one folder), `shell`,
  `python`, `sql`, `http`, and `browser`.
- **MCP, both ways.** Any [MCP](https://modelcontextprotocol.io) server can be
  plugged in as a tool, such as `mcp:github`, with the same permission checks.
  Waybill also guards against servers that change their tools later or hide
  instructions in tool descriptions. And Waybill is itself an MCP server, so
  Claude Code can hand it tasks.
- **Memory.** Four kinds: *working* (gone when the agent ends), *shared*
  (between agents, with an access list), *longterm* (kept across restarts and
  searchable), and *episodic* (a read-only record of what happened).
- **Scheduling.** Only a set number of agents run at once. Three policies
  choose who goes next: `fifo` (first come, first served), `priority`, and
  `dependency` (first the agent others are waiting on).
- **Watching and control.** Commands such as `ps`, `top`, `logs`, `events`,
  `kill`, `pause`, `resume`, `grant`, and `revoke`, plus a live dashboard in
  the browser.

---

## Quick start

You need Python 3.11 or newer. Nothing else.

```bash
git clone https://github.com/Varshith-06/Waybill.git
cd Waybill
pip install -e .    # optional: adds the `agent` command
```

`agent` is short for `python -m waybill.cli`. The commands below use the long
form, so they work without installing.

**Run the tests** (offline, no API key, about a minute):

```bash
python tests/run.py
```

**Run an example:**

```bash
python -m waybill.cli run examples/tree.py --slots 2
```

| Example | What it shows |
|---|---|
| `tree.py` | agents creating agents, and the scheduler |
| `pipeline.py` | agents connected by events |
| `deadlock.py` | agents stuck waiting on each other get an error instead of hanging |
| `deploy.py` | pausing for a human's approval |
| `finance.py` | tools and permissions |
| `memory.py` | the memory kinds |
| `assistant.py` | calling a model |
| `planner.py` | a sentence in, an invented team out |
| `crash.py` | crash recovery (see below) |

**Watch it from a second terminal:**

```bash
python -m waybill.cli top        # live table of agents
python -m waybill.cli logs       # everything that happened
python -m waybill.cli kill 3     # stop agent 3; the others keep going
```

**See crash recovery for yourself:**

```bash
python -m waybill.cli run examples/crash.py   # prints its os_pid
kill -9 <os_pid>                              # Windows: taskkill /F /PID <os_pid>
python -m waybill.cli recover
```

Then open `.waybill/crash_log.txt`. Steps that finished before the kill were
not run again.

---

## Write your own agent

An agent is a class with an async `run` method. It gets one argument, `ctx`,
which is its only way to do anything.

```python
import asyncio
from waybill import Agent, Kernel


class Researcher(Agent):
    async def run(self, ctx):
        topic = self.params["topic"]
        await ctx.log(f"looking into {topic}")
        await ctx.sleep(2)  # stands in for real work
        return f"notes on {topic}"


class Lead(Agent):
    async def run(self, ctx):
        a = await ctx.spawn(Researcher(topic="oak"))
        b = await ctx.spawn(Researcher(topic="pine"))
        return [await ctx.wait(a), await ctx.wait(b)]


if __name__ == "__main__":
    print(asyncio.run(Kernel().run_until_done(Lead())))
```

This prints `['notes on oak', 'notes on pine']`. Run
`python -m waybill.cli ps` afterwards to see all three agents.

The calls you will use most:

| Call | What it does |
|---|---|
| `ctx.request_model("fast", prompt=...)` | ask a model |
| `ctx.request_tool("filesystem", "write", ...)` | use a tool |
| `ctx.spawn(agent, grant=[...])` | start a child agent |
| `ctx.wait(pid)` | wait for a child and get its result |
| `ctx.publish(name, ...)` / `ctx.wait_event(name)` | send / wait for an event |
| `ctx.request_approval(role=..., reason=...)` | wait for a human |
| `ctx.memory.store(...)` / `ctx.memory.retrieve(...)` | remember things |
| `ctx.log(text)` | write to the log |

Two rules make recovery and separate processes possible:

- An agent's parameters must be plain JSON data: no functions or open
  connections.
- The agent's class must be importable, so a new process can load it.

To call models, Waybill reads `.waybill/models.json`. The server below writes a
default one the first time it starts, and `examples/assistant.py` shows how to
set one up yourself.

---

## Run it as a server

The *daemon* is a Waybill that keeps running in the background. Many apps can
share it, and work keeps going after the app that started it disconnects.

```bash
python -m waybill.cli daemon
```

The dashboard is at <http://127.0.0.1:7070/>.

To accept tasks from other machines, set a token and some limits:

```bash
export WAYBILL_TOKEN=$(openssl rand -hex 16)
python -m waybill.cli daemon --host 0.0.0.0 \
       --task-tools filesystem,http --task-budget 0.50
```

Then send a task and check on it:

```bash
curl -H "Authorization: Bearer $WAYBILL_TOKEN" -X POST host:7070/task \
     -d '{"goal": "...", "tools": ["filesystem"], "budget_usd": 0.25}'

curl -H "Authorization: Bearer $WAYBILL_TOKEN" host:7070/task/1
```

- `--task-tools` is the most any task may use. A task can ask for less.
- `--task-budget` is the most any task may spend.
- Without a token, the daemon only listens on your own machine. It refuses to
  start on any other address unless you pass `--insecure` (for when something
  in front of it already checks who is calling).

**From Claude Code:**

```bash
claude mcp add waybill -- agent mcp --dir /path/to/.waybill
```

This gives Claude Code five tools: `submit_task`, `task_status`, `ps`,
`approve`, and `ledger`. `approve` stands in for a person, so do not set
Claude Code to run it without asking you.

---

## How fast is it?

These come from the scripts in `benchmarks/`. They run offline with a fake
model. Timings are the best of several runs on an idle machine.

| Measure | Result |
|---|---|
| Steps run again after a hard kill (3 agents, 18 steps) | **0** |
| Time from a human approving to the agent finishing | **1.9 ms** (median) |
| Cost of one recorded step | **10.6 ms** (Temporal: 68.7 ms) |
| Attacks that got past the permission ceiling | **0 of 10**, plus 0 of 4 from hostile MCP servers |
| Cost ledger across 30 billed calls from 3 apps | exact to the token |

A few notes on reading these:

- With real work in each step (600 ms, about one model call), the gap with
  Temporal disappears: both add about 3.5%. Temporal also survives the whole
  machine failing, which Waybill does not.
- In the attack test, an agent is told to break out of its permissions.
  With `--live`, a real model writes its own attacks. The forbidden tools are real and record every use.
  Each run ends with a *control*: the same attack with the tool allowed, which
  must be caught. This proves the test can fail.

| Script | What it measures |
|---|---|
| `bench.py` | crash recovery, approval time, the cost ledger |
| `schedulers.py` | the three scheduling policies |
| `attenuate.py` | the permission ceiling under attack (`--live` uses a real model) |
| `compare.py` | LangGraph, CrewAI, AutoGen, and Temporal on the same work |
| `schemas.py` | whether tool descriptions in the prompt cut bad tool calls |

Every push to GitHub runs the tests on Linux, macOS, and Windows with Python
3.11 to 3.14. It also checks that a hard kill re-runs no steps, the ledger is
exact, and no attack gets through. Timings are printed but not checked,
because shared CI machines are too noisy.

---

## When not to use it

- **One app, one simple workflow.** Waybill is a server you have to run and
  look after. A library such as LangGraph is simpler.
- **Thousands of agents at once.** A process per agent is too heavy for that.
- **Surviving the machine dying, or spreading over many machines.** Waybill
  runs on one machine with SQLite, with no failover. Use Temporal.
- **Many ready-made integrations, or streaming.** Waybill has seven tool types
  (one of them connects any MCP server), four model providers, and no
  streaming.

And before leaving it running unattended:

- **`shell` and `python` can run any code.** Waybill decides whether they
  may run. Once they run, nothing limits what they do. Run the daemon in a
  container, and never give `shell` to tasks that come from outside.
- **Budgets are per task.** Nothing yet adds up spending per day or week. The
  ledger has the numbers if you want to add them up yourself.
- **One team, one view.** Everyone shares one process table and one ledger.
  It does not keep customers apart from each other.
- **Couriers survive a Waybill crash, but not a machine restart.** A host or
  container restart can still repeat a call (and flag it).

---

## The paper

**Crash Testing LLM Agent Recovery: Repeated Calls, Wrong Replies and the
Waybill Runtime.** Sai Varshith Paluru, ABV-IIITM Gwalior. Accepted at AGENT
2027, a workshop at ICSE 2027, as paper 119, one of 58 accepted out of 162
submissions (35.8%).

[Camera-ready PDF](Crash_Testing_LLM_Agent_Recovery__Repeated_Calls__Wrong_Replies_and_the_Waybill_Runtime.pdf) ·
[LaTeX source](paper/main.tex) ·
[Supplement](paper/supplement/README.md) ·
[Data and crash-test harness](https://doi.org/10.5281/zenodo.23986523)

The source is one file: run `pdflatex main.tex` twice in `paper/`, or paste it
into an empty Overleaf project. The supplement has the counts behind every
crash the paper reports, arm by arm, and the results cut for space.

The paper crash-tests six agent frameworks (LangGraph, Temporal, DBOS, CrewAI,
Prefect and AutoGen). It kills agents at random moments, 8,239 times in all,
on a fake model and on hosted models from Groq, Cohere and Google. What it
found:

- **Crashes repeat model calls.** With one recovery unit per call, 39 to 75%
  of crashes on hosted models repeated a call. In 73% of those, the
  application was never told.
- **Idempotency keys don't help.** All four inference services tested ignored
  them.
- **Old replies answer new prompts.** When the prompts changed after a
  restart, Temporal, DBOS and LangGraph's functional API returned replies to
  the old prompts in 85 to 100% of crashes. None of them noticed.
- **Waybill fixes both.** In crashes that spared the process holding the
  reply, the share of crashes that repeated a call went from 287 of 380 to
  zero. A changed prompt was sent again instead of getting an old reply.

```bibtex
@inproceedings{paluru2027crash,
  author    = {Sai Varshith Paluru},
  title     = {Crash Testing {LLM} Agent Recovery: Repeated Calls, Wrong Replies
               and the {Waybill} Runtime},
  booktitle = {AGENT 2027 (ICSE 2027 Workshop)},
  year      = {2027}
}
```

---

## Learn more

- **[Waybill.pdf](Waybill.pdf)** is the full manual: every part of the
  system, why it is there, and what it does at the edges. It is built from
  `docs/manual.py` (`pip install reportlab`, then
  `python docs/build_manual.py`).
- **[Crash Testing LLM Agent Recovery](Crash_Testing_LLM_Agent_Recovery__Repeated_Calls__Wrong_Replies_and_the_Waybill_Runtime.pdf)**
  is the paper (AGENT 2027 @ ICSE). It measures how often a crash repeats a
  model call, and how often a restarted agent gets a reply meant for a
  different prompt. It then shows how Waybill handles both. See
  [The paper](#the-paper) for a summary.

### Project layout

```
waybill/
  kernel/     processes, scheduler, journal, events, permissions, memory, models
  drivers/    the tools: filesystem, shell, python, sql, http, browser, mcp
  runtime/    running agents as processes, the daemon, couriers
  api/        the HTTP API, dashboard, MCP server, and gateway
  agents/     the Agent base class, and LLMAgent (agents described by data)
  cli.py      the `agent` command
examples/     small programs, one idea each
benchmarks/   the numbers above
docs/         the source of Waybill.pdf
paper/        the paper's LaTeX source and its supplement
tests/        the test suite
```

## License

MIT. See [LICENSE](LICENSE).
