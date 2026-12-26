// Dev server only. When a source changes, texweb regenerates the site and, once every file
// is written, sends 'texweb:update'. The page does not reload: it fetches its new version and
// swaps in what changed, so nothing flashes, and the block of text that was at the top of the
// screen stays there. It reloads only when the code of a widget has changed (a module already
// loaded cannot be replaced), and then it finds the same block again after the reload.

const SAVED = 'texweb-live-position';

export function liveUpdate(hot, { content, widgetSource }) {
  // read before the runtime touches the page: an update that changes nothing is skipped
  let current = fingerprint(document);
  let queue = Promise.resolve();
  hot.on('texweb:update', ({ reload } = {}) => {
    queue = queue
      .then(() => (reload ? reloadPage() : update()))
      .catch((err) => {
        console.error('[texweb] the page could not be updated, reloading it:', err);
        reloadPage();
      });
  });
  // Vite reloads by itself when the code of texweb changes: keep the position across it too
  hot.on('vite:beforeFullReload', savePosition);
  restorePosition();
  // leaving the page in any other way (a reload by hand, a link) the browser restores the
  // offset by itself, as usual
  addEventListener('pagehide', () => {
    if (!reloading) try { history.scrollRestoration = 'auto'; } catch { /* unavailable */ }
  });

  async function update() {
    const res = await fetch(location.pathname, { cache: 'no-store', headers: { accept: 'text/html' } });
    // the page no longer exists (a chapter renamed, for instance): show what the server says
    if (!res.ok) return reloadPage();
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    if (!doc.querySelector('.tw-main')) return reloadPage();
    const next = fingerprint(doc);
    // e.g. only the PDF was compiled again, or another chapter changed
    if (next === current) return;
    current = next;
    const anchor = findAnchor();
    swap(doc, widgetSource);
    content();
    if (anchor) hold(anchor, { ms: 1500 });
  }
}

function reloadPage() {
  savePosition();
  location.reload();
}

// what the generator wrote, without what the runtime changes afterwards (the theme button)
function fingerprint(doc) {
  const parts = ['.tw-brand', '.tw-pdf', '.tw-report', '.tw-layout'].map((s) => doc.querySelector(s)?.outerHTML ?? '');
  return [doc.title, doc.getElementById('tw-palette')?.textContent ?? '', ...parts].join('\u0000');
}

// ---------------------------------------------------------------------- swapping the content
function swap(doc, widgetSource) {
  document.title = doc.title;
  const palette = document.getElementById('tw-palette');
  const nextPalette = doc.getElementById('tw-palette');
  if (palette && nextPalette) palette.textContent = nextPalette.textContent;

  // top bar: the theme button keeps its state and its listener
  const brand = document.querySelector('.tw-brand');
  const nextBrand = doc.querySelector('.tw-brand');
  if (brand && nextBrand) brand.replaceWith(nextBrand);
  const actions = document.querySelector('.tw-actions');
  const nextActions = doc.querySelector('.tw-actions');
  if (actions && nextActions) {
    const themeButton = actions.querySelector('.tw-theme');
    actions.replaceChildren(...[...nextActions.children].map((el) => (themeButton && el.matches('.tw-theme') ? themeButton : el)));
  }

  // table of contents, at the same scroll position
  const nav = document.querySelector('.tw-nav');
  const nextNav = doc.querySelector('.tw-nav');
  if (nav && nextNav) {
    const top = nav.scrollTop;
    nav.replaceChildren(...nextNav.childNodes);
    nav.scrollTop = top;
  }

  const main = document.querySelector('.tw-main');
  const body = document.createDocumentFragment();
  body.append(...doc.querySelector('.tw-main').childNodes);
  keepWidgets(main, body, widgetSource);
  main.replaceChildren(body);
}

// a mounted widget whose HTML in the page has not changed is kept as it is, with its state,
// instead of showing the static version and mounting it again
function keepWidgets(main, body, widgetSource) {
  const mounted = new Map();
  for (const el of main.querySelectorAll('.tw-widget[data-state="mounted"]')) {
    const src = widgetSource(el);
    if (!src) continue;
    if (!mounted.has(src)) mounted.set(src, []);
    mounted.get(src).push(el);
  }
  if (!mounted.size) return;
  for (const el of body.querySelectorAll('.tw-widget[data-widget]')) {
    const old = mounted.get(el.outerHTML)?.shift();
    if (old) el.replaceWith(old);
  }
}

