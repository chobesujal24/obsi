import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  BlendFunction,
  BloomEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
} from "postprocessing";
import sceneStateMain from "../assets/scene-state.json";
import sceneStateForra from "../assets/scene-state-forra.json";
import { SCENE_GLB_BASE64 } from "../assets/sceneGlb";
import alphaMapUrl from "../assets/alpha-map.png?url";

interface Keyframe { position: number; value: number; handles?: [number, number, number, number] }
interface PwObject {
  name?: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
  fov?: number; near?: number; far?: number; zoom?: number;
  color?: string; intensity?: number; distance?: number; decay?: number;
  animation?: { clipName?: string; loop?: boolean; speed?: number };
  controls?: { maxRotation?: { x?: number; y?: number }; easingDuration?: number };
}
interface PwMaterial { overrideObjectId?: string; emissiveIntensity: number; metalness: number; roughness: number; alphaTest: number; transparent: boolean }
interface SceneState {
  engineState: { pwObjects: Record<string, PwObject>; pwMaterials: Record<string, PwMaterial> };
  animations: { sheetsById: { DEFAULT_ANIMATION_SHEET_NAME: { sequence: { tracksByObject: Record<string, { trackIdByPropPath?: Record<string, string>; trackData?: Record<string, { keyframes?: { byId?: Record<string, Keyframe> } }> }> } } } };
}

const CFG = {
  background: 0x000000,
  ambient: { color: 0xffffff, intensity: 2 },
  lights: { "Bottom Left Light": "#18caff", "Top Right Light": "#00e7ff" } as Record<string, string>,
  material: { color: "#006cff", emissive: "#65a5ff" },
  bloom: { intensity: 1.5, radius: 0.75, luminanceThreshold: 0.9, luminanceSmoothing: 0.02849, filter: false },
  toneMapping: { mode: ToneMappingMode.AGX, adaptationRate: 1, averageLuminance: 1, middleGrey: 0.6, minLuminance: 0.01, resolution: 256, whitePoint: 4 },
  hueSaturation: { hue: -0.22235494670407757, saturation: 0.21 },
};

const PROPS = ["position.x", "position.y", "position.z", "rotation.x", "rotation.y", "rotation.z", "scale.x", "scale.y", "scale.z"] as const;
const SEGMENTS = [
  { src: "nu" as const, from: 0, to: 0.09 },
  { src: "forra" as const, from: 0.101, to: 0.459 },
  { src: "nu" as const, from: 0.35, to: 0.4002285640726433 },
];
const BLEND_W = 0.1;
const MIX_P = 0.55;
const WEIGHTS = [0.055, 0.845, 0.1];

function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const cy = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  let s = x;
  for (let i = 0; i < 8; i++) {
    const dx = (cx(s + 1e-4) - cx(s - 1e-4)) / 2e-4;
    if (Math.abs(dx) < 1e-6) break;
    const next = s - (cx(s) - x) / dx;
    if (next < 0 || next > 1 || !Number.isFinite(next)) break;
    s = next;
  }
  if (Math.abs(cx(s) - x) > 0.001) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      s = (lo + hi) / 2;
      if (cx(s) < x) lo = s; else hi = s;
    }
  }
  return cy(s);
}

function evalTrack(keys: Keyframe[], t: number): number {
  if (keys.length === 0) return 0;
  if (t <= keys[0].position) return keys[0].value;
  const last = keys[keys.length - 1];
  if (t >= last.position) return last.value;
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1].position) i++;
  const a = keys[i], b = keys[i + 1], span = b.position - a.position;
  if (span <= 0) return b.value;
  const ha = a.handles ?? [1, 1, 0, 0], hb = b.handles ?? [1, 1, 0, 0];
  const s = cubicBezier(ha[2], ha[3], hb[0], hb[1], (t - a.position) / span);
  return a.value + (b.value - a.value) * s;
}

