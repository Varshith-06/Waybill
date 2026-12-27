import { Color, Group, Object3D, PointLight, Vector3 } from "three";
import { KERNEL_EVENTS, type Trace } from "../run/types";
import { Agent, type Look } from "./agent";
import { Floor } from "./floor";
import { Flares, Rings, Streaks } from "./fx";
import { Journal } from "./journal";
import { damp, spot } from "./make";
import { FLOOR, LIGHT } from "./palette";
import { Courier, Crystal, GateRing, KernelCube, MemoryCylinder, Pyramid, Tiles } from "./parts";
import type { Shell } from "./shell";
import { Wire } from "./wire";

export type PartId = "kernel" | "gate" | "scheduler" | "journal" | "events" | "model"
  | "files" | "memory" | "couriers" | "prompt" | `agent-${number}`;
export type Anchor = { id: PartId; at: Object3D };
export type Tone = "ask" | "model" | "saved" | "signal" | "stop";
/** A few words riding on a light, so you can read what is passing. */
export type Tag = { text: string; tone: Tone; at: Vector3; fade: number };
type Rider = Tag & { wire: Wire; t: number; speed: number; back: boolean; linger: number };
export type Member = { pid: number; parent: number | null; state: string; makes: string[]; needs: string[] };
type Beat = { at: number; run: () => void };
/** A shock running through the picture itself. */
export type Shock = { at: Vector3; age: number; gain: number };

const v = (x = 0, y = 0, z = 0): Vector3 => new Vector3(x, y, z);
const UP = v(0, 1, 0);
const COOL = new Color("#8fa8b0"), WARM = new Color("#b9a98c");
const LEVEL = 4.05; // how high the agents float
const FIRST = -6.4, LAST = 6.0; // where the first and last column of agents sit
/** Shown before there is any work, and gone the moment there is. */
const CAST: Member[] = [
  { pid: -1, parent: null, state: "Running", makes: [], needs: [] },
  { pid: -2, parent: -1, state: "Running", makes: ["a"], needs: [] },
  { pid: -3, parent: -1, state: "Running", makes: ["b"], needs: [] },
  { pid: -4, parent: -1, state: "Running", makes: ["c"], needs: ["a", "b"] },
  { pid: -5, parent: -1, state: "Running", makes: [], needs: ["c"] },
];

export class World {
  readonly root = new Group();
  readonly floor = new Floor();
  readonly tags: Rider[] = [];
  readonly shocks: Shock[] = [];
  /** Something the camera may want to look at. */
  onScene: () => void = () => {};
  shake = 0;
  flashing = 0; // colour splitting at the edges of the picture, right after a crash

  private kernel = new KernelCube();
  private gate = new GateRing();
  private pyramid = new Pyramid();
  private memory = new MemoryCylinder();
  private tiles = new Tiles();
  private crystal = new Crystal();
  private journal = new Journal();
  private streaks = new Streaks();
  private rings = new Rings();
  private flares = new Flares();
  private agents = new Map<number, Agent>();
  private gone: Agent[] = [];

  private down = new Map<number, Wire>(); // each agent to the kernel
  private kin = new Map<number, Wire>(); // parent to child
  private links = new Map<string, Wire>(); // whoever announces to whoever waits
  private line = this.wire(0.1, COOL); // kernel to model
  private pen = this.wire(0.085, COOL); // kernel to journal
  private shelf = this.wire(0.075, COOL); // kernel to files
  private recallLine = this.wire(0.07, COOL); // kernel to memory
  private clockLine = this.wire(0.055, COOL); // scheduler to kernel
  private entry = this.wire(0.07, WARM); // your prompt, coming in
  private exit = this.wire(0.07, WARM); // the answer, going out
  private fixed: Anchor[];
  private entryAt = spot(this.root); private lineAt = spot(this.root); private linkAt = spot(this.root);

  private pods = new Map<string, Courier>();
  private podOf = new Map<number, string>();
  private landed = new Set<string>();
  private lanes = 0;
  private out = new Set<number>(); // agents with a call in the air
  private looks = new Map<number, Look>();
  private running = new Set<number>();
  private waits = new Map<number, string[]>(); // the events each agent said it needs first
  private offers = new Map<number, string[]>(); // the events each agent will announce
  private beats: Beat[] = [];
  private free = new Map<number, number>();
  private clock = 0;
  private time = 0;
  private pace = 1; // under 1 is slow motion
  private power = 0;
  private target = 1;
  private flicker = 0;
  private replayed = 0;
  private resting = true;
  private nextIdle = 5;
  private slack = 0;
  private broken = false;
  private reviving = new Set<number>(); // agents whose light is still on its way to put them back together
  private falling = 0; // light being drawn into the model, in motes owed
  private lights = Array.from({ length: 5 }, () => new PointLight("#fff", 0, 9, 1.6));
  private alarm = new PointLight(LIGHT.stop, 0, 46, 1.1);
  private a = v(); private b = v();

  constructor() {
    this.kernel.group.position.set(0, 0.1, 0);
    this.gate.group.position.set(0, 2.15, 0);
    this.pyramid.group.position.set(-3.9, FLOOR, 2.1);
    this.memory.group.position.set(-6.3, FLOOR, -0.4);
    this.tiles.group.position.set(5.4, FLOOR, 1.7);
    this.crystal.group.position.set(9.5, -0.1, -4.4);
    this.alarm.position.set(0, 7, 5);
    this.root.add(this.floor.mesh, this.kernel.group, this.gate.group, this.pyramid.group, this.memory.group,
      this.tiles.group, this.crystal.group, this.journal.group, this.streaks.mesh, this.rings.mesh, this.flares.points, this.alarm, ...this.lights);
    this.fixed = [
      { id: "kernel", at: spot(this.root, -1.6, 0.3, 1.15) }, { id: "gate", at: spot(this.root, 1.45, 2.25, 0) },
      { id: "scheduler", at: this.pyramid.top }, { id: "journal", at: this.journal.label },
      { id: "events", at: this.linkAt }, { id: "model", at: this.crystal.top }, { id: "files", at: this.tiles.top },
      { id: "memory", at: this.memory.top }, { id: "couriers", at: this.lineAt }, { id: "prompt", at: this.entryAt },
    ];
    this.exit.grown = this.entry.grown = 0; this.journal.set(17);
    let first = true;
    this.kernel.each((s) => { if (first) s.onWhole = () => this.locked(this.kernel.group.position, LIGHT.ask, 1.5); first = false; });
    CAST.forEach((m, i) => this.later(0.5 + i * 0.32, () => { if (this.resting) this.join(m, false); }));
  }

