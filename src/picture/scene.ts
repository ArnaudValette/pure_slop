// A picture, described by what is in it rather than where the pixels go: named objects, a few
// variables, and the actions a spoken sentence can carry. Pure data: nothing here draws.

import { compile, type Vars } from './expr.ts';

export interface Curve { id: string; f: string; label?: string; hidden?: boolean }
/** Rectangles under f between `from` and `to`; their count `n` may be a variable. */
export interface Bars {
  id: string; f: string; from: number | string; to: number | string; n: number | string;
  sample?: 'left' | 'mid' | 'right'; hidden?: boolean;
}
/** A box of a diagram. `at` is a grid cell [column, row], for when the automatic place won't do. */
export interface Box { id: string; label: string; at?: [number, number]; hidden?: boolean }
export interface Arrow { id: string; from: string; to: string; label?: string; hidden?: boolean }
export type Thing = { id: string; hidden?: boolean } & (
  | { kind: 'formula'; tex: string }
  | { kind: 'text'; text: string }
  | { kind: 'plot'; x: [number, number]; y: [number, number]; curves?: Curve[]; bars?: Bars[] }
  | { kind: 'diagram'; nodes: Box[]; arrows?: Arrow[]; direction?: 'right' | 'down' }
  /** `header: false`: the first row is an ordinary one */
  | { kind: 'table'; rows: string[][]; header?: boolean }
  /** lines of a project file; `lines` and `first` (the number of the first one) are read from it by the app */
  | { kind: 'code'; file: string; from?: number; to?: number; search?: string; lines?: string[]; first?: number }
);
export const CODE_LINES = 30;
const TABLE_ROWS = 12, TABLE_COLUMNS = 6;
export interface Scene {
  vars?: Vars;
  /** variables that only take whole values while they move */
  whole?: string[];
  objects: Thing[];
}
/** What happens when a sentence starts. */
export interface Action {
  show?: string[];
  hide?: string[];
  /** what is highlighted from now on: ids, "formula.mark", "bars.3" for one rectangle, "table.2" for a row, "table.2.1" for a cell, "code.12" or "code.12-18" for lines */
  lit?: string[];
  /** variables move to these values */
  set?: Vars;
  /** how long that movement takes */
  seconds?: number;
}
export interface State { vars: Vars; hidden: string[]; lit: string[] }

const ID = /^[A-Za-z][\w-]*$/;
const inside = (o: Thing) => o.kind === 'plot' ? [...(o.curves ?? []), ...(o.bars ?? [])]
  : o.kind === 'diagram' ? [...o.nodes, ...(o.arrows ?? [])] : [];
const parts = (scene: Scene) => scene.objects.flatMap((o) => [o, ...inside(o)]);

export const start = (scene: Scene): State => ({
  vars: { ...scene.vars }, hidden: parts(scene).filter((p) => p.hidden).map((p) => p.id), lit: [],
});

export function apply(state: State, { show = [], hide = [], lit, set }: Action): State {
  const hidden = new Set(state.hidden);
  for (const id of show) hidden.delete(id);
  for (const id of hide) hidden.add(id);
  return { vars: { ...state.vars, ...set }, hidden: [...hidden], lit: lit ?? state.lit };
}

export const duration = (action: Action) => (action.set ? Math.max(0, Math.min(20, action.seconds ?? 1.5)) : 0);

/** The state a fraction `t` of the way through an action. Everything but the variables changes at once. */
export function between(scene: Scene, from: State, action: Action, t: number): State {
  const to = apply(from, action);
  if (t >= 1) return to;
  const s = Math.max(0, t) ** 2 * (3 - 2 * Math.max(0, t));
  for (const [name, end] of Object.entries(action.set ?? {})) {
    const begin = from.vars[name];
    // a count going from 4 to 100 should linger on the small values: move by ratios then
    const ratios = begin > 0 && end > 0 && Math.max(begin / end, end / begin) > 5;
    const value = ratios ? begin * (end / begin) ** s : begin + (end - begin) * s;
    to.vars[name] = scene.whole?.includes(name) ? Math.round(value) : value;
  }
  return to;
}

/** Break text into rows of at most `width` characters. */
export function wrap(text: string, width: number): string[] {
  const rows: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = rows.at(-1);
    if (last !== undefined && last.length + word.length < width) rows[rows.length - 1] = `${last} ${word}`;
    else rows.push(word);
  }
  return rows;
}

/** Replace \val{expr} and \val[digits]{expr} with the value. */
export function fill(template: string, vars: Vars): string {
  return template.replace(/\\val(?:\[(\d)\])?\{([^{}]*)\}/g, (_, digits, source) => {
    const value = compile(source, Object.keys(vars))(vars);
    if (digits !== undefined) return value.toFixed(Number(digits));
    return String(Math.round(value * 1000) / 1000);
  });
}

