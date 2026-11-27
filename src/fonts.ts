// Terminal typography: one tiny bitmap font drawn in many ways, plus the odd alphabets hiding in Unicode.
//
// A word becomes a "sprite": a list of inked cells. The TUI stamps sprites over the running scene,
// moves them (see MOTIONS) and paints them (see PALETTES). Everything here is pure: no terminal, no model.
import { cw } from './editor.ts';

export interface Ink {
  x: number; y: number; ch: string;
  /** letter index, for per-letter motion and colour */
  i: number;
  /** drop shadow: painted darker */
  shade?: boolean;
}
export interface Sprite { w: number; h: number; ink: Ink[] }

// 5 rows per glyph, "#" is a pixel.
const GLYPHS: Record<string, string> = {
  A: '.##. #..# #### #..# #..#', B: '###. #..# ###. #..# ###.', C: '.### #... #... #... .###', D: '###. #..# #..# #..# ###.',
  E: '#### #... ###. #... ####', F: '#### #... ###. #... #...', G: '.### #... #.## #..# .###', H: '#..# #..# #### #..# #..#',
  I: '### .#. .#. .#. ###', J: '..## ...# ...# #..# .##.', K: '#..# #.#. ##.. #.#. #..#', L: '#... #... #... #... ####',
  M: '#...# ##.## #.#.# #...# #...#', N: '#...# ##..# #.#.# #..## #...#', O: '.##. #..# #..# #..# .##.',
  P: '###. #..# ###. #... #...', Q: '.##. #..# #..# #.#. .#.#', R: '###. #..# ###. #.#. #..#', S: '.### #... .##. ...# ###.',
  T: '##### ..#.. ..#.. ..#.. ..#..', U: '#..# #..# #..# #..# .##.', V: '#...# #...# #...# .#.#. ..#..',
  W: '#...# #...# #.#.# ##.## #...#', X: '#...# .#.#. ..#.. .#.#. #...#', Y: '#...# .#.#. ..#.. ..#.. ..#..',
  Z: '#### ...# .##. #... ####',
  0: '.##. #.## ##.# #..# .##.', 1: '.#. ##. .#. .#. ###', 2: '###. ...# .##. #... ####', 3: '###. ...# .##. ...# ###.',
  4: '#..# #..# #### ...# ...#', 5: '#### #... ###. ...# ###.', 6: '.##. #... ###. #..# .##.', 7: '#### ...# ..#. .#.. .#..',
  8: '.##. #..# .##. #..# .##.', 9: '.##. #..# .### ...# .##.',
  ' ': '.. .. .. .. ..', '.': '. . . . #', ',': '.. .. .. .# #.', '!': '# # # . #', '?': '###. ...# .##. .... .#..',
  '-': '... ... ### ... ...', '+': '... .#. ### .#. ...', '*': '... #.# .#. #.# ...', '/': '...# ..#. .#.. #... ....',
  ':': '. # . # .', "'": '# # . . .', '"': '#.# #.# ... ... ...', '_': '.... .... .... .... ####', '=': '... ### ... ### ...',
  '<': '..# .#. #.. .#. ..#', '>': '#.. .#. ..# .#. #..', '(': '.# #. #. #. .#', ')': '#. .# .# .# #.',
  '#': '.#.#. ##### .#.#. ##### .#.#.', '&': '.#.. #.#. .#.. #.#. .#.#', '%': '#..# ...# ..#. .#.. #..#', '$': '.### #.#. .##. .#.# ###.',
  '♥': '.#.#. ##### ##### .###. ..#..', '★': '..#.. ##### .###. .#.#. #...#',
};
const BITS = new Map(Object.entries(GLYPHS).map(([c, g]) => [c, g.split(' ').map((r) => [...r].map((p) => p === '#'))]));

/** The word as one pixel grid; `owner` remembers which letter each column belongs to. */
function bitmap(text: string): { px: boolean[][]; owner: number[] } {
  const px: boolean[][] = [[], [], [], [], []];
  const owner: number[] = [];
  [...text.toUpperCase()].forEach((c, i) => {
    const g = BITS.get(c);
    if (!g) return;
    if (owner.length) { for (const row of px) row.push(false); owner.push(i); }
    for (let y = 0; y < 5; y++) px[y].push(...g[y]);
    for (let x = 0; x < g[0].length; x++) owner.push(i);
  });
  return { px, owner };
}

