import { BufferGeometry, Color, Mesh, MeshStandardMaterial, Vector3, Vector4 } from "three";
import { damp } from "./make";
import { FLOOR, LIGHT } from "./palette";

const RIPPLES = 5;

const head = /* glsl */ `
  attribute vec3 aMid; attribute vec4 aSeed; attribute vec4 aRim; attribute vec3 aSeam; attribute vec2 aKind;
  uniform float uBirth, uOpen, uBurst, uSize, uFloor;
  varying vec4 vRim; varying vec3 vSeam; varying vec2 vKind; varying vec3 vObj; varying float vLoose; varying float vHeat;
  mat3 turn(vec3 k, float a) {
    float c = cos(a), s = sin(a), o = 1.0 - c;
    return mat3(c + k.x*k.x*o, k.x*k.y*o + k.z*s, k.x*k.z*o - k.y*s,
                k.x*k.y*o - k.z*s, c + k.y*k.y*o, k.y*k.z*o + k.x*s,
                k.x*k.z*o + k.y*s, k.y*k.z*o - k.x*s, c + k.z*k.z*o);
  }
`;
const place = /* glsl */ `
  float b1 = clamp(uBirth * 1.55 - aSeed.x * 0.55, 0.0, 1.0);
  float away = 1.0 - b1 * b1 * (3.0 - 2.0 * b1); away *= away;
  vLoose = clamp(away * 30.0 + uBurst * 60.0 + uOpen * 12.0, 0.0, 1.0);
  vRim = aRim; vSeam = aSeam; vKind = aKind; vObj = position;
  vec3 out_ = normalize(aMid + (aSeed.xyz - 0.5) * 0.02 * uSize);
  float land = 0.75 + aSeed.y * 0.5;
  vec3 axis = normalize(aSeed.yzw - 0.5 + 0.001);
  mat3 spin = turn(axis, min(uBurst, land) * (2.0 + aSeed.x * 8.0) + away * (5.0 + aSeed.w * 6.0) + uOpen * (aSeed.x - 0.5) * 0.5);
  vec3 fling = normalize(out_ + (aSeed.xyz - 0.5) * 0.9) * (1.8 + aSeed.w * 4.6);
  float slow = (1.0 - exp(-uBurst * 1.5)) / 1.5;
  vec3 shift = aMid + out_ * uSize * uOpen * (0.34 + 0.4 * aSeed.z) + fling * slow - vec3(0.0, 4.4 * uBurst * uBurst, 0.0);
  // Being born: chunks spiral in from all around and lock together.
  shift = turn(vec3(0.0, 1.0, 0.0), away * (2.6 + aSeed.z * 1.4)) * (shift * (1.0 + away * (2.2 + aSeed.w * 3.2)));
  shift.y += away * (aSeed.y - 0.4) * uSize * 2.4;
  vec3 corner = spin * ((position - aMid) * (1.0 - 0.55 * away));
  vec3 plate = shift + corner;
  if (uBurst > 0.0) plate.y = max(plate.y, uFloor + 0.012 + aSeed.z * 0.05 + corner.y * 0.35);
  if (vLoose <= 0.0 && aKind.x < 0.5) plate = aMid; // whole: nothing to see inside
  vHeat = away * b1 * 4.0 + uOpen * 0.55 + exp(-uBurst * 1.7) * step(0.0001, uBurst) * (1.6 + aSeed.w * 2.2);
  vec3 objectNormal = spin * normal;
`;
const paint = /* glsl */ `
  {
    vec3 look = normalize(vViewPosition);
    // The border: every real edge, and the outline where a curved side turns away.
    float f = abs(dot(normal, look));
    float turned = vKind.y > 0.0 ? (1.0 - sqrt(max(1.0 - f * f, 0.0))) * vKind.y + vLoose * 9.0 : 9.0;
    float d = max(min(min(min(vRim.x, vRim.y), min(vRim.z, vRim.w)), turned), 0.0); // slivers can read past their own edge
    float px = min(fwidth(d), 0.08), wide = max(uLine, px);
    float line = 1.0 - smoothstep(wide - px, wide + px, d);
    float soft = exp(-max(d - wide, 0.0) / (uLine * 2.6));
    // Around the outline, or around the upright axis: where on the border this is, from 0 to 1.
    float ang = uBall > 0.5 ? atan(normal.y, normal.x) : atan(vObj.z, vObj.x) + vObj.y * 1.1 / uSize;
    float round_ = fract(ang / 6.2831853 + 0.25);
    float comet = pow(fract(round_ * uHeads - uPhase), 5.0);
    float inked = uDraw >= 1.0 ? 1.0 : 1.0 - smoothstep(uDraw - 0.02, uDraw, round_);
    float nib = uDraw >= 1.0 || uDraw <= 0.0 ? 0.0 : exp(-abs(round_ - uDraw) * 26.0);

    vec3 glow = uGlow * uGain * (line * (1.0 + uChase * comet * 4.5) + soft * (0.09 + uChase * comet * 0.4)) * inked;
    glow += mix(uGlow, vec3(1.0), 0.6) * nib * (line * 7.0 + soft);

    // Light that lands here runs around the border and closes up on the far side.
    for (int i = 0; i < ${RIPPLES}; i++) {
      float age = uRipple[i].w;
      if (age < 0.0) continue;
      float far = distance(vObj, uRipple[i].xyz) - age * uSize * 3.0;
      float w = exp(-pow(far / (uSize * 0.2), 2.0)) + exp(far / (uSize * 0.75)) * step(far, 0.0) * 0.4;
      glow += uRippleTint[i] * w * exp(-age * 1.9) * (line * 5.5 + soft * 0.75 + 0.05);
    }
    // Seams between moving storeys, and the breaks between chunks, still hot from closing.
    float s = max(min(vSeam.x, vSeam.y), 0.0), sx = min(fwidth(s), 0.08), sw = max(uLine * 0.8, sx);
    glow += uGlow * uSeam * (1.0 - smoothstep(sw - sx, sw + sx, s)) * 1.6;
    float cut = exp(-max(vSeam.z, 0.0) / (uSize * 0.022));
    glow += mix(uGlow, vec3(1.0, 0.9, 0.75), clamp(uSeal * 0.6, 0.0, 1.0)) * cut * (uSeal * 3.2 + vLoose * vHeat * 0.9);
    if (vKind.x < 0.5) { // a broken face: molten veins in dark stone, brightest while fresh
      vec3 q = vObj * (7.0 / uSize); q += sin(q.yzx * 1.7) * 0.6;
      float vein = pow(1.0 - abs(sin(q.x + q.y * 1.3 - q.z)), 3.0);
      glow = mix(uGlow, vec3(1.0, 0.85, 0.6), clamp(vHeat * 0.16, 0.0, 0.6)) * vHeat * (0.06 + 0.10 * f + vein * 0.85);
    }
    totalEmissiveRadiance += glow;
  }
`;

