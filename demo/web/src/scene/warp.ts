import { Effect, EffectAttribute } from "postprocessing";
import { Uniform, Vector2, Vector4 } from "three";

const WAVES = 4;

/** Bends the picture where a shock runs through it, and splits its colours for a moment after a crash. */
export class Warp extends Effect {
  constructor() {
    super("Warp", /* glsl */ `
      uniform vec4 uWave[${WAVES}]; uniform float uSplit, uWide;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 bend = vec2(0.0); float torn = 0.0;
        for (int i = 0; i < ${WAVES}; i++) {
          vec4 w = uWave[i]; if (w.w <= 0.0) continue;
          vec2 d = (uv - w.xy) * vec2(uWide, 1.0); float l = max(length(d), 1e-4), k = (l - w.z) / 0.055;
          float push = exp(-k * k) * w.w;
          bend -= d / l * push * k * 0.05 / vec2(uWide, 1.0); torn += push * 0.5;
        }
        vec2 at = uv + bend, off = (uv - 0.5) * (uSplit * 0.03 + torn * 0.012);
        outputColor = vec4(texture2D(inputBuffer, at + off).r, texture2D(inputBuffer, at).g, texture2D(inputBuffer, at - off).b, inputColor.a);
      }`, {
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, Uniform>([
        ["uWave", new Uniform(Array.from({ length: WAVES }, () => new Vector4()))], ["uSplit", new Uniform(0)], ["uWide", new Uniform(1)],
      ]),
    });
  }
  set(waves: { at: Vector2; radius: number; gain: number }[], split: number, wide: number): boolean {
    const slots = this.uniforms.get("uWave")!.value as Vector4[];
    slots.forEach((s, i) => { const w = waves[i]; if (w) s.set(w.at.x, w.at.y, w.radius, w.gain); else s.w = 0; });
    this.uniforms.get("uSplit")!.value = split; this.uniforms.get("uWide")!.value = wide;
    return split > 0.02 || waves.length > 0;
  }
}
