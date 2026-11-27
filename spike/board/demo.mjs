// THROWAWAY SPIKE. Shows the board as real pictures inside a screen laid out like the app's,
// redrawn 20 times a second the same way, and measures speed.
//
//   node demo.mjs              in kitty or Ghostty: space next, b back, r replay, q quit
//   node demo.mjs --bench      no terminal needed: time the pictures
//   node demo.mjs --png DIR    no terminal needed: save one PNG per beat
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { renderAsync } from '@resvg/resvg-js';
import { BEATS, buildSvg } from './scene.mjs';

const FPS = 30;
const OPTIONS = { font: { loadSystemFonts: false } };

const stats = (list) => {
  if (!list.length) return { count: 0 };
  const s = [...list].sort((a, b) => a - b);
  const round = (x) => Math.round(x * 10) / 10;
  return { count: s.length, median: round(s[s.length >> 1]), p95: round(s[Math.floor(s.length * 0.95)]), max: round(s.at(-1)) };
};

/** Longest wait of a 10 ms timer, the same period the app's audio pump uses. */
function watchLag() {
  const gaps = [];
  let last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); gaps.push(now - last); last = now; }, 10);
  return () => { clearInterval(timer); return stats(gaps); };
}

// ── without a terminal ─────────────────────────────────────────────────────
const arg = process.argv[2];
if (arg === '--png') {
  const dir = process.argv[3] ?? 'frames';
  mkdirSync(dir, { recursive: true });
  for (const [i, beat] of BEATS.entries()) {
    // a beat that counts through boxes is shown midway, the others at their end
    const t = i === 2 ? 2.5 : beat.length;
    const img = await renderAsync(buildSvg(beat.at(t), 1400, 700), OPTIONS);
    writeFileSync(join(dir, `beat${i + 1}.png`), img.asPng());
  }
  console.log(`saved ${BEATS.length} pictures in ${dir}`);
  process.exit(0);
}
if (arg === '--bench') {
  for (const [W, H] of [[1000, 500], [1400, 700], [2400, 1200]]) {
    const build = [], raster = [], write = [];
    const stop = watchLag();
    const file = join(tmpdir(), 'board-spike-bench.rgba');
    for (let i = 0; i < 90; i++) {
      const a = performance.now();
      const svg = buildSvg(BEATS[4].at((i / 90) * 6), W, H);
      const b = performance.now();
      const img = await renderAsync(svg, OPTIONS);
      const pixels = img.pixels;
      const c = performance.now();
      writeFileSync(file, pixels);
      const d = performance.now();
      build.push(b - a); raster.push(c - b); write.push(d - c);
      await new Promise((r) => setTimeout(r, 5));
    }
    console.log(`${W}x${H}`, JSON.stringify({ buildMs: stats(build), rasterMs: stats(raster), writeMs: stats(write), timerGapMs: stop() }));
  }
  process.exit(0);
}

// ── in the terminal ────────────────────────────────────────────────────────
if (!process.stdout.isTTY || !process.stdin.isTTY) {
  console.error('run this in a kitty or Ghostty window (or use --bench / --png DIR)');
  process.exit(1);
}

const ESC = '\x1b[';
const gfx = (keys, payload = '') => `\x1b_G${keys};${payload}\x1b\\`;
const out = (s) => process.stdout.write(s);

