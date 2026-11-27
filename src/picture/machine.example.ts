// A software lesson picture as the teach tool receives it: code beside boxes and arrows, and a
// table. What the tests draw.

import type { Scene } from './scene.ts';

export const pipeline: Scene = {
  vars: { n: 2 },
  objects: [
    {
      id: 'code', kind: 'code', file: 'src/lesson.ts', first: 40, lines: [
        'async play(room: Classroom): Promise<Outcome> {',
        '\twhile (true) {',
        '\t  const step = this.steps[this.at];',
        '\t  await room.show(step);',
        '\t  const reply = await room.ask(`~\\\\ {a_b} #1 100% & $x^2 → é ✓`);',
        '\t}',
        '}',
      ],
    },
    {
      id: 'flow', kind: 'diagram',
      nodes: [
        { id: 'claude', label: 'Claude' },
        { id: 'player', label: 'player\nlesson.ts' },
        { id: 'voice', label: 'voice' },
        { id: 'board', label: 'board' },
        { id: 'you', label: 'you' },
      ],
      arrows: [
        { id: 'send', from: 'claude', to: 'player', label: 'steps' },
        { id: 'say', from: 'player', to: 'voice' },
        { id: 'show', from: 'player', to: 'board' },
        { id: 'hear', from: 'voice', to: 'you' },
        { id: 'see', from: 'board', to: 'you' },
        { id: 'ask', from: 'you', to: 'claude', label: 'question' },
      ],
    },
  ],
};

export const counts: Scene = {
  vars: { n: 2 },
  objects: [
    {
      id: 'chain', kind: 'diagram', direction: 'down',
      nodes: [{ id: 'a', label: 'ask' }, { id: 'b', label: 'answer' }, { id: 'c', label: 'adapt' }],
      arrows: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ac', from: 'a', to: 'c', label: 'skip' }, { id: 'cb', from: 'c', to: 'b' }],
    },
    { id: 'sums', kind: 'table', rows: [['n', 'sum', 'error'], ['\\val{n}', '\\val[3]{(n+1)/(2*n)}', '\\val[3]{1/(2*n)}'], ['100', '0.505', '0.005']] },
    { id: 'note', kind: 'text', text: 'A backslash \\, a tilde ~ and a hat ^ are ordinary letters here.' },
  ],
};
