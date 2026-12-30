import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { previewTarget, createPages, placeCard, cardWidth, createPreview } from '../client/previews.js';
import { sectionOf } from '../client/lib/toc.js';
import { readPreamble } from '../src/preamble.js';
import { Diagnostics } from '../src/diagnostics.js';
import { Renderer } from '../src/render.js';

// ---------------------------------------------------------------------- which references
const PAGE = 'https://me.github.io/notes/b.html';

test('a reference to the same page gives the id of its target', () => {
  assert.deepEqual(previewTarget('https://me.github.io/notes/b.html#figure-1', PAGE), { page: null, id: 'figure-1' });
});

test('the same page is recognized without .html, as GitHub Pages also serves it', () => {
  assert.deepEqual(previewTarget('https://me.github.io/notes/b.html#figure-1', 'https://me.github.io/notes/b?x=1#eq-2'), { page: null, id: 'figure-1' });
});

test('a reference to another chapter gives its page too', () => {
  assert.deepEqual(previewTarget('https://me.github.io/notes/a.html#figure-1', PAGE), { page: '/notes/a.html', id: 'figure-1' });
});

test('a link without a target, or out of the notes, has no preview', () => {
  assert.equal(previewTarget('https://me.github.io/notes/b.html', PAGE), null);
  assert.equal(previewTarget('https://me.github.io/other/a.html#figure-1', PAGE), null);
  assert.equal(previewTarget('https://example.com/notes/a.html#figure-1', PAGE), null);
});

// ---------------------------------------------------------------------- the pages of other chapters
test('a page is loaded once, and again after it is forgotten', async () => {
  const loaded = [];
  const pages = createPages(async (url) => { loaded.push(url); return `page ${url}`; });
  assert.equal(await pages.get('a'), 'page a');
  assert.equal(await pages.get('a'), 'page a');
  assert.deepEqual(loaded, ['a']);
  pages.forget();
  await pages.get('a');
  assert.deepEqual(loaded, ['a', 'a']);
});

test('a page that could not be loaded is tried again', async () => {
  const answers = [Promise.reject(new Error('offline')), Promise.resolve('page a')];
  const pages = createPages(() => answers.shift());
  await assert.rejects(pages.get('a'), /offline/);
  assert.equal(await pages.get('a'), 'page a');
});

// ---------------------------------------------------------------------- where the card goes
// a window of 1300 x 800 with a top bar of 60; the text ends at 900
const view = { width: 1300, top: 60, bottom: 800 };
const column = { right: 900 };
const ref = { left: 500, right: 530, top: 300, bottom: 320 };

test('the card stands in the margin, level with the line', () => {
  assert.deepEqual(placeCard({ ref, column, card: { width: 300, height: 200 }, view }), { left: 924, top: 300, maxHeight: 708 });
});

test('the card stays on the screen when the line is near the bottom or under the top bar', () => {
  const card = { width: 300, height: 200 };
  assert.equal(placeCard({ ref: { ...ref, top: 750, bottom: 770 }, column, card, view }).top, 584);
  assert.equal(placeCard({ ref: { ...ref, top: 40, bottom: 60 }, column, card, view }).top, 76);
});

test('a card that would cover the text goes under the line', () => {
  const near = { ...ref, left: 850, right: 880 };
  assert.deepEqual(placeCard({ ref: near, column, card: { width: 500, height: 200 }, view }), { left: 784, top: 328, maxHeight: 456 });
});

test('a card that would cover the text goes above the line when there is no room under it', () => {
  const low = { left: 850, right: 880, top: 700, bottom: 720 };
  assert.deepEqual(placeCard({ ref: low, column, card: { width: 500, height: 200 }, view }), { left: 784, top: 492, maxHeight: 616 });
});

test('a card wider than the margin goes under the line also when its reference is far away', () => {
  assert.deepEqual(placeCard({ ref, column, card: { width: 500, height: 200 }, view }), { left: 784, top: 328, maxHeight: 456 });
});