  get anchors(): Anchor[] {
    const here = [...this.agents.values()].filter((a) => a.here)
      .map((a): Anchor => ({ id: `agent-${a.pid}`, at: a.head }));
    return [...here, ...this.fixed.filter((f) => (f.id !== "events" || this.links.size > 0) && (f.id !== "prompt" || this.entry.grown === 1))];
  }
  get powered(): number { return this.power; }
  /** Where a part is, for the camera. */
  where(id: PartId | "agent-lead"): Vector3 | null {
    if (id === "agent-lead") return [...this.agents.values()].find((a) => a.parent === null)?.to.clone() ?? null;
    return this.anchors.find((x) => x.id === id)?.at.getWorldPosition(v()) ?? null;
  }

  // -- building -------------------------------------------------------------

  private wire(radius: number, rest: Color): Wire {
    const w = new Wire([v(), v(), v(), v()], radius, v(0.05, 0.08, 1).normalize(), rest);
    this.root.add(w.group);
    return w;
  }
  private drop(w: Wire | undefined): void { if (w) this.root.remove(w.group); }
  private later(seconds: number, run: () => void): void { this.beats.push({ at: this.clock + seconds, run }); }

  /** A new agent: a wire reaches out from its parent, and it is born at the end. */
  private join(m: Member, quick: boolean): Agent {
    const a = new Agent(m.pid, m.parent, m.parent === null ? 0.98 : 0.8);
    a.makes = this.offers.get(m.pid) ?? m.makes; a.needs = this.waits.get(m.pid) ?? m.needs;
    this.agents.set(m.pid, a);
    this.root.add(a.group);
    this.arrange();
    a.at.copy(a.to);
    const parent = m.parent === null ? undefined : this.agents.get(m.parent);
    const line = this.wire(0.075, COOL);
    this.down.set(m.pid, line);
    line.grown = 0;
    a.shell.onWhole = () => { a.knock(UP, 1.2); this.locked(a.group.position, a.tint, 0.9); };
    a.onLock = () => {
      this.locked(a.group.position, LIGHT.ask, a.parent === null ? 1.5 : 1.1);
      line.grow(0.5, () => { this.gate.check(a.to, true); this.land(line, false, LIGHT.ask, 1); });
    };
    const arrive = (): void => {
      if (a.leaving || a.shown) return;
      a.born();
      // Light falls in from all around, then the chunks, then it locks.
      this.streaks.gather(a.to, 130, 3.4, LIGHT.ask, 0.95, 0.5);
      this.streaks.gather(a.to, 40, 2.2, LIGHT.signal, 0.6, 0.3);
      this.floor.ring(a.to, LIGHT.ask, 0.7);
    };
    if (parent) {
      const w = this.wire(0.06, COOL);
      this.kin.set(m.pid, w);
      parent.fire(LIGHT.ask, 1.2);
      w.grow(quick ? 0.25 : 0.55, arrive);
    } else if (m.pid < 0 || quick) arrive();
    else this.entry.grow(0.45, () => this.entry.send({ color: LIGHT.signal, seconds: 0.55, gain: 2.6, tail: 0.35, arrive }));
    return a;
  }

  /** Left to right by who waits for whom: the shape of the work itself. */
  private arrange(): void {
    const all = [...this.agents.values()].filter((a) => !a.leaving), depth = new Map<number, number>();
    const feeds = (to: Agent): Agent[] => all.filter((f) => f !== to && f.makes.some((e) => to.needs.includes(e)));
    const find = (a: Agent, trail: Set<number>): number => {
      const known = depth.get(a.pid);
      if (known !== undefined) return known;
      if (trail.has(a.pid)) return 1; // two agents waiting on each other
      trail.add(a.pid);
      const parent = a.parent === null ? undefined : this.agents.get(a.parent);
      const d = Math.max(parent ? find(parent, trail) + 1 : 0, ...feeds(a).map((f) => find(f, trail) + 1));
      depth.set(a.pid, d);
      return d;
    };
    all.forEach((a) => find(a, new Set()));
    const last = Math.max(3, ...depth.values()), columns = new Map<number, Agent[]>();
    for (const a of all) { const d = depth.get(a.pid)!; columns.set(d, [...(columns.get(d) ?? []), a]); }
    for (const [d, column] of columns) column.forEach((a, k) => {
      const off = k - (column.length - 1) / 2, gap = Math.min(3.5, 7.5 / column.length);
      a.to.set(FIRST + (LAST - FIRST) * (d / last), LEVEL - off * 0.55 + (d % 2 ? 0.25 : 0), off * gap - 0.3);
    });
    for (const to of all) for (const from of feeds(to)) {
      const id = `${from.pid}>${to.pid}`;
      if (!this.links.has(id)) { const w = this.wire(0.07, WARM); w.grow(0.9); this.links.set(id, w); }
    }
  }

  /** An agent has said what it is waiting for, so its place in the flow is known. */
  private expects(pid: number, op: string, detail: string): void {
    if (op !== "wait_all" || /agents$/.test(detail)) return;
    this.waits.set(pid, detail.split(", "));
    const a = this.agents.get(pid);
    if (a) { a.needs = this.waits.get(pid)!; this.arrange(); }
  }

  private dismiss(a: Agent): void {
    a.leave(); this.agents.delete(a.pid); this.gone.push(a);
    for (const m of [this.down, this.kin]) m.get(a.pid)?.shrink(0.45);
    for (const [id, w] of this.links) if (id.split(">").includes(String(a.pid))) w.shrink(0.45);
  }

  private wipe(): void {
    for (const a of [...this.agents.values()]) this.dismiss(a);
    // Their wires are still pulling back, so they are kept until that is done.
    const old = [...this.down.values(), ...this.kin.values(), ...this.links.values()];
    this.down.clear(); this.kin.clear(); this.links.clear();
    this.fading.push(...old);
  }
  private fading: Wire[] = [];

