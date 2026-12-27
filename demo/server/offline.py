"""The offline model: a stand-in that needs no key and never varies.

It answers the same OpenAI-style request a real provider would, over HTTP, so
the kernel and its couriers cannot tell the difference. It holds no state:
each reply is worked out from the request alone, which is what lets a run be
killed and resumed on another machine and still get the same answers.

It cannot think. The teams and wording are written below, and the page says so.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any

MODEL = "offline-model"
PACE = float(os.environ.get("DEMO_PACE", "1"))  # below 1, tests go faster

ASKED = re.compile(r"“(.*)”", re.S)
GOAL = re.compile(r"Your goal: (.*?)\n\nReply with exactly one JSON", re.S)
ROLE = re.compile(r"^You are (.*?), one agent in")

# Written answers for the three suggested prompts. Anything else gets a
# template that says it is one.
SCRIPTS: dict[str, dict[str, Any]] = {
    "postgres": {
        "match": ("postgres", "sqlite"),
        "team": ("Advocate", "Opponent", "Judge", "Writer"),
        "a": "SQLite: one file, nothing to run, no network hop on reads. Ideal when a "
             "single server does all the writing.",
        "b": "Postgres: many writers at once, row-level locks, replicas, rich types and "
             "extensions. Costs a server to run, patch and back up.",
        "c": "Both are right for someone. The deciding question is how many machines "
             "need to write at the same moment.",
        "answer": """# Start with SQLite, and know when to leave

For a small startup on **one server**, SQLite is the better first database.

## Why SQLite first
- Nothing to install, host or patch. The database is a file.
- Reads happen inside your process, so there is no network round trip.
- Backups can be as simple as shipping one file somewhere safe.

## When to move to Postgres
- Two or more servers need to **write** at the same time.
- You need a read replica, or failover without downtime.
- You want row-level security, or extensions such as PostGIS.

## How to keep the door open
1. Put every query behind one small module.
2. Stick to standard SQL, and avoid SQLite's loose typing by using `STRICT` tables.
3. Rehearse the move once, on a copy of real data, before you need it.

**Pick Postgres today** if you already know you will run several app servers, or if a managed Postgres comes free with your host. Then the main argument for SQLite is gone.""",
    },
    "jaipur": {
        "match": ("jaipur", "weekend", "trip", "travel", "itinerary"),
        "only": ("jaipur",),
        "team": ("Scout", "Accountant", "Skeptic", "Writer"),
        "a": "Amber Fort early, before the heat. Hawa Mahal is best from the street at "
             "sunrise. Jantar Mantar and City Palace sit next to each other.",
        "b": "Biggest savings: the composite monument ticket, city buses to Amber, and "
             "thali lunches. Biggest leak: taxis booked one at a time.",
        "c": "Two forts in one day is too much. Move Nahargarh to sunset and keep the "
             "bazaars for the evening.",
        "answer": """# A weekend in Jaipur, on a small budget

## Saturday: the old city
- **Sunrise** at Hawa Mahal, from the pavement across the road. It costs nothing.
- **Morning** at Jantar Mantar, then City Palace next door.
- **Lunch**: a thali in the old city.
- **Evening**: Johari Bazaar for the lights, Bapu Bazaar for actual shopping.

## Sunday: the forts
- **At opening time**: Amber Fort, before the heat and the tour buses. Take the city bus.
- **Midday**: stop for photos at Jal Mahal on the way back, then rest.
- **Sunset**: Nahargarh Fort, for the view over the whole city.

## Where the money goes
1. Ask for the **composite ticket**. It covers several monuments and usually pays for itself by the third.
2. Agree auto-rickshaw fares before you get in.
3. Stay near the old city, so that Saturday is all on foot.

**Check before you go:** opening hours and ticket prices change, so confirm them that week.""",
    },
    "coffee": {
        "match": ("coffee", "launch", "checklist", "cart"),
        "only": ("coffee",),
        "team": ("Operator", "Accountant", "Skeptic", "Writer"),
        "a": "Before opening: food permit, pitch agreement, water and power, a tested "
             "grinder, a menu short enough to memorise.",
        "b": "Know the cost of one cup: beans, milk, cup, lid, card fee. Price from that, "
             "not from the cafe next door.",
        "c": "The usual failure is the queue, not the coffee. Rehearse a rush with friends "
             "before the first real morning.",
        "answer": """# Launch checklist: a new coffee cart

## Two weeks before
- [ ] Permits: food handling, street trading, and written permission for the pitch
- [ ] Insurance that covers the public, not only the equipment
- [ ] Work out the true cost of **one cup**: beans, milk, cup, lid, card fee
- [ ] Cut the menu to six drinks you can make without thinking

## The week before
- [ ] Run everything at once on the real power supply
- [ ] Rehearse a rush: ten friends, ten orders, one stopwatch
- [ ] Pack a spares box: gaskets, fuses, a backup card reader

## Opening morning
- [ ] Arrive 90 minutes early, and dial in the grinder first
- [ ] Put prices where the *third* person in the queue can read them
- [ ] Write down every drink sold, and every sale you lost