test('the card is as wide as the margin, between a minimum and a maximum', () => {
  assert.deepEqual([100, 320, 900].map((room) => cardWidth(room, 0)), [288, 320, 384]);
});

test('the card is wider than the margin only as much as its content needs, up to a maximum', () => {
  assert.deepEqual([250, 450, 900].map((content) => cardWidth(300, content)), [300, 450, 544]);
});

// ---------------------------------------------------------------------- when it opens and closes
let log, preview;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  log = [];
  preview = createPreview({ show: (r) => log.push(`${r} open`), hide: () => log.push('closed') });
});
afterEach(() => mock.timers.reset());

test('a pointer that only crosses a reference opens nothing', () => {
  preview.point('A');
  mock.timers.tick(50);
  preview.leave();
  mock.timers.tick(2000);
  assert.deepEqual(log, []);
});

test('a pointer that rests on a reference opens its card', () => {
  preview.point('A');
  mock.timers.tick(200);
  assert.deepEqual(log, ['A open']);
});

test('the card stays open while the pointer is on it', () => {
  preview.point('A');
  mock.timers.tick(200);
  preview.leave();
  mock.timers.tick(100);
  preview.stay();
  mock.timers.tick(2000);
  assert.deepEqual(log, ['A open']);
});

test('the card closes when the pointer leaves', () => {
  preview.point('A');
  mock.timers.tick(200);
  preview.leave();
  mock.timers.tick(300);
  assert.deepEqual(log, ['A open', 'closed']);
});

test('a click closes the card, since the link leads to the target itself', () => {
  preview.point('A');
  mock.timers.tick(200);
  preview.close();
  assert.deepEqual(log, ['A open', 'closed']);
});

test('after a click made before the card opens, the card does not open', () => {
  preview.point('A');
  mock.timers.tick(50);
  preview.close();
  mock.timers.tick(2000);
  assert.deepEqual(log, []);
});

// ---------------------------------------------------------------------- table of contents
test('a section and its subsections belong to the same section of the table of contents', () => {
  const levels = ['section', 'subsection', 'subsection', 'section', 'subsection'];
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => sectionOf(levels, i)), [0, 0, 0, 3, 3]);
});

test('a subsection before any section belongs to none', () => {
  assert.equal(sectionOf(['subsection', 'section'], 0), -1);
});

// ---------------------------------------------------------------------- with the real renderer
test('the references written by the renderer lead to elements of the page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  const main = path.join(dir, 'main.tex');
  const src = String.raw`\documentclass{book}
\begin{document}
\chapter{First}
\begin{figure}x\caption{A figure}\label{fig:a}\end{figure}
\begin{lemma}\label{lem:a} x \end{lemma}
\begin{equation}\label{eq:a} x = 1 \end{equation}
See \ref{fig:a}, \ref{lem:a} and \eqref{eq:a}.
\chapter{Second}
See \ref{fig:a}.
\end{document}
`;
  fs.writeFileSync(main, src);
  const r = new Renderer({ root: dir, preamble: readPreamble(src), diag: new Diagnostics(dir), bib: new Map(), widgets: new Map(), config: { lang: 'en', katexMacros: {} } });
  r.renderDocument(main);
  const [first, second] = ['first', 'second'].map((slug) => r.pages.find((p) => p.slug === slug).chunks.join('\n'));
  const targets = (html, page) => [...html.matchAll(/class="tw-ref" href="([^"]+)"/g)].map((m) => previewTarget(new URL(m[1], page).href, page));
  const inPage = targets(first, 'http://localhost/first.html');
  const fromAnother = targets(second, 'http://localhost/second.html');
  assert.deepEqual(inPage.map((t) => t.page), [null, null, null]);
  assert.deepEqual(fromAnother.map((t) => t.page), ['/first.html']);
  assert.deepEqual([...inPage, ...fromAnother].filter(({ id }) => !first.includes(`id="${id}"`)), []);
});
