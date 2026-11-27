// The lesson player: a lesson is a list of steps, and the human sets the pace.
//
//   step = say    what the voice says
//          code   what the board shows while it says it
//          sketch   ...or a drawing in characters
//          picture  ...or a real picture, which each sentence can change as it starts
//          check  an optional question with a right answer
//
// Moving around (next, back, again) happens right here, instantly. Anything that needs new
// material (simpler, deeper, a question, a wrong answer) goes back to Claude, which edits the
// steps and resumes.

import { SKETCH_WIDTH, type Sketch, type Spot } from './board.ts';
import { CODE_LINES, apply, between, checkAction, checkScene, duration, start, wrap,type Action, type Scene, type State, type Thing } from './picture/scene.ts';
import { Narration, type Script } from './narration.ts';
import type { Trail } from './trail.ts';
import type { Line, Timing } from './voice/mc.ts';

export type CodeRef = Spot & { file: string };
export interface PictureRef { title: string; scene: Scene }
/** What a step puts on the board. */
export type Slide = CodeRef | Sketch | PictureRef;
export interface Check { question: string; choices: string[]; answer: string }
/** A spoken line, and what happens on the picture when it starts. */
export type Sentence = Line & { do?: Action };
export interface Step {
  say: Sentence[]; code?: CodeRef; sketch?: Sketch; picture?: PictureRef; caption?: string; check?: Check;
  /** added along the way to answer the human: not part of the planned path (set by the player) */
  detour?: boolean;
  /** the opening step that shows the whole path: it is not one of the stops */
  map?: boolean;
}
/** A step as written: a drawing or picture already sent may be named without its content. */
export type Draft = Omit<Step, 'sketch' | 'picture'> & {
  sketch?: Omit<Sketch, 'lines'> & { lines?: string[] };
  picture?: { title: string; scene?: Scene };
};

/** Reads the lines a "code" object of a picture points at. */
export type ReadCode = (file: string, spot: { from?: number; to?: number; search?: string }) => Promise<{ file: string; from: number; lines: string[] }>;

/** Put the project's own lines into every "code" object of the new scenes: never copied by hand. */
export async function readCode(steps: Draft[], read: ReadCode): Promise<Draft[]> {
  return Promise.all(steps.map(async (step, i) => {
    const scene = step.picture?.scene;
    if (!scene?.objects.some((o) => o.kind === 'code')) return step;
    const objects = await Promise.all(scene.objects.map(async (o): Promise<Thing> => {
      if (o.kind !== 'code') return o;
      try {
        const { file, from, lines } = await read(o.file, { from: o.from, to: o.to, search: o.search });
        if (lines.length > CODE_LINES) throw new Error(`${lines.length} lines of ${file}, show ${CODE_LINES} at most (give "from" and "to")`);
        return { ...o, file, first: from, lines };
      } catch (e: any) { throw new Error(`step ${i + 1}: ${e.message}`); }
    }));
    return { ...step, picture: { ...step.picture!, scene: { ...scene, objects } } };
  }));
}

const slideOf = (step: Step): Slide | undefined => step.picture ?? step.sketch ?? step.code;
export const isPicture = (slide: Slide): slide is PictureRef => 'scene' in slide;

/** Give every drawing its lines and every picture its scene, from the latest step before it that had them. */
export function completeSketches(steps: Draft[], earlier: Step[] = []): Step[] {
  const known = new Map(earlier.flatMap(({ sketch }) => (sketch ? [[sketch.title, sketch.lines] as const] : [])));
  const scenes = new Map(earlier.flatMap(({ picture }) => (picture ? [[picture.title, picture.scene] as const] : [])));
  return steps.map(({ sketch, picture, ...rest }, i) => {
    const step: Step = rest;
    if (sketch) {
      const lines = sketch.lines ?? known.get(sketch.title);
      if (!lines) throw new Error(`step ${i + 1}: no lines yet for the drawing "${sketch.title}"`);
      known.set(sketch.title, lines);
      step.sketch = { ...sketch, lines };
    }
    if (picture) {
      const scene = picture.scene ?? scenes.get(picture.title);
      if (!scene) throw new Error(`step ${i + 1}: no scene yet for the picture "${picture.title}"`);
      scenes.set(picture.title, scene);
      step.picture = { title: picture.title, scene };
    }
    return step;
  });
}

/** The first step of a lesson: where it leads, why in this order, and the stops on the way. */
export function mapStep(goal: string, why: string, steps: Step[]): Step {
  // the board takes one-cell characters only
  const tidy = (s: string) => s.replace(/[^\x20-\x7e -ɏͰ-Ͽ‐-⋿]/g, '?').replace(/\s+/g, ' ').trim();
  const block = (s: string) => wrap(tidy(s), 62).map((row) => `    ${row}`);
  const stops = steps.map((s, i) => `    ${String(i + 1).padStart(2)}. ${tidy(s.caption ?? s.say[0].text)}`.slice(0, SKETCH_WIDTH));
  const lines = ['  AFTER THIS YOU CAN', ...block(goal), '', '  WHY IN THIS ORDER', ...block(why), '', '  THE STOPS', ...stops];
  return {
    caption: 'The map',
    map: true,
    sketch: { title: 'map', lines },
    say: [{ text: `After this you can ${goal.replace(/\.$/, '')}.` }, { text: why }],
  };
}

