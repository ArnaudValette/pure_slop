export type RGB = [number, number, number];
export type Cell = string | [string, unknown] | null | undefined | false | 0;

export interface SceneCtx {
  w: number; h: number; cx: number; cy: number;
  beat: number; lvl: number; bar: number; phase: string; section: string;
  rnd(x: number, y: number): number;
  hash(a: number, b?: number, c?: number): number;
  noise(x: number, y: number, z?: number): number;
  mem: Record<string, unknown>;
  t: number;
}

export interface Scene {
  name: string;
  code: string;
  fn: (x: number, y: number, t: number, s: SceneCtx) => Cell;
  phases?: string[];
  builtin?: boolean;
}

const NAMED: Record<string, RGB> = {
  red: [255, 60, 80], green: [60, 255, 140], blue: [80, 140, 255], cyan: [0, 230, 255], magenta: [255, 60, 220],
  yellow: [255, 230, 60], orange: [255, 150, 40], white: [240, 240, 240], pink: [255, 120, 190], purple: [170, 90, 255],
  black: [20, 20, 20], grey: [130, 130, 130], gray: [130, 130, 130],
};

export function hsl(h: number, s = 1, l = 0.55): RGB {
  h = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}

export function toRgb(c: unknown): RGB | undefined {
  if (c === undefined || c === null) return undefined;
  if (typeof c === 'number' && Number.isFinite(c)) return hsl(c);
  if (Array.isArray(c) && c.length >= 3) return [0, 1, 2].map((i) => Math.max(0, Math.min(255, Math.round(Number(c[i]) || 0)))) as RGB;
  if (typeof c === 'string') {
    const n = NAMED[c.toLowerCase()];
    if (n) return n;
    const m = /^#?([0-9a-f]{6})$/i.exec(c);
    if (m) { const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 255, v & 255]; }
  }
  return undefined;
}

export function hash(a: number, b = 0, c = 0): number {
  const n = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return n - Math.floor(n);
}

export function noise(x: number, y: number, z = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const sm = (v: number) => v * v * (3 - 2 * v);
  const fx = sm(x - xi), fy = sm(y - yi), fz = sm(z - zi);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), fx), l(c(0, 1, 0), c(1, 1, 0), fx), fy),
    l(l(c(0, 0, 1), c(1, 0, 1), fx), l(c(0, 1, 1), c(1, 1, 1), fx), fy),
    fz,
  );
}

export const BUILTIN_SCENES: Record<string, string> = {
  rain: `(floor(t*12) + x*7) % (s.h+6) === y ? '│' : s.rnd(x,y) < .02 + s.lvl*.03 ? '·' : ''`,
  pulse: `abs(hypot((x-s.cx)/2, y-s.cy) - (t*20) % (s.h*2)) < .8 + s.beat ? '◆' : ''`,
  static: `s.rnd(x,y) < s.lvl*.35 + s.beat*.2 ? '▓▒░'[floor(s.rnd(x,y)*30) % 3] : ''`,
  glitch: `s.rnd(x,y) < .1 + s.beat*.2 ? String.fromCharCode(0x2580 + floor(s.rnd(x,y)*31)) : ''`,
  scroll: `s.hash(floor(x + t*25), y) < .04 ? '─' : ''`,
  flash: `s.beat > .4 && s.rnd(x,y) < .3 ? '█' : ''`,
  waves: `abs(y - (s.cy + sin(x/6 + t*3) * (s.h/3) * (.3 + s.lvl))) < .6 ? '~' : ''`,
  plasma: `const v = sin(x/8 + t) + sin(y/4 + t*1.3) + sin((x+y)/10 + t*.7) + sin(hypot(x-s.cx, (y-s.cy)*2)/6 - t*2);
    return [' .:-=+*#%@'[floor((v+4)/8*9.99)], v*40 + t*30]`,
  tunnel: `const dx = (x-s.cx)/2, dy = y-s.cy, r = hypot(dx, dy) + .01;
    if (r < 1.5) return '';
    const v = floor(40/r + t*6) + floor(atan2(dy, dx)/PI*6 + t);
    return [v % 2 ? '░' : '▒', v*20 + t*50]`,
  matrix: `const sp = 1 + s.hash(x,0,0)*2, head = (t*6*sp + s.hash(x,1,0)*99) % (s.h + 10), d = head - y;
    if (x % 2 || d < 0 || d >= 7) return '';
    const g = 'abcdefghijklmnopqrstuvwxyz0123456789$+-*/=%#&<>';
    return [g[floor(s.hash(x, y, floor(t*10))*g.length)], d < 1 ? '#ddffdd' : [0, 255 - d*30, 70]]`,
  bars: `const n = floor(x/3), top = (s.hash(n, 0, floor(t*8))*.5 + s.lvl*.8 + s.beat*.3) * s.h;
    return x % 3 < 2 && s.h - y <= top ? ['█', n*15 + t*20] : ''`,
  stars: `const z = (s.hash(x,y,0) + t*.4) % 1;
    return s.hash(x,y,1) < .035 ? [z > .85 ? '✦' : z > .5 ? '+' : '.', [200+z*55, 200+z*55, 255]] : ''`,
  fire: `const v = s.noise(x/5, y/2.5 + t*4, t*.5) * (y/s.h) * 1.7 + s.beat*.15;
    return v > .4 ? [' .:*#@'[min(5, floor((v-.4)*12))], [255, min(255, (v-.3)*300), 30]] : ''`,
  ripple: `const d = hypot((x-s.cx)/2, y-s.cy);
    return sin(d - t*6) * cos(d*.3) > .6 - s.lvl*.5 ? ['○', 200 + d*4] : ''`,
  checker: `const on = (floor(x/6 + t*2) + floor(y/3)) % 2 === 0;
    return on === (floor(t*2) % 2 === 0) && s.rnd(x,y) < .5 + s.beat*.5 ? ['▚', t*40] : ''`,
};

