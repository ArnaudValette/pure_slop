// Real-time audio engine: mixes scheduled voices into a stereo stream and
// pipes raw PCM to PipeWire (pw-play) or ALSA (aplay). Can also render offline to WAV.

import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync, statSync } from 'node:fs';
import { Ducker } from './duck.ts';

export const SR = 48000;
const BLOCK = 512;

/** Anything that produces sound. Returns false once finished. */
export interface Voice {
  /** Absolute sample frame at which this voice starts. */
  start: number;
  /** Add `n` frames into the buffers starting at offset `off`. `t0` is the absolute frame of buffer index 0. */
  render(L: Float32Array, R: Float32Array, off: number, n: number, t0: number): boolean;
  bus?: 'music' | 'vocal';
}

export type BlockHook = (frame: number, frames: number) => void;

export class Engine {
  frame = 0; // absolute frames rendered so far
  voices: Voice[] = [];
  musicGain = 0.8;
  vocalGain = 1.0;
  muted = false;
  /** The human's faders (settings page): 1 = the house level. Applied after the saturation,
   *  so turning a bus down never changes how filthy it sounds. */
  faders = { master: 1, music: 1, vocals: 1, echo: 1 };
  private fadersNow = { master: 1, music: 1, vocals: 1, echo: 1 };
  /** Study mode: the music steps back, and further while a voice is on the vocal bus. */
  study = false;
  private ducker = new Ducker(SR);
  /** What study mode is multiplying the music by right now (1 = nothing). */
  get ducking() { return this.ducker.gain; }
  /** Called before each block is rendered so schedulers can add voices just in time. */
  onBlock: BlockHook[] = [];
  /** Running level for visuals. */
  level = 0;

  private proc?: ChildProcess;
  private stopping = false;
  /** Name of the audio player in use. */
  player?: string;
  /** Problems with the audio device are reported here (UI shows them). */
  onStatus: (msg: string) => void = (m) => console.error(`[audio] ${m}`);
  private timer?: NodeJS.Timeout;
  private startWall = 0;
  private lookahead = 0.12; // seconds rendered ahead of wall clock

  private mL = new Float32Array(BLOCK);
  private mR = new Float32Array(BLOCK);
  private vL = new Float32Array(BLOCK);
  private vR = new Float32Array(BLOCK);
  // vocal bus delay (lo-fi slapback / throw)
  private dly = new Float32Array(SR * 2);
  private dlyPos = 0;

  /** Distortion amount, 0 (clean) .. 1 (wrecked). Loops can set their own. */
  drive = 0.35;
  private driveNow = 0.35;
  // per-channel state for the distortion: [dcIn, dcOut, tone] × (musicL, musicR, vocalL, vocalR)
  private dState = new Float64Array(12);

  /**
   * Asymmetric tube-ish saturation: biased tanh adds even harmonics (warmth),
   * a DC blocker removes the offset the bias creates, a one-pole lowpass that
   * darkens as drive rises tames the fizz, and makeup gain keeps loudness steady.
   */
  private dist(x: number, drive: number, ch: number): number {
    if (drive < 0.001) return x;
    const g = 1 + drive * 9;
    const bias = 0.25 * drive;
    let y = (Math.tanh(x * g + bias) - Math.tanh(bias)) * (0.7 / Math.tanh(0.7 * g));
    const s = this.dState, k = ch * 3;
    // DC blocker
    const dc = y - s[k] + 0.995 * s[k + 1];
    s[k] = y; s[k + 1] = dc;
    // tone: cutoff ~14 kHz clean → ~5 kHz fully driven
    const fc = 14000 - drive * 9000;
    const a = 1 - Math.exp((-2 * Math.PI * fc) / SR);
    s[k + 2] += a * (dc - s[k + 2]);
    return s[k + 2];
  }

