// The picture board: keeps the scene on screen, moves it when told to, and hands the pixels to
// the terminal with the kitty graphics protocol (kitty, Ghostty).

import { rmSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { apply, between, duration, start, type Action, type Scene, type State } from './scene.ts';
import type { Job } from './worker.ts';

export interface Picture { file: string; width: number; height: number }
export interface Painter {
  paint(scene: Scene, state: State, width: number, height: number): Promise<Picture>;
  check(scene: Scene, states: State[]): Promise<void>;
}
/** Screen cells, 0-based. */
export interface Region { x: number; y: number; w: number; h: number }

/** Can this terminal show pictures? (tmux gets in the way.) */
export const showsPictures = (env: NodeJS.ProcessEnv = process.env) =>
  !env.TMUX && (!!env.KITTY_WINDOW_ID || env.TERM === 'xterm-kitty' || env.TERM === 'xterm-ghostty' || env.TERM_PROGRAM === 'ghostty');

/** A drawing thread, started on first use. */
export class WorkerPainter implements Painter {
  private worker?: Worker;
  private nextId = 1;
  private waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();

  private run(job: Record<string, unknown>): Promise<any> {
    if (!this.worker) {
      // The build rewrites .ts imports to .js, but not paths inside URLs: follow our own extension.
      const entry = import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js';
      const worker = (this.worker = new Worker(new URL(entry, import.meta.url)));
      worker.on('message', (m) => {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (!this.waiting.size) worker.unref(); // an idle thread doesn't keep the app alive
        if (m.error) w?.rej(new Error(m.error));
        else w?.res(m.picture);
      });
      const died = (why: Error) => {
        if (this.worker === worker) this.worker = undefined;
        for (const w of this.waiting.values()) w.rej(why);
        this.waiting.clear();
      };
      worker.on('error', died);
      worker.on('exit', () => died(new Error('the drawing thread stopped')));
    }
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.waiting.set(id, { res, rej });
      this.worker!.ref();
      this.worker!.postMessage({ ...job, id } as Job);
    });
  }

  paint(scene: Scene, state: State, width: number, height: number): Promise<Picture> { return this.run({ kind: 'paint', scene, state, width, height }); }
  check(scene: Scene, states: State[]): Promise<void> { return this.run({ kind: 'check', scene, states }); }
}

const gfx = (keys: string, payload = '') => `\x1b_G${keys};${payload}\x1b\\`;
/** Our two picture ids: the old one stays up until the new one is. */
const IDS = [7101, 7102];

export class PictureBoard {
  open = false;
  caption = '';
  error = '';
  /** size of a character cell in pixels, as the terminal reports it */
  cell = { w: 10, h: 20 };

  private scene?: Scene;
  private state: State = { vars: {}, hidden: [], lit: [] };
  /** a movement under way; `clock`: seconds since it began */
  private moving?: { from: State; action: Action; clock: () => number };
  private region: Region | null = null;
  /** id of the picture on screen, 0: none */
  private shown = 0;
  /** what that picture shows */
  private drawn = '';
  private painting = false;
  private timer?: NodeJS.Timeout;

  private write: (s: string) => void;
  private painter: Painter;
  private now: () => number;
  constructor(write: (s: string) => void, painter: Painter = new WorkerPainter(), now: () => number = Date.now) {
    this.write = write;
    this.painter = painter;
    this.now = now;
  }

  check(scene: Scene, states: State[]): Promise<void> { return this.painter.check(scene, states); }

  show(scene: Scene, state: State = start(scene), caption = '') {
    this.scene = scene;
    this.state = state;
    this.moving = undefined;
    this.caption = caption;
    this.error = '';
    this.open = true;
    this.timer ??= setInterval(() => void this.tick(), 33);
    this.timer.unref();
  }

  /**
   * A sentence starts: do what comes with it. A movement still under way is finished first.
   * It runs on `clock` (where the voice is in the sentence), else on the time since now.
   */
  act(action: Action, clock?: () => number) {
    this.settle();
    const since = this.now();
    if (duration(action)) this.moving = { from: this.state, action, clock: clock ?? (() => (this.now() - since) / 1000) };
    else this.state = apply(this.state, action);
  }

  /** Jump straight to a state (a sentence is about to be heard again). */
  pose(state: State) {
    this.moving = undefined;
    this.state = state;
  }

  private settle() {
    if (this.moving) this.state = apply(this.moving.from, this.moving.action);
    this.moving = undefined;
  }

  /** The state at this moment, part-way through a movement included. */
  current(): State {
    if (!this.moving || !this.scene) return this.state;
    const { from, action, clock } = this.moving;
    const t = clock() / duration(action);
    if (t < 1) return between(this.scene, from, action, t);
    this.settle();
    return this.state;
  }

  close() {
    this.open = false;
    clearInterval(this.timer);
    this.timer = undefined;
    this.place(null);
  }

  /** Where the picture goes in the frame just drawn; null: it must not be on screen. */
  place(region: Region | null) {
    this.region = region;
    if (!region) this.erase();
  }

  /** The screen was wiped behind our back (a resize): draw again. */
  invalidate() { this.erase(); }

  private erase() {
    if (this.shown) this.write(gfx(`a=d,d=I,i=${this.shown},q=2`));
    this.shown = 0;
    this.drawn = '';
  }

  /** Draw and send a picture if what should be on screen has changed. One at a time. */
  async tick(): Promise<void> {
    if (this.painting || !this.open || !this.scene || !this.region || this.region.w < 1 || this.region.h < 1) return;
    const scene = this.scene, region = this.region, state = this.current();
    const key = JSON.stringify([scene, state, region, this.cell]);
    if (key === this.drawn) return;
    this.painting = true;
    try {
      const picture = await this.painter.paint(scene, state, region.w * this.cell.w, region.h * this.cell.h);
      const now = this.region;
      // the board closed or moved while we were drawing: drop it
      if (!this.open || !now || JSON.stringify(now) !== JSON.stringify(region)) return void rmSync(picture.file, { force: true });
      const id = this.shown === IDS[0] ? IDS[1] : IDS[0];
      const place = `a=T,i=${id},f=32,s=${picture.width},v=${picture.height},t=t,c=${region.w},r=${region.h},C=1,q=2`;
      const old = this.shown ? gfx(`a=d,d=I,i=${this.shown},q=2`) : '';
      this.write(`\x1b[?2026h\x1b[${region.y + 1};${region.x + 1}H${gfx(place, Buffer.from(picture.file).toString('base64'))}${old}\x1b[?2026l`);
      this.shown = id;
      this.drawn = key;
      this.error = '';
    } catch (e: any) {
      this.error = String(e?.message ?? e);
      this.drawn = key; // don't retry the same failure 30 times a second
    } finally { this.painting = false; }
  }
}
