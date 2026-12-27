"""One run of the real Waybill kernel, narrating itself as JSON lines.

Started by app.py as a process of its own, so that "stop" can be a real
SIGKILL: the kernel and every agent die mid-instruction, with no chance to
clean up. Started again with `recover`, it picks the run up from its journal.

The tracer below only listens. It calls the kernel's own methods and reports
what they did; nothing here changes how a call is made, journaled or replayed.
"""

from __future__ import annotations

import asyncio
import json
import sys
import threading
from contextvars import ContextVar
from pathlib import Path
from typing import Any

from waybill import Kernel
from waybill.agents.base import spec_of
from waybill.agents.llm import LLMAgent
from waybill.kernel.events import Event
from waybill.kernel.store import Store
from waybill.runtime.subproc import ProcessExecutor

TOOLS = ["filesystem"]
ANSWER = "answer.md"

BRIEF = (
    "You lead a small team and a person is watching it work. Create 2 to 4 "
    "specialists, one per action, each with a one-word role name. Give each the "
    "filesystem tool. Let some work in parallel and wire the others to wait for "
    "their events. Create the agents that wait before the agents they wait for, "
    "because an event published before its listener exists is missed. Tell each agent the user's request in its goal, "
    "which file to write (notes under 90 words), and which files to read. The "
    f"last agent must write the finished answer to {ANSWER}: Markdown, under 300 "
    "words, addressed to the user. Then wait for your agents and finish with a "
    "one-sentence result. Never use ask_human."
)

_current: ContextVar[int | None] = ContextVar("agent_pid", default=None)
_out = threading.Lock()


def emit(k: str, /, **data: Any) -> None:
    line = json.dumps({"k": k, **data}, default=str)
    with _out:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def clip(value: Any, limit: int = 1200) -> str:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return text if len(text) <= limit else text[:limit] + "…"


def spoken(op: str, value: Any) -> str:
    """What the model said, if this reply came from a model."""
    if op != "request_model" or not isinstance(value, dict):
        return ""
    return clip(((value.get("model") or {}).get("value") or {}).get("text", ""), 600)


def describe(op: str, args: dict[str, Any]) -> dict[str, Any]:
    """What a syscall asks for, in the few fields the page draws."""
    if op == "request_model":
        return {"target": "model", "detail": clip(args.get("prompt", ""), 400)}
    if op == "request_tool":
        params = args.get("params") or {}
        return {"target": args.get("capability"), "tool_op": args.get("op"),
                "detail": clip(params.get("path") or params, 120)}
    if op == "memory":
        return {"target": "memory", "tool_op": args.get("op"),
                "detail": str(args.get("key") or args.get("query") or "")}
    if op == "spawn":
        spec = args.get("spec") or {}
        return {"target": "spawn", "detail": (spec.get("params") or {}).get("role", "agent")}
    if op == "publish":
        return {"target": "event", "detail": args.get("event_type")}
    if op == "wait_all":
        return {"target": "wait", "detail": ", ".join(args.get("events") or [])
                or f"{len(args.get('agents') or [])} agents"}
    if op == "log":
        return {"target": "log", "detail": clip(args.get("message", ""), 200)}
    if op == "describe_tools":
        return {"target": "tools", "detail": ", ".join(args.get("capabilities") or [])}
    return {"target": op, "detail": ""}


class TracedExecutor(ProcessExecutor):
    """Says which operating-system process each agent got."""

    async def _run(self, proc: Any, agent: Any) -> None:
        _current.set(proc.pid)  # one task per agent, so one context each
        await super()._run(proc, agent)

    async def _spawn(self) -> tuple[Any, Any]:
        child, ticket = await super()._spawn()
        emit("os", pid=_current.get(), os_pid=child.pid)
        return child, ticket


