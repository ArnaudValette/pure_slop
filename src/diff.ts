// The diff pane: what actually changed in the working tree, readable inside the club.
//
//  ┌ files ──────────┬ diff ───────────────────────────────┐
//  │ ▶ src/tui.ts +12│ @@ -40,6 +40,9 @@ class TUI             │
//  │   src/diff.ts N │  40   40  unchanged line              │
//  │                 │  41      -removed line                │
//  │                 │       41 +added line                  │
//  └─────────────────┴─────────────────────────────────────┘
//
// Changes = `git diff HEAD` (staged + unstaged) + untracked files shown as new.
//
// Navigation is vim-like. Three windows: files, diff, and the prompt below them (which is "insert mode").
//   ctrl+w h j k l   move between windows       ctrl+w w cycle · ctrl+w q close · esc back to the prompt
//   (works from the prompt too, even with text in it, and opens the pane if it is closed)
//   j k, h l, 0 $    cursor line, side scroll   (counts work: 12j)
//   gg G :42         top, bottom, line number   ctrl+d/u ctrl+f/b ctrl+e/y  H M L  zz zt zb
//   ]c [c  { }       next / previous hunk       ]f [f  next / previous file
//   / n N            search                     i back to the prompt · q close

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Key } from './editor.ts';
import type { Zone } from './mouse.ts';

const run = promisify(execFile);
const ESC = '\x1b[';
const reset = `${ESC}0m`, dim = `${ESC}2m`, bold = `${ESC}1m`, inv = `${ESC}7m`;
const rgb = (r: number, g: number, b: number) => `${ESC}38;2;${r};${g};${b}m`;
const bg = (r: number, g: number, b: number) => `${ESC}48;2;${r};${g};${b}m`;

export type Row =
  | { k: 'hunk'; text: string }
  | { k: 'ctx' | 'add' | 'del'; text: string; old?: number; new?: number }
  | { k: 'meta'; text: string };

export interface FileDiff {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | 'N' | '·'; // N = untracked (new, not added) · = shown on the code board
  add: number;
  del: number;
  rows: Row[];
}

