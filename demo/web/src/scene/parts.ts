import { Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, OctahedronGeometry, Vector3, type BufferGeometry, type Color } from "three";
import { Spring, damp, frame, glow, lamp, plasma, spot } from "./make";
import { LIGHT } from "./palette";
import { Shell } from "./shell";
import { box, cylinder, fracture, gem, hoop, slice } from "./solid";

const QUARTER = Math.PI / 2;

/** The kernel: a solid cube in three storeys. Every request turns one of them, like a lock. */
export class KernelCube {
  static readonly SIZE = 2.3;
  readonly group = new Group();
  readonly top = spot(this.group, 0, 1.75, 0);
  private storeys: Shell[] = [];
  private turns = [0, 1, 2].map(() => new Spring(0, 95, 13));
  private to = [0, 0, 0];
  private next = 0;
  private heart = plasma(new IcosahedronGeometry(0.42, 4), LIGHT.ask, 3.2);
  private size = new Spring(1, 180, 11);
  private tint = LIGHT.ask.clone();
  private flash = 0;
  private was = [0, 0, 0];
  birthTo = 1;

  constructor() {
    const s = KernelCube.SIZE, h = s / 3;
    for (let i = 0; i < 3; i++) {
      const shell = new Shell(fracture(box(s, h, s, 0.28, { top: i < 2, bottom: i > 0 }), 13, 0.45), 1.5, { color: "#10161a", metal: 0.45, line: 0.05, rough: 0.34 });
      shell.mesh.position.y = (i - 1) * h;
      this.storeys.push(shell); this.group.add(shell.mesh);
    }
    this.group.add(this.heart);
  }
  each(f: (s: Shell) => void): void { this.storeys.forEach(f); }
  hit(at: Vector3, color: Color, strength = 1): void { for (const s of this.storeys) s.hit(at, color, strength); }

  /** One storey turns a quarter and locks again. */
  work(): void {
    const i = [1, 2, 0][this.next++ % 3];
    if (Math.abs(this.to[i] - this.turns[i].at) < QUARTER * 1.4) this.to[i] += i % 2 ? -QUARTER : QUARTER;
  }
  feel(color: Color, amount: number): void {
    this.flash = Math.min(2.2, this.flash + amount); this.size.speed -= amount * 0.7;
    if (color === LIGHT.stop) this.tint.copy(color);
  }

  update(dt: number, time: number, power: number): void {
    this.flash = damp(this.flash, 0, 3.4, dt);
    this.tint.lerp(LIGHT.ask, 1 - Math.exp(-2 * dt));
    const alive = this.storeys[1].burst > 0 ? 0 : 1, gain = (1.15 + this.flash * 0.8) * power * alive;
    this.group.scale.setScalar(this.size.update(1, dt));
    this.storeys.forEach((s, i) => {
      s.birth = damp(s.birth, this.birthTo, 1.7, dt);
      if (!s.broken) s.mesh.rotation.y = this.turns[i].update(this.to[i], dt);
      const pace = Math.abs(s.mesh.rotation.y - this.was[i]) / Math.max(dt, 1e-3); this.was[i] = s.mesh.rotation.y;
      s.color.copy(this.tint); s.gain = gain; s.chase = 0.7 * power; s.speed = 0.22 + this.flash * 0.5;
      s.seam = damp(s.seam, Math.min(1.6, pace * 0.35) * power * alive, 9, dt);
      s.update(dt);
    });
    const u = this.heart.material.uniforms, open = this.storeys[1].open;
    u.uTime.value = time; u.uGain.value = 2.4 * open * power; u.uColor.value.copy(this.tint); this.heart.visible = open > 0 && alive > 0;
  }
  get gain(): number { return (0.6 + this.flash) * (this.storeys[1].burst > 0 ? 0 : 1); }
}

/** The permission check: a hoop every request has to pass through. It clenches as it checks. */
export class GateRing {
  static readonly RADIUS = 1.5;
  readonly group = new Group();
  readonly shell: Shell;
  private at = new Vector3();
  private size = new Spring(1, 240, 10);
  private ok = 0;
  private no = 0;

  constructor() {
    this.shell = new Shell(fracture(hoop(GateRing.RADIUS, 0.2, 0.2), 16, 0, (p, o) => o.set(p.x, 0, p.z).setLength(GateRing.RADIUS)),
      0.95, { line: 0.026, heads: 3 });
    this.group.add(this.shell.mesh);
  }

