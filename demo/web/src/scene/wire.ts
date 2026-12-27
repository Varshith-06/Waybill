import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Group, Mesh, ShaderMaterial,
  Vector3, Vector4,
} from "three";

const SLOTS = 8;

/** One tube for every conduit: x is how far along, y is how far around. */
const tube = (() => {
  const along = 72, around = 10;
  const at: number[] = [], index: number[] = [];
  for (let i = 0; i <= along; i++)
    for (let j = 0; j <= around; j++) at.push(i / along, j / around, 0);
  for (let i = 0; i < along; i++)
    for (let j = 0; j < around; j++) {
      const a = i * (around + 1) + j, b = a + around + 1;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
  g.setIndex(index);
  return g;
})();

const vertex = /* glsl */ `
  uniform vec3 uP[4];
  uniform vec3 uRef;
  uniform float uR;
  varying float vU;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float t = position.x, s = 1.0 - t, a = position.y * 6.2831853;
    vec3 c = s*s*s*uP[0] + 3.0*s*s*t*uP[1] + 3.0*s*t*t*uP[2] + t*t*t*uP[3];
    vec3 d = 3.0*s*s*(uP[1]-uP[0]) + 6.0*s*t*(uP[2]-uP[1]) + 3.0*t*t*(uP[3]-uP[2]);
    vec3 T = normalize(d);
    vec3 B = normalize(cross(T, uRef));
    vec3 n = cos(a) * B + sin(a) * cross(B, T);
    vec4 world = modelMatrix * vec4(c + n * uR, 1.0);
    vU = t;
    vN = normalize(mat3(modelMatrix) * n);
    vV = normalize(cameraPosition - world.xyz);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const fragment = /* glsl */ `
  uniform vec4 uPulse[${SLOTS}];   // head, direction, tail length, gain
  uniform vec3 uTint[${SLOTS}];
  uniform vec3 uRest;
  uniform float uPower, uGrow, uTime, uLength;
  uniform vec4 uFlow;              // colour, and how strong; its sign is the direction
  uniform float uWay;
  uniform float uShell;            // 1 for the glass, 0 for the filament
  varying float vU;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    if (vU > uGrow) discard;
    float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
    vec3 lit = vec3(0.0);
    for (int i = 0; i < ${SLOTS}; i++) {
      vec4 p = uPulse[i];
      if (p.w <= 0.0) continue;
      float behind = (p.x - vU) * p.y;
      float tail = behind >= 0.0 ? exp(-behind / p.z) : exp(behind / 0.012);
      float head = exp(-pow(behind / 0.03, 2.0));
      lit += (uTint[i] * tail * 1.25 + mix(uTint[i], vec3(1.0), 0.6) * head * 1.1) * p.w;
    }
    // A call in progress keeps its wire alive with a steady current.
    float beat = fract(vU * uLength * 0.9 - uTime * 1.5 * uWay);
    lit += uFlow.rgb * uFlow.a * (0.14 + 0.85 * smoothstep(0.0, 0.5, beat) * smoothstep(1.0, 0.82, beat));
    // The growing end of a new wire burns white.
    lit += mix(vec3(1.0), vec3(1.0, 0.6, 0.25), 0.55) * exp(-(uGrow - vU) * uLength * 1.8) * step(uGrow, 0.999) * 2.2;
    vec3 glass = uRest * (0.05 + rim * 0.55) * (0.25 + 0.75 * uPower) + lit * (0.30 + rim * 0.75);
    vec3 wire = uRest * 0.16 * uPower + lit * 3.6;
    gl_FragColor = vec4(mix(wire, glass, uShell), 1.0);
  }
