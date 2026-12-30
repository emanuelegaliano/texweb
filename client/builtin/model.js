import {
  AmbientLight, AnimationMixer, Box3, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight, ACESFilmicToneMapping,
  Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, Vector3, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { h, prefersReducedMotion } from '../lib/dom.js';
import { t } from '../lib/i18n.js';

// \model: a glTF model that turns by dragging it, and by itself when the text says so (\cue).
// The camera is a few numbers, { angle, tilt, zoom, x, y, z }: dragging and cues only change where
// they are going, and the drawing loop brings the camera there. The loop runs only while something
// moves: a still model costs nothing.

// All the models of the page share one WebGL renderer: starting one stops the page for several frames,
// so it happens once, before the reader gets to the first model (see mountWidgets in runtime.js).
// Its canvas goes from model to model, to the one that is moving; the others keep a still picture
// in a canvas of their own. Copying every frame would be simpler, but in Safari each copy stops
// the drawing of the whole page until the graphics card has taken the model in.
let studio = null;
function getStudio() {
  if (studio) return studio;
  const renderer = new WebGLRenderer({ antialias: true, alpha: true }); // throws without WebGL: the poster stays
  renderer.toneMapping = ACESFilmicToneMapping;
  const pmrem = new PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  const live = renderer.domElement;
  live.setAttribute('aria-hidden', 'true');
  let owner = null; // the model that has the canvas

  const render = ({ scene, camera, canvas: { width, height } }) => {
    if (live.width !== width || live.height !== height) renderer.setSize(width, height, false);
    renderer.render(scene, camera);
  };
  const picture = (view) => {
    render(view);
    view.context.clearRect(0, 0, view.canvas.width, view.canvas.height);
    view.context.drawImage(live, 0, 0);
  };
  studio = {
    renderer, environment,
    // moving: the model wants the canvas, unless the one that has it is moving too
    draw(view, moving) {
      if (view !== owner && (!moving || owner?.moving())) {
        picture(view);
        if (owner) render(owner);
        return;
      }
      if (view !== owner) {
        if (owner) picture(owner);
        owner = view;
        view.canvas.before(live);
        view.context.clearRect(0, 0, view.canvas.width, view.canvas.height);
      }
      render(view);
    },
    leave(view) {
      if (view === owner) owner = null;
    },
  };
  return studio;
}

// the same file used twice is loaded once
const files = new Map();
function load(src) {
  if (!files.has(src)) files.set(src, new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(src));
  return files.get(src);
}

// the light follows the mood of the page
const LIGHTS = {
  day: { sky: '#fff8e6', ground: '#9aa58c', fill: 0.9, key: '#fff3d9', power: 1.7, reflections: 0.3 },
  dusk: { sky: '#ffc79c', ground: '#5b3a5c', fill: 0.9, key: '#ff9a5c', power: 2.1, reflections: 0.2 },
  night: { sky: '#4f7f98', ground: '#0c161c', fill: 0.7, key: '#9cc7ff', power: 0.9, reflections: 0.08 },
};

const FOV = 28;
const MAX_PIXELS = 2.2e6; // of a canvas: beyond this, sharper is only slower
const rad = (deg) => (deg * Math.PI) / 180;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export default {
  name: 'texweb:model',
  async mount(el, params, { onCue }) {
    const { renderer, environment, draw, leave } = getStudio();
    const gltf = await load(params.src);
    const object = clone(gltf.scene);

    const scene = new Scene();
    scene.environment = environment;
    const camera = new PerspectiveCamera(FOV, 1, 0.05, 60);
    const { model, size } = normalized(object);
    scene.add(model, shadow(size));
    const light = lights(scene, camera);

    const canvas = h('canvas', { tabindex: 0, role: 'img', 'aria-label': [params.alt, t('turn')].filter(Boolean).join('. ') });
    const context = canvas.getContext('2d');
    const hint = h('span', { class: 'tw-model-hint', 'aria-hidden': 'true' }, t('turn'));

    // ---------------------------------------------------------------- the camera
    const view = ({ angle, tilt, zoom, at }) => ({ angle, tilt, zoom, x: at[0] ?? 0, y: at[1] ?? 0, z: at[2] ?? 0 });
    const now = view(params);
    const speed = { angle: 0, tilt: 0, zoom: 0, x: 0, y: 0, z: 0 };
    let goal = { ...now };
    let spin = params.spin && !prefersReducedMotion();
    let wake = () => {};

    // a full turn is never needed: the camera takes the shorter way round
    const go = (next) => {
      goal = view(next);
      goal.angle += Math.round((now.angle - goal.angle) / 360) * 360;
      spin = false;
      hint.classList.add('done');
      wake();
    };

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
    const touched = () => { spin = false; goal.x = goal.z = 0; hint.classList.add('done'); wake(); };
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

    // ---------------------------------------------------------------- drawing
    const mixer = params.animate && gltf.animations.length && !prefersReducedMotion() ? new AnimationMixer(object) : null;
    gltf.animations.forEach((clip) => mixer?.clipAction(clip).play());
    const picture = { scene, camera, canvas, context, moving: () => frame !== 0 };
    const paint = (moving) => { place(); draw(picture, moving); };

    // a spring without bounce: the camera starts and stops gently, also when the goal changes on the way
    const follow = (dt) => {
      const stiffness = last ? 22 : 4.2, decay = Math.exp(-stiffness * dt);
      let moving = false;
      for (const key of Object.keys(now)) {
        const still = key === 'angle' || key === 'tilt' ? 0.02 : 0.0005;
        const d = now[key] - goal[key];
        if (prefersReducedMotion() || (Math.abs(d) < still && Math.abs(speed[key]) < still)) {
          moving ||= d !== 0;
          now[key] = goal[key];
          speed[key] = 0;
          continue;
        }
        const step = (speed[key] + stiffness * d) * dt;
        speed[key] = (speed[key] - stiffness * step) * decay;
        now[key] = goal[key] + (d + step) * decay;
        moving = true;
      }
      return moving;
    };

    // a stage that is not being read is inert (see story.js): its model waits
    const stage = el.closest('.tw-stage');
    let frame = 0, before = 0, visible = false;
    const showing = () => visible && !stage?.inert;
    const tick = (time) => {
      const dt = Math.min(Math.max(time - before, 0) / 1000, 0.05);
      before = time;
      if (spin) goal.angle += dt * 14;
      mixer?.update(dt);
      const moving = [follow(dt), light.follow(dt), Boolean(mixer), spin].some(Boolean);
      if (moving) paint(true);
      frame = showing() && (moving || last) ? requestAnimationFrame(tick) : 0;
    };
    wake = () => {
      if (frame || !showing()) return;
      before = performance.now();
      frame = requestAnimationFrame(tick);
    };

    const resize = () => {
      const { clientWidth: w, clientHeight: ht } = el;
      if (!w || !ht) return;
      const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(MAX_PIXELS / (w * ht)));
      const [cw, ch] = [Math.round(w * ratio), Math.round(ht * ratio)];
      if (canvas.width === cw && canvas.height === ch) return;
      canvas.width = cw;
      canvas.height = ch;
      camera.aspect = w / ht;
      camera.updateProjectionMatrix();
      paint(false);
    };

    // everything slow is done here, while the poster is still showing
    await renderer.compileAsync(scene, camera);
    el.append(canvas, hint);
    resize();
    onCue((cue) => go(cue ?? params));

    const onMood = (e) => { light.change(e.detail); wake(); };
    document.addEventListener('texweb:mood', onMood);
    const sizes = new ResizeObserver(resize);
    sizes.observe(el);
    const turns = new MutationObserver(() => wake());
    if (stage) turns.observe(stage, { attributeFilter: ['inert'] });
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      wake();
      if (el.isConnected) return;
      // the dev server has removed the model from the page
      seen.disconnect();
      sizes.disconnect();
      turns.disconnect();
      leave(picture);
      document.removeEventListener('texweb:mood', onMood);
    });
    seen.observe(el);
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
  // the light goes from one mood to the next together with the page
  const mood = (name = document.body.dataset.mood) => {
    const l = LIGHTS[name] ?? LIGHTS.day;
    return { sky: new Color(l.sky), ground: new Color(l.ground), key: new Color(l.key), fill: l.fill, power: l.power, reflections: l.reflections };
  };
  let from = mood(), to = from, progress = 1;
  const mix = (k) => {
    fill.color.lerpColors(from.sky, to.sky, k);
    fill.groundColor.lerpColors(from.ground, to.ground, k);
    key.color.lerpColors(from.key, to.key, k);
    fill.intensity = from.fill + (to.fill - from.fill) * k;
    key.intensity = from.power + (to.power - from.power) * k;
    scene.environmentIntensity = from.reflections + (to.reflections - from.reflections) * k;
  };
  mix(1);
  return {
    change(name) {
      from = { sky: fill.color.clone(), ground: fill.groundColor.clone(), key: key.color.clone(), fill: fill.intensity, power: key.intensity, reflections: scene.environmentIntensity };
      to = mood(name);
      progress = 0;
    },
    follow(dt) {
      if (progress >= 1) return false;
      progress = prefersReducedMotion() ? 1 : Math.min(1, progress + dt / 1.2);
      mix(progress);
      return true;
    },
  };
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