  check(toward: Vector3, allowed: boolean): void {
    this.group.getWorldPosition(this.at);
    const dx = toward.x - this.at.x, dz = toward.z - this.at.z, l = Math.hypot(dx, dz) || 1;
    this.at.x += (dx / l) * GateRing.RADIUS; this.at.z += (dz / l) * GateRing.RADIUS;
    this.shell.hit(this.at, allowed ? LIGHT.saved : LIGHT.stop, allowed ? 0.9 : 2.4);
    this.size.speed -= allowed ? 1.5 : 5;
    if (allowed) this.ok = 1; else this.no = 1;
  }

  update(dt: number, power: number): void {
    this.shell.birth = damp(this.shell.birth, 1, 1.5, dt);
    this.ok = damp(this.ok, 0, 3, dt); this.no = damp(this.no, 0, 1.2, dt);
    this.group.scale.set(this.size.update(1, dt), 1, this.size.at);
    this.shell.color.copy(this.no > 0.05 ? LIGHT.stop : LIGHT.saved);
    this.shell.gain = (0.55 + this.ok * 0.9 + this.no * 2) * power * (this.shell.burst > 0 ? 0 : 1);
    this.shell.chase = 0.9 * power; this.shell.speed = 0.3 + this.ok * 1.3;
    this.shell.update(dt);
  }
}

/** The scheduler: a pyramid in four slices. A slice jumps and spins for every agent given a turn. */
export class Pyramid {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 1.9, 0);
  readonly port = spot(this.group, 0, 0.75, 0);
  private slices: Shell[] = [];
  private lit = [0, 0, 0, 0];
  private held = [0, 0, 0, 0];
  private spin = [0, 1, 2, 3].map(() => new Spring(0, 70, 11));
  private hop = [0, 1, 2, 3].map(() => new Spring(0, 160, 12));
  private to = [0, 0, 0, 0];
  running = 0;

  constructor() {
    for (let i = 0; i < 4; i++) {
      const low = 0.98 - i * 0.235, high = low - 0.2;
      const s = new Shell(fracture(slice(low, Math.max(high, 0.03), 0.33), 5, 0.3), 0.7, { line: 0.03 });
      this.slices.push(s); this.group.add(s.mesh);
    }
  }
  each(f: (s: Shell) => void): void { this.slices.forEach(f); }
  /** An agent often runs for microseconds. Keep its slice lit long enough to see. */
  touch(slice: number): void {
    const i = Math.min(3, slice);
    this.held[i] = 0.8; this.hop[i].speed = Math.max(this.hop[i].speed, 2.2);
    if (this.to[i] - this.spin[i].at < QUARTER) this.to[i] += QUARTER;
  }
  update(dt: number, power: number): void {
    let up = 0;
    this.slices.forEach((s, i) => {
      s.birth = damp(s.birth, 1, 1.6, dt);
      this.held[i] = Math.max(0, this.held[i] - dt);
      this.lit[i] = damp(this.lit[i], i < this.running || this.held[i] > 0 ? 1 : 0, 9, dt);
      up = Math.max(0, up + this.hop[i].update(0, dt)); // whatever sits above rides along
      s.color.copy(LIGHT.ask); s.gain = (0.4 + this.lit[i] * 1.6) * power * (s.burst > 0 ? 0 : 1); s.chase = this.lit[i] * power; s.speed = 0.8;
      s.mesh.position.y = 0.2 + i * 0.37 + up;
      if (!s.broken) s.mesh.rotation.y = this.spin[i].update(this.to[i], dt);
      s.update(dt);
    });
  }
}

