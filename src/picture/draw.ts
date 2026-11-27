// A scene in some state → one SVG picture. The page is laid out here: drawings (plots, boxes and
// arrows, tables, code) take the left, formulas and text are stacked on the right.

import { diagram } from './diagram.ts';
import { INK, LIT, PAPER, formula, plain, type Area } from './ink.ts';
import { listing } from './listing.ts';
import { plot } from './plot.ts';
import { fill, mark, wrap, type Scene, type State, type Thing } from './scene.ts';
import { table } from './table.ts';

type Words = Extract<Thing, { kind: 'formula' | 'text' }>;
type Drawing = Exclude<Thing, Words>;

const isWords = (o: Thing): o is Words => o.kind === 'formula' || o.kind === 'text';

function drawing(o: Drawing, state: State, area: Area, em: number, index: number): string {
  if (o.kind === 'plot') return plot(o, state, area, em, `clip${index}`);
  if (o.kind === 'diagram') return diagram(o, state, area, em);
  if (o.kind === 'table') return table(o, state, area, em);
  return listing(o, state, area, em);
}

/** A long row of boxes needs the whole width. */
const isWide = (o: Drawing) => o.kind === 'diagram' && o.direction !== 'down' && o.nodes.length > 3;

/** Where each drawing goes: side by side when they have the width for it, else stacked. */
export function arrange(count: number, area: Area, sideBySide: boolean): Area[] {
  const across = sideBySide && area.w / area.h / count >= 0.8;
  return Array.from({ length: count }, (_, i) => across
    ? { x: area.x + (area.w / count) * i, y: area.y, w: area.w / count, h: area.h }
    : { x: area.x, y: area.y + (area.h / count) * i, w: area.w, h: area.h / count });
}

export function draw(scene: Scene, state: State, W: number, H: number): string {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${PAPER}"/>`];
  const em = Math.max(10, Math.min(H * 0.055, W * 0.026));
  // hidden things keep their place, so nothing jumps when they appear
  const drawings = scene.objects.filter((o): o is Drawing => !isWords(o));
  const words = scene.objects.filter(isWords);
  // a graph reads fine in half the width, code and boxes want more
  const share = drawings.every((o) => o.kind === 'plot') ? 0.5 : 0.62;
  const split = !drawings.length ? 0 : !words.length ? W : W * share;

  const areas = arrange(drawings.length, { x: 0, y: 0, w: split, h: H }, !words.length && !drawings.some(isWide));
  for (const [i, o] of drawings.entries()) {
    if (!state.hidden.includes(o.id)) out.push(drawing(o, state, areas[i], em, i));
  }

  const slot = H / Math.max(1, words.length), room = W - split - em * 2, middle = split + (W - split) / 2;
  for (const [i, o] of words.entries()) {
    if (state.hidden.includes(o.id)) continue;
    const y = slot * (i + 0.5);
    const color = state.lit.includes(o.id) ? LIT : INK;
    if (o.kind === 'formula') {
      const tex = mark(fill(o.tex, state.vars), (name) => state.lit.includes(`${o.id}.${name}`), LIT);
      out.push(formula(tex, middle, y, em * 1.25, { color, maxW: room, maxH: slot * 0.9, anchor: 'middle', middle: true }));
    } else {
      const rows = wrap(fill(o.text, state.vars), Math.max(12, Math.floor(room / (em * 0.5))));
      const line = Math.min(em * 1.5, (slot * 0.9) / Math.max(1, rows.length));
      rows.forEach((row, r) => out.push(formula(plain(row), middle, y + (r - (rows.length - 1) / 2) * line, line * 0.75, { color, maxW: room, anchor: 'middle', middle: true })));
    }
  }
  out.push('</svg>');
  return out.join('');
}