class TracedKernel(Kernel):
    def __init__(self, **kw: Any) -> None:
        self._intent_of: dict[int, tuple[int, int, str]] = {}
        super().__init__(**kw)
        self.executor = TracedExecutor(self.mailbox, self._on_finish, self._on_fail)
        self._watch_store()
        self._watch_couriers()

    def _watch_store(self) -> None:
        record = self.store.record_model_call

        def model(**kw: Any) -> None:
            record(**kw)
            emit("model", pid=kw["pid"], model=kw["model"], tokens_in=kw["input_tokens"],
                 tokens_out=kw["output_tokens"], cost=kw["cost"],
                 latency=round(kw["latency"], 2), ok=kw["ok"], error=kw["error"])

        self.store.record_model_call = model  # type: ignore[method-assign]

    def _watch_couriers(self) -> None:
        launch = self.couriers._spawn

        async def spawn(key: str, target: str, args: dict[str, Any]) -> Any:
            child = await launch(key, target, args)
            pid, req, what = self._intent_of.get(int(key.split(".")[0]), (None, None, ""))
            emit("courier", key=key, os_pid=child.pid, pid=pid, req=req, target=what)
            return child

        self.couriers._spawn = spawn  # type: ignore[method-assign]

    def _replay_entry(self, proc: Any, call: Any) -> dict[str, Any] | None:
        entry = super()._replay_entry(proc, call)
        info = {"pid": proc.pid, "req": call.req_id, "op": call.op,
                **describe(call.op, call.args)}
        if entry is None:
            emit("call", **info)
        else:
            value = entry.get("value") or {}
            served = ((value.get("model") or {}).get("value") or {}
                      if isinstance(value, dict) else {})
            emit("replay", **info, cost=served.get("cost", 0.0),
                 tokens=served.get("input_tokens", 0) + served.get("output_tokens", 0))
        return entry

    def _intend(self, proc: Any, call: Any, target: str, idempotent: bool) -> str:
        key = super()._intend(proc, call, target, idempotent)
        self._intent_of[proc.intent] = (proc.pid, call.req_id, target)
        emit("intent", pid=proc.pid, req=call.req_id, target=target, intent=proc.intent)
        return key

    def _recall(self, proc: Any, call: Any, target: str) -> str | None:
        key = super()._recall(proc, call, target)
        if key is not None:
            emit("adopt", pid=proc.pid, req=call.req_id, target=target, key=key)
        return key

    def _journal(self, proc: Any, req_id: int, op: str, value: Any, error: Any) -> None:
        super()._journal(proc, req_id, op, value, error)
        emit("journal", pid=proc.pid, req=req_id, op=op, size=proc.checkpoint,
             error=error, said=spoken(op, value))

    async def _run_tool(self, proc: Any, key: str, driver: Any, capability: str, op: str,
                        params: dict[str, Any], *rest: Any, **kw: Any) -> None:
        await super()._run_tool(proc, key, driver, capability, op, params, *rest, **kw)
        emit("tool", pid=proc.pid, capability=capability, op=op, path=params.get("path"),
             content=clip(params.get("content"), 6000) if op == "write" else None)

    def publish(self, event_type: str, source_pid: int | None = None, **payload: Any):
        event = super().publish(event_type, source_pid, **payload)
        emit("event", type=event_type, pid=source_pid,
             woke=sorted(self.bus.subscribers(event_type)))
        return event

    def _publish_row(self, proc: Any, frm: Any = None, to: Any = None) -> None:
        super()._publish_row(proc, frm, to)
        emit("proc", pid=proc.pid, name=proc.name, parent=proc.parent,
             state=proc.state.value, waiting_on=proc.waiting_on,
             grants=list(proc.permissions), publishes=proc.publishes,
             subscribes=proc.subscribes, journal=proc.checkpoint,
             reason=proc.exit_reason)

    def _log(self, pid: int | None, kind: str, message: str) -> None:
        super()._log(pid, kind, message)
        if kind in ("recover", "ambiguous", "denied", "budget", "deadlock", "approval",
                    "grant", "wire", "agent", "courier", "error"):
            emit("log", pid=pid, kind=kind, message=clip(message, 400))

    def _sys_request_approval(self, proc: Any, call: Any, role: str, reason: str) -> None:
        super()._sys_request_approval(proc, call, role, reason)
        emit("approval", pid=proc.pid, role=role, reason=clip(reason, 300))


