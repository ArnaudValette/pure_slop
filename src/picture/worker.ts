// Drawing happens on its own thread: the main one has audio to feed every few milliseconds.

import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { Resvg } from '@resvg/resvg-js';
import { draw } from './draw.ts';
import type { Scene, State } from './scene.ts';

export type Job =
  | { id: number; kind: 'paint'; scene: Scene; state: State; width: number; height: number }
  /** draw each state without making pixels, to find mistakes */
  | { id: number; kind: 'check'; scene: Scene; states: State[] };

// anything printed here would scribble over the app's screen
console.log = console.info = console.warn = console.error = console.debug = () => {};

let serial = 0;
parentPort!.on('message', (job: Job) => {
  try {
    if (job.kind === 'check') {
      for (const state of job.states) draw(job.scene, state, 800, 450);
      parentPort!.postMessage({ id: job.id });
      return;
    }
    const svg = draw(job.scene, job.state, job.width, job.height);
    const image = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
    // the terminal only reads (and then deletes) temporary files with this in their name
    const file = join(tmpdir(), `tty-graphics-protocol-dj-${process.pid}-${serial++}`);
    writeFileSync(file, image.pixels, { mode: 0o600, flag: 'wx' });
    parentPort!.postMessage({ id: job.id, picture: { file, width: image.width, height: image.height } });
  } catch (e: any) {
    parentPort!.postMessage({ id: job.id, error: String(e?.message ?? e) });
  }
});
