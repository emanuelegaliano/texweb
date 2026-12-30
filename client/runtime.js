import 'katex/dist/katex.min.css';
import '@fontsource/libertinus-serif/400.css';
import '@fontsource/libertinus-serif/400-italic.css';
import '@fontsource/libertinus-serif/700.css';
import '@fontsource/source-sans-3/400.css';
import '@fontsource/source-sans-3/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/federo/400.css';
import './style.css';
import './story.css';
import './book.css';
import { t } from './lib/i18n.js';
import { liveUpdate } from './live.js';
import { previews } from './previews.js';
import { story, onCue } from './story.js';
import { sectionOf } from './lib/toc.js';

// widgets that come with texweb, used by commands of the dialect instead of the widget environment
const BUILTIN = {
  'texweb:model': () => import('./builtin/model.js'),
};

// runtime of the generated pages: theme, table of contents, widget mounting
export function start({ widgets }) {
  const preview = previews((el) => widgetSource.get(el));
  // what depends on the content of the page, done again when the dev server swaps it in
  const content = () => {
    preview.close();
    spy();
    reportError();
    story();
    mountWidgets({ ...BUILTIN, ...widgets });
  };
  // dev server only: before anything changes the page, so that it can tell what changed
  if (import.meta.hot) liveUpdate(import.meta.hot, { content, widgetSource: (el) => widgetSource.get(el) });
  import.meta.hot?.on('texweb:update', preview.forget);
  theme();
  menu();
  sidenotes();
  content();
}

// narrow screens: the button beside the title opens the table of contents as a panel.
// It closes with the button, a link, a click outside, Escape, or when the screen widens.
// The panel keeps the same element across a dev server update, so this is done once.
function menu() {
  const btn = document.querySelector('.tw-menu');
  const nav = document.querySelector('.tw-nav');
  if (!btn || !nav) return;
  const root = document.documentElement;
  const isOpen = () => root.classList.contains('tw-nav-open');
  const set = (open) => {
    if (open) root.style.setProperty('--tw-bar', `${document.querySelector('.tw-topbar')?.getBoundingClientRect().bottom ?? 0}px`);
    root.classList.toggle('tw-nav-open', open);
    btn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    // the page being read, a third of the way down the panel
    const current = nav.querySelector('.tw-nav-ch.current, .tw-nav-part.current');
    if (current) nav.scrollTop = current.offsetTop - nav.clientHeight / 3;
  };
  btn.addEventListener('click', () => set(!isOpen()));
  document.addEventListener('click', (e) => {
    if (!isOpen() || btn.contains(e.target)) return;
    if (!nav.contains(e.target) || e.target.closest('a')) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    set(false);
    btn.focus();
  });
  matchMedia('(min-width: 1100px)').addEventListener('change', (e) => { if (e.matches) set(false); });
}

// "report an error": a new issue prefilled with page, section, source file and the selected text
const reportLinks = new WeakSet();
function reportError() {
  const link = document.querySelector('.tw-report');
  if (!link || reportLinks.has(link)) return;
  reportLinks.add(link);
  const base = link.getAttribute('href');
  const info = JSON.parse(link.dataset.issue || '{}');
  // the section being read: the last heading above the top of the screen
  const currentSection = () => {
    let cur = null;
    for (const hd of document.querySelectorAll('.tw-main h2[id], .tw-main h3[id], .tw-main h4[id]')) {
      if (hd.getBoundingClientRect().top < 120) cur = hd; else break;
    }
    return cur;
  };
  // "3.2 Title": the number is a separate span, so join the parts with a space
  const headingText = (hd) => [...hd.childNodes].map((n) => n.textContent.trim()).filter(Boolean).join(' ');
  let selection = '';
  // the selection is read on pointerdown, before clicking the link clears it
  const grab = () => { selection = String(window.getSelection() ?? '').trim(); };
  link.addEventListener('pointerdown', grab);
  link.addEventListener('keydown', grab);
  link.addEventListener('click', () => {
    const sec = currentSection();
    const url = new URL(location.href);
    if (sec) url.hash = sec.id;
    const L = info.labels;
    const quoted = selection ? selection.slice(0, 600).split('\n').map((l) => `> ${l}`).join('\n') : '';
    const lines = [`**${L.page}**: ${url.href}`];
    if (sec) lines.push(`**${L.section}**: ${headingText(sec)}`);
    if (info.source) lines.push(`**${L.source}**: \`${info.source}\``);
    if (quoted) lines.push('', `**${L.selection}**:`, quoted);
    lines.push('', L.describe, '');
    const body = lines.join('\n');
    const title = `${L.title} ${sec ? headingText(sec) : info.page}`;
    link.href = `${base}?${new URLSearchParams({ title, body })}`;
  });
}