  setSpread(on: boolean): void { this.opened = on ? 1 : 0; }
  private opened = 0;

  reset(): void {
    this.beats = []; this.free.clear(); this.looks.clear(); this.running.clear(); this.out.clear(); this.waits.clear(); this.offers.clear();
    this.wipe();
    for (const p of this.pods.values()) this.root.remove(p.mesh);
    this.pods.clear(); this.podOf.clear(); this.landed.clear(); this.tags.length = 0;
    this.journal.set(0); this.journal.doneReading(); this.tiles.clear(); this.memory.set(0);
    for (const w of this.all()) { w.clear(); w.flow(null); }
    this.exit.grown = this.entry.grown = 0;
    this.repair();
    this.replayed = 0; this.target = 1; this.resting = false; this.pyramid.running = 0; this.reviving.clear();
  }

  /** Back to the opening scene. */
  rest(): void {
    this.resting = true; this.nextIdle = this.clock + 4; this.journal.set(17); this.idleFacts = 0;
    CAST.forEach((m, i) => this.later(0.6 + i * 0.3, () => { if (this.resting) this.join(m, false); }));
  }

  /** A run from an earlier visit: dark, in pieces, with only what was saved still lit. */
  sleep(members: Member[], entries: number, files: string[], facts: number): void {
    this.reset();
    for (const m of members) {
      const a = this.join(m, true);
      a.look = m.state === "Finished" ? "done" : "waiting"; this.looks.set(m.pid, a.look);
      a.appear();
      if (a.look !== "done") a.shell.shatter();
    }
    this.beats = [];
    for (const w of [this.entry, ...this.down.values(), ...this.kin.values(), ...this.links.values()]) w.grow(0.01);
    this.journal.set(entries); files.forEach((f) => this.tiles.touch(f)); this.memory.set(facts);
    this.breakable((s) => s.shatter());
    this.broken = true; this.target = 0; this.power = 0;
  }

  // -- choreography ---------------------------------------------------------

  /**
   * Queue a movement behind whatever this agent is still doing on screen.
   * Real work often takes microseconds; the light needs longer. When an agent
   * falls behind, its movements shorten until it has caught up.
   */
  private act(pid: number, seconds: number, run: (seconds: number) => void): void {
    const start = Math.max(this.clock, this.free.get(pid) ?? 0), behind = start - this.clock;
    const s = seconds * (behind > 1.8 ? 0.3 : behind > 0.9 ? 0.55 : 1);
    this.free.set(pid, start + s);
    if (behind <= 0) run(s); else this.beats.push({ at: start, run: () => run(s) });
  }

  private say(text: string, tone: Tone, wire: Wire, seconds: number, back = false): void {
    if (this.tags.length < 7) this.tags.push({ text, tone, wire, back, at: v(), fade: 0, t: 0, speed: 1 / seconds, linger: 0.55 });
  }

  /** Chunks have just locked together: everything around feels it. */
  private locked(at: Vector3, color: Color, force: number): void {
    this.rings.open(at, 3.3 * force, color, 1.5, 0.85);
    this.rings.open(at, 2.4 * force, LIGHT.signal, 1.1, 0.6, v(0.35, 1, 0.2));
    this.streaks.burst(at, Math.round(100 * force), 7 * force, color, { fall: 1.1, life: 0.95 });
    this.streaks.burst(at, Math.round(26 * force), 11 * force, LIGHT.signal, { fall: 0.4, life: 0.5, size: 0.022 });
    this.floor.ring(at, color, 1.5 * force);
    this.shocks.push({ at: at.clone(), age: 0, gain: 0.34 * force });
  }

  /** A light reaches the end of its wire: a splash, and a ring square to the way it came. */
  private land(wire: Wire, back: boolean, color: Color, force: number): void {
    const at = wire.ends[back ? 0 : 3], way = wire.heading(back, v());
    this.rings.open(at, 0.55 + 0.42 * force, color, 0.9 * Math.min(1.6, force), 0.5, way);
    this.streaks.burst(at, Math.round(7 + 11 * force), 2.4 + 1.5 * force, color, { aim: way.multiplyScalar(-1), spread: 1.05, life: 0.5, fall: 0.9 });
  }

  /** Agent to kernel, through the ring. */
  private ask(pid: number, seconds: number, allowed = true): void {
    const wire = this.down.get(pid), a = this.agents.get(pid);
    if (!wire || !a) return;
    const color = allowed ? LIGHT.ask : LIGHT.stop;
    a.fire(color, 0.5); a.knock(wire.heading(false, v()), -1.1);
    this.later(seconds * 0.74, () => {
      this.gate.check(a.at, allowed);
      this.rings.open(this.gate.group.position, 2.1, allowed ? LIGHT.saved : LIGHT.stop, allowed ? 0.4 : 1.8, 0.5, UP);
    });
    wire.send({ color, seconds, gain: 1.7, tail: 0.24, arrive: () => {
      this.kernel.feel(color, 0.5); this.kernel.hit(wire.ends[3], color, 1.1); this.land(wire, false, color, 1);
      if (allowed) this.kernel.work();
    } });
  }

  private answer(pid: number, seconds: number, color: Color, strong: boolean): void {
    const wire = this.down.get(pid);
    wire?.send({ color, seconds, back: true, beads: strong, gain: strong ? 2.1 : 1.1, tail: strong ? 0.3 : 0.18, arrive: () => {
      const a = this.agents.get(pid);
      if (!a) return;
      if (strong) a.fire(color, 1.2);
      a.knock(wire.heading(true, v()), strong ? 2.6 : 0.9);
      a.shell.hit(wire.ends[0], color, strong ? 1.6 : 0.7); this.land(wire, true, color, strong ? 1.5 : 0.5);
    } });
  }

