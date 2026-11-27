// The lesson text as a window: a cursor on the letters of the step, moved the vim way, and the
// voice played from the word under it. The text is read only.
//
// The buffer is the step's sentences. A row is what the screen shows (a wrapped piece of a
// sentence): j k 0 ^ $ | work on rows, f F t T ( ) { } on sentences, w b e across everything.

import type { Key } from './editor.ts';
import { layout, type Control, type Script, type ScriptRow } from './narration.ts';

/** What a key asks of the app: leave the window, or do something with the voice. */
export type Request = 'leave' | { control: Control } | undefined;

/** Which word of its sentence a letter belongs to (a space goes with the word before it). */
export const wordOf = (sentence: string, col: number) => sentence.slice(0, col).split(' ').length - 1;
/** The letter where a word starts. */
export const colOf = (sentence: string, word: number) =>
  sentence.split(' ').slice(0, Math.max(0, word)).reduce((n, w) => n + w.length + 1, 0);

/** vim's three kinds of character: blank, word, punctuation. A WORD (capital motions) is anything but blank. */
const kind = (c: string, big: boolean) => (/\s/.test(c) ? 0 : big || /[\p{L}\p{N}_]/u.test(c) ? 1 : 2);

type Find = { op: 'f' | 'F' | 't' | 'T'; ch: string };

export class LessonText {
  focused = false;
  /** the cursor goes with the voice, until it is moved by hand */
  following = true;
  /** where the cursor is, in the whole text (sentences joined by a newline) */
  private pos = 0;
  private sentences: string[] = [];
  private text = '';
  /** size of the panel, as last drawn */
  private width = 60;
  private height = 6;
  /** first row on screen */
  private top = 0;
  /** the column j and k try to keep */
  private goal = 0;
  private pending = '';
  private count = '';
  /** a search being typed: "/..." or "?..." */
  typing = '';
  private pattern = '';
  private backwards = false;
  private found?: Find;
  note = '';

  /** The step on screen; a new one starts at the top, following the voice. */
  load(sentences: string[]) {
    if (sentences === this.sentences) return;
    this.sentences = sentences;
    this.text = sentences.join('\n');
    this.pos = this.top = this.goal = 0;
    this.following = true;
    this.reset();
  }

  focus(script: Script) {
    this.load(script.sentences);
    this.focused = true;
    if (this.following) this.sync(script);
  }

  blur() {
    this.focused = false;
    this.following = true; // next time, start where the voice is
    this.reset();
  }

  /** Where the cursor is: sentence, letter in it, and the word that letter belongs to. */
  get cursor() {
    const before = this.text.slice(0, this.pos).split('\n');
    const sentence = before.length - 1, col = before[sentence].length;
    return { sentence, col, word: wordOf(this.sentences[sentence] ?? '', col) };
  }

  /** While following, the cursor sits at the start of the word being said. */
  sync(script: Script) {
    if (!this.following) return;
    this.pos = this.offset(script.at, colOf(script.sentences[script.at] ?? '', script.word()));
    this.goal = this.column();
  }

  /** The rows to draw in a panel of this size, scrolled to keep the cursor in sight. */
  view(width: number, height: number) {
    this.width = width;
    this.height = Math.max(1, height);
    const rows = this.rows();
    const row = this.row(rows);
    this.top = Math.max(0, Math.min(rows.length - this.height, Math.max(row - this.height + 1, Math.min(row, this.top))));
    const col = this.column(rows);
    return { rows: rows.slice(this.top, this.top + this.height), above: this.top > 0, below: this.top + this.height < rows.length, cursor: { row: row - this.top, col } };
  }

