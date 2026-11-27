// The Hype Man: keeps the mic warm over every phase of the set, for (almost) nothing.
//
// Whenever nobody has said anything for a while, the hype man drops a short ad-lib about the
// moment: the work while the agent is busy, "your move" while it waits, "pick one" under a
// question, a whisper over a lullaby. Lines come from a tiny side call (Haiku) that writes a
// *batch* of ad-libs per phase; they are then dripped out one at a time, and go round again
// when there is nothing new to write.
//
// Absolutely cheap by construction:
// - ~150-token system prompt, ~150-token context (the phase, the request, the last few tool calls), ~120 tokens out;
// - one call yields ~8 lines; busy phases get a new batch only when the activity changed, at most
//   `maxCallsPerTurn` per turn; every other phase gets one batch per turn;
// - calls are at least `minCallSec` seconds apart, never two in flight;
// - built-in lines cover the mic until a batch lands, so nothing waits on the model;
// - only once the mic has been idle for `gapBars` bars, and never over silence;
// - filler lines are dropped the instant the real DJ performs.
// Roughly $0.0005 per call on Haiku: a long turn costs well under a cent, an idle set costs nothing.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Line, MC } from './mc.ts';
import { words } from './sing.ts';
import { makeMelody, type Key } from '../music/key.ts';

const RULES = `You are the hype man of a live techno set built around a coding agent.
Write 8 short ad-libs (4 to 9 words each) for the moment described, from the facts given.
Rhythmic, playful, a little cocky, rhymes welcome. Vary them: some about the task, some about the moment, some pure vibe.
Words a text-to-speech voice can say: no symbols, no code, no file extensions; say "main dot t s", not "main.ts".
Never invent results (do not claim tests pass or the bug is fixed).
Output one ad-lib per line, nothing else.`;

/** What each phase is about: what the model is told, and the built-in lines used until it answers. */
const MOMENTS: Record<string, { brief: string; stock: string[] }> = {
  busy: {
    brief: 'The agent is working right now.',
    stock: ['We are cooking, keep it locked.', 'Hands on the code, feet on the floor.', 'Work in motion, feel that bass.'],
  },
  busy_long: {
    brief: 'The agent has been working for a long while. Keep the room patient.',
    stock: ['Long one tonight, stay with me.', 'Deep in the mix, still digging.', 'Good things take a few more bars.'],
  },
  waiting: {
    brief: 'The agent finished its turn. The floor belongs to the human: hype them to type what is next.',
    stock: ['Your move, the floor is yours.', 'Type it in, we drop it live.', 'Decks are hot, what is next?'],
  },
  question: {
    brief: 'A question is on screen. Hype the human to pick an answer, without choosing for them.',
    stock: ['Pick one, the crowd is waiting.', 'Your call, press it on the beat.', 'Answer up, then we roll.'],
  },
  lullaby: {
    brief: 'A soft lullaby is wrapping up the work. Gentle, quiet, soothing ad-libs.',
    stock: ['Easy now, let it settle.', 'Soft and slow, all is calm.', 'Rest your eyes, the night is kind.'],
  },
};
/** A phase the agent invented. */
const momentOf = (phase: string) => MOMENTS[phase] ?? {
  brief: `The set is in a moment called "${phase.replace(/_/g, ' ')}".`,
  stock: ['Keep it moving, keep it live.', 'Feel that one, right there.', 'We stay on the beat.'],
};
const isBusy = (phase: string) => phase === 'busy' || phase === 'busy_long';
/** Both busy phases talk about the same work: they share one batch. */
const crateOf = (phase: string) => (isBusy(phase) ? 'busy' : phase);

export interface HypeOpts {
  model?: string; cwd?: string;
  /** key of the playing loop, so sung ad-libs land in tune (none → the line is rapped) */
  keyOf?: () => Key | undefined;
}

export class HypeMan {
  enabled = true;
  model: string;
  /** bars of silence before an ad-lib; busy_long uses half */
  gapBars = 4;
  /** share of ad-libs that are sung on a melody in the loop's key (the rest are rapped) */
  singChance = 0.75;
  /** voice for sung ad-libs (female range a3..c5) and for rapped ones */
  singVoice = 'af_nicole';
  rapVoice = 'am_puck';
  minCallSec = 25;
  maxCallsPerTurn = 4;
  calls = 0;
  sung = 0;
  costUsd = 0;
  onStatus: (m: string) => void = () => {};

  private cwd?: string;
  private keyOf: () => Key | undefined;
  private mc: MC;
  /** the batch written for each phase, and how many of its lines have been said */
  private crates = new Map<string, { lines: string[]; said: number }>();
  /** built-in lines said so far, to go round them */
  private stockSaid = 0;
  private inFlight = false;
  private lastCallAt = 0;
  /** calls spent on busy phases this turn */
  private busyCalls = 0;
  /** other phases that already had their batch this turn */
  private asked = new Set<string>();
  private turn = 0;
  private request = '';
  private activity: string[] = [];
  /** activity count the last busy batch was written for */
  private writtenFor = -1;
  private activityCount = 0;
  private phase = '';
  private phaseAt = 0;

