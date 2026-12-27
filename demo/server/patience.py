"""A kernel that does not give up on a badly wired team.

A real model invents its team on the spot. It waits for an event that has
already been, waits for one nobody sends, or misspells it. Waybill calls each
of those a deadlock and fails the run, often with the answer already written.
A crash makes the first one likely even for a good team: an agent that waits
for an event by name is not listening again until it has replayed its way back
to that wait, and by then the event may have passed.

Two rules fix that. Both end in an ordinary journaled reply, so a run that is
killed later replays them like anything else.

1. An agent gets every event of a name it waits for, in order, whether or not
   it was listening when the event was published.
2. When nothing can run any more, one agent that waits for an event is told it
   is not coming, and goes on without it.
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from waybill import Kernel
from waybill.kernel import depgraph as dg
from waybill.kernel.events import Event
from waybill.kernel.kernel import LIVE

NEVER = {"never_announced": "Nobody announced this event, and nobody is left who could. "
                            "Go on without it: use the files that exist."}


class PatientKernel(Kernel):
    def __init__(self, **kw: Any) -> None:
        self._heard: Counter[tuple[int, str]] = Counter()  # events each agent was given
        super().__init__(**kw)
        if kw.get("recover"):  # Waybill itself reads back only the last 200
            self.bus.history[:] = [
                Event(row["type"], row["payload"], row["source_pid"], row["seq"])
                for row in self.store.events(limit=100_000)]

    def _hear(self, pid: int, op: str, value: Any) -> None:
        if op == "wait_all" and isinstance(value, dict):
            self._heard.update((pid, name) for name in value.get("events") or {})

    def _journal(self, proc: Any, req_id: int, op: str, value: Any, error: Any) -> None:
        super()._journal(proc, req_id, op, value, error)
        self._hear(proc.pid, op, value)

    def _replay_entry(self, proc: Any, call: Any) -> dict[str, Any] | None:
        entry = super()._replay_entry(proc, call)
        if entry is not None:
            self._hear(proc.pid, call.op, entry["value"])
        return entry

    # Rule 1

    def _sys_wait_all(self, proc: Any, call: Any, agents: list[int], events: list[str],
                      timer: float | None) -> None:
        for name in set(events):
            self.bus.subscribe(proc.pid, name)
            all_of_it = [e for e in self.bus.history if e.type == name]
            inbox = self.bus.inboxes[proc.pid][name]
            inbox.clear()
            inbox.extend(all_of_it[self._heard[proc.pid, name]:])
        super()._sys_wait_all(proc, call, agents, events, timer)

    # Rule 2

    def _unpublishable(self, event_type: str) -> bool:
        return False  # never refuse a wait up front: a publisher may still be created

    def _detect_deadlock(self) -> None:
        alive = [p for p in self.table.all() if p.alive]
        if not alive or self._timers > 0 or self._io_calls > 0 or any(p.state in LIVE for p in alive):
            return
        waits = [w for w in self.deps.waiting.values()
                 if w.remaining and all(key.startswith(f"{dg.EVENT}:") for key in w.remaining)]
        if not waits:
            super()._detect_deadlock()
            return
        # The newest agent first: leads create the ones who wait before the
        # ones they wait for. The lead itself comes last.
        w = max(waits, key=lambda w: (self.table.get(w.pid).parent is not None, w.pid))
        names = sorted(key.partition(":")[2] for key in w.remaining)
        self.deps.cancel(w.pid)
        w.results.update({key: NEVER for key in w.remaining})
        self._log(w.pid, "deadlock",
                  f"Nobody is left to announce {' or '.join(names)}, so the kernel lets "
                  f"{self.table.get(w.pid).name} go on without it.")
        self._wake_waiter(w)
