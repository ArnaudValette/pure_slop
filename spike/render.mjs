// node spike/render.mjs <out dir>: the example pictures as PNG files, to look at them.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { draw } from '../src/picture/draw.ts';
import { counts, pipeline } from '../src/picture/machine.example.ts';
import { apply, checkAction, checkScene, start } from '../src/picture/scene.ts';

const out = process.argv[2];
const shots = {
  pipeline: [pipeline, { lit: ['code.43', 'show', 'board'] }, 1400, 600],
  counts: [counts, { lit: ['sums.1.2', 'b', 'ac'] }, 1400, 600],
  narrow: [pipeline, { lit: ['flow'] }, 800, 560],
};
for (const [name, [scene, action, w, h]] of Object.entries(shots)) {
  checkScene(scene);
  checkAction(scene, action);
  const svg = draw(scene, apply(start(scene), action), w, h);
  writeFileSync(join(out, `${name}.png`), new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng());
}
