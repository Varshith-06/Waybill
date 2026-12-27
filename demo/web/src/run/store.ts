import { PROVIDERS } from "./words";
import { KERNEL_EVENTS, type Message, type Trace } from "./types";

export type Phase = "idle" | "starting" | "running" | "stopped" | "resuming" | "finished";
export type Agent = { pid: number; name: string; state: string; waiting: string | null; os: number | null;
  doing: string; steps: number; makes: string[]; needs?: string[]; parent?: number | null };
export type Entry = { id: string; pid: number; text: string; reused: boolean };
export type Model = { provider: string; key: string; model: string };

export type State = {
  phase: Phase;
  prompt: string;
  model: Model;
  agents: Agent[];
  entries: Entry[];
  files: string[];
  asked: number; // model calls that left the kernel
  reused: number; // model answers read back instead of asked for again
  twice: number; // calls sent a second time
  spent: number;
  crashes: number;
  flying: number; // couriers still out after a crash
  killed: number; // processes that died in the last crash
  exit: number | null;
  kernel: number | null;
  why: "stop" | "time" | "lost";
  line: string;
  answer: string | null;
  problem: string | null;
  approval: { pid: number; role: string; reason: string } | null;
  saved: Saved | null; // a run left over from an earlier visit
};

export type Saved = {
  sid: string; token: string; copy: string; seal: string; prompt: string; provider: string;
  model: string; at: number; sent: string[]; served: string[]; crashes: number; twice: number;
  agents: Agent[]; entries: Entry[]; files: string[]; spent: number;
};

/** What the 3D scene listens to. */
export type Signal = { kind: "reset" } | { kind: "rest" } | { kind: "trace"; events: Trace[] } | { kind: "crash"; entries: number; files: string[]; facts: number }
  | { kind: "home"; key: string } | { kind: "asleep"; agents: Agent[]; entries: number; files: string[]; facts: number };

const SHELF = "waybill.run";
const DWELL = 1500;

const blank = (): Omit<State, "model" | "saved"> => ({
  phase: "idle", prompt: "", agents: [], entries: [], files: [], asked: 0, reused: 0, twice: 0, spent: 0,
  crashes: 0, flying: 0, killed: 0, exit: null, kernel: null, why: "stop", line: "", answer: null,
  problem: null, approval: null,
});

function shelf(): Saved | null {
  try { return JSON.parse(localStorage.getItem(SHELF) ?? "null") as Saved | null; } catch { return null; }
}

const remembered = (entries: Entry[]): number => entries.filter((e) => e.text.startsWith("Remembered")).length;

/** A model's reply is a JSON action. Say what it decided. */
function decision(said: string): string {
  try {
    const a = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1)) as Record<string, any>;
    switch (a.action) {
      case "spawn": return `Model said: start ${a.role ?? "a helper"}`;
      case "tool": return `Model said: ${a.op} ${a.params?.path ?? "a file"}`;
      case "publish": return `Model said: announce ${a.event}`;
      case "remember": return "Model said: remember a fact";
      case "recall": return "Model said: look up a fact";
      case "wait": return "Model said: wait";
      case "done": return "Model said: finished";
    }
  } catch { /* not JSON, or cut short */ }
  return "Model replied";
}

/** Why a run gave up, for someone who has never seen the provider's error format. */
function blame(reason: string, provider: string): string {
  const who = PROVIDERS.find((p) => p.id === provider)?.name ?? "The model";
  if (/\b(401|403)\b|invalid.{0,12}key|unauthorized/i.test(reason)) return `${who} didn't accept that API key. Check it and try again.`;
  if (/\b429\b|rate.?limit|quota/i.test(reason)) return `${who} is limiting how fast this key can ask. Wait a minute, or use another key.`;
  if (/budget/i.test(reason)) return "The run reached its $0.50 cap, so the kernel refused to spend more.";
  if (/\b404\b|model.{0,20}not (found|exist)/i.test(reason)) return `${who} doesn't have that model, or this key can't use it.`;
  return reason ? `The reason given: ${reason.slice(0, 220)}` : "No reason was given.";
}

