// A graph: axes, curves, and rectangles under a curve.

import { compile } from './expr.ts';
import { FAINT, FILLS, HUES, LIT, formula, type Area } from './ink.ts';
import { fill, type State, type Thing } from './scene.ts';

const MAX_BARS = 1000;
type Plot = Extract<Thing, { kind: 'plot' }>;

export function plot(p: Plot, state: State, area: Area, em: number, clip: string): string {
  const [x0, x1] = p.x, [y0, y1] = p.y;
  const left = area.x + em * 2, top = area.y + em, w = area.w - em * 5, h = area.h - em * 3;
  const px = (x: number) => left + ((x - x0) / (x1 - x0)) * w;
  const py = (y: number) => top + h - ((y - y0) / (y1 - y0)) * h;
  const base = Math.max(y0, Math.min(y1, 0)); // where the x axis sits, and what the bars stand on
  const upright = Math.max(x0, Math.min(x1, 0));
  const vars = state.vars, names = Object.keys(vars);
  const lit = (ref: string) => state.lit.includes(ref) || state.lit.includes(p.id);
  const visible = (id: string) => !state.hidden.includes(id);
  const out = [`<clipPath id="${clip}"><rect x="${left}" y="${top}" width="${w}" height="${h}"/></clipPath>`];
  const marks: string[] = [];

  for (const [i, b] of (p.bars ?? []).entries()) {
    if (!visible(b.id)) continue;
    const n = Math.max(0, Math.min(MAX_BARS, Math.round(compile(b.n, names)(vars))));
    const a = compile(b.from, names)(vars), z = compile(b.to, names)(vars);
    const f = compile(b.f, [...names, 'x']);
    const step = (z - a) / n, shift = b.sample === 'left' ? 0 : b.sample === 'mid' ? 0.5 : 1;
    for (let k = 0; k < n; k++) {
      const y = f({ ...vars, x: a + (k + shift) * step });
      if (!Number.isFinite(y)) continue;
      const one = state.lit.includes(`${b.id}.${k + 1}`);
      const color = one ? LIT : FILLS[i % FILLS.length];
      out.push(`<rect clip-path="url(#${clip})" x="${px(a + k * step)}" y="${py(Math.max(y, base))}" width="${Math.abs(px(a + step) - px(a))}" height="${Math.abs(py(y) - py(base))}" fill="${color}" fill-opacity="${one ? 0.75 : lit(b.id) ? 0.6 : 0.35}" stroke="${color}" stroke-width="${n > 40 ? 1 : 2}"/>`);
    }
  }

  out.push(`<path d="M${px(upright)} ${top}V${top + h}M${left} ${py(base)}H${left + w}" fill="none" stroke="${FAINT}" stroke-width="2"/>`);
  const label = (v: number) => String(Math.round(v * 100) / 100);
  for (const v of [x0, x1]) marks.push(formula(label(v), px(v), py(base) + em, em * 0.8, { anchor: 'middle' }));
  for (const v of [y0, y1]) if (v !== base) marks.push(formula(label(v), px(upright) - em * 0.3, py(v), em * 0.8, { anchor: 'end', middle: true }));

  for (const [i, c] of (p.curves ?? []).entries()) {
    if (!visible(c.id)) continue;
    const f = compile(c.f, [...names, 'x']);
    const color = state.lit.includes(c.id) ? LIT : HUES[i % HUES.length];
    let path = '', down = false, end: [number, number] | undefined;
    for (let s = 0; s <= 300; s++) {
      const x = x0 + ((x1 - x0) * s) / 300, y = f({ ...vars, x });
      // far outside the plot counts as a break: no line across an asymptote
      if (!Number.isFinite(y) || Math.abs(y - y0) > (y1 - y0) * 20) { down = false; continue; }
      path += `${down ? 'L' : 'M'}${px(x).toFixed(1)} ${py(y).toFixed(1)}`;
      down = true;
      if (y >= y0 && y <= y1) end = [px(x), py(y)];
    }
    if (path) out.push(`<path clip-path="url(#${clip})" d="${path}" fill="none" stroke="${color}" stroke-width="${lit(c.id) ? 7 : 3}" stroke-linecap="round" stroke-linejoin="round"/>`);
    if (c.label && end) marks.push(formula(fill(c.label, vars), end[0] + em * 0.3, end[1], em, { color, maxW: em * 4, middle: true }));
  }
  return out.join('') + marks.join('');
}
