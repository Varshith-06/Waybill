import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshStandardMaterial, Vector3, Vector4,
} from "three";
import { FLOOR, LIGHT } from "./palette";
import { damp } from "./make";

const RIPPLES = 4;

/** Split flat triangles into smaller ones without bending them. */
export function finer(source: BufferGeometry, n: number): BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source, p = g.getAttribute("position"), at: number[] = [];
  const v = [new Vector3(), new Vector3(), new Vector3()], q = new Vector3();
  const put = (i: number, j: number): void => {
    const b = i / n, c = j / n;
    q.set(0, 0, 0).addScaledVector(v[0], 1 - b - c).addScaledVector(v[1], b).addScaledVector(v[2], c);
    at.push(q.x, q.y, q.z);
  };
  for (let f = 0; f < p.count; f += 3) {
    v.forEach((a, k) => a.fromBufferAttribute(p, f + k));
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
      put(i, j); put(i + 1, j); put(i, j + 1);
      if (i + j < n - 1) { put(i + 1, j); put(i + 1, j + 1); put(i, j + 1); }
    }
  }
  const out = new BufferGeometry();
  out.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
  return out;
}

/**
 * Cut a shape into loose plates: one per triangle, or one per pair for shapes
 * three.js builds from squares. Each vertex knows its plate's middle and facing.
 */
export function plates(source: BufferGeometry, per: 1 | 2): BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source;
  const p = g.getAttribute("position"), n = p.count, step = per * 3;
  const mid = new Float32Array(n * 3), out = new Float32Array(n * 3), edge = new Float32Array(n * 3), seed = new Float32Array(n * 4);
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), m = new Vector3(), f = new Vector3();
  const TRI = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], SQUARE = [[1, 0, 0], [1, 1, 0], [1, 0, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]];
  for (let i = 0; i < n; i += step) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    f.copy(b).sub(a).cross(m.copy(c).sub(a)).normalize();
    m.copy(a).add(b).add(c);
    if (per === 2) m.add(a.fromBufferAttribute(p, i + 4)).multiplyScalar(0.25); else m.multiplyScalar(1 / 3);
    const r = [Math.random(), Math.random(), Math.random(), Math.random()];
    for (let k = i; k < i + step; k++) {
      mid.set([m.x, m.y, m.z], k * 3); out.set([f.x, f.y, f.z], k * 3); seed.set(r, k * 4);
      edge.set((per === 1 ? TRI : SQUARE)[k - i], k * 3);
    }
  }
  const made = new BufferGeometry();
  made.setAttribute("position", p);
  made.setAttribute("normal", new BufferAttribute(out, 3));
  made.setAttribute("aMid", new BufferAttribute(mid, 3));
  made.setAttribute("aEdge", new BufferAttribute(edge, 3));
  made.setAttribute("aSeed", new BufferAttribute(seed, 4));
  return made;
}

const head = /* glsl */ `
  attribute vec3 aMid; attribute vec3 aEdge; attribute vec4 aSeed;
  uniform float uBirth, uOpen, uBurst, uTime, uBusy, uSize, uFit, uFloor;
  uniform vec4 uRipple[${RIPPLES}]; uniform vec3 uRippleTint[${RIPPLES}]; uniform vec3 uGlow;
  varying vec3 vEdge; varying vec3 vHot;
  mat3 turn(vec3 k, float a) {
    float c = cos(a), s = sin(a), o = 1.0 - c;
    return mat3(c + k.x*k.x*o, k.x*k.y*o + k.z*s, k.x*k.z*o - k.y*s,
                k.x*k.y*o - k.z*s, c + k.y*k.y*o, k.y*k.z*o + k.x*s,
                k.x*k.z*o + k.y*s, k.y*k.z*o - k.x*s, c + k.z*k.z*o);
  }
`;
const place = /* glsl */ `
  float b1 = clamp(uBirth * 1.7 - aSeed.x * 0.7, 0.0, 1.0);
  float away = 1.0 - (1.0 - pow(1.0 - b1, 3.0));
  float lift = 0.0; vHot = vec3(0.0);
  for (int i = 0; i < ${RIPPLES}; i++) {
    float age = uRipple[i].w;
    if (age < 0.0) continue;
    float w = exp(-pow((distance(aMid, uRipple[i].xyz) - age * uSize * 3.4) / (uSize * 0.34), 2.0)) * exp(-age * 2.1);
    lift += w; vHot += uRippleTint[i] * w;
  }
  float breath = uBusy * (0.5 + 0.5 * sin(uTime * 2.6 + aMid.y * 4.0 / uSize + aSeed.y * 2.0));
  float rise = uSize * (lift * 0.2 + breath * 0.065 + uOpen * (0.42 + 0.4 * aSeed.z));
  float land = 0.75 + aSeed.y * 0.5;
  vec3 axis = normalize(aSeed.yzw - 0.5 + 0.001);
  mat3 spin = turn(axis, min(uBurst, land) * (3.0 + aSeed.x * 9.0) + away * (4.0 + aSeed.w * 5.0));
  vec3 fling = normalize(normal + (aSeed.xyz - 0.5) * 0.9) * (1.6 + aSeed.w * 4.2);
  float slow = (1.0 - exp(-uBurst * 1.5)) / 1.5;
  vec3 shift = aMid + normal * rise + fling * slow - vec3(0.0, 4.4 * uBurst * uBurst, 0.0);
  // Being born: plates swirl in from all around and click into place.
  shift = turn(vec3(0.0, 1.0, 0.0), away * (2.2 + aSeed.z * 1.6)) * (shift * (1.0 + away * (1.6 + aSeed.w * 3.4)));
  shift.y += away * (aSeed.y - 0.35) * uSize * 2.6;
  vec3 corner = spin * ((position - aMid) * uFit * (1.0 - 0.45 * away));
  vec3 plate = shift + corner;
  if (uBurst > 0.0) plate.y = max(plate.y, uFloor + 0.012 + aSeed.z * 0.05 + corner.y * 0.12);
  vHot += uGlow * (away * b1 * 5.0 + exp(-uBurst * 3.0) * step(0.0001, uBurst) * 2.0);
  vEdge = aEdge;
  vec3 objectNormal = spin * normal;
`;