  /** The AI model's reply comes home as a stream, and every bead of it lands. */
  private reply(seconds: number, ok: boolean): void {
    const color = ok ? LIGHT.saved : LIGHT.stop, w = this.line;
    this.crystal.pulse(3); this.crystal.shell.hit(w.ends[3], color, 2);
    this.rings.open(this.crystal.group.position, 3.6, color, 1, 0.8);
    this.streaks.burst(this.crystal.group.position, 46, 6, color, { fall: 0.2, life: 0.7 });
    w.send({ color, seconds, back: true, beads: true, gain: 2.1, tail: 0.3, arrive: () => {
      this.kernel.feel(color, 0.8); this.kernel.work();
      for (let i = 0; i < 4; i++) this.later(i * 0.09, () => { this.kernel.hit(w.ends[0], color, 1.1); this.land(w, true, color, 0.9); });
    } });
  }

  private calling(pid: number, on: boolean): void {
    if (on) this.out.add(pid); else this.out.delete(pid);
    this.down.get(pid)?.flow(on ? LIGHT.model : null, false, 0.75);
    this.line.flow(this.out.size ? LIGHT.model : null);
  }

  apply(e: Trace): void {
    switch (e.k) {
      case "boot":
        this.resting = false; this.target = 1; this.broken = false; this.replayed = 0;
        this.kernel.feel(LIGHT.ask, 1.4);
        if (e.recovered) this.revive(); else this.floor.ring(v(), LIGHT.ask, 1.3);
        break;

      case "proc": {
        const waits = e.waiting_on ?? "";
        const look: Look = e.state === "Finished" ? "done" : e.state === "Failed" ? "failed"
          : e.state === "Running" || e.state === "Ready" ? "running"
          : waits.startsWith("model") || waits.startsWith("tool") ? "calling" : "waiting";
        const was = this.looks.get(e.pid);
        this.looks.set(e.pid, look);
        let a = this.agents.get(e.pid);
        if (e.publishes?.length && !this.offers.has(e.pid)) { // comes a moment after the agent itself
          this.offers.set(e.pid, e.publishes);
          if (a) { a.makes = e.publishes; this.arrange(); }
        }
        if (!a) {
          const m: Member = { pid: e.pid, parent: e.parent, state: e.state, makes: e.publishes ?? [], needs: e.subscribes ?? [] };
          const first = e.parent === null;
          // Let the parent's request reach the kernel before the child appears.
          if (first) { this.join(m, false); this.onScene(); }
          else this.act(e.parent!, 0.5, () => { if (!this.agents.has(e.pid)) this.join(m, false).look = this.looks.get(e.pid) ?? look; });
          this.free.set(e.pid, Math.max(this.free.get(e.pid) ?? 0, (this.free.get(e.parent ?? e.pid) ?? this.clock) + (first ? 1.5 : 1.7)));
          a = this.agents.get(e.pid);
          if (a) a.look = look;
        } else {
          if (!this.reviving.has(e.pid)) a.shell.mend();
          this.act(e.pid, 0, () => { const x = this.agents.get(e.pid); if (x) x.look = look; });
        }
        if (look === "done" && was !== "done" && e.parent !== null && was !== undefined)
          this.act(e.pid, 0.6, (s) => {
            const at = this.agents.get(e.pid)?.at;
            if (at) { this.floor.ring(at, LIGHT.saved, 1); this.rings.open(at, 2.6, LIGHT.saved, 1.1, 0.8); this.streaks.burst(at, 40, 4.5, LIGHT.saved, { life: 0.8 }); }
            this.kin.get(e.pid)?.send({ color: LIGHT.saved, seconds: Math.max(0.5, s), back: true, gain: 1.9, tail: 0.3,
              arrive: () => { const p = this.agents.get(e.parent!), w = this.kin.get(e.pid); if (p && w) { p.fire(LIGHT.saved, 0.8); p.knock(w.heading(true, v()), 1.6); this.land(w, true, LIGHT.saved, 1); } } });
          });
        if (e.state === "Running") {
          if (!this.running.has(e.pid)) this.clockLine.send({ color: LIGHT.ask, seconds: 0.3, gain: 1.2 });
          this.running.add(e.pid); this.pyramid.touch(this.running.size - 1);
        } else this.running.delete(e.pid);
        this.pyramid.running = this.running.size;
        break;
      }

      case "call":
        if (e.op === "log") break;
        this.expects(e.pid, e.op, e.detail);
        this.act(e.pid, 0.38, (s) => {
          this.ask(e.pid, s);
          if (e.op === "spawn") this.say(`start ${e.detail}`, "ask", this.down.get(e.pid)!, s * 1.6);
        });
        if (e.op === "memory") this.act(e.pid, 0.4, (s) => {
          const keep = e.tool_op === "store" || e.tool_op === "remember";
          this.say(`${keep ? "remember" : "look up"} ${e.detail}`, "signal", this.recallLine, 0.9);
          this.memory.expect(keep, s);
          this.recallLine.send({ color: LIGHT.signal, seconds: s, back: !keep, gain: 2, tail: 0.28, arrive: () => { this.memory.touch(keep); this.land(this.recallLine, !keep, LIGHT.signal, 1.3); } });
        });
        break;

      case "intent": // written down before it is sent
        this.act(e.pid, 0.12, (s) => this.pen.send({ color: LIGHT.ask, seconds: s * 2, gain: 0.9 }));
        if (e.target.startsWith("model")) this.act(e.pid, 0, () => this.calling(e.pid, true));
        else this.act(e.pid, 0.4, (s) => this.shelf.send({ color: LIGHT.ask, seconds: s, gain: 1.6, arrive: () => this.land(this.shelf, false, LIGHT.ask, 0.8) }));
        break;

      case "courier": {
        const pod = new Courier(e.key, this.lanes++);
        this.pods.set(e.key, pod);
        if (e.pid !== null) this.podOf.set(e.pid, e.key);
        this.root.add(pod.mesh);
        this.act(e.pid ?? 0, 0.1, () => {
          pod.speed = 1 / 0.75; this.kernel.hit(this.line.ends[0], LIGHT.model, 1.1);
          this.line.send({ color: LIGHT.model, seconds: 0.75, gain: 2, tail: 0.3, arrive: () => {
            this.crystal.pulse(-2.4); this.crystal.shell.hit(this.line.ends[3], LIGHT.model, 2); this.land(this.line, false, LIGHT.model, 1.6);
          } });
        });
        break;
      }

      case "adopt": // the answer was waiting outside the kernel
        this.podOf.set(e.pid, e.key);
        if (!this.pods.has(e.key)) {
          const late = new Courier(e.key, this.lanes++);
          late.speed = 1; late.state = "held";
          this.pods.set(e.key, late); this.root.add(late.mesh);
        }
        this.say("already answered", "saved", this.line, 1.2, true);
        break;

      case "model": {
        const key = this.podOf.get(e.pid), pod = key ? this.pods.get(key) : undefined;
        if (key) this.landed.add(key);
        this.act(e.pid, 0.5, (s) => {
          this.calling(e.pid, false);
          pod?.home(s, () => { pod.state = "gone"; });
          this.reply(s, e.ok);
        });
        break;
      }

      case "tool":
        if (e.path) this.act(e.pid, 0.35, (s) => {
          if (e.op === "write") { this.tiles.touch(e.path!); this.floor.ring(this.tiles.group.position, LIGHT.saved, 0.7); }
          this.say(`${e.op} ${e.path}`, "saved", this.shelf, 1, e.op !== "write");
          this.shelf.send({ color: LIGHT.saved, seconds: s, back: true, gain: 1.7, arrive: () => this.land(this.shelf, true, LIGHT.saved, 0.8) });
        });
        break;

      case "journal": {
        if (e.op === "log") break; // the page does not count these as steps either
        const big = e.op === "request_model" || e.op === "wait_all";
        this.act(e.pid, 0.24, (s) => this.pen.send({ color: LIGHT.saved, seconds: s, gain: 1.8, arrive: () => this.saved(e.op) }));
        this.act(e.pid, 0.34, (s) => this.answer(e.pid, s, big ? LIGHT.saved : LIGHT.ask, big));
        break;
      }

      case "event":
        if (KERNEL_EVENTS.has(e.type) || e.pid === null) break;
        for (const pid of e.woke) this.act(e.pid, 0.2, () => this.signal(e.pid!, pid, e.type));
        break;

      case "replay": { // read back, not done again
        const i = this.replayed++;
        this.expects(e.pid, e.op, e.detail);
        this.act(e.pid, 0.1, () => {
          this.journal.recall(i);
          this.pen.send({ color: LIGHT.saved, seconds: 0.16, back: true, gain: 1.4 });
          this.kernel.feel(LIGHT.ask, 0.3); this.kernel.work();
          this.answer(e.pid, 0.24, LIGHT.saved, e.op === "request_model");
        });
        break;
      }

      case "log":
        if (e.kind === "denied" && e.pid !== null) this.act(e.pid, 0.4, (s) => this.ask(e.pid!, s, false));
        if (e.kind === "recover" && e.message.includes("caught up")) this.later(0.6, () => this.journal.doneReading());
        break;

      case "done":
        this.later(1.0, () => this.finale(e.files.some((f) => f.startsWith("answer"))));
        break;
    }
  }

