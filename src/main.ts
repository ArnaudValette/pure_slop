#!/usr/bin/env node
// DJ CLAUDE CODE: a Claude Code session whose interface is a live techno set.
//
// Usage: dj-claude [--cwd <dir>] [--model <id|alias>] [--no-soundcheck] [--silent] [--record out.wav] [--permission-mode <mode>]
//                  [--lullaby] [--lullaby-model <id>] [--lullaby-min <chars>]
//                  [--no-digger] [--digger-model <id>] [--digger-every <sec>]
//                  [--no-hype] [--hype-model <id>] [--soft] [--focus] [--no-band] [--band-model <id>]
//                  [--no-vj] [--vj-model <id>] [--no-mouse] [--no-update]
// Modes, faders and voices are remembered (settings.ts, ctrl+o); these flags override them for one session.
// Permission modes: manual | acceptEdits | plan | auto | bypassPermissions (or --dangerously-skip-permissions).
// Without a flag, a session starts in the mode picked last time (manual the first time; bypass is never kept).
import { query, type SDKUserMessage, type PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { Engine } from './audio/engine.ts';
import { Deck } from './music/deck.ts';
import { MC } from './voice/mc.ts';
import { TUI } from './tui.ts';
import { djServer, DJ_TOOL_NAMES } from './dj/tools.ts';
import { djSystemPrompt, SOUNDCHECK, BAND_SOUNDCHECK } from './dj/prompt.ts';
import { listenerSummary } from './dj/listener.ts';
import { Lullaby } from './voice/lullaby.ts';
import { mergeCommands, parseCommand, type Command } from './commands.ts';
import { Evolver } from './music/evolve.ts';
import { DiffView } from './diff.ts';
import { CodeBoard, type Sketch, type Spot } from './board.ts';
import { PictureBoard, showsPictures } from './picture/board.ts';
import type { Action, Scene, State } from './picture/scene.ts';
import type { Trail } from './trail.ts';
import type { Script } from './narration.ts';
import { CrateDigger } from './music/digger.ts';
import { HypeMan } from './voice/hype.ts';
import { HouseBand, BRIEFS, MAIN_PHASES } from './music/band.ts';
import { Guide, installFocus } from './music/focus.ts';
import { MODES, parseMode, nextMode, permissionHandler } from './permissions.ts';
import { VJ } from './vj.ts';
import { UsageMeter } from './usage.ts';
import { Store, ROLES, PLAIN_VOICE, nextMood, MOODS, type Mood, type Settings, type Role } from './settings.ts';
import { SettingsPage, TABS, type Tab } from './settings-page.ts';
import { channelGain } from './audio/mixer.ts';
import { autoUpdate } from './update.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const cwd = opt('--cwd') ?? process.cwd();
const record = opt('--record');
const store = new Store();
const skipPermissions = flag('--dangerously-skip-permissions');
const modeArg = opt('--permission-mode');
// a flag wins for this session; otherwise start in the mode picked last time
const parsedMode = modeArg !== undefined ? parseMode(modeArg) : skipPermissions ? 'bypassPermissions' : store.now.permissionMode;
if (!parsedMode) {
  console.error(`unknown permission mode "${modeArg}". One of: ${Object.keys(MODES).join(', ')}`);
  process.exit(1);
}
const permissionMode: PermissionMode = parsedMode;

// The installed build (dist/) syncs itself with GitHub, then restarts into the new version.
// Running from source (npm start) never updates.
let updateNote = process.env.DJ_UPDATE_NOTE;
delete process.env.DJ_UPDATE_NOTE;
if (!updateNote && !flag('--no-update') && import.meta.url.endsWith('.js')) {
  console.log('checking for updates…');
  const update = autoUpdate(fileURLToPath(new URL('..', import.meta.url)));
  if (update.updated) {
    const env = { ...process.env, DJ_UPDATE_NOTE: update.message };
    const child = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { env, stdio: 'inherit' });
    process.exit(child.status ?? 1);
  }
  updateNote = update.message;
}
// bypass is only reachable when asked for on the command line
const allowBypass = skipPermissions || permissionMode === 'bypassPermissions';
// Claude model for the session (id or alias: opus, sonnet, haiku…). Via npm: `npm start -- --model opus`
// (npm rejects unknown flags placed before `--`). Unset = whatever your Claude Code settings pick.
const MODEL = opt('--model');
const DRIVE = opt('--drive');
const BUSY_LONG_SEC = Number(opt('--busy-long') ?? 40);

// ── stage ────────────────────────────────────────────────────────────────
const engine = new Engine();
const deck = new Deck(engine);
const mc = new MC(deck);
const ui = new TUI();
const diff = (ui.diff = new DiffView(cwd));
const board = new CodeBoard(cwd);
const pictures = (ui.picture = new PictureBoard((s) => process.stdout.write(s)));
/** The code pane holds one view at a time: put this one in it (closing the other). */
function bringUp(view: DiffView) {
  pictures.close();
  if (ui.diff !== view) ui.diff?.close();
  ui.diff = view;
  view.open = true;
}
if (DRIVE !== undefined) deck.defaultDrive = engine.drive = Number(DRIVE);
ui.level = () => engine.level;
const lullaby = new Lullaby(deck, mc, { cwd, model: opt('--lullaby-model'), minChars: opt('--lullaby-min') ? Number(opt('--lullaby-min')) : undefined });
lullaby.onStatus = (m) => ui.log(`\x1b[35m${m}\x1b[0m`);
lullaby.onEnd = () => goAuto();
lullaby.install().catch((e) => ui.log(`\x1b[31mlullaby loop: ${e?.message ?? e}\x1b[0m`));
engine.onStatus = (m) => ui.log(`\x1b[31m♪ audio: ${m}\x1b[0m`);
const digger = new CrateDigger(deck, { cwd, model: opt('--digger-model'), everySec: opt('--digger-every') ? Number(opt('--digger-every')) : undefined });
digger.onStatus = (m) => ui.log(`\x1b[2m${m}\x1b[0m`);
const hype = new HypeMan(mc, { cwd, model: opt('--hype-model'), keyOf: () => deck.key() });
hype.onStatus = (m) => ui.log(`\x1b[2m${m}\x1b[0m`);
const guide = new Guide(deck, mc);
await installFocus(deck);
const band = new HouseBand(deck, { cwd, model: opt('--band-model') });
band.onStatus = (m) => ui.log(`\x1b[2m${m}\x1b[0m`);
digger.wishOf = () => band.wish;
lullaby.newBed = () => {
  if (!band.enabled || deck.mood === 'focus' || deck.loops.get('lullaby')?.author === 'agent') return;
  const [lo, hi] = BRIEFS.lullaby.bpm;
  const bpm = Math.round(lo + Math.random() * (hi - lo));
  return { bpm, key: band.key, done: band.compose('lullaby', { bpm }) };
};

