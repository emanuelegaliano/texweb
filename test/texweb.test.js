import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitKeyval, validateParams } from '../src/widget-params.js';
import { readPreamble } from '../src/preamble.js';
import { parseBib } from '../src/bib.js';
import { Diagnostics } from '../src/diagnostics.js';
import { Renderer } from '../src/render.js';
import { detectLang } from '../src/locale.js';
import { embedUrl } from '../src/media.js';
import { scenery } from '../src/scenery.js';
import { columns } from '../src/site.js';

// renders a minimal document and returns the pages and the diagnostics
function render(body, { preamble = '', bib = '', widgets = new Map(), lang = 'en', config = {}, files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  const main = path.join(dir, 'main.tex');
  const src = `\\documentclass{book}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
  fs.writeFileSync(main, src);
  const diag = new Diagnostics(dir);
  const r = new Renderer({ root: dir, preamble: readPreamble(src), diag, bib: parseBib(bib), widgets, config: { lang, katexMacros: {}, ...config } });
  r.renderDocument(main);
  const html = r.pages.map((p) => p.chunks.join('\n')).join('\n');
  return { r, diag, html };
}

test('LaTeX-style widget options', () => {
  assert.deepEqual(splitKeyval('a=1, b, m={{1,2},{3,4}}'), [
    { key: 'a', value: '1' }, { key: 'b', value: null }, { key: 'm', value: '{{1,2},{3,4}}' },
  ]);
  const errors = [];
  const def = { name: 'w', params: { n: { type: 'integer', min: 1 }, on: { type: 'boolean', default: false }, m: { type: 'matrix', required: true } } };
  const p = validateParams(def, 'n=3, on, m={{1,2},{3,4}}', (e) => errors.push(e));
  assert.deepEqual(p, { n: 3, on: true, m: [[1, 2], [3, 4]] });
  assert.deepEqual(errors, []);
  validateParams(def, 'n=0, nn=2', (e) => errors.push(e));
  assert.equal(errors.length, 3); // n below the minimum, nn unknown, m missing
  assert.match(errors[1], /did you mean "n"/);
});

test('preamble macros and colors', () => {
  const p = readPreamble('\\documentclass{book}\n\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\norm}[1]{\\|#1\\|}\n\\definecolor{Accent}{HTML}{0B3A3E}\n\\addbibresource{refs.bib}\n\\begin{document}');
  assert.equal(p.macros.R.body, '\\mathbb{R}');
  assert.equal(p.macros.norm.nargs, 1);
  assert.equal(p.colors.Accent, '#0b3a3e');
  assert.deepEqual(p.bibFiles, ['refs.bib']);
});

test('language detection from babel and polyglossia', () => {
  assert.equal(detectLang('\\usepackage[italian]{babel}'), 'it');
  assert.equal(detectLang('\\usepackage[italian,english]{babel}'), 'en');
  assert.equal(detectLang('\\setdefaultlanguage{italian}'), 'it');
  assert.equal(detectLang('\\usepackage{amsmath}'), 'en');
});

test('chapters, sections, equations and references numbered as in the PDF', () => {
  const { html, diag } = render(String.raw`
\chapter{First}\label{ch:a}
\section{Section}\label{sec:a}
\begin{equation}\label{eq:a} x = 1 \end{equation}
\begin{figure}\centering x \caption{A figure}\label{fig:a}\end{figure}
See \ref{ch:a}, \ref{sec:a}, \eqref{eq:a} and \ref{fig:a}.`);
  assert.deepEqual(diag.items, []);
  assert.match(html, /Figure 1\.1\./);
  assert.match(html, /Chapter 1/);
  assert.match(html, />1<\/a>, <a class="tw-ref" href="first\.html#s-1-1">1\.1<\/a>, <a class="tw-ref" href="first\.html#eq-\d+">\(1\.1\)<\/a>/);
});

test('Italian notes keep Italian labels, and Italian box names work', () => {
  const { html } = render('\\chapter{Primo}\n\\begin{definizione}[Loss] x \\end{definizione}\n\\begin{figure}x\\caption{Una figura}\\end{figure}', { lang: 'it' });
  assert.match(html, /Capitolo 1/);
  assert.match(html, /Definizione 1\.1 \(Loss\)\./);
  assert.match(html, /Figura 1\.1\./);
});

test('unknown commands reported with file and line', () => {
  const { diag } = render('\\chapter{A}\nText\n\\madeUpCommand{x}');
  assert.equal(diag.errors.length, 1);
  assert.equal(diag.errors[0].line, 6); // line 1 \documentclass, 3 \begin{document}
  assert.match(diag.errors[0].message, /unknown command \\madeUpCommand/);
});

test('numeric citations and bibliography', () => {
  const bib = '@book{B, title={Beta}, author={Zeta, Anna}, year={2020}}\n@book{A, title={Alpha}, author={Alpha, Bruno}, year={2019}}';
  const { html } = render('\\chapter{A}\n\\cite{B} and \\cite{A}\n\\printbibliography', { bib });
  // name-title-year order: Alpha (1) before Zeta (2)
  assert.match(html, /#bib-B">2<\/a>\]/);
  assert.match(html, /#bib-A">1<\/a>\]/);
});

test('widget: validated parameters and static version kept', () => {
  const widgets = new Map([['demo', { name: 'demo', params: { k: { type: 'number', default: 2 } }, mount() {} }]]);
  const { html, diag } = render('\\chapter{A}\n\\begin{widget}{demo}[k=5]\nstatic text\n\\end{widget}', { widgets });
  assert.deepEqual(diag.items, []);
  assert.match(html, /data-widget="demo" data-params="\{&quot;k&quot;:5\}"/);
  assert.match(html, /<div class="tw-fallback"><p>static text<\/p><\/div>/);
});

test('widget without a PDF figure: error with file and line', () => {
  const widgets = new Map([['demo', { name: 'demo', params: {}, mount() {} }]]);
  const { diag } = render('\\chapter{A}\n\\begin{widget}{demo}\n  % just a comment\n\\end{widget}', { widgets });
  assert.equal(diag.errors.length, 1);
  assert.equal(diag.errors[0].line, 5);
  assert.match(diag.errors[0].message, /missing PDF figure/);
});

test('texweb/client can be imported in Node (widget definitions are read at build time)', async () => {
  const client = await import('../client/index.js');
  assert.equal(typeof client.defineWidget, 'function');
  assert.deepEqual(client.SPEEDS, [0.5, 1, 2]);
});

test('GitHub repository from the config or the git remote', async () => {
  const { githubRepo } = await import('../src/site.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  assert.equal(githubRepo(dir, {}), null);
  assert.equal(githubRepo(dir, { repository: 'me/notes' }), 'me/notes');
  assert.equal(githubRepo(dir, { repository: 'https://github.com/me/notes.git' }), 'me/notes');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:me/other.git\n\tfetch = +refs/heads/*\n');
  assert.equal(githubRepo(dir, {}), 'me/other');
  assert.equal(githubRepo(dir, { repository: false }), null);
});

test('dark palette from theme.dark, figures follow its background', async () => {
  const { themeCss } = await import('../src/site.js');
  const colors = { Accent: '#0b3a3e', ObsDark: '#ff8800' };
  // without theme.dark only the preamble colors are written: the stylesheet has the dark palette
  const plain = themeCss({ colors, theme: {} });
  assert.match(plain, /--base-accent:#0b3a3e;/);
  assert.doesNotMatch(plain, /--dark-/);
  const css = themeCss({ colors, theme: { dark: { bg: '#202020', accent: '#8ab4f8', obs: 'ObsDark', typo: 'red' } } });
  assert.match(css, /--dark-bg:#202020;/);
  assert.match(css, /--dark-accent:#8ab4f8;/);
  assert.match(css, /--dark-obs:#ff8800;/); // a preamble color name
  assert.doesNotMatch(css, /typo|--base-dark/);
  assert.match(css, /--dark-tikz-filter:invert\(0\.875\) hue-rotate\(180deg\);/); // 1 - 0x20/255
  assert.match(themeCss({ colors, theme: { dark: { bg: '#1c1c1c' } } }), /invert\(0\.89\)/);
});

test('bitmaps referenced by TikZ SVGs are embedded', async () => {
  const { embedImages } = await import('../src/tikz.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'a.png'), Buffer.from([137, 80, 78, 71]));
  const out = embedImages("<image xlink:href='images/a.png'/><image xlink:href='missing.png'/><use xlink:href='#g1'/>", dir);
  assert.match(out, /xlink:href='data:image\/png;base64,iVBORw=='/);
  assert.match(out, /xlink:href='missing\.png'/);
  assert.match(out, /xlink:href='#g1'/);
});

test('code highlighting only with the highlight option, language from the listings style', () => {
  const preamble = String.raw`\usepackage{listings}
\lstdefinestyle{py}{language=Python, basicstyle=\ttfamily}`;
  const body = String.raw`\begin{lstlisting}[style=py]
import spacy
# a comment
x = "a < b"
\end{lstlisting}
\begin{lstlisting}[language=Fortran]
PROGRAM P
\end{lstlisting}`;
  // without the option the output does not change: plain escaped code
  const plain = render(body, { preamble }).html;
  assert.match(plain, /<pre class="tw-code" data-lang="py"><code>import spacy\n# a comment\nx = "a &lt; b"<\/code><\/pre>/);
  assert.doesNotMatch(plain, /hljs/);
  // with the option: spans by role, the style resolved through \lstdefinestyle, unknown languages left plain
  const { html, diag } = render(body, { preamble, config: { highlight: true } });
  assert.equal(diag.errors.length, 0);
  assert.match(html, /<pre class="tw-code" data-lang="py"><code class="hljs language-python"><span class="hljs-keyword">import<\/span> spacy/);
  assert.match(html, /<span class="hljs-comment"># a comment<\/span>/);
  assert.match(html, /<span class="hljs-string">&quot;a &lt; b&quot;<\/span>/);
  assert.match(html, /<pre class="tw-code" data-lang="Fortran"><code>PROGRAM P<\/code><\/pre>/);
});

test('equation numbers are moved beside the formula, out of the KaTeX box', () => {
  const { html, diag } = render('\\chapter{A}\n\\begin{equation} x = 1 \\end{equation}\n\\[ y = 2 \\]');
  assert.deepEqual(diag.items, []);
  const eq = html.slice(html.indexOf('<div class="tw-math tw-numbered" id="eq-'));
  const before = eq.slice(0, eq.indexOf('<span class="tag">'));
  // two spans open where the number starts: .katex-display > .katex, so beside .katex-html, not inside it
  assert.equal(before.match(/<span\b/g).length - before.match(/<\/span>/g).length, 2);
  assert.match(eq, /<span class="tag">.*1\.1.*<\/span><\/span><\/span><\/div>/);
  // a formula without a number keeps KaTeX's markup
  assert.match(html, /<div class="tw-math"><span class="katex-display">/);
});

test('language of a listing from minted, language=, style= and \\lstset', async () => {
  const { listingLanguage } = await import('../src/highlight.js');
  const listings = readPreamble('\\lstset{language=bash}\n\\lstdefinestyle{code}{language={[3]Python}}\n\\begin{document}').listings;
  assert.deepEqual(listings, { styles: { code: 'Python' }, language: 'bash' });
  assert.equal(listingLanguage('\\begin{minted}{js}', listings), 'javascript');
  assert.equal(listingLanguage('\\begin{lstlisting}[language=C++]', listings), 'cpp');
  assert.equal(listingLanguage('\\begin{lstlisting}[style=code]', listings), 'python');
  assert.equal(listingLanguage('\\begin{lstlisting}', listings), 'bash');
  assert.equal(listingLanguage('\\begin{verbatim}', listings), null);
});

test('preamble macros with an optional argument, xcolor mixes and \\input in the preamble', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  fs.writeFileSync(path.join(dir, 'common.tex'), [
    '\\definecolor{Accent}{HTML}{0B3A3E}',
    '\\newcommand{\\colorBox}[2][Accent]{%',
    '  \\begingroup%',
    '  \\setlength{\\fboxsep}{3.5pt}% padding',
    '  \\fcolorbox{#1}{#1!6!white}{#2}%',
    '  \\endgroup%',
    '}',
  ].join('\n'));
  const p = readPreamble('\\documentclass{book}\n\\input{common}\n\\begin{document}', { root: dir });
  assert.equal(p.colors.Accent, '#0b3a3e');
  assert.equal(p.macros.colorBox.default, 'Accent');
  const { html, diag } = render('\\chapter{A}\\label{ch:a}\nSee \\colorBox[red]{Chapter~\\ref{ch:a}} and \\colorBox{x}.', {
    preamble: '\\definecolor{Accent}{HTML}{0B3A3E}\n\\newcommand{\\colorBox}[2][Accent]{%\n  \\fcolorbox{#1}{#1!6!white}{#2}%\n}',
  });
  assert.deepEqual(diag.items, []);
  // the argument keeps the arguments of its last command (\ref{ch:a}), and no spaces are added around the box
  assert.match(html, /border-color:red;background:color-mix\(in srgb, red 6%, transparent\)">Chapter&nbsp;<a class="tw-ref" href="a.html">1<\/a><\/span> and/);
  assert.match(html, /border-color:var\(--tex-Accent\)[^>]*>x<\/span>\./);
});

test('drop caps, boxes, PDF-only commands and \\qedhere', () => {
  const { r, html, diag } = render(String.raw`
\title{T}\author{A}\raggedbottom\listofalgorithms\listofmyequations
\chapter{A}
\enlargethispage{3cm}
\lettrine{L}{a} ricostruzione, \makebox[\textwidth][c]{centered} and \resizebox{0.5\textwidth}{!}{scaled}.
{\fontfamily{pzc}\selectfont Name}
\resizebox{\textwidth}{!}{%
  \providecommand{\cube}{x}
  \begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}
}
\[ x \geq 1. \qedhere \]`);
  assert.deepEqual(diag.items, []);
  assert.match(html, /<span class="tw-lettrine">L<\/span>a ricostruzione, centered and scaled\./);
  assert.match(html, /Name/);
  // \resizebox around a tikzpicture: one figure, with the definitions written before the picture
  assert.equal(r.tikz.size, 1);
  assert.match([...r.tikz.values()][0].code, /\\providecommand\{\\cube\}\{x\}[\s\S]*\\end\{tikzpicture\}/);
  assert.match(html, /class="tw-math"/);
});

test('a part with an introduction gets a page of its own, an empty part does not', () => {
  const { r, diag } = render(String.raw`
\part{First}\label{part:a}
The introduction of the part, see Part~\ref{part:a} and Part~\ref{part:b}.
\chapter{One}
Text.
\part{Second}\label{part:b}
\chapter{Two}
Text.`, { lang: 'it' });
  assert.deepEqual(diag.items, []);
  const pages = r.pages.filter((p) => p.kind !== 'index');
  assert.deepEqual(pages.map((p) => [p.kind, p.slug]), [['part', 'first'], ['chapter', 'one'], ['chapter', 'two']]);
  const html = pages[0].chunks.join('\n');
  assert.match(html, /<p class="tw-chapter-num">Parte I<\/p><h1>First<\/h1>/);
  // the label of the part without a page points to the index
  assert.match(html, /The introduction of the part, see Part&nbsp;<a class="tw-ref" href="first.html">I<\/a> and Part&nbsp;<a class="tw-ref" href="index.html">II<\/a>/);
  assert.equal(pages[1].part.num, 'I');
  assert.equal(pages[2].part.num, 'II');
  // the chapter before a part no longer collects its introduction
  assert.doesNotMatch(pages[1].chunks.join(''), /introduction/);
});

test('files listed in exclude stay out of the website', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  fs.mkdirSync(path.join(dir, 'parts'));
  fs.writeFileSync(path.join(dir, 'parts', 'thanks.tex'), '\\chapter{Thanks}\nTo everyone.');
  fs.writeFileSync(path.join(dir, 'parts', 'one.tex'), '\\chapter{One}\nText.');
  const src = '\\documentclass{book}\n\\begin{document}\n\\input{parts/one}\n\\input{parts/thanks}\n\\end{document}\n';
  fs.writeFileSync(path.join(dir, 'main.tex'), src);
  const diag = new Diagnostics(dir);
  const r = new Renderer({ root: dir, preamble: readPreamble(src), diag, bib: parseBib(''), widgets: new Map(), config: { lang: 'en', exclude: ['parts/thanks'] } });
  r.renderDocument(path.join(dir, 'main.tex'));
  assert.deepEqual(r.pages.filter((p) => p.kind !== 'index').map((p) => p.slug), ['one']);
});

test('in dark mode the dark colors of the preamble get the opposite lightness', async () => {
  const { darkVariant, themeCss } = await import('../src/site.js');
  assert.equal(darkVariant('#8f1d2c'), '#e2707f'); // a deep red becomes a light red
  assert.equal(darkVariant('#000000'), '#e0e0e0'); // black becomes a light grey, not white
  assert.equal(darkVariant('#e2c391'), '#e2c391'); // light colors stay
  const css = themeCss({ colors: { Accent: '#8f1d2c' }, theme: {} });
  assert.match(css, /:root\[data-theme="dark"\]\{--tex-Accent:#e2707f;\}/);
});

test('the PDF next to the main file is copied into the site and linked from the top bar', async () => {
  const { loadConfig, generate } = await import('../src/site.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  fs.writeFileSync(path.join(dir, 'notes.tex'), '\\documentclass{book}\n\\begin{document}\n\\chapter{A}\nText.\n\\end{document}\n');
  fs.writeFileSync(path.join(dir, 'texweb.config.js'), 'export default { repository: false };\n');
  const site = async (overrides) => {
    const cfg = await loadConfig(dir, overrides);
    const res = await generate(dir, cfg, null);
    return { res, html: fs.readFileSync(path.join(cfg.siteDir, 'a.html'), 'utf8'), cfg };
  };
  // no PDF: no button
  assert.doesNotMatch((await site()).html, /tw-pdf/);
  fs.writeFileSync(path.join(dir, 'notes.pdf'), '%PDF-1.4');
  const { res, html, cfg } = await site();
  assert.equal(res.pdf, 'notes.pdf');
  assert.match(html, /<a class="tw-pdf" href="notes.pdf" target="_blank" rel="noopener" title="Open the PDF">/);
  assert.equal(fs.readFileSync(path.join(cfg.siteDir, 'notes.pdf'), 'utf8'), '%PDF-1.4');
  // pdf: false hides it
  assert.doesNotMatch((await site({ pdf: false })).html, /tw-pdf/);
});

test('logos and credits from the configuration on the home page', async () => {
  const { loadConfig, generate } = await import('../src/site.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'));
  fs.writeFileSync(path.join(dir, 'notes.tex'), '\\documentclass{book}\n\\title{T}\n\\begin{document}\n\\chapter{A}\nText.\n\\end{document}\n');
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'group logo.png'), 'png');
  fs.writeFileSync(path.join(dir, 'texweb.config.js'), "export default { repository: false, logo: ['images/group logo.png', 'images/missing.png'], credits: [{ role: 'Supervisor', name: 'Prof. A & B', url: 'https://a.example' }, { name: 'C' }] };\n");
  const cfg = await loadConfig(dir);
  const { diag } = await generate(dir, cfg, null);
  const html = fs.readFileSync(path.join(cfg.siteDir, 'index.html'), 'utf8');
  assert.match(html, /<ul class="tw-credits"><li><span class="tw-credit-role">Supervisor<\/span> <a href="https:\/\/a.example">Prof. A &amp; B<\/a><\/li><li>C<\/li><\/ul>/);
  assert.match(html, /<div class="tw-cover-logos"><img src="logos\/group%20logo.png" alt=""><\/div><\/header>/);
  assert.ok(fs.existsSync(path.join(cfg.siteDir, 'logos', 'group logo.png')));
  assert.match(diag.items[0].message, /logo: file not found: images\/missing.png/);
});

test('check and build leave the Vite cache of a running dev server alone', async () => {
  const { build, check } = await import('../src/server.js');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'texweb-'))); // on macOS the temporary folder is a symlink
  fs.writeFileSync(path.join(dir, 'notes.tex'), '\\documentclass{book}\n\\begin{document}\n\\chapter{A}\n\\begin{widget}{w}\\includegraphics{w.png}\\end{widget}\n\\end{document}\n');
  fs.writeFileSync(path.join(dir, 'w.png'), 'png');
  fs.mkdirSync(path.join(dir, 'widgets', 'w'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'widgets', 'w', 'index.js'), "import { defineWidget } from 'texweb/client';\nexport default defineWidget({ name: 'w', params: {}, mount() {} });\n");
  // what a dev server leaves there: it keeps answering with these files as long as it runs
  const deps = path.join(dir, '.texweb', 'vite', 'deps');
  fs.mkdirSync(deps, { recursive: true });
  fs.writeFileSync(path.join(deps, '_metadata.json'), '{"hash":"dev","configHash":"dev","lockfileHash":"dev","browserHash":"dev","optimized":{},"chunks":{}}');
  fs.writeFileSync(path.join(deps, 'katex.js'), 'export default 1;');
  for (const command of [check, build]) {
    await command(dir);
    assert.deepEqual(fs.readdirSync(deps).sort(), ['_metadata.json', 'katex.js'], command.name);
    assert.match(fs.readFileSync(path.join(deps, '_metadata.json'), 'utf8'), /"hash":"dev"/, command.name);
  }
  assert.ok(fs.existsSync(path.join(dir, 'dist', 'index.html')));
});

// ---------------------------------------------------------------------- stories
const LAMP = { 'models/lamp.glb': 'x', 'images/lamp.png': 'x', 'media/sea.mp4': 'x' };
const attr = (html, name) => JSON.parse(html.match(new RegExp(`${name}="([^"]*)"`))[1].replace(/&quot;/g, '"'));