  /** One agent's announcement, along the wire to whoever was waiting for it. */
  private signal(from: number, to: number, text: string): void {
    const w = this.links.get(`${from}>${to}`);
    if (w) this.say(text, "signal", w, 1.0);
    this.hand(from, to);
  }
  private hand(from: number, to: number): void {
    const w = this.links.get(`${from}>${to}`), hit = (): void => {
      const a = this.agents.get(to);
      if (!a) return;
      a.fire(LIGHT.signal, 1.6); a.shell.hit(w?.ends[3] ?? a.at, LIGHT.signal, 1.9); this.floor.ring(a.at, LIGHT.signal, 1);
      if (w) { a.knock(w.heading(false, v()), 3); this.land(w, false, LIGHT.signal, 1.9); }
    };
    this.agents.get(from)?.fire(LIGHT.signal, 1.2);
    if (!w) { hit(); return; }
    w.send({ color: LIGHT.signal, seconds: 0.9, gain: 2.6, tail: 0.38, arrive: hit });
  }

  private finale(answered: boolean): void {
    for (const p of this.pods.values()) p.state = "gone";
    this.out.clear(); this.line.flow(null);
    // Everything that was saved runs back through the kernel and out to every agent.
    this.journal.sweep(0.9);
    this.pen.send({ color: LIGHT.saved, seconds: 0.5, back: true, beads: true, gain: 2, tail: 0.4, arrive: () => {
      this.locked(this.kernel.group.position, LIGHT.saved, 1.2); this.kernel.feel(LIGHT.saved, 1);
      for (let i = 0; i < 3; i++) this.kernel.work();
    } });
    const team = [...this.agents.values()].sort((a, b) => a.at.x - b.at.x);
    team.forEach((a, i) => this.later(0.5 + 0.13 * i, () => this.down.get(a.pid)?.send({ color: LIGHT.saved, seconds: 0.4, back: true, gain: 2.2, tail: 0.34, arrive: () => {
      a.fire(LIGHT.saved, 1.6); a.shell.hit(this.down.get(a.pid)!.ends[0], LIGHT.saved, 2); a.knock(UP, 3);
      this.rings.open(a.at, 2.8, LIGHT.saved, 1.3, 0.9); this.streaks.burst(a.at, 60, 6, LIGHT.saved, { life: 1, fall: 0.9 }); this.floor.ring(a.at, LIGHT.saved, 1);
    } })));
    if (!answered) return;
    this.later(1.1 + 0.13 * team.length, () => {
      this.tiles.answer(); this.shelf.send({ color: LIGHT.signal, seconds: 0.5, gain: 2.4, tail: 0.35, arrive: () => this.land(this.shelf, false, LIGHT.signal, 2) });
      this.exit.grow(0.7, () => {
        this.say("your answer", "signal", this.exit, 1.4);
        this.exit.send({ color: LIGHT.signal, seconds: 0.9, gain: 2.8, tail: 0.5, beads: true });
        this.exit.flow(LIGHT.signal);
      });
    });
  }