const vj = new VJ({
  cwd, model: opt('--vj-model'), scenes: ui.scenes,
  show: (cue, bars) => ui.showCue(cue, bars),
  reveal: (name) => { ui.sceneName = name; },
  visible: () => ui.visualsFree,
  current: () => ui.sceneName,
});
vj.onStatus = (m) => ui.log(`\x1b[2m${m}\x1b[0m`);

// ── settings: what the human chose, pushed into the running app ──────────
// The small models are on unless switched off (band: every phase's loop; hype: a fraction of a cent
// per turn; digger: ~$0.0013 per dig, ~$0.25/h; VJ: words, drawings and scenes).
if (flag('--soft')) store.override('mood', 'soft');
if (flag('--focus')) store.override('mood', 'focus');
if (flag('--lullaby')) store.override('lullaby', true);
for (const key of ['hype', 'vj', 'band', 'digger', 'mouse'] as const) if (flag(`--no-${key}`)) store.override(key, false);
if (opt('--digger-every')) store.override('diggerSec', Math.max(10, Number(opt('--digger-every')) || 20));

deck.gainOf = (sound) => channelGain(sound, store.now.faders, store.now.mutes);
mc.tweakOf = (voice) => store.now.tweaks[voice] ?? PLAIN_VOICE;
mc.allows = (voice) => (!mc.voices.length || mc.voices.includes(voice))
  && (!store.now.pool.length || store.now.pool.includes(voice) || Object.values(store.now.roles).includes(voice));
const faders = () => { const { master, music, vocals, echo } = store.now; engine.faders = { master, music, vocals, echo }; };
const cast = () => {
  const r = store.now.roles;
  mc.defaultVoice = r.rap; mc.hookVoice = r.hook; mc.croonVoice = r.croon; mc.harmonyVoice = r.harmony; mc.focusVoice = r.focus;
  hype.singVoice = r.hypeSing; hype.rapVoice = r.hypeRap;
};
// ── lessons: their own sounds ────────────────────────────────────────────
/** a lesson is on: it keeps its own music, however long the turn runs */
let teaching = false;
/** the human chose a mood during this lesson: theirs plays until it ends */
let moodPicked = false;
/** A lesson in study mode borrows the focus mood (sounds and voice); the saved mood is untouched. */
const applyMood = () => {
  const mood = teaching && store.now.study && !moodPicked ? 'focus' : store.now.mood;
  if (deck.mood !== mood) deck.setMood(mood);
  ui.mood = mood;
};
/** The human asks for a mood (button, key, command), a lesson running or not. */
const pickMood = (mood: Mood) => {
  moodPicked = teaching;
  store.set('mood', mood);
  applyMood();
};
/** One setting → the running app, quietly (also how the session starts). */
const sync: Partial<Record<keyof Settings, () => void>> = {
  // the calm screen filters serve both quiet moods
  mood: applyMood,
  lullaby: () => { lullaby.enabled = ui.lullaby = store.now.lullaby; if (!lullaby.enabled) lullaby.cancel(); },
  hype: () => { hype.enabled = guide.enabled = store.now.hype; },
  vj: () => { vj.enabled = store.now.vj; if (!vj.enabled) ui.cue = null; },
  band: () => { band.enabled = store.now.band; },
  digger: () => { digger.enabled = store.now.digger; },
  morph: () => { ui.morph = store.now.morph; },
  mouse: () => ui.setMouse(store.now.mouse),
  evolve: () => { deck.evolver.scale = store.now.evolve; },
  hypeBars: () => { hype.gapBars = store.now.hypeBars; },
  hypeSing: () => { hype.singChance = store.now.hypeSing; },
  vjBars: () => { vj.every = store.now.vjBars; },
  diggerSec: () => { digger.everySec = store.now.diggerSec; },
  master: faders, music: faders, vocals: faders, echo: faders,
  drive: () => { deck.driveOverride = store.now.drive < 0 ? undefined : store.now.drive; deck.applyDrive(); },
  roles: cast,
};
for (const apply of Object.values(sync)) apply();
// a voice in the file that the model doesn't have would leave a role mute
mc.ready.then((voices) => {
  const roles = { ...store.now.roles };
  for (const role of Object.keys(ROLES) as Role[]) if (!voices.includes(roles[role])) roles[role] = ROLES[role].voice;
  store.override('roles', roles);
}, () => {});