  /**
   * Master filters on the music bus (DJ-mixer style), driven by the arrangement:
   * highpass sweeps for builds, lowpass for breakdowns. Targets glide so moves are smooth.
   */
  hpf = 20;
  lpf = 20000;
  private hpfNow = 20;
  private lpfNow = 20000;
  // TPT state-variable filter state: [ic1, ic2] × (hp L, hp R, lp L, lp R)
  private fState = new Float64Array(8);
  private svf(x: number, fc: number, ch: number, high: boolean): number {
    const g = Math.tan(Math.PI * Math.min(fc, SR * 0.45) / SR);
    const k = 1.2; // gentle resonance
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const s = this.fState, j = ch * 2;
    const v3 = x - s[j + 1];
    const v1 = a1 * s[j] + a2 * v3;
    const v2 = s[j + 1] + a2 * s[j] + a3 * v3;
    s[j] = 2 * v1 - s[j]; s[j + 1] = 2 * v2 - s[j + 1];
    return high ? x - k * v1 - v2 : v2;
  }

  add(v: Voice) { this.voices.push(v); }
  /** Silence everything on a bus immediately. */
  cut(bus: 'music' | 'vocal') { this.voices = this.voices.filter((v) => (v.bus ?? 'music') !== bus); }

  /** When set, every rendered block is also kept here (for writing a WAV on stop). */
  capture?: Int16Array[];

  /** Seconds since engine start, in engine time (what is currently audible, roughly). */
  now() { return this.frame / SR; }

  private renderBlock(): Int16Array {
    const { mL, mR, vL, vR } = this;
    mL.fill(0); mR.fill(0); vL.fill(0); vR.fill(0);
    for (const h of this.onBlock) h(this.frame, BLOCK);
    const t0 = this.frame;
    const end = t0 + BLOCK;
    const alive: Voice[] = [];
    for (const v of this.voices) {
      if (v.start >= end) { alive.push(v); continue; }
      const off = Math.max(0, v.start - t0);
      const vocal = v.bus === 'vocal';
      const keep = v.render(vocal ? vL : mL, vocal ? vR : mR, off, BLOCK - off, t0);
      if (keep) alive.push(v);
    }
    this.voices = alive;
    // lines waiting for their bar count too: the music stays down between the sentences of a step
    const speaking = alive.some((v) => v.bus === 'vocal');

    const out = new Int16Array(BLOCK * 2);
    const mg = this.muted ? 0 : this.musicGain;
    const vg = this.vocalGain;
    let peak = 0;
    for (let i = 0; i < BLOCK; i++) {
      // vocal delay: 3/16 at ~125bpm-ish fixed 360ms, low feedback
      const dIdx = (this.dlyPos - Math.floor(0.36 * SR) + this.dly.length) % this.dly.length;
      const echo = this.dly[dIdx];
      const vMono = (vL[i] + vR[i]) * 0.5;
      this.dly[this.dlyPos] = vMono * 0.35 + echo * 0.3;
      this.dlyPos = (this.dlyPos + 1) % this.dly.length;

      // glide drive toward its target so changes don't click
      this.driveNow += (this.drive - this.driveNow) * 0.0005;
      // filter cutoffs glide in the log domain (~0.3s), and are skipped entirely when wide open
      this.hpfNow *= Math.pow(this.hpf / this.hpfNow, 0.0002);
      this.lpfNow *= Math.pow(this.lpf / this.lpfNow, 0.0002);
      let xl = mL[i] * mg, xr = mR[i] * mg;
      if (this.hpfNow > 25) { xl = this.svf(xl, this.hpfNow, 0, true); xr = this.svf(xr, this.hpfNow, 1, true); }
      if (this.lpfNow < 18000) { xl = this.svf(xl, this.lpfNow, 2, false); xr = this.svf(xr, this.lpfNow, 3, false); }
      // faders glide too (~20ms), so dragging one doesn't zip
      const f = this.faders, now = this.fadersNow;
      now.master += (f.master - now.master) * 0.001;
      now.music += (f.music - now.music) * 0.001;
      now.vocals += (f.vocals - now.vocals) * 0.001;
      now.echo += (f.echo - now.echo) * 0.001;
      const music = now.music * this.ducker.next(this.study, speaking);
      const ml = this.dist(xl, this.driveNow, 0) * music;
      const mr = this.dist(xr, this.driveNow, 1) * music;
      const wet = echo * 0.6 * now.echo;
      const vl = this.dist(vL[i] + wet, this.driveNow * 0.3, 2) * vg * now.vocals;
      const vr = this.dist(vR[i] + wet, this.driveNow * 0.3, 3) * vg * now.vocals;
      // soft clip. Master past 100% pushes into it (never past full scale), below 100% it just turns down
      const push = Math.max(1, now.master), cut = Math.min(1, now.master);
      const l = Math.tanh((ml + vl) * push) * cut, r = Math.tanh((mr + vr) * push) * cut;
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      out[i * 2] = l * 32767;
      out[i * 2 + 1] = r * 32767;
    }
    this.level = this.level * 0.8 + peak * 0.2;
    this.capture?.push(out);
    this.frame = end;
    return out;
  }