/** Parse unified diff text (git format) into files. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | null = null;
  let o = 0, n = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = / b\/(.*)$/.exec(line);
      f = { path: m?.[1] ?? line.slice(11), status: 'M', add: 0, del: 0, rows: [] };
      files.push(f);
      continue;
    }
    if (!f) continue;
    if (line.startsWith('new file')) { f.status = 'A'; continue; }
    if (line.startsWith('deleted file')) { f.status = 'D'; continue; }
    if (line.startsWith('rename to ')) { f.status = 'R'; f.path = line.slice(10); continue; }
    if (line.startsWith('Binary files')) { f.rows.push({ k: 'meta', text: 'binary file' }); continue; }
    if (/^(index |--- |\+\+\+ |old mode|new mode|similarity|rename from)/.test(line)) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) { o = +h[1]; n = +h[2]; f.rows.push({ k: 'hunk', text: line }); continue; }
    if (line.startsWith('+')) { f.rows.push({ k: 'add', text: line.slice(1), new: n++ }); f.add++; }
    else if (line.startsWith('-')) { f.rows.push({ k: 'del', text: line.slice(1), old: o++ }); f.del++; }
    else if (line.startsWith(' ')) f.rows.push({ k: 'ctx', text: line.slice(1), old: o++, new: n++ });
    else if (line.startsWith('\\')) f.rows.push({ k: 'meta', text: line.slice(2) });
  }
  return files;
}

/** Everything that changed in `cwd` since HEAD, untracked files included. */
export async function loadDiff(cwd: string): Promise<FileDiff[]> {
  const git = (args: string[]) => run('git', args, { cwd, maxBuffer: 64 << 20 }).then((r) => r.stdout, (e) => {
    // `git diff --no-index` exits 1 when files differ: that's a success for us
    if (e?.code === 1 && typeof e.stdout === 'string') return e.stdout as string;
    throw e;
  });
  const hasHead = await git(['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false);
  const tracked = parseDiff(await git(hasHead ? ['diff', 'HEAD', '-M', '--no-color', '--no-ext-diff'] : ['diff', '--cached', '--no-color']));
  const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  const fresh = await Promise.all(untracked.slice(0, 200).map(async (p) => {
    const [f] = parseDiff(await git(['diff', '--no-index', '--no-color', '--', '/dev/null', p]).catch(() => ''));
    return f ? { ...f, path: p, status: 'N' as const } : { path: p, status: 'N' as const, add: 0, del: 0, rows: [{ k: 'meta' as const, text: 'unreadable' }] };
  }));
  return [...tracked, ...fresh].sort((a, b) => a.path.localeCompare(b.path));
}

export type Pane = 'prompt' | 'files' | 'diff';

/** Tabs → spaces; raw control bytes in file content must never reach the terminal. */
export const clean = (s: string) => s.replace(/\t/g, '  ').replace(/[\x00-\x1f\x7f]/g, '·');
const SCROLLOFF = 3;
const HSTEP = 4;

/** Match positions of `q` in `text`. Smartcase: case matters only if the query has a capital. */
function matches(text: string, q: string): number[] {
  if (!q) return [];
  const exact = q !== q.toLowerCase();
  const hay = exact ? text : text.toLowerCase(), needle = exact ? q : q.toLowerCase();
  const at: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) at.push(i);
  return at;
}

const STATUS_COLOR: Record<FileDiff['status'], string> = {
  M: rgb(255, 200, 80), A: rgb(110, 230, 130), N: rgb(110, 230, 130), D: rgb(255, 100, 100), R: rgb(130, 180, 255), '·': rgb(130, 180, 255),
};

/** What it takes to draw one unchanged line. */
export interface ContextLine {
  path: string;
  line: number;
  /** the text, scrolled sideways, with search matches highlighted */
  text: string;
  /** spaces up to the right edge, for lines with a background colour */
  pad: string;
  gutter: string;
  numW: number;
  /** the cursor is on this line */
  here: boolean;
  accent: string;
}

/** View state, vim keys and renderer. Pure strings out; the TUI clips them to the screen. */
export class DiffView {
  open = false;
  files: FileDiff[] = [];
  file = 0; // selected file index
  scroll = 0; // first visible row of the selected file
  cur = 0; // cursor row in the selected file
  col = 0; // horizontal scroll (columns)
  /** which frame has the keyboard */
  pane: Pane = 'prompt';
  loading = false;
  error = '';
  /** a line the DJ is pointing at (new-side line number), highlighted */
  mark: { path: string; line: number } | null = null;
  /** half-typed command: "^W", "g", "z", "[" or "]" */
  pending = '';
  private count = '';
  /** the "/" search or ":" command being typed */
  private cmd: { lead: '/' | ':'; text: string } | null = null;
  private pattern = '';
  private note = '';
  private lastPane: 'files' | 'diff' = 'diff';
  protected lastH = 20;
  protected textW = 60;
  /** first file of the list on screen */
  private listTop = 0;

  protected cwd: string;
  constructor(cwd: string) { this.cwd = cwd; }

  async refresh(): Promise<void> {
    this.loading = true;
    try {
      const keep = this.files[this.file]?.path;
      this.files = await loadDiff(this.cwd);
      this.error = '';
      const i = keep ? this.files.findIndex((f) => f.path === keep) : -1;
      if (i >= 0) this.file = i;
      else { this.file = Math.max(0, Math.min(this.file, this.files.length - 1)); this.top(); }
      this.clamp();
    } catch (e: any) {
      this.error = String(e?.stderr || e?.message || e).trim().split('\n')[0];
    } finally { this.loading = false; }
  }

  get current(): FileDiff | undefined { return this.files[this.file]; }

  /** Closing hands the keyboard back, so a diff reopened by the DJ never steals typing. */
  close() {
    this.open = false;
    this.setPane('prompt');
    this.pending = ''; this.count = ''; this.cmd = null; this.note = '';
  }

  setPane(p: Pane) {
    this.pane = p;
    if (p !== 'prompt') this.lastPane = p;
  }

  /** Select a file by (partial) path; optionally scroll to a line (new side) or the first row containing text. */
  focus(query?: string, at?: { line?: number; search?: string }): FileDiff | undefined {
    if (query) {
      const q = query.replace(/^\.\//, '');
      const i = [this.files.findIndex((f) => f.path === q), this.files.findIndex((f) => f.path.endsWith(q)), this.files.findIndex((f) => f.path.includes(q))].find((x) => x >= 0);
      if (i === undefined) return undefined;
      this.select(i);
    }
    const f = this.current;
    if (!f) return undefined;
    this.mark = null;
    let row = -1;
    if (at?.line) {
      row = f.rows.findIndex((r) => 'new' in r && r.new !== undefined && r.new >= at.line!);
      if (row >= 0) this.mark = { path: f.path, line: at.line };
    } else if (at?.search) {
      row = f.rows.findIndex((r) => r.text.includes(at.search!));
      const r = f.rows[row];
      if (r && 'new' in r && r.new !== undefined) this.mark = { path: f.path, line: r.new };
    }
    if (row >= 0) { this.cur = row; this.scroll = row - SCROLLOFF; this.col = 0; }
    this.clamp();
    return f;
  }

  // ── motions ──────────────────────────────────────────────────────────────

  /** Rows of the selected file visible at once. */
  protected get view() { return Math.max(1, this.lastH - 2); }
  private get off() { return Math.min(SCROLLOFF, Math.floor((this.view - 1) / 2)); }
  private get len() { return this.current?.rows.length ?? 0; }
  private get maxScroll() { return Math.max(0, this.len - this.view); }

  protected clamp() {
    this.cur = Math.max(0, Math.min(this.cur, this.len - 1));
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));
  }

  /** The window follows the cursor. */
  private follow() {
    this.clamp();
    this.scroll = Math.min(this.scroll, this.cur - this.off);
    this.scroll = Math.max(this.scroll, this.cur - this.view + 1 + this.off);
    this.clamp();
  }

  private top() { this.cur = 0; this.scroll = 0; this.col = 0; }

  private select(i: number) {
    const to = Math.max(0, Math.min(i, this.files.length - 1));
    if (to === this.file) return;
    this.file = to;
    this.top(); this.mark = null;
  }

  nextFile(d: number) {
    const n = this.files.length;
    if (n) this.select((((this.file + d) % n) + n) % n);
  }

  /** Jump to the next/previous hunk header; past the last one, on to the next file. */
  nextHunk(d: number) {
    const idx = (this.current?.rows ?? []).map((r, i) => (r.k === 'hunk' ? i : -1)).filter((i) => i >= 0);
    const target = d > 0 ? idx.find((i) => i > this.cur) : idx.reverse().find((i) => i < this.cur);
    if (target !== undefined) { this.cur = target; this.scroll = target - this.off; this.follow(); }
    else if (d > 0) this.nextFile(1);
  }

  /** Move the cursor: through the file list or through the rows, whichever has focus. */
  private move(n: number) {
    if (this.pane === 'files') this.select(this.file + n);
    else { this.cur += n; this.follow(); }
  }

  /** Cursor and window move together (paging). */
  scrollBy(n: number) { this.cur += n; this.scroll += n; this.follow(); }
  page(d: number) { this.scrollBy(d * Math.max(1, this.view - 1)); }

  /** ctrl+e / ctrl+y: the window moves, the cursor only when it would fall off. */
  private scrollWindow(n: number) {
    this.scroll += n; this.clamp();
    const lo = this.scroll === 0 ? 0 : this.scroll + this.off;
    const hi = this.scroll === this.maxScroll ? this.len - 1 : this.scroll + this.view - 1 - this.off;
    this.cur = Math.max(lo, Math.min(this.cur, hi));
  }

  /** gg / G / :n. With a number: that line of the new file (nearest shown one). */
  private goto(line: number | undefined, end: 'first' | 'last') {
    if (this.pane === 'files') return this.select(line ? line - 1 : end === 'first' ? 0 : this.files.length - 1);
    if (line === undefined) this.cur = end === 'first' ? 0 : this.len - 1;
    else {
      const row = this.current?.rows.findIndex((r) => 'new' in r && r.new !== undefined && r.new >= line) ?? -1;
      this.cur = row >= 0 ? row : this.len - 1;
      this.scroll = this.cur - Math.floor(this.view / 2);
    }
    this.follow();
  }

  private search(d: 1 | -1, times = 1) {
    const q = this.pattern;
    if (!q) { this.note = 'no previous search'; return; }
    const inFiles = this.pane === 'files';
    const texts = inFiles ? this.files.map((f) => f.path) : (this.current?.rows ?? []).map((r) => clean(r.text));
    const n = texts.length;
    for (let t = 0; t < times; t++) {
      const from = inFiles ? this.file : this.cur;
      let found = -1;
      for (let s = 1; s <= n && found < 0; s++) {
        const i = (((from + d * s) % n) + n) % n;
        if (matches(texts[i], q).length) found = i;
      }
      if (found < 0) { this.note = `pattern not found: ${q}`; return; }
      if (inFiles) this.select(found);
      else {
        this.cur = found; this.follow();
        const at = matches(texts[found], q)[0];
        if (at < this.col || at + q.length > this.col + this.textW) this.col = Math.max(0, at - Math.floor(this.textW / 3));
      }
    }
  }

  // ── keys ─────────────────────────────────────────────────────────────────

  /** One key while a frame is focused, or the key that follows ctrl+w. */
  key(k: Key) {
    this.note = '';
    if (this.cmd) return this.cmdKey(k);
    const ch = k.t === 'char' ? k.s : '';
    if (k.t === 'esc') {
      // first cancel a half-typed command, otherwise hand the keyboard back to the prompt
      if (!this.pending && !this.count) this.setPane('prompt');
      this.pending = ''; this.count = '';
      return;
    }
    if (this.pending) {
      const p = this.pending;
      this.pending = '';
      const n = this.takeCount();
      if (p === '^W') return this.windowKey(k);
      if (p === 'g' && ch === 'g') return this.goto(n, 'first');
      if (p === 'z') {
        const at = ({ z: Math.floor(this.view / 2), t: this.off, b: this.view - 1 - this.off } as Record<string, number>)[ch];
        if (at !== undefined) { this.scroll = this.cur - at; this.clamp(); }
        return;
      }
      if ((p === '[' || p === ']') && (ch === 'c' || ch === 'f')) {
        for (let i = 0; i < (n ?? 1); i++) (ch === 'c' ? this.nextHunk : this.nextFile).call(this, p === ']' ? 1 : -1);
      }
      return;
    }
    if (/^[0-9]$/.test(ch) && (ch !== '0' || this.count)) { this.count = (this.count + ch).slice(0, 6); return; }
    if (['g', 'z', '[', ']'].includes(ch)) { this.pending = ch; return; }
    if (k.t === 'ctrl' && k.c === 'w') { this.pending = '^W'; return; }

    const n = this.takeCount(), times = n ?? 1;
    const half = n ?? Math.max(1, Math.floor(this.view / 2));
    if (k.t === 'ctrl') {
      if (k.c === 'd') this.scrollBy(half);
      else if (k.c === 'u') this.scrollBy(-half);
      else if (k.c === 'f') this.page(times);
      else if (k.c === 'b') this.page(-times);
      else if (k.c === 'e') this.scrollWindow(times);
      else if (k.c === 'y') this.scrollWindow(-times);
      return;
    }
    const name = ch || ({ up: 'k', down: 'j', left: 'h', right: 'l', home: '0', end: '$' } as Record<string, string>)[k.t] || '';
    if (k.t === 'pageUp') this.page(-times);
    else if (k.t === 'pageDown') this.page(times);
    else if (k.t === 'enter') { if (this.pane === 'files') this.setPane('diff'); else this.move(times); }
    else if (name === 'j') this.move(times);
    else if (name === 'k') this.move(-times);
    else if (name === 'l') { if (this.pane === 'files') this.setPane('diff'); else this.col += HSTEP * times; }
    else if (name === 'h') this.col = Math.max(0, this.col - HSTEP * times);
    else if (name === '0' || name === '^') this.col = 0;
    else if (name === '$') this.col = Math.max(0, clean(this.current?.rows[this.cur]?.text ?? '').length - this.textW);
    else if (name === 'G') this.goto(n, 'last');
    else if (name === 'H' || name === 'M' || name === 'L') {
      const last = Math.min(this.len, this.scroll + this.view) - 1;
      this.cur = name === 'H' ? this.scroll : name === 'L' ? last : Math.floor((this.scroll + last) / 2);
      this.follow();
    }
    else if (name === '{') for (let i = 0; i < times; i++) this.nextHunk(-1);
    else if (name === '}') for (let i = 0; i < times; i++) this.nextHunk(1);
    else if (name === '/' || name === ':') this.cmd = { lead: name, text: '' };
    else if (name === 'n') this.search(1, times);
    else if (name === 'N') this.search(-1, times);
    else if (name === 'i') this.setPane('prompt'); // not "a": that's "always allow" at the prompt
    else if (name === 'q') this.close();
  }

  // ── mouse ────────────────────────────────────────────────────────────────

  private listWidth(w: number) { return Math.min(36, Math.max(18, Math.floor(w * 0.26))); }

  /** Where the two windows sit once rendered from screen row `y0`: click to select, wheel to scroll. */
  zones(zones: { add(z: Zone): void }, y0: number, w: number, h: number) {
    if (!this.files.length) return;
    const listW = this.listWidth(w);
    // row 0 is the title, row 1 the windows' headers, then files and diff rows
    zones.add({ x: 0, y: y0 + 1, w: listW, h: h - 1,
      click: (p) => { this.setPane('files'); if (p.y > 0 && this.listTop + p.y - 1 < this.files.length) this.select(this.listTop + p.y - 1); },
      wheel: (d) => this.select(this.file + d) });
    zones.add({ x: listW + 3, y: y0 + 1, w: Math.max(0, w - listW - 3), h: h - 1,
      click: (p) => { this.setPane('diff'); if (p.y > 0 && this.scroll + p.y - 1 < this.len) this.cur = this.scroll + p.y - 1; },
      wheel: (d) => this.scrollWindow(d * 3) });
  }

  /** True while "/" or ":" is being typed (digits belong to it). */
  get typing() { return !!this.cmd; }

  private takeCount(): number | undefined {
    const n = this.count ? Number(this.count) : undefined;
    this.count = '';
    return n;
  }

  /** The key after ctrl+w. Holding ctrl is fine too (ctrl+h / ctrl+j arrive as backspace / newline). */
  private windowKey(k: Key) {
    const d = k.t === 'char' || k.t === 'ctrl' ? (k.t === 'char' ? k.s : k.c)
      : ({ left: 'h', backspace: 'h', down: 'j', newline: 'j', up: 'k', right: 'l' } as Record<string, string>)[k.t];
    if (!this.open) {
      // only the prompt is on screen: moving to another window opens it
      if (!d || !'hklw'.includes(d)) return;
      this.open = true;
      this.setPane(d === 'h' || d === 'w' ? 'files' : d === 'l' ? 'diff' : this.lastPane);
      void this.refresh();
    }
    // the prompt spans the full width, so h and l reach files and diff from it as well
    else if (d === 'h' && this.pane !== 'files') this.setPane('files');
    else if (d === 'l' && this.pane !== 'diff') this.setPane('diff');
    else if (d === 'j') this.setPane('prompt');
    else if (d === 'k' && this.pane === 'prompt') this.setPane(this.lastPane);
    else if (d === 'w') this.setPane(({ prompt: 'files', files: 'diff', diff: 'prompt' } as const)[this.pane]);
    else if (d === 'q' || d === 'c') this.close();
  }

  private cmdKey(k: Key) {
    const c = this.cmd!;
    if (k.t === 'esc') this.cmd = null;
    else if (k.t === 'ctrl' && k.c === 'w') { this.cmd = null; this.pending = '^W'; }
    else if (k.t === 'backspace') { if (c.text) c.text = c.text.slice(0, -1); else this.cmd = null; }
    else if (k.t === 'char' || k.t === 'paste') c.text += clean(k.s);
    else if (k.t === 'enter') {
      this.cmd = null;
      if (c.lead === '/') { if (c.text) this.pattern = c.text; this.search(1); }
      else if (/^\d+$/.test(c.text)) this.goto(Number(c.text), 'first');
      else if (/^(q|q!|close)$/.test(c.text)) this.close();
      else if (c.text) this.note = `not a command: ${c.text}`;
    }
  }

  /** One-line summary for the agent. */
  summary(): string {
    if (!this.files.length) return 'Working tree clean: no changes since HEAD.';
    const add = this.files.reduce((s, f) => s + f.add, 0), del = this.files.reduce((s, f) => s + f.del, 0);
    return `${this.files.length} files, +${add} -${del}: ` + this.files.map((f) => `${f.status} ${f.path} +${f.add} -${f.del}`).join(', ');
  }

  // ── what the pane says about itself (the code board answers differently) ──

  protected titleRow(accent: string): string {
    const add = this.files.reduce((s, f) => s + f.add, 0), del = this.files.reduce((s, f) => s + f.del, 0);
    return ` ${bold}${accent}DIFF${reset} ${dim}vs HEAD${reset}  ${this.files.length} files  ${rgb(110, 230, 130)}+${add}${reset} ${rgb(255, 100, 100)}-${del}${reset}${this.loading ? `  ${dim}refreshing…${reset}` : ''}${this.error ? `  ${rgb(255, 100, 100)}${this.error}${reset}` : ''}`;
  }

  protected fileStat(f: FileDiff): string { return `+${f.add} -${f.del}`; }

  protected keyHint(): string {
    return this.pane === 'prompt' ? 'ctrl+w hkl enter · pgup/pgdn scroll · ctrl+g close'
      : this.pane === 'files' ? 'j k select · l open · / search · ctrl+w hjkl windows · esc prompt · q close'
        : 'j k h l · gg G · ]c [c hunk · ]f [f file · / n N · ctrl+w hjkl windows · esc prompt · q close';
  }

  protected fileLabel(f: FileDiff): string {
    return ({ M: 'modified', A: 'added', N: 'new (untracked)', D: 'deleted', R: 'renamed', '·': '' })[f.status];
  }

  /** Columns taken by the line numbers: old and new side by side. */
  protected gutterWidth(numW: number): number { return numW * 2 + 1; }

  protected contextRow(c: ContextLine): string {
    return `${c.gutter} ${c.here ? bg(55, 55, 85) : ''} ${c.text}${c.here ? c.pad : ''}${reset}`;
  }

  render(w: number, h: number, accent: string): string[] {
    this.lastH = h;
    this.clamp();
    const out: string[] = [];
    const showcmd = this.count + this.pending;
    if (this.cmd) out.push(` ${bold}${this.cmd.lead}${this.cmd.text}${reset}${inv} ${reset}`);
    else out.push(`${this.titleRow(accent)}   ${showcmd ? `${bold}${showcmd}${reset}  ` : ''}${this.note ? `${rgb(255, 200, 80)}${this.note}${reset}` : `${dim}${this.keyHint()}${reset}`}`);
    const body = h - 1;
    if (!this.files.length) {
      for (let y = 0; y < body; y++) out.push(y === Math.floor(body / 2) ? `${' '.repeat(Math.max(0, Math.floor(w / 2) - 10))}${dim}nothing changed. clean floor.${reset}` : '');
      return out;
    }
    const badge = (label: string, on: boolean) => (on ? `${accent}${inv}${bold} ${label} ${reset}` : `${dim} ${label} ${reset}`);
    const hl = (s: string) => {
      const at = matches(s, this.pattern);
      for (let i = at.length - 1; i >= 0; i--) s = `${s.slice(0, at[i])}${inv}${s.slice(at[i], at[i] + this.pattern.length)}${ESC}27m${s.slice(at[i] + this.pattern.length)}`;
      return s;
    };

    // left: file list
    const listW = this.listWidth(w);
    const listH = body - 1;
    const top = this.listTop = Math.max(0, Math.min(this.file - Math.floor(listH / 2), this.files.length - listH));
    const left: string[] = [badge('FILES', this.pane === 'files') + ' '.repeat(Math.max(0, listW - 7))];
    for (let y = 0; y < listH; y++) {
      const f = this.files[top + y];
      if (!f) { left.push(' '.repeat(listW)); continue; }
      const stat = this.fileStat(f);
      const nameW = listW - stat.length - 5;
      const name = f.path.length > nameW ? '…' + f.path.slice(-(nameW - 1)) : f.path.padEnd(nameW);
      const sel = top + y === this.file;
      const st = `${STATUS_COLOR[f.status]}${f.status}${reset}`;
      left.push(sel
        ? `${accent}▶${reset}${st} ${inv}${this.pane === 'files' ? `${accent}${bold}` : ''}${name}${reset} ${dim}${stat}${reset}`
        : ` ${st} ${name} ${dim}${stat}${reset}`);
    }

    // right: the selected file's rows
    const f = this.current!;
    const rw = w - listW - 3;
    const numW = Math.max(3, String(Math.max(...f.rows.map((r) => ('new' in r ? Math.max(r.new ?? 0, r.old ?? 0) : 0)), 1)).length);
    const gutterW = this.gutterWidth(numW);
    this.textW = Math.max(1, rw - gutterW - 2);
    const right: string[] = [];
    const focused = this.pane === 'diff';
    const header = `${focused ? `${badge('DIFF', true)} ` : ''}${bold}${STATUS_COLOR[f.status]}${f.path}${reset} ${dim}${this.fileLabel(f)}${this.col ? ` · col ${this.col + 1}` : ''}${reset}`;
    right.push(header);
    for (let y = 0; y < body - 1; y++) {
      const i = this.scroll + y;
      const r = f.rows[i];
      if (!r) { right.push(y === 0 ? `${dim}(no textual changes)${reset}` : ''); continue; }
      const text = clean(r.text).slice(this.col);
      const here = focused && i === this.cur;
      if (r.k === 'hunk' || r.k === 'meta') {
        const style = r.k === 'hunk' ? `${rgb(120, 170, 255)}${dim}` : dim;
        right.push(`${here ? `${accent}${bold}${'›'.padStart(gutterW)}${reset} ${inv}` : ''}${style}${hl(clean(r.text))}${reset}`);
        continue;
      }
      const on = (n?: number) => (n === undefined ? ' '.repeat(numW) : String(n).padStart(numW));
      const marked = this.mark && this.mark.path === f.path && r.new === this.mark.line;
      const gutter = marked ? `${'▶'.padStart(numW)} ${on(r.new)}` : `${on(r.old)} ${on(r.new)}`;
      const nums = here ? `${accent}${inv}${bold}${gutter}${reset}` : marked ? `${accent}${bold}${gutter}${reset}` : `${dim}${gutter}${reset}`;
      const pad = ' '.repeat(Math.max(0, this.textW - text.length));
      if (r.k === 'add') right.push(`${nums} ${here ? bg(40, 105, 55) : bg(20, 60, 30)}${rgb(140, 245, 160)}+${hl(text)}${pad}${reset}`);
      else if (r.k === 'del') right.push(`${nums} ${here ? bg(120, 40, 48) : bg(70, 22, 26)}${rgb(255, 140, 140)}-${hl(text)}${pad}${reset}`);
      else right.push(this.contextRow({ path: f.path, line: r.new!, text: hl(text), pad, gutter: nums, numW, here, accent }));
    }
    const pos = f.rows.length > body - 1 ? `${dim}${Math.round(((this.scroll + body - 1) / f.rows.length) * 100)}%${reset}` : '';
    if (pos) right[0] += `  ${pos}`;

    for (let y = 0; y < body; y++) out.push(`${left[y]} ${dim}│${reset} ${right[y] ?? ''}`);
    return out;
  }
}