const page = (ui.settings = new SettingsPage({
  store,
  voices: () => mc.voices,
  preview: (voice) => void mc.preview(voice).catch((e) => say(`voice: ${e?.message ?? e}`)),
  audition: (sound) => deck.audition(sound),
}));
function toggleSettings(tab?: Tab) {
  if (page.open && !tab) { page.open = false; return; }
  ui.diff?.setPane('prompt');
  page.show(tab);
}

deck.listeners.push((e) => {
  if (e.type === 'bar') { ui.newBar(e.bar); vj.onBar(e.bar, deck.phase, turnActive); if (deck.mood === 'focus') guide.onBar(deck.phase);
    else if (!engine.muted && !teaching) hype.onBar(deck.phase, deck.barSeconds()); } // never over a lesson
  else if (e.type === 'phase') { ui.setPhase(e.loop && e.loop.phase !== e.phase ? `${e.phase} (${e.loop.phase})` : e.phase); ui.bpm = deck.bpm; }
  else if (e.type === 'section') {
    ui.section = e.section.name === 'groove' && deck.evolver.effective <= 0 ? '' : e.section.name;
    digger.onBlock(e.block);
  }
  else if (e.type === 'hit' && (e.s === 'bd' || e.s === 'boom' || e.s === 'cp' || e.s === 'sd')) ui.hits = 1;
});
mc.listeners.push((e) => {
  if (e.type !== 'line') return;
  ui.sing(e.text);
  // captions: they stay, and scroll back (a step's sentences are already there, written as it began)
  if (ui.study && !ui.script?.control) ui.log(e.text);
});

// ── phase automation ─────────────────────────────────────────────────────
let turnActive = false;
let turnStarted = 0;
let longTimer: NodeJS.Timeout | undefined;
/** Study mode lasts as long as the lesson, if the human wants it. */
const applyStudy = () => {
  engine.study = ui.study = teaching && store.now.study;
  if (!teaching) {
    moodPicked = false;
    ui.trail = ui.script = undefined; // the map and the text go with the lesson
  }
  applyMood();
};
const autoPhase = () => {
  if (teaching) return 'lesson';
  return turnActive ? (Date.now() - turnStarted > BUSY_LONG_SEC * 1000 ? 'busy_long' : 'busy') : 'waiting';
};
const goAuto = () => {
  const p = autoPhase();
  if (deck.play(p)) return;
  if (p === 'busy_long') deck.play('busy');
  if (p === 'lesson') deck.play('question') || deck.play('waiting');
};

function turnStart() {
  lullaby.cancel();
  turnActive = true; turnStarted = Date.now(); ui.busy = true;
  hype.turnStart(lastRequest);
  goAuto();
  clearTimeout(longTimer);
  longTimer = setTimeout(() => { if (turnActive) goAuto(); }, BUSY_LONG_SEC * 1000);
}
function turnEnd() {
  turnActive = false; ui.busy = false;
  clearTimeout(longTimer);
  teaching = false; // a lesson left open (answered in chat, or interrupted) ends with the turn
  applyStudy();
  goAuto();
}

// ── user input → agent ───────────────────────────────────────────────────
const inbox: SDKUserMessage[] = [];
let wake: (() => void) | undefined;
let lastRequest = '';
let finalText: string[] = []; // text blocks since the last tool call = the turn's closing report
function send(text: string) {
  lastRequest = text;
  inbox.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
  wake?.();
}
async function* userStream(): AsyncGenerator<SDKUserMessage> {
  while (true) {
    while (inbox.length) { turnStart(); yield inbox.shift()!; }
    await new Promise<void>((r) => (wake = r));
  }
}

const stage = {
  showVisual: (v: any) => { ui.visual = { ...v, until: ui.bar + (v.bars ?? 8), since: Date.now() }; },
  defineScene: (name: string, code: string, phases?: string[], show?: boolean) => {
    ui.scenes.define(name, code, phases);
    if (show) { ui.sceneName = name; if (ui.visual) ui.visual.scene = undefined; }
    return ui.scenes.names();
  },
  sceneNames: () => ui.scenes.names(),
  askHuman: (q: string, choices: string[]) => ui.ask(q, choices).then((a) => { vj.touch(); return a; }),
  autoPhase,
  showDiff: async (file?: string, at?: { line?: number; search?: string }) => {
    await diff.refresh();
    bringUp(diff);
    const f = diff.focus(file, at);
    return { found: !file || !!f, summary: diff.summary(), shown: f?.path };
  },
  closeDiff: () => diff.close(),
  showCode: async (file: string, spot: Spot, caption?: string) => {
    const shown = await board.show(file, spot, caption);
    bringUp(board);
    return shown;
  },
  closeCode: () => { board.close(); pictures.close(); },
  showPicture: (scene: Scene, state: State, caption?: string) => {
    ui.diff?.close();
    page.open = false;
    pictures.show(scene, state, caption);
  },
  actPicture: (action: Action, clock?: () => number) => pictures.act(action, clock),
  posePicture: (state: State) => pictures.pose(state),
  showScript: (script: Script) => {
    // a new step: its whole text joins the transcript, to be scrolled back later
    if (ui.study && ui.script?.sentences !== script.sentences) for (const s of script.sentences) ui.log(s);
    ui.script = script;
  },
  checkPicture: async (scene: Scene, states: State[]) => {
    if (!showsPictures()) throw new Error('this terminal cannot show pictures (it takes kitty or Ghostty, outside tmux): use a sketch or code instead');
    await pictures.check(scene, states);
  },
  locateCode: (file: string, spot: Spot) => board.locate(file, spot),
  showSketch: async (sketch: Sketch, caption?: string) => {
    board.showSketch(sketch, caption);
    bringUp(board);
  },
  locateSketch: async (sketch: Sketch) => board.locateSketch(sketch),
  setTeaching: (on: boolean) => { teaching = on; applyStudy(); },
  /** A lesson step starts: move the map along and head its captions. */
  stepStarts: (heading: string, trail?: Trail) => {
    ui.trail = trail;
    if (ui.study) ui.log(`\x1b[2m── ${heading}\x1b[0m`);
  },
  readCode: async (file: string, spot: Spot) => {
    const { path, rows, from = 1, to = rows.length } = await board.locate(file, spot);
    return { file: path, from, lines: rows.slice(from - 1, to).map((r) => r.text) };
  },
};