test('\\model: a built-in widget with its poster, and a file for JavaScript to load', () => {
  const { html, diag, r } = render('\\chapter{A}\n\\model[poster=images/lamp, angle=40, at={0,-0.5,1}, alt={A lamp}]{models/lamp.glb}', { files: LAMP });
  assert.deepEqual(diag.items, []);
  const params = attr(html, 'data-params');
  assert.equal(params.src, 'media/models/lamp.glb');
  assert.equal(params.angle, 40);
  assert.deepEqual(params.at, [0, -0.5, 1]);
  assert.match(html, /<img class="tw-img" src="media\/images\/lamp\.png" alt="A lamp">/);
  assert.deepEqual([...r.assets], ['media/models/lamp.glb']);
});

test('\\model: a .gltf brings the files it refers to, and a missing one is an error', () => {
  const gltf = JSON.stringify({ buffers: [{ uri: 'lamp.bin' }], images: [{ uri: 'my%20wood.png' }, { uri: 'data:image/png;base64,AA' }] });
  const { r, diag } = render('\\model[poster=images/lamp]{models/lamp.gltf}', { files: { ...LAMP, 'models/lamp.gltf': gltf, 'models/lamp.bin': 'x' } });
  assert.deepEqual([...r.assets], ['media/models/lamp.gltf', 'media/models/lamp.bin']);
  assert.equal(diag.errors.length, 1);
  assert.match(diag.errors[0].message, /needs my wood\.png/);
});

