// The Crate Digger: keeps a playing loop fresh without bothering the main agent.
//
// While a loop runs, a small side call (Haiku by default) writes a new *variation* of it every
// so often: same key, tempo and groove family, different bassline / drums / lead. The variation
// is compiled and dry-run like any composed loop, then slotted into the loop and queued for the
// next 8-bar block. The arrangement keeps rotating it with the agent's own versions.
//
// Cheap by construction: one short prompt (~2-4k tokens) and ~500 tokens of Strudel per dig,
// at most one dig in flight, at most one every `everySec` seconds, only for loops that evolve,
// and only until the loop's crate holds `crateSize` versions.
import { oneShot, SMALL_MODEL } from '../oneshot.ts';
import { SOUND_GUIDE } from '../audio/catalog.ts';
import type { Deck, Loop } from './deck.ts';

/** What our deck and synth understand; shared with the house band. */
export const STRUDEL_SYNTAX = `Loops are Strudel (JavaScript + mini-notation). One cycle = one bar.
A loop is ONE expression evaluating to a pattern, typically stack(...).
Only these sounds exist (use the name as s("...") or .s("..."); the notes in parentheses are not part of it):
${SOUND_GUIDE}
Pick instruments from the whole list to suit the style; do not fall back on the same few every time.
Controls: note, n, s, gain, velocity, pan, cutoff/lpf, resonance/lpq, hcutoff/hpf, attack, decay, sustain, release, legato,
shape, crush, coarse, speed, fmi, fmh. Functions: stack, cat, seq, fast, slow, every, sometimes, degradeBy, off, jux, rev, ply,
euclid "bd(3,8)", struct, mask, signals (sine, saw, perlin, rand).range(a,b), "<a b>" alternation, "[a,b]" chords,
n("0 2 4").scale("C:minor"), chord("<Cm7 Fm9>").voicing(), .transpose(12).
Arithmetic on n()/note() needs a control: .add(n(7)) or .add(note(12)); a bare .add(12) is rejected.
No room, delay, orbit, vowel or samples.`;

const RULES = `You write variations of live techno loops.
${STRUDEL_SYNTAX}

Given a loop and its existing variations, write ONE new variation that sounds CLEARLY DIFFERENT:
a listener must notice the change within one bar. Follow the direction you are given, boldly.
- keep: the key (so it can follow any version) and the tempo; similar overall loudness (gains in the same range);
- free: instruments, drum pattern, groove feel, bassline, chords rhythm, lead, density, register;
- keep clear layers (kick, hats, other drums, bass, lead) so the arranger can mute them;
- never a near-copy of an existing version: change at least three of drums, bass, lead/chords, sounds.
Output ONLY the Strudel expression. No prose, no markdown fences, no comments.`;

/** One per dig, rotated: pushes the crate toward contrast instead of eight near-copies. */
const DIRECTIONS = [
  'Breakbeat: snares and perc off the grid, ghost notes, a syncopated kick; swap the bass instrument.',
  'Half-time: kick on 1, snare on 3, long sustained bass notes, a slow spacious lead.',
  'Hypnotic minimal: kick, one rim, one repeating 16th-note sequence slowly opening its cutoff. Nothing else.',
  'Polyrhythm: euclid patterns (3,8) (5,16) (7,16) on different drums, a 3-against-4 melodic line.',
  'Chord stabs: house-style offbeat chord stabs (stab or organ) take the lead; rework the bassline around them.',
  'New lead voice: a fm or chip or pluck melody with call and response (rev / off / every), different register.',
  'Rolling bass: a busy 16th-note bassline (reese or bass or acid) drives everything; drums pared back.',
  'Four on the floor peak: full kick, open hats on the offbeat, claps, a supersaw or pad riser lead. Big.',
  'Dub: chords echo with off(1/8) and off(3/16), heavy low-pass, kick and a lazy rim, lots of space.',
  'Arp: a fast arpeggio over the scale (fast, ply, rev every 2 bars), with the drums switched to toms and perc.',
  'Hand percussion: conga, clave, shaker and tambourine interlock; a marimba or kalimba ostinato leads.',
  'Live band: rhodes or piano chords, ride cymbal, finger snaps, a moog or sub bassline.',
  'Orchestral lift: strings or choir hold the chords, brass or flute answers, boom kick underneath.',
  'Rave: hoover or wobble riff, boom and clap, tambourine on the offbeat.',
];

export interface DiggerOpts { model?: string; cwd?: string; everySec?: number }