// ── code pane: diff and board ────────────────────────────────────────────
let diffTimer: NodeJS.Timeout | undefined;
/** Re-read what is on screen soon (debounced): edits land in bursts. */
const refreshDiffSoon = () => {
  if (!ui.diff?.open) return;
  clearTimeout(diffTimer);
  diffTimer = setTimeout(() => void ui.diff?.refresh(), 300);
};
/** /board: the human opens a file themselves, e.g. "src/tui.ts:40-60". No argument shows or hides the board. */
async function toggleBoard(args: string) {
  if (!args) {
    if (pictures.open) return pictures.close();
    if (board.open) return board.close();
    if (!board.files.length) return say('board: give it a file, e.g. /board src/board.ts:40-60');
    page.open = false;
    bringUp(board);
    return void board.refresh();
  }
  const [, file, from, to] = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(args)!;
  await board.show(file, { from: from ? Number(from) : undefined, to: to ? Number(to) : undefined });
  page.open = false;
  bringUp(board);
}
function toggleDiff(file?: string) {
  // from the settings page, asking for the diff brings it to the front rather than closing it
  const behind = page.open;
  page.open = false;
  if (diff.open && !file && !behind) return diff.close();
  bringUp(diff);
  // the human asked for it: hand them the keyboard, unless they're typing or there is a question to answer
  if (ui.editor.empty && ui.mode.kind === 'prompt') diff.setPane('diff');
  void diff.refresh().then(() => {
    if (file && !diff.focus(file)) say(`diff: no changed file matching "${file}"`);
  });
}

// ── permission modes ─────────────────────────────────────────────────────
let currentMode: PermissionMode = permissionMode;
let autoAvailable = true;
ui.permissionMode = currentMode;
const showMode = (m: PermissionMode) => { currentMode = ui.permissionMode = m; ui.settle(m); };
/** Only for the human's own picks: not for modes the agent or a command line flag puts us in. */
function rememberMode(mode: PermissionMode) {
  if (mode !== 'bypassPermissions') store.set('permissionMode', mode);
}
async function setMode(mode: PermissionMode) {
  if (mode === 'bypassPermissions' && !allowBypass) throw new Error('bypass needs a restart with --dangerously-skip-permissions');
  // the CLI has the last word: never show a mode that isn't in effect
  const now = (await q.setPermissionMode(mode))?.mode ?? mode;
  showMode(now);
  if (now !== mode) throw new Error(`${mode} refused, still ${MODES[now].label}`);
  rememberMode(mode);
  say(`${MODES[mode].label}: ${MODES[mode].help}`);
}
/** shift+tab: serialized, so quick presses walk the ring one step at a time. */
let cycling: Promise<void> = Promise.resolve();
function cycleMode() {
  cycling = cycling.then(async () => {
    const next = nextMode(currentMode, { bypass: allowBypass, auto: autoAvailable });
    try { await setMode(next); }
    catch (e: any) {
      if (next !== 'auto') return say(`mode: ${e?.message ?? e}`);
      // not offered for this account or model: leave it out of the ring
      autoAvailable = false;
      say(`auto mode unavailable: ${e?.message ?? e}`);
      await setMode(nextMode('auto', { bypass: allowBypass, auto: true })).catch((e) => say(`mode: ${e?.message ?? e}`));
    }
  });
}

const q = query({
  prompt: userStream(),
  options: {
    cwd,
    permissionMode,
    ...(allowBypass ? { allowDangerouslySkipPermissions: true } : {}),
    ...(MODEL ? { model: MODEL } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: djSystemPrompt(listenerSummary(), band.enabled ? band.key : undefined) },
    mcpServers: { dj: djServer(deck, mc, stage) },
    allowedTools: DJ_TOOL_NAMES,
    settingSources: ['user', 'project', 'local'],
    canUseTool: permissionHandler({
      ui,
      allowed: DJ_TOOL_NAMES,
      onMode: (m) => { showMode(m); rememberMode(m); },
      onWaiting: () => { deck.play('question') || deck.play('waiting'); },
      onAnswered: () => goAuto(),
    }),
    stderr: () => {},
  },
});

// ── usage in the top panel ───────────────────────────────────────────────
const usage = new UsageMeter(q);
ui.usage = () => usage.value;
ui.sideCost = () => band.costUsd + vj.costUsd + hype.costUsd + digger.costUsd;

// ── mood: energetic / soft / focus for the session ───────────────────────
/** Phases we already asked the agent to write soft versions of (ask once per phase). */
const softAsked = new Set<string>();
/** The human switched the mood (the deck already follows): announce it, and get proper loops written. */
function moodChanged(mood: Mood) {
  if (mood === 'focus') return say('◎ focus: binaural beats, noise and a deep voice (wear headphones for the beats)');
  if (band.enabled) {
    say(mood === 'soft' ? '☾ soft: the house band is on it' : '☀ energetic: the full loops are back');
    return band.fill();
  }
  if (mood === 'energetic') return say('☀ energetic: the full loops are back');
  const missing = deck.missingSoft(MAIN_PHASES).filter((p) => !softAsked.has(p));
  say(`☾ soft: ${missing.length ? 'toned down now; asking the DJ for proper soft loops' : 'soft loops on'}`);
  if (!missing.length) return;
  missing.forEach((p) => softAsked.add(p));
  // the DJ writes real soft versions; until they land, the deck softens the loud ones itself
  send(`[DJ MOOD → soft] The human switched the session to soft music. Compose soft versions of these phases: ${missing.map((p) => p + '_soft').join(', ')} ` +
    '(gentle: low or no kick, slower, warm pads, bells, plucks, little drive). Compose only; no performance, no visual, no other work. Then end your turn in one short line.');
}

