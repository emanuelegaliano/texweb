import fs from 'node:fs';
import path from 'node:path';

// Reading the preamble: macros (for KaTeX and for the text), colors, bibliography, metadata.
// The text is read with a small brace scanner: the preamble is full of TikZ and tcolorbox
// code that does not need to be understood, only the definitions must be recognized.

// reads a balanced group starting at src[i] (open = '{' or '['); returns [content, index after]
export function readBalanced(src, i, open = '{', close = '}', { comments = true } = {}) {
  if (src[i] !== open) return null;
  let depth = 0, brace = 0;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === '\\') { j++; continue; }
    if (comments && ch === '%') { const nl = src.indexOf('\n', j); j = nl < 0 ? src.length : nl; continue; }
    if (open === '{') {
      if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) return [src.slice(i + 1, j), j + 1];
    } else if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (brace === 0 && ch === open) depth++;
    else if (brace === 0 && ch === close && --depth === 0) return [src.slice(i + 1, j), j + 1];
  }
  return null;
}

const skipWs = (src, i) => { while (i < src.length && /\s/.test(src[i])) i++; return i; };

// strips comments (but not \%); as in LaTeX, a comment also removes the line break after it
// and the indentation of the next line, so that macro bodies written as {%\n ... %\n} get no spaces
export const stripComments = (s) => s.replace(/(^|[^\\])%[^\n]*(?:\n[ \t]*)?/g, '$1');

// replaces \input{file} and \include{file} with the file's text (comments removed), relative to root,
// so that macros and colors defined in a separate file of the preamble are read too
export function expandInputs(src, root, depth = 0) {
  if (!root || depth > 5) return src;
  return src.replace(/\\(?:input|include)\s*\{([^}]+)\}/g, (all, name) => {
    const base = path.resolve(root, name.trim());
    const file = fs.existsSync(base) && fs.statSync(base).isFile() ? base : `${base}.tex`;
    if (!fs.existsSync(file)) return all;
    return expandInputs(stripComments(fs.readFileSync(file, 'utf8')), root, depth + 1);
  });
}

// root: the project folder, used to follow \input in the preamble
export function readPreamble(mainSrc, { root } = {}) {
  const begin = mainSrc.indexOf('\\begin{document}');
  const raw = begin >= 0 ? mainSrc.slice(0, begin) : '';
  const src = expandInputs(stripComments(raw), root);
  const classLine = (src.match(/\\documentclass(\[[^\]]*\])?\{[^}]*\}/) ?? ['\\documentclass{article}'])[0];

  const macros = {};       // name -> { nargs, default, body }
  const colors = {};       // name -> '#rrggbb'
  const bibFiles = [];
  const meta = {};

  const re = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator|DeclareRobustCommand|definecolor|addbibresource|bibliography|title|author|date)(\*?)/g;
  let m;
  while ((m = re.exec(src))) {
    let i = skipWs(src, re.lastIndex);
    const kind = m[1];
    if (kind === 'definecolor') {
      const name = readBalanced(src, i); if (!name) continue;
      const model = readBalanced(src, skipWs(src, name[1])); if (!model) continue;
      const value = readBalanced(src, skipWs(src, model[1])); if (!value) continue;
      const hex = colorToHex(model[0].trim(), value[0].trim());
      if (hex) colors[name[0].trim()] = hex;
      continue;
    }
    if (kind === 'addbibresource' || kind === 'bibliography') {
      if (src[i] === '[') { const o = readBalanced(src, i, '[', ']'); if (o) i = skipWs(src, o[1]); }
      const f = readBalanced(src, i);
      if (f) for (const part of f[0].split(',')) bibFiles.push(part.trim());
      continue;
    }
    if (kind === 'title' || kind === 'author' || kind === 'date') {
      const g = readBalanced(src, i);
      if (g) meta[kind] = g[0].trim();
      continue;
    }
    // macro name: {\name} or \name
    let name;
    if (src[i] === '{') {
      const g = readBalanced(src, i); if (!g) continue;
      name = g[0].trim().replace(/^\\/, ''); i = skipWs(src, g[1]);
    } else {
      const nm = src.slice(i).match(/^\\([a-zA-Z@]+)/); if (!nm) continue;
      name = nm[1]; i = skipWs(src, i + nm[0].length);
    }
    if (kind === 'DeclareMathOperator') {
      const g = readBalanced(src, i); if (!g) continue;
      macros[name] = { nargs: 0, body: `\\operatorname${m[2]}{${g[0]}}`, mathOnly: true };
      continue;
    }
    let nargs = 0, def;
    if (src[i] === '[') { const g = readBalanced(src, i, '[', ']'); if (g) { nargs = Number(g[0]) || 0; i = skipWs(src, g[1]); } }
    if (src[i] === '[') { const g = readBalanced(src, i, '[', ']'); if (g) { def = g[0]; i = skipWs(src, g[1]); } }
    const body = readBalanced(src, i); if (!body) continue;
    if (kind === 'providecommand' && macros[name]) continue;
    macros[name] = { nargs, default: def, body: body[0] };
  }

  // listings: the language of each \lstdefinestyle and the default of \lstset (for code highlighting)
  const listings = { styles: {}, language: null };
  const lre = /\\(lstdefinestyle|lstset)\s*/g;
  let l;
  while ((l = lre.exec(src))) {
    let i = lre.lastIndex, name = null;
    if (l[1] === 'lstdefinestyle') { const g = readBalanced(src, i); if (!g) continue; name = g[0].trim(); i = skipWs(src, g[1]); }
    const body = readBalanced(src, i); if (!body) continue;
    const lang = body[0].match(/language\s*=\s*\{?(?:\[[^\]]*\])?([A-Za-z+#]+)/)?.[1];
    if (!lang) continue;
    if (name) listings.styles[name] = lang;
    else listings.language = lang;
  }

  // expanded: the preamble with its \input files, so that TikZ figures are recompiled when they change
  return { raw, expanded: src, classLine, macros, colors, bibFiles, meta, listings };
}

function colorToHex(model, value) {
  if (model === 'HTML') return `#${value.toLowerCase()}`;
  if (model === 'RGB') { const [r, g, b] = value.split(',').map(Number); return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`; }
  if (model === 'rgb') { const [r, g, b] = value.split(',').map((x) => Math.round(Number(x) * 255)); return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`; }
  if (model === 'gray') { const v = Math.round(Number(value) * 255).toString(16).padStart(2, '0'); return `#${v}${v}${v}`; }
  return null;
}

// macros for KaTeX: only those that make sense in math (no TikZ, page colors, etc.)
export function katexMacros(macros) {
  const out = {};
  for (const [name, { nargs, body }] of Object.entries(macros)) {
    if (/\\(foreach|node|draw|tikz|pgf|begin\{tikzpicture|newtcolorbox|def\\|edef|makeatletter|fill)/.test(body)) continue;
    out[`\\${name}`] = nargs ? body : body;
  }
  return out;
}