function getKeys(state: SceneState, objName: string, prop: string): Keyframe[] {
  const objs = state.engineState.pwObjects;
  const id = Object.keys(objs).find((k) => objs[k]?.name === objName) ?? "";
  const seq = state.animations?.sheetsById?.DEFAULT_ANIMATION_SHEET_NAME?.sequence?.tracksByObject?.[id];
  const [group, axis] = prop.split(".") as ["position" | "rotation" | "scale", "x" | "y" | "z"];
  if (seq) {
    const tid = seq.trackIdByPropPath?.[JSON.stringify([group, axis])];
    const byId = tid ? seq.trackData?.[tid]?.keyframes?.byId ?? {} : {};
    const list = Object.values(byId)
      .filter((k) => typeof k.value === "number")
      .map((k) => ({ position: k.position, value: k.value, handles: k.handles ?? [1, 1, 0, 0] as [number, number, number, number] }))
      .sort((a, b) => a.position - b.position);
    if (list.length) return list;
  }
  const fallback = objs[id]?.[group]?.[axis];
  return [{ position: 0, value: typeof fallback === "number" ? fallback : +(group === "scale"), handles: [1, 1, 0, 0] }];
}

function buildSegmentFn(state: SceneState, objName: string, seg: typeof SEGMENTS[number]) {
  const tracks: Record<string, Keyframe[]> = {};
  for (const p of PROPS) {
    const k = getKeys(state, objName, p);
    tracks[p] = seg.src === "forra" && p === "position.z" ? k.map((f) => ({ ...f, value: f.value + 2.175869566035221 })) : k;
  }
  return (u: number) => {
    const t = seg.from + (seg.to - seg.from) * Math.max(0, Math.min(1, u));
    return PROPS.map((p) => evalTrack(tracks[p], t));
  };
}

function measureMotion(fn: (u: number) => number[], cam: { z: number; y: number; fov: number; aspect: number; zoom: number }): number {
  const pts = [[0, 0, 0], [1.5, 0, 0], [-1.5, 0, 0], [0, 1.5, 0], [0, -1.5, 0], [0, 0, 1.5], [0, 0, -1.5]];
  const project = (v: number[]) =>
    pts.map((pt) => {
      let x = pt[0] * v[6] * 1.5, y = pt[1] * v[7] * 1.5, z = pt[2] * v[8] * 1.5;
      let c = Math.cos(v[3]), s = Math.sin(v[3]);
      [y, z] = [y * c - z * s, y * s + z * c];
      c = Math.cos(v[4]); s = Math.sin(v[4]);
      [x, z] = [x * c + z * s, -x * s + z * c];
      c = Math.cos(v[5]); s = Math.sin(v[5]);
      [x, y] = [x * c - y * s, x * s + y * c];
      x += v[0]; y += v[1]; z += v[2];
      const dz = cam.z - z;
      if (dz <= 0.05) return null;
      const scale = (Math.tan(((cam.fov * Math.PI) / 180) / 2) * dz) / cam.zoom;
      return [x / (scale * cam.aspect), (y - cam.y) / scale];
    });
  let total = 0, prev = project(fn(0));
  for (let i = 1; i <= 240; i++) {
    const cur = project(fn(i / 240));
    let sum = 0, cnt = 0;
    for (let j = 0; j < prev.length; j++) {
      const a = prev[j], b = cur[j];
      if (a && b) { sum += Math.hypot(b[0] - a[0], b[1] - a[1]); cnt++; }
    }
    if (cnt) total += sum / cnt;
    prev = cur;
  }
  return total;
}

