// The code board: any file of the project on screen, with a spotlight on the lines being explained.
//
//  ┌ files shown ───┬ code ────────────────────────────────┐
//  │ ▶ src/board.ts │   11   dimmed line                   │
//  │   src/diff.ts  │ ▶ 12   the lines under the spotlight │
//  │                │ ▶ 13   stay bright                   │
//  └────────────────┴──────────────────────────────────────┘
//
// It borrows the diff pane's windows, vim keys, search and mouse. The file list keeps
// everything shown so far, each with its own spotlight, so the human can look back.
// It also shows drawings: text written for a lesson (formulas, boxes and arrows).

import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { DiffView, clean, type ContextLine, type FileDiff, type Row } from './diff.ts';

const run = promisify(execFile);
const ESC = '\x1b[';
const reset = `${ESC}0m`, dim = `${ESC}2m`, bold = `${ESC}1m`, inv = `${ESC}7m`;
const SPOT_BG = `${ESC}48;2;58;48;20m`, CURSOR_BG = `${ESC}48;2;55;55;85m`;
const MAX_BYTES = 2 << 20;

/** What to put under the spotlight: a line range, or the line containing some text. */
export interface Spot { from?: number; to?: number; search?: string }
export interface Shown { path: string; from?: number; to?: number; total: number }
/** A drawing written for the lesson (formulas, boxes, arrows), of which the first `reveal` lines show. */
export type Sketch = Spot & { title: string; lines: string[]; reveal?: number };

/** Marks a drawing in the file list, apart from the project's files. */
const SKETCH = '~ ';
export const SKETCH_WIDTH = 70;
const SKETCH_HEIGHT = 60;
/** Characters that don't take exactly one cell (wide, combining, control): they would break the alignment. */
const UNEVEN = /[\p{Cc}\p{M}\p{Cf}\p{Emoji_Presentation}ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{10000}-\u{10ffff}]/u;

/** Find the lines a spot points at among `rows`. */
function resolveSpot(rows: Row[], spot: Spot, name: string): { from?: number; to?: number } {
  const total = rows.length;
  let { from, to } = spot;
  if (from === undefined && spot.search) {
    const i = rows.findIndex((r) => r.text.includes(spot.search!));
    if (i < 0) throw new Error(`"${spot.search}" is not in ${name}`);
    from = i + 1;
    to = Math.max(from, to ?? from);
  }
  from ??= to;
  if (from === undefined) return {};
  if (from > total) throw new Error(`${name} has only ${total} lines`);
  return { from, to: Math.min(total, Math.max(from, to ?? from)) };
}

const toRows = (lines: string[]): Row[] => lines.map((text, i) => ({ k: 'ctx', text, old: i + 1, new: i + 1 }));

const isInside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/**
 * Turn a path, or part of one, into a file of the project. In a git repository only files git
 * doesn't ignore qualify, so secrets such as .env stay off the screen.
 */
export async function findFile(cwd: string, query: string): Promise<string> {
  const wanted = query.replace(/^\.\//, '');
  const listed = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd, maxBuffer: 64 << 20 })
    .then((r) => r.stdout.split('\0').filter(Boolean), () => null);

  if (!listed) {
    // not a git repository: take the path as written, hidden files excepted
    const path = relative(cwd, resolve(cwd, wanted));
    if (path.split(sep).some((part) => part.startsWith('.'))) throw new Error(`"${query}" is hidden or outside the project`);
    return path;
  }

  if (listed.includes(wanted)) return wanted;
  const endings = listed.filter((p) => p.endsWith(`/${wanted}`));
  const matches = endings.length ? endings : listed.filter((p) => p.includes(wanted));
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new Error(`no project file matches "${query}" (ignored files can't be shown)`);
  throw new Error(`"${query}" matches ${matches.length} files: ${matches.slice(0, 8).join(', ')}`);
}

/** The lines of a project file, as rows the pane can draw. */
async function readRows(cwd: string, path: string): Promise<Row[]> {
  const full = await realpath(join(cwd, path));
  if (!isInside(await realpath(cwd), full)) throw new Error(`${path} points outside the project`);
  const info = await stat(full);
  if (!info.isFile()) throw new Error(`${path} is not a file`);
  if (info.size > MAX_BYTES) throw new Error(`${path} is too large to show`);
  const text = await readFile(full, 'utf8');
  if (text.includes('\0')) throw new Error(`${path} is a binary file`);
  return toRows(text.replace(/\n$/, '').split('\n').map((line) => line.replace(/\r$/, '')));
}

export class CodeBoard extends DiffView {
  /** one line saying what to look at, shown above the code */
  caption = '';
  private spots = new Map<string, { from: number; to: number }>();
  /** scroll to the spotlight at the next render, when the pane's height is known */
  private reframe = false;

  /** Resolve a request to a file and a line range, without touching the screen. Throws if it can't be shown. */
  async locate(query: string, spot: Spot = {}): Promise<Shown & { rows: Row[] }> {
    const path = await findFile(this.cwd, query);
    const rows = await readRows(this.cwd, path);
    return { path, rows, ...resolveSpot(rows, spot, path), total: rows.length };
  }

