import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, Group,
  IcosahedronGeometry, LineSegments, Mesh, MeshBasicMaterial, OctahedronGeometry, ShaderMaterial, Sprite,
  RingGeometry, SpriteMaterial, TorusGeometry, Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { damp, frame, glow, halo, lamp, plasma, spot } from "./make";
import { LIGHT } from "./palette";
import { Shell, finer, plates } from "./shell";

/** The kernel: a dark cube with a light turning inside it. */
export class KernelCube {
  static readonly SIZE = 2.3;
  readonly group = new Group();
  readonly shell: Shell;
  readonly top = spot(this.group, 0, 1.75, 0);
  private inner = [0.98, 0.62].map((s) => new Mesh(frame(s, s, s, s * 0.035), lamp(LIGHT.ask)));
  private heart = plasma(new OctahedronGeometry(0.36, 2), LIGHT.ask, 3.2);
  private corona = new Sprite(new SpriteMaterial({ map: halo, blending: AdditiveBlending, depthWrite: false, transparent: true }));
  private tint = LIGHT.ask.clone();
  private flash = 0;
  birthTo = 1;

  constructor() {
    const s = KernelCube.SIZE;
    this.shell = new Shell(plates(new BoxGeometry(s, s, s, 5, 5, 5), 2), 1.5, { color: "#4a565f", metal: 0.55, rough: 0.42, fit: 0.9 });
    this.group.add(this.shell.mesh, ...this.inner, this.heart, this.corona);
  }

  feel(color: Color, amount: number): void {
    this.flash = Math.min(2.4, this.flash + amount);
    if (color === LIGHT.stop) this.tint.copy(color);
  }

  update(dt: number, time: number, power: number): void {
    this.shell.birth = damp(this.shell.birth, this.birthTo, 1.6, dt);
    this.flash = damp(this.flash, 0, 3.4, dt);
    this.tint.lerp(LIGHT.ask, 1 - Math.exp(-2 * dt));
    const alive = this.shell.burst > 0 ? 0 : 1, gain = (0.62 + this.flash * 0.75) * power * alive * this.shell.birth;
    this.shell.color.copy(this.tint); this.shell.gain = gain * 0.8; this.shell.busy = 0.25 * power;
    this.inner.forEach((m, i) => {
      m.rotation.x += dt * (i ? -1.1 : 0.55) * (0.3 + power) * (1 + this.flash);
      m.rotation.y += dt * (i ? 0.8 : -0.7) * (0.3 + power) * (1 + this.flash);
      glow(m.material, this.tint, gain * 2.4); m.visible = gain > 0.01;
    });
    const u = this.heart.material.uniforms;
    u.uTime.value = time; u.uGain.value = gain * 2.2; u.uColor.value.copy(this.tint); this.heart.visible = gain > 0.01;
    this.corona.scale.setScalar(4.6 + this.flash * 2); glow(this.corona.material, this.tint, gain * 0.24);
    this.shell.update(dt, time);
  }
  get gain(): number { return (0.6 + this.flash) * (this.shell.burst > 0 ? 0 : 1); }
}

/** The permission check: a ring every request has to pass through. */
export class GateRing {
  static readonly RADIUS = 1.5;
  readonly group = new Group();
  readonly shell: Shell;
  private at = new Vector3();
  private ok = 0;
  private no = 0;

  constructor() {
    const g = new TorusGeometry(GateRing.RADIUS, 0.115, 5, 64).rotateX(-Math.PI / 2);
    this.shell = new Shell(plates(g, 2), 0.95, { color: "#b3ada0", rough: 0.36, fit: 0.84 });
    this.group.add(this.shell.mesh);
  }

  check(toward: Vector3, allowed: boolean): void {
    this.group.getWorldPosition(this.at);
    const dx = toward.x - this.at.x, dz = toward.z - this.at.z, l = Math.hypot(dx, dz) || 1;
    this.at.x += (dx / l) * GateRing.RADIUS; this.at.z += (dz / l) * GateRing.RADIUS;
    this.shell.hit(this.at, allowed ? LIGHT.saved : LIGHT.stop, allowed ? 1 : 3);
    if (allowed) this.ok = 1; else this.no = 1;
  }