type Big = (text: string) => Sprite;

/** Every pixel becomes `scale` columns; `glyph` decides what is drawn there. */
function pixels(text: string, scale: number, glyph: (px: number, py: number, sub: number, on: (dx: number, dy: number) => boolean, i: number) => string,
  opts: { shadow?: string; slant?: boolean } = {}): Sprite {
  const { px, owner } = bitmap(text);
  const cells = new Map<string, Ink>();
  const letters = [...text.toUpperCase()];
  const lit = (x: number, y: number) => !!px[y]?.[x];
  for (let y = 0; y < 5; y++) for (let x = 0; x < owner.length; x++) {
    if (!px[y][x]) continue;
    for (let s = 0; s < scale; s++) {
      const cx = x * scale + s + (opts.slant ? 4 - y : 0);
      const ch = glyph(x, y, s, (dx, dy) => lit(x + dx, y + dy), owner[x]) || letters[owner[x]];
      cells.set(`${cx},${y}`, { x: cx, y, ch, i: owner[x] });
      const key = `${cx + 1},${y + 1}`;
      if (opts.shadow && !cells.has(key)) cells.set(key, { x: cx + 1, y: y + 1, ch: opts.shadow, i: owner[x], shade: true });
    }
  }
  return { w: owner.length * scale + (opts.shadow ? 1 : 0) + (opts.slant ? 4 : 0), h: opts.shadow ? 6 : 5, ink: [...cells.values()] };
}

/** Half blocks: two pixel rows per text row, one column per pixel. Compact: 3 rows tall. */
function mini(text: string): Sprite {
  const { px, owner } = bitmap(text);
  const ink: Ink[] = [];
  for (let row = 0; row < 3; row++) for (let x = 0; x < owner.length; x++) {
    const up = !!px[row * 2]?.[x], down = !!px[row * 2 + 1]?.[x];
    if (up || down) ink.push({ x, y: row, ch: up && down ? '█' : up ? '▀' : '▄', i: owner[x] });
  }
  return { w: owner.length, h: 3, ink };
}

const BIG: Record<string, Big> = {
  block: (t) => pixels(t, 2, () => '█'),
  shadow: (t) => pixels(t, 2, () => '█', { shadow: '░' }),
  fade: (t) => pixels(t, 2, (_x, y) => '██▓▒░'[y]),
  slant: (t) => pixels(t, 2, (_x, _y, s) => (s ? '▌' : '▐'), { slant: true }),
  bricks: (t) => pixels(t, 2, (_x, _y, s) => (s ? ']' : '[')),
  dots: (t) => pixels(t, 2, (_x, _y, s) => (s ? ' ' : '●')),
  /** drawn with its own letters */
  self: (t) => pixels(t, 2, () => ''),
  /** wireframe: box characters following the stroke */
  wire: (t) => pixels(t, 2, (_x, _y, s, on) => {
    const h = on(-1, 0) || on(1, 0), v = on(0, -1) || on(0, 1);
    if (s) return on(1, 0) ? '═' : ' ';
    return h && v ? '╬' : h ? '═' : v ? '║' : '◆';
  }),
  mini,
};

/** Unicode letter-like alphabets: one text row, spaced out. `null` = leave the character alone. */
const range = (upper: number, lower: number, digit?: number, holes: Record<string, string> = {}) => (c: string): string => {
  if (holes[c]) return holes[c];
  const k = c.codePointAt(0)!;
  if (k >= 65 && k <= 90) return String.fromCodePoint(upper + k - 65);
  if (k >= 97 && k <= 122) return String.fromCodePoint(lower + k - 97);
  if (digit !== undefined && k >= 48 && k <= 57) return String.fromCodePoint(digit + k - 48);
  return c;
};
const table = (from: string, to: string) => { const m = new Map([...from].map((c, i) => [c, [...to][i]])); return (c: string) => m.get(c.toLowerCase()) ?? c; };
const flipTable = table('abcdefghijklmnopqrstuvwxyz.!?', 'ɐqɔpǝɟƃɥᴉɾʞlɯuodbɹsʇnʌʍxʎz˙¡¿');