## The number to watch
**Cups per hour at the busiest hour.** If the queue is longer than five people, fix speed before you spend anything on marketing.""",
    },
}

TEAMS = (
    (("vs", "versus", "compare", "should", "better", "or"),
     ("Advocate", "Opponent", "Judge", "Writer")),
    (("code", "build", "app", "api", "bug", "script"),
     ("Architect", "Engineer", "Tester", "Writer")),
    (("story", "poem", "write", "email", "speech"),
     ("Dreamer", "Researcher", "Editor", "Writer")),
)


def _script(asked: str) -> dict[str, Any]:
    words = set(re.findall(r"[a-z]+", asked.lower()))
    for script in SCRIPTS.values():
        if words & set(script.get("only", script["match"])):
            return script
    team = next((t for keys, t in TEAMS if words & set(keys)),
                ("Researcher", "Analyst", "Critic", "Writer"))
    short = asked if len(asked) <= 160 else asked[:160].rstrip() + "…"
    return {
        "team": team,
        "a": f"First pass on: {short}",
        "b": "Second angle on the same request, worked on at the same time.",
        "c": "The two notes agree. Nothing blocks the write-up.",
        "answer": f"""# {short}

This run used the **offline model**. It follows a script, so it cannot actually answer your question, and what you are reading is a template.

## What was real
- **Five agents** ran as five separate processes on a server.
- Every model reply went through the kernel, and was written to the journal before the agent saw it.
- The {team[2]} really did sit idle until the {team[0]} and the {team[1]} published their events.
- If you pulled the plug, those processes really died, and the finished replies were not asked for again.

## To get a real answer
Switch the model from *Offline* to your own API key and send the same prompt. The machine is identical. Only the voice on the other end of the line changes.""",
    }


def _act(**action: Any) -> str:
    return json.dumps(action)


def _planner(asked: str, seen: str) -> str:
    a, b, c, d = _script(asked)["team"]
    quoted = f"“{asked}”"
    fs = ["filesystem"]
    # Listeners first: an event published before anyone listens is missed.
    team = [
        dict(role=c, goal=f"Weigh both notes and give a verdict for {quoted}",
             tools=fs, publishes=["VerdictReady"], subscribes=["FactsReady", "NumbersReady"]),
        dict(role=d, goal=f"Write the final answer in answer.md for {quoted}",
             tools=fs, publishes=[], subscribes=["VerdictReady"]),
        dict(role=a, goal=f"Collect the first set of notes in facts.md for {quoted}",
             tools=fs, publishes=["FactsReady"], subscribes=[]),
        dict(role=b, goal=f"Work the second angle in numbers.md for {quoted}",
             tools=fs, publishes=["NumbersReady"], subscribes=[]),
    ]
    made = seen.count("Created agent pid")
    if made < len(team):
        return _act(action="spawn", **team[made])
    if "your agents finished" not in seen:
        return _act(action="wait")
    return _act(action="done", result=f"The {d} finished the answer after the {c} signed off.")


def _tool(op: str, **params: Any) -> str:
    return _act(action="tool", capability="filesystem", op=op, params=params)


def _first(asked: str, seen: str) -> str:
    script = _script(asked)
    if "filesystem.write returned" not in seen:
        return _tool("write", path="facts.md", content=script["a"])
    if "Published FactsReady" not in seen:
        return _act(action="publish", event="FactsReady", payload={"file": "facts.md"})
    return _act(action="done", result="Notes saved in facts.md")


def _second(asked: str, seen: str) -> str:
    script = _script(asked)
    if "filesystem.write returned" not in seen:
        return _tool("write", path="numbers.md", content=script["b"])
    if "Remembered" not in seen:
        return _act(action="remember", key="headline", value=script["b"].split(". ")[0],
                    kind="shared")
    if "Published NumbersReady" not in seen:
        return _act(action="publish", event="NumbersReady", payload={"file": "numbers.md"})
    return _act(action="done", result="Second angle saved in numbers.md")


def _third(asked: str, seen: str) -> str:
    script = _script(asked)
    if "filesystem.read returned" not in seen:
        return _tool("read", path="facts.md")
    if "'headline' = " not in seen and "Nothing is stored" not in seen:
        return _act(action="recall", key="headline")
    if "filesystem.write returned" not in seen:
        return _tool("write", path="verdict.md", content=script["c"])
    if "Published VerdictReady" not in seen:
        return _act(action="publish", event="VerdictReady", payload={"verdict": script["c"]})
    return _act(action="done", result=script["c"])


def _fourth(asked: str, seen: str) -> str:
    script = _script(asked)
    if "filesystem.read returned" not in seen:
        return _tool("read", path="verdict.md")
    if "filesystem.write returned" not in seen:
        return _tool("write", path="answer.md", content=script["answer"])
    return _act(action="done", result="The answer is in answer.md")


def reply(system: str, prompt: str) -> str:
    role = (ROLE.search(system) or [None, ""])[1]
    goal = (GOAL.search(system) or [None, ""])[1]
    if role == "Planner":
        return _planner(goal, prompt)
    asked = (ASKED.search(goal) or [None, goal])[1]
    team = _script(asked)["team"]
    turn = dict(zip(team, (_first, _second, _third, _fourth))).get(role)
    return turn(asked, prompt) if turn else _act(action="done", result="Nothing to do")


def think_time(system: str, prompt: str) -> float:
    """Between 1.0 and 1.9 seconds, the same every time for the same request."""
    digest = hashlib.sha256((system + prompt).encode()).digest()
    return (1.0 + digest[0] / 255 * 0.9) * PACE


def completion(body: dict[str, Any]) -> dict[str, Any]:
    said = {m["role"]: m["content"] for m in body.get("messages", [])}
    text = reply(said.get("system", ""), said.get("user", ""))
    return {
        "choices": [{"message": {"role": "assistant", "content": text}}],
        "usage": {
            "prompt_tokens": sum(len(m) for m in said.values()) // 4,
            "completion_tokens": max(1, len(text) // 4),
        },
    }