  key(k: Key): Request {
    this.note = '';
    if (this.typing) return void this.searchKey(k);
    const ch = k.t === 'char' ? k.s : '';
    if (k.t === 'esc') {
      // first drop a half-typed command, otherwise pause the voice; i, q and ctrl+w j leave
      if (this.pending || this.count) return void this.reset();
      return { control: 'pause' };
    }
    if (this.pending) return void this.second(ch);
    if (/^[0-9]$/.test(ch) && (ch !== '0' || this.count)) return void (this.count = (this.count + ch).slice(0, 4));
    if (ch && 'gzfFtT'.includes(ch)) return void (this.pending = ch);

    const n = this.count ? Number(this.count) : undefined, times = n ?? 1;
    this.count = '';
    if (ch === 'i' || ch === 'q') return 'leave';
    if (ch === ' ') { this.following = true; return { control: 'toggle' }; }
    if (k.t === 'enter') {
      this.following = true;
      const { sentence, word } = this.cursor;
      return { control: { to: sentence, word } };
    }
    if (k.t === 'ctrl') {
      const half = n ?? Math.max(1, Math.floor(this.height / 2));
      if (k.c === 'd') this.rowsBy(half);
      else if (k.c === 'u') this.rowsBy(-half);
      else if (k.c === 'f') this.rowsBy(this.height * times);
      else if (k.c === 'b') this.rowsBy(-this.height * times);
      else if (k.c === 'e') this.scrollBy(times);
      else if (k.c === 'y') this.scrollBy(-times);
      return;
    }
    const name = ch || ({ up: 'k', down: 'j', left: 'h', right: 'l', home: '0', end: '$', backspace: 'h' } as Record<string, string>)[k.t] || '';
    if (k.t === 'pageUp') this.rowsBy(-this.height * times);
    else if (k.t === 'pageDown') this.rowsBy(this.height * times);
    else if (k.t === 'wordRight') this.repeat(times, () => this.nextWord(false));
    else if (k.t === 'wordLeft') this.repeat(times, () => this.previousWord(false));
    else if (name === 'j') this.rowsBy(times);
    else if (name === 'k') this.rowsBy(-times);
    else if (name === 'h') this.across(-times);
    else if (name === 'l') this.across(times);
    else if (name === '0') this.toColumn(0);
    else if (name === '^') this.toColumn(0);
    else if (name === '$') { if (times > 1) this.rowsBy(times - 1); this.toColumn(Infinity); this.goal = Infinity; }
    else if (name === '|') this.toColumn(times - 1);
    else if (name === 'w' || name === 'W') this.repeat(times, () => this.nextWord(name === 'W'));
    else if (name === 'b' || name === 'B') this.repeat(times, () => this.previousWord(name === 'B'));
    else if (name === 'e' || name === 'E') this.repeat(times, () => this.wordEnd(name === 'E'));
    else if (name === ')' || name === '}') this.sentenceBy(times);
    else if (name === '(' || name === '{') this.sentenceBy(-times);
    else if (name === 'G') this.toRow(n === undefined ? Infinity : n - 1);
    else if (name === 'H') this.toRow(this.top + times - 1);
    else if (name === 'L') this.toRow(Math.min(this.rows().length, this.top + this.height) - times);
    else if (name === 'M') this.toRow(Math.floor((this.top + Math.min(this.rows().length, this.top + this.height) - 1) / 2));
    else if (name === ';' || name === ',') this.find(this.found, times, name === ',');
    else if (name === '/' || name === '?') this.typing = name;
    else if (name === 'n' || name === 'N') this.search(times, name === 'N');
    return;
  }

  // ── commands of two keys ─────────────────────────────────────────────────

  private second(ch: string) {
    const p = this.pending;
    const n = this.count ? Number(this.count) : undefined, times = n ?? 1;
    this.reset();
    if (!ch) return;
    if ('fFtT'.includes(p)) {
      this.found = { op: p as Find['op'], ch };
      this.find(this.found, times, false);
    } else if (p === 'g') {
      if (ch === 'g') this.toRow((n ?? 1) - 1);
      else if (ch === 'e' || ch === 'E') this.repeat(times, () => this.previousWordEnd(ch === 'E'));
      else if (ch === 'j') this.rowsBy(times);
      else if (ch === 'k') this.rowsBy(-times);
    } else if (p === 'z') {
      const at = ({ z: Math.floor(this.height / 2), t: 0, b: this.height - 1 } as Record<string, number>)[ch];
      if (at !== undefined) this.top = Math.max(0, this.row() - at);
    }
  }

  private reset() {
    this.pending = this.count = this.typing = '';
  }

  // ── moving ───────────────────────────────────────────────────────────────

  private rows(): ScriptRow[] { return layout(this.sentences, this.width, this.height).rows; }

  /** Where a letter of a sentence is in the whole text. */
  private offset(sentence: number, col: number) {
    const s = Math.max(0, Math.min(this.sentences.length - 1, sentence));
    const before = this.sentences.slice(0, s).reduce((n, x) => n + x.length + 1, 0);
    return before + Math.max(0, Math.min((this.sentences[s]?.length ?? 1) - 1, col));
  }

  /** The row the cursor is on. */
  private row(rows = this.rows()) {
    const { sentence, col } = this.cursor;
    return Math.max(0, rows.findLastIndex((r) => r.sentence === sentence && r.start <= col));
  }

  private column(rows = this.rows()) {
    const row = rows[this.row(rows)];
    return row ? Math.min(row.text.length - 1, this.cursor.col - row.start) : 0;
  }

  private moveTo(pos: number) {
    this.pos = Math.max(0, Math.min(this.text.length - 1, pos));
    this.following = false;
    this.goal = this.column();
  }

  private repeat(times: number, move: () => void) {
    for (let i = 0; i < times; i++) move();
  }

  /** h and l: along the row, no further than its ends. */
  private across(by: number) { this.toColumn(this.column() + by); }

  private toColumn(col: number) {
    const row = this.rows()[this.row()];
    if (!row) return;
    this.moveTo(this.offset(row.sentence!, row.start + Math.max(0, Math.min(row.text.length - 1, col))));
  }

