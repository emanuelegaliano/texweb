import { prefersReducedMotion } from './dom.js';

// Movements drawn one frame at a time, instead of with CSS transitions: in Safari, on the pages of a
// book, a transition can stay still for its whole duration and then show only its end, so what
// should move seems to arrive late and in one jump.

const numbers = new WeakMap(); // element -> the numbers it is drawn with now
const moving = new Map(); // element -> { from, to, start, duration, delay, draw }
let frame = 0;

const easeOut = (k) => 1 - (1 - k) ** 3;

function tick(time) {
  for (const [el, m] of moving) {
    m.start ??= time;
    const k = Math.min(1, Math.max(0, (time - m.start - m.delay) / m.duration));
    const now = m.to.map((v, i) => m.from[i] + (v - m.from[i]) * m.ease(k));
    numbers.set(el, now);
    m.draw(now);
    if (k === 1) moving.delete(el);
  }
  frame = moving.size ? requestAnimationFrame(tick) : 0;
}

// Brings el to the numbers `to`, calling draw(numbers) at every frame. It starts from where el is, also
// in the middle of another movement, or from `first` if it never moved. Without `first`, and with
// `jump`, el goes there directly
export function glide(el, to, draw, { duration, delay = 0, ease = easeOut, first, jump = false }) {
  const from = numbers.get(el) ?? first;
  if (!from || jump || prefersReducedMotion()) {
    moving.delete(el);
    numbers.set(el, to);
    draw(to);
    return;
  }
  const goal = moving.get(el)?.to ?? from;
  if (goal.every((v, i) => v === to[i])) return;
  draw(from);
  moving.set(el, { from, to, draw, duration, delay, ease, start: null });
  frame ||= requestAnimationFrame(tick);
}

export const linear = (k) => k;
