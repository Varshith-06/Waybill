import CameraControls from "camera-controls";
import {
  BloomEffect, EffectComposer, EffectPass, RenderPass, SMAAEffect, ToneMappingEffect,
  ToneMappingMode, VignetteEffect,
} from "postprocessing";
import * as THREE from "three";
import { PX, damp } from "./make";
import { SKY } from "./palette";
import { Warp } from "./warp";
import { World, type Anchor, type PartId, type Tone } from "./world";

CameraControls.install({ THREE });

export type Pin = { id: PartId; x: number; y: number; shown: boolean; near: number };

/** Words riding on a light, where they are on screen right now. */
export type Rider = { text: string; tone: Tone; x: number; y: number; fade: number };

const HOME = { eye: new THREE.Vector3(3.4, 6.6, 26), at: new THREE.Vector3(0.9, 0.95, 0) };

/** Softboxes in a dark room: what the metal and glass reflect. */
function studio(renderer: THREE.WebGLRenderer): THREE.Texture {
  const room = new THREE.Scene();
  room.background = new THREE.Color("#0b1113");
  const box = (w: number, h: number, x: number, y: number, z: number, c: string, gain: number): void => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(gain), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); room.add(m);
  };
  box(9, 3, 0, 9, 2, "#f4f1ea", 9);
  box(2.2, 9, -9, 3, 5, "#ffe6c8", 5);
  box(2.2, 9, 9, 3, 4, "#cfe4ef", 4);
  box(12, 1.4, 0, 3, -10, "#a9d3df", 6);
  box(0.5, 10, -4, 4, 9, "#ffffff", 7);
  box(14, 14, 0, -9, 0, "#141c1f", 1);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const map = pmrem.fromScene(room, 0.03).texture;
  pmrem.dispose();
  return map;
}