test('models and videos: wrong options, formats and missing files are reported', () => {
  const { diag } = render('\\model[poster=images/lamp, tlt=3]{models/lamp.glb}\n\n\\model[poster=images/lamp]{models/lamp.obj}\n\n\\video[poster=images/lamp]{media/none.mp4}\n\n\\video{media/sea.mp4}', { files: LAMP });
  assert.deepEqual(diag.items.map((d) => [d.level, d.line]), [['error', 4], ['error', 6], ['error', 8], ['warning', 10]]);
  assert.match(diag.items[0].message, /\\model: unknown parameter "tlt" \(did you mean "tilt"\?\)/);
});

test('\\video: with controls, or ambient', () => {
  const { html } = render('\\video[poster=images/lamp]{media/sea.mp4}\n\n\\video[ambient, poster=images/lamp]{media/sea.mp4}', { files: LAMP });
  assert.match(html, /<video class="tw-video" src="media\/media\/sea\.mp4"[^>]* controls>/);
  assert.match(html, / muted loop data-ambient>/);
});

test('\\embed: addresses of videos and models become those of their players', () => {
  assert.equal(embedUrl('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s'), 'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?start=30');
  assert.equal(embedUrl('https://youtu.be/aqz-KE-bpKQ'), 'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ');
  assert.equal(embedUrl('https://vimeo.com/12345'), 'https://player.vimeo.com/video/12345');
  assert.equal(embedUrl('https://sketchfab.com/3d-models/old-lamp-0123456789abcdef0123456789abcdef'), 'https://sketchfab.com/models/0123456789abcdef0123456789abcdef/embed');
  assert.equal(embedUrl('http://example.org'), null);
  assert.equal(embedUrl('javascript:alert(1)'), null);
  const { html, diag } = render('\\embed[poster=images/lamp, ratio=4:3]{https://example.org/a_b?x=1&y=2#z}', { files: LAMP });
  assert.deepEqual(diag.items, []);
  assert.match(html, /src="https:\/\/example\.org\/a_b\?x=1&amp;y=2#z" title="example\.org" style="aspect-ratio:4\/3"/);
});

