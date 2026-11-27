// A table of short entries. A sentence can light a row, or one cell.

import { CHAR, FAINT, HUES, INK, LIT, mono, type Area } from './ink.ts';
import { fill, type State, type Thing } from './scene.ts';

type Table = Extract<Thing, { kind: 'table' }>;

export function table(t: Table, state: State, area: Area, em: number): string {
  const cells = t.rows.map((row) => row.map((cell) => fill(cell, state.vars)));
  // each column as wide as its longest entry, plus a margin
  const widths = cells[0].map((_, col) => Math.max(1, ...cells.map((row) => [...row[col]].length)) + 2);
  const chars = widths.reduce((a, b) => a + b, 0);
  const size = Math.min(em, (area.w - em) / (chars * CHAR), (area.h - em) / (cells.length * 1.8));
  const line = size * 1.8, w = chars * CHAR * size, h = cells.length * line;
  const left = area.x + (area.w - w) / 2, top = area.y + (area.h - h) / 2;
  const head = t.header === false ? 0 : 1;
  const whole = state.lit.includes(t.id);
  const out: string[] = [];

  for (const [r, row] of cells.entries()) {
    const number = r - head + 1; // rows are counted after the header
    const y = top + r * line;
    const rowLit = number > 0 && state.lit.includes(`${t.id}.${number}`);
    if (rowLit) out.push(`<rect x="${left}" y="${y}" width="${w}" height="${line}" fill="${LIT}" fill-opacity="0.18"/>`);
    let x = left;
    for (const [col, cell] of row.entries()) {
      const width = widths[col] * CHAR * size;
      const cellLit = number > 0 && state.lit.includes(`${t.id}.${number}.${col + 1}`);
      if (cellLit) out.push(`<rect x="${x}" y="${y}" width="${width}" height="${line}" fill="${LIT}" fill-opacity="0.2" stroke="${LIT}" stroke-width="4"/>`);
      const color = whole || rowLit || cellLit ? LIT : r < head ? HUES[0] : INK;
      out.push(mono(cell, x + width / 2, y + line / 2, size, color, 'middle'));
      x += width;
    }
  }
  if (head) out.push(`<path d="M${left} ${top + line}H${left + w}" stroke="${whole ? LIT : FAINT}" stroke-width="3"/>`);
  return out.join('');
}
