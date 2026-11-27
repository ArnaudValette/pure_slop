// What every drawing in a picture is made of: colours, formulas, and lettering. All of it comes
// out of MathJax as shapes, so no fonts are needed to turn the SVG into pixels, and a browser
// could show it as it is.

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
// only packages that typeset: nothing that loads more code or defines links
const packages = (AllPackages as string[]).filter((p) => !['require', 'autoload', 'html'].includes(p));
const output = new SVG({ fontCache: 'none' });
const doc = mathjax.document('', { InputJax: new TeX({ packages }), OutputJax: output });

export const INK = '#e8e8f0', FAINT = '#55556e', LIT = '#ffd24a', PAPER = '#12121c', PANEL = '#20202f';
export const HUES = ['#5fe3ff', '#ff8fb0', '#8cf08c'];
export const FILLS = ['#7c6cf0', '#f09a5a', '#4fb98a'];

export interface Area { x: number; y: number; w: number; h: number }

type Shapes = { box: number[]; body: string };
const cache = new Map<string, Shapes>();
/** LaTeX → its shapes and their box, in thousandths of an em (baseline at y = 0). */
function typeset(tex: string): Shapes {
  let hit = cache.get(tex);
  if (!hit) {
    const svg: string = adaptor.innerHTML(doc.convert(tex, { display: true }));
    const error = /data-mjx-error="([^"]*)"/.exec(svg);
    if (error) throw new Error(`formula "${tex}": ${error[1]}`);
    const box = /viewBox="([^"]+)"/.exec(svg)![1].split(' ').map(Number);
    cache.set(tex, (hit = { box, body: svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')) }));
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
  }
  return hit;
}

export interface Placing { color?: string; maxW?: number; maxH?: number; anchor?: 'start' | 'middle' | 'end'; middle?: boolean }
/** A formula `em` pixels tall at (x, y): its baseline, or its middle. Shrunk to fit the limits. */
export function formula(tex: string, x: number, y: number, em: number, o: Placing = {}): string {
  const { box: [bx, by, bw, bh], body } = typeset(tex);
  const s = Math.min(em / 1000, (o.maxW ?? Infinity) / bw, (o.maxH ?? Infinity) / bh);
  const w = bw * s, h = bh * s;
  const left = o.anchor === 'middle' ? x - w / 2 : o.anchor === 'end' ? x - w : x;
  const top = o.middle ? y - h / 2 : y + by * s;
  return `<svg x="${left}" y="${top}" width="${w}" height="${h}" viewBox="${bx} ${by} ${bw} ${bh}" color="${o.color ?? INK}" overflow="visible">${body}</svg>`;
}

const ESCAPES: Record<string, string> = { '\\': '$\\backslash$', '~': '$\\sim$', '^': '$\\wedge$' };
/** Prose, as LaTeX. */
export const plain = (s: string) => `\\textsf{${s.replace(/[\\~^#$%&_{}]/g, (c) => ESCAPES[c] ?? `\\${c}`)}}`;

/** Width of one monospace character, in ems. */
export const CHAR = 0.525;

const glyphs = new Map<string, { path: string; width: number } | null>();
/** One character's outline from the typewriter font (y upwards, thousandths of an em). */
function glyph(char: string) {
  let hit = glyphs.get(char);
  if (hit === undefined) {
    hit = null;
    for (const variant of ['monospace', 'normal']) {
      let found = output.font.getChar(variant, char.codePointAt(0)!);
      // letters and digits are filed under their "mathematical monospace" code
      if (found?.[3]?.smp) found = output.font.getChar(variant, found[3].smp);
      if (found?.[3]?.p) { hit = { path: `M${found[3].p}Z`, width: found[2] * 1000 }; break; }
    }
    glyphs.set(char, hit);
  }
  return hit;
}

/**
 * Text in a typewriter face, every character in its own cell, vertically centred on y: for code,
 * names and tables, where nothing must be reinterpreted and columns must line up.
 * Characters the font lacks lose their accent, or show as "?".
 */
export function mono(text: string, x: number, y: number, em: number, color = INK, anchor: 'start' | 'middle' = 'start'): string {
  const chars = [...text], cell = CHAR * 1000, s = em / 1000;
  const left = anchor === 'middle' ? x - (chars.length * cell * s) / 2 : x;
  const shapes = chars.map((char, i) => {
    if (char === ' ') return '';
    // an accented letter the font lacks loses its accent
    const g = glyph(char) ?? glyph(char.normalize('NFD')[0]) ?? glyph('?')!;
    const squeeze = Math.min(1, cell / g.width); // a wide symbol must stay in its cell
    return `<path transform="translate(${i * cell}) scale(${squeeze} 1)" d="${g.path}"/>`;
  });
  return `<g transform="translate(${left} ${y + em * 0.3}) scale(${s} ${-s})" fill="${color}">${shapes.join('')}</g>`;
}
