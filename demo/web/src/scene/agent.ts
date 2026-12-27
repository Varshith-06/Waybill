import { Group, Mesh, Object3D, ShaderMaterial, Vector3, type BufferGeometry, type Color } from "three";
import { Spring, ball, damp, plasma, spot } from "./make";
import { LIGHT } from "./palette";
import { Shell } from "./shell";
import { fracture, sphere } from "./solid";

export type Look = "running" | "calling" | "waiting" | "done" | "failed";

const skin = fracture(sphere(1, 12), 30, 0.5);
const heart = ball(0.4);
/** When, after its wire arrives, the chunks start to fly in, and when the last one locks. */
const FLY = 0.32, LOCK = 0.95;

/** One agent: a solid sphere with a lit outline. */
export class Agent {
  readonly group = new Group();
  readonly head: Object3D;
  readonly at = new Vector3();
  readonly to = new Vector3();
  readonly shell = new Shell(skin, 1, { ball: true, line: 0.045 });
  look: Look = "running";
  leaving = false;
  makes: string[] = [];
  needs: string[] = [];
  readonly tint = LIGHT.ask.clone();
  /** Called at the instant the sphere locks together. */
  onLock?: () => void;
  private core: Mesh<BufferGeometry, ShaderMaterial>;
  private age = -1;
  private flash = 0;
  private size: Spring;
  private push = new Vector3();
  private drift = new Vector3();
  gain = 0;

  constructor(readonly pid: number, readonly parent: number | null, readonly radius: number) {
    this.core = plasma(heart, LIGHT.ask, 3);
    this.group.add(this.shell.mesh, this.core);
    this.head = spot(this.group, 0, 1.32, 0);
    this.group.visible = false;
    this.size = new Spring(radius * 0.86, 210, 11);
  }

  /** Chunks spiral in, lock, and the outline draws itself. */
  born(): void { this.age = 0; this.group.visible = true; this.shell.draw = 0; }
  /** Already there: no show. */
  appear(): void { this.age = 9; this.group.visible = true; this.shell.birth = 1; this.shell.draw = 1; this.size.at = this.radius; }
  get shown(): boolean { return this.age >= 0; }
  leave(): void { this.leaving = true; }
  get gone(): boolean { return this.leaving && this.shell.birth <= 0.01; }
  get here(): boolean { return this.shell.birth > 0.55 && !this.leaving; }

  fire(color: Color, strength = 1): void { this.flash = Math.max(this.flash, strength); this.tint.copy(color); }
  /** Light has weight here: a hard hit knocks the sphere back, and it swings home. */
  knock(way: Vector3, force: number): void { this.push.addScaledVector(way, force); this.size.speed += force * 0.7; }

  update(dt: number, time: number, power: number): void {
    this.at.lerp(this.to, 1 - Math.exp(-3.2 * dt));
    for (let left = dt; left > 0; left -= 0.012) {
      const h = Math.min(left, 0.012);
      this.push.addScaledVector(this.drift, -130 * h).multiplyScalar(1 - 9 * h); this.drift.addScaledVector(this.push, h);
    }
    this.group.position.copy(this.at).add(this.drift);
    this.group.position.y += Math.sin(time * 0.9 + this.pid * 1.7) * 0.07 * power;

    if (this.age >= 0 && !this.leaving) {
      const locked = this.age >= LOCK;
      this.age += dt;
      this.shell.birth = Math.min(1, Math.max(0, (this.age - FLY) / (LOCK - FLY)));
      if (!locked && this.age >= LOCK) { this.flash = 2.4; this.shell.seal = 2.2; this.size.speed = 5.5; this.onLock?.(); }
      this.shell.draw = Math.min(1, Math.max(0, (this.age - LOCK) / 0.55));
    } else if (this.leaving) this.shell.birth = Math.max(0, this.shell.birth - dt * 1.9);

    this.group.scale.setScalar(Math.max(0.01, this.size.update(this.age < LOCK && !this.leaving ? this.radius * 0.86 : this.radius, dt)));
    this.shell.mesh.rotation.y += dt * 0.25 * power * (this.shell.broken ? 0 : 1);

    this.flash = damp(this.flash, 0, 3.4, dt);
    const want = this.look === "done" ? LIGHT.saved : this.look === "failed" ? LIGHT.stop : this.look === "calling" ? LIGHT.model : LIGHT.ask;
    this.tint.lerp(want, 1 - Math.exp(-4.5 * dt));
    const breathe = 0.5 + 0.5 * Math.sin(time * 1.6 + this.pid);
    const level = { running: 1.5, calling: 1.15, waiting: 0.5 + breathe * 0.16, done: 1.15, failed: 1.2 }[this.look];
    const alive = this.shell.burst > 0 ? Math.max(0, 1 - this.shell.burst * 5) : 1;
    const floor = this.look === "done" ? 0.55 : 0; // finished work keeps its light, whatever happens
    this.gain = (level + this.flash * 1.3) * Math.max(power, floor) * alive * (this.leaving ? this.shell.birth : 1);

    this.shell.color.copy(this.tint); this.shell.gain = this.gain;
    this.shell.chase = (this.look === "running" ? 1 : this.look === "calling" ? 1.3 : 0) * power;
    this.shell.speed = this.look === "calling" ? 0.95 : 0.5;
    const loose = Math.max(this.shell.open, 1 - this.shell.birth) * alive;
    const u = this.core.material.uniforms;
    u.uTime.value = time * 0.9 + this.pid * 7; u.uGain.value = 2.6 * loose; u.uColor.value.copy(this.tint);
    this.core.visible = loose > 0.02 && this.age > 0.08;
    this.core.scale.setScalar(this.shell.birth < 1 ? Math.min(1, this.age * 1.6) * (0.85 + 0.15 * Math.sin(time * 40)) : 1);
  }
}
