import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, Points, ShaderMaterial, Vector3, Vector4,
} from "three";
import { PX } from "./make";

const SLOTS = 8, STRANDS = 6, WAKE = 64, STREAM = 90;

/** A flat ribbon along the wire, once for the core and once for each strand around it. */
const ribbon = (() => {
  const along = 110, at: number[] = [], index: number[] = [];
  for (let i = 0; i <= along; i++) at.push(i / along, -1, 0, i / along, 1, 0);
  for (let i = 0; i < along; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
  g.setAttribute("aStrand", new InstancedBufferAttribute(Float32Array.from({ length: STRANDS + 1 }, (_, i) => i), 1));
  g.setIndex(index); g.instanceCount = STRANDS + 1;
  return g;
})();

/** Motes: some trail behind each light, the rest drift with a steady current. */
const motes = (() => {
  const n = SLOTS * WAKE + STREAM, seed = new Float32Array(n * 4), slot = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    seed.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
    slot[i] = i < SLOTS * WAKE ? i % SLOTS : SLOTS;
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("aSeed", new BufferAttribute(seed, 4)); g.setAttribute("aSlot", new BufferAttribute(slot, 1));
  return g;
})();

const common = /* glsl */ `
  uniform vec3 uP[4]; uniform vec3 uRef; uniform vec4 uPulse[${SLOTS}]; uniform vec4 uTint[${SLOTS}];
  uniform vec4 uFlow; uniform float uR, uTime, uLength, uGrow, uWay, uPx, uPower;
  vec3 curve(float t) { float s = 1.0 - t; return s*s*s*uP[0] + 3.0*s*s*t*uP[1] + 3.0*s*t*t*uP[2] + t*t*t*uP[3]; }
  vec3 slope(float t) { float s = 1.0 - t; return 3.0*s*s*(uP[1]-uP[0]) + 6.0*s*t*(uP[2]-uP[1]) + 3.0*t*t*(uP[3]-uP[2]); }
  void rig(float t, out vec3 c, out vec3 N, out vec3 B) {
    c = curve(t); vec3 T = normalize(slope(t)); B = normalize(cross(T, uRef)); N = cross(B, T);
  }
`;

const ribbonVertex = /* glsl */ `
  attribute float aStrand; ${common}
  varying float vU, vSide, vThin; varying float vStrand;
  // How far the strands are pushed apart here: pinched at each light, thrown open behind it.
  float wake(float t) {
    float e = 0.0;
    for (int i = 0; i < ${SLOTS}; i++) {
      vec4 p = uPulse[i]; if (p.w <= 0.0) continue;
      float b = (p.x - t) * p.y;
      if (b > 0.0) e += min(p.w, 2.4) * exp(-b / (p.z * 1.1)) * smoothstep(0.0, p.z * 0.55, b);
    }
    return min(e, 2.2);
  }
  vec3 strand(float t) {
    vec3 c, N, B; rig(t, c, N, B);
    if (aStrand < 0.5) return c;
    float k = aStrand - 1.0, way = mod(k, 2.0) * 2.0 - 1.0;
    float a = k * 1.0472 + way * (t * uLength * 1.7 - uTime * 3.4);
    float ends = smoothstep(0.0, 0.09, t) * smoothstep(1.0, 0.91, t);
    float r = uR * ends * (uFlow.a * (1.1 + 0.5 * sin(t * uLength * 2.4 - uTime * 5.0 * uWay)) + wake(t) * (2.5 + 0.7 * sin(k * 2.4 + t * uLength * 3.0)));
    return c + (cos(a) * N + sin(a) * B) * r;
  }
  void main() {
    float t = position.x;
    vec4 here = viewMatrix * modelMatrix * vec4(strand(t), 1.0);
    vec4 near_ = viewMatrix * modelMatrix * vec4(strand(t < 0.995 ? t + 0.005 : t - 0.005), 1.0);
    vec3 run = (near_.xyz - here.xyz) * (t < 0.995 ? 1.0 : -1.0);
    vec3 side = normalize(cross(run, here.xyz));
    float wide = aStrand < 0.5 ? uR * 2.6 : uR * 0.42;
    float least = -here.z * 2.2 / (projectionMatrix[1][1] * uPx);
    vThin = min(1.0, wide / max(least, 1e-5));
    here.xyz += side * position.y * max(wide, least);
    vU = t; vSide = position.y; vStrand = aStrand;
    gl_Position = projectionMatrix * here;
  }
`;

const ribbonFragment = /* glsl */ `
  uniform vec4 uPulse[${SLOTS}]; uniform vec4 uTint[${SLOTS}]; uniform vec4 uFlow; uniform vec3 uRest;
  uniform float uPower, uGrow, uTime, uLength, uWay;
  varying float vU, vSide, vThin; varying float vStrand;
  void main() {
    if (vU > uGrow) discard;
    bool core = vStrand < 0.5;
    float y = vSide * vSide, tight = exp(-y * 46.0), wide = exp(-y * 5.0) - 0.0067, fine = exp(-y * 4.0);
    vec3 lit = vec3(0.0), white = vec3(0.0);
    for (int i = 0; i < ${SLOTS}; i++) {
      vec4 p = uPulse[i];
      if (p.w <= 0.0) continue;
      float behind = (p.x - vU) * p.y;
      float tail = behind >= 0.0 ? exp(-behind / p.z) : exp(behind * uLength / 0.05);
      float at = behind * uLength, tip = exp(-at * at * 60.0);
      if (uTint[i].w > 0.5) { // a reply streams home as a string of beads
        float bead = pow(0.5 + 0.5 * cos(at * 11.0), 5.0);
        tail = behind >= 0.0 ? (0.12 + bead * 1.5) * smoothstep(p.z * 2.1, p.z * 1.2, behind) : tail;
      }
      lit += uTint[i].rgb * tail * p.w;
      white += mix(uTint[i].rgb, vec3(1.0), 0.75) * tip * p.w;
    }
    float beat = fract(vU * uLength * 0.55 - uTime * 1.7 * uWay);
    if (uWay < 0.0) beat = 1.0 - beat;
    vec3 flow = uFlow.rgb * uFlow.a * (0.25 + 1.5 * pow(beat, 4.0));
    // The growing end of a new wire burns white.
    float tip = exp(-(uGrow - vU) * uLength * 2.4) * step(uGrow, 0.999);
    white += vec3(1.0, 0.86, 0.66) * tip * 2.2;
    vec3 c;
    if (core) c = uRest * (tight * 0.42 + wide * 0.03) * (0.2 + 0.8 * uPower) + (lit * 1.9 + flow * 0.9 + white * 3.4) * tight + (lit * 0.34 + flow * 0.10 + white * 0.7) * wide;
    else c = (lit * 1.25 + flow * 0.8 + white * 0.5) * fine;
    gl_FragColor = vec4(c * vThin, 1.0);
  }
`;

const moteVertex = /* glsl */ `
  attribute vec4 aSeed; attribute float aSlot; ${common}
  varying vec3 vC;
  void main() {
    float t, bright, r; vec3 tint;
    if (aSlot < ${SLOTS}.0) {
      int i = int(aSlot + 0.5); vec4 p = uPulse[i];
      float lag = aSeed.x * aSeed.x * 2.6;
      t = p.x - p.y * lag * p.z; r = sqrt(lag) * (0.6 + aSeed.z * 4.6);
      bright = p.w * exp(-lag * 1.25) * (0.35 + aSeed.w); tint = uTint[i].rgb;
    } else {
      t = fract(aSeed.x + uTime * (0.16 + 0.2 * aSeed.w) * uWay * 5.0 / uLength); r = 0.6 + aSeed.z * 2.6;
      bright = uFlow.a * (0.3 + aSeed.w * 0.8); tint = uFlow.rgb;
    }
    if (bright < 0.012 || t < 0.0 || t > min(uGrow, 1.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    vec3 c, N, B; rig(t, c, N, B);
    float a = aSeed.y * 6.2831853 + uTime * (1.5 + aSeed.w * 4.0) + t * uLength * 1.5;
    vec4 at = viewMatrix * modelMatrix * vec4(c + (cos(a) * N + sin(a) * B) * r * uR * smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.94, t), 1.0);
    float size = (0.05 + 0.07 * aSeed.y) * projectionMatrix[1][1] * uPx * 0.5 / -at.z;
    vC = tint * bright * (0.7 + 0.3 * sin(uTime * 19.0 + aSeed.x * 60.0)) * min(1.0, size / 1.6) * 2.6;
    gl_PointSize = max(size, 1.6);
    gl_Position = projectionMatrix * at;
  }
`;
const moteFragment = /* glsl */ `varying vec3 vC;
  void main() { float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vC * pow(max(1.0 - d, 0.0), 1.8), 1.0); }`;

type Pulse = {
  t: number; speed: number; back: boolean; tail: number; gain: number; beads: boolean;
  color: Color; wait: number; arrive?: () => void;
};

export type Send = {
  color: Color; seconds?: number; back?: boolean; tail?: number; gain?: number;
  /** A string of beads instead of one light. */
  beads?: boolean;
  delay?: number; arrive?: () => void;
};

/** A wire along a cubic curve: a thin line at rest, and a braid of light when something runs through it. */
export class Wire {
  readonly group = new Group();
  readonly ends: [Vector3, Vector3, Vector3, Vector3];
  private pulses: Pulse[] = [];
  private readonly u;

  constructor(points: [Vector3, Vector3, Vector3, Vector3], radius: number, up: Vector3, rest = new Color("#9fb6bd")) {
    this.ends = points;
    this.u = {
      uP: { value: points }, uRef: { value: up }, uR: { value: radius }, uPx: PX,
      uPulse: { value: Array.from({ length: SLOTS }, () => new Vector4(0, 1, 0.1, 0)) },
      uTint: { value: Array.from({ length: SLOTS }, () => new Vector4()) },
      uRest: { value: rest },
      uPower: { value: 1 }, uGrow: { value: 1 }, uTime: { value: 0 }, uLength: { value: 5 },
      uFlow: { value: new Vector4(0, 0, 0, 0) }, uWay: { value: 1 },
    };
    const light = { transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: this.u };
    const line = new Mesh(ribbon, new ShaderMaterial({ ...light, vertexShader: ribbonVertex, fragmentShader: ribbonFragment, side: 2 }));
    const dust = new Points(motes, new ShaderMaterial({ ...light, vertexShader: moteVertex, fragmentShader: moteFragment }));
    for (const m of [line, dust]) { m.frustumCulled = false; m.renderOrder = 3; this.group.add(m); }
  }

  set power(value: number) { this.u.uPower.value = value; }

  /** 0 is not there yet, 1 is fully grown. */
  grown = 1;
  private growing = 0;
  private onGrown?: () => void;
  grow(seconds: number, then?: () => void): void { this.grown = 0; this.growing = 1 / seconds; this.onGrown = then; }
  shrink(seconds: number): void { this.growing = -1 / seconds; this.onGrown = undefined; }
  /** The burning end of a wire that is still growing. */
  tip(out: Vector3): boolean { if (this.growing <= 0 || this.grown >= 1) return false; this.point(this.grown, out); return true; }

  /** A steady current while something is still on its way. */
  private flowing = 0;
  flow(color: Color | null, back = false, strength = 1): void {
    this.flowing = color ? strength : 0;
    if (!color) return;
    const f = this.u.uFlow.value;
    f.set(color.r, color.g, color.b, f.w);
    this.u.uWay.value = back ? -1 : 1;
  }

  get busy(): boolean { return this.pulses.length > 0; }

  send(o: Send): void {
    this.pulses.push({
      t: 0, speed: 1 / (o.seconds ?? 0.5), back: o.back ?? false, tail: o.tail ?? 0.2, beads: o.beads ?? false,
      gain: o.gain ?? 1, color: o.color, wait: o.delay ?? 0, arrive: o.arrive,
    });
  }

  clear(): void { this.pulses.length = 0; }

  point(t: number, out: Vector3): Vector3 {
    const [a, b, c, d] = this.ends, s = 1 - t;
    return out.set(0, 0, 0)
      .addScaledVector(a, s * s * s).addScaledVector(b, 3 * s * s * t)
      .addScaledVector(c, 3 * s * t * t).addScaledVector(d, t * t * t);
  }
  /** Which way a light is travelling when it leaves the end of the wire. */
  heading(back: boolean, out: Vector3): Vector3 {
    const [a, b, c, d] = this.ends;
    return (back ? out.copy(a).sub(b) : out.copy(d).sub(c)).normalize();
  }

  /** Every light on its way through, for the flares to sit on. */
  *heads(at: Vector3): Generator<{ color: Color; gain: number }> {
    for (const p of this.pulses) {
      if (p.wait > 0 || p.t >= 1) continue;
      this.point(p.back ? 1 - p.t : p.t, at);
      yield { color: p.color, gain: p.gain };
    }
  }

  update(dt: number, time: number): void {
    if (this.growing) {
      this.grown = Math.min(1, Math.max(0, this.grown + dt * this.growing));
      if (this.grown === 1 || this.grown === 0) {
        const then = this.onGrown; this.growing = 0; this.onGrown = undefined;
        if (this.grown === 1) then?.();
      }
    }
    const u = this.u;
    this.group.visible = this.grown > 0;
    u.uGrow.value = this.grown < 1 ? this.grown : 1.001; u.uTime.value = time;
    u.uLength.value = this.ends[0].distanceTo(this.ends[3]) * 1.15;
    u.uFlow.value.w += (this.flowing - u.uFlow.value.w) * (1 - Math.exp(-5 * dt));
    const arrived: (() => void)[] = [];
    this.pulses = this.pulses.filter((p) => {
      if (p.wait > 0) { p.wait -= dt; return true; }
      const before = p.t;
      p.t += dt * p.speed;
      if (before < 1 && p.t >= 1 && p.arrive) arrived.push(p.arrive);
      return p.t < 1 + p.tail * 3;
    });
    const live = this.pulses.filter((p) => p.wait <= 0).slice(-SLOTS);
    for (let i = 0; i < SLOTS; i++) {
      const p = live[i], slot = u.uPulse.value[i];
      if (!p) { slot.w = 0; continue; }
      const fade = p.t > 1 ? Math.max(0, 1 - (p.t - 1) / (p.tail * 3)) : 1;
      // Lights speed up as they go, so they land rather than drift in.
      const s = p.t < 1 ? p.t * (0.72 + 0.28 * p.t) : 1 + (p.t - 1) * 1.28;
      slot.set(p.back ? 1 - s : s, p.back ? -1 : 1, p.tail, p.gain * fade);
      u.uTint.value[i].set(p.color.r, p.color.g, p.color.b, p.beads ? 1 : 0);
    }
    for (const done of arrived) done();
  }
}
