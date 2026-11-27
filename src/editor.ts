// A small multi-line prompt editor (textarea), in the spirit of Claude Code's input box.
//
//  - enter submits; shift+enter / alt+enter / ctrl+j / "\" + enter insert a newline
//  - bracketed paste: pasted newlines never submit
//  - arrows move inside the text (word-wrapped rows); up/down on the first/last row walk the history
//  - readline-ish keys: ctrl+a/e (line start/end), ctrl+u/k (kill to start/end), alt+backspace (kill word),
//    alt+b/f or ctrl+←/→ (word jumps), home/end, delete. ctrl+w is not ours: it moves between windows.

/** Terminal column width of one code point (good enough: emoji / CJK = 2, combining marks = 0). */
export function cw(cp: number): number {
  if (cp < 0x300) return 1;
  if ((cp >= 0x300 && cp < 0x370) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}

// ── key tokenizer ──────────────────────────────────────────────────────────────

export type Key =
  | { t: 'char'; s: string }
  | { t: 'paste'; s: string }
  | { t: 'enter' } | { t: 'newline' } | { t: 'esc' } | { t: 'tab' } | { t: 'shiftTab' } | { t: 'backspace' } | { t: 'delete' }
  | { t: 'left' } | { t: 'right' } | { t: 'up' } | { t: 'down' } | { t: 'home' } | { t: 'end' }
  | { t: 'pageUp' } | { t: 'pageDown' }
  | { t: 'wordLeft' } | { t: 'wordRight' } | { t: 'killWord' }
  | { t: 'ctrl'; c: string } // ctrl+letter, c is the lowercase letter
  | MouseEvent
  | { t: 'cellSize'; w: number; h: number } // the terminal's answer to "ESC [ 16 t"
  | { t: 'ignore' };

/** The left button (press, drag, release) and the wheel. Cells are 0-based. */
export interface MouseEvent { t: 'mouse'; kind: 'down' | 'drag' | 'up' | 'wheelUp' | 'wheelDown'; x: number; y: number }

/** SGR mouse report, ESC [ < button ; column ; row M|m. Other buttons are ignored. */
function decodeMouse(button: number, x: number, y: number, release: boolean): Key {
  const base = button & ~(4 | 8 | 16); // shift, alt, ctrl
  const kind = base === 64 ? 'wheelUp' : base === 65 ? 'wheelDown'
    : base === 0 ? (release ? 'up' : 'down') : base === 32 ? 'drag' : undefined;
  return kind ? { t: 'mouse', kind, x: x - 1, y: y - 1 } : { t: 'ignore' };
}

const PASTE_START = '\x1b[200~', PASTE_END = '\x1b[201~';

/** Turns raw stdin chunks into keys. Stateful because a bracketed paste can span several chunks. */
export class KeyReader {
  private paste: string | null = null;
  /** a mouse report cut in two by the end of a chunk (fast drags) */
  private partial = '';

  feed(d: string): Key[] {
    d = this.partial + d;
    this.partial = '';
    const keys: Key[] = [];
    let i = 0;
    // Terminals without bracketed paste: a multi-char chunk with an inner newline is a paste, not typing.
    if (this.paste === null && !d.includes('\x1b') && d.length > 2 && /[\r\n]./.test(d)) return [{ t: 'paste', s: d }];
    while (i < d.length) {
      if (this.paste !== null) {
        const end = d.indexOf(PASTE_END, i);
        if (end < 0) { this.paste += d.slice(i); return keys; }
        this.paste += d.slice(i, end);
        keys.push({ t: 'paste', s: this.paste });
        this.paste = null;
        i = end + PASTE_END.length;
        continue;
      }
      if (d.startsWith(PASTE_START, i)) { this.paste = ''; i += PASTE_START.length; continue; }
      const ch = d[i];
      if (ch === '\x1b') {
        const rest = d.slice(i);
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rest);
        if (mouse) { keys.push(decodeMouse(+mouse[1], +mouse[2], +mouse[3], mouse[4] === 'm')); i += mouse[0].length; continue; }
        if (/^\x1b\[<[\d;]*$/.test(rest)) { this.partial = rest; return keys; }
        const csi = /^\x1b\[([0-9;?<>]*)([~A-Za-z])/.exec(rest);
        if (csi) { keys.push(decodeCsi(csi[1], csi[2])); i += csi[0].length; continue; }
        const ss3 = /^\x1bO([A-Za-z])/.exec(rest);
        if (ss3) { keys.push(decodeCsi('', ss3[1])); i += ss3[0].length; continue; }
        const next = d[i + 1];
        if (next === undefined) { keys.push({ t: 'esc' }); i++; continue; }
        if (next === '\r' || next === '\n') keys.push({ t: 'newline' }); // alt+enter
        else if (next === '\x7f' || next === '\b') keys.push({ t: 'killWord' }); // alt+backspace
        else if (next === 'b') keys.push({ t: 'wordLeft' });
        else if (next === 'f') keys.push({ t: 'wordRight' });
        else if (next === '\x1b') { keys.push({ t: 'esc' }); i++; continue; }
        else keys.push({ t: 'ignore' });
        i += 2;
        continue;
      }
      const cp = d.codePointAt(i)!;
      const s = String.fromCodePoint(cp);
      i += s.length;
      keys.push(legacy(s));
    }
    return keys;
  }
}

function legacy(s: string): Key {
  switch (s) {
    case '\r': return { t: 'enter' };
    case '\n': return { t: 'newline' }; // ctrl+j
    case '\t': return { t: 'tab' };
    case '\x7f': case '\b': return { t: 'backspace' };
  }
  const cp = s.codePointAt(0)!;
  if (cp < 0x20) return { t: 'ctrl', c: String.fromCharCode(cp + 0x60) };
  return { t: 'char', s };
}

function decodeCsi(params: string, final: string): Key {
  const [a = '', b = ''] = params.split(';');
  const mods = Math.max(0, (Number(b) || 1) - 1); // bit 1 shift, 2 alt, 4 ctrl
  const shift = !!(mods & 1), alt = !!(mods & 2), ctrl = !!(mods & 4);
  const word = ctrl || alt;
  switch (final) {
    case 'A': return { t: 'up' };
    case 'B': return { t: 'down' };
    case 'C': return word ? { t: 'wordRight' } : { t: 'right' };
    case 'D': return word ? { t: 'wordLeft' } : { t: 'left' };
    case 'H': return { t: 'home' };
    case 'F': return { t: 'end' };
    case 'Z': return { t: 'shiftTab' };
    case 't': { // ESC [ 6 ; height ; width t
      const [h, w] = params.split(';').slice(1).map(Number);
      return a === '6' && h > 0 && w > 0 ? { t: 'cellSize', w, h } : { t: 'ignore' };
    }
    case '~':
      if (a === '1' || a === '7') return { t: 'home' };
      if (a === '4' || a === '8') return { t: 'end' };
      if (a === '3') return { t: 'delete' };
      if (a === '5') return { t: 'pageUp' };
      if (a === '6') return { t: 'pageDown' };
      if (a === '27') { // xterm modifyOtherKeys: ESC [ 27 ; mods ; code ~
        const code = Number(params.split(';')[2]);
        return decodeCsi(`${code};${b}`, 'u');
      }
      return { t: 'ignore' };
    case 'u': { // kitty keyboard protocol: ESC [ code ; mods u
      const code = Number(a);
      if (code === 13) return shift || alt || ctrl ? { t: 'newline' } : { t: 'enter' };
      if (code === 27) return { t: 'esc' };
      if (code === 9) return shift ? { t: 'shiftTab' } : { t: 'tab' };
      if (code === 127 || code === 8) return word ? { t: 'killWord' } : { t: 'backspace' };
      if (ctrl && code >= 97 && code <= 122) return { t: 'ctrl', c: String.fromCharCode(code) };
      if (alt && code === 98) return { t: 'wordLeft' };
      if (alt && code === 102) return { t: 'wordRight' };
      if (!ctrl && !alt && code >= 0x20) return { t: 'char', s: String.fromCodePoint(code) };
      return { t: 'ignore' };
    }
  }
  return { t: 'ignore' };
}

// ── the editor ─────────────────────────────────────────────────────────────────

type Row = { start: number; end: number; last: boolean };

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

export class Editor {
  text = '';
  cur = 0; // UTF-16 index, always on a code point boundary
  private width = 80;
  private history: string[] = [];
  private histIdx = 0;
  private draft = '';

  get empty() { return this.text === ''; }

  clear() { this.text = ''; this.cur = 0; }

  /** Returns the text, clears the box and records it in history. */
  take(): string {
    const t = this.text;
    if (t.trim() && this.history.at(-1) !== t) this.history.push(t);
    this.histIdx = this.history.length;
    this.draft = '';
    this.clear();
    return t;
  }

  insert(s: string) {
    s = s.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');
    if (!s) return;
    this.text = this.text.slice(0, this.cur) + s + this.text.slice(this.cur);
    this.cur += s.length;
  }

  /** Enter: returns true if the text should be submitted (a trailing backslash turns it into a newline). */
  enter(): boolean {
    if (this.text[this.cur - 1] === '\\') {
      this.text = this.text.slice(0, this.cur - 1) + '\n' + this.text.slice(this.cur);
      return false;
    }
    return true;
  }

  private prev(i: number) { return i <= 0 ? 0 : i - (i >= 2 && isLow(this.text.charCodeAt(i - 1)) ? 2 : 1); }
  private next(i: number) { return i >= this.text.length ? i : i + (isLow(this.text.charCodeAt(i + 1)) ? 2 : 1); }
  private lineStart(i = this.cur) { return this.text.lastIndexOf('\n', i - 1) + 1; }
  private lineEnd(i = this.cur) { const e = this.text.indexOf('\n', i); return e < 0 ? this.text.length : e; }
  private cut(a: number, b: number) { this.text = this.text.slice(0, a) + this.text.slice(b); this.cur = a; }
  private wordStart() {
    let i = this.cur;
    while (i > 0 && /\s/.test(this.text[i - 1])) i--;
    while (i > 0 && !/\s/.test(this.text[i - 1])) i--;
    return i;
  }
  private wordEnd() {
    let i = this.cur;
    while (i < this.text.length && /\s/.test(this.text[i])) i++;
    while (i < this.text.length && !/\s/.test(this.text[i])) i++;
    return i;
  }

  /** Applies an editing key. Returns false if the key isn't an editing key (caller handles it). */
  handle(k: Key): boolean {
    switch (k.t) {
      case 'char': case 'paste': this.insert(k.s); return true;
      case 'newline': this.insert('\n'); return true;
      case 'backspace': this.cut(this.prev(this.cur), this.cur); return true;
      case 'delete': { const n = this.next(this.cur); this.text = this.text.slice(0, this.cur) + this.text.slice(n); return true; }
      case 'left': this.cur = this.prev(this.cur); return true;
      case 'right': this.cur = this.next(this.cur); return true;
      case 'home': this.cur = this.lineStart(); return true;
      case 'end': this.cur = this.lineEnd(); return true;
      case 'wordLeft': this.cur = this.wordStart(); return true;
      case 'wordRight': this.cur = this.wordEnd(); return true;
      case 'killWord': this.cut(this.wordStart(), this.cur); return true;
      case 'up': this.vertical(-1); return true;
      case 'down': this.vertical(1); return true;
      case 'ctrl':
        switch (k.c) {
          case 'a': this.cur = this.lineStart(); return true;
          case 'e': this.cur = this.lineEnd(); return true;
          case 'b': this.cur = this.prev(this.cur); return true;
          case 'f': this.cur = this.next(this.cur); return true;
          case 'u': this.cut(this.lineStart(), this.cur); return true;
          case 'k': { const e = this.lineEnd(); this.text = this.text.slice(0, this.cur) + this.text.slice(e === this.cur ? this.next(e) : e); return true; }
          case 'd': if (this.text) { const n = this.next(this.cur); this.text = this.text.slice(0, this.cur) + this.text.slice(n); } return true;
        }
        return false;
    }
    return false;
  }

  private vertical(dir: -1 | 1) {
    const rows = this.layout(this.width);
    const { row, col } = this.locate(rows);
    const target = row + dir;
    if (target < 0 || target >= rows.length) return this.walkHistory(dir);
    const r = rows[target];
    const max = r.last ? r.end : this.prev(r.end);
    let i = r.start, cols = 0;
    while (i < max) {
      const w = cw(this.text.codePointAt(i)!);
      if (cols + w > col) break;
      cols += w; i = this.next(i);
    }
    this.cur = i;
  }

  private walkHistory(dir: -1 | 1) {
    const idx = this.histIdx + dir;
    if (idx < 0 || idx > this.history.length) return;
    if (this.histIdx === this.history.length) this.draft = this.text;
    this.histIdx = idx;
    this.text = idx === this.history.length ? this.draft : this.history[idx];
    this.cur = this.text.length;
  }

  /** Word-wrapped visual rows. */
  layout(width: number): Row[] {
    this.width = width = Math.max(4, width);
    const rows: Row[] = [];
    let ls = 0;
    for (;;) {
      const le = this.lineEnd(ls);
      if (ls === le) rows.push({ start: ls, end: le, last: true });
      let s = ls;
      while (s < le) {
        let i = s, cols = 0, lastSpace = -1;
        while (i < le) {
          const w = cw(this.text.codePointAt(i)!);
          if (cols + w > width) break;
          cols += w;
          if (this.text[i] === ' ') lastSpace = i + 1;
          i = this.next(i);
        }
        if (i >= le) { rows.push({ start: s, end: le, last: true }); break; }
        let e = lastSpace > s ? lastSpace : i;
        if (e === s) e = this.next(s);
        rows.push({ start: s, end: e, last: false });
        s = e;
      }
      if (le >= this.text.length) break;
      ls = le + 1;
    }
    return rows;
  }

  private locate(rows: Row[]): { row: number; col: number } {
    for (let r = 0; r < rows.length; r++) {
      const { start, end, last } = rows[r];
      if (this.cur >= start && (this.cur < end || (last && this.cur === end))) {
        let col = 0;
        for (let i = start; i < this.cur; i = this.next(i)) col += cw(this.text.codePointAt(i)!);
        return { row: r, col };
      }
    }
    return { row: rows.length - 1, col: 0 };
  }

  /**
   * Renders the box as plain-text rows (cursor drawn with the `cursor` wrapper),
   * at most `maxRows` tall, scrolled so the cursor is visible.
   */
  render(width: number, maxRows: number, cursor: (ch: string) => string, placeholder = ''): string[] {
    const rows = this.layout(width);
    const { row } = this.locate(rows);
    const top = Math.max(0, row - maxRows + 1);
    const out: string[] = [];
    for (let r = top; r < Math.min(rows.length, top + maxRows); r++) {
      const { start, end } = rows[r];
      let line = this.text.slice(start, end);
      if (r === row) {
        const at = this.cur - start;
        const onChar = this.cur < end; // rows never contain '\n', so this is a real character
        const ch = onChar ? String.fromCodePoint(this.text.codePointAt(this.cur)!) : ' ';
        line = line.slice(0, at) + cursor(ch) + (onChar ? line.slice(at + ch.length) : '') + (this.empty ? placeholder : '');
      }
      out.push(line);
    }
    return out;
  }
}