`;

type Pulse = {
  t: number; speed: number; back: boolean; tail: number; gain: number;
  color: Color; wait: number; arrive?: () => void;
};

export type Send = {
  color: Color; seconds?: number; back?: boolean; tail?: number; gain?: number;
  delay?: number; arrive?: () => void;
};

/** A glass wire along a cubic curve, and the light that runs through it. */
export class Wire {
  readonly group = new Group();
  readonly ends: [Vector3, Vector3, Vector3, Vector3];
  private pulses: Pulse[] = [];
  private readonly shared;

  constructor(points: [Vector3, Vector3, Vector3, Vector3], radius: number, up: Vector3,
              rest = new Color("#9fb6bd")) {
    this.ends = points;
    this.shared = {
      uP: { value: points },
      uRef: { value: up },
      uPulse: { value: Array.from({ length: SLOTS }, () => new Vector4(0, 1, 0.1, 0)) },
      uTint: { value: Array.from({ length: SLOTS }, () => new Color()) },
      uRest: { value: rest },
      uPower: { value: 1 }, uGrow: { value: 1 }, uTime: { value: 0 }, uLength: { value: 5 },
      uFlow: { value: new Vector4(0, 0, 0, 0) }, uWay: { value: 1 },
    };
    for (const [shell, r] of [[1, radius], [0, radius * 0.42]] as const) {
      const mesh = new Mesh(tube, new ShaderMaterial({
        vertexShader: vertex, fragmentShader: fragment, transparent: true,
        depthWrite: false, blending: AdditiveBlending,
        uniforms: { ...this.shared, uR: { value: r }, uShell: { value: shell } },
      }));
      mesh.frustumCulled = false;
      mesh.renderOrder = shell ? 3 : 2;
      this.group.add(mesh);
    }
  }

  set power(value: number) { this.shared.uPower.value = value; }

  /** 0 is not there yet, 1 is fully grown. */
  grown = 1;
  private growing = 0;
  private onGrown?: () => void;
  grow(seconds: number, then?: () => void): void { this.grown = 0; this.growing = 1 / seconds; this.onGrown = then; }
  shrink(seconds: number): void { this.growing = -1 / seconds; this.onGrown = undefined; }

  /** A steady current while something is still on its way. */
  private flowing = 0;
  flow(color: Color | null, back = false): void {
    this.flowing = color ? 1 : 0;
    if (!color) return;
    const f = this.shared.uFlow.value;
    f.set(color.r, color.g, color.b, f.w);
    this.shared.uWay.value = back ? -1 : 1;
  }

  get busy(): boolean { return this.pulses.length > 0; }

  send(o: Send): void {
    this.pulses.push({
      t: 0, speed: 1 / (o.seconds ?? 0.5), back: o.back ?? false, tail: o.tail ?? 0.16,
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

  /** Every light on its way through, for the flares to sit on. */
  *heads(at: Vector3): Generator<{ color: Color; gain: number }> {
    for (const p of this.pulses) {
      if (p.wait > 0 || p.t >= 1) continue;
      this.point(p.back ? 1 - p.t : p.t, at);
      yield { color: p.color, gain: p.gain };
    }
  }

  /** Where the brightest light is, for a lamp to follow. */
  lead(out: Vector3): Color | null {
    const p = this.pulses.find((q) => q.wait <= 0 && q.t < 1);
    if (!p) return null;
    this.point(p.back ? 1 - p.t : p.t, out);
    return p.color;
  }

  update(dt: number, time: number): void {
    if (this.growing) {
      this.grown = Math.min(1, Math.max(0, this.grown + dt * this.growing));
      if (this.grown === 1 || this.grown === 0) {
        const then = this.onGrown; this.growing = 0; this.onGrown = undefined;
        if (this.grown === 1) then?.();
      }
    }
    const u = this.shared;
    this.group.visible = this.grown > 0;
    u.uGrow.value = this.grown < 1 ? this.grown : 1.001; u.uTime.value = time;
    u.uLength.value = this.ends[0].distanceTo(this.ends[3]) * 1.15;
    u.uFlow.value.w += (this.flowing - u.uFlow.value.w) * (1 - Math.exp(-6 * dt));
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
      const p = live[i], slot = this.shared.uPulse.value[i];
      if (!p) { slot.w = 0; continue; }
      const fade = p.t > 1 ? Math.max(0, 1 - (p.t - 1) / (p.tail * 3)) : 1;
      slot.set(p.back ? 1 - p.t : p.t, p.back ? -1 : 1, p.tail, p.gain * fade);
      this.shared.uTint.value[i].copy(p.color);
    }
    for (const done of arrived) done();
  }
}

export type Leg = { wire: Wire; back?: boolean; seconds: number };

/** Send one light through several wires, each picking up where the last ended. */
export function travel(legs: Leg[], color: Color, arrive?: () => void, gain = 1): void {
  let delay = 0;
  legs.forEach((leg, i) => {
    leg.wire.send({
      color, gain, seconds: leg.seconds, back: leg.back, delay,
      arrive: i === legs.length - 1 ? arrive : undefined,
    });
    delay += leg.seconds;
  });
}
