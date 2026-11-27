// The transcript panel: the agent's words, wrapped to the panel, scrollable and selectable.
// Positions (scroll anchor, selection) point into the logged lines, not into screen rows,
// so they survive new output, trimming and resizes. Copying returns the lines as they were
// logged: no colours, and no line breaks where the panel merely wrapped.
import { cw } from './editor.ts';

/** One printed character, with whatever combines onto it, and the colour codes in force. */
interface Cell { ch: string; w: number; style: string }
/** A wrapped screen row: the cells [start, end) of its line. */
type Span = [start: number, end: number];
interface Line { id: number; cells: Cell[]; width: number; spans: Span[] }
interface Row { line: Line; n: number }
/** A place in the transcript: a line and a cell in it (the cell count = past its end). */
interface Pos { id: number; at: number }
export interface Marked { from: Pos; to: Pos }

const ANSI = /\x1b\[([0-9;?]*)([A-Za-z])/y;
const KEEP = 2000;
const MULTI_CLICK_MS = 400;

function parse(s: string): Cell[] {
  const cells: Cell[] = [];
  let style = '', i = 0;
  s = s.replace(/\t/g, '  ');
  while (i < s.length) {
    ANSI.lastIndex = i;
    const m = ANSI.exec(s);
    if (m) {
      if (m[2] === 'm') style = m[1] === '' || m[1] === '0' ? '' : style + m[0];
      i += m[0].length;
      continue;
    }
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue; // control characters would move the cursor
    const w = cw(cp);
    if (w) cells.push({ ch, w, style });
    else if (cells.length) cells[cells.length - 1].ch += ch;
  }
  return cells;
}

/** Break at the last space that follows a word; a word longer than a row is cut, never dropped. */
function wrapCells(cells: Cell[], width: number): Span[] {
  const spans: Span[] = [];
  let start = 0;
  for (;;) {
    let i = start, cols = 0, space = -1, word = false;
    while (i < cells.length && cols + cells[i].w <= width) {
      if (cells[i].ch !== ' ') word = true;
      else if (word) space = i;
      cols += cells[i].w; i++;
    }
    if (i >= cells.length) { spans.push([start, cells.length]); return spans; }
    if (cells[i].ch === ' ' && word) space = i;
    const end = space >= 0 ? space : Math.max(i, start + 1);
    spans.push([start, end]);
    start = space >= 0 ? space + 1 : end;
    if (start >= cells.length) return spans;
  }
}

const before = (a: Pos, b: Pos) => a.id < b.id || (a.id === b.id && a.at <= b.at);

export class Transcript {
  private lines: Line[] = [];
  private nextId = 0;
  /** the row at the top of the panel while scrolled up; none = follow the newest line */
  private anchor?: { id: number; n: number };
  private width = 80;
  private height = 1;
  /** rows hidden under the bottom edge */
  below = 0;
  /** the selected text, both ends included */
  private marked?: Marked;
  /** the button is held: where the press landed and where the pointer is, in panel cells */
  private held?: { from: Pos; x: number; y: number; moved: boolean };
  private lastClick = { at: 0, x: -1, y: -1, count: 0 };

  push(text: string) {
    for (const l of text.split('\n')) this.lines.push({ id: this.nextId++, cells: parse(l), width: -1, spans: [] });
    if (this.lines.length > KEEP) this.lines.splice(0, this.lines.length - KEEP);
  }

  clear() { this.lines = []; this.anchor = this.marked = this.held = undefined; this.below = 0; }

  /** Back to the newest line. */
  follow() { this.anchor = undefined; this.below = 0; }

  private rows(): Row[] {
    const out: Row[] = [];
    for (const line of this.lines) {
      if (line.width !== this.width) { line.width = this.width; line.spans = wrapCells(line.cells, this.width); }
      for (let n = 0; n < line.spans.length; n++) out.push({ line, n });
    }
    return out;
  }

  /** Index of the row at the top of the panel. */
  private top(rows: Row[]): number {
    const last = Math.max(0, rows.length - this.height);
    const a = this.anchor;
    if (!a) return last;
    const first = rows.findIndex((r) => r.line.id >= a.id);
    if (first < 0) return last;
    const line = rows[first].line;
    return Math.min(last, line.id === a.id ? first + Math.min(a.n, line.spans.length - 1) : first);
  }

  /** Negative goes back in time. */
  scroll(by: number) {
    const rows = this.rows();
    const last = Math.max(0, rows.length - this.height);
    const top = Math.max(0, Math.min(last, this.top(rows) + by));
    this.anchor = top >= last ? undefined : { id: rows[top].line.id, n: rows[top].n };
    this.below = last - top;
  }

  /** Exactly `height` rows, short transcripts sitting at the bottom. */
  render(width: number, height: number): string[] {
    this.width = Math.max(4, width);
    this.height = Math.max(1, height);
    const rows = this.rows();
    const top = this.top(rows);
    this.below = Math.max(0, rows.length - this.height - top);
    if (!this.below) this.anchor = undefined;
    const out = rows.slice(top, top + this.height).map((r) => this.paint(r));
    while (out.length < this.height) out.unshift('');
    return out;
  }

  private paint({ line, n }: Row): string {
    const [start, end] = line.spans[n];
    const m = this.marked;
    const inside = (at: number) => !!m && before(m.from, { id: line.id, at }) && before({ id: line.id, at }, m.to);
    // a blank line inside the selection still shows that it is part of it
    if (!line.cells.length) return inside(0) ? '\x1b[7m \x1b[0m' : '';
    let out = '', last = '';
    for (let i = start; i < end; i++) {
      const code = line.cells[i].style + (inside(i) ? '\x1b[7m' : '');
      if (code !== last) out += `\x1b[0m${code}`;
      out += line.cells[i].ch;
      last = code;
    }
    return `${out}\x1b[0m`;
  }

  // ── selection ──────────────────────────────────────────────────────────
  /** The place under a panel cell; outside the text it snaps to the nearest end. */
  private locate(x: number, y: number): Pos | undefined {
    const rows = this.rows();
    if (!rows.length) return;
    const top = this.top(rows);
    const shown = Math.min(this.height, rows.length - top);
    const k = Math.max(0, Math.min(this.height - 1, y)) - (this.height - shown);
    if (k < 0) return { id: rows[top].line.id, at: 0 };
    const { line, n } = rows[top + k];
    const [start, end] = line.spans[n];
    let at = start, cols = 0;
    while (at < end && cols + line.cells[at].w <= x) cols += line.cells[at++].w;
    return { id: line.id, at };
  }

  /** Button down. A second click in place takes the word, a third the whole line. */
  press(x: number, y: number, now = Date.now()) {
    const c = this.lastClick;
    const again = now - c.at < MULTI_CLICK_MS && c.x === x && c.y === y;
    this.lastClick = { at: now, x, y, count: again ? (c.count % 3) + 1 : 1 };
    this.marked = undefined;
    const p = this.locate(x, y);
    if (!p) return;
    this.held = { from: p, x, y, moved: false };
    if (this.lastClick.count === 1) return;
    const cells = this.lines.find((l) => l.id === p.id)!.cells;
    let a = 0, b = cells.length - 1;
    if (this.lastClick.count === 2) {
      if (!cells[p.at] || cells[p.at].ch === ' ') return;
      a = b = p.at;
      while (a > 0 && cells[a - 1].ch !== ' ') a--;
      while (b + 1 < cells.length && cells[b + 1].ch !== ' ') b++;
    }
    this.marked = { from: { id: p.id, at: a }, to: { id: p.id, at: Math.max(0, b) } };
    this.held = undefined;
  }

  /** Pointer moved with the button held. */
  drag(x: number, y: number) {
    const h = this.held;
    if (!h) return;
    h.moved ||= x !== h.x || y !== h.y;
    h.x = x; h.y = y;
    if (h.moved) this.stretch();
  }

  private stretch() {
    const h = this.held!;
    const p = this.locate(h.x, h.y);
    if (p) this.marked = before(h.from, p) ? { from: h.from, to: p } : { from: p, to: h.from };
  }

  /** Call on every frame: a drag held above or below the panel keeps scrolling. */
  tick() {
    const h = this.held;
    if (!h?.moved || (h.y >= 0 && h.y < this.height)) return;
    this.scroll(h.y < 0 ? -1 : 1);
    this.stretch();
  }

  /** Button up: returns the text just selected, if any. */
  release(): string {
    this.held = undefined;
    return this.selection();
  }

  unselect() { this.marked = this.held = undefined; }

  selection(): string {
    const m = this.marked;
    if (!m) return '';
    return this.lines.filter((l) => l.id >= m.from.id && l.id <= m.to.id).map((l) => {
      const from = l.id === m.from.id ? m.from.at : 0;
      const to = l.id === m.to.id ? m.to.at + 1 : l.cells.length;
      return l.cells.slice(from, to).map((c) => c.ch).join('');
    }).join('\n');
  }
}