function buildCurve(states: { nu: SceneState; forra: SceneState }, names: { nu: string; forra: string }, cam: { z: number; y: number; fov: number; aspect: number; zoom: number }) {
  const fns = SEGMENTS.map((seg) => buildSegmentFn(states[seg.src], names[seg.src], seg));
  const dists = fns.map((f) => measureMotion(f, cam));
  const sumD = dists.reduce((a, b) => a + b, 0) || 1;
  const raw = dists.map((d, i) => (d / sumD) * (1 - MIX_P) + MIX_P * WEIGHTS[i]);
  const sumR = raw.reduce((a, b) => a + b, 0) || 1;
  const norm = raw.map((x) => x / sumR);
  const stops = [0];
  let acc = 0;
  for (const w of norm) stops.push((acc += w));
  const windows = SEGMENTS.map((_, i) => ({
    from: i === 0 ? 0 : stops[i] - BLEND_W / 2,
    to: i === SEGMENTS.length - 1 ? 1 : stops[i + 1] + BLEND_W / 2,
  }));
  const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
  return (u: number): number[] => {
    const out = Array(PROPS.length).fill(0);
    let wSum = 0;
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      if (u < win.from || u > win.to) continue;
      const w = Math.min(i === 0 ? 1 : smooth((u - win.from) / BLEND_W), i === windows.length - 1 ? 1 : smooth((win.to - u) / BLEND_W));
      if (w <= 1e-6) continue;
      const val = fns[i]((u - win.from) / (win.to - win.from));
      for (let k = 0; k < out.length; k++) out[k] += val[k] * w;
      wSum += w;
    }
    if (wSum <= 1e-6) return fns[0](0);
    for (let k = 0; k < out.length; k++) out[k] /= wSum;
    return out;
  };
}