export class Store {
  state: State = { ...blank(), model: { provider: "offline", key: "", model: "" }, saved: shelf() };
  private seen = new Set<() => void>();
  private ears = new Set<(s: Signal) => void>();
  private ws: WebSocket | null = null;
  private sid = ""; private token = ""; private copy = ""; private seal = "";
  private sent = new Set<string>();
  private served = new Set<string>();
  private wants = new Map<string, string>();
  private queue: { text: string; weight: number } | null = null;
  private until = 0;
  private timer = 0;
  private again = false;

  subscribe = (f: () => void): (() => void) => { this.seen.add(f); return () => this.seen.delete(f); };
  snapshot = (): State => this.state;
  listen(f: (s: Signal) => void): () => void { this.ears.add(f); return () => this.ears.delete(f); }

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    this.seen.forEach((f) => f());
  }
  private tell(s: Signal): void { this.ears.forEach((f) => f(s)); }

  // -- what the visitor can do ----------------------------------------------

  setModel(model: Model): void { this.set({ model, problem: null }); }

  start(prompt: string): void {
    if (!["idle", "finished"].includes(this.state.phase) || !prompt.trim()) return;
    const back = this.state.phase;
    this.forget();
    this.tell({ kind: "reset" });
    this.set({ ...blank(), prompt: prompt.trim(), phase: "starting", line: "Starting a kernel on the server." });
    this.open(() => this.post({ type: "start", prompt, ...this.state.model }), back === "finished" ? "idle" : back);
  }

  /** kill -9 on the server. */
  crash(): void {
    if (this.state.phase === "running") this.post({ type: "crash" });
  }

  resume(): void {
    if (this.state.phase !== "stopped" || !this.sid) return;
    this.set({ phase: "resuming", problem: null });
    this.say("Starting a fresh kernel and handing it the journal.", 9);
    const go = (): void => this.post({
      type: "resume", sid: this.sid, token: this.token, copy: this.copy, seal: this.seal, prompt: this.state.prompt, ...this.state.model });
    if (this.ws?.readyState === WebSocket.OPEN) go(); else this.open(go, "stopped");
  }

  /** Pick up the run an earlier visit left behind. It still needs resume(). */
  reopen(): void {
    const s = this.state.saved;
    if (!s) return;
    Object.assign(this, { sid: s.sid, token: s.token, copy: s.copy, seal: s.seal });
    this.sent = new Set(s.sent); this.served = new Set(s.served);
    const agents = s.agents.map((a) => (a.state === "Finished" ? a : { ...a, os: null, doing: "killed" }));
    this.set({ ...blank(), saved: null, prompt: s.prompt, phase: "stopped", why: "lost", agents,
      entries: s.entries, files: s.files, crashes: s.crashes, twice: s.twice, spent: s.spent,
      asked: s.sent.length, reused: s.served.length,
      model: { provider: s.provider, model: s.model, key: this.state.model.provider === s.provider ? this.state.model.key : "" },
      line: "This run stopped when you left. Its journal is still here." });
    this.tell({ kind: "asleep", agents: s.agents, entries: s.entries.length, files: s.files,
      facts: remembered(s.entries) });
  }

  discard(): void { this.forget(); this.set({ saved: null }); }

  approve(): void {
    const a = this.state.approval;
    if (a) { this.post({ type: "approve", pid: a.pid, role: a.role }); this.set({ approval: null }); }
  }

  clear(): void {
    this.ws?.close(); this.ws = null;
    this.forget();
    this.tell({ kind: "reset" }); this.tell({ kind: "rest" });
    this.set({ ...blank(), saved: null });
  }

  // -- the line to the server -----------------------------------------------

  private post(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private open(ready: () => void, fallback: Phase): void {
    this.ws?.close();
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);
    this.ws = ws;
    ws.onopen = ready;
    ws.onmessage = (m) => { if (this.ws === ws) this.take(JSON.parse(m.data as string) as Message, fallback); };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const { phase } = this.state;
      if (this.again) { this.again = false; this.resume(); }
      else if (phase === "running" || (phase === "resuming" && this.sid)) this.halt("lost", 0, null);
      else if (phase === "starting" || phase === "resuming")
        this.set({ phase: fallback, problem: "Couldn't reach the server. Try again in a moment." });
    };
  }

  private take(m: Message, fallback: Phase): void {
    switch (m.type) {
      case "session":
        this.sid = m.sid; this.token = m.token;
        if (!m.recovered && this.state.crashes) {
          this.tell({ kind: "reset" });
          this.set({ agents: [], entries: [], files: [], answer: null, crashes: 0 });
          this.say("Nothing had been saved when it stopped, so this run starts from the top.", 9);
        }
        this.set({ phase: "running", kernel: m.kernel, flying: 0, problem: null, approval: null,
          agents: this.state.agents.map((x) => (x.doing === "killed" ? { ...x, doing: "coming back" } : x)) });
        break;
      case "trace": this.trace(m.events); this.tell({ kind: "trace", events: m.events }); break;
      case "crashed":
        this.halt(m.why, m.agents.length + 1, m.code);
        this.again = m.why === "time";
        break;
      case "courier": {
        const out = m.state === "running" || m.state === "dispatched";
        this.set({ flying: Math.max(0, this.state.flying + (out ? 1 : -1)) });
        if (!out) {
          this.tell({ kind: "home", key: m.key });
          if (this.state.phase === "stopped")
            this.say("A courier just came back. It was never part of the kernel, so the crash missed it.", 8);
        }
        break;
      }
      case "copy": this.copy = m.copy; this.seal = m.seal; this.keep(); break;
      case "restored":
        this.say("This is a different server, working from the copy in your browser. A call that was still in the air has to be asked again.", 9);
        break;
      case "finished":
        this.forget();
        break;
      case "refused":
        this.set({ phase: this.state.phase === "resuming" ? "stopped" : fallback, problem: m.message });
        break;
      case "error":
        this.set({ phase: this.sid && this.copy ? "stopped" : "idle", why: "lost",
          problem: `${m.message} ${m.detail ?? ""}`.trim() });
        break;
    }
  }

  private halt(why: State["why"], killed: number, exit: number | null): void {
    const { entries } = this.state;
    this.queue = null; this.until = 0;
    this.set({ phase: "stopped", why, killed, exit, flying: 0, approval: null, crashes: this.state.crashes + 1,
      agents: this.state.agents.map((a) => (a.state === "Finished" ? a : { ...a, os: null, doing: "killed" })) });
    this.say(why === "time" ? "The host ends every connection after five minutes. That's a crash too, so the run is picking itself up."
      : why === "lost" ? "The connection dropped and the run stopped. Its journal is safe."
      : `Every process is dead. ${entries.length} saved steps are not.`, 10);
    this.tell({ kind: "crash", entries: entries.length, files: this.state.files, facts: remembered(entries) });
    this.keep();
  }

  // -- the browser's own copy, so a closed tab can come back ----------------

  private keep(): void {
    const s = this.state;
    if (!this.copy || s.phase === "finished") return;
    const saved: Saved = { sid: this.sid, token: this.token, copy: this.copy, seal: this.seal, prompt: s.prompt,
      provider: s.model.provider, model: s.model.model, at: Date.now(), sent: [...this.sent],
      served: [...this.served], crashes: s.crashes, twice: s.twice, agents: s.agents, entries: s.entries,
      files: s.files, spent: s.spent };
    try { localStorage.setItem(SHELF, JSON.stringify(saved)); } catch { /* full or blocked: this tab still has it */ }
  }

  private forget(): void {
    this.sid = this.token = this.copy = this.seal = "";
    this.sent.clear(); this.served.clear(); this.wants.clear();
    try { localStorage.removeItem(SHELF); } catch { /* nothing was kept */ }
  }

  // -- turning kernel events into words -------------------------------------

  /** One sentence at a time, each up long enough to read. */
  private say(text: string, weight: number): void {
    if (weight >= 9) { this.queue = null; this.until = performance.now() + DWELL * 2.2; this.set({ line: text }); return; }
    if (!this.queue || weight >= this.queue.weight) this.queue = { text, weight };
    if (!this.timer) this.next();
  }
  private next = (): void => {
    this.timer = 0;
    const wait = this.until - performance.now();
    if (wait > 0) { this.timer = window.setTimeout(this.next, wait); return; }
    if (!this.queue) return;
    this.set({ line: this.queue.text });
    this.queue = null;
    this.until = performance.now() + DWELL;
    this.timer = window.setTimeout(this.next, DWELL);
  };

  private trace(events: Trace[]): void {
    const s = this.state;
    const agents = new Map(s.agents.map((a) => [a.pid, a]));
    const entries = new Map(s.entries.map((e) => [e.id, e]));
    const files = new Set(s.files);
    const patch: Partial<State> = {};
    const name = (pid: number | null): string => (pid === null ? "The kernel" : agents.get(pid)?.name ?? "An agent");
    const edit = (pid: number, p: Partial<Agent>): void => {
      const a = agents.get(pid);
      if (a) agents.set(pid, { ...a, ...p });
    };

    for (const e of events) {
      switch (e.k) {
        case "boot":
          this.say(e.recovered ? "The new kernel is reading the journal back." : "The kernel is up. It starts one agent: the Planner.", 5);
          break;
        case "proc": {
          const was = agents.get(e.pid);
          agents.set(e.pid, { doing: "starting", os: null, ...was, makes: e.publishes ?? [], needs: was?.needs ?? [], parent: e.parent, pid: e.pid, name: e.name, state: e.state, waiting: e.waiting_on,
            steps: e.journal });
          if (!was && e.parent !== null) this.say(`${name(e.parent)} starts a new agent: ${e.name}.`, 4);
          if (e.state === "Finished" && was?.state !== "Finished") edit(e.pid, { doing: "finished", os: null });
          else if (e.state === "Failed") {
            edit(e.pid, { doing: "failed", os: null });
            this.say(`${e.name} failed: ${e.reason ?? "no reason given"}`, 8);
          } else if ((e.waiting_on?.startsWith("event") || e.waiting_on?.startsWith("agent"))
            && !agents.get(e.pid)!.doing.startsWith("waiting")) edit(e.pid, { doing: "waiting" });
          break;
        }
        case "os": edit(e.pid, { os: e.os_pid }); break;
        case "call":
          this.wants.set(`${e.pid}.${e.req}`, this.phrase(e.op, e.tool_op, e.detail));
          if (e.op === "wait_all" && !/agents$/.test(e.detail)) edit(e.pid, { needs: e.detail.split(", ") });
          if (e.op === "request_model") edit(e.pid, { doing: "asking the model" });
          else if (e.op === "request_tool") edit(e.pid, { doing: `${e.tool_op === "read" ? "reading" : "writing"} ${e.detail}` });
          else if (e.op === "wait_all") edit(e.pid, { doing: `waiting for ${/agents$/.test(e.detail) ? "its team" : e.detail}` });
          break;
        case "courier":
          if (e.pid !== null && e.target.startsWith("model")) {
            const id = `${e.pid}.${e.req}`;
            if (this.sent.has(id)) patch.twice = (patch.twice ?? s.twice) + 1;
            this.sent.add(id);
            this.say(`${name(e.pid)} asks the AI model. A courier carries the question out.`, 2);
          }
          break;
        case "adopt":
          this.sent.add(`${e.pid}.${e.req}`);
          this.say(`An answer for ${name(e.pid)} came back while the kernel was dead. It gets used, not asked for again.`, 7);
          break;
        case "model": patch.spent = (patch.spent ?? s.spent) + e.cost; break;
        case "journal":
          if (e.op === "log") break;
          entries.set(`${e.pid}.${e.req}`, { id: `${e.pid}.${e.req}`, pid: e.pid, reused: false,
            text: e.error ? `Refused: ${e.error}` : e.op === "request_model" ? decision(e.said)
              : this.wants.get(`${e.pid}.${e.req}`) ?? this.phrase(e.op) });
          if (e.op === "request_model") {
            edit(e.pid, { doing: "thinking" });
            this.say(`The answer is saved in the journal, then ${name(e.pid)} gets it.`, 3);
          }
          break;
        case "ledger":
          for (const row of e.entries) {
            const id = `${row.pid}.${row.req}`;
            if (row.op === "log") continue;
            if (row.op === "request_model") this.sent.add(id);
            if (!entries.has(id)) entries.set(id, { id, pid: row.pid, reused: false,
              text: row.op === "request_model" ? decision(row.said) : this.phrase(row.op) });
          }
          break;
        case "replay": {
          if (e.op === "log") break;
          const id = `${e.pid}.${e.req}`;
          const old = entries.get(id);
          entries.set(id, { id, pid: e.pid, reused: true, text: old?.text ?? this.phrase(e.op, e.tool_op, e.detail) });
          if (e.op === "request_model") { this.sent.add(id); this.served.add(id); }
          edit(e.pid, { doing: "catching up" });
          this.say("Each agent replays its saved steps. No model is called for any of this.", 6);
          break;
        }
        case "tool":
          if (e.op === "write" && e.path) {
            files.add(e.path);
            this.say(`${name(e.pid)} saves ${e.path}.`, 4);
            if (e.path === "answer.md" && e.content) patch.answer = e.content;
          }
          break;
        case "event":
          if (!KERNEL_EVENTS.has(e.type) && e.pid !== null) {
            const who = e.woke.map(name).join(" and ");
            this.say(who ? `${name(e.pid)} announces ${e.type}. ${who} was waiting for it.` : `${name(e.pid)} announces ${e.type}.`, 5);
          }
          break;
        case "log":
          if (e.kind === "denied") this.say(`The gate refused ${name(e.pid)}: it has no permission for that.`, 8);
          if (e.kind === "budget" || e.kind === "deadlock") this.say(e.message, 8);
          break;
        case "approval":
          patch.approval = { pid: e.pid, role: e.role, reason: e.reason };
          this.say(`${name(e.pid)} is asking a person before it goes on.`, 9);
          break;
        case "done": {
          const gaveUp = (e.result as { incomplete?: boolean; reason?: string } | null)?.incomplete === true;
          const ok = e.answer !== null || (e.state === "Finished" && !gaveUp);
          const said = gaveUp || !e.result ? null : typeof e.result === "string" ? e.result : JSON.stringify(e.result, null, 2);
          Object.assign(patch, { phase: "finished", answer: e.answer ?? said, approval: null,
            problem: ok ? null : blame(gaveUp ? (e.result as { reason?: string }).reason ?? "" : e.reason ?? "", s.model.provider) });
          e.files.forEach((f) => files.add(f));
          this.say(!ok ? "The agents stopped without an answer." : s.crashes
            ? `Done, after ${s.crashes === 1 ? "a crash" : `${s.crashes} crashes`}. It never lost its place.`
            : "Done. Next time, try pressing Stop halfway through.", 9);
          break;
        }
      }
    }
    this.set({ ...patch, agents: [...agents.values()], entries: [...entries.values()], files: [...files],
      asked: this.sent.size, reused: this.served.size });
  }

  /** "waiting for FactsReady" means more once you know which agent sends it. */
  static doing(a: Agent, all: Agent[]): string {
    if (!a.doing.startsWith("waiting for ")) return a.doing;
    const who = a.doing.slice(12).split(", ").map((x) => all.find((o) => o.makes.includes(x))?.name ?? x);
    return `waiting for ${who.join(" and ")}`;
  }

  private phrase(op: string, toolOp = "", detail = ""): string {
    switch (op) {
      case "request_model": return "Asked the model";
      case "request_tool": return `${toolOp === "read" ? "Read" : toolOp === "write" ? "Wrote" : toolOp} ${detail}`;
      case "spawn": return `Started ${detail}`;
      case "publish": return `Announced ${detail}`;
      case "wait_all": return `Waited for ${detail}`;
      case "memory": return `${toolOp === "retrieve" ? "Looked up" : "Remembered"} “${detail}”`;
      case "describe_tools": return "Looked up its tools";
      default: return op.replaceAll("_", " ");
    }
  }
}
