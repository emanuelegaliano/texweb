import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import katex from 'katex';
import { parseFile, parseString, sourceOf, lineOf, argText, hasArg, envName, isStar } from './parse.js';
import { IGNORED_MACROS, TRANSPARENT_ENVS, SKIPPED_ENVS, TEXT_SYMBOLS, ACCENTS, ALGO_BLOCKS, ALGO_CLOSERS } from './dialect.js';
import { readBalanced } from './preamble.js';
import { highlightCode, listingLanguage } from './highlight.js';
import { splitKeyval, validateParams } from './widget-params.js';
import { MODEL, VIDEO, EMBED, SCENE, CUES, MOODS, embedUrl } from './media.js';
import { closest } from './diagnostics.js';
import { authorShort, sortKey, formatEntry } from './bib.js';
import { DEFAULT_BOXES, getLocale } from './locale.js';

// placeholders resolved at the end, once every \label and \cite is known
const PH = '\u0001';
const CAPTION_MARK = '\u0002CAPTION\u0002';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = (s) => esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const slugify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/<[^>]*>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';
const stripTags = (h) => h.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// plain-text typography: quotes, dashes, non-breaking spaces
function typo(s) {
  return esc(s)
    .replace(/``/g, '“').replace(/''/g, '”').replace(/`/g, '‘')
    .replace(/---/g, '—').replace(/--/g, '–')
    .replace(/~/g, '&nbsp;')
    .replace(/[ \t\n]+/g, ' ');
}

// Collects text into paragraphs: text and inline elements go into <p>,
// block elements (figures, display math, lists) close the current paragraph.
class Flow {
  constructor() { this.parts = []; this.para = ''; this.buf = ''; }
  text(s) { this.buf += s; }
  flushText() { if (this.buf) { this.para += typo(this.buf); this.buf = ''; } }
  inline(h) { this.flushText(); this.para += h; }
  parbreak() {
    this.flushText();
    const p = this.para.trim();
    // \cue and \mood on a line of their own mark the paragraph that follows
    if (p && isMarks(p)) return;
    if (p) this.emit(`<p>${p}</p>`);
    this.para = '';
  }
  // before a block, or at the end, the marks have no paragraph to go to
  close() {
    this.parbreak();
    if (this.para.trim()) this.emit(this.para.trim());
    this.para = '';
  }
  block(h) { this.close(); this.emit(h); }
  emit(h) { this.parts.push(h); }
  finish() { this.close(); return this.parts.join('\n'); }
}

const isMarks = (html) => /^(?:<span class="tw-mark"[^>]*><\/span>\s*)+$/.test(html);

class InlineFlow extends Flow {
  parbreak() { this.text(' '); }
  block(h) { this.inline(h); }
  finish() { this.flushText(); return this.para.trim(); }
}

// the main flow writes straight into the current page, which changes at every \chapter
class PageFlow extends Flow {
  constructor(r) { super(); this.r = r; }
  emit(h) { this.r.page.chunks.push(h); }
}

const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'flalign', 'flalign*', 'eqnarray', 'eqnarray*', 'displaymath', 'math']);

export class Renderer {
  constructor({ root, preamble, diag, bib, widgets, config }) {
    this.root = root;
    this.preamble = preamble;
    this.diag = diag;
    this.bib = bib;
    this.widgets = widgets;
    this.config = config;
    this.t = getLocale(config.lang);
    this.boxes = { ...DEFAULT_BOXES, ...config.boxes };
    this.floatNames = { ...this.t.floats, ...config.floatNames };
    // \qedhere (amsthm) has nothing to place on the web
    this.katexMacros = { '\\qedhere': '', ...config.katexMacros };

    this.pages = [];
    this.page = this.newPage({ slug: 'index', title: preamble.meta.title ?? config.title ?? this.t.untitled, kind: 'index' });
    this.counters = { chapter: 0, section: 0, subsection: 0, subsubsection: 0, equation: 0 };
    this.within = {}; // counters numbered within the chapter: figure, table, definition, ...
    this.appendix = false;
    this.part = null;
    this.labels = new Map();
    this.target = null;
    this.refs = [];
    this.cites = [];
    this.tikz = new Map();
    this.media = new Map();
    this.assets = new Set(); // files of the site that only JavaScript asks for
    this.usedWidgets = new Set();
    this.bibPage = null;
    this.ids = 0;

    const texPath = (f) => { const b = path.resolve(root, f); return b.endsWith('.tex') ? b : `${b}.tex`; };
    this.excluded = new Set((config.exclude ?? []).map(texPath));

    // preamble macros with arguments must be declared to the parser
    this.extra = { macros: {}, envs: {} };
    for (const [name, m] of Object.entries(preamble.macros)) {
      if (m.nargs) this.extra.macros[name] = (m.default !== undefined ? 'o ' : '') + 'm '.repeat(m.nargs - (m.default !== undefined ? 1 : 0)).trim();
    }
    for (const name of Object.keys(this.boxes)) this.extra.envs[name] = 'o';
  }

  // ------------------------------------------------------------------ document
  renderDocument(mainFile) {
    const ctx = this.parse(mainFile);
    const doc = ctx.ast.content.find((n) => n.type === 'environment' && envName(n) === 'document');
    if (!doc) {
      this.diag.error(mainFile, 0, 'missing \\begin{document}');
      return;
    }
    const flow = new PageFlow(this);
    this.renderInto(doc.content, ctx, flow);
    flow.finish();
    if (this.cites.length && !this.bibPage) this.bibliography(null, ctx, flow);
    // parts with no introduction: only the heading, which the index and the sidebar already show
    const empty = new Set(this.pages.filter((p) => p.kind === 'part' && p.chunks.length < 2).map((p) => p.slug));
    this.pages = this.pages.filter((p) => !empty.has(p.slug));
    for (const t of this.labels.values()) if (empty.has(t.page)) Object.assign(t, { page: 'index', id: 'top' });
    this.finalize();
  }

  parse(file) {
    try {
      return parseFile(file, this.extra);
    } catch (e) {
      this.diag.error(file, e.location?.start?.line ?? 0, `syntax error: ${e.message}`);
      return { ast: { content: [] }, src: '', file };
    }
  }

  newPage({ slug, title, number = null, kind = 'chapter' }) {
    let s = slug, k = 2;
    while (this.pages.some((p) => p.slug === s)) s = `${slug}-${k++}`;
    const page = { slug: s, title, number, kind, part: this.part, chunks: [], toc: [], footnotes: [] };
    this.pages.push(page);
    return page;
  }

  // ------------------------------------------------------------------ numbering
  chapterLabel() {
    return this.appendix ? String.fromCharCode(64 + this.counters.chapter) : String(this.counters.chapter);
  }

  stepWithin(name) {
    this.within[name] = (this.within[name] ?? 0) + 1;
    return this.counters.chapter ? `${this.chapterLabel()}.${this.within[name]}` : String(this.within[name]);
  }

  newId(prefix) { return `${prefix}-${++this.ids}`; }

  setTarget(num, id, kind) { this.target = { num, id, kind, page: this.page.slug }; }

  defineLabel(key, ctx, node) {
    if (this.labels.has(key)) this.diag.warn(ctx.file, lineOf(node), `label "${key}" defined twice`);
    if (!this.target) this.diag.warn(ctx.file, lineOf(node), `\\label{${key}} does not follow anything numbered`);
    this.labels.set(key, this.target ?? { num: '?', id: '', kind: 'none', page: this.page.slug });
  }

  // ------------------------------------------------------------------ rendering node lists
  renderInto(nodes, ctx, flow) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      switch (n.type) {
        case 'string': flow.text(n.content); break;
        case 'whitespace': flow.text(' '); break;
        case 'parbreak': flow.parbreak(); break;
        case 'comment': break;
        case 'group': flow.inline(this.group(n, ctx)); break;
        case 'inlinemath': flow.inline(this.math(sourceOf(ctx, n).replace(/^\$|^\\\(/, '').replace(/\$$|\\\)$/, ''), false, ctx, n)); break;
        case 'displaymath': flow.block(this.displayMath(sourceOf(ctx, n).replace(/^\$\$|^\\\[/, '').replace(/\$\$$|\\\]$/, ''), ctx, n)); break;
        case 'mathenv': this.mathEnv(n, ctx, flow); break;
        case 'verb': flow.inline(`<code>${esc(n.content)}</code>`); break;
        case 'verbatim': flow.block(`<pre class="tw-code"><code>${esc(n.content.replace(/^\n/, ''))}</code></pre>`); break;
        case 'macro': i += this.macro(n, ctx, flow, nodes, i) ?? 0; break;
        case 'environment': this.environment(n, ctx, flow); break;
        case 'raw': flow.inline(n.html); break;
        default: break;
      }
    }
  }

  block(nodes, ctx) { const f = new Flow(); this.renderInto(nodes, ctx, f); return f.finish(); }
  inline(nodes, ctx) { const f = new InlineFlow(); this.renderInto(nodes ?? [], ctx, f); return f.finish(); }
  inlineArg(a, ctx) { return this.inline(a?.content, ctx); }

  group(n, ctx) {
    // declarations inside a group: {\bfseries text}, {\color{Accent} text}
    const content = [...n.content];
    const wraps = [];
    while (content.length) {
      const first = content[0];
      if (first.type === 'whitespace') { content.shift(); continue; }
      if (first.type !== 'macro') break;
      const name = first.content;
      if (name === 'bfseries') wraps.push(['<strong>', '</strong>']);
      else if (name === 'itshape' || name === 'em' || name === 'it') wraps.push(['<em>', '</em>']);
      else if (name === 'ttfamily') wraps.push(['<code>', '</code>']);
      else if (name === 'color') wraps.push([`<span style="color:${this.color(argText(first.args?.[0]))}">`, '</span>']);
      else if (!IGNORED_MACROS.has(name)) break;
      content.shift();
    }
    let html = this.inline(content, ctx);
    for (const [a, b] of wraps.reverse()) html = a + html + b;
    return html;
  }

  // a color name, also as an xcolor mix: Accent!6!white, red!70!black, Accent!20 (mixed with white)
  color(name) {
    const base = (c) => (this.preamble.colors[c] ? `var(--tex-${c})` : c);
    const parts = name.trim().split('!');
    let css = base(parts[0]);
    for (let k = 1; k < parts.length; k += 2) {
      const pct = Number(parts[k]);
      if (!Number.isFinite(pct)) break;
      // mixed with white: a tint over the page background, so it also works in dark mode
      const other = parts[k + 1] || 'white';
      css = `color-mix(in srgb, ${css} ${pct}%, ${other === 'white' ? 'transparent' : base(other)})`;
    }
    return css;
  }

  // ------------------------------------------------------------------ macros
  macro(n, ctx, flow, nodes, i) {
    const name = n.content;
    const a = n.args ?? [];
    const line = lineOf(n);
    const h = this.macroHandlers[name];
    if (h) return h.call(this, n, ctx, flow, a, nodes, i);

    if (name in TEXT_SYMBOLS) { flow.inline(TEXT_SYMBOLS[name]); return; }
    if (name in ACCENTS) {
      // \'e: the accent combines with the following character
      const next = nodes[i + 1];
      const txt = next?.type === 'string' ? next.content : next?.type === 'group' ? argText(next) : '';
      if (txt) {
        flow.inline(esc((txt[0] + ACCENTS[name]).normalize('NFC')));
        if (next.type === 'string') flow.text(txt.slice(1));
        return 1;
      }
      return;
    }
    if (IGNORED_MACROS.has(name)) return;
    if (this.preamble.macros[name]) { this.expandUserMacro(n, ctx, flow); return; }
    // \listoftables, \listofalgorithms and the lists made with tocloft's \newlistof
    if (/^listof[a-zA-Z]+$/.test(name)) return;

    const guess = closest(name, [...Object.keys(this.macroHandlers), ...Object.keys(this.preamble.macros), ...IGNORED_MACROS, ...Object.keys(TEXT_SYMBOLS)].filter((m) => m.length > 2));
    this.diag.error(ctx.file, line, `unknown command \\${name}${guess ? ` (did you mean \\${guess}?)` : ''}`);
    flow.inline(`<code class="tw-unknown" title="unknown command">\\${esc(name)}</code>`);
  }

  // a macro defined in the preamble with \newcommand: substitute the arguments and render the result
  expandUserMacro(n, ctx, flow) {
    const m = this.preamble.macros[n.content];
    if (m.mathOnly) { this.diag.error(ctx.file, lineOf(n), `\\${n.content} can only be used in math mode`); return; }
    // spaces at the ends of the body would end up around the expansion
    let body = m.body.trim();
    const args = (n.args ?? []).map((x) => (hasArg(x) ? sourceOfArg(ctx, x) : null));
    for (let k = 0; k < m.nargs; k++) body = body.replaceAll(`#${k + 1}`, args[k] ?? m.default ?? '');
    const sub = parseString(body, ctx.file, this.extra);
    // positions in the expanded body are relative to the body itself
    this.renderInto(sub.ast.content, { ...sub, file: ctx.file, lineOffset: lineOf(n) }, flow);
  }

  get macroHandlers() {
    if (this._handlers) return this._handlers;
    const wrap = (open, close) => function (n, ctx, flow, a) { flow.inline(open + this.inlineArg(a[0], ctx) + close); };
    const heading = (level) => function (n, ctx, flow, a) { this.heading(level, n, ctx, flow, a); };
    this._handlers = {
      part: function (n, ctx, flow, a) { this.partPage(n, ctx, flow, a); },
      chapter: function (n, ctx, flow, a) { this.chapter(n, ctx, flow, a); },
      // \backmatter closes the current part: bibliography and appendices do not belong to it
      backmatter: function () { this.part = null; },
      section: heading('section'),
      subsection: heading('subsection'),
      subsubsection: heading('subsubsection'),
      paragraph: function (n, ctx, flow, a) {
        flow.parbreak();
        flow.inline(`<span class="tw-runin">${this.inlineArg(a[2], ctx)}</span> `);
      },
      subparagraph: function (n, ctx, flow, a) { flow.parbreak(); flow.inline(`<span class="tw-runin sub">${this.inlineArg(a[2], ctx)}</span> `); },
      appendix: function () { this.appendix = true; this.counters.chapter = 0; },

      textbf: wrap('<strong>', '</strong>'),
      textit: wrap('<em>', '</em>'),
      emph: wrap('<em>', '</em>'),
      texttt: wrap('<code>', '</code>'),
      textsf: wrap('<span class="tw-sf">', '</span>'),
      textsc: wrap('<span class="tw-sc">', '</span>'),
      textrm: wrap('', ''),
      text: wrap('', ''),
      mbox: wrap('<span class="tw-nobr">', '</span>'),
      // \makebox[width][pos]{content} and \resizebox{w}{h}{content}: the content, without the PDF sizing
      makebox: function (n, ctx, flow, a) { this.renderInto(a[2]?.content ?? [], ctx, flow); },
      resizebox: function (n, ctx, flow, a) { this.resizebox(n, ctx, flow, a[3]); },
      colorbox: function (n, ctx, flow, a) {
        flow.inline(`<span class="tw-fbox" style="background:${this.color(argText(a[0]))}">${this.inlineArg(a[1], ctx)}</span>`);
      },
      fcolorbox: function (n, ctx, flow, a) {
        flow.inline(`<span class="tw-fbox" style="border-color:${this.color(argText(a[0]))};background:${this.color(argText(a[1]))}">${this.inlineArg(a[2], ctx)}</span>`);
      },
      // \lettrine{L}{a}: drop cap
      lettrine: function (n, ctx, flow, a) {
        flow.inline(`<span class="tw-lettrine">${this.inlineArg(a[1], ctx)}</span>${this.inlineArg(a[2], ctx)}`);
      },
      underline: wrap('<u>', '</u>'),
      textcolor: function (n, ctx, flow, a) { flow.inline(`<span style="color:${this.color(argText(a[0]))}">${this.inlineArg(a[1], ctx)}</span>`); },
      '\\': function (n, ctx, flow) { flow.inline('<br>'); },

      // a footnote is rendered twice: as a sidenote next to the text (wide screens)
      // and in the list at the end of the page (narrow screens); CSS shows one of the two
      footnote: function (n, ctx, flow, a) {
        const k = this.page.footnotes.length + 1;
        const html = this.inlineArg(a[1], ctx);
        this.page.footnotes.push(html);
        flow.inline(`<sup class="tw-fnref" id="fnref-${k}"><a href="#fn-${k}" data-note="${k}">${k}</a></sup>`
          + `<span class="tw-sidenote" id="sn-${k}" role="note"><span class="tw-sidenote-num">${k}</span> ${html}</span>`);
      },
      url: function (n, ctx, flow, a) {
        const u = sourceOfArg(ctx, a[0]);
        flow.inline(`<a class="tw-url" href="${escAttr(u)}">${esc(u)}</a>`);
      },
      href: function (n, ctx, flow, a) { flow.inline(`<a href="${escAttr(sourceOfArg(ctx, a[0]))}">${this.inlineArg(a[1], ctx)}</a>`); },

      label: function (n, ctx, flow, a) { this.defineLabel(argText(a[0]).trim(), ctx, n); },
      ref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'ref', ctx, n)); },
      pageref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'ref', ctx, n)); },
      eqref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'eqref', ctx, n)); },
      autoref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'auto', ctx, n)); },
      cref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'auto', ctx, n)); },
      Cref: function (n, ctx, flow, a) { flow.inline(this.refPH(argText(a[0]), 'Auto', ctx, n)); },

      cite: function (n, ctx, flow, a) { flow.inline(this.citePH('cite', n, ctx, a)); },
      parencite: function (n, ctx, flow, a) { flow.inline(this.citePH('cite', n, ctx, a)); },
      textcite: function (n, ctx, flow, a) { flow.inline(this.citePH('textcite', n, ctx, a)); },
      citetitle: function (n, ctx, flow, a) { flow.inline(this.citePH('title', n, ctx, a)); },
      citeauthor: function (n, ctx, flow, a) { flow.inline(this.citePH('author', n, ctx, a)); },
      printbibliography: function (n, ctx, flow, a) { this.bibliography(n, ctx, flow, a); },

      caption: function (n, ctx, flow, a) {
        if (!ctx.float) { this.diag.error(ctx.file, lineOf(n), '\\caption outside a figure or table'); return; }
        ctx.float.caption = this.inlineArg(a[1], ctx);
        flow.block(CAPTION_MARK);
      },
      includegraphics: function (n, ctx, flow, a) { flow.inline(this.includegraphics(n, ctx, a)); },
      item: function (n, ctx) { this.diag.error(ctx.file, lineOf(n), '\\item outside a list'); },
      input: function (n, ctx, flow, a) { this.input(argText(a[0]), n, ctx, flow); },
      include: function (n, ctx, flow, a) { this.input(argText(a[0]), n, ctx, flow); },

      model: function (n, ctx, flow, a) { this.model(n, ctx, flow, a); },
      video: function (n, ctx, flow, a) { this.video(n, ctx, flow, a); },
      embed: function (n, ctx, flow, a) { this.embed(n, ctx, flow, a); },
      cue: function (n, ctx, flow, a) { this.cue(n, ctx, flow, a); },
      mood: function (n, ctx, flow, a) { this.mood(n, ctx, flow, a); },
      opening: function (n, ctx, flow, a) {
        flow.parbreak();
        this.page.opening = this.block(a[0]?.content ?? [], ctx);
      },
      // \spread[caption]{visual}: across the whole page
      spread: function (n, ctx, flow, a) {
        const caption = hasArg(a[0]) ? `<figcaption>${this.inlineArg(a[0], ctx)}</figcaption>` : '';
        flow.block(`<figure class="tw-spread">${this.block(a[1]?.content ?? [], ctx)}${caption}</figure>`);
      },
      scenebreak: function (n, ctx, flow) { flow.block('<hr class="tw-break">'); },
      epigraph: function (n, ctx, flow, a) {
        flow.block(`<blockquote class="tw-epigraph">${this.block(a[0]?.content ?? [], ctx)}<footer>${this.inlineArg(a[1], ctx)}</footer></blockquote>`);
      },
    };
    return this._handlers;
  }

  // ------------------------------------------------------------------ structure
  chapter(n, ctx, flow, a) {
    if (!(flow instanceof PageFlow)) {
      this.diag.error(ctx.file, lineOf(n), '\\chapter inside an environment');
      return;
    }
    flow.close();
    const title = this.inlineArg(a[2], ctx);
    const star = isStar(n);
    let number = null;
    if (!star) {
      this.counters.chapter++;
      Object.assign(this.counters, { section: 0, subsection: 0, subsubsection: 0, equation: 0 });
      this.within = {};
      number = this.chapterLabel();
    }
    this.page = this.newPage({ slug: slugify(stripTags(title)), title, number, kind: star ? 'unnumbered' : 'chapter' });
    this.page.source = path.relative(this.root, ctx.file);
    this.setTarget(number ?? stripTags(title), 'top', 'chapter');
    const kicker = number ? `<p class="tw-chapter-num">${this.appendix ? this.t.appendix : this.t.chapter} ${number}</p>` : '';
    this.page.chunks.push(`<header class="tw-chapter-head">${kicker}<h1>${title}</h1></header>`);
  }

  // a \part opens a page of its own: the text between \part and the first \chapter (the
  // introduction of the part) goes there; a part without text gets no page (see renderDocument)
  partPage(n, ctx, flow, a) {
    if (!(flow instanceof PageFlow)) {
      this.diag.error(ctx.file, lineOf(n), '\\part inside an environment');
      return;
    }
    flow.close();
    if (!isStar(n)) this.counters.part = (this.counters.part ?? 0) + 1;
    const title = this.inlineArg(a[2], ctx);
    const num = isStar(n) ? null : roman(this.counters.part);
    this.part = { title: stripTags(title), num };
    this.page = this.newPage({ slug: slugify(stripTags(title)), title, kind: 'part' });
    this.page.source = path.relative(this.root, ctx.file);
    this.setTarget(num ?? stripTags(title), 'top', 'part');
    const kicker = num ? `<p class="tw-chapter-num">${this.t.part} ${num}</p>` : '';
    this.page.chunks.push(`<header class="tw-chapter-head tw-part-head">${kicker}<h1>${title}</h1></header>`);
  }

  heading(level, n, ctx, flow, a) {
    flow.parbreak();
    const title = this.inlineArg(a[2], ctx);
    const star = isStar(n);
    let num = null;
    if (!star) {
      if (level === 'section') { this.counters.section++; this.counters.subsection = 0; this.counters.subsubsection = 0; }
      if (level === 'subsection') { this.counters.subsection++; this.counters.subsubsection = 0; }
      if (level === 'subsubsection') this.counters.subsubsection++;
      const parts = [this.counters.chapter ? this.chapterLabel() : null, this.counters.section];
      if (level !== 'section') parts.push(this.counters.subsection);
      if (level === 'subsubsection') parts.push(this.counters.subsubsection);
      num = parts.filter((x) => x != null).join('.');
    }
    const id = num ? `s-${num.replace(/\./g, '-')}` : this.newId(slugify(stripTags(title)));
    if (num) this.setTarget(num, id, level);
    const tag = { section: 'h2', subsection: 'h3', subsubsection: 'h4' }[level];
    this.page.toc.push({ level, num, title: stripTags(title), id });
    flow.block(`<${tag} id="${id}">${num ? `<span class="tw-secnum">${num}</span>` : ''}${title}</${tag}>`);
  }

  input(name, n, ctx, flow) {
    const base = path.resolve(this.root, name.trim());
    const file = fs.existsSync(base) ? base : `${base}.tex`;
    // exclude in texweb.config.js: files that stay in the PDF only
    if (this.excluded.has(file)) return;
    if (!fs.existsSync(file)) {
      this.diag.error(ctx.file, lineOf(n), `file not found: ${name}`);
      return;
    }
    const sub = this.parse(file);
    this.renderInto(sub.ast.content, sub, flow);
  }

  // ------------------------------------------------------------------ environments
  environment(n, ctx, flow) {
    const name = envName(n);
    if (SKIPPED_ENVS.has(name)) return;
    if (TRANSPARENT_ENVS.has(name)) {
      const inner = this.block(n.content, ctx);
      const cls = name === 'center' ? ' tw-center' : '';
      flow.block(`<div class="tw-group${cls}">${inner}</div>`);
      return;
    }
    if (name in this.floatNames || name === 'figure*' || name === 'table*') return this.float(n, ctx, flow, name.replace('*', ''));
    if (name === 'itemize' || name === 'enumerate' || name === 'description') return this.list(n, ctx, flow, name);
    if (name === 'tabular' || name === 'tabular*') return this.tabular(n, ctx, flow);
    if (this.boxes[name]) return this.box(n, ctx, flow, name, this.boxes[name]);
    if (name === 'widget') return this.widget(n, ctx, flow);
    if (name === 'scene') return this.scene(n, ctx, flow);
    if (name === 'tikzpicture') { flow.block(this.tikzPH(sourceOf(ctx, n), ctx, n)); return; }
    if (name === 'lstlisting' || name === 'verbatim' || name === 'minted') return this.listing(n, ctx, flow, name);
    if (name === 'algorithmic') return this.algorithmic(n, ctx, flow);
    if (MATH_ENVS.has(name)) return this.mathEnv(n, ctx, flow);
    if (name === 'quote' || name === 'quotation') { flow.block(`<blockquote>${this.block(n.content, ctx)}</blockquote>`); return; }

    this.diag.error(ctx.file, lineOf(n), `unknown environment "${name}"`);
    flow.block(`<div class="tw-unknown-env" data-env="${escAttr(name)}">${this.block(n.content, ctx)}</div>`);
  }

  float(n, ctx, flow, kind) {
    const hasCaption = containsMacro(n.content, 'caption');
    const id = this.newId(kind);
    let num = null;
    if (hasCaption) { num = this.stepWithin(kind); this.setTarget(num, id, kind); }
    const fctx = { ...ctx, float: { kind, num, caption: null } };
    let body = this.block(n.content, fctx);
    const cap = fctx.float.caption != null
      ? `<figcaption><span class="tw-figlabel">${this.floatNames[kind]} ${num}.</span> ${fctx.float.caption}</figcaption>`
      : '';
    body = body.includes(CAPTION_MARK) ? body.replace(CAPTION_MARK, cap) : body + cap;
    flow.block(`<figure class="tw-float tw-${kind}" id="${id}">${body}</figure>`);
  }

  list(n, ctx, flow, kind) {
    const items = [];
    let cur = null;
    for (const node of n.content) {
      if (node.type === 'macro' && node.content === 'item') {
        cur = { label: hasArg(node.args?.[0]) ? this.inlineArg(node.args[0], ctx) : null, nodes: [] };
        items.push(cur);
      } else if (cur) cur.nodes.push(node);
    }
    const unwrap = (h) => (/^<p>[\s\S]*<\/p>$/.test(h) && h.indexOf('<p>', 1) < 0 ? h.slice(3, -4) : h);
    if (kind === 'description') {
      flow.block(`<dl class="tw-dl">${items.map((it) => `<dt>${it.label ?? ''}</dt><dd>${unwrap(this.block(it.nodes, ctx))}</dd>`).join('')}</dl>`);
      return;
    }
    const opt = argText(n.args?.[0]);
    const type = /\\alph/.test(opt) ? 'a' : /\\Alph/.test(opt) ? 'A' : /\\roman/.test(opt) ? 'i' : /\\Roman/.test(opt) ? 'I' : null;
    const tag = kind === 'itemize' ? 'ul' : 'ol';
    const lis = items.map((it) => {
      const body = unwrap(this.block(it.nodes, ctx));
      return it.label != null ? `<li class="tw-custom" data-label="${escAttr(stripTags(it.label))}">${body}</li>` : `<li>${body}</li>`;
    });
    flow.block(`<${tag}${type ? ` type="${type}"` : ''}>${lis.join('')}</${tag}>`);
  }

  tabular(n, ctx, flow) {
    const specArg = envName(n) === 'tabular*' ? n.args?.[1] : n.args?.[0];
    const cols = parseColSpec(argText(specArg));
    const rows = [];
    let row = { cells: [], above: false, below: false }, cell = [];
    let pendingRule = false;
    const endCell = () => { row.cells.push(cell); cell = []; };
    const endRow = () => {
      endCell();
      if (row.cells.some((c) => c.some((x) => x.type !== 'whitespace'))) { row.above = pendingRule; pendingRule = false; rows.push(row); }
      row = { cells: [] };
    };
    for (const node of n.content) {
      if (node.type === 'string' && node.content === '&') { endCell(); continue; }
      if (node.type === 'macro' && node.content === '\\') { endRow(); continue; }
      if (node.type === 'macro' && ['toprule', 'midrule', 'bottomrule', 'hline', 'cmidrule', 'cline'].includes(node.content)) {
        pendingRule = node.content === 'toprule' ? 'top' : node.content === 'bottomrule' ? 'bottom' : 'mid';
        continue;
      }
      cell.push(node);
    }
    endRow();
    if (pendingRule && rows.length) rows[rows.length - 1].below = pendingRule;
    const body = rows.map((r) => {
      let col = 0;
      const tds = r.cells.map((c) => {
        const mc = c.find((x) => x.type === 'macro' && x.content === 'multicolumn');
        if (mc) {
          const span = Number(argText(mc.args[0])) || 1;
          const align = parseColSpec(argText(mc.args[1]))[0] ?? 'l';
          col += span;
          return `<td colspan="${span}" class="tw-${align}">${this.inlineArg(mc.args[2], ctx)}</td>`;
        }
        const align = cols[col++] ?? 'l';
        return `<td class="tw-${align}">${this.inline(c, ctx)}</td>`;
      });
      const cls = [r.above && `rule-above-${r.above}`, r.below && `rule-below-${r.below}`].filter(Boolean).join(' ');
      return `<tr${cls ? ` class="${cls}"` : ''}>${tds.join('')}</tr>`;
    });
    flow.block(`<div class="tw-table-wrap"><table class="tw-table">${body.join('')}</table></div>`);
  }

  box(n, ctx, flow, name, def) {
    const title = hasArg(n.args?.[0]) ? this.inlineArg(n.args[0], ctx) : '';
    const kind = def.kind ?? name;
    const label = def.title ?? this.t.boxes[kind] ?? name;
    const id = this.newId(name);
    let num = null;
    if (def.numbered) { num = this.stepWithin(def.counter ?? kind); this.setTarget(num, id, kind); }
    const head = `<span class="tw-box-title">${label}${num ? ` ${num}` : ''}${title ? ` (${title})` : ''}.</span> `;
    let inner;
    const splitAt = def.split ? n.content.findIndex((x) => x.type === 'macro' && x.content === def.split) : -1;
    if (splitAt >= 0) {
      const left = this.block(n.content.slice(0, splitAt), ctx);
      const right = this.block(n.content.slice(splitAt + 1), ctx);
      inner = `<div class="tw-box-split"><div>${runIn(head, left)}</div><div>${right}</div></div>`;
    } else inner = runIn(head, this.block(n.content, ctx));
    flow.block(`<div class="tw-box tw-box-${def.style ?? 'plain'}" id="${id}">${inner}</div>`);
  }

  listing(n, ctx, flow) {
    let code = typeof n.content === 'string' ? n.content : Array.isArray(n.content) && n.content.length === 1 && n.content[0].type === 'string'
      ? n.content[0].content
      : sourceOf(ctx, n).replace(/^\\begin\{[^}]*\}(\[[^\]]*\])?/, '').replace(/\\end\{[^}]*\}$/, '');
    code = code.replace(/^\n/, '').replace(/\s+$/, '');
    const src = sourceOf(ctx, n);
    const lang = (src.match(/language=([A-Za-z+#]+)/) ?? src.match(/style=([A-Za-z]+)/) ?? [])[1];
    // with `highlight: true` in the config, the code is colored at build time (unknown languages stay plain)
    const hl = this.config.highlight ? highlightCode(code, listingLanguage(src, this.preamble.listings)) : null;
    const body = hl ? `<code class="hljs language-${hl.language}">${hl.html}</code>` : `<code>${esc(code)}</code>`;
    flow.block(`<pre class="tw-code"${lang ? ` data-lang="${escAttr(lang)}"` : ''}>${body}</pre>`);
  }

  algorithmic(n, ctx, flow) {
    const numbered = argText(n.args?.[0]).trim() !== '' && argText(n.args?.[0]).trim() !== '0';
    const lines = [];
    let depth = 0;
    let cur = null;
    const start = (kw, extraDepth = 0) => { cur = { depth: depth + extraDepth, kw, nodes: [], tail: '', comment: '' }; lines.push(cur); };
    for (const node of n.content) {
      if (node.type === 'macro') {
        const m = node.content;
        const a = node.args ?? [];
        if (m === 'State' || m === 'Statex') { start(''); continue; }
        if (m === 'Require') { start('Require:'); continue; }
        if (m === 'Ensure') { start('Ensure:'); continue; }
        if (m === 'Return') { if (!cur || cur.nodes.some((x) => x.type !== 'whitespace')) start('return'); else cur.kw += cur.kw ? ' return' : 'return'; continue; }
        if (ALGO_BLOCKS[m]) {
          const b = ALGO_BLOCKS[m];
          start(b.open);
          if (m === 'Function' || m === 'Procedure') cur.tail = `<span class="tw-sc">${this.inlineArg(a[0], ctx)}</span>(${this.inlineArg(a[1], ctx)})`;
          else if (a[0]) cur.tail = `${this.inlineArg(a[0], ctx)}${b.suffix ? ` <b>${b.suffix}</b>` : ''}`;
          depth++;
          continue;
        }
        if (m === 'ElsIf' || m === 'Else') {
          start(m === 'Else' ? 'else' : 'else if', -1);
          if (m === 'ElsIf') cur.tail = `${this.inlineArg(a[0], ctx)} <b>then</b>`;
          continue;
        }
        if (ALGO_CLOSERS[m]) { depth = Math.max(0, depth - 1); start(ALGO_BLOCKS[ALGO_CLOSERS[m]].end); continue; }
        if (m === 'Until') { depth = Math.max(0, depth - 1); start('until'); cur.tail = this.inlineArg(a[0], ctx); continue; }
        if (m === 'Comment') { if (cur) cur.comment = this.inlineArg(a[0], ctx); continue; }
        if (m === 'Call') { (cur ?? (start(''), cur)).nodes.push({ type: 'raw', html: `<span class="tw-sc">${this.inlineArg(a[0], ctx)}</span>(${this.inlineArg(a[1], ctx)})` }); continue; }
      }
      if (!cur) { if (node.type === 'whitespace' || node.type === 'parbreak' || node.type === 'comment') continue; start(''); }
      cur.nodes.push(node);
    }
    let k = 0;
    const html = lines.map((l) => {
      const body = this.inline(l.nodes, ctx);
      const ln = numbered ? `<span class="tw-ln">${++k}</span>` : '';
      return `<div class="tw-algo-line" style="--d:${l.depth}">${ln}<span class="tw-algo-body">${l.kw ? `<b>${l.kw}</b> ` : ''}${l.tail}${body ? ` ${body}` : ''}${l.comment ? ` <span class="tw-comment">▷ ${l.comment}</span>` : ''}</span></div>`;
    });
    flow.block(`<div class="tw-algo">${html.join('')}</div>`);
  }

  // ------------------------------------------------------------------ math
  math(tex, display, ctx, node) {
    const opts = { displayMode: display, macros: { ...this.katexMacros }, strict: 'ignore', output: 'html' };
    try {
      return katex.renderToString(tex, { ...opts, throwOnError: true });
    } catch (e) {
      this.diag.error(ctx.file, lineOf(node), `math: ${e.message.replace(/^KaTeX parse error: /, '')}`);
      return katex.renderToString(tex, { ...opts, throwOnError: false });
    }
  }

  displayMath(tex, ctx, node, id = '') {
    const html = this.math(tex, true, ctx, node);
    const numbered = tagBeside(html);
    return `<div class="tw-math${numbered ? ' tw-numbered' : ''}"${id ? ` id="${id}"` : ''}>${numbered ?? html}</div>`;
  }

  mathEnv(n, ctx, flow) {
    const name = envName(n);
    let inner = sourceOf(ctx, n).replace(/^\\begin\{[^}]*\}/, '').replace(/\\end\{[^}]*\}\s*$/, '');
    const labels = [...inner.matchAll(/\\label\{([^}]*)\}/g)].map((m) => m[1]);
    inner = inner.replace(/\\label\{[^}]*\}/g, '');
    const starred = name.endsWith('*') || /\\(nonumber|notag)\b/.test(inner);
    inner = inner.replace(/\\(nonumber|notag)\b/g, '');
    const base = name.replace('*', '');
    if (base === 'align' || base === 'flalign' || base === 'eqnarray') inner = `\\begin{aligned}${inner}\\end{aligned}`;
    if (base === 'gather' || base === 'multline') inner = `\\begin{gathered}${inner}\\end{gathered}`;
    let id = '';
    if (!starred && base !== 'displaymath' && base !== 'math') {
      this.counters.equation++;
      const num = this.counters.chapter ? `${this.chapterLabel()}.${this.counters.equation}` : String(this.counters.equation);
      id = this.newId('eq');
      this.setTarget(num, id, 'equation');
      inner += `\\tag{${num}}`;
    }
    for (const l of labels) this.defineLabel(l, ctx, n);
    flow.block(this.displayMath(inner, ctx, n, id));
  }

  // ------------------------------------------------------------------ references and citations
  refPH(key, kind, ctx, node) {
    this.refs.push({ key: key.trim(), kind, file: ctx.file, line: lineOf(node) });
    return `${PH}R${this.refs.length - 1}${PH}`;
  }

  citePH(kind, n, ctx, a) {
    const keys = argText(a[2]).split(',').map((k) => k.trim()).filter(Boolean);
    const pre = hasArg(a[0]) && hasArg(a[1]) ? this.inlineArg(a[0], ctx) : '';
    const post = hasArg(a[1]) ? this.inlineArg(a[1], ctx) : hasArg(a[0]) ? this.inlineArg(a[0], ctx) : '';
    this.cites.push({ keys, kind, pre, post, file: ctx.file, line: lineOf(n) });
    return `${PH}C${this.cites.length - 1}${PH}`;
  }

  bibliography(n, ctx, flow, a) {
    const opt = argText(a?.[0]);
    const title = (opt.match(/title=\{?([^},]*)\}?/) ?? [])[1] ?? this.t.bibliography;
    if (flow instanceof PageFlow) flow.parbreak();
    this.bibPage = this.newPage({ slug: slugify(title), title: esc(title), kind: 'bibliography' });
    this.bibPage.part = null;
    this.bibPage.chunks.push(`<header class="tw-chapter-head"><h1>${esc(title)}</h1></header>`, `${PH}BIB${PH}`);
    this.page = this.bibPage;
  }

  // ------------------------------------------------------------------ figures: images, TikZ, widgets
  includegraphics(n, ctx, a) {
    const src = this.image(argText(a[1]), ctx, n);
    if (!src) return `<span class="tw-missing">[${this.t.missingImage}: ${esc(argText(a[1]).trim())}]</span>`;
    const style = sizeStyle(argText(a[0]));
    return `<img class="tw-img" src="${escAttr(src)}" alt=""${style ? ` style="${style}"` : ''}>`;
  }

  // the address in the site of an image of the project, or null
  image(name, ctx, n) {
    let p = name.trim();
    if (p.startsWith('\\') && this.preamble.macros[p.slice(1)]) p = this.preamble.macros[p.slice(1)].body.trim();
    const abs = ['', '.svg', '.png', '.jpg', '.jpeg', '.pdf'].map((e) => path.resolve(this.root, p + e)).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!abs) {
      this.diag.error(ctx.file, lineOf(n), `image not found: ${p}`);
      return null;
    }
    const rel = path.relative(this.root, abs).replace(/\\/g, '/');
    const out = rel.endsWith('.pdf') ? rel.replace(/\.pdf$/, '.png') : rel;
    this.media.set(abs, `media/${out}`);
    return `media/${out}`;
  }

  // \resizebox around a tikzpicture: the whole content becomes one figure, so the definitions
  // written before the picture (\providecommand, \tikzset, ...) are compiled with it
  resizebox(n, ctx, flow, content) {
    if (containsEnv(content?.content, 'tikzpicture')) { flow.block(this.tikzPH(sourceOfArg(ctx, content), ctx, n)); return; }
    this.renderInto(content?.content ?? [], ctx, flow);
  }

  tikzPH(code, ctx, node) {
    const hash = crypto.createHash('sha1').update(this.preamble.expanded ?? this.preamble.raw).update(code).digest('hex').slice(0, 16);
    if (!this.tikz.has(hash)) this.tikz.set(hash, { code, file: ctx.file, line: lineOf(node) });
    return `${PH}T${hash}${PH}`;
  }

  widget(n, ctx, flow) {
    const code = sourceOf(ctx, n);
    const name = argText(n.args?.[0]).trim();
    let raw = '';
    const head = code.match(/^\\begin\{widget\}\s*\{[^}]*\}\s*/);
    if (head && code[head[0].length] === '[') raw = readBalanced(code, head[0].length, '[', ']')?.[0] ?? '';
    const def = this.widgets.get(name);
    let params = {};
    if (!def) {
      const guess = closest(name, [...this.widgets.keys()]);
      this.diag.error(ctx.file, lineOf(n), `unknown widget "${name}"${guess ? ` (did you mean "${guess}"?)` : ''}`);
    } else {
      params = validateParams(def, raw, (msg) => this.diag.error(ctx.file, lineOf(n), msg));
      this.usedWidgets.add(name);
    }
    // the PDF figure is mandatory: it is what readers of the PDF see
    const empty = n.content.every((x) => x.type === 'whitespace' || x.type === 'parbreak' || x.type === 'comment');
    if (empty) {
      this.diag.error(ctx.file, lineOf(n), `widget "${name}": missing PDF figure (put it between \\begin{widget} and \\end{widget}, e.g. a tikzpicture or an \\includegraphics)`);
    }
    const fallback = this.block(n.content, ctx);
    flow.block(`<div class="tw-widget" data-widget="${escAttr(name)}" data-params="${escAttr(JSON.stringify(params))}"><div class="tw-fallback">${fallback}</div></div>`);
  }

  // ------------------------------------------------------------------ stories: models, videos, scenes
  options(spec, a, ctx, n) {
    return validateParams(spec, hasArg(a) ? sourceOfArg(ctx, a) : '', (msg) => this.diag.error(ctx.file, lineOf(n), msg));
  }

  // a model or a video of the project: the file must exist and have one of the given extensions
  mediaFile(command, a, extensions, ctx, n) {
    const name = sourceOfArg(ctx, a).trim();
    const abs = path.resolve(this.root, name);
    if (!extensions.includes(path.extname(name).toLowerCase())) {
      this.diag.error(ctx.file, lineOf(n), `${command}: "${name}" is not one of the supported formats (${extensions.join(', ')})`);
      return null;
    }
    if (!fs.existsSync(abs)) { this.diag.error(ctx.file, lineOf(n), `${command}: file not found: ${name}`); return null; }
    const rel = path.relative(this.root, abs).replace(/\\/g, '/');
    this.media.set(abs, `media/${rel}`);
    return { abs, src: `media/${rel}` };
  }

  // the image shown in the PDF, and on the website until the real thing is ready
  poster(command, name, ctx, n) {
    if (name) return this.image(name, ctx, n);
    this.diag.warn(ctx.file, lineOf(n), `${command} without a poster: the PDF will only say that something is missing (poster=images/...)`);
    return null;
  }

  // a 3D model is a widget that texweb brings with it: it loads near the screen, falls back to
  // the poster and keeps its state across the updates of the dev server, like all the others
  model(n, ctx, flow, a) {
    const { poster, ...params } = this.options(MODEL, a[0], ctx, n);
    const image = this.poster('\\model', poster, ctx, n);
    const file = this.mediaFile('\\model', a[1], ['.glb', '.gltf'], ctx, n);
    if (!file) return;
    this.assets.add(file.src);
    if (file.abs.endsWith('.gltf')) this.gltfFiles(file, ctx, n);
    const alt = params.alt || this.t.model;
    const fallback = image ? `<img class="tw-img" src="${escAttr(image)}" alt="${escAttr(alt)}">` : `<p class="tw-model-wait">${esc(alt)}</p>`;
    flow.block(`<div class="tw-widget tw-model" data-widget="texweb:model" data-params="${escAttr(JSON.stringify({ ...params, src: file.src }))}"><div class="tw-fallback">${fallback}</div></div>`);
  }

  // a .gltf keeps its geometry and textures in other files, next to it
  gltfFiles({ abs, src }, ctx, n) {
    let json;
    try { json = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { this.diag.error(ctx.file, lineOf(n), `\\model: ${path.basename(abs)}: ${e.message}`); return; }
    for (const { uri } of [...(json.buffers ?? []), ...(json.images ?? [])]) {
      if (!uri || uri.startsWith('data:')) continue;
      const name = decodeURIComponent(uri);
      const file = path.resolve(path.dirname(abs), name);
      if (!fs.existsSync(file)) { this.diag.error(ctx.file, lineOf(n), `\\model: ${path.basename(abs)} needs ${name}, which is missing`); continue; }
      const out = path.posix.join(path.posix.dirname(src), name);
      this.media.set(file, out);
      this.assets.add(out);
    }
  }

  // ambient: a silent loop, like a moving picture; otherwise a video with its controls
  video(n, ctx, flow, a) {
    const { poster, alt, ambient, loop } = this.options(VIDEO, a[0], ctx, n);
    const image = this.poster('\\video', poster, ctx, n);
    const file = this.mediaFile('\\video', a[1], ['.mp4', '.webm', '.mov'], ctx, n);
    if (!file) return;
    const attrs = [
      image ? `poster="${escAttr(image)}"` : '', alt ? `aria-label="${escAttr(alt)}"` : '',
      ambient ? 'muted loop data-ambient' : `controls${loop ? ' loop' : ''}`,
    ].filter(Boolean).join(' ');
    flow.block(`<video class="tw-video" src="${escAttr(file.src)}" playsinline preload="metadata" ${attrs}></video>`);
  }

  embed(n, ctx, flow, a) {
    const { poster, title, ratio } = this.options(EMBED, a[0], ctx, n);
    this.poster('\\embed', poster, ctx, n);
    const address = sourceOfArg(ctx, a[1]).trim();
    const url = embedUrl(address);
    if (!url) { this.diag.error(ctx.file, lineOf(n), `\\embed: "${address}" is not an https address`); return; }
    const [w, h] = ratio.split(':').map(Number);
    if (!(w > 0 && h > 0)) { this.diag.error(ctx.file, lineOf(n), `\\embed: ratio must be like 16:9, got "${ratio}"`); return; }
    flow.block(`<iframe class="tw-embed" src="${escAttr(url)}" title="${escAttr(title || new URL(url).hostname)}" style="aspect-ratio:${w}/${h}" loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe>`);
  }

  // \begin{scene}[side=right]{visual} text \end{scene}: the visual stays beside the text while it scrolls
  scene(n, ctx, flow) {
    if (ctx.scene) { this.diag.error(ctx.file, lineOf(n), 'a scene cannot contain another scene'); return; }
    const [options, visual] = n.args ?? [];
    const { side, mood } = this.options(SCENE, options, ctx, n);
    const stage = this.block(visual?.content ?? [], ctx);
    if (!stage) this.diag.error(ctx.file, lineOf(n), 'scene without a visual: \\begin{scene}[side=right]{\\includegraphics{...}}');
    const widget = stage.match(/data-widget="([^"]+)"/)?.[1];
    const kind = widget === 'texweb:model' ? 'model' : widget ? 'widget' : /class="tw-(img|tikz)"|\u0001T/.test(stage) ? 'image' : null;
    const text = this.block(n.content, { ...ctx, scene: { kind, widget: this.widgets.get(widget) } });
    flow.block(`<section class="tw-scene" data-side="${side}"${mood ? ` data-mood="${mood}"` : ''}><div class="tw-stage"><div class="tw-stage-in">${stage}</div></div><div class="tw-scene-text">${text}</div></section>`);
  }

  // \cue{...}: when the reader gets here, the visual of the scene moves to this view
  cue(n, ctx, flow, a) {
    const fail = (msg) => this.diag.error(ctx.file, lineOf(n), msg);
    if (!ctx.scene) return fail('\\cue outside a scene');
    const { kind, widget } = ctx.scene;
    if (!kind) return fail('\\cue works with a 3D model, an image or a widget');
    let view;
    if (kind !== 'widget') view = this.options(CUES[kind], a[0], ctx, n);
    else if (widget?.cues) view = this.options({ label: '\\cue', params: widget.cues }, a[0], ctx, n);
    else view = Object.fromEntries(splitKeyval(sourceOfArg(ctx, a[0])).map(({ key, value }) => [key, value ?? true]));
    flow.inline(`<span class="tw-mark" data-cue="${escAttr(JSON.stringify(view))}"></span>`);
  }

  // \mood{night}: from here on. Right after \chapter it is the mood of the whole page
  mood(n, ctx, flow, a) {
    const mood = argText(a[0]).trim();
    if (!MOODS.includes(mood)) { this.diag.error(ctx.file, lineOf(n), `unknown mood "${mood}" (allowed: ${MOODS.join(', ')})`); return; }
    if (flow instanceof PageFlow && !flow.para.trim() && !flow.buf.trim() && this.page.chunks.length < 2) this.page.mood = mood;
    else flow.inline(`<span class="tw-mark" data-mood="${mood}"></span>`);
  }

  // ------------------------------------------------------------------ final resolution
  finalize() {
    // bibliography numbers: the cited entries, in biblatex's name-title-year order
    const cited = new Set();
    for (const c of this.cites) for (const k of c.keys) {
      if (this.bib.has(k)) cited.add(k);
      else this.diag.error(c.file, c.line, `unknown citation "${k}"`);
    }
    const order = [...cited].map((k) => this.bib.get(k)).sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
    const num = new Map(order.map((e, i) => [e.key, i + 1]));
    const bibSlug = this.bibPage?.slug ?? 'bibliography';
    const link = (k, text) => `<a class="tw-cite" href="${bibSlug}.html#bib-${escAttr(k)}">${text}</a>`;

    const resolveRef = ({ key, kind, file, line }) => {
      const t = this.labels.get(key);
      if (!t) { this.diag.error(file, line, `reference to an undefined label "${key}"`); return '<span class="tw-badref">??</span>'; }
      let text = esc(t.num);
      if (kind === 'eqref') text = `(${text})`;
      if (kind === 'auto' || kind === 'Auto') {
        let w = this.t.refNames[t.kind] ?? this.t.boxes[t.kind]?.toLowerCase() ?? '';
        if (kind === 'Auto') w = w.charAt(0).toUpperCase() + w.slice(1);
        text = `${w} ${text}`.trim();
      }
      const href = t.id === 'top' ? `${t.page}.html` : `${t.page}.html#${t.id}`;
      return `<a class="tw-ref" href="${href}">${text}</a>`;
    };

    const resolveCite = ({ keys, kind, pre, post }) => {
      const known = keys.filter((k) => num.has(k));
      if (!known.length) return '<span class="tw-badref">[?]</span>';
      if (kind === 'title') return known.map((k) => link(k, `<em>${esc(this.bib.get(k).fields.title ?? k)}</em>`)).join(', ');
      if (kind === 'author') return known.map((k) => esc(authorShort(this.bib.get(k), this.config.lang))).join(', ');
      const nums = known.map((k) => link(k, num.get(k))).join(', ');
      const bracket = `[${pre ? `${pre} ` : ''}${nums}${post ? `, ${post}` : ''}]`;
      if (kind === 'textcite') return `${known.map((k) => esc(authorShort(this.bib.get(k), this.config.lang))).join(', ')} ${bracket}`;
      return bracket;
    };

    const bibHtml = `<ol class="tw-bib">${order.map((e) => `<li id="bib-${escAttr(e.key)}" value="${num.get(e.key)}">${formatEntry(e)}</li>`).join('')}</ol>`;

    const re = new RegExp(`${PH}(R|C|BIB)(\\d*)${PH}`, 'g');
    for (const page of this.pages) {
      const fix = (h) => h.replace(re, (_, t, i) => (t === 'R' ? resolveRef(this.refs[i]) : t === 'C' ? resolveCite(this.cites[i]) : bibHtml));
      page.chunks = page.chunks.map(fix);
      page.footnotes = page.footnotes.map(fix);
      if (page.opening) page.opening = fix(page.opening);
      page.title = fix(page.title);
    }
  }
}

