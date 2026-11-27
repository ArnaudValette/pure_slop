// The DJ's instruments, exposed to Claude as an in-process MCP server ("dj").
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { Deck } from '../music/deck.ts';
import type { MC, Line } from '../voice/mc.ts';
import { recordAnswer } from './listener.ts';
import { Evolver } from '../music/evolve.ts';
import { FONTS } from '../fonts.ts';
import { SKETCH_WIDTH, type Shown, type Sketch, type Spot } from '../board.ts';
import { Lesson, completeSketches, isPicture, mapStep, readCode, validate, type Classroom, type Draft, type ReadCode } from '../lesson.ts';
import type { Script } from '../narration.ts';
import type { Action, Scene, State } from '../picture/scene.ts';
import type { Trail } from '../trail.ts';

export const DEFAULT_CHOICES = ['got it', 'too complex', 'more detail', 'again', 'next', 'stop'];

/** What the UI must provide so tools can show things and get answers. */
export interface Stage {
  showVisual(v: { text?: string; art?: string; mode?: string; scene?: string; color?: string; font?: string; bars?: number }): void;
  /** Compile + register a visual loop; throws on errors. Returns all scene names. */
  defineScene(name: string, code: string, phases?: string[], show?: boolean): string[];
  sceneNames(): string[];
  /** Present choices and resolve with the human's answer. */
  askHuman(question: string, choices: string[]): Promise<string | null>;
  /** Phase the runtime would play right now (busy/waiting/...). */
  autoPhase(): string;
  /** Open the diff pane (fresh), focused on a file and optionally a line / text. */
  showDiff(file?: string, at?: { line?: number; search?: string }): Promise<{ found: boolean; summary: string; shown?: string }>;
  closeDiff(): void;
  /** Put a project file on the code board, spotlight on some lines. Throws if it can't be shown. */
  showCode(file: string, spot: Spot, caption?: string): Promise<Shown>;
  closeCode(): void;
  /** Throw if this code can't be put on the board. */
  locateCode(file: string, spot: Spot): Promise<unknown>;
  /** Put a drawing on the board. Throws if it can't be shown. */
  showSketch(sketch: Sketch, caption?: string): Promise<unknown>;
  /** Throw if this drawing can't be put on the board. */
  locateSketch(sketch: Sketch): Promise<unknown>;
  /** Put a picture on the screen, in a given state. */
  showPicture(scene: Scene, state: State, caption?: string): void;
  actPicture(action: Action, clock?: () => number): void;
  posePicture(state: State): void;
  /** The text of the lesson step, kept on screen. */
  showScript(script: Script): void;
  /** Throw if the terminal can't show pictures, or if this one can't be drawn. */
  checkPicture(scene: Scene, states: State[]): Promise<void>;
  /** A lesson is on (or over): the music follows, and study mode with it. */
  setTeaching(on: boolean): void;
  /** A lesson step is about to be played; `trail` is the map to keep on screen with it. */
  stepStarts(heading: string, trail?: Trail): void;
  /** The lines a "code" object of a picture points at. Throws if the file can't be shown. */
  readCode: ReadCode;
}

const lineSchema = z.object({
  text: z.string().describe('One line of lyrics, ideally 5-12 words. Pronounceable words only.'),
  style: z.enum(['rap', 'hook', 'whisper', 'croon']).optional().describe('croon: soft, clean female voice (lullabies)'),
  harmony: z.boolean().optional().describe('croon: add a second female voice. With a melody: a harmony a diatonic third below'),
  melody: z.string().optional().describe('SING the line on pitch: one token per word, "note[,note][:beats]" (default 1 beat), e.g. "e4 g4 a4:.5 g4:.5 e4 d4,c4:4". "-" = spoken word. Beats of a line should add to 4 or 8. Use the key of the playing loop; female voices a3..d5, male voices a2..e4'),
  key: z.string().optional().describe('Key of the melody, e.g. "G minor" (for harmony)'),
  voice: z.string().optional().describe('Kokoro voice id, e.g. am_michael, am_puck, af_heart, af_nicole, bf_emma, bm_george'),
});