/** What the player needs from the app. */
export interface Classroom {
  /** Throw if this can't be put on the board. */
  locate(slide: Slide, states?: State[]): Promise<unknown>;
  /** Put the step's code, drawing or picture (in this state) on the board; none: clear the board. */
  show(slide: Slide | undefined, caption: string, state?: State, trail?: Trail): Promise<unknown>;
  /** Do something on the picture that is showing; its movement follows `clock` (seconds since it began), if given. */
  act(action: Action, clock?: () => number): void;
  /** Put the picture that is showing straight into this state. */
  pose(state: State): void;
  /** The step's text, to be kept on screen, and where the voice is in it. */
  script(script: Script): void;
  /** `started` is called as each line begins to sound; `next` is what will likely be said after; `from` is the word of the first line to start at. */
  speak(lines: Line[], started: (index: number, timing?: Timing) => void, next?: Line[], from?: number): Promise<unknown>;
  /** Cut the voice. */
  hush(): void;
  /** Offer choices (one keypress) or a typed reply. null: interrupted. */
  ask(question: string, choices: string[]): Promise<string | null>;
}

export const STEP_CONTROLS = ['next', 'back', 'again', 'simpler', 'deeper', 'stop'];
export const CHECK_CONTROLS = ['back', 'again', 'simpler', 'skip', 'stop'];
const RESERVED = new Set([...STEP_CONTROLS, ...CHECK_CONTROLS]);
const FILLER = new Set(['ok', 'okay', 'yes', 'yeah', 'alright', 'so', 'and', 'then', 'please', 'thanks']);

/** "Okay, next" typed out means the control "next". Anything with more to it is left as typed. */
function asControl(reply: string, controls: string[]): string {
  const words = reply.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLER.has(w));
  return words.length === 1 && controls.includes(words[0]) ? words[0] : reply;
}

/** Why the player handed control back. */
export type Outcome =
  | { why: 'finished' | 'stop' | 'cancelled' }
  | { why: 'simpler' | 'deeper' }
  | { why: 'question' | 'wrong'; answer: string };

/** Reject a lesson that would break halfway through. */
export async function validate(steps: Step[], room: Pick<Classroom, 'locate'>) {
  for (const [i, step] of steps.entries()) {
    const { check, picture } = step;
    const fail = (why: string) => { throw new Error(`step ${i + 1}: ${why}`); };
    if ([step.code, step.sketch, step.picture].filter(Boolean).length > 1) fail('show code, a drawing or a picture: only one');
    const actions = step.say.flatMap((line) => (line.do ? [line.do] : []));
    if (actions.length && !picture) fail('a sentence with "do" needs the step to name its picture');
    if (picture) {
      try {
        checkScene(picture.scene);
        for (const action of actions) checkAction(picture.scene, action);
      } catch (e: any) { fail(e.message); }
    }
    const slide = slideOf(step);
    if (slide) {
      // a picture is tried in every state this step takes it through
      const states = picture && actions.reduce((all, a) => [...all, apply(all.at(-1)!, a)], [start(picture.scene)]);
      await room.locate(slide, states).catch((e) => fail(e.message));
    }
    if (!check) continue;
    if (!check.choices.includes(check.answer)) fail('the answer must be one of the choices');
    const taken = check.choices.find((c) => RESERVED.has(c));
    if (taken) fail(`"${taken}" is a player control, word that choice differently`);
  }
}

/** Everything the voice says in a step. */
const linesOf = ({ say, check }: Step): Line[] => (check ? [...say, { text: check.question, style: 'hook' }] : say);

/** A step that counts on the map. */
const isStop = (s: Step) => !s.detour && !s.map;

export class Lesson {
  readonly title: string;
  steps: Step[];
  /** index of the current step */
  at = 0;
  /** what the human will be able to do; empty: no map to keep on screen */
  readonly goal: string;

  constructor(title: string, steps: Step[], goal = '') {
    this.title = title;
    this.steps = [...steps];
    this.goal = goal;
  }

  /** Where we are on the map; none on the opening map itself, which shows it all. */
  get trail(): Trail | undefined {
    const step = this.steps[this.at];
    if (!this.goal || step.map) return;
    return {
      goal: this.goal.replace(/\.$/, ''),
      stops: this.steps.filter(isStop).map((s) => s.caption ?? s.say[0].text),
      at: Math.max(0, this.reached - 1),
      detour: !!step.detour,
    };
  }