  /** Onto a row that has text (blank rows are skipped), keeping the column if the row is long enough. */
  private toRow(index: number, rows = this.rows()) {
    let i = Math.max(0, Math.min(rows.length - 1, index));
    while (rows[i] && rows[i].sentence === undefined) i++;
    const row = rows[i];
    if (!row) return;
    const goal = this.goal;
    this.moveTo(this.offset(row.sentence!, row.start + Math.min(row.text.length - 1, goal)));
    this.goal = goal;
  }

  private rowsBy(by: number) {
    const rows = this.rows();
    const text = rows.flatMap((r, i) => (r.sentence === undefined ? [] : [i]));
    const here = text.indexOf(this.row(rows));
    const to = Math.max(0, Math.min(text.length - 1, here + by));
    if (to !== here) this.toRow(text[to], rows);
    else this.following = false;
  }

  /** ctrl+e / ctrl+y: scroll, and drag the cursor along if it would leave the screen. */
  private scrollBy(by: number) {
    const rows = this.rows();
    this.top = Math.max(0, Math.min(rows.length - this.height, this.top + by));
    const row = this.row(rows);
    if (row < this.top) this.toRow(this.top, rows);
    else if (row >= this.top + this.height) this.toRow(this.top + this.height - 1, rows);
  }

  private sentenceBy(by: number) {
    const { sentence, col } = this.cursor;
    // backwards from the middle of a sentence, its own start comes first
    const to = by < 0 && col > 0 ? sentence + by + 1 : sentence + by;
    if (to >= this.sentences.length) return this.moveTo(this.text.length - 1);
    this.moveTo(this.offset(to, 0));
  }

  private nextWord(big: boolean) {
    const t = this.text;
    let i = this.pos;
    const k = kind(t[i] ?? ' ', big);
    if (k) while (i < t.length && kind(t[i], big) === k) i++;
    while (i < t.length && !kind(t[i], big)) i++;
    this.moveTo(i);
  }

  private previousWord(big: boolean) {
    const t = this.text;
    let i = this.pos - 1;
    while (i > 0 && !kind(t[i], big)) i--;
    while (i > 0 && kind(t[i - 1], big) === kind(t[i], big)) i--;
    this.moveTo(i);
  }

  private wordEnd(big: boolean) {
    const t = this.text;
    let i = this.pos + 1;
    while (i < t.length - 1 && !kind(t[i], big)) i++;
    while (i < t.length - 1 && kind(t[i + 1], big) === kind(t[i], big)) i++;
    this.moveTo(i);
  }

  private previousWordEnd(big: boolean) {
    const t = this.text;
    let i = this.pos;
    const k = kind(t[i] ?? ' ', big);
    if (k) while (i >= 0 && kind(t[i], big) === k) i--;
    while (i >= 0 && !kind(t[i], big)) i--;
    this.moveTo(i);
  }

  /** f F t T, within the sentence. `reverse`: the "," key. */
  private find(found: Find | undefined, times: number, reverse: boolean) {
    if (!found) return;
    const { sentence, col } = this.cursor;
    const line = this.sentences[sentence];
    const forward = (found.op === 'f' || found.op === 't') !== reverse;
    const till = found.op === 't' || found.op === 'T';
    const step = forward ? 1 : -1;
    // t stops next to its letter: look past that one when asked again
    let i = col + (till ? step : 0);
    for (let n = 0; n < times; n++) {
      i += step;
      while (i >= 0 && i < line.length && line[i] !== found.ch) i += step;
      if (i < 0 || i >= line.length) return;
    }
    this.moveTo(this.offset(sentence, till ? i - step : i));
  }

  private searchKey(k: Key) {
    if (k.t === 'esc') this.typing = '';
    else if (k.t === 'backspace') this.typing = this.typing.slice(0, -1);
    else if (k.t === 'char' || k.t === 'paste') this.typing += k.s;
    else if (k.t === 'enter') {
      this.pattern = this.typing.slice(1) || this.pattern;
      this.backwards = this.typing[0] === '?';
      this.typing = '';
      this.search(1, false);
    }
  }

  /** n and N. A search with a capital in it minds case, otherwise not (vim's smartcase). */
  private search(times: number, reverse: boolean) {
    if (!this.pattern) return;
    const exact = this.pattern !== this.pattern.toLowerCase();
    const text = exact ? this.text : this.text.toLowerCase();
    const back = this.backwards !== reverse;
    for (let n = 0; n < times; n++) {
      let i = back ? (this.pos > 0 ? text.lastIndexOf(this.pattern, this.pos - 1) : -1) : text.indexOf(this.pattern, this.pos + 1);
      if (i < 0) i = back ? text.lastIndexOf(this.pattern) : text.indexOf(this.pattern); // round the end
      if (i < 0) return void (this.note = `not found: ${this.pattern}`);
      this.moveTo(i);
    }
  }
}