const ALPHABETS: Record<string, (c: string) => string> = {
  gothic: range(0x1d56c, 0x1d586),
  script: range(0x1d4d0, 0x1d4ea),
  double: range(0x1d538, 0x1d552, 0x1d7d8, { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }),
  typewriter: range(0x1d670, 0x1d68a, 0x1d7f6),
  bubble: range(0x24b6, 0x24d0),
  smallcaps: table('abcdefghijklmnopqrstuvwxyz', 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ'),
  upside: flipTable,
};

export const FONTS = [...Object.keys(BIG), ...Object.keys(ALPHABETS), 'plain'];

function alphabet(text: string, font: string): Sprite {
  const map = Object.hasOwn(ALPHABETS, font) ? ALPHABETS[font] : undefined;
  let chars = [...text].map((c) => (map ? map(c) : c));
  if (font === 'upside') chars.reverse();
  const ink: Ink[] = [];
  let x = 0;
  // alphabets breathe (a space between letters); plain text is left as typed
  const gap = map ? 1 : 0;
  chars.forEach((ch, i) => {
    const cp = ch.codePointAt(0)!;
    const wd = cp < 0x20 || (cp >= 0x7f && cp < 0xa0) ? 0 : cw(cp);
    if (!wd) return;
    if (ch !== ' ') ink.push({ x, y: 0, ch, i });
    x += wd + gap;
  });
  return { w: Math.max(0, x - gap), h: 1, ink };
}

/** Greedy word wrap by rendered width; null if a single word cannot fit. */
function wrapBy(text: string, maxW: number, width: (s: string) => number): string[] | null {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (width(word) > maxW) return null;
    const next = line ? `${line} ${word}` : word;
    if (width(next) <= maxW) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

/** Stack rows of sprites, each centred. */
export function stackSprites(parts: Sprite[], gap: number): Sprite {
  const w = Math.max(0, ...parts.map((p) => p.w));
  const ink: Ink[] = [];
  let y = 0, letters = 0;
  for (const p of parts) {
    const dx = Math.floor((w - p.w) / 2);
    for (const k of p.ink) ink.push({ ...k, x: k.x + dx, y: k.y + y, i: k.i + letters });
    letters += Math.max(0, ...p.ink.map((k) => k.i + 1));
    y += p.h + gap;
  }
  return { w, h: Math.max(0, y - gap), ink };
}

/**
 * Lay a phrase out in a font inside maxW × maxH. "/" forces a line break.
 * A font that doesn't fit falls back to mini, then to a plain spaced line, so something always shows.
 */
export function render(text: string, font: string, maxW: number, maxH: number): Sprite {
  const forced = text.split(/\s*\/\s+|\s+\/\s*/).filter(Boolean);
  // accents are dropped to their base letter; text a bitmap font can't fully draw stays in plain type
  const clean = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');
  const drawable = [...clean(forced.join('')).toUpperCase()].every((c) => BITS.has(c));
  const big = (f: string) => Object.hasOwn(BIG, f);
  const chain = big(font) ? (drawable ? [font, 'mini', 'plain'] : ['plain']) : [font, 'plain'];
  for (const f of chain) {
    const draw = (s: string) => (big(f) ? BIG[f](clean(s)) : alphabet(s, f));
    const parts: Sprite[] = [];
    let fits = true;
    for (const chunk of forced) {
      const lines = wrapBy(chunk, maxW, (s) => draw(s).w);
      if (!lines) { fits = false; break; }
      parts.push(...lines.map(draw));
    }
    if (!fits) continue;
    const sp = stackSprites(parts, 1);
    if (sp.h <= maxH && sp.ink.length) return sp;
  }
  // still too much: as many plain lines as there is room for
  const rows = wrapBy(text, maxW, (s) => alphabet(s, 'plain').w) ?? [text.slice(0, Math.max(1, Math.floor(maxW / 2)))];
  return stackSprites(rows.slice(0, Math.max(1, maxH)).map((l) => alphabet(l, 'plain')), 0);
}

/** ASCII art as a sprite: spaces are see-through, control and zero-width characters are skipped. */
export function artSprite(art: string): Sprite {
  const lines = art.split('\n');
  const ink: Ink[] = [];
  let w = 0, i = 0;
  lines.forEach((line, y) => {
    let x = 0;
    for (const ch of line) {
      const cp = ch.codePointAt(0)!;
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || !cw(cp)) continue;
      if (ch !== ' ') ink.push({ x, y, ch, i: i++ >> 2 });
      x += cw(cp);
    }
    w = Math.max(w, x);
  });
  return { w, h: lines.length, ink };
}

// ── motion: where each inked cell goes at a given moment ──────────────────────
export interface Moment { t: number; /** seconds since the words appeared */ age: number; beat: number; w: number }
/** Offset from the resting position (and an optional replacement character); null = hidden right now. */
export type Move = (k: Ink, m: Moment) => { dx: number; dy: number; ch?: string } | null;

const frac = (a: number, b = 0) => { const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return n - Math.floor(n); };
const still = { dx: 0, dy: 0 };
const NOISE = '▓▒░#%&@$*+=?!<>/\\|';

export const MOTIONS: Record<string, Move> = {
  still: () => still,
  wave: (k, m) => ({ dx: 0, dy: Math.round(Math.sin(k.i * 0.9 + m.t * 5) * 1.4) }),
  bounce: (k, m) => ({ dx: 0, dy: k.i % 2 ? -Math.round(m.beat * 2) : Math.round(m.beat) }),
  glitch: (k, m) => {
    const tick = Math.floor(m.t * 10);
    const torn = frac(k.y, tick) < 0.08 + m.beat * 0.2;
    return { dx: torn ? Math.round((frac(tick, k.y) - 0.5) * 10) : 0, dy: 0, ch: frac(k.x * 7 + k.y, tick) < 0.04 ? NOISE[Math.floor(frac(k.x, tick) * NOISE.length)] : undefined };
  },
  /** letters typed one by one */
  type: (k, m) => (k.i < m.age * 9 ? still : null),
  /** letters drop in from above */
  drop: (k, m) => {
    const left = Math.max(0, 1 - (m.age - k.i * 0.09) * 1.6);
    return left >= 1 ? null : { dx: 0, dy: -Math.round(left * left * 12) };
  },
  /** dust flying together */
  assemble: (k, m) => {
    const left = Math.max(0, 1 - m.age / 1.8) ** 2;
    return { dx: Math.round((frac(k.x, k.y) - 0.5) * 80 * left), dy: Math.round((frac(k.y, k.x + 3) - 0.5) * 20 * left), ch: left > 0.2 ? '·' : undefined };
  },
  /** marquee, right to left */
  scroll: (k, m) => ({ dx: Math.round(m.w - ((m.age * 18) % (m.w * 2))), dy: 0 }),
  /** rows swim sideways */
  liquid: (k, m) => ({ dx: Math.round(Math.sin(k.y * 0.8 + m.t * 4) * 3 * (0.4 + m.beat)), dy: 0 }),
};

// ── paint ─────────────────────────────────────────────────────────────────────
type RGB = [number, number, number];
export type Paint = (k: Ink, t: number) => RGB;

const mix = (a: RGB, b: RGB, f: number): RGB => [0, 1, 2].map((j) => Math.round(a[j] + (b[j] - a[j]) * f)) as RGB;
/** A looping gradient through the stops, sliding across the word. */
export function gradient(stops: RGB[], speed = 0.35): Paint {
  return (k, t) => {
    const p = (((k.x * 0.025 + k.y * 0.07 - t * speed) % 1) + 1) % 1 * stops.length;
    const j = Math.floor(p);
    return mix(stops[j % stops.length], stops[(j + 1) % stops.length], p - j);
  };
}

export const PALETTES: Record<string, RGB[]> = {
  rainbow: [[255, 60, 80], [255, 180, 40], [240, 255, 60], [60, 255, 150], [60, 190, 255], [190, 90, 255]],
  fire: [[255, 40, 20], [255, 140, 0], [255, 230, 80]],
  ice: [[230, 250, 255], [90, 200, 255], [70, 100, 255]],
  acid: [[180, 255, 0], [0, 255, 180], [255, 0, 200]],
  candy: [[255, 120, 190], [255, 220, 240], [130, 220, 255]],
  gold: [[255, 215, 90], [255, 250, 220], [190, 130, 30]],
  vapor: [[255, 90, 220], [120, 100, 255], [0, 230, 255]],
  chrome: [[250, 250, 255], [120, 130, 160], [200, 220, 255]],
};