export class Stage {
  readonly world = new World();
  readonly controls: CameraControls;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 160);
  private composer: EffectComposer;
  private timer = new THREE.Timer();
  private key = new THREE.DirectionalLight("#fff0dc", 1.6);
  private rim = new THREE.DirectionalLight("#b4dcea", 1.9);
  private fill = new THREE.HemisphereLight("#8fb0ba", "#0c1012", 0.42);
  private sky: THREE.ShaderMaterial;
  private dust: THREE.Points;
  private keys = new Set<string>();
  private frame = 0;
  private slow = 0;
  private mirror = true;
  private ratio: number;
  private idle = 0;
  private size = { w: 1, h: 1 };
  private pad = { left: 0, right: 0, top: 0, bottom: 0 };
  private padTo = { left: 0, right: 0, top: 0, bottom: 0 };
  private fresh = true;
  private open = false;
  private moved = false; // the visitor has taken the camera
  private cut = 0; // seconds left on a close-up the page chose itself
  private warp = new Warp();
  private warpPass: EffectPass;
  private v = new THREE.Vector3();
  private calm: boolean;
  /** Called every frame with where each label belongs on screen. */
  onPins: (pins: Pin[]) => void = () => {};
  onTags: (tags: Rider[]) => void = () => {};
  onPick: (id: PartId | null) => void = () => {};

  constructor(private host: HTMLElement) {
    this.calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.ratio = Math.min(devicePixelRatio, innerWidth < 800 ? 1.5 : 1.75);
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", stencil: false });
    this.renderer.toneMapping = THREE.NoToneMapping;
    host.append(this.renderer.domElement);
    this.scene.environment = studio(this.renderer);
    this.scene.fog = new THREE.Fog(SKY.low, 34, 90);

    this.key.position.set(7, 14, 9);
    this.rim.position.set(-9, 7, -12);
    this.scene.add(this.key, this.rim, this.fill, this.world.root);

    this.sky = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uLow: { value: SKY.low }, uHigh: { value: SKY.high }, uPower: { value: 1 } },
      vertexShader: `varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uLow, uHigh; uniform float uPower; varying vec3 vD;
        float n(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() { float h = normalize(vD).y;
          vec3 c = mix(uLow, uHigh, smoothstep(-0.05, 0.55, h));
          c = mix(c, uHigh, (1.0 - smoothstep(-0.5, 0.0, h)) * 0.6);
          vec3 d = normalize(vD); c += uLow * 1.5 * exp(-pow(d.x * 1.5, 2.0) - pow((d.y - 0.03) * 5.0, 2.0)) * step(d.z, 0.0);
          gl_FragColor = vec4(c * (0.28 + 0.72 * uPower) + (n(gl_FragCoord.xy) - 0.5) / 255.0, 1.0); }`,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(120, 32, 24), this.sky);
    this.scene.add(dome);

    const motes = new Float32Array(420 * 3);
    for (let i = 0; i < motes.length; i += 3) {
      motes[i] = (Math.random() - 0.5) * 34; motes[i + 1] = Math.random() * 14 - 2.4; motes[i + 2] = (Math.random() - 0.5) * 30;
    }
    const air = new THREE.BufferGeometry();
    air.setAttribute("position", new THREE.BufferAttribute(motes, 3));
    this.dust = new THREE.Points(air, new THREE.PointsMaterial({ color: "#cfe0e2", size: 0.035,
      transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.scene.add(this.dust);

    this.controls = new CameraControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { minDistance: 1.2, maxDistance: 70, dollyToCursor: true,
      smoothTime: 0.32, draggingSmoothTime: 0.1, maxPolarAngle: Math.PI * 0.53, dollySpeed: 0.7 });
    this.controls.setBoundary(new THREE.Box3(new THREE.Vector3(-13, -2.3, -11), new THREE.Vector3(14, 10, 12)));

    this.composer = new EffectComposer(this.renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4 });
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.warpPass = new EffectPass(this.camera, this.warp);
    this.warpPass.enabled = false;
    this.composer.addPass(this.warpPass);
    this.composer.addPass(new EffectPass(this.camera,
      new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.05, luminanceSmoothing: 0.3, intensity: 0.95, radius: 0.7 }),
      new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }),
      new VignetteEffect({ offset: 0.24, darkness: 0.62 }), new SMAAEffect()));

    this.world.onScene = () => this.closeUp();
    this.home(false);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(host);
    this.listen();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  private listen(): void {
    const el = this.renderer.domElement;
    let from: [number, number] | null = null;
    el.addEventListener("pointerdown", (e) => { from = [e.clientX, e.clientY]; this.idle = 0; });
    this.controls.addEventListener("controlstart", () => { this.moved = true; });
    el.addEventListener("wheel", () => { this.idle = 0; this.moved = true; }, { passive: true });
    el.addEventListener("pointerup", (e) => {
      if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 5) this.pick(e.offsetX, e.offsetY);
      from = null;
    });
    const typing = (e: KeyboardEvent): boolean => {
      const t = e.target as HTMLElement;
      return t.matches?.("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey;
    };
    addEventListener("keydown", (e) => { if (!typing(e)) { this.keys.add(e.code); this.idle = 0; if (/^(Key[WASDQE]|Arrow)/.test(e.code)) this.moved = true; } });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    addEventListener("blur", () => this.keys.clear());
  }

  /** The labelled part nearest to a click, if one is close enough. */
  private pick(x: number, y: number): void {
    let best: PartId | null = null, near = 62;
    for (const pin of this.pins()) {
      if (!pin.shown) continue;
      const d = Math.hypot(pin.x - x, pin.y - y);
      if (d < near) { near = d; best = pin.id; }
    }
    this.onPick(best);
  }

  /** How far back to stand to fit everything in the space the page leaves free. */
  private get reach(): number {
    const { w, h } = this.size, { left, right, top, bottom } = this.padTo;
    const wide = Math.max(160, w - left - right), tall = Math.max(160, h - top - bottom);
    const span = w < 820 ? 1.2 : 1.42;
    return Math.min(3.6, Math.max(0.8, (span * h) / wide, (0.98 * h) / tall)) * (this.open ? 1.08 : 1);
  }

  home(smooth = true): void {
    this.moved = false; this.cut = 0;
    const at = HOME.at.clone();
    const eye = this.v.copy(HOME.eye).sub(HOME.at).multiplyScalar(this.reach).add(at);
    void this.controls.setLookAt(eye.x, eye.y, eye.z, at.x, at.y, at.z, smooth && !this.calm);
  }

  /** The first agent is worth watching up close. Then step back to see the rest arrive. */
  private closeUp(): void {
    if (this.moved || this.calm) return;
    const at = this.world.where("agent-lead");
    if (!at) return;
    this.cut = 2.3;
    const back = 9.5 * Math.min(1.6, this.reach);
    void this.controls.setLookAt(at.x + back * 0.42, at.y + 0.9, at.z + back, at.x + 0.7, at.y - 0.4, at.z, true);
  }

  /** Every shape opened up, or back in one piece. */
  takeApart(on: boolean): void {
    if (on === this.open) return;
    this.open = on;
    this.world.setSpread(on);
    if (!this.moved) this.home();
  }

  /** Fly to one part and look at it from its good side. */
  visit(id: PartId | "team"): void {
    const at = id === "team" ? new THREE.Vector3(0, 3.6, 0) : this.world.where(id);
    if (!at) return;
    this.moved = true; this.cut = 0;
    const far = ({ team: 19, kernel: 12, gate: 7.5, scheduler: 7.5, journal: 11, events: 9, model: 12, files: 9,
      memory: 8, couriers: 12, prompt: 11 }[id as string] ?? 7) * Math.min(1.7, Math.max(1, this.reach * 0.9));
    at.y -= { model: 1.9, files: 1.4, memory: 1.2, scheduler: 0.8, kernel: -0.6, journal: 0.4 }[id as string] ?? 0.9;
    const away = this.v.set(id === "model" ? 0.34 : at.x > 3 ? -0.28 : at.x < -3 ? 0.3 : 0.24, 0, 1).normalize();
    void this.controls.setLookAt(at.x + away.x * far, at.y + far * 0.3, at.z + away.z * far, at.x, at.y, at.z, !this.calm);
  }

  /** Keep the picture clear of the panels that sit on top of it. */
  inset(pad: { left: number; right: number; top: number; bottom: number }): void {
    const first = this.fresh;
    this.padTo = pad; this.fresh = false;
    if (first) this.pad = { ...pad };
    if (!this.moved && this.cut <= 0) this.home(!first);
  }

  private settle(dt: number): void {
    const { w, h } = this.size;
    for (const side of ["left", "right", "top", "bottom"] as const)
      this.pad[side] = damp(this.pad[side], this.padTo[side], 4, dt);
    const { left, right, top, bottom } = this.pad;
    this.camera.setViewOffset(w, h, (right - left) / 2, (bottom - top) / 2, w, h);
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.size = { w, h };
    this.renderer.setPixelRatio(this.ratio);
    this.composer.setSize(w, h);
    PX.value = h * this.ratio;
    this.world.floor.resize(w * this.ratio * 0.5, h * this.ratio * 0.5);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.moved) this.home(false);
  }

  private pins(): Pin[] {
    const { w, h } = this.size;
    return this.world.anchors.map(({ id, at }: Anchor) => {
      at.getWorldPosition(this.v);
      const near = this.v.distanceTo(this.camera.position);
      this.v.project(this.camera);
      return { id, near, x: (this.v.x * 0.5 + 0.5) * w, y: (-this.v.y * 0.5 + 0.5) * h,
        shown: this.v.z < 1 && Math.abs(this.v.x) < 1.05 && Math.abs(this.v.y) < 1.05 };
    });
  }

  private riders(): Rider[] {
    const { w, h } = this.size;
    return this.world.tags.map((r) => {
      this.v.copy(r.at).project(this.camera);
      return { text: r.text, tone: r.tone, x: (this.v.x * 0.5 + 0.5) * w, y: (-this.v.y * 0.5 + 0.5) * h, fade: this.v.z < 1 ? r.fade : 0 };
    });
  }

  private fly(dt: number): void {
    const on = (...codes: string[]): number => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const s = 7 * dt * (on("ShiftLeft", "ShiftRight") ? 2.4 : 1);
    const right = on("KeyD", "ArrowRight") - on("KeyA", "ArrowLeft");
    const ahead = on("KeyW", "ArrowUp") - on("KeyS", "ArrowDown");
    const lift = on("KeyE") - on("KeyQ");
    if (right) void this.controls.truck(right * s, 0, true);
    if (ahead) void this.controls.forward(ahead * s, true);
    if (lift) void this.controls.elevate(lift * s, true);
  }

  drift = true;

  private tick(): void {
    this.timer.update();
    const raw = this.timer.getDelta(), dt = Math.min(raw, 0.05), time = this.timer.getElapsed();
    this.idle += dt;
    this.fly(dt);
    if (this.cut > 0) { this.cut -= dt; if (this.moved) this.cut = 0; else if (this.cut <= 0) this.home(); }
    // Sway a little when nobody is steering, so the depth shows. A full turn would put the flow back to front.
    if (this.drift && !this.calm && this.idle > 4 && !this.controls.active && !this.moved && this.cut <= 0)
      this.controls.azimuthAngle += dt * 0.036 * Math.cos((time - 1) * 0.22);
    this.settle(dt);
    this.controls.update(dt);
    this.world.update(dt, time);

    const p = Math.min(1, this.world.powered);
    this.scene.environmentIntensity = 0.08 + 0.26 * p;
    this.key.intensity = 0.1 + 1.35 * p;
    this.rim.intensity = 0.55 + 1.15 * p;
    this.fill.intensity = 0.1 + 0.32 * p;
    this.sky.uniforms.uPower.value = p;
    const fog = this.scene.fog as THREE.Fog, far = this.controls.distance;
    fog.color.copy(SKY.low).multiplyScalar(0.28 + 0.72 * p);
    fog.near = far + 8; fog.far = far + 62;
    this.dust.rotation.y = time * 0.008;

    const shake = this.calm ? 0 : this.world.shake;
    if (shake > 0.01) {
      const k = shake * 0.16;
      this.camera.position.x += Math.sin(time * 71) * k; this.camera.position.y += Math.sin(time * 83) * k;
    }
    const tear = this.calm ? 0 : this.world.flashing;
    const waves = this.calm ? [] : this.world.shocks.map((s) => {
      const near = this.v.copy(s.at).distanceTo(this.camera.position); this.v.project(this.camera);
      return { at: new THREE.Vector2(this.v.x * 0.5 + 0.5, this.v.y * 0.5 + 0.5), radius: (s.age * 17) / near + 0.02, gain: s.gain * Math.exp(-s.age * 3.2) };
    });
    this.warpPass.enabled = this.warp.set(waves, tear, this.camera.aspect);
    this.composer.render(dt);
    this.onPins(this.pins()); this.onTags(this.riders());
    this.adapt(raw);
  }

  /** Slow machine? Draw fewer pixels before dropping frames. */
  private adapt(dt: number): void {
    this.frame += 1;
    if (this.frame < 150 || document.hidden) return;
    // Under 27, because battery savers hold a perfectly able machine at 30.
    this.slow = this.slow * 0.96 + (dt > 1 / 27 ? 0.04 : 0);
    if (this.slow > 0.6 && this.mirror) {
      this.mirror = false; this.slow = 0; this.frame = 0;
      this.world.floor.dull(); this.composer.multisampling = 0;
    } else if (this.slow > 0.6 && this.ratio > 0.8) {
      this.ratio = Math.max(0.8, this.ratio * 0.82);
      this.slow = 0; this.frame = 0;
      this.resize();
    }
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.controls.dispose(); this.composer.dispose(); this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
