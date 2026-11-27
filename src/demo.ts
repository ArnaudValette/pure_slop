// Standalone demo: plays a loop, raps a few lines, asks a hook question.
// Usage: npm run demo            (plays through speakers)
//        npm run demo -- --wav out.wav --silent   (records, no sound device)
//        npm run demo -- --drive 0.8               (distortion 0..1, default 0.35)
import { Engine } from './audio/engine.ts';
import { Deck } from './music/deck.ts';
import { MC } from './voice/mc.ts';

const args = process.argv.slice(2);
const wav = args.includes('--wav') ? args[args.indexOf('--wav') + 1] : undefined;
const silent = args.includes('--silent');

const engine = new Engine();
const deck = new Deck(engine);
if (args.includes('--drive')) deck.defaultDrive = engine.drive = Number(args[args.indexOf('--drive') + 1]);
const mc = new MC(deck);
deck.listeners.push((e) => { if (e.type === 'phase') console.log(`[phase] ${e.phase}`); });
mc.listeners.push((e) => { if (e.type === 'line') console.log(`  🎤 ${e.text}`); });

await deck.setLoop({ phase: 'busy', code: `stack(
  s("bd*4").gain(1.1),
  s("~ hh ~ hh").gain(0.6),
  s("~ cp").slow(2).room(0.3),
  note("<c2 c2 eb2 g1>*8").s("acid").cutoff(sine.range(400,2500).slow(8)).resonance(12).gain(0.7)
)`, bpm: 126 });
await deck.setLoop({ phase: 'waiting', code: `stack(
  s("bd ~ ~ ~"),
  note("<[c4,eb4,g4] [ab3,c4,eb4]>").s("pad").gain(0.35).slow(2)
)` });

console.log('loading voice…');
await mc.ready;
engine.start({ sink: silent ? 'null' : 'auto', capture: !!wav });
deck.play('busy');

await new Promise((r) => setTimeout(r, 4000));
await mc.perform([
  { text: 'Yo. I just touched the auth module, three files deep.' },
  { text: 'Moved the token check before the database call.' },
  { text: 'So a bad token never even wakes the pool.' },
]);
deck.play('waiting');
await mc.perform([{ text: 'Is it too complex? Is it too complex?', style: 'hook' }]);
await new Promise((r) => setTimeout(r, 2000));

engine.stop();
if (wav) { engine.saveCapture(wav); console.log(`wrote ${wav}`); }
process.exit(0);