export type Skin = { color?: string; metal?: number; rough?: number; line?: number; ball?: boolean; heads?: number };

/**
 * A solid shape with a lit border. It is made of chunks that fit without a gap,
 * so it can be born, opened, shattered and put back together, and still look
 * like one piece the rest of the time.
 */
export class Shell {
  readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  birth = 0;
  burst = 0;
  open = 0;
  gain = 0;
  /** How much of the border is a light chasing itself around, and how fast. */
  chase = 0;
  speed = 0.35;
  /** How much of the border has been drawn yet. */
  draw = 1;
  /** Heat left in the breaks after they close, and in the seams while storeys turn. */
  seal = 0;
  seam = 0;
  readonly color = LIGHT.ask.clone();
  /** Called at the moment the last chunk is back in place. */
  onWhole?: () => void;
  private breaking: 0 | 1 | -1 = 0;
  private next = 0;
  private readonly u;
  private at = new Vector3();

  constructor(shape: BufferGeometry, size: number, o: Skin = {}) {
    this.u = {
      uBirth: { value: 0 }, uOpen: { value: 0 }, uBurst: { value: 0 }, uSize: { value: size }, uFloor: { value: -10 },
      uGlow: { value: this.color }, uGain: { value: 0 }, uLine: { value: o.line ?? 0.036 }, uBall: { value: o.ball ? 1 : 0 },
      uHeads: { value: o.heads ?? 1 }, uPhase: { value: Math.random() }, uChase: { value: 0 }, uDraw: { value: 1 },
      uSeal: { value: 0 }, uSeam: { value: 0 },
      uRipple: { value: Array.from({ length: RIPPLES }, () => new Vector4(0, 0, 0, -1)) },
      uRippleTint: { value: Array.from({ length: RIPPLES }, () => new Color()) },
    };
    const m = new MeshStandardMaterial({ color: o.color ?? "#12181d", metalness: o.metal ?? 0.25, roughness: o.rough ?? 0.38 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${head}`)
        .replace("#include <beginnormal_vertex>", place)
        .replace("#include <begin_vertex>", "vec3 transformed = plate;");
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", `#include <common>
          uniform vec3 uGlow; uniform float uGain, uLine, uBall, uHeads, uPhase, uChase, uDraw, uSeal, uSeam, uSize;
          uniform vec4 uRipple[${RIPPLES}]; uniform vec3 uRippleTint[${RIPPLES}];
          varying vec4 vRim; varying vec3 vSeam; varying vec2 vKind; varying vec3 vObj; varying float vLoose; varying float vHeat;`)
        .replace("#include <emissivemap_fragment>", paint)
        // Lights skim right over these surfaces. Keep the shine they leave from blowing out.
        .replace("#include <opaque_fragment>", "outgoingLight = min(outgoingLight - totalEmissiveRadiance, vec3(0.9)) + min(totalEmissiveRadiance, vec3(24.0));\n#include <opaque_fragment>");
    };
    m.customProgramCacheKey = () => "solid";
    this.mesh = new Mesh(shape, m);
    this.mesh.frustumCulled = false;
  }

  /** Light lands here, and runs around the border from this spot. */
  hit(world: Vector3, color: Color, strength = 1): void {
    const k = this.next++ % RIPPLES;
    this.mesh.worldToLocal(this.at.copy(world));
    this.u.uRipple.value[k].set(this.at.x, this.at.y, this.at.z, 0);
    this.u.uRippleTint.value[k].copy(color).multiplyScalar(strength);
  }

  shatter(): void { this.breaking = 1; }
  mend(): void { if (this.burst > 0 || this.breaking === 1) this.breaking = -1; }
  whole(): void { this.breaking = 0; this.burst = 0; }
  get broken(): boolean { return this.breaking !== 0; }
  get mending(): boolean { return this.breaking < 0; }

  update(dt: number): void {
    // Out along one path, and back along the very same one, faster.
    if (this.breaking) this.burst = Math.min(3, this.burst + dt * (this.breaking > 0 ? 1 : -2.8));
    if (this.breaking < 0 && this.burst <= 0) { this.whole(); this.seal = 1.6; this.onWhole?.(); }
    this.seal = damp(this.seal, 0, 2.6, dt);
    const u = this.u, s = this.mesh.getWorldScale(this.at).x || 1;
    u.uBirth.value = this.birth > 0.998 ? 1 : this.birth; u.uBurst.value = Math.max(0, this.burst); u.uGain.value = this.gain;
    u.uOpen.value = damp(u.uOpen.value, this.open, 4, dt); if (!this.open && u.uOpen.value < 0.002) u.uOpen.value = 0;
    u.uChase.value = damp(u.uChase.value, this.chase, 5, dt); u.uPhase.value = (u.uPhase.value + dt * this.speed) % 1;
    u.uDraw.value = this.draw; u.uSeal.value = this.seal; u.uSeam.value = this.seam;
    u.uFloor.value = (FLOOR - this.mesh.getWorldPosition(this.at).y) / s;
    for (const r of u.uRipple.value) if (r.w >= 0) { r.w += dt; if (r.w > 2.4) r.w = -1; }
    this.mesh.visible = this.birth > 0.001;
  }
}
