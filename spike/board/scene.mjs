// THROWAWAY SPIKE. What is on the board (objects and their state) turned into one SVG picture.
// Nothing here knows about terminals: a browser could show the same SVG as it is.
// All text goes through MathJax, which draws it as shapes, so no fonts are needed to rasterize.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mathjax } = require('mathjax-full/js/mathjax.js');
const { TeX } = require('mathjax-full/js/input/tex.js');
const { SVG } = require('mathjax-full/js/output/svg.js');
const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor.js');
const { RegisterHTMLHandler } = require('mathjax-full/js/handlers/html.js');
const { AllPackages } = require('mathjax-full/js/input/tex/AllPackages.js');

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const doc = mathjax.document('', {
  InputJax: new TeX({ packages: AllPackages }),
  OutputJax: new SVG({ fontCache: 'none' }),
});

const cache = new Map();
/** LaTeX → the shapes of the formula and their box, in thousandths of an em (baseline at y = 0). */
function typeset(tex) {
  let hit = cache.get(tex);
  if (!hit) {
    const svg = adaptor.innerHTML(doc.convert(tex, { display: true }));
    if (svg.includes('data-mjx-error')) throw new Error(`bad formula: ${tex}`);
    const box = /viewBox="([^"]+)"/.exec(svg)[1].split(' ').map(Number);
    const body = svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'));
    cache.set(tex, (hit = { box, body }));
  }
  return hit;
}

/** A formula placed at (x, y) = its anchor, `em` pixels tall, shrunk if wider than `max`. */
function formula(tex, x, y, em, { color = '#e8e8f0', max = Infinity, anchor = 'start' } = {}) {
  const { box: [bx, by, bw, bh], body } = typeset(tex);
  const s = Math.min(em / 1000, max / bw);
  const w = bw * s, h = bh * s;
  const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  return `<svg x="${left}" y="${y + by * s}" width="${w}" height="${h}" viewBox="${bx} ${by} ${bw} ${bh}" color="${color}" overflow="visible">${body}</svg>`;
}

const INK = '#e8e8f0', FAINT = '#55556e', CURVE = '#5fe3ff', BOX = '#7c6cf0', LIT = '#ffd24a';

/**
 * state: { n, boxes (0..1, how far they have grown), lit (box number or 0),
 *          focus ('curve' | 'boxes' | 'sum' | 'integral' | ''), caption, showSum, showIntegral }
 */
export function buildSvg(state, W, H) {
  const { n, boxes, lit, focus, caption, showSum, showIntegral } = state;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#12121c"/>`];
  const em = Math.max(10, Math.min(H * 0.052, W * 0.024));

  // the sentence being "said", across the top
  if (caption) out.push(formula(`\\textsf{${caption}}`, W / 2, em * 1.6, em * 1.15, { color: LIT, max: W * 0.94, anchor: 'middle' }));

  // the plot: a square on the left
  const side = Math.min(H - em * 6, W * 0.45);
  const x0 = em * 2.5, y0 = H - em * 2.5;
  const px = (x) => x0 + x * side, py = (y) => y0 - y * side;

  // boxes with their right edge on the curve
  if (boxes > 0) {
    for (let k = 1; k <= n; k++) {
      const h = (k / n) * boxes;
      const on = k === lit;
      out.push(`<rect x="${px((k - 1) / n)}" y="${py(h)}" width="${side / n}" height="${h * side}" fill="${on ? LIT : BOX}" fill-opacity="${on ? 0.75 : focus === 'boxes' ? 0.55 : 0.35}" stroke="${on ? LIT : BOX}" stroke-width="${n > 40 ? 1 : 2}"/>`);
    }
  }

  // axes, then the curve on top of everything
  out.push(`<path d="M${px(0)} ${py(1.08)}V${py(0)}H${px(1.08)}" fill="none" stroke="${FAINT}" stroke-width="2"/>`);
  out.push(`<line x1="${px(0)}" y1="${py(0)}" x2="${px(1)}" y2="${py(1)}" stroke="${CURVE}" stroke-width="${focus === 'curve' ? 7 : 3}" stroke-linecap="round"/>`);
  out.push(formula('y = x', px(1) + em * 0.4, py(1), em, { color: CURVE }));
  out.push(formula('0', px(0), y0 + em * 1.2, em * 0.8, { color: INK, anchor: 'middle' }));
  out.push(formula('1', px(1), y0 + em * 1.2, em * 0.8, { color: INK, anchor: 'middle' }));
  if (lit && n <= 12) out.push(formula(`\\tfrac{${lit}}{${n}}`, px((lit - 0.5) / n), py(lit / n) - em * 0.9, em * 0.9, { color: LIT, anchor: 'middle' }));

  // formulas on the right
  const fx = x0 + side + em * 4, room = W - fx - em;
  const tone = (name) => (focus === name ? LIT : INK);
  if (showSum) {
    if (n <= 8) {
      const terms = Array.from({ length: n }, (_, i) => {
        const t = `\\tfrac{${i + 1}}{${n}}`;
        return i + 1 === lit ? `{\\color{${LIT}}{${t}}}` : t;
      }).join('+');
      out.push(formula(`S_{${n}}=\\tfrac{1}{${n}}\\left(${terms}\\right)`, fx, H * 0.34, em * 1.1, { max: room }));
    } else {
      out.push(formula(`S_{n}=\\frac{1}{n}\\sum_{k=1}^{n}\\frac{k}{n}`, fx, H * 0.34, em * 1.1, { max: room }));
    }
    out.push(formula(`n=${n}\\qquad S_{n}=\\frac{n+1}{2n}=${((n + 1) / (2 * n)).toFixed(3)}`, fx, H * 0.55, em * 1.2, { color: tone('sum'), max: room }));
  }
  if (showIntegral) out.push(formula('\\int_0^1 x\\,dx=\\lim_{n\\to\\infty}S_n=\\frac{1}{2}', fx, H * 0.8, em * 1.35, { color: tone('integral'), max: room }));

  out.push('</svg>');
  return out.join('');
}

/** The lesson: one beat per sentence. `at(t)` gives the board `t` seconds into the beat; `length` = its movement. */
const base = { n: 4, boxes: 0, lit: 0, focus: '', showSum: false, showIntegral: false };
const ease = (t) => t * t * (3 - 2 * t);
const part = (t, length) => ease(Math.max(0, Math.min(1, t / length)));

export const BEATS = [
  { length: 0, at: () => ({ ...base, focus: 'curve', caption: 'Question: how big is the area under this line?' }) },
  { length: 1.5, at: (t) => ({ ...base, boxes: part(t, 1.5), focus: 'boxes', caption: 'Boxes are easy to measure. Take four.' }) },
  { length: 4, at: (t) => ({ ...base, boxes: 1, lit: Math.min(4, 1 + Math.floor(t)), showSum: true, caption: 'Each box is one term of the sum.' }) },
  { length: 0, at: () => ({ ...base, boxes: 1, showSum: true, focus: 'sum', caption: 'The sum is too big: the boxes stick out.' }) },
  { length: 6, at: (t) => ({ ...base, n: Math.round(4 * 25 ** part(t, 6)), boxes: 1, showSum: true, focus: 'sum', caption: 'More boxes, less sticking out.' }) },
  { length: 0, at: () => ({ ...base, n: 100, boxes: 1, showSum: true, showIntegral: true, focus: 'integral', caption: 'The number the sums approach is the integral.' }) },
];
