// The voice of one lesson step, at the human's pace: pause it, hear a sentence again, step back or
// ahead. The picture follows: it is put back to how it stood before the sentence, then plays on.
// The whole step stays written on screen, so a missed word can be read.

import { wrap } from './picture/scene.ts';
import type { Line } from './voice/mc.ts';

export type Control = 'toggle' | 'pause' | 'previous' | 'repeat' | 'next' | { to: number };
export type Playing = 'speaking' | 'paused' | 'done';

/** A step's text as it stands, for the screen. */
export interface Script {
  sentences: string[];
  /** the sentence being said, or the last one that was */
  at: number;
  state: Playing;
  /** absent: the text is only there to be read (new steps are being written) */
  control?: (c: Control) => void;
}

/** What a narration needs around it. */
export interface Reciter {
  /** `started` is called as each line begins to sound; resolves once the last one has. */
  speak(lines: Line[], started: (index: number) => void): Promise<unknown>;
  hush(): void;
  /** Put the picture as it stands before sentence `i`. */
  rewind(i: number): void;
  /** Sentence `i` begins. */
  act(i: number): void;
  show(script: Script): void;
}

export class Narration {
  at = 0;
  state: Playing = 'speaking';
  private sentences: string[];
  /** which telling is current: whatever an earlier one still reports is ignored */
  private run = 0;
  private closed = false;
  private lines: Line[];
  private room: Reciter;

  constructor(lines: Line[], room: Reciter) {
    this.lines = lines;
    this.room = room;
    this.sentences = lines.map((l) => l.text);
  }

  /** Speak from sentence `from` to the end of the step, after whatever is already being said. */
  play(from = 0) {
    const run = ++this.run;
    this.at = Math.max(0, Math.min(this.lines.length - 1, from));
    const first = this.at;
    this.state = 'speaking';
    this.room.rewind(first);
    this.publish();
    this.room.speak(this.lines.slice(first), (i) => {
      if (run !== this.run) return;
      this.at = first + i;
      this.room.act(this.at);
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
    if (c === 'pause' || (c === 'toggle' && this.state === 'speaking')) return this.pause();
    // resuming starts the sentence over: half a sentence is no help
    const to = typeof c === 'object' ? c.to : c === 'previous' ? this.at - 1 : c === 'next' ? this.at + 1 : this.at;
    if (c === 'next' && to >= this.lines.length) return;
    this.room.hush();
    this.play(to);
  }

  /** The step is over: its text stays readable, its controls go. */
  close() {
    this.closed = true;
    this.run++;
    this.state = 'done';
    this.room.show({ sentences: this.sentences, at: this.at, state: this.state });
  }

  private pause() {
    if (this.state !== 'speaking') return;
    this.run++;
    this.room.hush();
    this.state = 'paused';
    this.publish();
  }

  private end(run: number) {
    if (run !== this.run) return;
    this.state = 'done';
    this.publish();
  }

  private publish() {
    this.room.show({ sentences: this.sentences, at: this.at, state: this.state, control: (c) => this.control(c) });
  }
}

export interface ScriptRow {
  text: string;
  /** which sentence the row belongs to; none: the gap between two */
  sentence?: number;
}

/**
 * The rows of a step's text that fit in `height`, the current sentence among them (with what came
 * just before it, when there is room). Sentences are set apart by a blank row if everything fits.
 */
export function scriptRows({ sentences, at }: Pick<Script, 'sentences' | 'at'>, width: number, height: number) {
  const blocks = sentences.map((s, i) => wrap(s, Math.max(8, width)).map((text): ScriptRow => ({ text, sentence: i })));
  const tight = blocks.flat();
  const airy = blocks.flatMap((b, i): ScriptRow[] => (i ? [{ text: '' }, ...b] : b));
  const all = airy.length <= height ? airy : tight;
  const start = all.findIndex((r) => r.sentence === at);
  const size = blocks[at]?.length ?? 0;
  // a third of the room for what came before, never at the price of the current sentence
  const lead = Math.max(0, Math.min(Math.floor(height / 3), height - size));
  const top = Math.max(0, Math.min(all.length - height, start - lead));
  return { rows: all.slice(top, top + height), above: top > 0, below: top + height < all.length, total: airy.length };
}
