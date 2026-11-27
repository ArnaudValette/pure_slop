// Boxes and arrows. Claude names what is connected to what; where it all goes is decided here.

import { CHAR, FAINT, HUES, INK, LIT, PANEL, PAPER, mono, type Area } from './ink.ts';
import { fill, type Arrow, type Box, type State, type Thing } from './scene.ts';

type Diagram = Extract<Thing, { kind: 'diagram' }>;
type Point = [number, number];

/**
 * A grid cell [column, row] for every box. Boxes follow their arrows: each one comes a column
 * after the last box pointing at it (arrows closing a loop don't count), and columns are
 * centred on each other. A box with `at` goes where it says.
 */
export function layout(boxes: Box[], arrows: Arrow[], down = false): Map<string, Point> {
  // walk the arrows to find the ones that close a loop
  const loops = new Set<Arrow>(), seen = new Map<string, 'open' | 'done'>();
  const walk = (id: string) => {
    seen.set(id, 'open');
    for (const a of arrows) {
      if (a.from !== id) continue;
      if (seen.get(a.to) === 'open') loops.add(a);
      else if (!seen.has(a.to)) walk(a.to);
    }
    seen.set(id, 'done');
  };
  for (const b of boxes) if (!seen.has(b.id)) walk(b.id);

  const rank = new Map(boxes.map((b) => [b.id, 0]));
  for (let pass = 0; pass < boxes.length; pass++) {
    for (const a of arrows) if (!loops.has(a)) rank.set(a.to, Math.max(rank.get(a.to)!, rank.get(a.from)! + 1));
  }

  const columns = new Map<number, string[]>();
  for (const b of boxes) if (!b.at) columns.set(rank.get(b.id)!, [...(columns.get(rank.get(b.id)!) ?? []), b.id]);
  const tallest = Math.max(1, ...[...columns.values()].map((c) => c.length));
  const cells = new Map<string, Point>();
  for (const [column, ids] of columns) {
    ids.forEach((id, i) => {
      const row = i + (tallest - ids.length) / 2;
      cells.set(id, down ? [row, column] : [column, row]);
    });
  }
  for (const b of boxes) if (b.at) cells.set(b.id, b.at);
  return cells;
}

interface Placed { cx: number; cy: number; w: number; h: number; rows: string[] }

const along = (a: Point, c: Point, b: Point, t: number): Point =>
  [0, 1].map((i) => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * c[i] + t ** 2 * b[i]) as Point;

/** Where the line from a point inside a box towards `to` leaves the box. */
function edge({ cx, cy, w, h }: Placed, [x, y]: Point, [tx, ty]: Point): Point {
  const dx = tx - x || 1e-9, dy = ty - y || 1e-9;
  const t = Math.min(1, (cx + Math.sign(dx) * w / 2 - x) / dx, (cy + Math.sign(dy) * h / 2 - y) / dy);
  return [x + dx * t, y + dy * t];
}

const within = ([x, y]: Point, p: Placed, margin: number) => Math.abs(x - p.cx) < p.w / 2 + margin && Math.abs(y - p.cy) < p.h / 2 + margin;