  /** Start real-time playback. sink 'null' paces in real time without a sound device. */
  start(opts: { sink?: 'auto' | 'null'; capture?: boolean } = {}) {
    if (opts.capture) this.capture = [];
    const players = ([
      ['pw-play', ['--raw', '--rate', String(SR), '--channels', '2', '--format', 's16', '--latency', '50ms', '-']],
      ['aplay', ['-q', '-f', 'S16_LE', '-r', String(SR), '-c', '2', '-t', 'raw']],
      ['paplay', ['--raw', '--rate', String(SR), '--channels', '2', '--format', 's16le']],
    ] as [string, string[]][]).filter(([c]) => hasCmd(c));
    // Spawn the first available player; if it dies, report why and fall back to the next one.
    const launch = (i: number) => {
      if (i >= players.length) {
        this.onStatus(`no working audio player (tried ${players.map((p) => p[0]).join(', ') || 'none found'})`);
        this.proc = undefined;
        return;
      }
      const [cmd, args] = players[i];
      const proc = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      proc.stderr!.on('data', (d) => { err += d; });
      proc.stdin!.on('error', () => {});
      proc.on('error', (e) => { err += e.message; });
      proc.on('close', (code) => {
        if (this.stopping) return;
        this.onStatus(`audio player ${cmd} exited (${code}): ${err.trim().split('\n').pop() ?? ''}`);
        launch(i + 1);
      });
      this.proc = proc;
      this.player = cmd;
    };
    if (opts.sink !== 'null') launch(0);
    const write = (b: Buffer) => { if (opts.sink !== 'null' && this.proc?.stdin?.writable) this.proc.stdin.write(b); };
    this.startWall = performance.now() / 1000;
    const tick = () => {
      const target = (performance.now() / 1000 - this.startWall + this.lookahead) * SR;
      // never fall more than 0.5s behind (e.g. after a long GC pause): skip ahead
      if (target - this.frame > SR * 0.5) this.frame = Math.floor(target - SR * 0.1);
      while (this.frame < target) write(Buffer.from(this.renderBlock().buffer));
    };
    this.timer = setInterval(tick, 10);
  }

  stop() {
    this.stopping = true;
    clearInterval(this.timer);
    this.proc?.stdin?.end();
    this.proc?.kill();
  }

  /** Render `seconds` of audio offline into a 16-bit WAV file. */
  renderToWav(path: string, seconds: number) {
    const blocks = Math.ceil((seconds * SR) / BLOCK);
    const chunks: Int16Array[] = [];
    for (let i = 0; i < blocks; i++) chunks.push(this.renderBlock());
    writeWav(path, chunks);
  }

  saveCapture(path: string) { if (this.capture) writeWav(path, this.capture); }
}

function writeWav(path: string, chunks: Int16Array[]) {
  {
    const data = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer)));
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
    h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    writeFileSync(path, Buffer.concat([h, data]));
  }
}

function hasCmd(c: string) {
  const path = process.env.PATH ?? '';
  return path.split(':').some((d) => {
    try { return statSync(`${d}/${c}`).isFile(); } catch { return false; }
  });
}