  update(dt: number, time: number, power: number): void {
    this.shell.birth = damp(this.shell.birth, 1, 1.4, dt);
    this.ok = damp(this.ok, 0, 3, dt); this.no = damp(this.no, 0, 1.2, dt);
    this.shell.color.copy(this.no > 0.05 ? LIGHT.stop : LIGHT.saved);
    this.shell.gain = (0.14 + this.ok * 0.5 + this.no * 2.5) * power * (this.shell.burst > 0 ? 0 : 1);
    if (!this.shell.broken) this.group.rotation.y += dt * 0.12 * power;
    this.shell.update(dt, time);
  }
}

/** The scheduler: a pyramid in four slices, one lit for every agent running now. */
export class Pyramid {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 1.75, 0);
  readonly port = spot(this.group, 0, 0.75, 0);
  private slices: Shell[] = [];
  private lit = [0, 0, 0, 0];
  private held = [0, 0, 0, 0];
  running = 0;

  constructor() {
    for (let i = 0; i < 4; i++) {
      const low = 0.98 - i * 0.24, high = low - 0.21;
      const g = new CylinderGeometry(Math.max(high, 0.02), low, 0.3, 4, 1).rotateY(Math.PI / 4);
      const s = new Shell(plates(finer(g, 2), 1), 0.7, { color: "#9a9488", rough: 0.4, fit: 0.88 });
      s.mesh.position.y = 0.17 + i * 0.36;
      this.slices.push(s); this.group.add(s.mesh);
    }
  }
  each(f: (s: Shell) => void): void { this.slices.forEach(f); }
  /** An agent often runs for microseconds. Keep its slice lit long enough to see. */
  touch(slice: number): void { this.held[Math.min(3, slice)] = 0.8; }
  update(dt: number, time: number, power: number): void {
    this.slices.forEach((s, i) => {
      s.birth = damp(s.birth, 1, 1.5, dt);
      this.held[i] = Math.max(0, this.held[i] - dt);
      this.lit[i] = damp(this.lit[i], i < this.running || this.held[i] > 0 ? 1 : 0, 9, dt);
      s.color.copy(LIGHT.ask); s.gain = (0.07 + this.lit[i] * 1.9) * power * (s.burst > 0 ? 0 : 1);
      if (!s.broken) s.mesh.rotation.y += dt * (0.1 + this.lit[i] * 0.8) * (i % 2 ? -1 : 1) * power;
      s.update(dt, time);
    });
  }
}

/** Shared memory: a cylinder that fills as agents leave facts in it. It is on disk, so it keeps its light. */
export class MemoryCylinder {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.35, 0);
  readonly port = spot(this.group, 0.8, 0.95, 0);
  private static readonly CELLS = 5;
  private drums: Shell[] = [];
  private lit = Array<number>(MemoryCylinder.CELLS).fill(0);
  private facts = 0;
  private heat = 0;

  constructor() {
    // Five drums in one cylinder. One lights up for every fact.
    const h = 0.33, g = plates(mergeGeometries([
      new CylinderGeometry(0.85, 0.85, h, 24, 1, true).toNonIndexed(),
      ...[1, -1].map((s) => new RingGeometry(0.03, 0.85, 24, 2).rotateX(-s * Math.PI / 2).translate(0, (s * h) / 2, 0).toNonIndexed()),
    ])!, 2);
    for (let i = 0; i < MemoryCylinder.CELLS; i++) {
      const s = new Shell(g, 0.8, { color: "#948e82", rough: 0.4, fit: 0.92 });
      s.mesh.position.y = 0.2 + i * 0.41;
      this.drums.push(s); this.group.add(s.mesh);
    }
  }
  each(f: (s: Shell) => void): void { this.drums.forEach(f); }
  touch(add: boolean): void { this.heat = 1; if (add) this.facts += 1; }
  set(facts: number): void { this.facts = facts; }
  update(dt: number, time: number): void {
    this.heat = damp(this.heat, 0, 1.4, dt);
    this.drums.forEach((s, i) => {
      s.birth = damp(s.birth, 1, 1.5, dt);
      this.lit[i] = damp(this.lit[i], i < this.facts ? 1 : 0, 4, dt);
      s.color.copy(LIGHT.signal); s.busy = this.heat * this.lit[i];
      s.gain = 0.08 + this.lit[i] * (1.5 + this.heat * 1.6 + Math.sin(time * 1.3 + i) * 0.2);
      s.mesh.rotation.y += dt * (0.08 + this.lit[i] * 0.25) * (i % 2 ? -1 : 1);
      s.update(dt, time);
    });
  }
}