  constructor(mc: MC, opts: HypeOpts = {}) {
    this.mc = mc;
    this.model = opts.model ?? 'claude-haiku-5-5';
    this.cwd = opts.cwd;
    this.keyOf = opts.keyOf ?? (() => undefined);
  }

  /** A new turn: fresh context, fresh budget. */
  turnStart(request: string) {
    this.request = request.slice(0, 300);
    this.activity = [];
    this.crates.clear();
    this.asked.clear();
    this.turn++;
    this.busyCalls = 0;
    this.writtenFor = -1;
    this.activityCount = 0;
    this.phaseAt = Date.now();
  }

  /** Something happened (a tool call). Kept short: only the last few matter. */
  note(what: string) {
    if (!what) return;
    this.activity.push(what.slice(0, 100));
    if (this.activity.length > 6) this.activity.shift();
    this.activityCount++;
  }

  /** Call on every bar, whatever is playing. */
  onBar(deckPhase: string, barSeconds: number) {
    const phase = deckPhase.replace(/_soft$/, '');
    if (phase !== this.phase) { this.phase = phase; this.phaseAt = Date.now(); }
    if (!this.enabled || !this.mc.idle || phase === 'silence') return;
    const gap = phase === 'busy_long' ? this.gapBars / 2 : this.gapBars;
    const quietBars = (Date.now() - Math.max(this.mc.quietSince, this.phaseAt)) / 1000 / barSeconds;
    // write a little ahead of time so a fresh line lands on schedule
    const crate = this.crates.get(crateOf(phase));
    if (quietBars >= gap - 2&& (!crate || crate.said >= crate.lines.length)) void this.refill(phase);
    if (quietBars < gap) return;
    this.sung++;
    void this.mc.perform([this.line(this.nextLine(phase), phase)], { filler: true }).catch(() => {});
  }

  /** The phase's batch, round and round; built-in lines while there is none. */
  private nextLine(phase: string) {
    const crate = this.crates.get(crateOf(phase));
    if (crate) return crate.lines[crate.said++ % crate.lines.length];
    const { stock } = momentOf(phase);
    return stock[this.stockSaid++ % stock.length];
  }

  /** Mostly sung (a fresh melody in the loop's key, with a harmony), sometimes rapped.
   *  Over a lullaby it only whispers. */
  private line(text: string, phase: string): Line {
    if (phase === 'lullaby') return { text, voice: this.singVoice, style: 'whisper' };
    const key = this.keyOf();
    const n = words(text).length;
    if (key && n && n <= 10 && Math.random() < this.singChance) {
      return { text, voice: this.singVoice, melody: makeMelody(n, key, 57, 72), key: key.name, harmony: Math.random() < 0.5 };
    }
    return { text, voice: this.rapVoice, style: phase === 'busy_long' ? 'rap' : 'whisper' };
  }

  private async refill(phase: string) {
    if (this.inFlight || Date.now() - this.lastCallAt < this.minCallSec * 1000) return;
    if (isBusy(phase)) {
      if (this.busyCalls >= this.maxCallsPerTurn) return;
      if (this.writtenFor === this.activityCount && this.busyCalls > 0) return; // nothing new to talk about
      this.busyCalls++;
    } else {
      if (this.asked.has(phase)) return;
      this.asked.add(phase);
    }
    this.inFlight = true;
    this.lastCallAt = Date.now();
    this.calls++;
    const turn = this.turn;
    const forCount = this.activityCount;
    try {
      const did = this.activity.map((a) => `- ${a}`).join('\n') || '- (nothing yet)';
      const lines = parseLines(await this.write(
        `The moment: ${momentOf(phase).brief}\nThe human asked: "${this.request}"\nThe agent ${isBusy(phase) ? 'just did' : 'did'}:\n${did}`));
      if (lines.length && turn === this.turn) { // a batch about the last turn is stale
        this.crates.set(crateOf(phase), { lines, said: 0 });
        if (isBusy(phase)) this.writtenFor = forCount;
      }
      this.onStatus(`🎤 hype man wrote ${lines.length} ad-libs for ${phase} · $${this.costUsd.toFixed(4)} so far`);
    } catch (e: any) {
      this.onStatus(`🎤 hype man failed: ${e?.message ?? e}`);
    } finally {
      this.inFlight = false;
    }
  }

  /** One side call to the tiny model. */
  private async write(prompt: string): Promise<string> {
    const q = query({
      prompt,
      options: {
        model: this.model, cwd: this.cwd, systemPrompt: RULES,
        tools: [], maxTurns: 1, settingSources: [], persistSession: false, stderr: () => {},
      },
    });
    let text = '';
    for await (const m of q as AsyncIterable<any>) {
      if (m.type === 'assistant') {
        for (const b of m.message.content ?? []) if (b.type === 'text') text += b.text;
      } else if (m.type === 'result' && typeof m.total_cost_usd === 'number') {
        this.costUsd += m.total_cost_usd;
      }
    }
    return text;
  }
}

/** One ad-lib per line; drop numbering, bullets, quotes and anything too long or too code-like. */
export function parseLines(text: string): string[] {
  return text.split('\n')
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/^["“]|["”]$/g, '').trim())
    .filter((l) => l && l.split(/\s+/).length <= 14 && !/[{}<>`=/\\]/.test(l))
    .slice(0, 10);
}