export class CrateDigger {
  enabled = false;
  model: string;
  /** minimum seconds between digs */
  everySec: number;
  /** let the agent's own loop play this many 8-bar blocks before digging */
  warmupBlocks = 1;
  /** stop digging once a loop holds this many versions (agent's + dug): the crate is full enough */
  crateSize = 5;
  calls = 0;
  dug = 0;
  failed = 0;
  costUsd = 0;
  onStatus: (m: string) => void = () => {};
  /** the listener's standing request (/dj): variations stay inside it */
  wishOf: () => string = () => '';
  private cwd?: string;
  private seed = Math.floor(Math.random() * DIRECTIONS.length);
  private inFlight = false;
  private lastAt = 0;
  private deck: Deck;

  constructor(deck: Deck, opts: DiggerOpts = {}) {
    this.deck = deck;
    this.model = opts.model ?? SMALL_MODEL;
    this.everySec = opts.everySec ?? 20;
    this.cwd = opts.cwd;
  }

  /** Loops the digger may touch: anything that evolves, except question / lullaby beds. */
  eligible(loop?: Loop): loop is Loop {
    return !!loop && !loop.phase.endsWith('_focus') && (loop.evolve ?? 0.5) > 0 && loop.phase !== 'question' && loop.phase !== 'lullaby';
  }

  /** Enough versions already: no more automatic digs for this loop (`/digger now` still forces one). */
  full(loop: Loop) { return loop.patterns.length >= this.crateSize; }

  /** Call on every new 8-bar block of the playing loop. */
  onBlock(block: number) {
    if (!this.enabled || this.inFlight) return;
    const loop = this.deck.current;
    if (!this.eligible(loop) || block < this.warmupBlocks) return;
    if (this.full(loop)) return;
    if (Date.now() - this.lastAt < this.everySec * 1000) return;
    void this.dig(loop);
  }

  /** Write one variation for `loop` (one retry with the compile error if the first fails). */
  async dig(loop: Loop) {
    if (this.inFlight) return;
    this.inFlight = true;
    this.lastAt = Date.now();
    try {
      let error: string | undefined;
      let code = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        code = await this.write(loop, error ? { code, error } : undefined);
        if (!code) { error = 'empty answer'; continue; }
        try {
          const ok = await this.deck.addVariation(loop, code);
          if (ok) {
            this.dug++;
            this.onStatus(`⛏ dug a variation for ${loop.phase} (${loop.patterns.length} in the crate) · $${this.costUsd.toFixed(4)} so far`);
          }
          return;
        } catch (e: any) {
          error = String(e?.message ?? e).slice(0, 400);
        }
      }
      this.failed++;
      this.onStatus(`⛏ digger came back empty for ${loop.phase}: ${error}`);
    } catch (e: any) {
      this.failed++;
      this.onStatus(`⛏ digger failed: ${e?.message ?? e}`);
    } finally {
      this.inFlight = false;
    }
  }

  private async write(loop: Loop, retry?: { code: string; error: string }): Promise<string> {
    const versions = loop.codes.map((c, i) => `--- version ${i + 1}${i >= loop.written ? ' (dug)' : ''}\n${c}`).join('\n');
    const direction = DIRECTIONS[(this.calls + this.seed) % DIRECTIONS.length];
    let prompt = `Phase: ${loop.phase} · ${loop.bpm ?? 126} bpm${loop.note ? ` · intent: ${loop.note}` : ''}\n\n${versions}\n\nDirection for this one: ${direction}`;
    const wish = this.wishOf();
    if (wish) prompt += `\nThe listener asked for this music: ${wish.slice(0, 600)}\nStay inside that request; follow the direction only as far as it fits.`;
    prompt += '\nWrite the new variation.';
    if (retry) prompt += `\n\nYour previous attempt:\n${retry.code}\nfailed with: ${retry.error}\nFix it. Output only the corrected expression.`;
    this.calls++;
    const { text, costUsd } = await oneShot(prompt, { system: RULES, model: this.model, cwd: this.cwd });
    this.costUsd += costUsd;
    return extractCode(text);
  }
}

/** Strip markdown fences / stray prose around a single expression. */
export function extractCode(text: string): string {
  const fenced = text.match(/```(?:\w+)?\s*\n([\s\S]*?)```/);
  let code = (fenced ? fenced[1] : text).trim();
  // drop leading prose lines (anything before the first line that starts like code)
  const lines = code.split('\n');
  const start = lines.findIndex((l) => /^\s*(stack|cat|seq|s|n|note|chord|sound|\$?[a-z]+\()/.test(l));
  if (start > 0) code = lines.slice(start).join('\n').trim();
  return code;
}