/** Replies from the terminal arrive on stdin, between key presses. */
let inbox = '';
let waiting = null;
process.stdin.setRawMode(true);
process.stdin.setEncoding('latin1');
process.stdin.on('data', (data) => {
  inbox += data;
  inbox = inbox.replace(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g, (_, keys, status) => {
    waiting?.(keys, status);
    return '';
  });
  inbox = inbox.replace(/\x1b\[6;(\d+);(\d+)t/g, (_, h, w) => { cell = { w: Number(w), h: Number(h) }; return ''; });
  inbox = inbox.replace(/\x1b\[\?[\d;]*c/g, () => { gotAttributes?.(); return ''; });
  if (inbox.includes('\x1b_G') || /\x1b\[[?\d;]*$/.test(inbox)) return; // half a reply
  for (const key of inbox) press(key);
  inbox = '';
});

/** Resolve with the terminal's answer about picture `id`, or null after `ms`. */
const reply = (id, ms) => new Promise((res) => {
  const timer = setTimeout(() => { waiting = null; res(null); }, ms);
  waiting = (keys, status) => {
    if (!keys.split(',').includes(`i=${id}`)) return;
    clearTimeout(timer); waiting = null; res(status);
  };
});

let cell = { w: 10, h: 22 };
let gotAttributes;
let press = () => {};

// does this terminal show pictures? (also asks for the size of a character cell)
const supported = reply(31, 1000);
const answered = new Promise((res) => { gotAttributes = res; setTimeout(res, 1200); });
out(`${ESC}16t${gfx('i=31,s=1,v=1,a=q,t=d,f=24', 'AAAA')}${ESC}c`);
const support = await supported;
await answered;
if (support !== 'OK') {
  process.stdin.setRawMode(false);
  console.error(`this terminal did not accept pictures (answer: ${support ?? 'none'})`);
  process.exit(1);
}

const HEAD = 2, FOOT = 8;
const size = () => {
  const cols = process.stdout.columns, rows = process.stdout.rows;
  const boardRows = Math.max(8, rows - HEAD - FOOT);
  return { cols, rows, boardRows, boardCols: cols - 2, W: (cols - 2) * cell.w, H: boardRows * cell.h };
};

out(`${ESC}?1049h${ESC}?25l${ESC}?7l${ESC}2J`);

let beat = 0, beatStart = performance.now(), ticks = 0;
const build = [], raster = [], shown = [], rate = [];
let failures = 0, lastError = '';

/** The rest of the app, imitated: every row rewritten and cleared to its end, 20 times a second. */
const drawText = () => {
  const { cols, rows, boardRows } = size();
  const meter = '▮'.repeat(1 + (ticks % 12)).padEnd(12, '▯');
  const text = new Array(rows).fill('');
  text[0] = ` \x1b[1;35mDJ CLAUDE CODE\x1b[0m  \x1b[2mspike\x1b[0m  tick ${ticks}  \x1b[36m${meter}\x1b[0m`;
  text[1] = ` \x1b[2m[ space next ] [ b back ] [ r replay ] [ q quit ]   step ${beat + 1}/${BEATS.length}\x1b[0m`;
  const y = HEAD + boardRows;
  text[y + 1] = `   \x1b[1;33m♪ ${BEATS[beat].at(0).caption} ♪\x1b[0m`;
  text[y + 3] = '─'.repeat(cols);
  const last = shown.at(-1);
  text[y + 4] = ` picture ${shown.length}  last one: ${last ? `${(raster.at(-1)).toFixed(0)} ms to draw, ${last.toFixed(0)} ms to show` : '…'}`;
  text[y + 5] = lastError ? ` \x1b[31m${lastError}\x1b[0m` : ' Watch for: flicker, a vanishing picture, blur, jerky movement.';
  let s = '';
  for (let r = 0; r < rows; r++) s += `${ESC}${r + 1};1H${text[r].slice(0, cols + 40)}\x1b[0m${ESC}K`;
  out(`${ESC}?2026h${s}${ESC}?2026l`);
  ticks++;
};
const textTimer = setInterval(drawText, 50);

let front = 0; // id of the picture on screen (we alternate 1 and 2, so the old one stays up until the new one is)
let serial = 0;
let drawn = '';
let busy = false;

async function frame() {
  if (busy) return;
  busy = true;
  try {
    const { W, H, boardCols, boardRows } = size();
    const state = BEATS[beat].at((performance.now() - beatStart) / 1000);
    const key = JSON.stringify([state, W, H]);
    if (key === drawn) return;
    const a = performance.now();
    const svg = buildSvg(state, W, H);
    const b = performance.now();
    const img = await renderAsync(svg, OPTIONS);
    // the pixels travel through a temporary file, which the terminal deletes once read
    const file = join(tmpdir(), `tty-graphics-protocol-spike-${process.pid}-${serial++}`);
    writeFileSync(file, img.pixels);
    const c = performance.now();
    const id = front === 1 ? 2 : 1;
    const answer = reply(id, 1000);
    out(`${ESC}?2026h${ESC}${HEAD + 1};2H${gfx(`a=T,i=${id},f=32,s=${img.width},v=${img.height},t=t,c=${boardCols},r=${boardRows},C=1`, Buffer.from(file).toString('base64'))}${front ? gfx(`a=d,d=I,i=${front},q=2`) : ''}${ESC}?2026l`);
    const status = await answer;
    const d = performance.now();
    if (status !== 'OK') { failures++; lastError = `the terminal answered: ${status ?? 'nothing'}`; }
    front = id;
    drawn = key;
    build.push(b - a); raster.push(c - b); shown.push(d - c);
    if (BEATS[beat].length && (performance.now() - beatStart) / 1000 < BEATS[beat].length) rate.push(d - a);
  } catch (e) {
    failures++;
    lastError = e.message;
  } finally { busy = false; }
}
const frameTimer = setInterval(frame, 1000 / FPS);
const stopLag = watchLag();

const go = (i) => { beat = Math.max(0, Math.min(BEATS.length - 1, i)); beatStart = performance.now(); drawn = ''; };

function quit() {
  clearInterval(textTimer);
  clearInterval(frameTimer);
  const lag = stopLag();
  out(`${gfx('a=d,d=A,q=2')}\x1b[0m${ESC}?7h${ESC}?25h${ESC}?1049l`);
  process.stdin.setRawMode(false);
  const moving = stats(rate);
  const report = {
    terminal: process.env.TERM, cell, board: { w: size().W, h: size().H }, pictures: shown.length, failures, lastError,
    buildMs: stats(build), drawMs: stats(raster), showMs: stats(shown),
    movingPicturesPerSecond: moving.count ? Math.min(FPS, Math.round(1000 / moving.median)) : null, timerGapMs: lag,
  };
  writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(report, null, 2));
  console.log(report);
  process.exit(0);
}

press = (key) => {
  if (key === 'q' || key === '\x03') quit();
  else if (key === ' ') go(beat + 1);
  else if (key === 'b') go(beat - 1);
  else if (key === 'r') go(beat);
};
process.stdout.on('resize', () => { out(`${gfx('a=d,d=A,q=2')}${ESC}2J`); front = 0; drawn = ''; });