/** Files: one flat tile for each, floating in a stack. The answer is the bright one. */
export class Tiles {
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.5, 0);
  readonly port = spot(this.group, -0.7, 0.5, 0);
  readonly exit = spot(this.group, 0.7, 0.9, 0);
  private tiles = new Map<string, { s: Shell; heat: number; y: number }>();
  private base: Mesh<BufferGeometry, MeshBasicMaterial>;
  private heat = 0;
  private static shape = plates(new BoxGeometry(1.3, 0.09, 1.3, 5, 1, 5), 2);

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
      const s = new Shell(Tiles.shape, 0.9, { color: name.startsWith("answer") ? "#fff6e4" : "#d6d1c6", rough: 0.35, fit: 0.93 });
      t = { s, heat: 0, y: 0.35 + this.tiles.size * 0.34 };
      s.mesh.position.y = t.y + 0.8;
      this.tiles.set(name, t); this.group.add(s.mesh);
    }
    t.heat = 1.6;
    t.s.hit(this.port.getWorldPosition(new Vector3()), LIGHT.saved, 1.4);
  }
  answer(): void { for (const [n, t] of this.tiles) if (n.startsWith("answer")) t.heat = 3; }
  clear(): void { for (const t of this.tiles.values()) this.group.remove(t.s.mesh); this.tiles.clear(); }
  update(dt: number, time: number): void {
    this.heat = damp(this.heat, 0, 2, dt);
    glow(this.base.material, LIGHT.saved, 0.22 + this.heat * 1.4);
    let i = 0;
    for (const [name, t] of this.tiles) {
      const star = name.startsWith("answer");
      t.heat = damp(t.heat, 0, 1.4, dt);
      t.s.birth = damp(t.s.birth, 1, 3, dt);
      t.s.mesh.position.y = damp(t.s.mesh.position.y, t.y + Math.sin(time * 1.1 + i) * 0.03 + (star ? 0.16 : 0), 5, dt);
      t.s.mesh.rotation.y = (i % 2 ? 0.1 : -0.08) + Math.sin(time * 0.4 + i) * 0.05;
      t.s.color.copy(star ? LIGHT.signal : LIGHT.saved); t.s.gain = (star ? 0.7 : 0.24) + t.heat;
      t.s.update(dt, time); i++;
    }
  }
}

/** The AI model: a crystal, somewhere else. Its light never depends on the kernel. */
export class Crystal {
  static readonly R = 1.75;
  readonly group = new Group();
  readonly top = spot(this.group, 0, 2.15, 0);
  readonly shell: Shell;
  waiting = 0;
  private busy = 0;
  private net: LineSegments<BufferGeometry, ShaderMaterial>;
  private corona = new Sprite(new SpriteMaterial({ map: halo, blending: AdditiveBlending, depthWrite: false, transparent: true }));
  private spin = 0;

