// The landscape behind the title of a chapter that has no \opening of its own: hills one behind
// the other, drawn from the title, so every chapter has a different one and always the same.
// The colors are CSS variables (--sky-*, --ridge-*): they follow the mood of the page.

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

function turbine(rnd, y, x, size) {
  const foot = y(x) + 4, top = foot - size, blade = size * 0.62;
  const arm = `<path d="M0 0L${n(size * 0.03)} ${n(-blade * 0.25)}L0 ${n(-blade)}L${n(-size * 0.012)} 0z"/>`;
  return `<path d="M${n(x - size * 0.022)} ${n(foot)}L${n(x - size * 0.01)} ${n(top)}h${n(size * 0.02)}L${n(x + size * 0.022)} ${n(foot)}z"/>`
    + `<g transform="translate(${n(x)} ${n(top)})"><g class="tw-rotor" style="--turn:${n(14 + rnd() * 10)}s"><g transform="rotate(${n(rnd() * 120)})">${[0, 120, 240].map((r) => `<g transform="rotate(${r})">${arm}</g>`).join('')}</g></g></g>`;
}

export function scenery(seed) {
  const rnd = random(seed);
  const layers = [0, 1, 2, 3, 4].map((i) => {
    const y = profile(rnd, 470 + i * 88, 34 + i * 5);
    let extra = '';
    if (i === 2) {
      const first = 0.52 + rnd() * 0.2;
      for (let k = 0; k < 3; k++) extra += turbine(rnd, y, W * (first + k * 0.085), 130 - k * 16);
    }
    if (i >= 1) extra += trees(rnd, y, 10 + i * 9, 5 + i * 2);
    return `<g class="tw-layer" style="--depth:${n((4 - i) * 0.09)};fill:var(--ridge-${i + 1})">${extra}${ridge(y)}</g>`;
  });
  const sunX = Math.round(W * (0.6 + rnd() * 0.22)), sunY = Math.round(250 + rnd() * 90);
  return `<svg class="tw-scenery" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice" aria-hidden="true">`
    + '<defs><linearGradient id="tw-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--sky-1)"/><stop offset="0.65" style="stop-color:var(--sky-2)"/></linearGradient></defs>'
    + `<rect width="${W}" height="${H}" fill="url(#tw-sky)"/>`
    + `<g class="tw-layer" style="--depth:0.42;fill:var(--sun)"><circle cx="${sunX}" cy="${sunY}" r="62"/></g>${layers.join('')}</svg>`;
}
