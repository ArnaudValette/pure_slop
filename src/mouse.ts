// Mouse support: whatever draws something clickable also records where it put it.
// Zones are rebuilt with every frame; the one added last sits on top.
import type { MouseEvent } from './editor.ts';

/** Where the pointer is inside a zone, in cells from its left and top edge. */
export interface Point { x: number; y: number }

export interface Zone {
  x: number; y: number; w: number; h?: number;
  click?: (at: Point) => void;
  /** held and moved: keeps going to this zone even when the pointer leaves it */
  drag?: (at: Point) => void;
  /** the button came up after a press on a zone that can be dragged */
  release?: () => void;
  /** -1 up, 1 down */
  wheel?: (dir: -1 | 1, at: Point) => void;
}

/** One row under construction: text is appended left to right, clickable pieces register their zone.
 *  Only for single-column characters. */
export class Strip {
  out = '';
  col = 0;
  private zones: Pick<Zones, 'add'>;
  private y: number;
  constructor(zones: Pick<Zones, 'add'>, y: number) { this.zones = zones; this.y = y; }

  put(text: string, style = '', on?: Pick<Zone, 'click' | 'drag'>): this {
    const w = [...text].length;
    if (on) this.zones.add({ x: this.col, y: this.y, w, ...on });
    this.out += style ? `${style}${text}\x1b[0m` : text;
    this.col += w;
    return this;
  }

  /** Blank up to column `x`. */
  to(x: number): this { return x > this.col ? this.put(' '.repeat(x - this.col)) : this; }
}

export class Zones {
  private list: Zone[] = [];
  /** the zone being dragged, found again by its position: the next frames rebuild the zone objects */
  private held?: Zone;

  clear() { this.list = []; }
  add(z: Zone) { this.list.push(z); }

  /** Topmost zone under the pointer that can answer this kind of event. */
  private at(x: number, y: number, what: 'click' | 'wheel'): Zone | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const z = this.list[i];
      if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + (z.h ?? 1) && z[what]) return z;
    }
  }

  handle(e: MouseEvent) {
    const local = (z: { x: number; y: number }) => ({ x: e.x - z.x, y: e.y - z.y });
    const held = this.held;
    const current = held && this.list.findLast((z) => z.drag && z.x === held.x && z.y === held.y);
    if (e.kind === 'up') {
      this.held = undefined;
      (current ?? held)?.release?.();
      return;
    }
    if (e.kind === 'drag') {
      current?.drag?.(local(current));
      return;
    }
    if (e.kind === 'down') {
      const z = this.at(e.x, e.y, 'click');
      this.held = z?.drag ? z : undefined;
      z?.click?.(local(z));
      return;
    }
    const z = this.at(e.x, e.y, 'wheel');
    z?.wheel?.(e.kind === 'wheelUp' ? -1 : 1, local(z));
  }
}