  /** A step is on disk: its bar shoots up and shoves the rest. */
  private saved(op: string): void {
    this.journal.write(op);
    const at = this.journal.port.getWorldPosition(v()), big = op === "request_model";
    this.rings.open(at, big ? 1.5 : 0.8, LIGHT.saved, big ? 1.2 : 0.6, 0.55, UP);
    this.streaks.burst(at, big ? 26 : 9, big ? 4.5 : 2.6, LIGHT.saved, { aim: UP, spread: 0.5, life: 0.6, fall: 2.4 });
    if (big) this.floor.ring(at, LIGHT.saved, 0.7);
  }

  // -- the crash ------------------------------------------------------------

  /** What dies with the kernel. Not here: journal, files, memory, couriers, the model. */
  private breakable(f: (s: Shell) => void): void {
    this.kernel.each(f); f(this.gate.shell); this.pyramid.each(f);
  }

  /** kill -9, in slow motion. Only what is on disk, or outside, keeps its light. */
  crash(): void {
    this.beats = []; this.free.clear(); this.tags.length = 0;
    for (const [pid, look] of this.looks) { const a = this.agents.get(pid); if (a) a.look = look; }
    this.target = 0; this.broken = true; this.flicker = 1; this.shake = 1; this.pace = 0.1; this.flashing = 1;
    this.alarm.intensity = 700;
    this.running.clear(); this.pyramid.running = 0; this.out.clear(); this.reviving.clear();
    for (const w of this.all()) { w.flow(null); if (w !== this.line) w.clear(); }
    for (const w of [...this.down.values(), ...this.kin.values(), ...this.links.values()]) if (w.grown < 1) w.grow(0.02);
    const k = this.kernel.group.position;
    this.breakable((s) => s.shatter());
    this.streaks.burst(k, 420, 15, LIGHT.stop, { fall: 2.2, life: 1.5, size: 0.022 });
    this.streaks.burst(k, 160, 24, LIGHT.signal, { fall: 1, life: 0.9, size: 0.026 });
    this.rings.open(k, 11, LIGHT.stop, 2.2, 1.0); this.rings.open(k, 7, LIGHT.signal, 1.6, 0.6, v(0.2, 1, 0.1));
    this.shocks.push({ at: k.clone(), age: 0, gain: 1.5 });
    this.floor.ring(v(), LIGHT.stop, 2.8);
    // It takes the agents with it: the blast runs up each wire, and each one goes when it arrives.
    for (const a of this.agents.values()) {
      if (a.look === "done") continue; // it had already finished and exited
      a.appear();
      const wire = this.down.get(a.pid), blow = (): void => {
        a.shell.shatter();
        this.streaks.burst(a.group.position, 130, 11, LIGHT.stop, { fall: 2.2, life: 1.3, size: 0.02 });
        this.streaks.burst(a.group.position, 40, 16, LIGHT.signal, { fall: 1, life: 0.7, size: 0.022 });
        this.rings.open(a.group.position, 4, LIGHT.stop, 1.6, 0.8);
        this.floor.ring(a.at, LIGHT.stop, 1.8);
      };
      if (wire) wire.send({ color: LIGHT.stop, seconds: 0.075, back: true, gain: 3, tail: 0.4, arrive: blow }); else blow();
    }
    for (const [key, pod] of this.pods) {
      if (pod.speed === 0) pod.speed = 1.4;
      if (this.landed.has(key)) pod.home(0.4, () => { pod.state = "gone"; });
    }
  }

  private repair(): void {
    this.broken = false;
    this.breakable((s) => s.mend());
    for (const a of this.agents.values()) a.shell.mend();
  }

  /** What was saved puts everything back: light runs from the journal to the kernel, then out to each agent. */
  private revive(): void {
    this.broken = false;
    const dead = [...this.agents.values()].filter((a) => a.shell.broken).sort((a, b) => a.at.x - b.at.x);
    dead.forEach((a, i) => { this.reviving.add(a.pid); this.free.set(a.pid, this.clock + 1.3 + i * 0.12); });
    this.journal.sweep(0.45);
    this.pen.send({ color: LIGHT.saved, seconds: 0.5, back: true, beads: true, gain: 2.4, tail: 0.45, arrive: () => {
      this.breakable((s) => s.mend());
      this.streaks.gather(this.kernel.group.position, 200, 6, LIGHT.saved, 1, 0.4);
      this.floor.ring(v(), LIGHT.saved, 1.6);
      dead.forEach((a, i) => this.later(0.12 * i, () => {
        const wire = this.down.get(a.pid), mend = (): void => { this.reviving.delete(a.pid); a.shell.mend(); this.streaks.gather(a.at, 80, 4, LIGHT.saved, 0.9, 0.4); };
        if (wire) wire.send({ color: LIGHT.saved, seconds: 0.35, back: true, gain: 2.2, tail: 0.34, arrive: mend }); else mend();
      }));
    } });
  }

  /** What is really on disk, for when the crash cut the picture short. */
  settle(entries: number, files: string[], facts: number): void {
    this.journal.set(entries); this.memory.set(facts);
    for (const f of files) if (!this.tiles.has(f)) this.tiles.touch(f);
  }

  /** A courier that outlived the crash got its answer: bring it home to wait. */
  courierHome(key: string): void {
    const pod = this.pods.get(key);
    if (pod && (pod.state === "out" || pod.state === "there")) pod.home(1.3);
  }

  // -- every frame ----------------------------------------------------------

  private *all(): Generator<Wire> {
    yield this.line; yield this.pen; yield this.shelf; yield this.recallLine; yield this.clockLine; yield this.entry; yield this.exit;
    yield* this.down.values(); yield* this.kin.values(); yield* this.links.values(); yield* this.fading;
  }

  /** From the surface of one sphere to the surface of another, bowing by `up`. */
  private between(w: Wire, from: Agent, to: Agent, up: number, side: number): void {
    const [p, q, r, s] = w.ends;
    this.a.copy(to.group.position).sub(from.group.position).normalize();
    p.copy(from.group.position).addScaledVector(this.a, from.radius * 1.02); s.copy(to.group.position).addScaledVector(this.a, -to.radius * 1.02);
    q.lerpVectors(p, s, 0.3); r.lerpVectors(p, s, 0.7);
    q.y += up; r.y += up; q.z += side; r.z += side;
  }