// ---------------------------------------------------------------------- helpers
// parts are numbered with Roman numerals, as in the book class
function roman(n) {
  const map = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

function sourceOfArg(ctx, a) {
  const c = a?.content ?? [];
  if (!c.length) return '';
  const first = c[0].position, end = endOffset(c[c.length - 1]);
  if (!first || end == null) return argText(a);
  return ctx.src.slice(first.start.offset, end);
}

// end of a node in the source: the position of a macro does not include its arguments
function endOffset(n) {
  let end = n.position?.end.offset ?? null;
  for (const x of n.args ?? []) {
    const last = x.content?.[x.content.length - 1];
    const e = last ? endOffset(last) : null;
    // + 1 for the closing brace or bracket
    if (e != null) end = Math.max(end ?? 0, e + (x.closeMark ? x.closeMark.length : 0));
  }
  return end;
}

function containsEnv(nodes, name) {
  for (const n of nodes ?? []) {
    if (n.type === 'environment' && envName(n) === name) return true;
    if (Array.isArray(n.content) && containsEnv(n.content, name)) return true;
  }
  return false;
}

function containsMacro(nodes, name) {
  for (const n of nodes ?? []) {
    if (n.type === 'macro' && n.content === name) return true;
    if (Array.isArray(n.content) && containsMacro(n.content, name)) return true;
  }
  return false;
}

// a box title goes at the start of the first paragraph, as in tcolorbox
function runIn(head, html) {
  return html.startsWith('<p>') ? `<p>${head}${html.slice(3)}` : `<p>${head}</p>${html}`;
}

function parseColSpec(spec) {
  const cols = [];
  for (let i = 0; i < spec.length; i++) {
    const ch = spec[i];
    if ('lcr'.includes(ch)) cols.push(ch);
    else if ('pmbX'.includes(ch)) { cols.push('l'); if (spec[i + 1] === '{') i = spec.indexOf('}', i); }
    else if (ch === '@' || ch === '>' || ch === '<' || ch === '!') { if (spec[i + 1] === '{') { const g = readBalanced(spec, i + 1); i = g ? g[1] - 1 : i; } }
  }
  return cols;
}

// KaTeX puts the number of an equation inside the formula, absolutely positioned at its right edge: a
// formula wider than the screen scrolls under it. The number is moved beside .katex-html (still inside
// .katex, for its fonts) and laid out as a column of its own by .tw-numbered in the stylesheet.
// Returns null when the formula has no number.
function tagBeside(html) {
  const i = html.lastIndexOf('<span class="tag">');
  const close = '</span></span></span>'; // .katex-html, .katex, .katex-display: the number is their last child
  if (i < 0 || !html.endsWith(close)) return null;
  return `${html.slice(0, i)}</span>${html.slice(i, -close.length)}</span></span>`;
}

// width=0.5\textwidth -> width:50%; height=16mm -> height:60px
function sizeStyle(opts) {
  const out = [];
  for (const part of opts.split(',')) {
    const [k, v] = part.split('=').map((x) => x?.trim());
    if (!v) continue;
    const rel = v.match(/^([\d.]*)\\(textwidth|linewidth|columnwidth)$/);
    if (rel) { out.push(`${k}:${Math.round((Number(rel[1] || 1)) * 100)}%`); continue; }
    const abs = v.match(/^([\d.]+)(cm|mm|in|pt)$/);
    if (abs) {
      const px = Number(abs[1]) * { cm: 37.8, mm: 3.78, in: 96, pt: 1.33 }[abs[2]];
      out.push(`${k === 'height' ? 'height' : 'width'}:${Math.round(px)}px`);
    }
    if (k === 'scale') out.push(`zoom:${v}`);
  }
  if (out.some((s) => s.startsWith('width'))) out.push('height:auto');
  return out.join(';');
}