/** /dj: the human's wish goes to whoever is putting the music on — the house band, or the agent without it. */
async function djWish(args: string) {
  if (!args) return say(band.wish ? `dj: playing your wish "${band.wish}" (/dj off to drop it)` : 'dj: tell me what to play, e.g. /dj dusty jazz house with rhodes');
  const wish = /^(off|reset|clear)$/i.test(args) ? '' : args;
  if (band.enabled && store.now.mood !== 'focus') {
    say(wish ? '♬ dj: the house band heard you, new loops coming…' : '♬ dj: wish dropped, the band picks again');
    const landed = await band.request(wish);
    if (!landed) say('♬ dj: no new loop landed, the old ones keep playing');
    return;
  }
  band.wish = wish; // remembered in case the band comes back
  if (store.now.mood === 'focus') return say('dj: focus plays its own fixed beds; the wish applies in the other moods');
  if (!wish) return say('dj: wish dropped');
  say('♬ dj: asking Claude to play it');
  const phases = MAIN_PHASES.map((p) => (store.now.mood === 'soft' ? p + Deck.SOFT_SUFFIX : p));
  send(`[DJ WISH] The human asks for this music: ${wish}\nCompose it now for these phases: ${phases.join(', ')}. ` +
    'Compose only; no performance, no visual, no other work. Then end your turn in one short line.');
}

/** A setting changed while playing (button, settings page or slash command). */
store.onChange = (key) => {
  if (key === 'mood' && teaching) moodPicked = true;
  sync[key]?.();
  if (key === 'mood') void moodChanged(store.now.mood);
  else if (key === 'study') { applyStudy(); say(`study mode ${store.now.study ? 'on: lessons play with the focus sounds and voice, on a calm screen' : 'off'}`); }
  else if (key === 'band' && band.enabled) void band.fill();
  else if (key === 'lullaby') ui.log(`\x1b[35m♡ lullaby ${lullaby.enabled ? 'on: long wrap-ups get sung softly' : 'off'}\x1b[0m`);
  else if (key === 'hype') say(`hype man ${hype.enabled ? 'on' : 'off'}`);
};

