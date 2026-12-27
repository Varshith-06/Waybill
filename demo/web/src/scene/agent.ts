import {
  AdditiveBlending, Color, Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, Object3D, ShaderMaterial,
  Sprite, SpriteMaterial, TorusGeometry, Vector3, type BufferGeometry,
} from "three";
import { ball, damp, glow, halo, lamp, plasma, spot } from "./make";
import { LIGHT } from "./palette";
import { Shell, plates } from "./shell";

export type Look = "running" | "calling" | "waiting" | "done" | "failed";

const skin = plates(new IcosahedronGeometry(1, 3), 1);
const heart = ball(0.6);
const band = new TorusGeometry(1.28, 0.009, 6, 120);

/** One agent: a sphere of plates around a core of light. */
export class Agent {
  readonly group = new Group();
  readonly head: Object3D;
  readonly at = new Vector3();
  readonly to = new Vector3();
  readonly shell = new Shell(skin, 1, { color: "#c4beb1", rough: 0.36, fit: 0.86 });
  look: Look = "running";
  leaving = false;
  makes: string[] = [];
  needs: string[] = [];
  readonly tint = LIGHT.ask.clone();
  private core: Mesh<BufferGeometry, ShaderMaterial>;
  private bands: Mesh<TorusGeometry, MeshBasicMaterial>[] = [];
  private corona = new Sprite(new SpriteMaterial({ map: halo, blending: AdditiveBlending, depthWrite: false, transparent: true }));
  private age = -1;
  private flash = 0;
  private size = 0;
  private speed = 0;
  gain = 0;

  constructor(readonly pid: number, readonly parent: number | null, readonly radius: number) {
    this.core = plasma(heart, LIGHT.ask, 1.9);
    for (let i = 0; i < 2; i++) {
      const b = new Mesh(band, lamp(LIGHT.ask));
      b.rotation.set(i ? 1.2 : 0.5, 0, i ? -0.6 : 0.9);
      this.bands.push(b);
    }
    this.group.add(this.shell.mesh, this.core, this.corona, ...this.bands);
    this.head = spot(this.group, 0, 1.32, 0);
    this.group.visible = false;
  }

  /** Plates swirl in, click shut, and the core catches. */
  born(): void { this.age = 0; this.group.visible = true; }
  leave(): void { this.leaving = true; }
  get gone(): boolean { return this.leaving && this.shell.birth <= 0.01; }
  get here(): boolean { return this.shell.birth > 0.55 && !this.leaving; }

  fire(color: Color, strength = 1): void { this.flash = Math.max(this.flash, strength); this.tint.copy(color); }

  update(dt: number, time: number, power: number): void {
    this.at.lerp(this.to, 1 - Math.exp(-3.2 * dt));
    this.group.position.copy(this.at);
    this.group.position.y += Math.sin(time * 0.9 + this.pid * 1.7) * 0.07 * power;

    if (this.age >= 0 && !this.leaving) {
      const lit = this.age >= 0.62;
      this.age += dt;
      this.shell.birth = Math.min(1, this.age / 1.05);
      if (!lit && this.age >= 0.62) { this.flash = 2.2; this.shell.hit(this.group.position, LIGHT.ask, 1.5); }
    } else if (this.leaving) this.shell.birth = Math.max(0, this.shell.birth - dt * 1.5);

    // A spring, so it lands with a little overshoot.
    const grown = this.shell.birth > 0.05 && !this.leaving ? this.radius : this.leaving ? this.radius * 0.9 : this.radius * 0.6;
    this.speed += ((grown - this.size) * 150 - this.speed * 13) * dt;
    this.size += this.speed * dt;
    this.group.scale.setScalar(Math.max(0.01, this.size));
    this.shell.mesh.rotation.y += dt * (this.look === "running" ? 0.5 : 0.16) * power * (this.shell.broken ? 0 : 1);

    this.flash = damp(this.flash, 0, 3.2, dt);
    const want = this.look === "done" ? LIGHT.saved : this.look === "failed" ? LIGHT.stop : this.look === "calling" ? LIGHT.model : LIGHT.ask;
    this.tint.lerp(want, 1 - Math.exp(-4.5 * dt));
    const breathe = 0.5 + 0.5 * Math.sin(time * 1.6 + this.pid);
    const level = { running: 1.15, calling: 0.85 + breathe * 0.35, waiting: 0.24 + breathe * 0.12, done: 0.62, failed: 0.6 }[this.look];
    const caught = this.leaving ? this.shell.birth : Math.min(1, Math.max(0, (this.age - 0.5) * 3));
    const alive = this.shell.burst > 0 ? Math.max(0, 1 - this.shell.burst * 5) : 1;
    const floor = this.look === "done" ? 0.3 : 0; // finished work keeps a little light, whatever happens
    this.gain = (level + this.flash * 1.5) * Math.max(power, floor) * caught * alive;

    this.shell.color.copy(this.tint); this.shell.gain = this.gain * 1.25;
    this.shell.busy = this.look === "running" ? 1 : this.look === "calling" ? 0.7 : 0.12;
    const u = this.core.material.uniforms;
    u.uTime.value = time * 0.9 + this.pid * 7; u.uGain.value = this.gain * 1.7; u.uColor.value.copy(this.tint);
    this.core.visible = this.gain > 0.01;
    this.core.scale.setScalar(0.9 + this.flash * 0.14 + breathe * 0.04);
    this.corona.scale.setScalar(3.6 + this.flash * 2.4);
    glow(this.corona.material, this.tint, this.gain * 0.2);
    const ring = this.look === "running" || this.look === "calling" ? 1 : 0;
    this.bands.forEach((b, i) => {
      b.rotation.x += dt * (i ? -0.9 : 1.2); b.rotation.y += dt * (i ? 1.1 : 0.7);
      b.scale.setScalar(damp(b.scale.x, 0.72 + ring * (0.28 + i * 0.08), 6, dt));
      b.visible = this.gain > 0.02 && b.scale.x > 0.95;
      glow(b.material, this.tint, this.gain * ring * 1.5);
    });
  }
}