  /** Check a drawing and its spot, without touching the screen. The spot can only point at revealed lines. */
  locateSketch({ title, lines, reveal, ...spot }: Sketch): Shown & { rows: Row[] } {
    const fail = (why: string) => { throw new Error(`drawing "${title}": ${why}`); };
    if (!lines.length) fail('it has no lines');
    if (lines.length > SKETCH_HEIGHT) fail(`${lines.length} lines, the limit is ${SKETCH_HEIGHT}`);
    for (const [i, line] of lines.entries()) {
      if (line.includes('\n')) fail(`line ${i + 1} holds a line break, send one string per line`);
      const odd = UNEVEN.exec(line);
      if (odd) fail(`line ${i + 1} has a character that is not one cell wide (U+${odd[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
      if (line.length > SKETCH_WIDTH) fail(`line ${i + 1} is ${line.length} columns, the limit is ${SKETCH_WIDTH}`);
    }
    const rows = toRows(lines.slice(0, reveal));
    const path = SKETCH + title;
    return { path, rows, ...resolveSpot(rows, spot, path), total: lines.length };
  }

  /** Open a file on the board. Throws, leaving the board as it was, if it can't be shown. */
  async show(query: string, spot: Spot = {}, caption = ''): Promise<Shown> {
    return this.put(await this.locate(query, spot), caption);
  }

  /** Open a drawing on the board, like a file. */
  showSketch(sketch: Sketch, caption = ''): Shown {
    return this.put(this.locateSketch(sketch), caption);
  }

  private put({ path, rows, from, to, total }: Shown & { rows: Row[] }, caption: string): Shown {
    if (from) this.spots.set(path, { from, to: to! });
    else this.spots.delete(path);

    const file: FileDiff = { path, status: '·', add: 0, del: 0, rows };
    const known = this.files.findIndex((f) => f.path === path);
    if (known >= 0) this.files[known] = file;
    else this.files.push(file);
    this.file = known >= 0 ? known : this.files.length - 1;

    this.caption = caption;
    this.cur = from ? from - 1 : 0;
    this.scroll = 0;
    this.col = 0;
    this.reframe = true;
    this.error = '';
    this.open = true;
    return { path, from, to, total };
  }

  /** Re-read the files on the board: they may have been edited since they were shown. */
  override async refresh(): Promise<void> {
    await Promise.all(this.files.filter((f) => !f.path.startsWith(SKETCH)).map(async (f) => {
      // a file that vanished keeps its last known content
      f.rows = await readRows(this.cwd, f.path).catch(() => f.rows);
    }));
    this.clamp();
  }

  override summary(): string {
    return this.files.length ? `On the board: ${this.files.map((f) => f.path).join(', ')}` : 'The board is empty.';
  }

  override render(w: number, h: number, accent: string): string[] {
    this.lastH = h;
    if (this.reframe) this.frame();
    return super.render(w, h, accent);
  }

  /** Center the spotlight; if it is taller than the pane, start just above its first line. */
  private frame() {
    this.reframe = false;
    const spot = this.current && this.spots.get(this.current.path);
    if (!spot) return;
    const height = spot.to - spot.from + 1;
    const margin = Math.max(Math.min(2, this.view - 1), Math.floor((this.view - height) / 2));
    this.scroll = spot.from - 1 - margin;
    this.clamp();
  }

  // ── how it differs from the diff on screen ───────────────────────────────

  protected override titleRow(accent: string): string {
    const kind = this.current?.path.startsWith(SKETCH) ? 'BOARD' : 'CODE';
    return ` ${bold}${accent}${kind}${reset}  ${bold}${clean(this.caption)}${reset}`;
  }

  protected override keyHint(): string {
    return this.pane === 'prompt' ? 'ctrl+w hkl scroll · pgup/pgdn · /board close'
      : 'j k scroll · gg G · / n N search · ]f [f file · esc prompt · q close';
  }

  protected override fileStat(f: FileDiff): string { return String(f.rows.length); }

  protected override fileLabel(f: FileDiff): string {
    const spot = this.spots.get(f.path);
    if (!spot) return `${f.rows.length} lines`;
    const range = spot.from === spot.to ? `line ${spot.from}` : `lines ${spot.from}-${spot.to}`;
    return `${range} of ${f.rows.length}`;
  }

  protected override gutterWidth(numW: number): number { return numW + 2; }

  protected override contextRow({ path, line, text, pad, numW, here, accent }: ContextLine): string {
    const spot = this.spots.get(path);
    const lit = !!spot && line >= spot.from && line <= spot.to;
    // a drawing has no use for line numbers
    const label = path.startsWith(SKETCH) ? '' : String(line);
    const number = `${lit ? '▶' : ' '} ${label.padStart(numW)}`;
    const gutter = here ? `${accent}${inv}${bold}${number}${reset}` : lit ? `${accent}${bold}${number}${reset}` : `${dim}${number}${reset}`;
    // with a spotlight on, everything outside it steps back
    const style = here ? CURSOR_BG : lit ? `${SPOT_BG}${bold}` : spot ? dim : '';
    return `${gutter} ${style} ${text}${here || lit ? pad : ''}${reset}`;
  }
}
