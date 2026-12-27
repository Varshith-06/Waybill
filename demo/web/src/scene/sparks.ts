import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, Points, ShaderMaterial, Vector3 } from "three";
import { FLOOR, LIGHT } from "./palette";

/** Sparks for the moment everything dies. */
export class Sparks {
  readonly points: Points;
  private static readonly MAX = 900;
  private at = new Float32Array(Sparks.MAX * 3);
  private go = new Float32Array(Sparks.MAX * 3);
  private life = new Float32Array(Sparks.MAX);
  private next = 0;
  private geometry = new BufferGeometry();

  constructor() {
    this.at.fill(-999);
    this.geometry.setAttribute("position", new BufferAttribute(this.at, 3));
    this.geometry.setAttribute("aLife", new BufferAttribute(this.life, 1));
    this.points = new Points(this.geometry, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: { uHot: { value: new Color("#ffd9a0") }, uCold: { value: LIGHT.stop } },
      vertexShader: /* glsl */ `attribute float aLife; varying float vL;
        void main() { vL = aLife; vec4 v = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = 46.0 * (0.4 + aLife) / -v.z; gl_Position = projectionMatrix * v; }`,
      fragmentShader: /* glsl */ `uniform vec3 uHot, uCold; varying float vL;
        void main() { float c = smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5));
          gl_FragColor = vec4(mix(uCold, uHot, vL) * c * c * 3.4 * smoothstep(0.0, 0.25, vL), 1.0); }`,
    }));
    this.points.frustumCulled = false;
  }

  throw(from: Vector3, count: number, force: number): void {
    for (let i = 0; i < count; i++) {
      const k = this.next++ % Sparks.MAX;
      this.at.set([from.x, from.y, from.z], k * 3);
      const a = Math.random() * 6.28, up = Math.random() * 1.1 - 0.15, f = force * (0.3 + Math.random());
      this.go.set([Math.cos(a) * f, up * f * 1.2 + 1, Math.sin(a) * f], k * 3);
      this.life[k] = 0.6 + Math.random() * 0.6;
    }
  }

  update(dt: number): void {
    for (let i = 0; i < Sparks.MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt * 0.62;
      this.go[i * 3 + 1] -= 7.5 * dt;
      for (let c = 0; c < 3; c++) this.at[i * 3 + c] += this.go[i * 3 + c] * dt;
      if (this.at[i * 3 + 1] < FLOOR + 0.05) { this.at[i * 3 + 1] = FLOOR + 0.05; this.go[i * 3 + 1] *= -0.42; this.go[i * 3] *= 0.6; this.go[i * 3 + 2] *= 0.6; }
      if (this.life[i] <= 0) this.at[i * 3 + 1] = -999;
    }
    this.geometry.getAttribute("position").needsUpdate = true;
    this.geometry.getAttribute("aLife").needsUpdate = true;
  }
}

/** Soft flares on the front of every moving light. */
export class Flares {
  readonly points: Points;
  private static readonly MAX = 64;
  private at = new Float32Array(Flares.MAX * 3);
  private tint = new Float32Array(Flares.MAX * 3);
  private n = 0;
  private g = new BufferGeometry();

  constructor() {
    this.g.setAttribute("position", new BufferAttribute(this.at, 3));
    this.g.setAttribute("aTint", new BufferAttribute(this.tint, 3));
    this.points = new Points(this.g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: { uScale: { value: 900 } },
      vertexShader: `attribute vec3 aTint; uniform float uScale; varying vec3 vT;
        void main() { vT = aTint; vec4 v = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(uScale * 1.15 / -v.z, 4.0, 260.0); gl_Position = projectionMatrix * v; }`,
      fragmentShader: `varying vec3 vT;
        void main() { float d = length(gl_PointCoord - 0.5) * 2.0;
          float c = pow(max(1.0 - d, 0.0), 3.0) * 0.55 + smoothstep(0.24, 0.0, d) * 1.6;
          gl_FragColor = vec4((vT + smoothstep(0.16, 0.0, d) * 0.7) * c, 1.0); }`,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
  }

  begin(): void { this.n = 0; }
  add(p: Vector3, color: Color, gain: number): void {
    if (this.n >= Flares.MAX) return;
    this.at.set([p.x, p.y, p.z], this.n * 3);
    this.tint.set([color.r * gain, color.g * gain, color.b * gain], this.n * 3);
    this.n += 1;
  }
  end(): void {
    this.g.setDrawRange(0, this.n);
    this.g.getAttribute("position").needsUpdate = true;
    this.g.getAttribute("aTint").needsUpdate = true;
  }
}
