# Configuration

Configuration is optional: everything texweb needs is read from the main `.tex` file. To change the defaults, add a `texweb.config.js` next to your notes:

```js
export default {
  main: 'DeepLearning.tex',      // otherwise the .tex file containing \documentclass
  title: 'Deep Learning notes',  // otherwise \title from the preamble
  author: 'Emanuele Galiano',    // otherwise \author from the preamble
  lang: 'it',                    // otherwise detected from babel or polyglossia
  repository: 'me/my-notes',     // GitHub repository for "Report an error"; otherwise from the git remote, false to hide it
  pdf: 'build/notes.pdf',        // PDF linked from the top bar; otherwise the main file's PDF (DeepLearning.pdf), false to hide it
  logo: 'images/group.png',      // image(s) on the home page, under the title: a file or a list
  credits: [                     // lines under the author on the home page (role and url optional)
    { role: 'Supervisor', name: 'Prof. Jane Doe', url: 'https://example.org' },
  ],
  layout: 'notes',               // 'book' for a story, see stories.md
  widgets: 'widgets',            // folder of the widgets
  outDir: 'dist',                // output of texweb build
  cacheDir: '.texweb',           // cache and working site
  engine: 'pdflatex',            // for TikZ figures: pdflatex, lualatex or xelatex
  tikzScale: 1.35,               // TikZ figures are scaled by this factor relative to the PDF
  highlight: false,              // syntax highlighting of code listings, see below
  boxes: { /* see below */ },
  theme: { /* see below */ },
  exclude: ['parts/acknowledgements'], // \input files left out of the website (they stay in the PDF)
  katexMacros: { '\\E': '\\mathbb{E}' },
};
```

## Language

The interface of the site (chapter and figure labels, box titles, the player's buttons) follows the language of the notes: texweb reads the main language of `babel` (the last option, as babel does) or `polyglossia`'s `\setdefaultlanguage`. English and Italian are available; any other language falls back to English. Force it with `lang`.

## PDF

When the compiled PDF of the notes exists, the top bar has a **PDF** button that opens it in a new tab. By default it is the main file's PDF, next to it (`DeepLearning.tex` → `DeepLearning.pdf`); choose another file with `pdf`, or hide the button with `pdf: false`. The PDF is copied into the site, so compile it before `texweb build` (in a GitHub Action: `make` before `make web`). In `texweb dev` the copy is updated when the PDF changes.

## Report an error

When the notes live in a GitHub repository, the top bar has a **Report an error** button. It opens a new issue in that repository, already filled in with the page link, the section being read, the source `.tex` file and the text the reader selected before clicking. The repository is read from the `origin` remote in `.git/config` (this also works in GitHub Actions, after `actions/checkout`), or set explicitly with `repository`. Set `repository: false` to hide the button.

## Boxes

Box environments (`tcolorbox`, `amsthm`, ...) are rendered with a title, an optional numbering within the chapter, and a style. These environment names are known out of the box, in English and in Italian:

| kind | environments | numbered | style |
|---|---|---|---|
| definition | `definition`, `definizione` | yes | `accent` |
| theorem | `theorem`, `teorema` | yes | `lemma` |
| lemma | `lemma` | yes | `lemma` |
| corollary | `corollary`, `corollario` | yes | `lemma` |
| proposition | `proposition`, `proposizione` | yes | `lemma` |
| exercise | `exercise`, `esercizio` | yes | `ex` |
| remark | `remark`, `osservazione` | no | `obs` |
| note | `note`, `nota` | no | `obs` |
| example | `example`, `esempio`, `esempiofig` (two columns split at `\tcblower`) | no | `plain` |
| proof | `proof`, `dimostrazione` | no | `proof` |

The title comes from the language (`Definition 3.1 (Loss).` or `Definizione 3.1 (Loss).`). Add or override environments in `boxes`:

```js
boxes: {
  claim: { title: 'Claim', numbered: true, style: 'lemma' },
  sidebar: { title: 'Aside', numbered: false, style: 'plain', split: 'tcblower' },
},
```

Fields: `title`, `numbered`, `style` (`accent`, `obs`, `lemma`, `ex`, `plain`, `proof`), `counter` (share a counter between environments), `split` (a command splitting the box into two columns).

## Colors

The site palette comes from the preamble's `\definecolor` with these names:

| theme color | preamble color | used for |
|---|---|---|
| `accent` | `Accent` | headings, links, definitions |
| `obs` | `ObsColor` | remarks |
| `fig` | `FigColor` | captions |
| `lemma` | `LemmaColor` | theorems and lemmas |
| `ex` | `ExColor` | exercises |

The theme button in the top bar cycles between automatic (the default: the site follows the light or dark mode of the device, also when it changes), light and dark; the choice is remembered by the browser.

If your colors have other names, map them in `theme`, e.g. `theme: { accent: 'MainBlue' }`. Every `\definecolor` is also available to `\textcolor` and to widgets as `--tex-<Name>`.

Dark mode does not use the preamble colors: it has a palette of its own, on a charcoal grey (`#1c1c1c`) with cream text (`#e8d8c9`):

| theme color | dark mode | |
|---|---|---|
| `accent` | `#98b3db` | slate blue |
| `obs` | `#f3701e` | orange |
| `lemma` | `#9dbc8c` | sage |
| `fig` | `#cf9db8` | mauve |
| `ex` | `#b6a996` | taupe |

TikZ figures and images are inverted, and their white background becomes the page grey.

To change the dark palette, list the colors to replace in `theme.dark`; the others keep the values above:

```js
theme: {
  dark: { bg: '#202124', accent: '#8ab4f8', obs: 'ObsDark' },
},
```

A value is a CSS color or the name of a `\definecolor` of the preamble. The colors are `bg`, `surface`, `ink`, `ink-soft`, `rule` (page, boxes and widgets, text, secondary text, borders), `accent`, `accent-soft` (links), `obs`, `fig`, `lemma`, `ex`, and the widget colors `hot`, `blue`, `c1` … `c5`. When `bg` is a hex color, figures follow it: their white background becomes the new background.

## Math

Formulas are rendered by KaTeX. Macros defined in the preamble with `\newcommand` and `\DeclareMathOperator` are passed to KaTeX automatically. Macros defined with `\def` or `\NewDocumentCommand` are not: add them to `katexMacros`.

## Code highlighting

With `highlight: true`, code listings (`lstlisting`, `minted`) are colored on the website as in a code editor: keywords, strings, comments and numbers each get a color of the theme (`accent`, `obs`, `lemma`, `fig`), in light and dark mode. The coloring happens at build time with [highlight.js](https://highlightjs.org), so the pages get no extra JavaScript. The option is off by default, and then listings are shown as plain text, as before.

The language is read from the listing itself: the argument of `minted`, `language=` of `lstlisting`, or its `style=`, resolved through the `\lstdefinestyle` of the preamble (a `\lstset{language=...}` gives the default). Supported languages: Python, bash, C, C++, Java, JavaScript, TypeScript, JSON, LaTeX, R, SQL, HTML/XML, CSS, YAML; a listing in any other language stays plain. The colors of the PDF are those of the `listings` styles in the preamble, which texweb does not read.