/** Shared memory: a cylinder of discs. It opens to take a fact in, and that disc stays lit. It is on disk, so it keeps its light. */
export class MemoryCylinder {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.45, 0);
  readonly port = spot(this.group, 0.86, 1.0, 0);
  private static readonly CELLS = 5;
  private discs: Shell[] = [];
  private lit = Array<number>(MemoryCylinder.CELLS).fill(0);
  private lift = Array.from({ length: MemoryCylinder.CELLS }, () => new Spring(0, 120, 13));
  private gap = Array<number>(MemoryCylinder.CELLS).fill(0);
  private facts = 0;
  private heat = 0;

  constructor() {
    const g = fracture(cylinder(0.86, 0.36), 7, 0.35);
    for (let i = 0; i < MemoryCylinder.CELLS; i++) {
      const s = new Shell(g, 0.8, { line: 0.032 });
      this.discs.push(s); this.group.add(s.mesh);
    }
  }
  each(f: (s: Shell) => void): void { this.discs.forEach(f); }
  private slot(): number { return Math.min(MemoryCylinder.CELLS, Math.max(1, this.facts)) - 1; }
  /** Open up for a light that is on its way. */
  expect(add: boolean, seconds: number): void { this.gap[Math.min(MemoryCylinder.CELLS - 1, this.slot() + (add && this.facts ? 1 : 0))] = seconds + 0.18; }
  touch(add: boolean): void {
    this.heat = 1; if (add) this.facts += 1;
    const s = this.discs[this.slot()];
    s.hit(this.port.getWorldPosition(new Vector3()), LIGHT.signal, 1.8); s.seal = 0.4;
  }
  set(facts: number): void { this.facts = facts; }
  update(dt: number, time: number): void {
    this.heat = damp(this.heat, 0, 1.4, dt);
    let up = 0;
    this.discs.forEach((s, i) => {
      s.birth = damp(s.birth, 1, 1.6, dt);
      this.gap[i] = Math.max(0, this.gap[i] - dt);
      this.lit[i] = damp(this.lit[i], i < this.facts ? 1 : 0, 4, dt);
      const own = this.lift[i].update(this.gap[i] > 0 ? 0.26 : 0, dt);
      s.mesh.position.y = 0.21 + i * 0.4 + up + own; up += own * 2;
      s.color.copy(LIGHT.signal); s.chase = this.lit[i] * (0.35 + this.heat); s.speed = 0.25;
      s.gain = 0.34 + this.lit[i] * (0.95 + this.heat * 0.8 + Math.sin(time * 1.3 + i) * 0.1);
      s.update(dt);
    });
  }
}

/** Files: one flat slab for each. It drops in, flips and lands on the stack. The answer is the bright one. */
export class Tiles {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.5, 0);
  readonly port = spot(this.group, -0.7, 0.5, 0);
  readonly exit = spot(this.group, 0.7, 0.9, 0);
  private tiles = new Map<string, { s: Shell; heat: number; y: number; fall: Spring; flip: number }>();
  private base: Mesh<BufferGeometry, MeshBasicMaterial>;
  private heat = 0;
  private static shape = fracture(box(1.3, 0.14, 1.3, 0.33), 7, 0.2);

  constructor() {
    this.base = new Mesh(frame(1.5, 0.05, 1.5, 0.03), lamp(LIGHT.saved));
    this.base.position.y = 0.06;
    this.group.add(this.base);
  }
  get count(): number { return this.tiles.size; }
  has(name: string): boolean { return this.tiles.has(name); }
  touch(name: string): void {
    this.heat = 1;
    let t = this.tiles.get(name);
    if (!t) {
      const s = new Shell(Tiles.shape, 0.9, { line: 0.03 });
      s.birth = 1;
      t = { s, heat: 0, y: 0.35 + this.tiles.size * 0.32, fall: new Spring(3.4, 60, 9), flip: 1 };
      s.mesh.position.y = 9; // set for real on the next frame
      this.tiles.set(name, t); this.group.add(s.mesh);
      for (const other of this.tiles.values()) if (other !== t) other.fall.speed -= 1.6;
    }
    t.heat = 1.6;
    t.s.hit(this.port.getWorldPosition(new Vector3()), LIGHT.saved, 1.4);
  }
  answer(): void { for (const [n, t] of this.tiles) if (n.startsWith("answer")) { t.heat = 3; t.flip = 1; t.fall.speed = 6; } }
  clear(): void { for (const t of this.tiles.values()) this.group.remove(t.s.mesh); this.tiles.clear(); }
  update(dt: number, time: number): void {
    this.heat = damp(this.heat, 0, 2, dt);
    glow(this.base.material, LIGHT.saved, 0.3 + this.heat * 1.4);
    let i = 0;
    for (const [name, t] of this.tiles) {
      const star = name.startsWith("answer");
      t.heat = damp(t.heat, 0, 1.4, dt); t.flip = damp(t.flip, 0, 4.2, dt);
      t.s.mesh.position.y = t.y + Math.max(-0.05, t.fall.update(0, dt)) + Math.sin(time * 1.1 + i) * 0.02 + (star ? 0.16 : 0);
      t.s.mesh.rotation.set(t.flip * Math.PI * 2, (i % 2 ? 0.1 : -0.08) + t.flip * 2, 0);
      t.s.color.copy(star ? LIGHT.signal : LIGHT.saved); t.s.gain = (star ? 1.3 : 0.85) + t.heat * 0.8;
      t.s.chase = star ? 0.9 : 0.3; t.s.speed = 0.4;
      t.s.update(dt); i++;
    }
  }
}

