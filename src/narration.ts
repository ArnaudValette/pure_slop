// The voice of one lesson step, at the human's pace: pause it, play from any word, step back or
// ahead. Where the voice is in its sound is the one clock: the picture is posed from it.
// The whole step stays written on screen, so a missed word can be read.

import { wrap } from './picture/scene.ts';
import type { Line, Timing } from './voice/mc.ts';

export type Control = 'toggle' | 'pause' | 'previous' | 'repeat' | 'next' | { to: number; word?: number };
export type Playing = 'speaking' | 'paused' | 'done';

/** A step's text as it stands, for the screen. */
export interface Script {
  /** each one's words separated by single spaces */
  sentences: string[];
  /** the sentence being said, or the last one that was */
  at: number;
  state: Playing;
  /** the word of that sentence being said, or where it will resume */
  word(): number;
  /** absent: the text is only there to be read (new steps are being written) */
  control?: (c: Control) => void;
}

/** What a narration needs around it. */
export interface Reciter {
  /** Say these, the first one from its word `from`. `started` is called as each line begins to sound; resolves once the last one has. */
  speak(lines: Line[], from: number, started: (index: number, timing?: Timing) => void): Promise<unknown>;
  hush(): void;
  /** Put the picture as it stands before sentence `i`, or `seconds` into it. */
  rewind(i: number, seconds?: number): void;
  /** Sentence `i` begins; `clock` says how many seconds into it the voice is. */
  act(i: number, clock?: () => number): void;
  show(script: Script): void;
}

/** The word being said `seconds` into a sentence whose words start at these times. */
export function wordAt(words: number[], seconds: number): number {
  // a hair of lead: a sentence resumed at a word begins just before it
  return Math.max(0, words.findLastIndex((start) => start <= seconds + 0.05));
}

export class Narration {
  at = 0;
  /** where in sentence `at` the voice was last asked to go, or stopped */
  word = 0;
  state: Playing = 'speaking';
  private sentences: string[];
  /** which telling is current: whatever an earlier one still reports is ignored */
  private run = 0;
  private closed = false;
  /** where the voice is, once the current sentence sounds */
  private sound?: Timing;
  /** the word times of the sentences heard so far */
  private times: number[][] = [];
  private lines: Line[];
  private room: Reciter;

  constructor(lines: Line[], room: Reciter) {
    this.lines = lines;
    this.room = room;
    this.sentences = lines.map((l) => l.text.trim().split(/\s+/).join(' '));
  }

  /** Speak from a word of sentence `from` to the end of the step, after whatever is already being said. */
  play(from = 0, word = 0) {
    const run = ++this.run;
    const first = Math.max(0, Math.min(this.lines.length - 1, from));
    this.at = first;
    this.word = word;
    this.sound = undefined;
    this.state = 'speaking';
    this.room.rewind(first, word ? this.times[first]?.[word] : undefined);
    this.publish();
    this.room.speak(this.lines.slice(first), word, (i, timing) => {
      if (run !== this.run) return;
      this.at = first + i;
      if (i) this.word = 0;
      this.sound = timing;
      if (timing?.words.length) this.times[this.at] = timing.words;
      // starting in the middle, the sentence's movement is played from before it, further along
      if (!i && word) this.room.rewind(first);
      this.room.act(this.at, timing && (() => timing.heard()));
      this.publish();
    }).then(
      () => this.end(run),
      () => { // without a voice the picture must still get there
        if (run !== this.run) return;
        this.room.rewind(this.lines.length);
        this.end(run);
      },
    );
  }

  control(c: Control) {
    if (this.closed) return;
    if (c === 'pause') return this.pause();
    if (c === 'toggle') {
      if (this.state === 'speaking') return this.pause();
      // resume at the word the voice stopped on; once the step is over, hear the sentence again
      return this.restart(this.at, this.state === 'paused' ? this.word : 0);
    }
    if (typeof c === 'object') return this.restart(c.to, c.word);
    if (c === 'next' && this.at + 1 >= this.lines.length) return;
    this.restart(c === 'previous' ? this.at - 1 : c === 'next' ? this.at + 1 : this.at);
  }

  /** The step is over: its text stays readable, its controls go. */
  close() {
    this.word = this.heard();
    this.closed = true;
    this.run++;
    this.sound = undefined;
    this.state = 'done';
    this.room.show(this.script());
  }

  private restart(at: number, word = 0) {
    this.room.hush();
    this.play(at, word);
  }

  private heard(): number {
    return this.sound?.words.length && this.state === 'speaking' ? wordAt(this.sound.words, this.sound.heard()) : this.word;
  }

  private pause() {
    if (this.state !== 'speaking') return;
    const sound = this.sound;
    const word = this.heard();
    // in the breath after a sentence, what comes next is the following one
    const over = !!sound && sound.heard() >= sound.length && this.at + 1 < this.lines.length;
    this.run++;
    this.room.hush();
    this.state = 'paused';
    this.sound = undefined;
    if (over) {
      this.at++;
      this.word = 0;
      this.room.rewind(this.at);
    } else {
      this.word = word;
      // the picture stops where the voice will take up again
      if (sound) this.room.rewind(this.at, sound.words[word] ?? 0);
    }
    this.publish();
  }

  private end(run: number) {
    if (run !== this.run) return;
    this.word = this.heard();
    this.state = 'done';
    this.publish();
  }

  private script(): Script {
    return { sentences: this.sentences, at: this.at, state: this.state, word: () => this.heard() };
  }

  private publish() {
    this.room.show({ ...this.script(), control: (c) => this.control(c) });
  }
}

export interface ScriptRow {
  text: string;
  /** which sentence the row belongs to; none: the gap between two */
  sentence?: number;
  /** where the row begins in its sentence */
  start: number;
}

/**
 * A step's text cut into rows of `width`. Sentences are set apart by a blank row if everything
 * fits in `height`.
 */
export function layout(sentences: string[], width: number, height: number) {
  const blocks = sentences.map((s, i) => {
    let start = 0;
    return wrap(s, Math.max(8, width)).map((text): ScriptRow => {
      const row = { text, sentence: i, start };
      start += text.length + 1;
      return row;
    });
  });
  const tight = blocks.flat();
  const airy = blocks.flatMap((b, i): ScriptRow[] => (i ? [{ text: '', start: 0 }, ...b] : b));
  return { rows: airy.length <= height ? airy : tight, blocks, total: airy.length };
}

/**
 * The rows of a step's text that fit in `height`, the current sentence among them (with what came
 * just before it, when there is room).
 */
export function scriptRows({ sentences, at }: Pick<Script, 'sentences' | 'at'>, width: number, height: number) {
  const { rows: all, blocks, total } = layout(sentences, width, height);
  const start = all.findIndex((r) => r.sentence === at);
  const size = blocks[at]?.length ?? 0;
  // a third of the room for what came before, never at the price of the current sentence
  const lead = Math.max(0, Math.min(Math.floor(height / 3), height - size));
  const top = Math.max(0, Math.min(all.length - height, start - lead));
  return { rows: all.slice(top, top + height), above: top > 0, below: top + height < all.length, total };
}