// footnote marks: in the margin the note is highlighted, on narrow screens it opens under its line
function sidenotes() {
  document.documentElement.classList.add('tw-js');
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('.tw-fnref a[data-note]');
    if (!a) return;
    const note = document.getElementById(`sn-${a.dataset.note}`);
    if (!note) return;
    e.preventDefault();
    if (getComputedStyle(note).float === 'none') {
      note.classList.toggle('open');
      a.setAttribute('aria-expanded', note.classList.contains('open'));
      return;
    }
    note.classList.remove('flash');
    void note.offsetWidth;
    note.classList.add('flash');
    setTimeout(() => note.classList.remove('flash'), 1500);
  });
}

// theme: automatic (follows the device, also when it changes), light or dark.
// The button cycles through the three; "automatic" is the default and is not stored.
const THEMES = ['auto', 'light', 'dark'];
const THEME_ICONS = { auto: '◐', light: '☀', dark: '☾' };
const THEME_KEY = 'texweb-theme-mode';

function theme() {
  const root = document.documentElement;
  const btn = document.querySelector('.tw-theme');
  let mode = 'auto';
  try {
    // 'texweb-theme' was written by the old two-state button: dropping it brings everyone back to automatic
    localStorage.removeItem('texweb-theme');
    const saved = localStorage.getItem(THEME_KEY);
    if (THEMES.includes(saved)) mode = saved;
  } catch { /* storage unavailable */ }
  const apply = () => {
    if (mode === 'auto') delete root.dataset.theme;
    else root.dataset.theme = mode;
    if (btn) {
      btn.textContent = THEME_ICONS[mode];
      btn.title = t('theme')[mode];
      btn.setAttribute('aria-label', t('theme')[mode]);
    }
  };
  apply();
  btn?.addEventListener('click', () => {
    mode = THEMES[(THEMES.indexOf(mode) + 1) % THEMES.length];
    try {
      if (mode === 'auto') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, mode);
    } catch { /* same */ }
    apply();
  });
}

// highlights in the table of contents the section being read, and opens its subsections.
// It is the last one whose heading has gone past the upper part of the screen: the observed area
// goes up without end, so that a jump, over many headings at once, is noticed too
let spyObserver = null;
function spy() {
  spyObserver?.disconnect();
  const entries = [...document.querySelectorAll('.tw-nav-sec a')].map((a) => ({ a, li: a.parentElement, id: a.getAttribute('href').slice(1) }));
  if (!entries.length) return;
  const levels = entries.map(({ li }) => (li.classList.contains('lv-section') ? 'section' : 'subsection'));
  const passed = new Set();
  const io = spyObserver = new IntersectionObserver((changes) => {
    for (const c of changes) {
      if (c.isIntersecting) passed.add(c.target.id);
      else passed.delete(c.target.id);
    }
    const current = entries.findLastIndex(({ id }) => passed.has(id));
    const section = sectionOf(levels, current);
    entries.forEach(({ a, li }, i) => {
      a.classList.toggle('current', i === current);
      li.classList.toggle('open', section >= 0 && sectionOf(levels, i) === section);
    });
  }, { rootMargin: '1000000px 0px -70% 0px' });
  for (const { id } of entries) { const el = document.getElementById(id); if (el) io.observe(el); }
}

// widgets load when they are about to enter the screen; until they are ready
// (or if something goes wrong) the static version compiled by LaTeX stays visible
let widgetObserver = null;
// the HTML of each widget as written in the page, before mounting: the dev server keeps a
// mounted widget across an update when the new page has the same one
const widgetSource = new WeakMap();
function mountWidgets(registry) {
  widgetObserver?.disconnect();
  const io = widgetObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      mount(e.target, registry);
    }
  }, { rootMargin: '300px 0px' });
  document.querySelectorAll('.tw-widget[data-widget]').forEach((el) => {
    // models are prepared as soon as the page is idle: starting one while the reader scrolls would be felt
    if (el.dataset.widget === 'texweb:model') { idle(() => mount(el, registry)); return; }
    // those already near the screen are mounted right away, without waiting for the observer
    const r = el.getBoundingClientRect();
    if (r.top < innerHeight + 300 && r.bottom > -300) mount(el, registry);
    else io.observe(el);
  });
}

const idle = (fn) => {
  const later = () => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 200));
  if (document.readyState === 'complete') later();
  else addEventListener('load', later, { once: true });
};

async function mount(el, registry) {
  const name = el.dataset.widget;
  const load = registry[name];
  if (!load || el.dataset.state) return;
  widgetSource.set(el, el.outerHTML);
  el.dataset.state = 'loading';
  try {
    const def = (await load()).default;
    const params = JSON.parse(el.dataset.params || '{}');
    const body = document.createElement('div');
    body.className = 'tw-widget-body';
    const fallback = el.querySelector('.tw-fallback');
    el.insertBefore(body, fallback);
    await def.mount(body, params, { fallback, onCue: (fn) => onCue(el, fn) });
    fallback?.remove();
    el.dataset.badge = t('interactive');
    el.classList.add('mounted');
    el.dataset.state = 'mounted';
  } catch (err) {
    console.error(`[texweb] widget "${name}":`, err);
    el.classList.add('failed');
    el.dataset.state = 'failed';
  }
}