  private run(): void {
    const k = this.kernel.group.position, half = KernelCube.SIZE / 2, sag = this.slack;
    for (const [pid, w] of this.down) {
      const a = this.agents.get(pid);
      if (!a) continue;
      const p = a.group.position, flat = Math.hypot(p.x, p.z) || 1, dx = p.x / flat, dz = p.z / flat;
      this.a.set(dx * 2.2, -3.2, dz * 2.2).sub(this.b.set(dx * 1.2, 0, dz * 1.2)).normalize();
      w.ends[0].copy(p).add(this.b.set(-dx * 0.45, -0.9, -dz * 0.45).normalize().multiplyScalar(a.radius));
      w.ends[1].copy(w.ends[0]).add(this.b.set(-dx * 0.5, -1.5 - sag, -dz * 0.5));
      w.ends[2].set(k.x + dx * 1.15, k.y + half + 2.1 - sag * 1.6, k.z + dz * 1.15);
      w.ends[3].set(k.x + dx * 0.62, k.y + half + 0.03, k.z + dz * 0.62);
    }
    for (const [pid, w] of this.kin) {
      const a = this.agents.get(pid), parent = a?.parent != null ? this.agents.get(a.parent) : undefined;
      if (a && parent) this.between(w, parent, a, 0.5 + a.at.distanceTo(parent.at) * 0.13 - sag * 2, 0);
    }
    for (const [id, w] of this.links) {
      const [f, t] = id.split(">").map((x) => this.agents.get(Number(x)));
      if (f && t) this.between(w, f, t, -0.25 - sag * 1.5, 0.25);
    }
    const set = (w: Wire, a: Vector3, b: Vector3, c: Vector3 | [number, number, number], d: Vector3): void => {
      w.ends[0].copy(a); w.ends[1].copy(b); if (Array.isArray(c)) w.ends[2].set(...c); else w.ends[2].copy(c); w.ends[3].copy(d);
    };
    const c = this.crystal.group.position;
    set(this.line, v(k.x + half, k.y + 0.45, k.z - 0.5), v(k.x + 3.6, k.y + 0.7, k.z - 0.8), [c.x - 4.2, c.y + 0.6, c.z + 1.4], v(c.x - Crystal.R * 0.86, c.y + 0.1, c.z + 0.4));
    this.journal.port.getWorldPosition(this.a);
    set(this.pen, v(k.x, k.y - half * 0.4, k.z + half), v(k.x, k.y - half * 0.4, k.z + half + 2.4), [this.a.x * 0.8, this.a.y + 1.8, this.a.z - 1], this.a);
    this.tiles.port.getWorldPosition(this.a);
    set(this.shelf, v(k.x + half, k.y - 0.5, k.z + 0.5), v(k.x + 2.4, k.y - 0.6, k.z + 0.9), [this.a.x - 1.6, this.a.y + 0.2, this.a.z], this.a);
    this.memory.port.getWorldPosition(this.a);
    set(this.recallLine, v(k.x - half, k.y - 0.2, k.z - 0.3), v(k.x - 2.4, k.y - 0.1, k.z - 0.6), [this.a.x + 1.8, this.a.y + 0.3, this.a.z], this.a);
    this.pyramid.port.getWorldPosition(this.a);
    set(this.clockLine, this.a, this.b.copy(this.a).add(v(1, 0.7, -0.2)), [k.x - 2, k.y - 0.7, k.z + 1], v(k.x - half, k.y - 0.6, k.z + 0.6));
    const lead = [...this.agents.values()].find((a) => a.parent === null);
    const px = lead ? lead.group.position : this.b.set(FIRST, LEVEL, -0.3), r = lead?.radius ?? 1;
    set(this.entry, v(px.x - 9, px.y + 2.6, px.z + 1.5), v(px.x - 5.5, px.y + 1.9, px.z + 0.8), [px.x - 3, px.y + 0.1, px.z], v(px.x - r, px.y, px.z));
    this.tiles.exit.getWorldPosition(this.a);
    set(this.exit, this.a, v(this.a.x + 2, this.a.y + 0.6, this.a.z + 0.4), [this.a.x + 5, this.a.y + 2.4, this.a.z + 1.5], v(this.a.x + 9, this.a.y + 3.6, this.a.z + 2.5));

    this.entryAt.position.copy(this.entry.point(0.62, this.a)); this.lineAt.position.copy(this.line.point(0.5, this.a));
    const link = this.links.values().next().value;
    if (link) this.linkAt.position.copy(link.point(0.5, this.a));
  }

  private idle(): void {
    if (this.clock < this.nextIdle) return;
    this.nextIdle = this.clock + 0.55 + Math.random() * 0.6;
    const team = [...this.agents.values()].filter((a) => a.here && a.look === "running");
    if (this.agents.size < 5 || !team.length) return;
    const a = team[Math.floor(Math.random() * team.length)], roll = Math.random();
    const still = (seconds: number, run: () => void): void => this.later(seconds, () => { if (this.resting) run(); });
    if (roll < 0.5 && this.out.size < 2) { // one whole question, there and back
      this.ask(a.pid, 0.55);
      still(0.6, () => { a.look = "calling"; this.calling(a.pid, true);
        this.line.send({ color: LIGHT.model, seconds: 0.8, gain: 2, tail: 0.3, arrive: () => { this.crystal.pulse(-2.4); this.crystal.shell.hit(this.line.ends[3], LIGHT.model, 2); this.land(this.line, false, LIGHT.model, 1.6); } }); });
      still(2.7, () => { this.calling(a.pid, false); this.reply(0.8, true); });
      still(3.5, () => this.pen.send({ color: LIGHT.saved, seconds: 0.4, gain: 1.8, arrive: () => { if (this.journal.size < 46) this.saved("request_model"); else this.journal.sweep(1.2); } }));
      still(3.6, () => { a.look = "running"; this.answer(a.pid, 0.55, LIGHT.saved, true); });
    } else if (roll < 0.75) {
      const ids = [...this.links.keys()].filter((id) => this.links.get(id)!.grown === 1), id = ids[Math.floor(Math.random() * ids.length)];
      if (id) { const [f, t] = id.split(">").map(Number); this.hand(f, t); }
    } else if (roll < 0.88) {
      this.ask(a.pid, 0.5);
      still(0.5, () => { const add = this.idleFacts < 4; this.memory.expect(add, 0.5);
        this.recallLine.send({ color: LIGHT.signal, seconds: 0.5, back: !add, gain: 2, tail: 0.28, arrive: () => { if (add) this.idleFacts += 1; this.memory.touch(add); this.land(this.recallLine, !add, LIGHT.signal, 1.3); } }); });
    } else { this.ask(a.pid, 0.5); still(0.55, () => this.pen.send({ color: LIGHT.saved, seconds: 0.35, gain: 1.6, arrive: () => { if (this.journal.size < 46) this.saved("log"); } })); still(0.6, () => this.answer(a.pid, 0.4, LIGHT.ask, false)); }
  }
  private idleFacts = 0;

