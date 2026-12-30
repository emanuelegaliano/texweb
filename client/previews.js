import { h } from './lib/dom.js';
import { glide } from './lib/glide.js';

// Previews of the references: with the pointer on "figure 9.2", a card in the margin shows the figure,
// so there is no need to leave the line and come back. A click follows the link, as always. It works for
// what can be read alone, also in another chapter: figures, tables, algorithms, boxes and formulas.
// References to sections have no preview, and nothing has one on touch and narrow screens, or in the
// book layout, whose margin belongs to the scenes.

const PREVIEWED = '.tw-float, .tw-box, .tw-math';
const ROOM = '(hover: hover) and (min-width: 860px)';

// ---------------------------------------------------------------------- which references
// some hosts, like GitHub Pages, serve b.html as b too
const pathOf = (url) => url.pathname.replace(/\.html$/, '');

const folderOf = (url) => url.pathname.replace(/[^/]*$/, '');

// what a link leads to: the id of an element, and the address of its page, null when it is this one.
// Null for a link without a target or out of the notes, whose pages are all in one folder.
// Both arguments are absolute addresses
export function previewTarget(href, page) {
  const url = new URL(href), here = new URL(page);
  const id = decodeURIComponent(url.hash.slice(1));
  if (!id || url.origin !== here.origin || folderOf(url) !== folderOf(here)) return null;
  return { id, page: pathOf(url) === pathOf(here) ? null : url.pathname };
}

// ---------------------------------------------------------------------- the pages of other chapters
// Loads each page once; one that could not be loaded is tried again the next time
export function createPages(load) {
  const pages = new Map();
  return {
    get(url) {
      if (!pages.has(url)) pages.set(url, load(url).catch((err) => { pages.delete(url); throw err; }));
      return pages.get(url);
    },
    forget: () => pages.clear(),
  };
}

async function loadPage(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return new DOMParser().parseFromString(await res.text(), 'text/html');
}

// ---------------------------------------------------------------------- where the card goes
const GAP = 24; // from the text
const EDGE = 16; // from the borders of the screen
const LINE = 8; // from the line of the reference
const MARGIN = [288, 384]; // width of a card that stays in the margin, at least and at most
const WIDEST = 544;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// room: the width of the margin; content: the width the content needs, 0 for text, which adapts.
// The card covers the text beside it only as much as a wide figure requires
export const cardWidth = (room, content) => clamp(content, clamp(room, ...MARGIN), WIDEST);

// Position of a card of the given size, in the coordinates of the screen, and the height it can have.
// ref: the box of the reference; column: the box of the text; view: { width, top, bottom }, the part of
// the screen under the top bar. The card is level with the line; when it is wider than the margin it
// goes under the line, or above it, so that the sentence being read stays visible
export function placeCard({ ref, column, card, view }) {
  const min = view.top + EDGE, max = view.bottom - EDGE;
  const left = Math.min(column.right + GAP, view.width - EDGE - card.width);
  if (left >= column.right) {
    return { left, top: clamp(ref.top, min, Math.max(min, max - card.height)), maxHeight: max - min };
  }
  const under = max - (ref.bottom + LINE), above = ref.top - LINE - min;
  if (card.height <= under || under >= above) return { left, top: ref.bottom + LINE, maxHeight: under };
  return { left, top: Math.max(min, ref.top - LINE - card.height), maxHeight: above };
}

// ---------------------------------------------------------------------- when it opens and closes
const OPEN_AFTER = 150; // a pointer that crosses the text opens nothing
const CLOSE_AFTER = 250; // the time to go from the reference to the card

// Decides which reference has the card. It draws nothing: it calls show(ref) and hide()
export function createPreview({ show, hide }) {
  let current = null;
  let opening = 0, closing = 0;
  const wait = () => {
    clearTimeout(opening);
    clearTimeout(closing);
    opening = closing = 0;
  };
  const open = (ref) => {
    wait();
    current = ref;
    show(ref);
  };
  const close = () => {
    wait();
    if (!current) return;
    current = null;
    hide();
  };
  return {
    // the pointer is on a reference
    point(ref) {
      wait();
      if (ref !== current) opening = setTimeout(() => open(ref), OPEN_AFTER);
    },
    // the pointer is neither on a reference nor on the card
    leave() {
      clearTimeout(opening);
      if (current && !closing) closing = setTimeout(close, CLOSE_AFTER);
    },
    // the pointer is on the card, to scroll a long one
    stay: wait,
    // at once, also when the card was about to open
    close,
  };
}

// ---------------------------------------------------------------------- the card
// The target as it was written: a mounted widget cannot be copied, so its static figure is shown.
// Ids stay with the original, and footnotes too
function copyOf(target, widgetSource) {
  const copy = document.importNode(target, true);
  const originals = target.querySelectorAll('.tw-widget');
  copy.querySelectorAll('.tw-widget').forEach((el, i) => {
    const source = document.createElement('template');
    source.innerHTML = widgetSource(originals[i]) ?? originals[i].outerHTML;
    el.replaceWith(source.content.querySelector('.tw-fallback') ?? '');
  });
  copy.querySelectorAll('.tw-sidenote, .tw-fnref').forEach((el) => el.remove());
  for (const el of [copy, ...copy.querySelectorAll('[id]')]) el.removeAttribute('id');
  return copy;
}