// ── slash commands ───────────────────────────────────────────────────────
const say = (m: string) => ui.log(`\x1b[35m♫\x1b[0m ${m}`);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const EVOLVE_LEVELS: Record<string, number> = { off: 0, low: 0.5, on: 1, wild: 2 };
const local: (Command & { run: (args: string, typed: string) => void | Promise<void> })[] = [
  { name: 'help', description: 'List commands and keys', source: 'dj', run: () => {
    say('commands: ' + ui.commands.map((c) => `/${c.name}`).join(' '));
    say('keys: shift+tab permission mode · enter send · ctrl+x stop the agent · tab mute · ctrl+s skip vocals · ctrl+o settings · ctrl+l lullaby · ctrl+t mood · ctrl+g diff · ctrl+c quit');
    say('mouse: the buttons, answers and settings are clickable, the wheel scrolls');
    say('lessons: esc pause · with nothing typed: enter or space play · ← back a sentence · ↓ again · → skip · click a word to hear from it');
    say('lesson text (ctrl+w k): h j k l w b e 0 $ f t ; , gg G ( ) / ? n N and counts · enter play from the cursor · esc pause · i or ctrl+w j back to prompt');
    say('chat text: wheel scrolls · drag selects and copies · double-click a word, triple-click a line · shift+drag for the terminal\'s own selection');
    say('windows (files, diff, prompt): ctrl+w h/j/k/l move, from anywhere · ctrl+w w cycle · i back to prompt');
    say('files / diff (vim): j k h l 0 $ · gg G :42 · ctrl+d/u ctrl+f/b ctrl+e/y · H M L zz zt zb');
    say('files / diff: ]c [c hunk · ]f [f file · / n N search · i back to prompt · q close');
  } },
  { name: 'exit', aliases: ['quit'], description: 'Leave the club', source: 'dj', run: () => ui.onQuit() },
  { name: 'mute', description: 'Mute / unmute the music', source: 'dj', run: () => ui.onToggleMute() },
  { name: 'mood', aliases: ['soft', 'energy', 'focus'], argumentHint: `[${MOODS.join('|')}]`, description: 'Energetic, soft or focus music for the session (ctrl+t)', source: 'dj', run: (a, name) => {
    const asked = /^(hard|loud)$/.test(a) ? 'energetic' : a || (name === 'focus' || name === 'soft' ? name : '');
    const mood = asked ? MOODS.find((m) => m === asked) : nextMood(deck.mood);
    if (!mood) return say(`mood: ${MOODS.join(', ')}`);
    pickMood(mood);
  } },
  { name: 'settings', aliases: ['mixer', 'voices'], argumentHint: `[${TABS.join('|')}]`, description: 'Mixer, voice pool and switches (ctrl+o)', source: 'dj', run: (a) => {
    if (a && !TABS.includes(a as Tab)) return say(`settings: ${TABS.join(', ')}`);
    toggleSettings((a || undefined) as Tab | undefined);
  } },
  { name: 'mouse', argumentHint: '[on|off]', description: 'Clickable buttons (off gives text selection back to the terminal)', source: 'dj', run: (a) => {
    if (a && !/^(on|off)$/.test(a)) return say('mouse: on or off');
    store.set('mouse', a ? a === 'on' : !store.now.mouse);
    say(`mouse ${store.now.mouse ? 'on' : 'off'}`);
  } },
  { name: 'lullaby', description: 'Toggle lullaby mode (long wrap-ups get sung softly)', source: 'dj', run: () => ui.onToggleLullaby() },
  { name: 'study', argumentHint: '[on|off]', description: 'Lessons with the focus sounds and voice, on a calm screen', source: 'dj', run: (a) => {
    if (a && !/^(on|off)$/.test(a)) return say('study: on or off');
    store.set('study', a ? a === 'on' : !store.now.study);
  } },
  { name: 'skip', description: 'Skip the vocals currently playing', source: 'dj', run: () => ui.onSkipVocals() },
  { name: 'evolve', argumentHint: '[off|low|on|wild]', description: 'How much the arrangement reshapes the loops', source: 'dj', run: (a) => {
    if (a) {
      if (!(a in EVOLVE_LEVELS)) return say(`evolve: off, low, on or wild`);
      store.set('evolve', EVOLVE_LEVELS[a]);
    }
    const lvl = Object.entries(EVOLVE_LEVELS).find(([, v]) => v === deck.evolver.scale)?.[0] ?? deck.evolver.scale;
    say(`evolve ${lvl} (effective ${deck.evolver.effective.toFixed(2)} on this loop)`);
  } },
  { name: 'section', argumentHint: '<name>', description: `Force the next 8-bar block: ${Evolver.names.join(', ')}`, source: 'dj', run: (a) => {
    try { deck.evolver.force(a); say(`next block: ${a}`); } catch (e: any) { say(e.message); }
  } },
  { name: 'phase', argumentHint: '<name>', description: 'Play a phase loop now (until the next automatic switch)', source: 'dj', run: (a) => {
    if (!a) return say(`phases: ${[...deck.loops.keys()].join(', ')} (playing ${deck.phase})`);
    if (a === 'silence') { deck.play('silence'); return say('silence'); }
    say(deck.play(a) ? `dropping ${a}` : `no loop for "${a}"`);
  } },
  { name: 'loops', description: 'What is on the deck', source: 'dj', run: () => {
    for (const l of deck.loops.values()) say(`${l.phase}${l.phase === deck.phase ? ' ▶' : ''}  ${l.bpm ?? 126}bpm  ${l.patterns.length} var${l.dug ? ` (${l.dug} dug)` : ''}  evolve ${l.evolve ?? 0.5}${l.note ? `  — ${l.note}` : ''}`);
  } },
  { name: 'scene', argumentHint: '[name]', description: 'Show a visual scene now, or list them', source: 'dj', run: (a) => {
    if (!a) return say(`scenes: ${ui.scenes.names().join(', ')} (showing ${ui.sceneName})`);
    if (!ui.scenes.get(a)) return say(`no scene "${a}"`);
    ui.sceneName = a; if (ui.visual) ui.visual.scene = undefined;
  } },
  { name: 'model', argumentHint: '[model]', description: 'Switch the Claude model, or list them', source: 'dj', run: async (a) => {
    if (a) { await q.setModel(a); return say(`model → ${a}`); }
    const ms = await q.supportedModels();
    say('models: ' + ms.map((m) => `${m.value} (${m.displayName})`).join(', '));
  } },
  { name: 'mode', argumentHint: '[manual|acceptEdits|plan|auto]', description: 'Change the permission mode (shift+tab cycles)', source: 'dj', run: async (a) => {
    if (!a) return say(`${MODES[currentMode].label} · modes: manual, acceptEdits, plan, auto, dontAsk${allowBypass ? ', bypass' : ''}`);
    const m = parseMode(a);
    if (!m) return say(`mode: no such mode "${a}"`);
    await setMode(m);
  } },
  { name: 'plan', argumentHint: '[task]', description: 'Plan mode, optionally with a task to plan', source: 'dj', run: async (a) => {
    await setMode('plan');
    if (a) ask(a);
  } },
  { name: 'dj', argumentHint: '<the music you want|off>', description: 'Ask the DJ for a kind of music', source: 'dj', run: djWish },
  { name: 'band', argumentHint: '[on|off|new [phase] [wish]|fresh|<model>]', description: 'House band: a small model writes the loop of every phase', source: 'dj', run: async (a) => {
    const [word = '', ...rest] = a.split(/\s+/).filter(Boolean);
    if (word === 'on' || word === 'off') store.set('band', word === 'on');
    else if (word === 'fresh') band.fresh = !band.fresh;
    else if (word === 'new') {
      const named = rest[0] && HouseBand.knows(rest[0]);
      const phase = named ? rest.shift()! : deck.current?.phase ?? 'waiting';
      if (!HouseBand.knows(phase)) return say(`band: I write ${Object.keys(BRIEFS).join(', ')} (and _soft versions), not "${phase}"`);
      say(`band: writing a new ${phase}…`);
      await band.compose(phase, { direction: rest.join(' ') || undefined, force: true });
      return;
    }
    else if (word) band.model = word;
    say(`band ${band.enabled ? 'on' : 'off'} · ${band.model} · key ${band.key} · new loops per task ${band.fresh ? 'on' : 'off'} · ${band.composed} composed / ${band.calls} calls / ${band.failed} failed · $${band.costUsd.toFixed(4)}`);
  } },
  { name: 'digger', argumentHint: '[on|off|now|crate <n>|<model>|<seconds>]', description: 'Crate digger: a small model writes fresh variations of the playing loop', source: 'dj', run: async (a) => {
    if (a === 'on' || a === 'off') store.set('digger', a === 'on');
    else if (a === 'now') {
      if (!digger.eligible(deck.current)) return say(`digger: nothing to dig on "${deck.phase}"`);
      say('digging…'); await digger.dig(deck.current); return;
    }
    else if (/^crate\s+\d+$/.test(a)) digger.crateSize = Math.max(1, Math.min(8, Number(a.split(/\s+/)[1])));
    else if (/^\d+$/.test(a)) store.set('diggerSec', clamp(Number(a), 10, 600));
    else if (a) digger.model = a;
    say(`digger ${digger.enabled ? 'on' : 'off'} · ${digger.model} · every ${digger.everySec}s · crate ${digger.crateSize}${deck.current ? ` (${deck.phase}: ${deck.current.patterns.length})` : ''} · ${digger.dug} dug / ${digger.calls} calls / ${digger.failed} failed · $${digger.costUsd.toFixed(4)}`);
  } },
  { name: 'hype', argumentHint: '[on|off|<model>|<bars>]', description: 'Hype man: a tiny model ad-libs over every phase', source: 'dj', run: (a) => {
    if (a === 'on' || a === 'off') store.set('hype', a === 'on');
    else if (/^\d+$/.test(a)) store.set('hypeBars', clamp(Number(a), 2, 32));
    else if (a) hype.model = a;
    say(`hype ${hype.enabled ? 'on' : 'off'} · ${hype.model} · ad-lib after ${hype.gapBars} quiet bars · ${hype.sung} sung / ${hype.calls} calls · $${hype.costUsd.toFixed(4)}`);
  } },
  { name: 'vj', argumentHint: '[on|off|now|scene|morph|<model>|<bars>]', description: 'VJ: a small model writes strange words, drawings and new scenes', source: 'dj', run: async (a) => {
    if (a === 'on' || a === 'off') store.set('vj', a === 'on');
    else if (a === 'now' || a === 'scene') {
      say(`vj: ${a === 'now' ? 'writing…' : 'breeding a scene…'}`);
      await vj.write(deck.phase, { force: a === 'now' ? 'words' : 'scene' });
      return;
    }
    else if (a === 'morph') { store.set('morph', !store.now.morph); return say(`vj: scene folds and dissolves ${ui.morph ? 'on' : 'off'}`); }
    else if (/^\d+$/.test(a)) store.set('vjBars', clamp(Number(a), 2, 32));
    else if (a) vj.model = a;
    say(`vj ${vj.enabled ? 'on' : 'off'} · ${vj.model} · new words every ${vj.every} bars · ${vj.shown} shown / ${vj.bred} scenes bred / ${vj.calls} calls / ${vj.failed} failed · $${vj.costUsd.toFixed(4)}`);
  } },
  { name: 'diff', argumentHint: '[file]', description: 'Show / hide what changed since HEAD (ctrl+g)', source: 'dj', run: (a) => toggleDiff(a || undefined) },
  { name: 'board', argumentHint: '[file[:from-to]]', description: 'Show a file on the code board, with a spotlight on some lines', source: 'dj', run: toggleBoard },
  { name: 'cls', description: 'Clear the transcript panel', source: 'dj', run: () => ui.transcript.clear() },
];
let remoteCommands: Command[] = [];
let hiddenCommands = new Set<string>();
function setRemoteCommands(cmds: { name: string; description: string; argumentHint: string; aliases?: string[] }[]) {
  remoteCommands = cmds.filter((c) => !hiddenCommands.has(c.name)).map((c) => ({ ...c, source: 'claude' as const }));
  ui.commands = mergeCommands(local, remoteCommands);
}
ui.commands = mergeCommands(local, []);