  constructor() {
    this.shell = new Shell(plates(finer(new IcosahedronGeometry(Crystal.R, 0), 4), 1), 1.75, { color: "#8fa6cf", metal: 0.55, rough: 0.16, fit: 0.6 });
    const dots = Array.from({ length: 110 }, () => {
      const v = new Vector3().randomDirection(); return v.multiplyScalar(Crystal.R * 0.74 * Math.cbrt(0.12 + 0.88 * Math.random()));
    });
    const at: number[] = [];
    dots.forEach((a, i) => dots.map((b, j) => [a.distanceTo(b), j] as const).sort((x, y) => x[0] - y[0]).slice(1, 5)
      .forEach(([, j]) => { if (j > i) at.push(...a, ...dots[j]); }));
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
    this.net = new LineSegments(g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uBusy: { value: 0 }, uColor: { value: LIGHT.model } },
      vertexShader: `uniform float uTime, uBusy; varying float vG;
        void main() { float r = length(position);
          float w = 0.5 + 0.5 * sin(r * 5.0 - uTime * 5.5 + position.y * 2.0);
          float n = fract(sin(dot(position, vec3(12.9, 78.2, 37.7))) * 43758.5);
          vG = 0.35 + 0.25 * sin(uTime * (0.6 + n) + n * 6.3) + uBusy * (pow(w, 5.0) * 2.6 + 0.4);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uColor; varying float vG; void main() { gl_FragColor = vec4(uColor * vG * 1.15, 1.0); }`,
    }));
    this.group.add(this.shell.mesh, this.net, this.corona);
  }
  update(dt: number, time: number): void {
    this.shell.birth = damp(this.shell.birth, 1, 1.2, dt);
    this.busy = damp(this.busy, Math.min(1, this.waiting * 0.6), 4, dt);
    this.spin += dt * (0.1 + this.busy * 0.5);
    this.shell.mesh.rotation.y = this.spin; this.net.rotation.y = -this.spin * 0.7;
    this.shell.color.copy(LIGHT.model); this.shell.gain = 0.22 + this.busy * 0.7; this.shell.busy = this.busy * 1.4;
    const u = this.net.material.uniforms; u.uTime.value = time; u.uBusy.value = this.busy;
    this.corona.scale.setScalar(6.5); glow(this.corona.material, LIGHT.model, 0.07 + this.busy * 0.2);
    this.shell.update(dt, time);
  }
  get gain(): number { return 0.5 + this.busy * 1.3; }
}

export type PodState = "out" | "there" | "back" | "held" | "gone";
const gem = plates(finer(new OctahedronGeometry(0.2, 0), 2), 1);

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
    this.shell = new Shell(gem, 0.2, { color: "#e2ddd2", fit: 0.8 });
    this.shell.birth = 1; this.mesh = this.shell.mesh; this.mesh.visible = false;
  }
  home(seconds: number, then?: () => void): void {
    this.then = then ?? this.then;
    if (this.state === "held") { this.then?.(); return; }
    if (this.state === "back") return;
    this.state = "back"; this.speed = 1 / seconds;
  }
  update(dt: number, time: number, track: { point(t: number, out: Vector3): Vector3 }): void {
    if (this.speed === 0) { this.shell.birth = 0; this.shell.update(dt, time); return; }
    if (this.state === "out") { this.t = Math.min(1, this.t + dt * this.speed); if (this.t >= 1) this.state = "there"; }
    else if (this.state === "back") {
      this.t = Math.max(0, this.t - dt * this.speed);
      if (this.t <= 0) { this.state = "held"; const f = this.then; this.then = undefined; f?.(); }
    }
    this.shell.birth = damp(this.shell.birth, this.state === "gone" ? 0 : 1, 9, dt);
    const s = this.t * this.t * (3 - 2 * this.t), at = track.point(0.06 + s * 0.88, this.mesh.position);
    const turn = this.lane * 1.26 + time * 1.6; // several at once circle the wire instead of overlapping
    at.y += Math.sin(turn) * 0.34; at.z += Math.cos(turn) * 0.34;
    this.color.lerp(this.state === "back" || this.state === "held" ? LIGHT.saved : LIGHT.model, 1 - Math.exp(-7 * dt));
    this.mesh.rotation.y += dt * 4; this.mesh.scale.setScalar(1);
    this.shell.color.copy(this.color); this.shell.gain = 1.9;
    this.shell.update(dt, time);
  }
  get spent(): boolean { return this.state === "gone" && this.shell.birth < 0.03; }
}