/** Any shape, built from plates around a light. It can be born, rippled, opened and shattered. */
export class Shell {
  readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  birth = 0;
  burst = 0;
  open = 0;
  busy = 0;
  gain = 0;
  readonly color = LIGHT.ask.clone();
  private breaking: 0 | 1 | -1 = 0;
  private next = 0;
  private readonly u;
  private at = new Vector3();

  constructor(shape: BufferGeometry, size: number, o: { color: string; metal?: number; rough?: number; fit?: number }) {
    this.u = {
      uBirth: { value: 0 }, uOpen: { value: 0 }, uBurst: { value: 0 }, uTime: { value: 0 }, uBusy: { value: 0 },
      uSize: { value: size }, uFit: { value: o.fit ?? 0.9 }, uFloor: { value: -10 },
      uGlow: { value: this.color }, uGain: { value: 0 },
      uRipple: { value: Array.from({ length: RIPPLES }, () => new Vector4(0, 0, 0, -1)) },
      uRippleTint: { value: Array.from({ length: RIPPLES }, () => new Color()) },
    };
    const m = new MeshStandardMaterial({ color: o.color, metalness: o.metal ?? 0.05, roughness: o.rough ?? 0.34, side: DoubleSide });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${head}`)
        .replace("#include <beginnormal_vertex>", place)
        .replace("#include <begin_vertex>", "vec3 transformed = plate;");
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 uGlow; uniform float uGain; varying vec3 vEdge; varying vec3 vHot;")
        .replace("#include <emissivemap_fragment>", `
          float rim = min(vEdge.x, min(vEdge.y, vEdge.z));
          float line = 1.0 - smoothstep(0.02, 0.09, rim);
          float inside = gl_FrontFacing ? 0.0 : 1.0;
          totalEmissiveRadiance += uGlow * uGain * (line * 0.9 + pow(1.0 - min(rim * 3.0, 1.0), 2.0) * 0.22 + inside * 0.8) + vHot * (0.5 + line * 1.6);`);
    };
    m.customProgramCacheKey = () => "shell";
    this.mesh = new Mesh(shape, m);
    this.mesh.frustumCulled = false;
  }

  /** Light lands here: a ring of plates lifts and runs outward from the spot. */
  hit(world: Vector3, color: Color, strength = 1): void {
    const k = this.next++ % RIPPLES;
    this.mesh.worldToLocal(this.at.copy(world));
    this.u.uRipple.value[k].set(this.at.x, this.at.y, this.at.z, 0);
    this.u.uRippleTint.value[k].copy(color).multiplyScalar(strength * 1.5);
  }

  shatter(): void { this.breaking = 1; }
  mend(): void { if (this.burst > 0 || this.breaking === 1) this.breaking = -1; }
  whole(): void { this.breaking = 0; this.burst = 0; }
  get broken(): boolean { return this.breaking !== 0; }

  update(dt: number, time: number): void {
    // Out along one path, and back along the very same one, faster.
    if (this.breaking) this.burst = Math.min(3, this.burst + dt * (this.breaking > 0 ? 1 : -2.6));
    if (this.breaking < 0 && this.burst <= 0) { this.whole(); this.hit(this.mesh.getWorldPosition(new Vector3()), this.color, 1.4); }
    const u = this.u, s = this.mesh.getWorldScale(this.at).x || 1;
    u.uBirth.value = this.birth; u.uBurst.value = Math.max(0, this.burst); u.uTime.value = time; u.uGain.value = this.gain;
    u.uOpen.value = damp(u.uOpen.value, this.open, 4, dt); u.uBusy.value = damp(u.uBusy.value, this.busy, 4, dt);
    u.uFloor.value = (FLOOR - this.mesh.getWorldPosition(this.at).y) / s;
    for (const r of u.uRipple.value) if (r.w >= 0) { r.w += dt; if (r.w > 2.4) r.w = -1; }
    this.mesh.visible = this.birth > 0.001;
  }
}
