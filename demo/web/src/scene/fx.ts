import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, Points, ShaderMaterial, Vector3,
} from "three";
import { PX } from "./make";
import { FLOOR } from "./palette";

/** Rows of numbers on the graphics card, overwritten oldest first. */
class Rows {
  readonly g = new InstancedBufferGeometry();
  private next = 0;
  private list: InstancedBufferAttribute[] = [];
  constructor(private max: number, sizes: Record<string, number>, corners: number[], index: number[]) {
    this.g.setAttribute("position", new BufferAttribute(new Float32Array(corners), 3));
    this.g.setIndex(index); this.g.instanceCount = max;
    for (const [name, size] of Object.entries(sizes)) {
      const a = new InstancedBufferAttribute(new Float32Array(max * size).fill(name === "aLife" ? -99 : 0), size);
      this.g.setAttribute(name, a); this.list.push(a);
    }
  }
  add(...rows: number[][]): void {
    const k = this.next++ % this.max;
    this.list.forEach((a, i) => { (a.array as Float32Array).set(rows[i], k * a.itemSize); a.addUpdateRange(k * a.itemSize, a.itemSize); a.needsUpdate = true; });
  }
}

/**
 * Streaks of light that move by themselves once thrown: outward in a burst,
 * or spiralling in to a point. Everything runs on the scene's own clock, so
 * slow motion slows them too.
 */
export class Streaks {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private rows = new Rows(7000, { aFrom: 3, aGo: 3, aTint: 3, aLife: 4 }, [0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], [0, 1, 2, 1, 3, 2]);
  private now = 0;

  constructor() {
    this.mesh = new Mesh(this.rows.g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, side: 2,
      uniforms: { uTime: { value: 0 }, uPx: PX, uFloor: { value: FLOOR + 0.03 } },
      vertexShader: /* glsl */ `
        attribute vec3 aFrom, aGo, aTint; attribute vec4 aLife; // born, how long, fall (or under zero: pulled in), size
        uniform float uTime, uPx, uFloor; varying vec3 vC; varying vec2 vAt;
        vec3 at(float age) {
          float u = clamp(age / aLife.y, 0.0, 1.0);
          if (aLife.z < 0.0) {
            float a = u * u * 5.5, c = cos(a), s = sin(a), r = 1.0 - u * u;
            vec3 g = aGo * r; return aFrom + vec3(c * g.x - s * g.z, g.y * r, s * g.x + c * g.z);
          }
          vec3 p = aFrom + aGo * (1.0 - exp(-2.3 * age)) / 2.3 - vec3(0.0, aLife.z * age * age, 0.0);
          p.y = uFloor + abs(p.y - uFloor) * (p.y < uFloor ? 0.35 : 1.0);
          return p;
        }
        void main() {
          float age = uTime - aLife.x, u = age / aLife.y;
          if (u < 0.0 || u > 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec4 a = viewMatrix * vec4(at(max(0.0, age - 0.035 - 0.03 * u)), 1.0), b = viewMatrix * vec4(at(age), 1.0);
          vec3 run = b.xyz - a.xyz; float l = length(run);
          run = l > 0.0005 ? run / l : vec3(1.0, 0.0, 0.0);
          float least = -b.z * 1.5 / (projectionMatrix[1][1] * uPx), wide = max(aLife.w, least);
          vec3 side = normalize(cross(run, b.xyz)) * wide;
          vec3 p = mix(a.xyz - run * wide, b.xyz + run * wide, position.x) + side * position.y;
          float shine = aLife.z < 0.0 ? smoothstep(0.0, 0.25, u) * (0.4 + u) : (1.0 - u) * (1.0 - u * 0.4);
          vC = mix(aTint, vec3(1.0), aLife.z < 0.0 ? u * 0.4 : 0.45 * (1.0 - u) * (1.0 - u)) * shine * (aLife.w / wide) * 3.4;
          vAt = position.xy; gl_Position = projectionMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `varying vec3 vC; varying vec2 vAt;
        void main() { float y = 1.0 - vAt.y * vAt.y; gl_FragColor = vec4(vC * y * y * (0.12 + 0.88 * vAt.x), 1.0); }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 6;
  }

  private put(from: Vector3, go: Vector3, color: Color, life: number, fall: number, size: number, wait = 0): void {
    this.rows.add([from.x, from.y, from.z], [go.x, go.y, go.z], [color.r, color.g, color.b], [this.now + wait, life, fall, size]);
  }

  private d = new Vector3();
  /** Thrown out in all directions, or mostly along `aim`. */
  burst(from: Vector3, count: number, force: number, color: Color, o: { fall?: number; life?: number; size?: number; aim?: Vector3; spread?: number } = {}): void {
    for (let i = 0; i < count; i++) {
      this.d.randomDirection();
      if (o.aim) this.d.multiplyScalar(o.spread ?? 0.6).add(o.aim).normalize();
      this.d.multiplyScalar(force * (0.25 + Math.random() * 0.95));
      this.put(from, this.d, color, (o.life ?? 0.7) * (0.5 + Math.random() * 0.7), o.fall ?? 0.6, (o.size ?? 0.016) * (0.6 + Math.random() * 0.8));
    }
  }
  /** Drawn in from around a point, faster and faster. */
  gather(to: Vector3, count: number, reach: number, color: Color, seconds: number, spread = 0.35): void {
    for (let i = 0; i < count; i++) {
      this.d.randomDirection().multiplyScalar(reach * (0.55 + Math.random() * 0.6)); this.d.y *= 0.8;
      const wait = Math.random() * seconds * spread;
      this.put(to, this.d, color, seconds - wait, -1, 0.013 + Math.random() * 0.012, wait);
    }
  }
  update(time: number): void { this.now = time; this.mesh.material.uniforms.uTime.value = time; }
}

/** Rings of light that open outward: facing you, or square to the way a light was travelling. */
export class Rings {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private rows = new Rows(48, { aAt: 3, aAxis: 4, aTint: 3, aLife: 4 }, [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], [0, 1, 2, 0, 2, 3]);
  private now = 0;

