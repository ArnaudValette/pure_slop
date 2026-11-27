// The House Band: a small model (Haiku by default) writes the loop for every phase.
//
// The main agent spends its time on code and lyrics; the band keeps the room playing:
// all phases at startup (in parallel, so music starts within seconds), soft versions when
// the mood changes, fresh busy loops for every new task, a new bed for every lullaby.
// A set has one key, so any voice can sing over any phase. Genre and tempo vary.
// Loops the main agent composes itself are never overwritten (unless the human asks: /band new).
import { oneShot, SMALL_MODEL } from '../oneshot.ts';
import { STRUDEL_SYNTAX, extractCode } from './digger.ts';
import { compile, Deck } from './deck.ts';

const RULES = `You are the house band of a live techno set that plays while a coding agent works.
You write one loop for one moment of the session.
${STRUDEL_SYNTAX}

Write for the brief you are given: follow its style and key, make choices, surprise.
- clear layers (kick, hats, other drums, bass, lead or chords) so the arranger can mute them;
- bars must differ: use "<a b c>" alternation, .every(4, ...), .sometimes(...), slow signals;
- 4 to 7 layers; balanced gains (kick up to .9, everything else .1 to .7).
Output ONLY the Strudel expression. No prose, no markdown fences, no comments.`;

interface Brief { what: string; bpm: [number, number]; drive: number; evolve: number; styles: string[] }

const LOUD = ['dub techno chords', 'broken beat with fm bells', 'house with organ stabs', 'half-time reese bass', 'chiptune arps',
  'polyrhythmic euclid percussion', 'electro with a syncopated kick', 'two-step garage', 'hypnotic minimal', 'rolling breakbeat with plucks',
  'latin percussion with conga, clave and a moog bass', 'wobble bass half-step', 'rave with hoover and boom kick', 'jazzy house with rhodes and ride',
  'marimba and kalimba techno', 'disco with strings, brass and tambourine'];
const CALM = ['dusty lo-fi beat', 'beatless ambient pads', 'slow dub with space', 'bells and plucks', 'downtempo with warm bass',
  'rhodes lo-fi with finger snaps', 'flute over strings', 'kalimba and marimba interlocking', 'nylon guitar and shaker'];

export const BRIEFS: Record<string, Brief> = {
  busy: { what: 'The agent is working. The default groove: focused, forward motion.', bpm: [118, 136], drive: 0.4, evolve: 0.6, styles: LOUD },
  busy_long: { what: 'The wait got long. Change something clearly: escalate, get weird, or get calm.', bpm: [104, 150], drive: 0.4, evolve: 0.75, styles: LOUD },
  waiting: { what: 'The agent is done; the human has the floor. Relaxed and spacious, leaves room to think.', bpm: [94, 116], drive: 0.25, evolve: 0.4, styles: ['dub techno chords', 'deep house, sparse', 'downtempo with fm bells', 'minimal with plucks', 'late-night rhodes and ride', 'vibraphone over a sub bass'] },
  question: { what: 'A question to the human is pending. Sparse, open, unresolved, quiet drums.', bpm: [90, 108], drive: 0.15, evolve: 0, styles: ['two unresolved chords and a pluck', 'a bell asking a question', 'rim, pad and a rising motif', 'a marimba asking over choir', 'flute question, kalimba echo'] },
  lullaby: { what: 'A lullaby bed under a female singer. Slow, soothing, never techno: pads, gentle bells or arpeggio, soft bass, almost no drums. One chord per bar over a four bar progression.', bpm: [66, 78], drive: 0.05, evolve: 0, styles: ['music box with bells and kalimba', 'warm pads and triangle waves', 'soft piano', 'organ hush', 'rhodes and strings', 'nylon guitar and choir'] },
};
const SOFT: Pick<Brief, 'bpm' | 'drive' | 'styles'> = { bpm: [66, 94], drive: 0.08, styles: CALM };
/** The phases every set needs. */
export const MAIN_PHASES = ['busy', 'busy_long', 'waiting', 'question'];

const KEYS = ['C minor', 'D minor', 'E minor', 'F minor', 'G minor', 'A minor', 'D dorian', 'G dorian', 'F major', 'C major'];
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];

export interface BandOpts { model?: string; cwd?: string }
export interface ComposeOpts {
  /** what the session is about right now (the human's request) */
  context?: string;
  /** extra direction from the human */
  direction?: string;
  bpm?: number;
  /** replace even a loop the main agent wrote */
  force?: boolean;
}

export class HouseBand {
  enabled = true;
  /** new busy loops for every new task */
  fresh = true;
  model: string;
  /** one key for the whole set */
  readonly key = pick(KEYS);
  calls = 0;
  composed = 0;
  failed = 0;
  costUsd = 0;
  onStatus: (m: string) => void = () => {};
  private deck: Deck;
  private cwd?: string;
  /** the listener's standing request (/dj): leads every loop written from now on, lullaby beds aside */
  wish = '';
  /** latest request per phase: an older answer arriving late is dropped */
  private gen = new Map<string, number>();
  /** phases being written → whether that request may replace an agent loop */
  private writing = new Map<string, boolean>();
  private lastStyle = new Map<string, string>();
  /** the wish each phase's house loop was written under, to spot out-of-date ones */
  private wishedAs = new Map<string, string>();

  constructor(deck: Deck, opts: BandOpts = {}) {
    this.deck = deck;
    this.model = opts.model ?? SMALL_MODEL;
    this.cwd = opts.cwd;
  }