const range = z.tuple([z.number(), z.number()]);
const amount = z.union([z.number(), z.string()]);
const hidden = z.boolean().optional().describe('Not on screen until a sentence shows it');

const sceneSchema = z.object({
  vars: z.record(z.string(), z.number()).optional().describe('Variables, with their starting values, e.g. {"n": 4}'),
  whole: z.array(z.string()).optional().describe('Variables that only take whole values while they move'),
  objects: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('formula'), id: z.string(), tex: z.string().describe('LaTeX. \\val{expr} or \\val[3]{expr} prints a value; \\mark{name}{..} is a part a sentence can light'), hidden }),
    z.object({ kind: z.literal('text'), id: z.string(), text: z.string().max(240), hidden }),
    z.object({
      kind: z.literal('plot'), id: z.string(), x: range, y: range, hidden,
      curves: z.array(z.object({ id: z.string(), f: z.string().describe('In x and the variables, e.g. "a*x^2". Products need "*"'), label: z.string().optional().describe('LaTeX'), hidden })).max(6).optional(),
      bars: z.array(z.object({ id: z.string(), f: z.string(), from: amount, to: amount, n: amount, sample: z.enum(['left', 'mid', 'right']).optional(), hidden })).max(3).optional().describe('Rectangles under f: their number n may be a variable'),
    }),
    z.object({
      kind: z.literal('diagram'), id: z.string(), hidden,
      nodes: z.array(z.object({ id: z.string(), label: z.string().max(60).describe('Short; "\\n" starts a new row'), at: range.optional().describe('Grid cell [column, row]; omit for automatic layout'), hidden })).min(1).max(12),
      arrows: z.array(z.object({ id: z.string(), from: z.string(), to: z.string(), label: z.string().max(20).optional(), hidden })).max(20).optional(),
      direction: z.enum(['right', 'down']).optional().describe('Which way the arrows run. Default right.'),
    }),
    z.object({ kind: z.literal('table'), id: z.string(), rows: z.array(z.array(z.string().max(30))).min(1).max(12), header: z.boolean().optional().describe('Default true: the first row names the columns'), hidden }),
    z.object({
      kind: z.literal('code'), id: z.string(), hidden,
      file: z.string().describe('A project file: its lines are read for you'),
      from: z.number().int().min(1).optional(), to: z.number().int().min(1).optional().describe('30 lines at most, fewer read better'), search: z.string().optional(),
    }),
  ])).min(1).max(10),
});

const actionSchema = z.object({
  show: z.array(z.string()).optional(),
  hide: z.array(z.string()).optional(),
  lit: z.array(z.string()).optional().describe('Highlighted from now on (replaces the previous ones): ids (a box, an arrow...), "formulaId.markName", "barsId.3", "tableId.2" (row after the header), "tableId.2.1" (cell), "codeId.12" or "codeId.12-18" (line numbers of the file)'),
  set: z.record(z.string(), z.number()).optional().describe('Variables move to these values, animated'),
  seconds: z.number().min(0.2).max(20).optional().describe('Duration of that movement'),
});

