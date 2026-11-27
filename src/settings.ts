// What the human set on the settings page (and with the buttons and slash commands), kept across
// sessions in ~/.config/dj-claude/settings.json. Command line flags override a value for one
// session only: they change `now`, never the file.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const ROLES = {
  rap: { label: 'MC (rap)', voice: 'am_michael' },
  hook: { label: 'hooks', voice: 'af_heart' },
  croon: { label: 'lullaby singer', voice: 'af_heart' },
  harmony: { label: 'harmony', voice: 'af_bella' },
  hypeSing: { label: 'hype man, singing', voice: 'af_nicole' },
  hypeRap: { label: 'hype man, rapping', voice: 'am_puck' },
  focus: { label: 'focus guide (deep)', voice: 'am_onyx' },
} as const;
export type Role = keyof typeof ROLES;

/** How one voice of the pool is bent on its way to the mixer. */
export interface VoiceTweak {
  level: number; // volume, 1 = as is
  speed: number; // speaking speed
  pitch: number; // semitones, spoken and rapped lines only (sung lines follow their melody)
  grit: number; // how lo-fi: 0 clean, 1 as the style asks, 2 filthy
}
export const PLAIN_VOICE: VoiceTweak = { level: 1, speed: 1, pitch: 0, grit: 1 };

/** The permission modes worth remembering. Bypass is left out: it takes a command line flag every time. */
export const SAVED_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const;
export type SavedMode = (typeof SAVED_MODES)[number];

/** The session's mood, in the order ctrl+t walks them. */
export const MOODS = ['energetic', 'soft', 'focus'] as const;
export type Mood = (typeof MOODS)[number];
export const nextMood = (m: Mood): Mood => MOODS[(MOODS.indexOf(m) + 1) % MOODS.length];

export interface Settings {
  /** Claude Code's permission mode, as the human last picked it */
  permissionMode: SavedMode;
  // modes
  mood: Mood;
  lullaby: boolean;
  /** lessons are played in study mode */
  study: boolean;
  hype: boolean;
  vj: boolean;
  band: boolean;
  digger: boolean;
  morph: boolean;
  mouse: boolean;
  /** how much the arrangement reshapes the loops: 0 off, 0.5 low, 1 on, 2 wild */
  evolve: number;
  hypeBars: number;
  hypeSing: number;
  vjBars: number;
  diggerSec: number;
  // mixer: 1 = as the loop was written
  master: number;
  music: number;
  vocals: number;
  /** vocal echo throw */
  echo: number;
  /** distortion: -1 = each loop's own */
  drive: number;
  /** channel id (a group, or "group/sound") → fader */
  faders: Record<string, number>;
  /** channel ids that are muted */
  mutes: string[];
  // voices
  roles: Record<Role, string>;
  /** voices the DJ may use besides the ones cast in a role; empty = any */
  pool: string[];
  tweaks: Record<string, VoiceTweak>;
}

export function defaults(): Settings {
  return {
    permissionMode: 'default',
    mood: 'energetic', lullaby: false, study: true, hype: true, vj: true, band: true, digger: true, morph: true, mouse: true,
    evolve: 1, hypeBars: 4, hypeSing: 0.75, vjBars: 4, diggerSec: 20,
    master: 1, music: 1, vocals: 1, echo: 1, drive: -1, faders: {}, mutes: [],
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.voice])) as Record<Role, string>,
    pool: [], tweaks: {},
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, dflt: number, lo: number, hi: number) =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt);

const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
  evolve: [0, 2], hypeBars: [2, 32], hypeSing: [0, 1], vjBars: [2, 32], diggerSec: [10, 600],
  master: [0, 1.5], music: [0, 1.5], vocals: [0, 1.5], echo: [0, 2], drive: [-1, 1],
};

/** Whatever is in the file, only well-formed values get through; the rest stays at its default. */
export function sanitize(raw: unknown): Settings {
  const s = defaults();
  if (!isObject(raw)) return s;
  const out = s as unknown as Record<string, unknown>;
  for (const [key, dflt] of Object.entries(s)) {
    const v = raw[key];
    const range = RANGES[key as keyof Settings];
    if (typeof dflt === 'boolean' && typeof v === 'boolean') out[key] = v;
    else if (range) out[key] = num(v, dflt as number, ...range);
  }
  s.permissionMode = SAVED_MODES.find((m) => m === raw.permissionMode) ?? s.permissionMode;
  // settings saved before there were three moods only knew `soft`
  s.mood = MOODS.find((m) => m === raw.mood) ?? (raw.soft === true ? 'soft' : s.mood);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  s.mutes = strings(raw.mutes);
  s.pool = strings(raw.pool);
  if (isObject(raw.faders)) {
    for (const [k, v] of Object.entries(raw.faders)) if (typeof v === 'number') s.faders[k] = num(v, 1, 0, 1.5);
  }
  if (isObject(raw.roles)) {
    for (const role of Object.keys(ROLES) as Role[]) if (typeof raw.roles[role] === 'string') s.roles[role] = raw.roles[role] as string;
  }
  if (isObject(raw.tweaks)) {
    for (const [voice, t] of Object.entries(raw.tweaks)) {
      if (!isObject(t)) continue;
      s.tweaks[voice] = { level: num(t.level, 1, 0, 2), speed: num(t.speed, 1, 0.6, 1.6), pitch: num(t.pitch, 0, -7, 7), grit: num(t.grit, 1, 0, 2) };
    }
  }
  return s;
}

const FILE = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'dj-claude', 'settings.json');

export class Store {
  /** in effect for this session */
  now: Settings;
  /** what the file holds */
  private saved: Settings;
  private timer?: NodeJS.Timeout;
  private dirty = false;
  /** the file exists but can't be parsed: never write over it */
  private locked = false;
  /** called after every change, to push it into the running app */
  onChange: (key: keyof Settings) => void = () => {};
  /** problems with the file */
  problem = '';
  readonly file: string;

  constructor(file = FILE) {
    this.file = file;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); }
    catch (e: any) {
      if (e?.code !== 'ENOENT') { this.locked = true; this.problem = `can't read ${file} (${e?.message ?? e}): using defaults, not saving`; }
    }
    this.saved = sanitize(raw);
    this.now = structuredClone(this.saved);
  }

  /** The human changed something: apply it and remember it. */
  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    const changed = JSON.stringify(this.now[key]) !== JSON.stringify(value);
    this.now[key] = value;
    this.saved[key] = structuredClone(value);
    this.dirty = true;
    // dragging a fader changes it many times a second: write once it settles
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
    this.timer.unref?.();
    if (changed) this.onChange(key);
  }

  /** For this session only (command line flags). */
  override<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.now[key] = value;
    this.onChange(key);
  }

  flush() {
    clearTimeout(this.timer);
    if (!this.dirty || this.locked) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved, null, 2));
      renameSync(`${this.file}.tmp`, this.file);
      this.dirty = false;
      this.problem = '';
    } catch (e: any) { this.problem = `settings not saved: ${e?.message ?? e}`; }
  }
}
