import {
  BoxGeometry, BufferGeometry, Color, Mesh, MeshBasicMaterial,
  Object3D, ShaderMaterial, SphereGeometry, Float32BufferAttribute,
} from "three";

/** Pixels per unit of height on screen, so lines and motes can keep a sensible size. */
export const PX = { value: 900 };

/** A lamp: dark until told otherwise, bright enough to bloom when it is. */
export const lamp = (color: Color, gain = 0): MeshBasicMaterial =>
  new MeshBasicMaterial({ color: color.clone().multiplyScalar(gain), toneMapped: false });

export function glow(m: { color: Color }, color: Color, gain: number): void {
  m.color.copy(color).multiplyScalar(gain);
}

/** The edges of a box, as twelve thin bars in one mesh. */
export function frame(w: number, h: number, d: number, thick: number): BufferGeometry {
  const at: number[] = [], bar = (x: number, y: number, z: number, px: number, py: number, pz: number): void => {
    const g = new BoxGeometry(x, y, z).toNonIndexed().translate(px, py, pz);
    at.push(...(g.getAttribute("position").array as Float32Array));
  };
  for (const s of [-1, 1]) for (const t of [-1, 1]) {
    bar(w + thick, thick, thick, 0, (s * h) / 2, (t * d) / 2);
    bar(thick, h + thick, thick, (s * w) / 2, 0, (t * d) / 2);
    bar(thick, thick, d + thick, (s * w) / 2, (t * h) / 2, 0);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(at, 3));
  return g;
}

/** Layered waves with hot veins: the living part inside every shape. */
export function plasma(g: BufferGeometry, color: Color, scale: number): Mesh<BufferGeometry, ShaderMaterial> {
  return new Mesh(g, new ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uColor: { value: color.clone() }, uGain: { value: 0 }, uScale: { value: scale } },
    vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz);
        vP = position; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `uniform float uTime, uGain, uScale; uniform vec3 uColor;
      varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main() {
        vec3 p = vP * uScale; float w = 0.0, a = 0.6;
        for (int i = 0; i < 4; i++) {
          p += sin(p.yzx * 1.7 + uTime * (0.7 + float(i) * 0.35)) * 0.55;
          w += a * (1.0 - abs(sin(p.x + p.y * 1.3 - p.z))); p *= 1.7; a *= 0.55;
        }
        float facing = max(dot(normalize(vN), normalize(vV)), 0.0);
        float veins = pow(clamp(w * 0.95, 0.0, 1.4), 3.0);
        vec3 c = uColor * (0.35 + veins * 2.0) + mix(uColor, vec3(1.0), 0.55) * pow(veins, 2.2) * 0.9;
        gl_FragColor = vec4(c * uGain * (0.45 + 0.55 * facing), 1.0);
      }`,
  }));
}

export const ball = (r: number): SphereGeometry => new SphereGeometry(r, 40, 28);

export function spot(parent: Object3D, x = 0, y = 0, z = 0): Object3D {
  const o = new Object3D(); o.position.set(x, y, z); parent.add(o); return o;
}

/** Ease a value toward a target at the same speed on any frame rate. */
export const damp = (from: number, to: number, rate: number, dt: number): number =>
  to + (from - to) * Math.exp(-rate * dt);

/** A value on a spring: push it and it swings back. */
export class Spring {
  speed = 0;
  constructor(public at: number, private stiff = 150, private drag = 13) {}
  update(to: number, dt: number): number {
    // Small steps, so a slow frame cannot throw it across the room.
    for (let left = dt; left > 0; left -= 0.012) {
      const h = Math.min(left, 0.012);
      this.speed += ((to - this.at) * this.stiff - this.speed * this.drag) * h;
      this.at += this.speed * h;
    }
    return this.at;
  }
}