  /** The phase names the band knows how to write (soft versions included). */
  static knows(phase: string) { return Object.hasOwn(BRIEFS, phase.replace(Deck.SOFT_SUFFIX, '')); }

  private nameFor(phase: string) { return this.deck.mood === 'soft' ? phase + Deck.SOFT_SUFFIX : phase; }

  /** Compose whatever the current mood is still missing, or has from before the latest wish. */
  fill(phases = MAIN_PHASES) {
    // focus beds are built in: nothing to write until the mood changes back
    if (!this.enabled || this.deck.mood === 'focus') return;
    for (const p of phases.map((p) => this.nameFor(p))) {
      const loop = this.deck.loops.get(p);
      const outdated = loop?.author === 'house' && (this.wishedAs.get(p) ?? '') !== this.wish;
      if ((!loop || outdated) && !this.writing.has(p)) void this.compose(p);
    }
  }

  /** A new task: new working music. */
  newTask(request: string) {
    if (!this.enabled || !this.fresh || this.deck.mood === 'focus') return;
    for (const p of ['busy', 'busy_long'].map((p) => this.nameFor(p))) {
      // a wish on its way outranks a new task: dropping it would leave an agent loop in place
      if (!this.writing.get(p)) void this.compose(p, { context: request });
    }
  }

  /**
   * The listener asks for a kind of music: rewrite every phase now, agent loops included.
   * An empty wish hands the choice back to the band. Resolves to the number of loops that landed.
   */
  async request(wish: string) {
    this.wish = wish;
    const landed = await Promise.all(MAIN_PHASES.map((p) => this.compose(this.nameFor(p), { force: !!wish })));
    return landed.filter(Boolean).length;
  }

  /** Write the loop for a phase (one retry with the error). False if nothing landed. */
  async compose(phase: string, opts: ComposeOpts = {}): Promise<boolean> {
    const soft = phase.endsWith(Deck.SOFT_SUFFIX);
    const base = BRIEFS[phase.replace(Deck.SOFT_SUFFIX, '')];
    if (!base || (!opts.force && this.deck.loops.get(phase)?.author === 'agent')) return false;
    const brief: Brief = soft ? { ...base, ...SOFT } : base;
    const gen = (this.gen.get(phase) ?? 0) + 1;
    this.gen.set(phase, gen);
    this.writing.set(phase, !!opts.force);
    // a lullaby bed stays a lullaby, whatever was asked for the set
    const wish = base === BRIEFS.lullaby ? '' : this.wish;
    const style = wish ? 'your wish' : pick(brief.styles.filter((s) => s !== this.lastStyle.get(phase)));
    let bpm = opts.bpm ?? Math.round(brief.bpm[0] + Math.random() * (brief.bpm[1] - brief.bpm[0]));
    const freeTempo = !!wish && !opts.bpm;
    const prompt = [
      `Phase: ${phase} · ${freeTempo ? '' : `${bpm} bpm · `}key of ${this.key}`,
      base.what,
      soft ? 'SOFT mood: gentle, low or no kick, warm pads, bells, plucks, little drive.' : '',
      wish
        ? `The listener asks for this music: ${wish.slice(0, 600)}\nIt decides genre, instruments and feel; adapt it to this moment of the session.`
        : `Style: ${style}`,
      opts.context ? `The task being worked on (inspiration for the mood only): ${opts.context.slice(0, 300)}` : '',
      opts.direction ? `The listener asks for: ${opts.direction.slice(0, 300)}` : '',
      freeTempo
        ? `Choose the tempo the request calls for (this moment usually sits at ${brief.bpm.join('-')} bpm). Start your answer with one line "bpm: <number>", then the expression.`
        : '',
      'Write the loop.',
    ].filter(Boolean).join('\n');
    try {
      let code = '', error = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        this.calls++;
        const retry = error ? `\n\nYour previous attempt:\n${code}\nfailed with: ${error}\nFix it. Output only the corrected expression.` : '';
        const r = await oneShot(prompt + retry, { system: RULES, model: this.model, cwd: this.cwd });
        this.costUsd += r.costUsd;
        if (this.gen.get(phase) !== gen) return false;
        const tempo = freeTempo ? /^[ \t]*(?:\/\/[ \t]*)?bpm[ \t]*[:=][ \t]*(\d+).*$/im.exec(r.text) : null;
        if (tempo) bpm = Math.max(50, Math.min(200, Number(tempo[1])));
        code = extractCode(tempo ? r.text.replace(tempo[0], '') : r.text);
        try {
          if (!code) throw new Error('empty answer');
          if (!(await compile(code)).queryArc(0, 4).length) throw new Error('the pattern is silent');
          const loop = await this.deck.setLoop({
            phase, code, bpm, drive: brief.drive, evolve: brief.evolve, note: `${style} (house band)`, author: 'house', force: opts.force,
          });
          if (loop.code !== code) return false; // the agent composed this one meanwhile
          this.lastStyle.set(phase, style);
          this.wishedAs.set(phase, wish);
          this.composed++;
          this.onStatus(`♬ house band: ${phase} is in (${style}, ${bpm} bpm) · $${this.costUsd.toFixed(4)} so far`);
          return true;
        } catch (e: any) {
          error = String(e?.message ?? e).slice(0, 400);
        }
      }
      this.failed++;
      this.onStatus(`♬ house band came back empty for ${phase}: ${error}`);
    } catch (e: any) {
      this.failed++;
      this.onStatus(`♬ house band failed on ${phase}: ${e?.message ?? e}`);
    } finally {
      if (this.gen.get(phase) === gen) this.writing.delete(phase);
    }
    return false;
  }
}