export function diagram(d: Diagram, state: State, area: Area, em: number): string {
  const arrows = d.arrows ?? [];
  const cells = layout(d.nodes, arrows, d.direction === 'down');
  const rows = new Map(d.nodes.map((n) => [n.id, fill(n.label, state.vars).split('\n')]));
  const longest = Math.max(1, ...[...rows.values()].flat().map((r) => [...r].length));
  const deepest = Math.max(...[...rows.values()].map((r) => r.length));

  const all = [...cells.values()];
  const min = [0, 1].map((i) => Math.min(...all.map((c) => c[i])));
  const span = [0, 1].map((i) => Math.max(...all.map((c) => c[i])) - min[i] + 1);
  const inner = { x: area.x + em / 2, y: area.y + em / 2, w: area.w - em, h: area.h - em };
  // a lone row or column must not stretch its arrows across the whole picture
  const cw = Math.min(inner.w / span[0], em * 22), ch = Math.min(inner.h / span[1], em * 8);
  const ox = inner.x + (inner.w - cw * span[0]) / 2, oy = inner.y + (inner.h - ch * span[1]) / 2;
  // between two columns there must be room for an arrow, and for what is written on it
  const written = Math.max(0, ...arrows.map((a) => [...fill(a.label ?? '', state.vars)].length));
  const gap = d.direction === 'down' ? 1.5 : Math.max(2.5, written * CHAR * 0.8 + 2);
  const size = Math.min(em, cw / (longest * CHAR + 1.2 + gap), (ch * 0.55) / (deepest * 1.3 + 0.7));

  const placed = new Map<string, Placed>(d.nodes.map((n) => {
    const [col, row] = cells.get(n.id)!, text = rows.get(n.id)!;
    return [n.id, {
      cx: ox + (col - min[0] + 0.5) * cw, cy: oy + (row - min[1] + 0.5) * ch,
      w: (Math.max(...text.map((r) => [...r].length)) * CHAR + 1.2) * size, h: (text.length * 1.3 + 0.7) * size, rows: text,
    }];
  }));

  const whole = state.lit.includes(d.id);
  const lit = (id: string) => whole || state.lit.includes(id);
  const lines: string[] = [], labels: string[] = [];

  for (const arrow of arrows) {
    if ([arrow.id, arrow.from, arrow.to].some((id) => state.hidden.includes(id))) continue;
    const from = placed.get(arrow.from)!, to = placed.get(arrow.to)!;
    const a: Point = [from.cx, from.cy], b: Point = [to.cx, to.cy];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const normal: Point = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
    const others = [...placed.values()].filter((p) => p !== from && p !== to);
    // when another arrow runs back between the same boxes, each keeps to its own side
    const returns = arrows.some((o) => o.from === arrow.to && o.to === arrow.from);
    if (returns) {
      const aside = Math.min(size * 0.8, from.h * 0.3, to.h * 0.3);
      for (const p of [a, b]) { p[0] += normal[0] * aside; p[1] += normal[1] * aside; }
    }
    // straight, unless a box is in the way
    const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const blocked = (via: Point) => Array.from({ length: 39 }, (_, i) => along(a, via, b, (i + 1) / 40)).some((p) => others.some((o) => within(p, o, size / 2)));
    const bend = (by: number): Point => [middle[0] + normal[0] * by, middle[1] + normal[1] * by];
    let c = middle;
    if (blocked(c)) {
      const upright = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]);
      const reach = Math.max(...[...placed.values()].map((p) => (upright ? p.w : p.h)));
      // the clear way that stays on its part of the page, else any clear way
      const ways = [2.4, -2.4, 4, -4].map((k) => bend(reach * k)).filter((via) => !blocked(via));
      const stays = (via: Point) => {
        const [x, y] = along(a, via, b, 0.5);
        return x > area.x + size && x < area.x + area.w - size && y > area.y + size && y < area.y + area.h - size;
      };
      c = ways.find(stays) ?? ways[0] ?? bend(reach * 2.4);
    }

    const start = edge(from, a, c), end = edge(to, b, c);
    const on = lit(arrow.id);
    const color = on ? LIT : FAINT;
    const head = size * (on ? 0.75 : 0.6), angle = Math.atan2(end[1] - c[1], end[0] - c[0]);
    const barb = (side: number) => `${end[0] - head * Math.cos(angle + side)} ${end[1] - head * Math.sin(angle + side)}`;
    // the line stops inside the head, so its square end can't poke out of the tip
    const stop: Point = [end[0] - head * 0.6 * Math.cos(angle), end[1] - head * 0.6 * Math.sin(angle)];
    lines.push(`<path d="M${start[0]} ${start[1]}Q${c[0]} ${c[1]} ${stop[0]} ${stop[1]}" fill="none" stroke="${color}" stroke-width="${on ? 6 : 3}"/>`
      + `<path d="M${end[0]} ${end[1]}L${barb(0.45)}L${barb(-0.45)}Z" fill="${color}"/>`);
    if (!arrow.label) continue;
    const text = fill(arrow.label, state.vars), small = size * 0.8;
    const w = ([...text].length * CHAR + 0.4) * small;
    let [x, y] = along(start, c, end, 0.5);
    // of two opposite arrows, each is labelled on its outer side
    if (returns) { x += normal[0] * (w / 2 + small * 0.3); y += normal[1] * small; }
    labels.push(`<rect x="${x - w / 2}" y="${y - small * 0.7}" width="${w}" height="${small * 1.4}" fill="${PAPER}"/>${mono(text, x, y, small, on ? LIT : INK, 'middle')}`);
  }

  const boxes = d.nodes.filter((n) => !state.hidden.includes(n.id)).map((n) => {
    const p = placed.get(n.id)!, on = lit(n.id);
    const text = p.rows.map((r, i) => mono(r, p.cx, p.cy + (i - (p.rows.length - 1) / 2) * size * 1.3, size, on ? LIT : INK, 'middle'));
    return `<rect x="${p.cx - p.w / 2}" y="${p.cy - p.h / 2}" width="${p.w}" height="${p.h}" rx="${size * 0.35}" fill="${on ? '#3a3014' : PANEL}" stroke="${on ? LIT : HUES[0]}" stroke-width="${on ? 6 : 2}"/>${text.join('')}`;
  });
  return lines.join('') + boxes.join('') + labels.join('');
}
