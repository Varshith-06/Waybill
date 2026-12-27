import {
  BoxGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, OctahedronGeometry, ShaderMaterial, Vector3, Vector4,
} from "three";
import { damp, spot } from "./make";
import { FLOOR, LIGHT } from "./palette";
import { Shell } from "./shell";
import { fracture, gem } from "./solid";

const MAX = 240, ROOM = 60, R = 7.3, KICKS = 6;
const LEFT = Math.PI * 0.86, RIGHT = Math.PI * 0.14; // the arc in front, left to right

/**
 * The journal: a bar for every finished step, in order, standing in a wave
 * along the front. It is on disk, so it never loses its light.
 */
export class Journal {
  readonly group = new Group();
  readonly head: Shell;
  readonly port = spot(this.group);
  readonly label = spot(this.group);
  private bars: InstancedMesh<BoxGeometry, ShaderMaterial>;
  private tall = new InstancedBufferAttribute(new Float32Array(MAX), 1);
  private born = new InstancedBufferAttribute(new Float32Array(MAX).fill(-1), 1);
  private lit = new InstancedBufferAttribute(new Float32Array(MAX).fill(-99), 1);
  private kicks = Array.from({ length: KICKS }, () => new Vector4(0, -9, 0, 0));
  private kick = 0;
  private count = 0;
  private slots = ROOM;
  private pen = 0; // where the writing head is, in bars
  private reading = -1;
  private clock = 0;
  private heat = 0;