const stepSchema = z.object({
  say: z.array(z.object({
    text: z.string().describe('One complete sentence, about 12 to 25 words, that still makes sense if the one before was missed. Pronounceable words only.'),
    voice: lineSchema.shape.voice,
    do: actionSchema.optional().describe('What happens on the picture as this sentence starts'),
  })).min(1).max(8).describe('What the voice says, and what is written on screen: 3 to 6 linked sentences, the last one summing up the step.'),
  picture: z.object({
    title: z.string().min(1).max(30).describe('Name of the picture'),
    scene: sceneSchema.optional().describe('What is in it. Omit to continue an earlier picture with this title, as the steps before left it.'),
  }).optional().describe('Instead of "code": a real picture, laid out for you (formulas, plots, boxes and arrows, tables, code). Preferred whenever the terminal shows pictures.'),
  code: z.object({
    file: z.string(),
    from: z.number().int().min(1).optional(),
    to: z.number().int().min(1).optional(),
    search: z.string().optional(),
  }).optional().describe('Code on the board during this step, like show_code. Omit to keep what is there.'),
  sketch: z.object({
    title: z.string().min(1).max(30).describe('Name of the drawing'),
    lines: z.array(z.string()).optional().describe(`The drawing, one string per row, ${SKETCH_WIDTH} columns at most. Omit to reuse the lines of an earlier step with this title.`),
    reveal: z.number().int().min(1).optional().describe('Show only the first N lines. Default: all'),
    from: z.number().int().min(1).optional().describe('First line of the spotlight, among the revealed ones'),
    to: z.number().int().min(1).optional(),
    search: z.string().optional(),
  }).optional().describe('Instead of code: a drawing in plain text, for terminals without pictures'),
  caption: z.string().max(90).optional().describe('One short line shown above the board'),
  check: z.object({
    question: z.string(),
    choices: z.array(z.string()).min(2).max(4),
    answer: z.string().describe('The right one, copied from choices'),
  }).optional().describe('A real exercise with one right answer, asked at the end of the step'),
});

const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const err = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

