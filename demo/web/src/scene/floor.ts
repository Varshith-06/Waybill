import { CircleGeometry, Color, HalfFloatType, Vector3, Vector4, type ShaderMaterial, type WebGLRenderTarget } from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { FLOOR, SKY } from "./palette";

const WAVES = 6, LAMPS = 10;

const shader = {
  name: "Floor",
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    uTime: { value: 0 }, uPower: { value: 1 }, uMirror: { value: 1 }, uLow: { value: SKY.high },
    uWave: { value: Array.from({ length: WAVES }, () => new Vector4(0, 0, -1, 0)) },
    uWaveTint: { value: Array.from({ length: WAVES }, () => new Color()) },
    uLamp: { value: Array.from({ length: LAMPS }, () => new Vector4()) },
    uLampTint: { value: Array.from({ length: LAMPS }, () => new Color()) },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW;
    void main() { vUv = textureMatrix * vec4(position, 1.0); vW = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime, uPower, uMirror; uniform vec3 uLow;
    uniform vec4 uWave[${WAVES}]; uniform vec3 uWaveTint[${WAVES}];
    uniform vec4 uLamp[${LAMPS}]; uniform vec3 uLampTint[${LAMPS}];
    varying vec4 vUv; varying vec3 vW;
    void main() {
      vec2 at = vW.xz; float r = length(at);
      vec3 view = normalize(cameraPosition - vW);
      float slant = pow(1.0 - max(view.y, 0.0), 3.0);

      // A polished floor, a little rough: the mirror image softens as it spreads.
      vec3 seen = vec3(0.0);
      if (uMirror > 0.5) {
        vec2 uv = vUv.xy / vUv.w;
        for (int i = 0; i < 12; i++) {
          float a = float(i) * 2.399963, d = sqrt((float(i) + 0.5) / 12.0);
          seen += min(texture2D(tDiffuse, uv + vec2(cos(a) * 0.0045, sin(a) * 0.011) * d).rgb, vec3(6.0));
        }
        seen /= 12.0;
      }
      // What hangs high above the floor would be mirrored far in front, away from its object: let that go.
      vec3 c = uLow * 0.5 + seen * mix(0.2, 0.62, slant) * (1.0 - smoothstep(5.5, 11.0, vW.z));

      // Points of light that only show where something is happening.
      vec3 lit = vec3(0.0);
      for (int i = 0; i < ${LAMPS}; i++) {
        vec2 d = at - uLamp[i].xz;
        float far = 1.0 + dot(d, d) * 0.22;
        lit += uLampTint[i] * uLamp[i].w / (far * far * (1.0 + uLamp[i].y * uLamp[i].y * 0.035));
      }
      vec3 wave = vec3(0.0);
      for (int i = 0; i < ${WAVES}; i++) {
        float age = uWave[i].z; if (age < 0.0) continue;
        float d = distance(at, uWave[i].xy) - age * 7.5;
        wave += uWaveTint[i] * uWave[i].w * (exp(-d * d * 5.0) + exp(-max(-d, 0.0) * 0.9) * step(d, 0.0) * 0.16) * exp(-age * 1.7);
      }
      vec2 cell = abs(fract(at * 2.2) - 0.5); float dpx = fwidth(at.x) * 2.2;
      float dot_ = 1.0 - smoothstep(0.05, 0.05 + max(dpx, 0.03), length(cell));
      dot_ *= 1.0 - smoothstep(0.2, 0.6, dpx);
      c += lit * 0.10 + wave * 0.14 + dot_ * (lit * 0.62 + wave * 2.6 + vec3(0.010, 0.016, 0.019) * uPower);
      gl_FragColor = vec4(c, 1.0 - smoothstep(13.0, 34.0, r));
    }`,
};

export class Floor {
  readonly mesh: Reflector;
  private u: ShaderMaterial["uniforms"];
  private wave = 0;
  private lamp = 0;

  constructor() {
    this.mesh = new Reflector(new CircleGeometry(36, 72), { textureWidth: 512, textureHeight: 512, clipBias: 0.002, multisample: 0, shader });
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = FLOOR;
    this.mesh.renderOrder = -1;
    const m = this.mesh.material as ShaderMaterial;
    m.transparent = true; m.depthWrite = false;
    this.u = m.uniforms;
    this.target.texture.type = HalfFloatType;
  }

  private get target(): WebGLRenderTarget { return this.mesh.getRenderTarget(); }

  resize(w: number, h: number): void { this.target.setSize(Math.round(w), Math.round(h)); }

  /** Slow machines lose the mirror first: it draws the whole scene a second time. */
  dull(): void {
    this.u.uMirror.value = 0;
    this.mesh.onBeforeRender = () => {};
  }

  /** A ring of light runs outward across the floor. */
  ring(from: Vector3, color: Color, gain = 1): void {
    const k = this.wave++ % WAVES;
    this.u.uWave.value[k].set(from.x, from.z, 0, gain);
    this.u.uWaveTint.value[k].copy(color);
  }

  begin(): void { this.lamp = 0; }
  light(at: Vector3, color: Color, gain: number): void {
    if (this.lamp >= LAMPS) return;
    this.u.uLamp.value[this.lamp].set(at.x, at.y - FLOOR, at.z, gain);
    this.u.uLampTint.value[this.lamp++].copy(color);
  }

  update(dt: number, time: number, power: number): void {
    for (let i = this.lamp; i < LAMPS; i++) this.u.uLamp.value[i].w = 0;
    for (const w of this.u.uWave.value as Vector4[]) if (w.z >= 0) { w.z += dt; if (w.z > 4) w.z = -1; }
    this.u.uTime.value = time; this.u.uPower.value = power;
  }
}