/** Replace \mark{name}{tex} by its content, coloured when `name` is lit. */
export function mark(tex: string, lit: (name: string) => boolean, color: string): string {
  const open = /\\mark\{([\w-]+)\}\{/.exec(tex);
  if (!open) return tex;
  const start = open.index + open[0].length;
  let depth = 1, i = start;
  for (; i < tex.length && depth; i++) {
    if (tex[i] === '\\') i++;
    else if (tex[i] === '{') depth++;
    else if (tex[i] === '}') depth--;
  }
  if (depth) throw new Error(`\\mark{${open[1]}} is not closed`);
  const inside = mark(tex.slice(start, i - 1), lit, color);
  const body = lit(open[1]) ? `{\\color{${color}}{${inside}}}` : `{${inside}}`;
  return tex.slice(0, open.index) + body + mark(tex.slice(i), lit, color);
}

/** Throw if the picture can't be drawn as described. */
export function checkScene(scene: Scene): void {
  if (!scene.objects.length) throw new Error('the picture has no objects');
  const vars = Object.keys(scene.vars ?? {});
  for (const name of scene.whole ?? []) if (!vars.includes(name)) throw new Error(`"${name}" is not a variable`);
  const seen = new Set<string>();
  for (const part of parts(scene)) {
    if (!ID.test(part.id)) throw new Error(`"${part.id}" is not a valid id (letters, digits, - and _)`);
    if (seen.has(part.id)) throw new Error(`two things are called "${part.id}"`);
    seen.add(part.id);
  }
  for (const o of scene.objects) {
    if (o.kind === 'formula') fill(o.tex, scene.vars ?? {});
    else if (o.kind === 'text') fill(o.text, scene.vars ?? {});
    else if (o.kind === 'diagram') checkDiagram(o, scene.vars ?? {});
    else if (o.kind === 'table') {
      const fail = (why: string) => { throw new Error(`table "${o.id}": ${why}`); };
      const columns = o.rows[0]?.length;
      if (!columns) fail('it is empty');
      if (o.rows.length > TABLE_ROWS || columns > TABLE_COLUMNS) fail(`the limit is ${TABLE_ROWS} rows and ${TABLE_COLUMNS} columns`);
      if (o.rows.some((row) => row.length !== columns)) fail('every row needs the same number of cells');
      for (const cell of o.rows.flat()) fill(cell, scene.vars ?? {});
    } else if (o.kind === 'code') {
      if (!o.lines?.length) throw new Error(`code "${o.id}": no lines were read from ${o.file}`);
      if (o.lines.length > CODE_LINES) throw new Error(`code "${o.id}": ${o.lines.length} lines, show ${CODE_LINES} at most`);
    } else {
      if (!(o.x[1] > o.x[0] && o.y[1] > o.y[0])) throw new Error(`plot "${o.id}": a range is empty`);
      for (const c of o.curves ?? []) compile(c.f, [...vars, 'x']);
      for (const b of o.bars ?? []) {
        compile(b.f, [...vars, 'x']);
        for (const v of [b.from, b.to, b.n]) compile(v, vars);
      }
    }
  }
}

function checkDiagram(d: Extract<Thing, { kind: 'diagram' }>, vars: Vars): void {
  const fail = (why: string) => { throw new Error(`diagram "${d.id}": ${why}`); };
  if (!d.nodes.length) fail('it has no boxes');
  const boxes = new Set(d.nodes.map((n) => n.id));
  const cells = d.nodes.flatMap((n) => (n.at ? [n.at.join(',')] : []));
  if (new Set(cells).size < cells.length) fail('two boxes are "at" the same cell');
  for (const n of d.nodes) fill(n.label, vars);
  for (const a of d.arrows ?? []) {
    for (const end of [a.from, a.to]) if (!boxes.has(end)) fail(`arrow "${a.id}" points at "${end}", which is not one of its boxes`);
    if (a.from === a.to) fail(`arrow "${a.id}" starts and ends on the same box`);
    fill(a.label ?? '', vars);
  }
}

/** Can "thing.part[.more]" be lit? */
function lights(thing: Thing, part: string, more: string[]): boolean {
  const count = (s: string) => (/^[1-9]\d*$/.test(s) ? Number(s) : NaN);
  if (thing.kind === 'table') {
    const rows = thing.rows.length - (thing.header === false ? 0 : 1);
    return count(part) <= rows && (!more.length || (more.length === 1 && count(more[0]) <= thing.rows[0].length));
  }
  if (more.length) return false;
  if (thing.kind === 'formula') return thing.tex.includes(`\\mark{${part}}`);
  if (thing.kind !== 'code') return false;
  const range = /^(\d+)(?:-(\d+))?$/.exec(part);
  if (!range) return false;
  const first = thing.first ?? 1, last = first + (thing.lines?.length ?? 0) - 1;
  const from = Number(range[1]), to = Number(range[2] ?? range[1]);
  return from >= first && to <= last && from <= to;
}

/** Throw if an action names something the picture doesn't have. */
export function checkAction(scene: Scene, action: Action): void {
  const all = parts(scene);
  const ids = new Set(all.map((p) => p.id));
  for (const id of [...(action.show ?? []), ...(action.hide ?? [])]) if (!ids.has(id)) throw new Error(`nothing is called "${id}"`);
  for (const ref of action.lit ?? []) {
    const [id, part, ...more] = ref.split('.');
    const thing = scene.objects.find((o) => o.id === id);
    const fits = part === undefined ? ids.has(id)
      : thing ? lights(thing, part, more)
        : !more.length && /^\d+$/.test(part) && all.some((p) => p.id === id && 'n' in p);
    if (!fits) throw new Error(`nothing to light is called "${ref}"`);
  }
  for (const name of Object.keys(action.set ?? {})) {
    if (!Object.hasOwn(scene.vars ?? {}, name)) throw new Error(`"${name}" is not a variable`);
  }
}