function submit(text: string) {
  const cmd = parseCommand(text);
  vj.touch(cmd ? undefined : text);
  const mine = cmd && local.find((c) => c.name === cmd.name || c.aliases?.includes(cmd.name));
  if (mine) {
    ui.log(`\x1b[2m❯ ${text}\x1b[0m`);
    Promise.resolve(mine.run(cmd.args, cmd.name)).catch((e) => say(`/${mine.name}: ${e?.message ?? e}`));
    return;
  }
  // everything else (plain prompts, Claude Code commands, skills) goes to the agent as-is
  ui.log(`\x1b[1m❯ ${text}\x1b[0m`);
  if (cmd) send(text);
  else ask(text);
}
/** A new task from the human: the band changes the working music while the agent gets going. */
function ask(text: string) {
  band.newTask(text);
  send(text);
}

// ── agent output → transcript ────────────────────────────────────────────
function shortInput(name: string, input: any): string {
  if (!input) return '';
  if (name === 'mcp__dj__perform' || name === 'mcp__dj__ask') return (input.lines ?? []).map((l: any) => l.text).join(' / ');
  if (name === 'mcp__dj__compose') return (input.loops ?? []).map((l: any) => l.phase).join(', ');
  if (name === 'mcp__dj__play') return input.phase;
  if (name === 'mcp__dj__visual') return input.text ?? input.mode ?? 'art';
  return String(input.command ?? input.file_path ?? input.file ?? input.pattern ?? input.description ?? '').slice(0, 120);
}

