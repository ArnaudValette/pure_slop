// The focus mood: fixed beds (no model writes them, so beat rates are what they say) and a
// deep voice that drops a short cue now and then.
import type { Deck } from './deck.ts';
import type { MC } from '../voice/mc.ts';

/** 15 Hz (beta) while working, slower (alpha) when the floor is the human's. */
export const FOCUS_LOOPS: Record<string, string> = {
  busy: `stack(
  s("brown").gain(.34),
  note("f3").s("binaural").hz(15).gain(.2),
  note("<f2 f2 f2 f2 d2 d2 c2 c2>").s("om").attack(1.5).gain(.2)
)`,
  busy_long: `stack(
  s("brown").gain(.3),
  s("pink").gain(.07),
  note("d3").s("binaural").hz(14).gain(.2),
  note("<d2 d2 d2 d2 c2 c2 c2 c2>").s("om").attack(1.5).gain(.18)
)`,
  waiting: `stack(
  s("brown").gain(.24),
  note("f3").s("binaural").hz(10).gain(.16),
  note("<f2 f2 c2 c2>").s("om").attack(2).gain(.12)
)`,
  question: `stack(
  s("brown").gain(.18),
  note("c3").s("binaural").hz(10).gain(.14)
)`,
  lesson: `stack(
  s("brown").gain(.24),
  note("f3").s("binaural").hz(12).gain(.15)
)`,
};

export async function installFocus(deck: Deck) {
  for (const [phase, code] of Object.entries(FOCUS_LOOPS)) {
    const name = phase + '_focus';
    if (!deck.loops.has(name)) {
      await deck.setLoop({ phase: name, code, bpm: 60, drive: 0, evolve: 0, note: 'built-in focus bed', author: 'built-in' });
    }
  }
}

const CUES = [
  'One thing at a time.', 'Breathe out. Settle in.', 'Soft eyes. Steady mind.', 'Stay with this line.',
  'Slow breath. Clear head.', 'Nothing else is needed now.', 'Drift, notice, and come back.',
];

/** Takes the hype man's place in the focus mood. */
export class Guide {
  enabled = true;
  /** bars of silence before a cue (a bar lasts 4 seconds in the built-in beds) */
  everyBars = 16;
  private next = 0;
  private deck: Deck;
  private mc: MC;

  constructor(deck: Deck, mc: MC) { this.deck = deck; this.mc = mc; }

  /** Call on every bar. */
  onBar(phase: string) {
    if (!this.enabled || this.deck.mood !== 'focus' || !this.mc.idle) return;
    // a question, a lesson or a song has the floor
    if (!['busy', 'busy_long', 'waiting'].includes(phase)) return;
    if ((Date.now() - this.mc.quietSince) / 1000 < this.everyBars * this.deck.barSeconds()) return;
    const text = CUES[this.next++ % CUES.length];
    void this.mc.perform([{ text }], { filler: true }).catch(() => {});
  }
}
