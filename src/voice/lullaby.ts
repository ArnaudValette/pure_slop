// The Lullaby: when a turn ends with a wall of text, turn it into a soft little song.
// A one-shot Claude call writes the lyrics from the request + the final summary; a female
// voice sings them over a slow, quiet loop (the "lullaby" phase, which Claude may recompose).
import { oneShot, SMALL_MODEL } from '../oneshot.ts';
import type { Deck } from '../music/deck.ts';
import type { MC, Line } from './mc.ts';

export const LULLABY_PHASE = 'lullaby';

/** Default bed: slow, clean, no techno. Claude can replace it by composing the "lullaby" phase. */
export const DEFAULT_LULLABY_LOOP = `stack(
  chord("<Fmaj7 Em7 Dm9 Cmaj7>").voicing().s("pad").attack(1).release(2.5).cutoff(1400).gain(.26),
  n("0 4 7 9 7 4 2 4").scale("C:major").transpose(12).s("sine").attack(.02).release(.6).gain(sine.range(.06,.14).slow(4)),
  note("<f2 e2 d2 c2>").s("triangle").attack(.2).release(1.5).gain(.28),
  s("bd ~ ~ ~").cutoff(300).gain(.22),
  s("~ ~ rim ~").gain(.08)
)`;

const SONGWRITER = `You write gentle, soothing songs (lullaby, folk, soft pop: never techno or rap) that explain
what a coding agent just did, for the developer who asked. A female voice sings them ON PITCH: you write the
melody too, one note per word, and the singer follows it exactly.

Write a DETAILED song: tell the story of the task. What was asked, what was wrong, what was changed and where
(name files and functions in plain words), how it was checked, what is left to do.
Rules:
- 12 to 24 lines total, each line 5 to 11 words.
- Structure: verse, chorus, verse, chorus (optionally a short bridge and a final chorus).
- The chorus is 2 to 4 lines, warm, and repeats the single most important idea.
- Pronounceable words only: spell out symbols ("dot", "slash"), no code syntax, no camelCase,
  no file extensions unless spoken ("deck dot t s"). Numbers as words when short.
- Output ONLY lines. Prefix chorus lines with "* ". Separate sections with a blank line. No titles, no labels.

Melody: the first output line is "KEY: <key>" (use the key of the backing loop you are given). Then every lyric
line is "lyrics | melody": exactly one melody token per word, in order. A token is a note name with octave and
an optional length in beats after a colon (default 1): "e4", "g4:2", "a4:.5". Two notes on one word = a slur:
"g4,e4:2". Keep notes between a3 and d5, mostly stepwise, small leaps, end phrases on chord tones (root, third,
fifth), give the last word of a line a long note (2 to 4 beats). Each line's beats add up to 8 (two bars).
The chorus is catchy and repeats the same melody each time.
Example:
KEY: C major
hush now the build is sleeping | e4 g4 a4:.5 g4:.5 e4 d4,c4:4`;

export interface LullabyOpts { model?: string; cwd?: string; minChars?: number }

export class Lullaby {
  enabled = false;
  model: string;
  minChars: number;
  private cwd?: string;
  private gen = 0;
  active = false;
  /** Called when a song finishes or is cut, so the runtime can restore its auto phase. */
  onEnd: () => void = () => {};
  onStatus: (m: string) => void = () => {};
  /** Writes a fresh instrumental for the next song (the house band). Unset or declined → the bed on deck. */
  newBed?: () => { bpm: number; key: string; done: Promise<unknown> } | undefined;
  private deck: Deck;
  private mc: MC;

  constructor(deck: Deck, mc: MC, opts: LullabyOpts = {}) {
    this.deck = deck; this.mc = mc;
    this.model = opts.model ?? SMALL_MODEL;
    this.minChars = opts.minChars ?? 280;
    this.cwd = opts.cwd;
  }

  async install() {
    if (!this.deck.loops.has(LULLABY_PHASE)) await this.deck.setLoop({ phase: LULLABY_PHASE, code: DEFAULT_LULLABY_LOOP, bpm: 72, note: 'built-in lullaby bed', drive: 0.05, evolve: 0, author: 'built-in' });
  }

  /** Long enough to be worth a song? */
  wants(text: string) { return this.enabled && text.trim().length >= this.minChars; }

  /** Stop any song being written or sung. */
  cancel() {
    if (!this.active) return;
    this.gen++;
    this.active = false;
    this.mc.stop();
  }

  async sing(request: string, transcript: string) {
    this.cancel();
    const gen = ++this.gen;
    this.active = true;
    try {
      this.onStatus('♡ writing a lullaby…');
      await this.install(); // the fallback bed, should the new one not come through
      // bed and lyrics are written side by side: they only need to agree on tempo and key
      const bed = this.newBed?.();
      const [lines] = await Promise.all([this.write(request, transcript, bed), bed?.done]);
      if (gen !== this.gen) return;
      if (!lines.length) { this.onStatus('♡ lullaby: no lyrics came back'); return; }
      this.deck.play(LULLABY_PHASE);
      await this.mc.perform(lines, { speed: 0.95 });
    } catch (e: any) {
      if (gen === this.gen) this.onStatus(`♡ lullaby failed: ${e?.message ?? e}`);
    } finally {
      if (gen === this.gen) { this.active = false; this.onEnd(); }
    }
  }

  private async write(request: string, transcript: string, fresh?: { bpm: number; key: string }): Promise<Line[]> {
    const bed = this.deck.loops.get(LULLABY_PHASE);
    const backing = fresh
      ? `Backing loop: ${fresh.bpm} bpm, key of ${fresh.key}, one chord per bar over four bars.`
      : `Backing loop (${bed?.bpm ?? 72} bpm, Strudel):\n${(bed?.code ?? DEFAULT_LULLABY_LOOP).slice(0, 800)}`;
    const prompt = `${backing}\n\nThe developer asked:\n${request.slice(0, 2000)}\n\nThe agent's final report:\n${transcript.slice(0, 8000)}\n\nWrite the song.`;
    const { text } = await oneShot(prompt, { system: SONGWRITER, model: this.model, cwd: this.cwd });
    return parseSong(text);
  }
}

/** One line per sung line; "* " lines are chorus (sung with a harmony voice). */
export function parseSong(text: string): Line[] {
  const out: Line[] = [];
  let key: string | undefined;
  for (const raw of text.split('\n')) {
    let t = raw.trim().replace(/^[-–•]\s*/, '');
    if (!t) continue;
    const k = /^key\s*:\s*(.+)$/i.exec(t);
    if (k) { key = k[1].trim(); continue; }
    let melody: string | undefined;
    const bar = t.lastIndexOf('|');
    if (bar >= 0) { melody = t.slice(bar + 1).trim() || undefined; t = t.slice(0, bar).trim(); }
    if (/^\[.*\]$|^(verse|chorus|bridge|outro|intro)\b.*:?$/i.test(t)) continue; // stray section labels
    const chorus = t.startsWith('*');
    t = t.replace(/^\*+\s*/, '').replace(/[`_#]/g, '');
    if (t) out.push({ text: t, style: 'croon', ...(chorus ? { harmony: true } : {}), ...(melody ? { melody, key } : {}) });
  }
  return out.slice(0, 32);
}