test('scenes: visual, side, text, and the cues at the start of their paragraph', () => {
  const { html, diag } = render(String.raw`\chapter{A}
\begin{scene}[side=left, mood=night]{\model[poster=images/lamp]{models/lamp.glb}}
First.

\cue{angle=180, zoom=2}

Second.
\end{scene}`, { files: LAMP });
  assert.deepEqual(diag.items, []);
  assert.match(html, /<section class="tw-scene" data-side="left" data-mood="night"><div class="tw-stage">/);
  assert.match(html, /<p>First\.<\/p>\n<p><span class="tw-mark" data-cue="[^"]*"><\/span>\s*Second\.<\/p>/);
  assert.deepEqual(attr(html, 'data-cue'), { angle: 180, zoom: 2, tilt: 12, at: [0, 0, 0] });
});

test('cues are checked against the visual of their scene', () => {
  const files = LAMP;
  const scene = (visual, cue, options) => render(`\\begin{scene}{${visual}}\n\\cue{${cue}} x\n\\end{scene}`, { files, ...options }).diag.errors.map((e) => e.message);
  assert.deepEqual(scene('\\includegraphics{images/lamp}', 'zoom=2, x=10'), []);
  assert.match(scene('\\includegraphics{images/lamp}', 'angle=10')[0], /unknown parameter "angle"/);
  assert.match(scene('\\video[ambient, poster=images/lamp]{media/sea.mp4}', 'zoom=2')[0], /works with a 3D model/);
  const def = { name: 'w', params: {}, cues: { step: { type: 'integer' } }, mount() {} };
  assert.deepEqual(scene('\\begin{widget}{w} x \\end{widget}', 'step=2', { widgets: new Map([['w', def]]) }), []);
  assert.match(scene('\\begin{widget}{w} x \\end{widget}', 'step=a', { widgets: new Map([['w', def]]) })[0], /expected a number/);
  assert.match(render('\\cue{zoom=2}').diag.errors[0].message, /outside a scene/);
});

