// The options of \model, \video, \embed, \scene and \cue. They are written and checked like the
// parameters of a widget (see widget-params.js), so a typo is an error with file and line.

const angle = (def, min = -360, max = 360) => ({ type: 'number', default: def, min, max });

// where the camera looks at a model from. `at` is a point of the model, from -1 to 1 on each
// axis of its bounding box: {0,1,0} is the middle of its top
const MODEL_VIEW = {
  angle: angle(30),
  tilt: angle(12, -89, 89),
  zoom: { type: 'number', default: 1, min: 0.2, max: 12 },
  at: { type: 'list', default: [0, 0, 0] },
};

// which part of an image fills the scene: x and y are percentages from the top left corner
const IMAGE_VIEW = {
  zoom: { type: 'number', default: 1, min: 1, max: 12 },
  x: { type: 'number', default: 50, min: 0, max: 100 },
  y: { type: 'number', default: 50, min: 0, max: 100 },
};

const POSTER = { type: 'string', default: '' };
const ALT = { type: 'string', default: '' };

export const MODEL = { label: '\\model', params: { ...MODEL_VIEW, poster: POSTER, alt: ALT, spin: { type: 'boolean', default: false }, animate: { type: 'boolean', default: true } } };
export const VIDEO = { label: '\\video', params: { poster: POSTER, alt: ALT, ambient: { type: 'boolean', default: false }, loop: { type: 'boolean', default: false } } };
export const EMBED = { label: '\\embed', params: { poster: POSTER, title: { type: 'string', default: '' }, ratio: { type: 'string', default: '16:9' } } };

export const MOODS = ['day', 'dusk', 'night'];
export const SCENE = { label: 'scene', params: { side: { type: 'enum', values: ['left', 'right'], default: 'right' }, mood: { type: 'enum', values: MOODS } } };

export const CUES = { model: { label: '\\cue', params: MODEL_VIEW }, image: { label: '\\cue', params: IMAGE_VIEW } };

// the page address of a video or a model -> the address of its player, which can be framed
export function embedUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^(www|m)\./, '');
  const youtube = host === 'youtu.be' ? u.pathname.slice(1)
    : host === 'youtube.com' ? u.searchParams.get('v') ?? u.pathname.match(/^\/shorts\/([\w-]+)/)?.[1] : null;
  if (youtube) {
    const start = parseInt(u.searchParams.get('t') ?? '', 10);
    return `https://www.youtube-nocookie.com/embed/${youtube}${start ? `?start=${start}` : ''}`;
  }
  const vimeo = host === 'vimeo.com' && u.pathname.match(/^\/(\d+)/);
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}`;
  const sketchfab = host === 'sketchfab.com' && u.pathname.match(/^\/(?:3d-models|models)\/(?:.*-)?([0-9a-f]{32})$/);
  if (sketchfab) return `https://sketchfab.com/models/${sketchfab[1]}/embed`;
  return u.href;
}
