// Lines of a project file inside a picture. A sentence can light lines by their number in the file.

import { CHAR, FAINT, INK, LIT, PANEL, mono, type Area } from './ink.ts';
import type { State, Thing } from './scene.ts';

type Code = Extract<Thing, { kind: 'code' }>;
export const CODE_WIDTH = 80;
const DIM = '#8a8aa0';

/** The file lines that `lit` points at: "id.12" or "id.12-18". */
function litLines(id: string, lit: string[]): Set<number> {
  const out = new Set<number>();
  for (const ref of lit) {
    const [thing, part] = ref.split('.');
    if (thing !== id || !part) continue;
    const [from, to = from] = part.split('-').map(Number);
    for (let n = from; n <= to; n++) out.add(n);
  }
  return out;
}

/** Drop the indentation all lines share, and cut what is too long. */
export function tidy(lines: string[]): string[] {
  const spaced = lines.map((l) => l.replace(/\t/g, '  ').trimEnd());
  const indent = Math.min(...spaced.filter(Boolean).map((l) => l.length - l.trimStart().length), 200);
  return spaced.map((l) => {
    const chars = [...l.slice(indent)];
    return chars.length > CODE_WIDTH ? `${chars.slice(0, CODE_WIDTH - 1).join('')}…` : chars.join('');
  });
}

export function listing(c: Code, state: State, area: Area, em: number): string {
  const lines = tidy(c.lines ?? []), first = c.first ?? 1;
  const gutter = String(first + lines.length - 1).length + 2;
  // short snippets still get a panel wide enough to read as code
  const columns = gutter + Math.max(24, ...lines.map((l) => [...l].length)) + 1;
  const title = 1.6; // rows taken by the file name
  const size = Math.min(em, (area.w - em) / (columns * CHAR), (area.h - em) / ((lines.length + title) * 1.35));
  const row = size * 1.35, w = columns * CHAR * size, h = (lines.length + title) * row;
  const left = area.x + (area.w - w) / 2, top = area.y + (area.h - h) / 2;
  const whole = state.lit.includes(c.id);
  const lit = litLines(c.id, state.lit);

  const out = [
    `<rect x="${left}" y="${top}" width="${w}" height="${h}" rx="${size * 0.4}" fill="${PANEL}" stroke="${whole ? LIT : FAINT}" stroke-width="${whole ? 5 : 2}"/>`,
    mono(c.file, left + CHAR * size, top + row * 0.7, size * 0.8, DIM),
  ];
  for (const [i, text] of lines.entries()) {
    const number = first + i, on = lit.has(number);
    const y = top + (i + title) * row;
    if (on) out.push(`<rect x="${left}" y="${y - row / 2}" width="${w}" height="${row}" fill="${LIT}" fill-opacity="0.18"/><rect x="${left}" y="${y - row / 2}" width="${size * 0.2}" height="${row}" fill="${LIT}"/>`);
    out.push(mono(String(number).padStart(gutter - 2), left + CHAR * size * 0.5, y, size, on ? LIT : FAINT));
    // with some lines lit, the others step back
    out.push(mono(text, left + gutter * CHAR * size, y, size, on ? LIT : lit.size ? DIM : INK));
  }
  return out.join('');
}
