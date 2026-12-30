# The dialect

texweb is not a TeX engine. It knows an explicit list of commands and environments, the ones used when writing notes. Anything it does not know is an **error with file and line**, never something that silently disappears:

```
chapters/cnn.tex:412  unknown command \hspce (did you mean \hspace?)
```

Run `texweb check` on an existing project to see what is missing before you start.

## Supported

| | |
|---|---|
| structure | `\part`, `\chapter`, `\section`, `\subsection`, `\subsubsection`, `\paragraph`, `\subparagraph` (also starred), `\appendix`, `\input`, `\include` |
| text | `\textbf`, `\emph`, `\textit`, `\texttt`, `\textsf`, `\textsc`, `\textrm`, `\underline`, `\textcolor` (also with xcolor mixes such as `Accent!20!white`), `\colorbox`, `\fcolorbox`, `\lettrine` (drop cap), `\mbox`, `\makebox`, `\resizebox` (the content; around a `tikzpicture` the whole content is compiled as one figure), `\footnote`, `\url`, `\href`, `\\`, accents (`\'e`), quotes (` `` '' `), dashes (`--`, `---`), `~`, `\LaTeX`, `\ldots` and the common symbols |
| groups | `{\bfseries ...}`, `{\itshape ...}`, `{\em ...}`, `{\ttfamily ...}`, `{\color{...} ...}` |
| references | `\label`, `\ref`, `\eqref`, `\pageref`, `\autoref`, `\cref`, `\Cref` |
| citations | `\cite`, `\parencite`, `\textcite`, `\citetitle`, `\citeauthor` (with pre- and post-notes), `\printbibliography` |
| math | `$...$`, `\(...\)`, `\[...\]`, `$$...$$`, `equation`, `align`, `gather`, `multline`, `flalign`, `eqnarray` (starred or not), `\nonumber`, `\notag` |
| lists | `itemize`, `enumerate` (also with `\alph`, `\Alph`, `\roman`, `\Roman` labels), `description`, `\item[...]` |
| floats | `figure`, `table`, `algorithm` (also starred), `\caption` |
| images | `\includegraphics` with `width`, `height` and `scale` (`0.5\textwidth`, `4cm`, `16mm`, ...); PNG, JPG, SVG and PDF |
| figures | `tikzpicture`, compiled by LaTeX; `widget` |
| stories | `\model`, `\video`, `\embed`, `scene`, `\cue`, `\mood`, `\opening`, `\spread`, `\scenebreak`, `\epigraph`, see [stories](stories.md) |
| tables | `tabular`, `tabular*`, `booktabs` rules, `\hline`, `\multicolumn`, column alignment |
| boxes | `tcolorbox`/`amsthm`-style environments, see [configuration](configuration.md#boxes) |
| algorithms | `algorithmic` from `algpseudocode`: `\State`, `\If`, `\ElsIf`, `\Else`, `\For`, `\ForAll`, `\While`, `\Repeat`/`\Until`, `\Loop`, `\Function`, `\Procedure`, `\Require`, `\Ensure`, `\Return`, `\Comment`, `\Call` |
| code | `lstlisting`, `verbatim`, `minted`, `\verb` (colored with the [`highlight`](configuration.md#code-highlighting) option) |
| other | `quote`, `quotation`, `center`, `flushleft`, `flushright`, `minipage` |
| skipped | `titlepage`, `comment` |
| ignored | PDF layout commands: `\centering`, `\noindent`, `\vspace`, `\hspace`, `\small`, `\large`, `\fontfamily`, `\clearpage`, `\newpage`, `\raggedbottom`, `\enlargethispage`, `\setlength`, `\setcounter`, `\maketitle`, `\tableofcontents`, `\listof...` (also lists made with tocloft's `\newlistof`), `\frontmatter`, `\mainmatter`, `\backmatter`, `\title`/`\author`/`\date` in the body, `\qedhere` in formulas, ... |

## Footnotes

`\footnote` is shown as a **sidenote** in the right margin, next to the line that cites it, from 860px up: on pages with notes the text column leaves room for them, and on medium screens notes get narrower. On narrower screens (phones) tapping the note number opens the note right under its line. Without JavaScript the notes are listed at the end of the page.

A **reference** (`\ref`, `\eqref`, ...) to a figure, a table, an algorithm, a box or a formula of the same page has a preview: with the pointer on it, a card in the right margin shows what it refers to. A click goes to the place in the text, as for any link, and the back button of the browser returns to the line. A widget is shown there with its PDF figure. References to sections and to other pages have no preview, and there is none below 860px, on touch screens and in the book layout.

## Numbering

Numbering follows the `book` class: parts with Roman numerals (shown as headings in the home index and in the sidebar, with their chapters grouped under them; `\backmatter` closes the last part), chapters, sections down to `\subsubsection`; figures, tables, algorithms, equations and numbered boxes within the chapter (`3.4`); appendix chapters with letters. A `\label` refers to the last numbered thing before it, as in LaTeX; inside a figure it always refers to the figure.

The number of an equation sits at the right edge, as in the PDF. When a formula leaves too little room for it, the formula moves left, as LaTeX does; on a screen narrower than the formula and its number (phones), the two scroll together instead of overlapping.

## Preamble macros

Macros defined with `\newcommand` (with or without arguments, with a default for the first one) are expanded in the text, and passed to KaTeX for formulas. Files loaded in the preamble with `\input` are read too. Macros defined with `\def` or `\NewDocumentCommand` are not expanded: inside TikZ figures they work anyway, because LaTeX compiles them.

## Adding a command

1. Declare its argument signature in `src/dialect.js` (`MACRO_SIGNATURES` or `ENV_SIGNATURES`), in xparse notation: `m` mandatory, `o` optional, `s` star.
2. Render it in `src/render.js`: commands in `macroHandlers`, environments in `environment()`. If it only affects the PDF layout, add it to `IGNORED_MACROS` instead.
3. Add a test in `test/texweb.test.js`.
