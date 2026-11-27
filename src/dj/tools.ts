// The DJ's instruments, exposed to Claude as an in-process MCP server ("dj").
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { Deck } from '../music/deck.ts';
import type { MC, Line } from '../voice/mc.ts';
import { recordAnswer } from './listener.ts';
import { Evolver } from '../music/evolve.ts';
import { FONTS } from '../fonts.ts';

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
}

const lineSchema = z.object({
  text: z.string().describe('One line of lyrics, ideally 5-12 words. Pronounceable words only.'),
  style: z.enum(['rap', 'hook', 'whisper', 'croon']).optional().describe('croon: soft, clean female voice (lullabies)'),
  harmony: z.boolean().optional().describe('croon: add a second female voice. With a melody: a harmony a diatonic third below'),
  melody: z.string().optional().describe('SING the line on pitch: one token per word, "note[,note][:beats]" (default 1 beat), e.g. "e4 g4 a4:.5 g4:.5 e4 d4,c4:4". "-" = spoken word. Beats of a line should add to 4 or 8. Use the key of the playing loop; female voices a3..d5, male voices a2..e4'),
  key: z.string().optional().describe('Key of the melody, e.g. "G minor" (for harmony)'),
  voice: z.string().optional().describe('Kokoro voice id, e.g. am_michael, am_puck, af_heart, af_nicole, bf_emma, bm_george'),
});

const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const err = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

export function djServer(deck: Deck, mc: MC, stage: Stage) {
  const playPhase = (phase: string) => {
    if (deck.play(phase)) return true;
    // documented fallbacks: question -> waiting, busy_long -> busy
    const fb = ({ question: 'waiting', busy_long: 'busy' } as Record<string, string>)[phase];
    return fb ? deck.play(fb) : false;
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
    ],
  });
}

export const DJ_TOOL_NAMES = ['compose', 'play', 'perform', 'ask', 'visual', 'scene', 'show_diff'].map((n) => `mcp__dj__${n}`);