  constructor() {
    this.mesh = new Mesh(this.rows.g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, side: 2, uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aAt, aTint; attribute vec4 aAxis, aLife; // born, how long, radius, -
        uniform float uTime; varying vec2 vAt; varying vec3 vC; varying float vU;
        void main() {
          float u = (uTime - aLife.x) / aLife.y; vU = u; vAt = position.xy; vC = aTint;
          if (u < 0.0 || u > 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec4 c;
          if (aAxis.w < 0.5) { c = viewMatrix * vec4(aAt, 1.0); c.xy += position.xy * aLife.z; }
          else {
            vec3 n = normalize(aAxis.xyz), a = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), b = cross(n, a);
            c = viewMatrix * vec4(aAt + (a * position.x + b * position.y) * aLife.z, 1.0);
          }
          gl_Position = projectionMatrix * c;
        }`,
      fragmentShader: /* glsl */ `varying vec2 vAt; varying vec3 vC; varying float vU;
        void main() {
          float r = length(vAt), e = (1.0 - pow(1.0 - vU, 3.0)) * 0.94, d = r - e, px = fwidth(r);
          float edge = exp(-pow(d / max(0.014 * (1.0 - vU * 0.5), px), 2.0)), inside = exp(d * 9.0) * step(d, 0.0) * 0.12;
          float left = (1.0 - vU) * (1.0 - vU);
          gl_FragColor = vec4((mix(vC, vec3(1.0), 0.35 * left) * edge * 2.6 + vC * inside) * left * step(r, 1.0), 1.0);
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 5;
  }
  open(at: Vector3, radius: number, color: Color, gain = 1, seconds = 0.8, axis?: Vector3): void {
    this.rows.add([at.x, at.y, at.z], axis ? [axis.x, axis.y, axis.z, 1] : [0, 0, 0, 0],
      [color.r * gain, color.g * gain, color.b * gain], [this.now, seconds, radius, 0]);
  }
  update(time: number): void { this.now = time; this.mesh.material.uniforms.uTime.value = time; }
}

/** Soft flares on the front of every moving light, with a thin streak across like a lens would give. */
export class Flares {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  private static readonly MAX = 96;
  private at = new Float32Array(Flares.MAX * 3);
  private tint = new Float32Array(Flares.MAX * 3);
  private n = 0;
  private g = new BufferGeometry();

  constructor() {
    this.g.setAttribute("position", new BufferAttribute(this.at, 3));
    this.g.setAttribute("aTint", new BufferAttribute(this.tint, 3));
    this.points = new Points(this.g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uPx: PX },
      vertexShader: /* glsl */ `attribute vec3 aTint; uniform float uPx; varying vec3 vT;
        void main() { vT = aTint; vec4 v = modelViewMatrix * vec4(position, 1.0); float g = max(aTint.r, max(aTint.g, aTint.b));
          gl_PointSize = clamp((0.6 + 0.35 * min(g, 3.0)) * projectionMatrix[1][1] * uPx * 0.5 / -v.z, 4.0, 420.0); gl_Position = projectionMatrix * v; }`,
      fragmentShader: /* glsl */ `varying vec3 vT;
        void main() { vec2 p = (gl_PointCoord - 0.5) * 2.0; float d = length(p), fade = max(1.0 - d, 0.0);
          float c = pow(fade, 4.0) * 0.5 + smoothstep(0.13, 0.0, d) * 2.2 + exp(-abs(p.y) * 60.0) * fade * fade * 0.55;
          gl_FragColor = vec4((vT + smoothstep(0.09, 0.0, d) * 0.9) * c, 1.0); }`,
    }));
    this.points.frustumCulled = false; this.points.renderOrder = 8;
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
