# Stories

texweb can also publish a story: chapters that open on a landscape, objects that stay beside the text while it scrolls, colors that follow the hour. The sources are still LaTeX, and still make a PDF.

## The book layout

```js
// texweb.config.js
export default { layout: 'book', repository: false };
```

The text is a single column, with the paragraphs of a novel. Everything else on this page works in the default `notes` layout too, except openings and moods; there scenes have two columns only on wide screens.

## 3D models, videos, embedded pages

```latex
\model[poster=images/lamp, angle=30, tilt=10, alt={A green lamp}]{models/lamp.glb}
\video[poster=images/sea]{media/sea.mp4}
\embed[poster=images/map, title={A map}]{https://www.youtube.com/watch?v=...}
```

`poster` is the image printed in the PDF, and shown on the website while the real thing loads (without WebGL, instead of it). Without one, `texweb check` gives a warning.

| command | files | options |
|---|---|---|
| `\model` | `.glb`, `.gltf` | the view (below), `alt`, `spin` (turns by itself until touched), `animate=false` (stops the animations of the file) |
| `\video` | `.mp4`, `.webm`, `.mov` (depends on the browser) | `alt`, `loop`, `ambient` (a silent loop without controls, like a moving picture) |
| `\embed` | an https address | `title`, `ratio=16:9` |

The reader turns a model by dragging it, or with the left and right arrow keys. Its size and units do not matter: it always fits the space it has. In Blender, use *File > Export > glTF 2.0*. Files compressed with Draco are not supported, Meshopt ones are.

`\embed` turns the address of a YouTube or Vimeo video, or of a Sketchfab model, into that of its player. Other pages are used as they are, but many sites do not allow it.

## Scenes

```latex
\begin{scene}[side=right]{\model[poster=images/lamp]{models/lamp.glb}}
The lamp came back on a Tuesday.

\cue{angle=180, zoom=2, at={0,-0.6,1}}
There was a brass plate on its back.
\end{scene}
```

The first argument is the visual: a model, a video, an image, a TikZ figure, a widget. In the book layout the whole column of text moves aside to make room for it, on the side given by `side` (`left` or `right`). On a phone the visual stays above the text.

`\cue` moves the visual when the reader gets to that paragraph. Put it on a line of its own, before the paragraph.

| visual | options of `\cue` |
|---|---|
| model | `angle` (degrees around it: 0 is the front, 180 the back), `tilt` (degrees above the horizon), `zoom` (1 is the whole model), `at={x,y,z}` (the point to look at, from -1 to 1 in each direction: `{0,1,0}` is the top) |
| image, TikZ | `zoom` (from 1), `x` and `y` (the point to look at, in percent from the top left corner) |
| widget | whatever the widget understands, see [`onCue`](widget-guide.md#writing-a-widget) |

What a cue does not say goes back to its default. A cue should show something the text needs: an object that only decorates the page is better left out.

## Moods

`\mood{day}`, `\mood{dusk}` and `\mood{night}` change the colors of the page, and the light on the models, from that point on. Right after `\chapter` it is the mood of the whole chapter. `\begin{scene}[mood=night]{...}` changes it only for the scene. The light and dark theme still work: night is dark in both.

## Openings and the rest

- `\opening{\includegraphics{images/harbour}}`, right after `\chapter`, puts a visual behind the title. Without it texweb draws hills, different for every title.
- `\spread[caption]{visual}`: a visual as wide as the page.
- `\scenebreak`: the pause between two passages.
- `\epigraph{text}{source}`.

In the PDF, scenes print their visual and then their text; cues and moods print nothing. Copy `latex/texweb.sty` next to your `.tex` again if yours is older than these commands.
