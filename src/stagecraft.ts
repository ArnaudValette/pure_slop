// What happens to scenes on their way to the screen: folds, warps and trails that change every few
// bars, and a dissolve from one scene to the next. No model involved: the visuals evolve by
// themselves, the same way the arrangement reshapes the loops.
import { hash } from './visuals.ts';

export type Warp = (x: number, y: number, t: number, w: number, h: number, beat: number) => [number, number];

export const FILTERS: Record<string, { warp?: Warp; /** share of brightness an old cell keeps each frame */ trails?: number }> = {
  clean: {},
  mirror: { warp: (x, y, _t, w) => [x < w / 2 ? x : w - 1 - x, y] },
  kaleido: { warp: (x, y, _t, w, h) => [x < w / 2 ? x : w - 1 - x, y < h / 2 ? y : h - 1 - y] },
  liquid: { warp: (x, y, t) => [x + Math.round(Math.sin(y / 3 + t * 2) * 4), y] },
  zoom: { warp: (x, y, _t, w, h, beat) => { const z = 1 - beat * 0.3; return [Math.round(w / 2 + (x - w / 2) * z), Math.round(h / 2 + (y - h / 2) * z)]; } },
  tiles: { warp: (x, y, _t, w, h) => [(x % Math.ceil(w / 3)) * 3, (y % Math.ceil(h / 2)) * 2] },
  swirl: { warp: (x, y, t, w, h) => {
    const dx = (x - w / 2) / 2, dy = y - h / 2, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx) + Math.sin(t * 0.7) * 6 / (r + 3);
    return [Math.round(w / 2 + Math.cos(a) * r * 2), Math.round(h / 2 + Math.sin(a) * r)];
  } },
  trails: { trails: 0.82 },
  shear: { warp: (x, y, _t, w, h, beat) => [x + Math.round((y - h / 2) * beat * 3), y] },
};

/** A filter for the next stretch: half the time none, never the same one twice. */
export function pickFilter(not: string, calm = false): string {
  const pool = (calm ? ['clean', 'mirror', 'kaleido', 'trails'] : Object.keys(FILTERS).filter((f) => f !== 'clean')).filter((f) => f !== not);
  return not !== 'clean' && Math.random() < 0.35 ? 'clean' : pool[Math.floor(Math.random() * pool.length)];
}

/** During a dissolve: does this cell already show the new scene? (progress 0..1) */
export const dissolved = (x: number, y: number, progress: number) => hash(x, y, 7) < progress;
