import { prefersReducedMotion } from './lib/dom.js';
import { glide, linear } from './lib/glide.js';

// What happens while the text scrolls: the scene being read, the view of its visual (\cue), the
// mood of the page (\mood). A single function looks at where the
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
    small: page?.small ?? matchMedia('(max-width: 899.98px)'),
    book: document.documentElement.classList.contains('tw-book'),
    opening: main.querySelector('.tw-opening'),
    moods: all('.tw-mark[data-mood]'),
    columns: all('.tw-column, .tw-scene-text, .tw-pager'),
    scenes: all('.tw-scene').map((el) => ({ el, stage: el.querySelector('.tw-stage'), inner: el.querySelector('.tw-stage-in'), cues: [...el.querySelectorAll('.tw-mark[data-cue]')] })),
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
  const { main, book, opening, moods, scenes, small } = page;
  const vh = innerHeight;
  // on narrow screens the visual takes the upper part, and the text is read in the lower one
  const narrow = small.matches;
  const line = vh * (narrow ? 0.8 : 0.62);

  const active = scenes.findLast(({ el }) => {
    const r = el.getBoundingClientRect();
    return r.top < line && r.bottom > vh * 0.38;
  });
  for (const { el, stage } of scenes) {
    el.classList.toggle('active', el === active?.el);
    // the visuals that are not showing are out of the way of clicks and of the keyboard
    const away = book && !narrow && el !== active?.el;
    if (stage.inert !== away) stage.inert = away;
  }
  // written only when it changes: every writing makes the browser look for the styles again
  const side = active?.el.dataset.side;
  const moving = book && !narrow && main.dataset.scene !== side && !starting;
  if (main.dataset.scene !== side) {
    if (side) main.dataset.scene = side;
    else delete main.dataset.scene;
  }
  if (active?.cues.length) show(active.el, lastAbove(active.cues, line));

  if (!book) return;
  const mood = active?.el.dataset.mood ?? lastAbove(moods, line)?.dataset.mood ?? opening?.dataset.pageMood ?? 'day';
  makeRoom(side, narrow);
  setMood(mood, moving);
  starting = false;
}

// The text goes to the side the scene leaves free, and the visual comes when the place is almost empty.
// The end of every movement is also in book.css, which is all there is on a narrow screen
const SHIFT = { left: 24, right: -24 }; // vw
function makeRoom(side, narrow) {
  const { main, columns, scenes } = page;
  if (narrow && page.wasNarrow) return;
  const jump = starting || narrow || page.wasNarrow;
  page.wasNarrow = narrow;
  glide(main, [SHIFT[side] ?? 0], ([x]) => {
    for (const el of columns) el.style.transform = narrow ? '' : `translateX(${x}vw)`;
  }, { duration: MOVE, jump });
  for (const { el, inner } of scenes) {
    const here = el.classList.contains('active');
    const from = el.dataset.side === 'left' ? -4 : 4;
    glide(inner, [here ? 1 : 0], ([k]) => {
      inner.style.opacity = narrow ? '' : k;
      inner.style.transform = narrow ? '' : `translateX(${(1 - k) * from}vw)`;
    }, { duration: here ? 600 : 250, delay: here ? 120 : 0, jump });
  }
}

// A new mood draws the whole page again, and the text would stumble if that happened while it is
// moving aside: first the page makes room (MOVE is the time it takes in book.css), then the hour
// changes. The paper fades, and halfway through the ink changes, once
const MOVE = 750, HALFWAY = 450;
let starting = true;
let wanted = null;
let timer = 0;
function setMood(mood, moving) {
  if (mood === wanted) return;
  wanted = mood;
  clearTimeout(timer);
  const paper = () => {
    const backdrop = document.querySelector('.tw-backdrop');
    backdrop?.setAttribute('data-mood', mood);
    [...backdrop?.children ?? []].forEach((el, i) => {
      glide(el, [mood === ['dusk', 'night'][i] ? 1 : 0], ([k]) => { el.style.opacity = k; }, { duration: 2 * HALFWAY, ease: linear, jump: starting });
    });
    document.dispatchEvent(new CustomEvent('texweb:mood', { detail: mood }));
    if (document.body.dataset.mood === mood) return;
    if (starting) ink();
    else timer = setTimeout(ink, HALFWAY);
  };
  const ink = () => { document.body.dataset.mood = mood; };
  if (moving) timer = setTimeout(paper, MOVE);
  else paper();
}

function show(scene, mark) {
  const view = mark ? JSON.parse(mark.dataset.cue) : null;
  if (JSON.stringify(view) === JSON.stringify(views.get(scene) ?? null)) return;
  views.set(scene, view);
  for (const widget of scene.querySelectorAll('.tw-stage .tw-widget')) listeners.get(widget)?.(view);
  for (const img of scene.querySelectorAll('.tw-stage .tw-img, .tw-stage .tw-tikz')) {
    if (img.closest('.tw-widget')) continue;
    glide(img, view ? [view.zoom, view.x, view.y] : [1, 50, 50], ([zoom, x, y]) => {
      img.style.transformOrigin = `${x}% ${y}%`;
      img.style.transform = `scale(${zoom})`;
    }, { duration: 1400, first: [1, 50, 50], jump: starting });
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
  const bar = document.querySelector('.tw-topbar');
  const draw = ([k]) => { bar.style.opacity = k; bar.style.transform = `translateY(${(k - 1) * 110}%)`; };
  if (bar) glide(bar, [1], draw, { duration: 0 });
  addEventListener('scroll', () => {
    if (Math.abs(scrollY - last) < 6) return;
    const reading = scrollY > last && scrollY > 80;
    document.documentElement.classList.toggle('tw-reading', reading);
    if (bar) glide(bar, [reading ? 0 : 1], draw, { duration: 300 });
    last = scrollY;
  }, { passive: true });
}