(async () => {
  try {
    for await (const m of q as AsyncIterable<any>) {
      if (m.type === 'system' && m.subtype === 'init') {
        hiddenCommands = new Set(m.terminal_slash_commands ?? []);
        if (!remoteCommands.length) setRemoteCommands((m.slash_commands ?? []).map((name: string) => ({ name, description: '', argumentHint: '' })));
        q.supportedCommands().then(setRemoteCommands, () => {});
        if (m.permissionMode) showMode(m.permissionMode);
      } else if (m.type === 'system' && m.subtype === 'status') {
        if (m.permissionMode) showMode(m.permissionMode); // the agent entered or left plan mode
      } else if (m.type === 'system' && m.subtype === 'commands_changed') {
        setRemoteCommands(m.commands ?? []);
      } else if (m.type === 'system' && m.subtype === 'local_command_output') {
        ui.log(`\x1b[36m◆\x1b[0m ${String(m.content ?? '').trim()}`);
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        for (const b of m.message.content ?? []) {
          if (b.type === 'text' && b.text.trim()) { ui.log(`\x1b[36m◆\x1b[0m ${b.text.trim()}`); finalText.push(b.text.trim()); }
          else if (b.type === 'tool_use') {
            finalText = [];
            const name = String(b.name).replace('mcp__dj__', '♫ ');
            if (!String(b.name).startsWith('mcp__dj__')) hype.note(`${b.name} ${shortInput(b.name, b.input)}`.trim());
            ui.log(`\x1b[2m  ${name} ${shortInput(b.name, b.input)}\x1b[0m`);
          }
        }
      } else if (m.type === 'user') {
        refreshDiffSoon(); // a tool just finished: files may have moved
        void usage.refresh();
      } else if (m.type === 'rate_limit_event') {
        void usage.refresh();
      } else if (m.type === 'result') {
        if (typeof m.total_cost_usd === 'number') usage.value.cost = m.total_cost_usd;
        void usage.refresh(true);
        if (m.subtype !== 'success') ui.log(`\x1b[31m✗ turn ended: ${m.subtype}\x1b[0m`);
        const report = finalText.join('\n\n');
        finalText = [];
        if (!inbox.length) {
          turnEnd();
          if (m.subtype === 'success' && lullaby.wants(report)) void lullaby.sing(lastRequest, report);
        }
      }
    }
  } catch (e: any) {
    ui.log(`\x1b[31m✗ agent error: ${e?.message ?? e}\x1b[0m`);
    turnEnd();
  }
})();

// ── wiring keys ──────────────────────────────────────────────────────────
ui.onSubmit = submit;
ui.onInterrupt = () => { lullaby.cancel(); mc.stop(); ui.dismiss(); q.interrupt().catch(() => {}); ui.log('\x1b[33m⏹ interrupted\x1b[0m'); };
ui.onCycleMode = cycleMode;
ui.onToggleDiff = () => toggleDiff();
ui.onToggleMute = () => { engine.muted = !engine.muted; ui.muted = engine.muted; };
ui.onToggleMood = () => pickMood(nextMood(deck.mood));
ui.onSkipVocals = () => {
  if (lullaby.active) lullaby.cancel();
  else if (ui.script?.control) ui.script.control('pause'); // in a lesson, silence can be taken back
  else mc.stop();
};
ui.onToggleLullaby = () => store.set('lullaby', !store.now.lullaby);
ui.onToggleSettings = () => toggleSettings();
ui.buttons = () => {
  const s = store.now;
  return [
    { label: '☀ hard', on: deck.mood === 'energetic', color: [255, 190, 60], press: () => pickMood('energetic') },
    { label: '☾ soft', on: deck.mood === 'soft', color: [150, 200, 255], press: () => pickMood('soft') },
    { label: '◎ focus', on: deck.mood === 'focus', color: [150, 230, 190], press: () => pickMood('focus') },
    { label: '♡ lullaby', on: s.lullaby, color: [255, 150, 200], press: ui.onToggleLullaby },
    { label: '♫ hype', on: s.hype, color: [210, 130, 255], press: () => store.set('hype', !s.hype) },
    { label: ui.muted ? '✕ muted' : '♪ mute', on: ui.muted, color: [255, 100, 100], press: ui.onToggleMute },
    { label: '± diff', on: diff.open && !page.open, color: [110, 230, 150], press: ui.onToggleDiff },
    { label: '⚙ settings', on: page.open, color: [120, 230, 230], press: ui.onToggleSettings },
    ...(turnActive ? [{ label: '■ stop', press: ui.onInterrupt }] : []),
  ];
};
let quitting = false;
ui.onQuit = () => {
  if (quitting) return;
  quitting = true;
  store.flush();
  ui.stop();
  if (store.problem) console.log(store.problem);
  engine.stop();
  if (record) { engine.saveCapture(record); console.log(`recorded ${record}`); }
  q.close();
  process.exit(0);
};
process.on('SIGTERM', ui.onQuit);

// ── go ───────────────────────────────────────────────────────────────────
ui.start();
if (updateNote) ui.log(`\x1b[2m${updateNote}\x1b[0m`);
ui.log('\x1b[2mloading voice model…\x1b[0m');
engine.start({ sink: flag('--silent') ? 'null' : 'auto', capture: !!record });
if (engine.player) ui.log(`\x1b[2maudio out: ${engine.player}\x1b[0m`);
ui.log(`\x1b[2mmodel: ${MODEL ?? 'default (from your Claude Code settings)'}\x1b[0m`);
mc.ready.then(() => ui.log('\x1b[2mvoice ready.\x1b[0m'), (e) => ui.log(`\x1b[31mvoice failed: ${e}\x1b[0m`));
if (store.problem) say(store.problem);
band.fill(); // every phase at once: music within seconds, before the agent says a word
void usage.refresh(true); // plan limits show before the first prompt
if (!flag('--no-soundcheck')) {
  if (band.enabled) send(BAND_SOUNDCHECK);
  else send(deck.mood === 'soft' ? `${SOUNDCHECK}\nThe human started in SOFT mood: compose busy_soft, busy_long_soft, waiting_soft and question_soft too, and play "waiting".` : SOUNDCHECK);
}
else turnEnd();