// ---------------------------------------------------------------------- reading position
// The block at the top of the screen and its distance from the top. After the update it is
// found again by its place in the page and by its text: if text was added above it, the place
// changes but the text does not; if it is the block being edited, the text changes but the
// place does not.
function findAnchor() {
  const main = document.querySelector('.tw-main');
  if (!main) return null;
  const bar = document.querySelector('.tw-topbar')?.getBoundingClientRect().bottom ?? 0;
  const box = main.getBoundingClientRect();
  const x = box.left + box.width / 3;
  for (let y = Math.max(bar, box.top) + 4; y < Math.min(innerHeight, box.bottom); y += 12) {
    let el = document.elementFromPoint(x, y);
    // the visual of a scene stays still while the text scrolls: the text is on the other side
    if (el?.closest('.tw-stage')) el = document.elementFromPoint(box.left + box.width * 0.75, y);
    if (!el || el === main || !main.contains(el) || el.closest('.tw-stage')) continue;
    // a widget is one block; a formula is a block even though KaTeX is made of inline boxes
    el = el.closest('.tw-widget') ?? el.closest('.katex')?.parentElement ?? el;
    while (el.parentElement !== main && el !== main && isInline(el)) el = el.parentElement;
    if (el === main) continue;
    const path = [];
    for (let n = el; n !== main; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
    const tag = el.tagName;
    return {
      el, path, tag,
      text: signature(el),
      order: [...main.getElementsByTagName(tag)].indexOf(el),
      top: el.getBoundingClientRect().top,
      scrollY,
    };
  }
  return null;
}

const isInline = (el) => /^(inline|contents)/.test(getComputedStyle(el).display);

const signature = (el) => el.textContent.replace(/\s+/g, ' ').trim().slice(0, 200)
  || el.querySelector('img')?.getAttribute('src') || el.outerHTML.slice(0, 200);

function locate(a) {
  if (a.el?.isConnected) return a.el; // a widget kept as it was
  const main = document.querySelector('.tw-main');
  if (!main) return null;
  let at = main;
  for (const i of a.path) at = at?.children[i];
  if (at && signature(at) === a.text) return at;
  // the same block somewhere else: something was added or removed before it
  let best = null, dist = Infinity;
  [...main.getElementsByTagName(a.tag)].forEach((el, i) => {
    if (Math.abs(i - a.order) < dist && signature(el) === a.text) { best = el; dist = Math.abs(i - a.order); }
  });
  if (best) return best;
  // the block itself was edited: it is still in the same place
  return at?.tagName === a.tag ? at : null;
}

// puts the block back at its distance from the top and keeps it there while the page
// settles (images, fonts, widgets that mount), until the reader scrolls.
// Block not found: after a swap the offset has not moved; after a reload it is set again.
function hold(a, { ms, reloaded = false }) {
  const el = locate(a);
  if (!el) {
    if (reloaded) scrollTo({ top: a.scrollY, behavior: 'instant' });
    return;
  }
  const stop = new AbortController();
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    addEventListener(type, () => stop.abort(), { signal: stop.signal, passive: true, capture: true });
  }
  // counted in frames too: a window in the background draws none, and the page may still
  // move when it comes back to the front
  const end = performance.now() + ms;
  let frames = 0, expected = null;
  const step = () => {
    if (stop.signal.aborted || !el.isConnected) return;
    // scrolled by something else (the scroll bar, a link in the table of contents): stop
    if (expected !== null && Math.abs(scrollY - expected) > 1) return stop.abort();
    const d = el.getBoundingClientRect().top - a.top;
    if (Math.abs(d) >= 1) scrollTo({ top: scrollY + d, behavior: 'instant' });
    expected = scrollY;
    frames++;
    if (performance.now() < end || frames < 30) requestAnimationFrame(step);
    else stop.abort();
  };
  step();
}

// across a reload the position goes through sessionStorage
let reloading = false;
function savePosition() {
  reloading = true;
  const a = findAnchor();
  if (!a) return;
  const { el, ...saved } = a;
  try {
    sessionStorage.setItem(SAVED, JSON.stringify({ ...saved, page: location.pathname, time: Date.now() }));
    // the browser would scroll to the old offset first, and then the page would jump
    history.scrollRestoration = 'manual';
  } catch { /* storage unavailable: the browser restores the offset by itself */ }
}

function restorePosition() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(SAVED));
    sessionStorage.removeItem(SAVED);
  } catch { /* same */ }
  if (!saved || saved.page !== location.pathname || Date.now() - saved.time > 30000) return;
  hold(saved, { ms: 2500, reloaded: true });
}
