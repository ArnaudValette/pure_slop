// The integral lesson as the teach tool receives it: an example, and what the tests draw.

import type { Draft } from '../lesson.ts';
import type { Scene } from './scene.ts';

export const integral: Scene = {
  vars: { n: 4 },
  whole: ['n'],
  objects: [
    {
      id: 'graph', kind: 'plot', x: [0, 1], y: [0, 1],
      bars: [{ id: 'boxes', f: 'x', from: 0, to: 1, n: 'n', hidden: true }],
      curves: [{ id: 'line', f: 'x', label: 'y=x' }],
    },
    { id: 'sum', kind: 'formula', tex: 'S_{\\val{n}}=\\frac{\\val{n}+1}{2\\cdot\\val{n}}=\\val[3]{(n+1)/(2*n)}', hidden: true },
    { id: 'limit', kind: 'formula', tex: '\\int_0^1 x\\,dx=\\mark{half}{\\frac{1}{2}}', hidden: true },
  ],
};

export const integralSteps: Draft[] = [
  {
    caption: 'The problem: an area under a line',
    picture: { title: 'integral', scene: integral },
    say: [
      { text: 'Here is a line.', do: { lit: ['line'] } },
      { text: 'How big is the area under it?', do: { lit: ['graph'] } },
    ],
  },
  {
    caption: 'Cover it with boxes',
    picture: { title: 'integral' },
    say: [
      { text: 'Boxes are easy to measure. Take four.', do: { show: ['boxes'], lit: ['boxes'] } },
      { text: 'This is the first box.', do: { lit: ['boxes.1'] } },
      { text: 'Together they cover this much.', do: { show: ['sum'], lit: ['sum'] } },
    ],
  },
  {
    caption: 'More boxes, less excess',
    picture: { title: 'integral' },
    say: [
      { text: 'The boxes stick out above the line.', do: { lit: ['boxes'] } },
      { text: 'Use more of them, and thinner.', do: { lit: ['sum'], set: { n: 100 }, seconds: 5 } },
    ],
  },
  {
    caption: 'The number the sums approach',
    picture: { title: 'integral' },
    say: [
      { text: 'The sum closes in on one half.', do: { show: ['limit'], lit: ['limit.half'] } },
      { text: 'That number is the integral.', do: { lit: ['limit'] } },
    ],
  },
];
