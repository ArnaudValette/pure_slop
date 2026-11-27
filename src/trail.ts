// The map that stays on screen during a lesson: the goal, and the stop we are at.

export interface Trail {
  goal: string;
  /** the planned steps, by their captions */
  stops: string[];
  /** the stop reached; -1: not on the way yet */
  at: number;
  /** answering a question, off the planned path */
  detour: boolean;
}

export type Mark = 'done' | 'here' | 'ahead' | 'more';
export interface Piece { text: string; mark: Mark }

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/** The heading of the map, and as many stops around the current one as fit in `width` columns. */
export function trailRows({ goal, stops, at, detour }: Trail, width: number): { head: string; road: Piece[] } {
  const head = cut(`stop ${at + 1}/${stops.length}${detour ? ' (detour)' : ''} · after this you can ${goal}`, width);
  const piece = (i: number, max: number): Piece => {
    const mark: Mark = i < at ? 'done' : i === at ? 'here' : 'ahead';
    const sign = mark === 'done' ? '✓' : mark === 'here' ? (detour ? '↳' : '▶') : '·';
    return { mark, text: cut(`${sign} ${stops[i]}`, max) };
  };
  const GAP = 3, DOTS = 1 + GAP; // room for the "…" that says there is more on one side
  const road = [piece(at, Math.max(4, width - DOTS * 2))];
  let used = road[0].text.length, first = at, last = at;
  // grow both ways, what comes next before what is behind
  for (let grew = true; grew;) {
    grew = false;
    for (const side of [1, -1]) {
      const i = side > 0 ? last + 1 : first - 1;
      if (i < 0 || i >= stops.length) continue;
      const next = piece(i, 28);
      const spare = (i < stops.length - 1 && side > 0 ? DOTS : last < stops.length - 1 ? DOTS : 0)
        + (i > 0 && side < 0 ? DOTS : first > 0 ? DOTS : 0);
      if (used + GAP + next.text.length + spare > width) continue;
      used += GAP + next.text.length;
      if (side > 0) { road.push(next); last = i; } else { road.unshift(next); first = i; }
      grew = true;
    }
  }
  if (first > 0) road.unshift({ text: '…', mark: 'more' });
  if (last < stops.length - 1) road.push({ text: '…', mark: 'more' });
  return { head, road };
}