let cachedGltfBytes: ArrayBuffer | null = null;
function getSceneBytes(): ArrayBuffer {
  if (!cachedGltfBytes) {
    const bin = atob(SCENE_GLB_BASE64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    cachedGltfBytes = bytes.buffer;
  }
  return cachedGltfBytes.slice(0);
}

export function mountUniverse(container: HTMLElement): () => void {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isSmall = innerWidth < 768;
  const isTablet = innerWidth < 1024;
  let cancelled = false;
  let cleanup: (() => void) | null = null;
  let earlyRenderer: THREE.WebGLRenderer | null = null;
  let earlyAlphaTex: THREE.Texture | null = null;
  let earlyGltfScene: THREE.Object3D | null = null;

  const disposeObjectTree = (root: THREE.Object3D) => {
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      m.geometry?.dispose?.();
      if (Array.isArray(m.material)) {
        m.material.forEach((mat) => {
          (mat as THREE.MeshStandardMaterial).alphaMap?.dispose?.();
          mat.dispose();
        });
      } else if (m.material) {
        (m.material as THREE.MeshStandardMaterial).alphaMap?.dispose?.();
        m.material.dispose();
      }
    });
  };

  // Defer one animation frame so immediate redirects/unmounts skip GLTF parsing and blob image fetches.
  let startRaf = 0;
  startRaf = requestAnimationFrame(() => {
    if (cancelled) return;
    (async () => {
    const loader = new GLTFLoader();
    const gltf = await loader.parseAsync(getSceneBytes(), "");
    earlyGltfScene = gltf.scene;
    if (cancelled) {
      disposeObjectTree(gltf.scene);
      return;
    }

    const nu = sceneStateMain as unknown as SceneState;
    const forra = sceneStateForra as unknown as SceneState;
    const objs = nu.engineState.pwObjects;
    const idOf = (name: string) => Object.keys(objs).find((k) => objs[k]?.name === name) ?? "";

    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    earlyRenderer = renderer;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, isSmall ? 1.5 : 2));
    renderer.setClearColor(CFG.background, 1);
    container.appendChild(renderer.domElement);
    Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(CFG.background);
    scene.add(new THREE.AmbientLight(CFG.ambient.color, CFG.ambient.intensity));

    const camData = objs[idOf(isTablet ? "Mobile Camera" : "Main Camera")] ?? objs[idOf("Main Camera")];
    const camera = new THREE.PerspectiveCamera(camData.fov ?? 45, 1, camData.near ?? 0.1, camData.far ?? 1000);
    // exactly as the original: camera pose comes from the authored scene state
    camera.position.set(camData.position.x, camData.position.y, camData.position.z);
    if (typeof camData.zoom === "number") {
      camera.zoom = camData.zoom;
      camera.updateProjectionMatrix();
    }

    const camRig = new THREE.Group();
    camRig.add(camera);
    scene.add(camRig);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);
    const lightsGroup = new THREE.Group();

    for (const lname of ["Bottom Left Light", "Top Right Light"]) {
      const ld = objs[idOf(lname)];
      if (!ld) continue;
      const pt = new THREE.PointLight(new THREE.Color(CFG.lights[lname] ?? ld.color ?? "#ffffff"), ld.intensity ?? 1, ld.distance ?? 0, ld.decay ?? 2);
      pt.position.set(ld.position.x, ld.position.y, ld.position.z);
      lightsGroup.add(pt);
    }

    const modelId = idOf("model");
    const mats = Object.values(nu.engineState.pwMaterials);
    const matDef = mats.find((m) => m.overrideObjectId === modelId) ?? mats[0];
    if (matDef) {
      const tex = await new THREE.TextureLoader().loadAsync(alphaMapUrl);
      earlyAlphaTex = tex;
      if (cancelled) {
        tex.dispose();
        disposeObjectTree(gltf.scene);
        renderer.domElement.remove();
        renderer.dispose();
        return;
      }
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.NoColorSpace;
      gltf.scene.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const m = mesh.material as THREE.MeshStandardMaterial;
        m.color = new THREE.Color(CFG.material.color);
        m.emissive = new THREE.Color(CFG.material.emissive);
        m.emissiveIntensity = matDef.emissiveIntensity;
        m.metalness = matDef.metalness;
        m.roughness = matDef.roughness;
        m.alphaMap = tex;
        m.alphaTest = matDef.alphaTest;
        m.transparent = matDef.transparent;
        m.side = THREE.FrontSide;
        m.needsUpdate = true;
      });
    }

    const modelObj = objs[idOf("model")];
    const modelWrap = new THREE.Group();
    if (modelObj) {
      modelWrap.position.set(modelObj.position.x, modelObj.position.y, modelObj.position.z);
      modelWrap.rotation.set(modelObj.rotation.x, modelObj.rotation.y, modelObj.rotation.z);
      modelWrap.scale.set(modelObj.scale.x, modelObj.scale.y, modelObj.scale.z);
    }
    modelWrap.add(gltf.scene);
    modelGroup.add(modelWrap);

    let mixer: THREE.AnimationMixer | null = null;
    const animCfg = modelObj?.animation;
    const freezeParam = new URLSearchParams(location.search).get("freeze");
    if (animCfg?.clipName && gltf.animations.length) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, animCfg.clipName) ?? gltf.animations[0];
      if (clip) {
        mixer = new THREE.AnimationMixer(gltf.scene);
        const action = mixer.clipAction(clip);
        action.setLoop(animCfg.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        action.play();
        mixer.timeScale = animCfg.speed ?? 1;
        if (freezeParam !== null) mixer.setTime(parseFloat(freezeParam) || 0);
      }
    }

    const composer = new EffectComposer(renderer, { depthBuffer: true, stencilBuffer: true, frameBufferType: THREE.HalfFloatType });
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new BloomEffect({
      blendFunction: BlendFunction.SCREEN,
      intensity: CFG.bloom.intensity,
      radius: CFG.bloom.radius,
      luminanceThreshold: CFG.bloom.luminanceThreshold,
      luminanceSmoothing: CFG.bloom.luminanceSmoothing,
      mipmapBlur: true,
    });
    bloom.luminancePass.enabled = CFG.bloom.filter;
    composer.addPass(new EffectPass(camera, bloom, new ToneMappingEffect(CFG.toneMapping), new HueSaturationEffect(CFG.hueSaturation)));

    const baseZoom = typeof camData.zoom === "number" ? camData.zoom : 1;
    const minScale = isTablet ? 1 : 0.62;
    let scrollProgress = 0, maxScroll = 1;
    const updateMaxScroll = () => { maxScroll = Math.max(1, document.documentElement.scrollHeight - innerHeight); };
    const onScroll = () => { scrollProgress = Math.min(1, Math.max(0, scrollY / maxScroll)); };
    const onResize = () => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.zoom = baseZoom * Math.max(minScale, Math.min(1, camera.aspect / (16 / 9)));
      camera.updateProjectionMatrix();
      updateMaxScroll();
    };
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onResize);
    onResize();
    document.fonts?.ready.then(() => { updateMaxScroll(); onScroll(); });

    const states = { nu, forra };
    const camMetrics = { z: camera.position.z, y: camData.position.y, fov: camData.fov ?? 45, aspect: camera.aspect, zoom: camData.zoom ?? 1 };
    const evalModel = buildCurve(states, { nu: "Object", forra: "Main Controller" }, camMetrics);
    const evalLights = buildCurve(states, { nu: "Object", forra: "Light Controller" }, camMetrics);
    const applyTransform = (g: THREE.Group, v: number[]) => {
      g.position.set(v[0], v[1], v[2]);
      g.rotation.set(v[3], v[4], v[5]);
      g.scale.set(v[6], v[7], v[8]);
    };

    scrollProgress = 0;
    applyTransform(modelGroup, evalModel(0));
    applyTransform(lightsGroup, evalLights(0));
    composer.render();
    const ro = new ResizeObserver(() => { updateMaxScroll(); onScroll(); });
    ro.observe(document.body);
    onScroll();

    const controls = objs[idOf("Main Camera")]?.controls;
    const maxRot = controls?.maxRotation ?? { x: 0, y: 0 };
    const damp = (controls?.easingDuration ?? 0.6) / 3;
    let curX = 0, curY = 0, targetX = 0, targetY = 0;
    const onMouseMove = (e: MouseEvent) => {
      targetX = (e.clientX / innerWidth - 0.5) * 2;
      targetY = (e.clientY / innerHeight - 0.5) * 2;
    };
    addEventListener("mousemove", onMouseMove, { passive: true });

    let pageVisible = !document.hidden, inView = true, raf = 0, running = false, lastTime = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      if (freezeParam === null) mixer?.update(dt);
      applyTransform(modelGroup, evalModel(scrollProgress));
      applyTransform(lightsGroup, evalLights(scrollProgress));
      const k = 1 - Math.exp(-dt / (damp || 1e-4));
      curX += (targetX - curX) * k;
      curY += (targetY - curY) * k;
      camRig.rotation.y = curX * (maxRot.y ?? 0);
      camRig.rotation.x = curY * (maxRot.x ?? 0);
      composer.render();
      if (running) raf = requestAnimationFrame(tick);
    };
    const syncRun = () => {
      const should = pageVisible && inView && !reduced;
      if (should && !running) { running = true; lastTime = performance.now(); raf = requestAnimationFrame(tick); }
      else if (!should && running) { running = false; cancelAnimationFrame(raf); }
    };
    const io = new IntersectionObserver((es) => { inView = es[0].isIntersecting; syncRun(); }, { threshold: 0 });
    io.observe(container);
    const onVis = () => { pageVisible = !document.hidden; syncRun(); };
    document.addEventListener("visibilitychange", onVis);
    if (reduced) tick(); else syncRun();

    cleanup = () => {
      running = false;
      cancelAnimationFrame(raf);
      removeEventListener("resize", onResize);
      removeEventListener("mousemove", onMouseMove);
      removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVis);
      ro.disconnect();
      io.disconnect();
      mixer?.stopAllAction();
      composer.dispose();
      renderer.dispose();
      earlyAlphaTex?.dispose();
      earlyAlphaTex = null;
      disposeObjectTree(scene);
      renderer.domElement.remove();
      earlyRenderer = null;
      earlyGltfScene = null;
    };
    })().catch(() => {
      earlyAlphaTex?.dispose();
      earlyAlphaTex = null;
      if (earlyGltfScene) {
        disposeObjectTree(earlyGltfScene);
        earlyGltfScene = null;
      }
      if (earlyRenderer) {
        earlyRenderer.domElement.remove();
        earlyRenderer.dispose();
        earlyRenderer = null;
      }
      if (!cancelled) container.className = "svt-still";
    });
  });

  return () => {
    cancelled = true;
    cancelAnimationFrame(startRaf);
    if (cleanup) {
      cleanup();
      return;
    }
    earlyAlphaTex?.dispose();
    earlyAlphaTex = null;
    if (earlyGltfScene) {
      disposeObjectTree(earlyGltfScene);
      earlyGltfScene = null;
    }
    if (earlyRenderer) {
      earlyRenderer.domElement.remove();
      earlyRenderer.dispose();
      earlyRenderer = null;
    }
  };
}