// The width at which nothing in the card has to shrink or scroll: figures at the size they have in the
// PDF, tables and formulas as they are drawn
const PADDING = 48;
const ALGORITHM = 416; // its lines wrap, but not too much
// a formula takes the whole line: its parts, and its number, say how much of it is used
const formulaWidth = (katex) => [...katex.querySelectorAll(':scope > .katex-html > *, :scope > .tag')]
  .reduce((sum, el) => sum + el.getBoundingClientRect().width, 0);
function contentWidth(body) {
  const widths = (selector, width) => [...body.querySelectorAll(selector)].map(width);
  const needed = Math.max(0,
    ...widths('img', (img) => img.naturalWidth),
    ...widths('.tw-table', (table) => table.offsetWidth),
    ...widths('.katex-display > .katex', formulaWidth));
  return Math.max(needed && needed + PADDING, body.querySelector('.tw-algo') ? ALGORITHM : 0);
}

// The card fades in while it comes away from the line, and goes back the same way, faster
const ENTER = 200, EXIT = 130; // ms
const SHIFT = 10; // px

function createCard() {
  const body = h('div', { class: 'tw-card-body' });
  const el = h('aside', { class: 'tw-card', hidden: '' }, [body]);
  let ref = null;
  let from = [0, 0]; // the side of the line, seen from the card
  const place = () => {
    if (!ref) return;
    const column = document.querySelector('.tw-main').getBoundingClientRect();
    const view = { width: document.documentElement.clientWidth, top: document.querySelector('.tw-topbar').getBoundingClientRect().bottom, bottom: innerHeight };
    // measured with all the room, so that nothing wraps
    Object.assign(el.style, { maxHeight: '', width: `${WIDEST}px` });
    el.style.width = `${cardWidth(view.width - EDGE - GAP - column.right, contentWidth(body))}px`;
    const { left, top, maxHeight } = placeCard({ ref, column, view, card: { width: el.offsetWidth, height: el.offsetHeight } });
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, maxHeight: `${maxHeight}px` });
    if (left >= column.right) from = [-1, 0];
    else from = top > ref.top ? [0, -1] : [0, 1];
  };
  const draw = ([k]) => {
    el.style.opacity = k;
    el.style.transform = `translate(${from.map((d) => `${d * SHIFT * (1 - k)}px`).join(', ')})`;
  };
  // a figure that arrives later changes the height of the card
  el.addEventListener('load', place, true);
  document.body.append(el);
  return {
    el,
    show(link, content) {
      // a reference broken over two lines has two boxes: the card starts from the first
      [ref] = link.getClientRects();
      body.replaceChildren(content);
      el.hidden = false;
      el.classList.remove('leaving');
      body.scrollTop = 0;
      place();
      glide(el, [0], draw, { jump: true });
      glide(el, [1], draw, { duration: ENTER });
    },
    hide() {
      ref = null;
      el.classList.add('leaving');
      glide(el, [0], ([k]) => {
        draw([k]);
        if (k > 0) return;
        el.hidden = true;
        body.replaceChildren();
      }, { duration: EXIT });
    },
  };
}

// widgetSource(el): the HTML of a widget before it was mounted. Returns close(), for when the content
// of the page changes under the card, and forget(), for when the other pages may have changed
export function previews(widgetSource) {
  if (document.documentElement.classList.contains('tw-book')) return { close() {}, forget() {} };
  const room = matchMedia(ROOM);
  const pages = createPages(loadPage);
  const card = createCard();

  const targetOf = (link) => previewTarget(link.href, location.href);
  // null for what has no preview, like a section
  const contentOf = async (link) => {
    const { id, page } = targetOf(link);
    const target = (page ? await pages.get(page) : document).getElementById(id);
    if (!target?.matches(PREVIEWED)) return null;
    const copy = copyOf(target, widgetSource);
    // the size of the card depends on its figures. One that is missing does not stop the rest
    await Promise.allSettled([...copy.querySelectorAll('img')].map((img) => img.decode()));
    return copy;
  };

  let turn = 0; // while a page loads the pointer may have gone elsewhere
  const preview = createPreview({
    async show(link) {
      const mine = ++turn;
      // a page that cannot be loaded: the link is still there
      const content = await contentOf(link).catch(() => null);
      if (mine !== turn) return;
      if (content) card.show(link, content);
      else card.hide();
    },
    hide() {
      turn++;
      card.hide();
    },
  });

  const follow = (el) => {
    const link = room.matches ? el.closest?.('.tw-main a.tw-ref') : null;
    const target = link && targetOf(link);
    if (target) {
      // asked for at once, so that it is often there when the card opens
      if (target.page) pages.get(target.page).catch(() => {});
      preview.point(link);
    } else if (card.el.contains(el)) preview.stay();
    else preview.leave();
  };
  document.addEventListener('pointerover', (e) => follow(e.target));
  // from the keyboard, the reference reached with Tab
  document.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) follow(e.target); });
  document.addEventListener('click', (e) => { if (e.target.closest?.('a')) preview.close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') preview.close(); });
  addEventListener('resize', preview.close);
  return { close: preview.close, forget: pages.forget };
}
