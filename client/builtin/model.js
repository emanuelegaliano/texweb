import {
  AmbientLight, AnimationMixer, Box3, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight, ACESFilmicToneMapping,
  Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, Timer, Vector3, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { h, prefersReducedMotion } from '../lib/dom.js';
import { t } from '../lib/i18n.js';

// \model: a glTF model that turns by dragging it, and by itself when the text says so (\cue).
// The camera is four numbers, { angle, tilt, zoom, at }: dragging and cues only change where they
// are going, and the drawing loop brings the camera there.

// the light follows the mood of the page
const LIGHTS = {
  day: { sky: '#fff8e6', ground: '#9aa58c', fill: 0.9, key: '#fff3d9', power: 1.7, reflections: 0.3 },
  dusk: { sky: '#ffc79c', ground: '#5b3a5c', fill: 0.9, key: '#ff9a5c', power: 2.1, reflections: 0.2 },
  night: { sky: '#4f7f98', ground: '#0c161c', fill: 0.7, key: '#9cc7ff', power: 0.9, reflections: 0.08 },
};

const FOV = 28;
const rad = (deg) => (deg * Math.PI) / 180;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export default {
  name: 'texweb:model',
  async mount(el, params, { onCue }) {
    // throws without WebGL: the poster stays
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.toneMapping = ACESFilmicToneMapping;
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(params.src);

    const scene = new Scene();
    const camera = new PerspectiveCamera(FOV, 1, 0.05, 60);
    const { model, size } = normalized(gltf.scene);
    scene.add(model, shadow(size));

    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    const applyMood = lights(scene, camera);

    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', [params.alt, t('turn')].filter(Boolean).join('. '));
    const hint = h('span', { class: 'tw-model-hint', 'aria-hidden': 'true' }, t('turn'));
    el.append(canvas, hint);

    // ---------------------------------------------------------------- the camera
    const view = ({ angle, tilt, zoom, at }) => ({ angle, tilt, zoom, x: at[0] ?? 0, y: at[1] ?? 0, z: at[2] ?? 0 });
    const now = view(params);
    let goal = { ...now };
    let spin = params.spin && !prefersReducedMotion();
    let dirty = true;

    // a full turn is never needed: the camera takes the shorter way round
    const go = (next) => {
      goal = view(next);
      goal.angle += Math.round((now.angle - goal.angle) / 360) * 360;
      spin = false;
      hint.classList.add('done');
    };
    onCue((cue) => (cue ? go(cue) : go(params)));
    if (params.spin && !prefersReducedMotion()) spin = true;

    const place = () => {
      const fit = Math.min(1, camera.aspect); // on a narrow stage the width decides the distance
      const d = 1.04 / Math.sin(rad(FOV / 2)) / fit / now.zoom;
      const a = rad(now.angle), b = rad(now.tilt);
      const look = new Vector3((now.x * size.x) / 2, (now.y * size.y) / 2, (now.z * size.z) / 2);
      camera.position.set(Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)).multiplyScalar(d).add(look);
      camera.lookAt(look);
    };

    // ---------------------------------------------------------------- dragging, arrow keys
    let last = null;
    // after a close-up of one side the model turns around its middle again, or it would leave the stage
    const touched = () => { spin = false; goal.x = goal.z = 0; hint.classList.add('done'); };
    canvas.addEventListener('pointerdown', (e) => { last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => {
      if (!last) return;
      const [dx, dy] = [e.clientX - last[0], e.clientY - last[1]];
      last = [e.clientX, e.clientY];
      goal.angle -= (dx * 0.45) / Math.sqrt(now.zoom);
      goal.tilt = clamp(goal.tilt + (dy * 0.3) / Math.sqrt(now.zoom), -80, 85);
      if (Math.abs(dx) + Math.abs(dy) > 1) touched();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, () => { last = null; });
    canvas.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
      if (!step) return;
      e.preventDefault();
      goal.angle += step;
      touched();
    });

    // ---------------------------------------------------------------- drawing, only while on screen
    const mixer = params.animate && gltf.animations.length && !prefersReducedMotion() ? new AnimationMixer(gltf.scene) : null;
    gltf.animations.forEach((clip) => mixer?.clipAction(clip).play());
    const timer = new Timer();

    const draw = (time) => {
      timer.update(time);
      const dt = Math.min(timer.getDelta(), 0.1);
      if (spin) goal.angle += dt * 14;
      const k = prefersReducedMotion() ? 1 : 1 - Math.exp(-dt * (last ? 14 : 3.2));
      for (const key of Object.keys(now)) {
        const d = goal[key] - now[key];
        if (Math.abs(d) < 0.0005) continue;
        now[key] += d * k;
        dirty = true;
      }
      if (mixer) { mixer.update(dt); dirty = true; }
      if (!dirty) return;
      dirty = false;
      place();
      renderer.render(scene, camera);
    };

    const resize = () => {
      const { clientWidth: w, clientHeight: ht } = el;
      if (!w || !ht) return;
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setSize(w, ht, false);
      camera.aspect = w / ht;
      camera.updateProjectionMatrix();
      place();
      renderer.render(scene, camera);
    };
    const onMood = () => { applyMood(); dirty = true; };
    document.addEventListener('texweb:mood', onMood);
    const sizes = new ResizeObserver(resize);
    sizes.observe(el);
    const seen = new IntersectionObserver(([entry]) => {
      renderer.setAnimationLoop(entry.isIntersecting ? draw : null);
      if (el.isConnected) return;
      // the dev server has removed the model from the page: browsers allow few WebGL contexts
      seen.disconnect();
      sizes.disconnect();
      document.removeEventListener('texweb:mood', onMood);
      renderer.dispose();
      renderer.forceContextLoss();
    });
    seen.observe(el);
    resize();
  },
};

// any model, whatever its units: centered, inside a sphere of radius 1
function normalized(object) {
  const box = new Box3().setFromObject(object);
  const size = box.getSize(new Vector3());
  const scale = 2 / (size.length() || 1);
  object.position.sub(box.getCenter(new Vector3()));
  const model = new Group();
  model.add(object);
  model.scale.setScalar(scale);
  return { model, size: size.multiplyScalar(scale) };
}

function lights(scene, camera) {
  const fill = new HemisphereLight();
  const base = new AmbientLight('#ffffff', 0.15);
  // the main light comes from beside the reader, so the side being looked at is never in the dark
  const key = new DirectionalLight();
  key.position.set(-2.5, 3, 1.5);
  camera.add(key, key.target);
  key.target.position.set(0, 0, -4);
  scene.add(fill, base, camera);
  const apply = () => {
    const l = LIGHTS[document.body.dataset.mood] ?? LIGHTS.day;
    fill.color = new Color(l.sky);
    fill.groundColor = new Color(l.ground);
    fill.intensity = l.fill;
    key.color = new Color(l.key);
    key.intensity = l.power;
    scene.environmentIntensity = l.reflections;
  };
  apply();
  return apply;
}

// a soft shadow under the model, so that it stands on something
function shadow(size) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gradient = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(10,16,20,0.42)');
  gradient.addColorStop(1, 'rgba(10,16,20,0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 128, 128);
  const mesh = new Mesh(new PlaneGeometry(size.x * 1.9, size.z * 1.9), new MeshBasicMaterial({ map: new CanvasTexture(c), transparent: true, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = -size.y / 2 - 0.004;
  return mesh;
}