export function compileScene(name: string, code: string): Scene['fn'] {
  const body = /\breturn\b/.test(code) ? code : `return (${code});`;
  let fn: Scene['fn'];
  try {
    fn = new Function('x', 'y', 't', 's', `with (Math) { ${body} }`) as Scene['fn'];
  } catch (e: any) {
    throw new Error(`scene "${name}" does not parse: ${e?.message ?? e}`);
  }
  const ctx = makeCtx(40, 12);
  const t0 = performance.now();
  for (const t of [0, 1.37, 9.5]) {
    ctx.t = t;
    for (let y = 0; y < 12; y++) for (let x = 0; x < 40; x++) {
      let v: Cell;
      try { v = fn(x, y, t, ctx); } catch (e: any) { throw new Error(`scene "${name}" throws at x=${x} y=${y} t=${t}: ${e?.message ?? e}`); }
      if (v && typeof v !== 'string' && !Array.isArray(v)) throw new Error(`scene "${name}" must return a string, ['char', color] or '' (got ${typeof v})`);
    }
  }
  const per = (performance.now() - t0) / (40 * 12 * 3);
  if (per > 0.02) throw new Error(`scene "${name}" is too slow (${(per * 1000).toFixed(1)}µs per cell, keep it under ~20µs)`);
  return fn;
}

export function makeCtx(w: number, h: number): SceneCtx {
  const ctx: SceneCtx = {
    w, h, cx: w / 2, cy: h / 2, beat: 0, lvl: 0, bar: 0, phase: 'silence', section: 'groove', t: 0,
    rnd: (x, y) => hash(x, y, Math.floor(ctx.t * 8)),
    hash, noise, mem: {},
  };
  return ctx;
}

/** Study mode's backdrop: a few faint dots that come and go slowly, deaf to the beat.
 *  Not part of the rotation. */
export const STUDY_SCENE: Scene = {
  name: 'study', code: '', builtin: true,
  fn: (x, y, t) => {
    if (hash(x, y, 3) < 0.985) return null;
    const glow = 0.5 + 0.5 * Math.sin(t * 0.4 + hash(x, y, 5) * 6.28);
    return ['·', [40 + 30 * glow, 48 + 34 * glow, 70 + 50 * glow]];
  },
};

export class Scenes {
  map = new Map<string, Scene>();
  constructor() {
    for (const [name, code] of Object.entries(BUILTIN_SCENES)) this.map.set(name, { name, code, fn: compileScene(name, code), builtin: true });
  }

  define(name: string, code: string, phases?: string[]): Scene {
    const sc: Scene = { name, code, fn: compileScene(name, code), phases: phases?.length ? phases : undefined };
    this.map.set(name, sc);
    return sc;
  }

  coverage(name: string): number {
    const sc = this.map.get(name);
    if (!sc) return 0;
    const ctx = makeCtx(60, 16);
    ctx.beat = 0.5; ctx.lvl = 0.5;
    let inked = 0, total = 0;
    for (const t of [0.4, 2.9, 11.3]) {
      ctx.t = t;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 60; x++, total++) {
        const v = sc.fn(x, y, t, ctx);
        const ch = Array.isArray(v) ? v[0] : v;
        if (ch && String(ch).trim()) inked++;
      }
    }
    return inked / total;
  }

  get(name?: string) { return name ? this.map.get(name) : undefined; }
  remove(name: string) { this.map.delete(name); }
  names() { return [...this.map.keys()]; }

  pick(phase: string, not?: string): string {
    const all = [...this.map.values()];
    const bound = all.filter((s) => s.phases?.includes(phase));
    const pool = bound.length ? bound : all.filter((s) => !s.phases).flatMap((s) => (s.builtin ? [s] : [s, s]));
    const choices = pool.length > 1 ? pool.filter((s) => s.name !== not) : pool;
    return choices[Math.floor(Math.random() * choices.length)]?.name ?? 'rain';
  }
}
