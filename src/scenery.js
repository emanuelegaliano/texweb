// The landscape behind the title of a chapter that has no \opening of its own: hills one behind
// the other, drawn from the title, so every chapter has a different one and always the same.
// The colors are CSS variables (--sky-*, --ridge-*): they follow the mood of the page.
// Every range is an element of its own, and so are the blades of the turbines: the browser draws
// each of them once, and then only moves them.

const W = 1600, H = 900;

// a small generator of pseudo-random numbers, seeded with a text
function random(seed) {
  let a = 2166136261;
  for (const ch of seed) a = Math.imul(a ^ ch.codePointAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// the profile of a range of hills: a few waves of different length
function profile(rnd, base, height) {
  const waves = [1.1, 2.3, 4.7, 11].map((f, i) => ({ f: f * (0.8 + rnd() * 0.5), phase: rnd() * 7, a: height / 1.9 ** i }));
  const y = (x) => base - waves.reduce((sum, w) => sum + w.a * Math.sin((x / W) * Math.PI * 2 * w.f + w.phase), 0);
  // no valley below the bottom of the picture: the page starts there
  let lowest = 0;
  for (let x = 0; x <= W; x += 20) lowest = Math.max(lowest, y(x));
  const lift = Math.max(0, lowest - (H - 45));
  return (x) => y(x) - lift;
}

const n = (v) => Math.round(v * 10) / 10;

function ridge(y) {
  const points = [];
  for (let x = -40; x <= W + 40; x += 20) points.push(`${x} ${n(y(x))}`);
  return `<path d="M${points.join('L')}L${W + 40} ${H + 200}L-40 ${H + 200}Z"/>`;
}

// round crowns and slender cypresses, in groups
function trees(rnd, y, size, count) {
  let out = '';
  for (let k = 0; k < count; k++) {
    const x = rnd() * W, group = 1 + Math.floor(rnd() * 5);
    for (let i = 0; i < group; i++) {
      const cx = x + (i - group / 2) * size * (0.7 + rnd() * 0.5), s = size * (0.6 + rnd() * 0.7), foot = y(cx) + 3;
      out += rnd() < 0.4
        ? `<ellipse cx="${n(cx)}" cy="${n(foot - s * 1.2)}" rx="${n(s * 0.26)}" ry="${n(s * 1.3)}"/>`
        : `<path d="M${n(cx - s * 0.05)} ${n(foot)}v${n(-s)}h${n(s * 0.1)}v${n(s)}z"/><circle cx="${n(cx)}" cy="${n(foot - s * 1.15)}" r="${n(s * 0.5)}"/>`;
    }
  }
  return out;
}

// the tower, drawn with the hills, and the blades, which turn on top of it
function turbine(rnd, y, x, size) {
  const foot = y(x) + 4, top = foot - size, blade = size * 0.62;
  const arm = `<path d="M0 0L${n(size * 0.03)} ${n(-blade * 0.25)}L0 ${n(-blade)}L${n(-size * 0.012)} 0z"/>`;
  const first = Math.floor(rnd() * 120), r = Math.ceil(blade);
  return {
    tower: `<path d="M${n(x - size * 0.022)} ${n(foot)}L${n(x - size * 0.01)} ${n(top)}h${n(size * 0.02)}L${n(x + size * 0.022)} ${n(foot)}z"/>`,
    rotor: `<svg class="tw-rotor" viewBox="${-r} ${-r} ${2 * r} ${2 * r}" style="left:${percent(x - r, W)};top:${percent(top - r, H)};width:${percent(2 * r, W)};--turn:${n(14 + rnd() * 10)}s">`
      + `${[0, 120, 240].map((a) => `<g transform="rotate(${a + first})">${arm}</g>`).join('')}</svg>`,
  };
}

const percent = (v, total) => `${Math.round((v / total) * 1e4) / 100}%`;
const drawing = (shapes) => `<svg viewBox="0 0 ${W} ${H}">${shapes}</svg>`;

export function scenery(seed) {
  const rnd = random(seed);
  const layers = [0, 1, 2, 3, 4].map((i) => {
    const y = profile(rnd, 470 + i * 88, 34 + i * 5);
    let shapes = '', rotors = '';
    if (i === 2) {
      const first = 0.52 + rnd() * 0.2;
      for (let k = 0; k < 3; k++) {
        const { tower, rotor } = turbine(rnd, y, W * (first + k * 0.085), 130 - k * 16);
        shapes += tower;
        rotors += rotor;
      }
    }
    if (i >= 1) shapes += trees(rnd, y, 10 + i * 9, 5 + i * 2);
    return `<div class="tw-layer" style="--depth:${n((4 - i) * 0.9) / 10};fill:var(--ridge-${i + 1})">${drawing(shapes + ridge(y))}${rotors}</div>`;
  });
  const sunX = W * (0.6 + rnd() * 0.22), sunY = 250 + rnd() * 90;
  const sun = `<div class="tw-layer" style="--depth:0.42"><i class="tw-sun" style="left:${percent(sunX - 62, W)};top:${percent(sunY - 62, H)};width:${percent(124, W)}"></i></div>`;
  return `<div class="tw-scenery" aria-hidden="true">${sun}${layers.join('')}</div>`;
}
