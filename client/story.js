import { prefersReducedMotion } from './lib/dom.js';

// What happens while the text scrolls: the scene being read, the view of its visual (\cue), the
// mood of the page (\mood), the landscape behind the title. A single function looks at where the
// marks written by texweb are on the screen and sets everything from there: it remembers nothing,
// so going back up or jumping to a section works like scrolling down.

const listeners = new WeakMap(); // widget -> function called with the view of each \cue
const views = new WeakMap(); // scene -> its current view, null before the first \cue
let page = null;
let videos = null;

// for the widgets: fn(view) at every \cue of the scene they are in, fn(null) back at the beginning
export function onCue(widget, fn) {
  listeners.set(widget, fn);
  const view = views.get(widget.closest('.tw-scene'));
  if (view) fn(view);
}

// called again when the dev server replaces the content of the page
export function story() {
  const main = document.querySelector('.tw-main');
  const all = (selector) => [...main.querySelectorAll(selector)];
  const first = !page;
  page = {
    main,
    book: document.documentElement.classList.contains('tw-book'),
    opening: main.querySelector('.tw-opening'),
    moods: all('.tw-mark[data-mood]'),
    scenes: all('.tw-scene').map((el) => ({ el, cues: [...el.querySelectorAll('.tw-mark[data-cue]')] })),
  };
  ambientVideos(all('video[data-ambient]'));
  if (first) {
    let queued = false;
    const later = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; update(); });
    };
    addEventListener('scroll', later, { passive: true });
    addEventListener('resize', later);
    if (page.book) topbar();
  }
  update();
}

const lastAbove = (marks, line) => marks.findLast((m) => m.getBoundingClientRect().top < line);

function update() {
  const { main, book, opening, moods, scenes } = page;
  const vh = innerHeight;
  // on narrow screens the visual takes the upper part, and the text is read in the lower one
  const line = vh * (matchMedia('(max-width: 899.98px)').matches ? 0.8 : 0.62);

  const active = scenes.findLast(({ el }) => {
    const r = el.getBoundingClientRect();
    return r.top < line && r.bottom > vh * 0.38;
  });
  for (const { el } of scenes) el.classList.toggle('active', el === active?.el);
  if (active) main.dataset.scene = active.el.dataset.side;
  else delete main.dataset.scene;
  if (active?.cues.length) show(active.el, lastAbove(active.cues, line));

  if (!book) return;
  const mood = active?.el.dataset.mood ?? lastAbove(moods, line)?.dataset.mood ?? opening?.dataset.pageMood ?? 'day';
  if (document.body.dataset.mood !== mood) {
    document.body.dataset.mood = mood;
    document.dispatchEvent(new CustomEvent('texweb:mood', { detail: mood }));
  }
  if (opening && scrollY < opening.offsetHeight && !prefersReducedMotion()) opening.style.setProperty('--scroll', `${scrollY}px`);
}

function show(scene, mark) {
  const view = mark ? JSON.parse(mark.dataset.cue) : null;
  if (JSON.stringify(view) === JSON.stringify(views.get(scene) ?? null)) return;
  views.set(scene, view);
  for (const widget of scene.querySelectorAll('.tw-stage .tw-widget')) listeners.get(widget)?.(view);
  for (const img of scene.querySelectorAll('.tw-stage .tw-img, .tw-stage .tw-tikz')) {
    if (img.closest('.tw-widget')) continue;
    img.style.transformOrigin = view ? `${view.x}% ${view.y}%` : '';
    img.style.transform = view ? `scale(${view.zoom})` : '';
  }
}

// silent loops play only while they are on the screen; with reduced motion they get their controls
function ambientVideos(list) {
  videos?.disconnect();
  if (prefersReducedMotion()) { for (const v of list) v.controls = true; return; }
  videos = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) target.play().catch(() => { target.controls = true; });
      else target.pause();
    }
  }, { threshold: 0.15 });
  for (const v of list) { v.muted = true; videos.observe(v); }
}

// book layout: the top bar leaves while reading on, and comes back when scrolling up
function topbar() {
  let last = scrollY;
  addEventListener('scroll', () => {
    if (Math.abs(scrollY - last) < 6) return;
    document.documentElement.classList.toggle('tw-reading', scrollY > last && scrollY > 80);
    last = scrollY;
  }, { passive: true });
}