export function djServer(deck: Deck, mc: MC, stage: Stage) {
  const playPhase = (phase: string): boolean => {
    if (deck.play(phase)) return true;
    // documented fallbacks: lesson -> question -> waiting, busy_long -> busy
    const fb = ({ lesson: 'question', question: 'waiting', busy_long: 'busy' } as Record<string, string>)[phase];
    return fb ? playPhase(fb) : false;
  };

  /** the lesson in progress, kept between calls so it can be edited and resumed */
  let lesson: Lesson | undefined;
  const classroom: Classroom = {
    locate: async (slide, states) => {
      if (isPicture(slide)) return stage.checkPicture(slide.scene, states ?? []);
      if (!('file' in slide)) return stage.locateSketch(slide);
      const { file, ...spot } = slide;
      return stage.locateCode(file, spot);
    },
    show: async (slide, caption, state, trail) => {
      stage.stepStarts(caption, trail);
      if (!slide) return stage.closeCode();
      if (isPicture(slide)) return stage.showPicture(slide.scene, state!, caption);
      if (!('file' in slide)) return stage.showSketch(slide, caption);
      const { file, ...spot } = slide;
      await stage.showCode(file, spot, caption);
    },
    act: (action, clock) => stage.actPicture(action, clock),
    pose: (state) => stage.posePicture(state),
    script: (script) => stage.showScript(script),
    speak: (lines, started, next, from) => mc.perform(lines, { started, next, from, lesson: true }),
    hush: () => mc.stop(),
    ask: (question, choices) => stage.askHuman(question, choices),
  };

  return createSdkMcpServer({
    name: 'dj',
    version: '0.1.0',
    tools: [
      tool(
        'compose',
        'Write or replace loops (Strudel code) for one or more phases. Each loop is compiled and dry-run; errors come back so you can fix them. A loop for the phase currently playing hot-swaps on the next bar.',
        {
          loops: z.array(z.object({
            phase: z.string().describe('busy | busy_long | waiting | question | any name you invent'),
            code: z.string().describe('A single Strudel expression, e.g. stack(s("bd*4"), ...)'),
            bpm: z.number().min(60).max(200).optional(),
            drive: z.number().min(0).max(1).optional().describe('Distortion on the music bus while this loop plays: 0 clean, 0.35 default warmth, 0.7+ filthy, 1 wrecked'),
            variations: z.array(z.string()).max(6).optional().describe('Alternative versions of this loop (same Strudel rules). The arrangement switches between them every few 8-bar blocks.'),
            evolve: z.number().min(0).max(1).optional().describe('How much the automatic arrangement may reshape the loop: 0 plays it as written, 0.5 default (breakdowns, builds, fills, key lifts), 1 restless'),
            intent: z.string().optional().describe('What you mean by this loop (free text, shown to nobody, kept for you)'),
          })).min(1),
        },
        async ({ loops }) => {
          const report: string[] = [];
          let failed = false;
          for (const l of loops) {
            try {
              await deck.setLoop({ phase: l.phase, code: l.code, bpm: l.bpm, note: l.intent, drive: l.drive, variations: l.variations, evolve: l.evolve, author: 'agent' });
              report.push(`✓ ${l.phase}${l.variations?.length ? ` (+${l.variations.length} variations)` : ''}`);
            }
            catch (e: any) { failed = true; report.push(`✗ ${l.phase}: ${String(e?.message ?? e).slice(0, 300)}`); }
          }
          const text = `${report.join('\n')}\nNow playing: ${deck.phase}. Loops on deck: ${[...deck.loops.keys()].join(', ')}`;
          return failed ? err(text) : ok(text);
        },
      ),
      tool(
        'play',
        'Switch the music to a phase now (quantized to the next bar). Use "silence" to stop the music. The runtime will still switch phases automatically on the next state change (turn start/end, long busy, ask). Optionally force the arrangement section of the next 8-bar block (e.g. "build" to set up a drop, "breakdown" before a big reveal).',
        {
          phase: z.string().optional(),
          section: z.enum(Evolver.names as [string, ...string[]]).optional().describe('Force the next 8-bar block: ' + Evolver.names.join(', ')),
        },
        async ({ phase, section }) => {
          const out: string[] = [];
          if (section) { deck.evolver.force(section); out.push(`Next block: ${section}.`); }
          if (phase === 'silence') { deck.loops.delete('silence'); deck.play('silence'); out.push('Silence.'); }
          else if (phase) {
            if (!playPhase(phase)) return err(`No loop for "${phase}". Compose it first. On deck: ${[...deck.loops.keys()].join(', ') || 'nothing'}`);
            out.push(`Dropping "${phase}" on the next bar.`);
          }
          return out.length ? ok(out.join(' ')) : err('Give a phase and/or a section.');
        },
      ),
      tool(
        'perform',
        'Rap/sing lines on the beat, one line per bar. By default waits until the last line has been heard; pass wait:false to keep working while the vocals play.',
        {
          lines: z.array(lineSchema).min(1).max(24),
          wait: z.boolean().optional(),
          phase: z.string().optional().describe('Optionally switch to this phase for the performance'),
        },
        async ({ lines, wait, phase }) => {
          if (phase) playPhase(phase);
          const p = mc.perform(lines as Line[]);
          if (wait === false) { p.catch(() => {}); return ok(`Queued ${lines.length} line(s).`); }
          await p;
          return ok(`Performed ${lines.length} line(s).`);
        },
      ),
      tool(
        'ask',
        'Sing a question hook, then wait for the human\'s answer. Returns their choice or typed reply. Use it to calibrate the level of explanation and to ask permission to continue.',
        {
          lines: z.array(lineSchema).min(1).max(6).describe('The hook. Usually 1-2 lines, style "hook".'),
          choices: z.array(z.string()).min(2).max(8).optional().describe(`Defaults to: ${DEFAULT_CHOICES.join(' / ')}`),
          topic: z.string().optional().describe('Short label of what is being explained (kept in the listener profile)'),
        },
        async ({ lines, choices, topic }) => {
          const ch = choices ?? DEFAULT_CHOICES;
          const question = lines.map((l) => l.text).join(' / ');
          playPhase('question');
          const answer = stage.askHuman(question, ch);
          let answered = false;
          answer.then(() => { answered = true; mc.stop(); });
          // sing the hook, then repeat it once more if nobody answered yet
          await mc.perform(lines.map((l) => ({ ...l, style: l.style ?? 'hook' })) as Line[]).catch(() => {});
          if (!answered) {
            await new Promise((r) => setTimeout(r, deck.barSeconds() * 4000));
            if (!answered) await mc.perform([{ ...lines[0], style: 'hook' } as Line]).catch(() => {});
          }
          const a = await answer;
          if (a !== null) recordAnswer(a, topic);
          playPhase(stage.autoPhase());
          return ok(a === null ? 'The question was cancelled.' : `Human answered: "${a}"`);
        },
      ),
      tool(
        'visual',
        'Put something on screen. Big text, ASCII art, a code identifier, a mood. Meaning optional. The background is a scene (visual loop): a built-in or one you wrote with `scene`.',
        {
          text: z.string().optional().describe('Shown big and centered'),
          font: z.enum(FONTS as [string, ...string[]]).optional().describe('How the text is drawn. Default block. block/shadow/fade/slant/bricks/dots/self/wire are 5 rows tall, mini is 3, the rest one line; "plain" keeps the case (use it for identifiers)'),
          art: z.string().optional().describe('Multi-line ASCII art'),
          mode: z.string().optional().describe('Background scene name (built-ins: rain, pulse, static, glitch, scroll, flash, waves, plasma, tunnel, matrix, bars, stars, fire, ripple, checker, or your own). "glitch" also shakes the text, "flash" blinks it on the beat.'),
          color: z.string().optional().describe('Any CSS-like color name or #hex'),
          bars: z.number().min(1).max(64).optional().describe('How long it stays (bars). Default 8.'),
        },
        async (v) => {
          if (v.mode && !stage.sceneNames().includes(v.mode)) return err(`No scene "${v.mode}". Scenes: ${stage.sceneNames().join(', ')}`);
          stage.showVisual({ ...v, scene: v.mode });
          return ok('On screen.');
        },
      ),
      tool(
        'scene',
        `Write a visual loop: a tiny per-cell shader for the terminal, run for every cell ~20 times a second.
The code is a JS expression (or a function body with \`return\`) with in scope:
  x, y (cell column/row), t (seconds), Math functions bare (sin, cos, abs, floor, hypot, atan2, PI, min, max...),
  s = { w, h, cx, cy (size/center), beat (0..1, kicks/snares), lvl (0..1 audio level), bar, phase, section,
        rnd(x,y) (random, changes 8x/sec), hash(a,b,c) (stable random 0..1), noise(x,y,z) (smooth 0..1), mem (object kept between frames) }.
Return '' for empty, a character, or ['char', color] where color is a hue number 0..360, '#rrggbb', a name, or [r,g,b].
Cells are about twice as tall as wide: divide dx by 2 for round shapes. One character per cell (no emoji/CJK).
Example: const d = hypot((x-s.cx)/2, y-s.cy); return sin(d - t*5) > .7 - s.beat ? ['#', d*10 + t*40] : ''
Scenes bound to phases show during those phases; unbound ones join the rotation (a new scene every 8 bars).`,
        {
          name: z.string().describe('Scene name (replaces an existing one)'),
          code: z.string(),
          phases: z.array(z.string()).optional().describe('Only show during these phases (e.g. ["busy_long"])'),
          show: z.boolean().optional().describe('Show it right now (default true)'),
        },
        async ({ name, code, phases, show }) => {
          try {
            const names = stage.defineScene(name, code, phases, show ?? true);
            return ok(`✓ scene "${name}"${phases?.length ? ` bound to ${phases.join(', ')}` : ' in rotation'}. Scenes: ${names.join(', ')}`);
          } catch (e: any) { return err(String(e?.message ?? e).slice(0, 400)); }
        },
      ),
      tool(
        'show_diff',
        `Open the diff pane: the real changes in the working tree since HEAD (untracked files included), colored, with line numbers.
It replaces the visuals until closed. Point at what you are singing about: pick the file, and a line (new-side line number) or a text snippet to scroll to and mark.
Call it again with another file/line as the explanation moves on. close: true hides it. Returns the list of changed files with +/- counts.`,
        {
          file: z.string().optional().describe('Path or part of a path, e.g. "src/tui.ts" or "tui"'),
          line: z.number().int().min(1).optional().describe('Line number in the new version to scroll to and mark'),
          search: z.string().optional().describe('Or: a text snippet; scrolls to the first diff row containing it'),
          close: z.boolean().optional(),
        },
        async ({ file, line, search, close }) => {
          if (close) { stage.closeDiff(); return ok('Diff pane closed.'); }
          try {
            const r = await stage.showDiff(file, { line, search });
            if (!r.found) return err(`No changed file matches "${file}". ${r.summary}`);
            return ok(`Showing ${r.shown ?? 'the diff'}. ${r.summary}`);
          } catch (e: any) { return err(String(e?.message ?? e)); }
        },
      ),
      tool(
        'show_code',
        `Open the code board: any file of the project (changed or not), with line numbers, in place of the visuals.
Give a line range (from, to) or a text snippet (search): those lines are spotlit, the rest is dimmed. Use it to teach code: call it again to move the spotlight as the explanation moves on.
Spotlight small blocks (about 1 to 15 lines). The tool does not return the file's content: read the file yourself first. close: true hides the board.`,
        {
          file: z.string().optional().describe('Path or unambiguous part of a path, e.g. "src/tui.ts"'),
          from: z.number().int().min(1).optional().describe('First line of the spotlight'),
          to: z.number().int().min(1).optional().describe('Last line of the spotlight (default: from)'),
          search: z.string().optional().describe('Or: spotlight the first line containing this text'),
          caption: z.string().max(100).optional().describe('One short line saying what to look at, shown above the code'),
          close: z.boolean().optional(),
        },
        async ({ file, from, to, search, caption, close }) => {
          if (close) { stage.closeCode(); return ok('Code board closed.'); }
          if (!file) return err('Give a file to show, or close: true.');
          try {
            const r = await stage.showCode(file, { from, to, search }, caption);
            return ok(`On the board: ${r.path}${r.from ? ` lines ${r.from}-${r.to}` : ''} (of ${r.total}).`);
          } catch (e: any) { return err(String(e?.message ?? e)); }
        },
      ),
      tool(
        'teach',
        `Give a lesson: a list of steps, played with voice and board in step. This is the way to explain anything longer than a couple of lines.
A new lesson needs a goal and the reason for its order: they open it, as a map with the steps' captions. Most concrete first: the problem, then the solution, then how it is built. One new idea per step.
A step shows code (a spotlight on a project file), a picture, or a sketch (a drawing in characters).
A picture is real graphics: you name objects (formula, text, plot with curves and rectangles, diagram of boxes and arrows, table, code) and variables, the program lays them out: drawings on the left, formulas and text on the right; with no text, drawings sit side by side (stacked if a row of more than 3 boxes needs the width). Each spoken line can carry "do" (show, hide, lit, set), applied as that line starts: light what you are talking about, every sentence. Later steps name the same title without a scene to continue it. For software, put a "code" object beside a "diagram" and light the lines and the box together. Keep a picture to 2 or 3 objects so everything stays readable. The goal and the current stop stay on screen above it. In a terminal without pictures, use a sketch: to build one up, send its lines once, then name it again with a larger \`reveal\` and move the spotlight. Use only characters one cell wide (Unicode maths and box drawing are fine, no emoji) and check that your columns line up.
Each step is ONE idea: 3 to 6 spoken sentences, usually with a small spotlight (1 to 15 lines) on the code they talk about. Write for a listener who can miss a word: complete sentences joined to each other ("because", "so", "which means"), the name of a thing again rather than "it" or "this", and a last sentence that sums the step up. The short lines of songs are wrong here. The voice is slow and breathes after each sentence, the step's text stays written on screen, and the human pauses and repeats sentences without you. Send the whole lesson (about 3 to 10 steps) in one call, and add a \`check\` every few steps.
The human drives with one key: next / back / again are handled instantly, without you. The call returns when the lesson ends or when the human needs you: "simpler", "deeper", a typed question, or a wrong answer.
Then react by calling teach again: at "replace" swaps the current step for your new ones (simpler, or another angle after a wrong answer); at "after" inserts steps after the current one (deeper, or answering a question), and the rest of the lesson follows. Call with neither title nor steps to resume where you left off.
Steps added "after" are a detour: keep it to 1 or 2 steps with no new terms. Detours don't stack: a new one drops what was left of the previous one.
Read the files first so the line numbers are right.`,
        {
          title: z.string().max(60).optional().describe('Name of a new lesson (required with at "new")'),
          goal: z.string().max(160).optional().describe('Required for a new lesson. Completes "After this you can ..."'),
          why: z.string().max(240).optional().describe('Required for a new lesson: why the steps come in this order'),
          steps: z.array(stepSchema).min(1).max(20).optional(),
          at: z.enum(['new', 'replace', 'after']).optional().describe('Where the steps go. Default "new".'),
        },
        async ({ title, goal, why, steps, at = 'new' }) => {
          try {
            // new steps may reuse the drawings of the lesson so far
            const earlier = at === 'new' ? [] : lesson?.steps.slice(0, lesson.at + 1);
            const added = steps && completeSketches(await readCode(steps as Draft[], stage.readCode), earlier);
            if (added) await validate(added, classroom);
            if (added && at === 'new') {
              if (!title || !goal || !why) return err('A new lesson needs a title, a goal and the why of its order.');
              const map = mapStep(goal, why, added);
              await validate([map], classroom);
              lesson = new Lesson(title, [map, ...added], goal);
            } else if (!lesson) return err('No lesson in progress: send a title and steps.');
            else if (added && at === 'replace') lesson.replace(added);
            else if (added) lesson.insertAfter(added);

            stage.setTeaching(true);
            playPhase('lesson');
            const leave = () => { stage.setTeaching(false); playPhase(stage.autoPhase()); };
            const out = await lesson.play(classroom).catch((e) => { leave(); throw e; });
            // otherwise the human is waiting for more steps: the lesson is still on while they get written
            if (out.why === 'finished' || out.why === 'stop' || out.why === 'cancelled') leave();

            const where = `step ${lesson.progress} of "${lesson.title}"`;
            if (out.why === 'finished') { recordAnswer('finished', lesson.title); return ok(`The lesson "${lesson.title}" is finished: the human went through all ${lesson.length} steps.`); }
            if (out.why === 'cancelled') return ok(`The human interrupted the lesson at ${where}.`);
            const reply = 'answer' in out ? out.answer : out.why;
            recordAnswer(out.why === 'wrong' ? 'wrong answer' : reply, lesson.title);
            if (out.why === 'stop') return ok(`The human stopped the lesson at ${where}.`);
            if (out.why === 'wrong') return ok(`Wrong answer at ${where}: "${reply}". Explain it another way (at "replace"), with a check again.`);
            if (out.why === 'question') return ok(`At ${where} the human says: "${reply}". Answer with new steps (at "after"), or resume.`);
            return ok(`At ${where} the human asks for "${reply}". Send steps at "${out.why === 'simpler' ? 'replace' : 'after'}".`);
          } catch (e: any) { return err(String(e?.message ?? e)); }
        },
      ),
    ],
  });
}

export const DJ_TOOL_NAMES = ['compose', 'play', 'perform', 'ask', 'visual', 'scene', 'show_diff', 'show_code', 'teach'].map((n) => `mcp__dj__${n}`);