  constructor() {
    const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const slot = new InstancedBufferAttribute(Float32Array.from({ length: MAX }, (_, i) => i), 1);
    box.setAttribute("aSlot", slot); box.setAttribute("aTall", this.tall); box.setAttribute("aBorn", this.born); box.setAttribute("aLit", this.lit);
    this.bars = new InstancedMesh(box, new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uSlots: { value: ROOM }, uColor: { value: LIGHT.saved }, uKick: { value: this.kicks } },
      vertexShader: /* glsl */ `
        attribute float aSlot, aTall, aBorn, aLit; uniform float uTime, uSlots; uniform vec4 uKick[${KICKS}];
        varying vec3 vP, vSize, vN, vFace; varying float vHot, vHere;
        void main() {
          float age = uTime - aBorn;
          vHere = aBorn < 0.0 ? 0.0 : 1.0;
          float grow = vHere * (1.0 - exp(-age * 5.0) * cos(age * 14.0));
          float again = exp(-max(uTime - aLit, 0.0) * 3.0) * step(0.0, uTime - aLit);
          float wave = 0.0; // each new bar sends a wave out through the rest
          for (int i = 0; i < ${KICKS}; i++) {
            float since = uTime - uKick[i].y; if (since < 0.0 || since > 2.0) continue;
            float d = abs(aSlot - uKick[i].x) - since * 26.0;
            wave += exp(-d * d * 0.09) * exp(-since * 2.6) * uKick[i].z;
          }
          vHot = vHere * (exp(-age * 1.7) * 1.4 + wave * 0.8) + again;
          float a = mix(${LEFT.toFixed(4)}, ${RIGHT.toFixed(4)}, (aSlot + 0.5) / uSlots);
          float wide = (${(LEFT - RIGHT).toFixed(4)} * ${R.toFixed(1)} / uSlots) * 0.62;
          float tall = mix(0.03, aTall * (1.0 + again * 0.35 + wave * 0.6), grow);
          vSize = vec3(wide, tall, 0.5); vFace = abs(normal);
          vec3 p = position * vSize;
          vec3 out_ = vec3(cos(a), 0.0, sin(a)), side = vec3(-out_.z, 0.0, out_.x);
          vec3 at = out_ * ${R.toFixed(1)} + side * p.x + out_ * p.z + vec3(0.0, p.y + ${FLOOR.toFixed(2)} + 0.02, 0.0);
          vP = position; vN = side * normal.x + out_ * normal.z + vec3(0.0, normal.y, 0.0);
          gl_Position = aSlot < uSlots ? projectionMatrix * modelViewMatrix * vec4(at, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; varying vec3 vP, vSize, vN, vFace; varying float vHot, vHere;
        void main() {
          vec3 gap = vec3(0.5 - abs(vP.x), min(vP.y, 1.0 - vP.y), 0.5 - abs(vP.z)) * vSize + vFace * 9.0;
          float d = max(min(gap.x, min(gap.y, gap.z)), 0.0), px = min(fwidth(d), 0.05), wide = max(0.016, px * 0.8);
          float line = 1.0 - smoothstep(wide - px, wide + px, d), soft = exp(-d / 0.05);
          vec3 body = vec3(0.012, 0.018, 0.020) * (0.6 + 0.8 * abs(vN.z) + vN.y);
          vec3 c = body + uColor * (line * 0.95 + soft * 0.06) + mix(uColor, vec3(1.0), 0.4) * vHot * (line * 2.6 + soft * 0.35 + 0.10 * vP.y);
          gl_FragColor = vec4(mix(vec3(0.018, 0.026, 0.030), c, vHere), 1.0);
        }`,
    }), MAX);
    const one = new Matrix4();
    for (let i = 0; i < MAX; i++) this.bars.setMatrixAt(i, one);
    this.bars.frustumCulled = false;
    this.head = new Shell(fracture(gem(new OctahedronGeometry(0.24, 0), 0.2), 3, 0.2), 0.24, { line: 0.024 });
    this.head.birth = 1;
    this.group.add(this.bars, this.head.mesh);
  }

  get size(): number { return this.count; }

  /** Tall bars are model replies, the ones that cost money. */
  private put(kind: string, when: number): void {
    const i = this.count % MAX, jitter = ((i * 7919) % 13) / 13;
    this.tall.setX(i, (kind === "request_model" ? 1.15 : kind === "request_tool" ? 0.72 : 0.36) * (0.82 + jitter * 0.4));
    this.born.setX(i, when);
    this.tall.needsUpdate = this.born.needsUpdate = true;
    this.count += 1;
  }

  write(kind: string): void {
    this.reading = -1; this.put(kind, this.clock); this.heat = 1;
    this.kicks[this.kick++ % KICKS].set((this.count - 1) % MAX, this.clock, kind === "request_model" ? 1 : 0.55, 0);
  }

  set(count: number): void {
    if (count === 0) {
      this.count = 0; this.pen = 0;
      (this.born.array as Float32Array).fill(-1); this.born.needsUpdate = true;
    }
    while (this.count < count) this.put(["request_model", "request_tool", "log"][this.count % 3], this.clock);
  }

  recall(i: number): void {
    const k = Math.min(i, Math.max(0, this.count - 1));
    this.reading = k; this.lit.setX(k % MAX, this.clock); this.lit.needsUpdate = true; this.heat = 1;
  }
  doneReading(): void { this.reading = -1; }

  /** A wave of light along everything that was saved. */
  sweep(seconds = 1.4): void {
    for (let i = 0; i < Math.min(this.count, MAX); i++) this.lit.setX(i, this.clock + (i / this.count) * seconds);
    this.lit.needsUpdate = true;
  }

  private along(bar: number, out: Vector3, y: number): Vector3 {
    const a = LEFT + (RIGHT - LEFT) * ((bar + 0.5) / this.slots);
    return out.set(Math.cos(a) * R, FLOOR + y, Math.sin(a) * R);
  }

  update(dt: number, time: number): void {
    this.clock = time;
    this.slots = damp(this.slots, Math.min(MAX, Math.max(ROOM, this.count + 4)), 4, dt);
    this.pen = damp(this.pen, this.reading >= 0 ? this.reading : Math.max(0, this.count - 1), this.reading >= 0 ? 16 : 9, dt);
    this.heat = damp(this.heat, 0, 3, dt);
    const u = this.bars.material.uniforms;
    u.uTime.value = time; u.uSlots.value = this.slots;
    this.along(this.pen, this.head.mesh.position, 1.95 - this.heat * 0.18);
    this.port.position.copy(this.head.mesh.position); this.port.position.y += 0.2;
    this.along(this.slots * 0.42, this.label.position, 1.5);
    this.head.mesh.rotation.y += dt * (1 + this.heat * 6);
    this.head.color.copy(LIGHT.saved); this.head.gain = 1.2 + this.heat * 1.6;
    this.head.update(dt);
  }
}