  /** How many stops the planned path has: the opening map and detours aside. */
  get length() { return this.steps.filter(isStop).length; }

  /** How many stops we have come to, the current one included. */
  private get reached() { return this.steps.slice(0, this.at + 1).filter(isStop).length; }

  /** Where we are: "3/8" on the planned path, "3/8 · detour 1/2" off it, "map" before the first stop. */
  get progress(): string {
    const { reached } = this;
    const main = reached ? `${reached}/${this.length}` : 'map';
    if (!this.steps[this.at].detour) return main;
    let from = this.at, to = this.at;
    while (this.steps[from - 1]?.detour) from--;
    while (this.steps[to + 1]?.detour) to++;
    return `${main} · detour ${this.at - from + 1}/${to - from + 1}`;
  }

  /** Swap the current step for new ones (a simpler telling). With nothing of its own to show, the first keeps its board. */
  replace([first, ...rest]: Step[]) {
    const old = this.steps[this.at];
    const kept = slideOf(first) ? {} : { code: old.code, sketch: old.sketch, picture: old.picture };
    const head = { ...first, ...kept, detour: old.detour, map: old.map };
    this.steps.splice(this.at, 1, head, ...rest.map((s) => ({ ...s, detour: true })));
  }

  /**
   * Take a detour after the current step and move on to it (a deeper look, an answer).
   * Detours don't stack: what was left of an earlier one here is dropped.
   */
  insertAfter(steps: Step[]) {
    let end = this.at + 1;
    while (this.steps[end]?.detour) end++;
    this.steps.splice(this.at + 1, end - this.at - 1, ...steps.map((s) => ({ ...s, detour: true })));
    this.at++;
  }

  /** What is on the board at a step: its own, else the latest before it. The planned path ignores detours' boards. */
  private slideAt(i: number): Slide | undefined {
    const { detour } = this.steps[i];
    const step = this.steps.slice(0, i + 1).findLast((s) => slideOf(s) && (detour || !s.detour));
    return step && slideOf(step);
  }

  /** A picture as it stands when step `i` begins: everything the earlier steps did to it. */
  private stateAt(i: number, { title, scene }: PictureRef): State {
    const { detour } = this.steps[i];
    return this.steps.slice(0, i)
      .filter((s) => s.picture?.title === title && (detour || !s.detour))
      .flatMap((s) => s.say.flatMap((line) => (line.do ? [line.do] : [])))
      .reduce(apply, start(scene));
  }

  /** Play from the current step until the lesson ends or needs Claude. */
  async play(room: Classroom): Promise<Outcome> {
    while (true) {
      const step = this.steps[this.at];
      const { check } = step;
      const { progress } = this;
      const slide = this.slideAt(this.at);
      const state = slide && isPicture(slide) ? this.stateAt(this.at, slide) : undefined;
      await room.show(slide, `${progress} · ${step.caption ?? this.title}`, state, this.trail);

      // the controls are up while the voice is still talking: no need to wait for the end
      const lines = linesOf(step);
      const after = this.steps[this.at + 1];
      const picture = slide && isPicture(slide) ? slide : undefined;
      const narration = new Narration(lines, {
        speak: (some, from, started) => room.speak(some, started, after && linesOf(after), from),
        hush: () => room.hush(),
        rewind: (i, seconds) => {
          if (!picture) return;
          const before = step.say.slice(0, i).reduce((s, line) => (line.do ? apply(s, line.do) : s), state!);
          const action = step.say[i]?.do;
          if (seconds === undefined || !action) return room.pose(before);
          const length = duration(action);
          room.pose(length ? between(picture.scene, before, action, seconds / length) : apply(before, action));
        },
        act: (i, clock) => { const action = step.say[i]?.do; if (action) room.act(action, clock); },
        show: (script) => room.script(script),
      });
      narration.play();
      const controls = check ? CHECK_CONTROLS : STEP_CONTROLS;
      const reply = await room.ask(
        check ? `${progress} · ${check.question}` : `${progress} · ${this.title}`,
        check ? [...check.choices, ...controls] : controls,
      );
      narration.close();
      room.hush();

      if (reply === null) return { why: 'cancelled' };
      const answer = check?.choices.includes(reply) ? reply : asControl(reply, controls);
      if (answer === 'again') continue;
      if (answer === 'back') { this.at = Math.max(0, this.at - 1); continue; }
      if (answer === 'stop') return { why: 'stop' };
      if (answer === 'simpler' || (answer === 'deeper' && !check)) return { why: answer };

      if (check && check.choices.includes(answer)) {
        if (answer !== check.answer) return { why: 'wrong', answer };
        room.speak([{ text: 'Yes, that is right.', style: 'hook' }], () => {}).catch(() => {});
      } else if (answer !== (check ? 'skip' : 'next')) {
        return { why: 'question', answer };
      }

      if (this.at === this.steps.length - 1) return { why: 'finished' };
      this.at++;
    }
  }
}