def carry_over(kernel: TracedKernel, rows: list[dict[str, Any]]) -> None:
    """Hand a recovered runtime what its saved rows say each agent holds.

    Kernel(recover=True) restores processes and journals, but not the grants,
    budget and event wiring that spawn gave them, nor events that arrived for
    a wait the crash cut short. The rows and the event log have all of it.
    """
    journals = kernel.store.load_journals()
    events = kernel.store.events(limit=2000)
    for row in rows:
        proc = kernel.table.get(row["pid"])
        kernel.perms.assign(proc.pid, set(row["permissions"]))
        proc.permissions = list(row["permissions"])
        proc.budget_usd = row.get("budget_usd")
        proc.publishes = row.get("publishes")
        proc.subscribes = row.get("subscribes")
        if not proc.alive:
            continue
        delivered: set[str] = set()
        for entry in journals.get(proc.pid, []):
            if entry["op"] == "wait_all" and isinstance(entry["value"], dict):
                delivered |= set(entry["value"].get("events") or {})
        for name in proc.subscribes or []:
            kernel.bus.subscribe(proc.pid, name)
        for row_event in events:
            name = row_event["type"]
            if proc.pid in row_event["subscribers"] and name not in delivered:
                kernel.bus.subscribe(proc.pid, name)
                kernel.bus.inboxes[proc.pid][name].append(Event(
                    name, row_event["payload"], row_event["source_pid"], row_event["seq"]))
        kernel._publish_row(proc)


def report(kernel: TracedKernel, rows: list[dict[str, Any]]) -> None:
    """Tell the page what the journal really holds.

    The page may have missed the last moments before the crash, and an agent
    that had already finished does not replay, so nothing else would say so.
    """
    for row in rows:
        proc = kernel.table.get(row["pid"])
        if not proc.alive:
            emit("proc", pid=proc.pid, name=proc.name, parent=proc.parent,
                 state=proc.state.value, waiting_on=None, grants=list(row["permissions"]),
                 publishes=row.get("publishes"), subscribes=row.get("subscribes"),
                 journal=proc.checkpoint, reason=proc.exit_reason)
    emit("ledger", entries=[
        {"pid": pid, "req": entry["req_id"], "op": entry["op"],
         "said": spoken(entry["op"], entry["value"])}
        for pid, entries in kernel.store.load_journals().items() for entry in entries])


def listen(kernel: TracedKernel, loop: asyncio.AbstractEventLoop) -> None:
    """Commands from app.py arrive on stdin, one JSON object a line."""
    def pump() -> None:
        for line in sys.stdin:
            try:
                msg = json.loads(line)
                if msg.get("cmd") == "approve":
                    loop.call_soon_threadsafe(
                        kernel.approve, int(msg["pid"]), str(msg["role"]))
            except (ValueError, KeyError, TypeError):
                continue

    threading.Thread(target=pump, daemon=True).start()


async def main() -> int:
    job = json.loads(sys.stdin.readline())
    root = Path(job["dir"])
    work = root / "work"
    work.mkdir(parents=True, exist_ok=True)
    recover = bool(job["recover"])

    store = Store(root)
    rows = store.processes() if recover else []
    kernel = TracedKernel(
        store=store, recover=recover, courier=True, slots=4, tick=0.03,
        permissions={}, models=job["models"],
        tools={"filesystem": {"root": str(work)}},
    )
    emit("boot", recovered=recover, processes=len(rows))
    if recover:
        report(kernel, rows)
        carry_over(kernel, rows)
        lead = min(row["pid"] for row in rows)
    else:
        lead = kernel.submit_spec(
            spec_of(LLMAgent(
                role="Planner", goal=job["prompt"], tools=TOOLS, model="fast",
                may_spawn=True, max_children=4, max_steps=12, child_max_steps=9,
                context=BRIEF,
            )),
            grant=TOOLS, budget_usd=job.get("budget_usd"),
        )
    listen(kernel, asyncio.get_running_loop())
    await kernel.run()

    proc = kernel.table.get(lead)
    answer = work / ANSWER
    emit("done", state=proc.state.value, reason=proc.exit_reason, result=proc.result,
         answer=answer.read_text(encoding="utf-8") if answer.exists() else None,
         files=sorted(p.name for p in work.iterdir() if p.is_file()))
    store.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