  update(real: number, time: number): void {
    this.pace = damp(this.pace, 1, this.pace < 0.5 ? 0.62 : 2.4, real);
    const dt = real * this.pace;
    this.clock += dt; this.time += dt;
    if (this.resting) this.idle();
    const due = this.beats.filter((b) => b.at <= this.clock);
    if (due.length) {
      this.beats = this.beats.filter((b) => b.at > this.clock);
      due.sort((a, b) => a.at - b.at).forEach((b) => b.run());
    }
    this.power = damp(this.power, this.target, this.target > this.power ? 2.4 : 5.5, dt);
    this.flicker = damp(this.flicker, 0, 2.2, real);
    this.shake = damp(this.shake, 0, 3.2, real);
    this.flashing = damp(this.flashing, 0, 2.2, real);
    this.slack = damp(this.slack, this.broken ? 0.85 : 0, this.broken ? 2 : 4, dt);
    const stutter = this.flicker > 0.06 && Math.sin(time * 61) * Math.sin(time * 37) > 0.25 ? this.flicker : 0;
    const p = Math.min(1, this.power + stutter * 0.7);
    this.alarm.intensity = damp(this.alarm.intensity, 0, 1.9, real);

    const t = this.time, open = this.opened;
    this.breakable((s) => { s.open = open; }); this.memory.each((s) => { s.open = open * 0.6; }); this.crystal.shell.open = open * 0.6;
    this.streaks.update(t); this.rings.update(t);
    this.kernel.update(dt, t, p); this.gate.update(dt, p); this.pyramid.update(dt, p);
    this.memory.update(dt, t); this.tiles.update(dt, t); this.journal.update(dt, t);
    let out = 0;
    for (const [key, pod] of this.pods) {
      pod.update(dt, t, this.line);
      if (pod.state === "there" || (pod.state === "out" && pod.t > 0.85)) out += 1;
      if (pod.moving) this.streaks.burst(pod.mesh.position, 2, 0.5, pod.color, { fall: 0, life: 0.7 });
      if (pod.spent) { this.root.remove(pod.mesh); this.pods.delete(key); }
    }
    this.crystal.waiting = this.resting ? this.out.size : out; this.crystal.update(dt, t);
    this.falling += dt * this.crystal.busy * 70; // while it thinks, light keeps falling into it
    if (this.falling > 4) { this.streaks.gather(this.crystal.group.position, Math.floor(this.falling), 4.2, LIGHT.model, 1.1, 0.2); this.falling = 0; }
    for (const a of [...this.agents.values(), ...this.gone]) { a.shell.open = open; a.update(dt, t, p); a.shell.update(dt); }
    this.gone = this.gone.filter((a) => { if (a.gone) this.root.remove(a.group); return !a.gone; });
    this.root.updateMatrixWorld();
    this.run();

    // Everything bright lights the floor, and the brightest few light the shapes too.
    this.floor.begin(); this.flares.begin();
    this.floor.light(this.kernel.group.position, LIGHT.ask, this.kernel.gain * p);
    this.floor.light(this.crystal.group.position, LIGHT.model, this.crystal.gain);
    for (const a of this.agents.values()) if (a.gain > 0.05) this.floor.light(a.group.position, a.tint, a.gain * 1.3);
    const spots: { at: Vector3; color: Color; gain: number }[] = [];
    for (const w of this.all()) {
      w.power = p; w.update(dt, t);
      if (w.tip(this.a)) { this.streaks.burst(this.a, 3, 1.6, LIGHT.ask, { fall: 0.7, life: 0.5 }); this.flares.add(this.a, LIGHT.signal, 1.5); }
      for (const h of w.heads(this.a)) { this.flares.add(this.a, h.color, h.gain * 1.1); spots.push({ at: this.a.clone(), color: h.color, gain: h.gain }); }
    }
    this.fading = this.fading.filter((w) => { if (w.grown <= 0) this.drop(w); return w.grown > 0; });
    for (const pod of this.pods.values()) if (pod.mesh.visible && pod.state !== "gone") this.flares.add(pod.mesh.position, pod.color, 0.55);
    this.flares.end();
    spots.sort((a, b) => b.gain - a.gain);
    this.lights.forEach((l, i) => {
      const s = spots[i];
      if (s) { l.position.copy(s.at); l.position.z += 0.55; l.position.y += 0.2; l.color.copy(s.color); l.intensity = 4 + s.gain * 2.5; this.floor.light(s.at, s.color, 0.5 + s.gain * 0.4); }
      else l.intensity = damp(l.intensity, 0, 9, dt);
    });
    for (const s of this.shocks) s.age += dt;
    while (this.shocks.length && (this.shocks[0].age > 1.6 || this.shocks.length > 4)) this.shocks.shift();
    this.floor.update(dt, t, 0.35 + 0.65 * p);

    for (const r of this.tags) {
      if (r.t < 1) r.t = Math.min(1, r.t + dt * r.speed); else r.linger -= dt;
      r.fade = Math.min(1, r.fade + dt * 6) * (r.linger < 0.25 ? Math.max(0, r.linger * 4) : 1);
      const s = r.t * r.t * (3 - 2 * r.t);
      r.wire.point(0.1 + 0.8 * (r.back ? 1 - s : s), r.at);
    }
    for (let i = this.tags.length - 1; i >= 0; i--) if (this.tags[i].linger <= 0) this.tags.splice(i, 1);
  }
}
