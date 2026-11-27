// When does each written word start in a spoken sentence? The timestamped speech model says how
// long every symbol it was given lasts; this turns those symbols back into the words on screen.

/** Samples of sound in one unit of duration (25 ms at 24 kHz). */
export const FRAME = 600;

/**
 * The sample where each written word starts.
 *  ids        what the model was given: a pad, the symbols (spaces between words), a pad
 *  durations  one per id, as the model returns them
 *  space      the id of the space
 *  sizes      how many symbols each written word takes when said alone
 * A written word is not always one spoken word ("74" is two, "of the" may be said as one), so the
 * sizes say roughly where each begins, and the nearest space says exactly.
 */
export function wordStarts(ids: number[], durations: ArrayLike<number>, space: number, sizes: number[]): number[] {
  const symbols: { frame: number; opens: boolean }[] = [];
  let frame = 0;
  for (let i = 0; i < ids.length; i++) {
    if (i > 0 && i < ids.length - 1 && ids[i] !== space) symbols.push({ frame, opens: i === 1 || ids[i - 1] === space });
    frame += frames(durations[i]);
  }
  const total = sizes.reduce((a, b) => a + b, 0);
  if (!symbols.length || !total) return [];
  const openings = symbols.flatMap((s, i) => (s.opens ? [i] : []));
  let before = 0, last = 0;
  return sizes.map((size, k) => {
    const expected = (before / total) * symbols.length;
    before += size;
    if (k > 0) {
      const near = openings.reduce((a, b) => (Math.abs(b - expected) < Math.abs(a - expected) ? b : a));
      // no space anywhere close: the word was said in one breath with its neighbour
      const pick = Math.abs(near - expected) <= Math.max(1, size / 2) ? near : Math.round(expected);
      last = Math.min(symbols.length - 1, Math.max(last, pick));
    }
    return symbols[last].frame * FRAME;
  });
}

/** The model plays every symbol for a whole number of frames, one at least. */
export const frames = (duration: number) => Math.max(1, Math.round(Number(duration)));