test('moods: of the chapter right after its title, of the text from there on otherwise', () => {
  const { r, html, diag } = render('\\chapter{A}\n\\mood{dusk}\n\nText.\n\n\\mood{night}\n\nMore.\n\n\\mood{noon}');
  assert.equal(r.pages.find((p) => p.slug === 'a').mood, 'dusk');
  assert.match(html, /<p>Text\.<\/p>\n<p><span class="tw-mark" data-mood="night"><\/span>\s*More\.<\/p>/);
  assert.match(diag.errors[0].message, /unknown mood "noon"/);
});

test('a mark with no paragraph after it does not leave an empty one, nor move to the next chapter', () => {
  const { r } = render('\\chapter{A}\n\nText.\n\n\\mood{night}\n\n\\chapter{B}\n\nMore.');
  const [a, b] = ['a', 'b'].map((s) => r.pages.find((p) => p.slug === s).chunks.join('\n'));
  assert.match(a, /<p>Text\.<\/p>\n<span class="tw-mark" data-mood="night"><\/span>$/);
  assert.doesNotMatch(b, /tw-mark/);
});

test('openings, spreads, scene breaks and epigraphs', () => {
  const { r, html, diag } = render('\\chapter{A}\\label{a}\n\\opening{\\includegraphics{images/lamp}}\n\\epigraph{Words}{Someone}\n\n\\spread[A \\emph{caption}, \\ref{a}]{\\includegraphics{images/lamp}}\n\n\\scenebreak\n\nText.', { files: LAMP });
  assert.deepEqual(diag.items, []);
  assert.match(r.pages.find((p) => p.slug === 'a').opening, /media\/images\/lamp\.png/);
  assert.match(html, /<blockquote class="tw-epigraph"><p>Words<\/p><footer>Someone<\/footer><\/blockquote>/);
  assert.match(html, /<figure class="tw-spread">.*<figcaption>A <em>caption<\/em>, <a class="tw-ref"[^>]*>1<\/a><\/figcaption><\/figure>/);
  assert.match(html, /<hr class="tw-break">\n<p>Text\.<\/p>/);
});

test('the landscape of a chapter is always the same, and different from the others', () => {
  assert.equal(scenery('The lamp'), scenery('The lamp'));
  assert.notEqual(scenery('The lamp'), scenery('The sea'));
  assert.doesNotMatch(scenery('The lamp'), /NaN|undefined/);
});

test('book layout: the text between scenes is one column', () => {
  const scene = '<section class="tw-scene" data-side="left">x</section>';
  assert.deepEqual(columns(['<p>a</p>', '<p>b</p>', scene, '<figure class="tw-spread">y</figure>', '<p>c</p>']), [
    '<div class="tw-column"><p>a</p>\n<p>b</p></div>', scene, '<figure class="tw-spread">y</figure>', '<div class="tw-column"><p>c</p></div>',
  ]);
});
