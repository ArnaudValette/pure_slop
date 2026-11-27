// The Hype Man: keeps the mic warm during long busy stretches, for (almost) nothing.
//
// When the agent is working and nobody has said anything for a while, the hype man drops a short
// ad-lib about what's going on ("still in the engine, still in the synth…"). Lines come from a tiny
// side call (Haiku) that writes a *batch* of ad-libs at once; they are then dripped out one at a
// time, so one call feeds minutes of vocals.
//
// Absolutely cheap by construction:
// - ~150-token system prompt, ~150-token context (the request + the last few tool calls), ~120 tokens out;
// - one call yields ~8 lines; a new call only when the buffer is empty AND the activity changed;
// - at most `maxCallsPerTurn` calls per turn, at least `minCallSec` seconds apart, never two in flight;
// - only while a turn is running and the mic has been idle for `gapBars` bars;
// - filler lines are dropped the instant the real DJ performs.
// Roughly $0.0005 per call on Haiku: a 10-minute turn costs well under a cent.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Line, MC } from './mc.ts';
import { words } from './sing.ts';
import { makeMelody, type Key } from '../music/key.ts';

const RULES = `You are the hype man of a live techno set while a coding agent works in the background.
Write 8 short ad-libs (4 to 9 words each) about what the agent is doing right now, from the facts given.
Rhythmic, playful, a little cocky, rhymes welcome. Vary them: some about the task, some about the wait, some pure vibe.
Words a text-to-speech voice can say: no symbols, no code, no file extensions; say "main dot t s", not "main.ts".
Never invent results (do not claim tests pass or the bug is fixed).
Output one ad-lib per line, nothing else.`;

export interface HypeOpts {
  model?: string; cwd?: string;
  /** key of the playing loop, so sung ad-libs land in tune (none → the line is rapped) */
  keyOf?: () => Key | undefined;
}

export class HypeMan {
  enabled = true;
  model: string;
  /** bars of silence before an ad-lib (busy); busy_long uses half */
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
  private buffer: string[] = [];
  private inFlight = false;
  private lastCallAt = 0;
  private turnCalls = 0;
  private request = '';
  private activity: string[] = [];
  /** activity count the current buffer was written for */
  private writtenFor = -1;
  private activityCount = 0;
  private turnAt = 0;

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
    this.buffer = [];
    this.turnCalls = 0;
    this.writtenFor = -1;
    this.activityCount = 0;
    this.turnAt = Date.now();
  }

  /** Something happened (a tool call). Kept short: only the last few matter. */
  note(what: string) {
    if (!what) return;
    this.activity.push(what.slice(0, 100));
    if (this.activity.length > 6) this.activity.shift();
    this.activityCount++;
  }

  /** Call on every bar while the turn runs. */
  onBar(phase: string, barSeconds: number) {
    if (!this.enabled || !this.mc.idle) return;
    if (phase !== 'busy' && phase !== 'busy_long') return;
    const gap = phase === 'busy_long' ? this.gapBars / 2 : this.gapBars;
    const quietBars = (Date.now() - Math.max(this.mc.quietSince, this.turnAt)) / 1000 / barSeconds;
    // top up the buffer a little ahead of time so the line lands on schedule
    if (quietBars >= gap - 2 && !this.buffer.length) void this.refill();
    if (quietBars < gap || !this.buffer.length) return;
    const text = this.buffer.shift()!;
    this.sung++;
    void this.mc.perform([this.line(text, phase)], { filler: true }).catch(() => {});
  }

  /** Mostly sung (a fresh melody in the loop's key, with a harmony), sometimes rapped. */
  private line(text: string, phase: string): Line {
    const key = this.keyOf();
    const n = words(text).length;
    if (key && n && n <= 10 && Math.random() < this.singChance) {
      return { text, voice: this.singVoice, melody: makeMelody(n, key, 57, 72), key: key.name, harmony: Math.random() < 0.5 };
    }
    return { text, voice: this.rapVoice, style: phase === 'busy_long' ? 'rap' : 'whisper' };
  }

  private async refill() {
    if (this.inFlight || this.turnCalls >= this.maxCallsPerTurn) return;
    if (this.writtenFor === this.activityCount && this.turnCalls > 0) return; // nothing new to talk about
    if (Date.now() - this.lastCallAt < this.minCallSec * 1000) return;
    this.inFlight = true;
    this.lastCallAt = Date.now();
    this.turnCalls++;
    this.calls++;
    const forCount = this.activityCount;
    try {
      const prompt = `The human asked: "${this.request}"\nThe agent just did:\n${this.activity.map((a) => `- ${a}`).join('\n') || '- (thinking)'}`;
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
      const lines = parseLines(text);
      if (lines.length) { this.buffer = lines; this.writtenFor = forCount; }
      this.onStatus(`🎤 hype man wrote ${lines.length} ad-libs · $${this.costUsd.toFixed(4)} so far`);
    } catch (e: any) {
      this.onStatus(`🎤 hype man failed: ${e?.message ?? e}`);
    } finally {
      this.inFlight = false;
    }
  }
}

/** One ad-lib per line; drop numbering, bullets, quotes and anything too long or too code-like. */
export function parseLines(text: string): string[] {
  return text.split('\n')
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/^["“]|["”]$/g, '').trim())
    .filter((l) => l && l.split(/\s+/).length <= 14 && !/[{}<>`=/\\]/.test(l))
    .slice(0, 10);
}