/** The AI model: a solid crystal, somewhere else. Its light never depends on the kernel. */
export class Crystal {
  static readonly R = 1.75;
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.15, 0);
  readonly shell: Shell;
  waiting = 0;
  busy = 0;
  private size = new Spring(1, 120, 8);
  private spin = 0;

  constructor() {
    this.shell = new Shell(fracture(gem(new IcosahedronGeometry(Crystal.R, 0), 0.45), 24, 0.45), 1.75, { color: "#0b111d", metal: 0.1, rough: 0.55, line: 0.05, heads: 2 });
    this.group.add(this.shell.mesh);
  }
  /** A question arriving, or an answer leaving. */
  pulse(force: number): void { this.size.speed += force; }
  update(dt: number, time: number): void {
    this.shell.birth = damp(this.shell.birth, 1, 1.3, dt);
    this.busy = damp(this.busy, Math.min(1, this.waiting * 0.6), 4, dt);
    this.spin += dt * (0.12 + this.busy * 1.5);
    this.shell.mesh.rotation.set(Math.sin(time * 0.3) * 0.2, this.spin, 0);
    this.group.scale.setScalar(this.size.update(1 + this.busy * 0.05 * Math.sin(time * 9), dt));
    this.shell.color.copy(LIGHT.model); this.shell.gain = 1.15 + this.busy * 1.3; this.shell.chase = 0.4 + this.busy * 1.6; this.shell.speed = 0.25 + this.busy * 0.9;
    this.shell.update(dt);
  }
  get gain(): number { return 0.5 + this.busy * 1.3; }
}

export type PodState = "out" | "there" | "back" | "held" | "gone";
const small = fracture(gem(new OctahedronGeometry(0.21, 0), 0.2), 4, 0.2);

/** A courier: carries one call out and its answer home, on its own power. */
export class Courier {
  readonly mesh: Mesh;
  readonly shell: Shell;
  readonly color = LIGHT.model.clone();
  state: PodState = "out";
  t = 0;
  speed = 0;
  private then?: () => void;

  constructor(readonly key: string, readonly lane: number) {
    this.shell = new Shell(small, 0.2, { line: 0.022 });
    this.shell.birth = 1; this.mesh = this.shell.mesh; this.mesh.visible = false;
  }
  get moving(): boolean { return this.speed > 0 && ((this.state === "out" && this.t < 1) || this.state === "back"); }
  home(seconds: number, then?: () => void): void {
    this.then = then ?? this.then;
    if (this.state === "held") { this.then?.(); return; }
    if (this.state === "back") return;
    this.state = "back"; this.speed = 1 / seconds;
  }
  update(dt: number, time: number, track: { point(t: number, out: Vector3): Vector3 }): void {
    if (this.speed === 0) { this.shell.birth = 0; this.shell.update(dt); return; }
    if (this.state === "out") { this.t = Math.min(1, this.t + dt * this.speed); if (this.t >= 1) this.state = "there"; }
    else if (this.state === "back") {
      this.t = Math.max(0, this.t - dt * this.speed);
      if (this.t <= 0) { this.state = "held"; const f = this.then; this.then = undefined; f?.(); }
    }
    this.shell.birth = damp(this.shell.birth, this.state === "gone" ? 0 : 1, 9, dt);
    const s = this.t * this.t * (3 - 2 * this.t), at = track.point(0.06 + s * 0.88, this.mesh.position);
    const turn = this.lane * 1.26 + time * 1.6; // several at once circle the wire instead of overlapping
    at.y += Math.sin(turn) * 0.38; at.z += Math.cos(turn) * 0.38;
    this.color.lerp(this.state === "back" || this.state === "held" ? LIGHT.saved : LIGHT.model, 1 - Math.exp(-7 * dt));
    this.mesh.rotation.y += dt * (this.moving ? 14 : 4);
    this.shell.color.copy(this.color); this.shell.gain = 2.2;
    this.shell.update(dt);
  }
  get spent(): boolean { return this.state === "gone" && this.shell.birth < 0.03; }
}
