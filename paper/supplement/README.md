# Supplement: Crash Testing LLM Agent Recovery (AGENT 2027, paper 119)

This supplement goes with the archived artifact (Zenodo, DOI 10.5281/zenodo.23986523, git 7b7dfd4; the archived
code uses the runtime's earlier name, AgentOS). It holds the counts and details that the camera-ready paper
leaves out for space.

| File | What it holds |
|---|---|
| `arms.csv` | Every arm of every study: trials drawn, kept, kept with a failed run, kept with a call in flight at the kill, and redrawn trials by reason |
| `studies.py` | Writes `arms.csv` and prints the totals per study |

The crash study's harness and data left this repository when the project was renamed. They are in the
Zenodo archive, and in this repository's history at commit 7b7dfd4. To regenerate `arms.csv` from a clone:

    mkdir -p /tmp/crashstudy
    git archive 7b7dfd4 benchmarks/crashstudy | tar -x -C /tmp/crashstudy
    cd /tmp/crashstudy
    python <this repo>/paper/supplement/studies.py benchmarks/crashstudy/results arms.csv

From the same folder, `python -m benchmarks.crashstudy.claims` checks the paper's other numbers against the same
data.

## Studies

| Study | What it varies | Kept | Drawn | Redrawn | Kept in flight |
|---|---|---:|---:|---:|---:|
| Framework survey | Ten configurations, keys, stand-in, Groq | 1,209 | 1,368 | 159 | 884 |
| Signal fields | Documented attempt fields, four frameworks | 120 | 120 | 0 | 94 |
| Window sweep | *T*, stand-in, `allam-2-7b` | 420 | 421 | 1 | 227 |
| Provider probes | 69 pairs sharing a key on four services; 89 killed streams | 89 | – | – | – |
| Changed prompts | Every prompt, twelve arms and a control | 320 | 320 | 0 | 238 |
| Mechanisms | Adoption, couriers, seven providers | 920 | 930 | 10 | 657 |
| Long calls | *L* = 10 and 30 s, Windows, Linux, Cohere | 511 | 533 | 22 | 496 |
| Limits | Workload, crash, prompt, gateway, baseline | 3,600 | 3,783 | 183 | 2,425 |
| Step kills | Six protocol steps, 22 combinations | 330 | 330 | 0 | – |
| Seeded bugs | Ten bugs and a clean copy, crash arms | 720 | 772 | 52 | 529 |
| **All but the probes** | | **8,150** | **8,577** | **427** | |

Step kills end a run at a named step rather than at a random time, so "in flight" does not apply to them.

## Why trials were redrawn

A redrawn trial is a new run with a new kill time. Every redrawn trial stays in the archived results with its
reason in the `status` field.

| Reason | Count | Meaning | Where |
|---|---:|---|---|
| `finished-before-kill` | 157 | The run ended before its kill time | 140 in the Groq survey (Prefect on `gpt-oss-20b` alone had 59, AutoGen on `gpt-oss-120b` 24), 8 mechanisms, 6 long calls, 2 limits, 1 seeded bugs |
| `never-started` | 138 | A run that never sent a request | All in the stand-in gateway runs (limits) |
| `no-agent`, `no-courier` | 2 + 55 | No process to kill: nearly all are a courier killed alone between calls | 49 seeded bugs, 8 limits |
| `provider-error` | 41 | The provider returned a server error | 7 survey, 1 mechanisms, 9 long calls, 24 limits |
| `late` | 24 | The kill landed more than 50 ms after its time | 3 survey, 1 sweep, 1 mechanisms, 7 long calls, 2 seeded bugs, 10 limits |
| `quota-gap` | 5 | Groq survey: two requests were further apart than one quota refill, so the admission count could be off | Survey |
| `resume-timeout` | 5 | The resume ran past its limit | 4 in the Groq survey, 1 Temporal run while the machine slept (`summary_v2.SLEPT`); none of them had adoption or couriers |

## Runs in the archive that the paper leaves out

Set aside (836 drawn, 750 kept):

- `v2/multi/bazaarlink-*`: an eighth provider (BazaarLink, `qwen/qwen3.7-flash:free`). Its resumes timed out in 10 of 11
  crashes without adoption.
- `v2/long/real/gemini-*`: Gemini long calls, which all met server errors.
- `v2/windows/kill/courier-before-flag-fix.jsonl`: a courier killed alone, before a fix for a missing flag. 27 of 30
  crashes repeated the call and none was flagged. After the fix, 22 of 30 repeated it, all flagged.
- `v2/windows/parallel/x8-on-before-spare-fix.jsonl`: eight agents at once with couriers, before a fix to the spare
  courier. One run failed. The run was repeated after the fix.
- `agentos-fix/*`: earlier runs of the mechanisms, from before the v2 harness. The v2 runs replace them.

Not reported (305 drawn, 286 kept): `real/real-chain.jsonl`, `real/real-e2e.jsonl`, `real/real-n12.jsonl`,
`standin/crewai-1.15.2.jsonl`, `standin/detect.jsonl`.

## How each provider's calls were counted

All hosted providers were called through their OpenAI-compatible chat-completions endpoints, without streaming,
except in the stream probes.

| Provider | Endpoint | Models | What is counted |
|---|---|---|---|
| Stand-in | Local HTTP server in its own process | – | Rows in its SQLite ledger (charges). It waits *L* seconds, then replies. Unless told to ignore keys, it returns the stored reply for an `Idempotency-Key` it has already seen and charges nothing. |
| Groq | `https://api.groq.com/openai/v1` | `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `allam-2-7b` | Admissions (see below) |
| Cohere | `https://api.cohere.com/compatibility/v1` | `command-r7b-12-2024` | Sends from the callers' own log, less any refused with a 429: an upper bound on admissions |
| Google | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.5-flash-lite` | As Cohere |
| OpenRouter | `https://openrouter.ai/api/v1` | `nvidia/nemotron-3.5-lightning:free` | Provider probes only: generation ids, and the cancelled status of killed streams |

**Admissions on Groq.** Every Groq response carries `x-ratelimit-limit-requests` (the daily quota) and
`x-ratelimit-reset-requests` (how long until the quota is full again). The reset time grows by exactly
86400/limit seconds for each admitted request and does not count down between requests, so divided by
86400/limit it is a running count of admissions. A one-token probe runs before and after each trial. The
admissions between them are the second count minus the first, minus one for the second probe. The quota gives a
request back only after an idle gap longer than 86400/limit seconds (86.4 s at 1,000 a day, 12.3 s at 7,000).
The count is therefore exact while no two consecutive requests are further apart than that. Trials where they were
are redrawn (`quota-gap`).

**Timing.**

| Setting | Value |
|---|---|
| Kill time | Uniform from the first request of a fresh run to the end of the remaining work, usually measured on runs without a crash |
| Kill | The run's process group on Linux or its job object on Windows. For an agent crash, the agent's process only |
| Late | More than 50 ms after the kill time |
| Resume limit | 300 s on Groq and on the stand-in, 400 s on Cohere and Gemini (their long calls included), 600 s for long calls on the stand-in |
| Temporal activity timeout | 3 s on the stand-in, 30 s on slower calls, 120 s on the slowest models |
| Replies | Cohere and Gemini: about 150 words (median calls 3.4 s and 1.6 s). Groq: the call's index (median calls 0.13 to 0.53 s) |

## Kills in flight

A kill is in flight if a call is outstanding when it lands.

- **Stand-in** (`kill_in_call`): the stand-in holds a request it received less than *L* seconds before the kill.
- **Hosted** (`outstanding_at_kill`): a request has been sent and not yet answered, from the callers' own logs.

Table IV of the paper, per cell (kept kills in flight):

| Provider | agent: none | agent: adopt | runtime: none | runtime: courier | runtime: contained |
|---|---:|---:|---:|---:|---:|
| Stand-in, Windows | 39 | 43 | 46 | 23 | 30 |
| Stand-in, Linux | 48 | 44 | 49 | 44 | 47 |
| `allam-2-7b` | 14 | 10 | 14 | 16 | 12 |
| `qwen3.8-27b` | 8 | 13 | 12 | 11 | – |
| `gpt-oss-120b` | 12 | 12 | 11 | 10 | – |
| Gemini Flash-Lite | 7 | 8 | 9 | 10 | 7 |
| `command-r7b` | 9 | 9 | 10 | 10 | 10 |
| **All rows** | **137** | **139** | **151** | **124** | **106** |

## Results the camera-ready leaves out

All of these are on the stand-in. Cells give crashes that repeated a call out of all crashes.

**Changed prompts, where the durable unit builds the prompt itself.** No crash gave a wrong reply, because a
completed call is skipped and never meets the new prompt.

| Configuration | Wrong reply | Calls repeated per crash |
|---|---|---:|
| Temporal, activity | 0/20 | 0.80 |
| DBOS, step | 0/20 | 0.85 |
| LangGraph graph, node | 0/20 | 0.65 |
| CrewAI, `@persist` | 0/20 | 3.45 |
| CrewAI, `CheckpointConfig` | 0/20 | 0.85 |
| AutoGen, `save_state` | 0/20 | 0.85 |

**Other conditions under the mechanisms.**

| Condition | agent: none | agent: adopt | runtime: none | runtime: courier |
|---|---|---|---|---|
| *L* = 10 and 30 s, *N* = 3 | 40/40 | 0/160 | 40/40 | 0/160 |
| Recovery killed too | – | 0/30 | 27/30 | 0/60 |
| Kernel's process killed alone | – | – | 45/60, all flagged | 0/60 |
| Calls routed through the kernel | 62/80 | 0/80 | 56/80 | 0/80 |

In an eight-file code review (*L* = 2 s) whose prompts carry the model's earlier replies, 92% of 60 crashes
repeated a call without the mechanisms and none of 60 did with them.

**Crashes that reach the courier, without couriers** (*T* = 0.2 s, *L* = 3 s, all repeats flagged). VM stopped
17/20, PID namespace killed 16/20, systemd default 20/20. With the gateway outside the namespace, 0/20.

**Temporal with separate workers.** Killing the workflow worker repeated no call in 30 crashes, against 73% of 30
for the activity worker.

**Run length.** Doubling the run to *N* = 12 took the whole-run configurations from about 3 to as many as
6.9 repeated calls per crash.
