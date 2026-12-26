/** "other" is a box that must stay small: a document, or a file with no thumbnail. */
export type TileKind = "folder" | "photo" | "video" | "other";

export interface Slot {
  c: number;
  r: number;
  w: number;
  h: number;
}

type Size = readonly [w: number, h: number];
const SMALL: Size = [1, 1];
const WIDE: Size = [2, 1];
const BIG: Size = [2, 2];

export function columns(width: number, gap = 12) {
  const min = width >= 2100 ? 190 : 160;
  return Math.max(2, Math.min(12, 2 * Math.floor((width + gap) / (2 * (min + gap)))));
}

export const rowHeight = (width: number, cols: number, gap = 12) => Math.round(((width - gap * (cols - 1)) / cols) * 0.92);

const fixed = (kind: TileKind) => kind === "folder" || kind === "other";

/** The sizes each tile may take, favourite first. Videos get the big box sooner than photos. */
function wishes(kinds: TileKind[]): Size[][] {
  let since = 4;
  return kinds.map((kind) => {
    if (fixed(kind)) return [SMALL];
    if (since >= (kind === "video" ? 4 : 7)) {
      since = 0;
      return [BIG, WIDE, SMALL];
    }
    return since++ === 3 ? [WIDE, SMALL, BIG] : [SMALL, WIDE, BIG];
  });
}

/**
 * Puts each tile in the first free box, in reading order, so that the last row ends on the right edge.
 * Tries each tile's sizes in order and steps back from the end when that leaves a gap.
 * Null when no choice of sizes can do it.
 */
function pack(sizes: Size[][], cols: number): Slot[] | null {
  const n = sizes.length;
  const missing = (cols - (n % cols)) % cols;
  if (missing > 3 * sizes.filter((s) => s.length > 1).length) return null;
  // Per depth: first free box (r, p), taken boxes in that row and the next, next size to try.
  const r = [0], p = [0], cur = [0], next = [0], pick = [0];
  const out: Slot[] = [];
  const dead = new Set<number>();
  const key = (i: number, at: number, a: number, b: number) => ((i * 16 + at) * 4096 + a) * 4096 + b;
  let i = 0;
  while (i >= 0) {
    if (i === n && !p[i] && !cur[i] && !next[i]) return out.slice(0, n);
    let placed = false;
    while (!placed && i < n && pick[i] < sizes[i].length) {
      const [w, h] = sizes[i][pick[i]++];
      const at = p[i];
      if (w === 2 && (at + 1 >= cols || cur[i] & (1 << (at + 1)))) continue;
      const bits = (w === 2 ? 3 : 1) << at;
      let a = cur[i] | bits;
      let b = h === 2 ? next[i] | bits : next[i];
      let row = r[i];
      let free = at;
      while (a & (1 << free)) {
        if (++free < cols) continue;
        free = 0;
        row++;
        a = b;
        b = 0;
      }
      if (dead.has(key(i + 1, free, a, b))) continue;
      out[i] = { c: at, r: r[i], w, h };
      i++;
      r[i] = row;
      p[i] = free;
      cur[i] = a;
      next[i] = b;
      pick[i] = 0;
      placed = true;
    }
    if (!placed) {
      dead.add(key(i, p[i], cur[i], next[i]));
      i--;
    }
  }
  return null;
}

/** Every box 1x1, left to right: used when the last row cannot be filled. */
const plain = (count: number, cols: number): Slot[] => Array.from({ length: count }, (_, i) => ({ c: i % cols, r: Math.floor(i / cols), w: 1, h: 1 }));

/** Tiles in reading order. A box grows only if the grid then ends flush on the right. */
export function bento(kinds: TileKind[], cols: number): Slot[] {
  return pack(wishes(kinds), cols) ?? plain(kinds.length, cols);
}

/** Largest one-column box when columns are dropped to fill the view; less for one to three items. */
const MAX_CELL = 340;
const MAX_CELL_FEW = 240;

/**
 * The fewest columns whose layout still fits the visible height, so a short list grows into the space.
 * A layout with a full last row wins over bigger boxes with a gap. Rows may be squeezed a little to fit.
 * A list that has to scroll keeps the width-based columns.
 */
export function fit(kinds: TileKind[], width: number, height: number, gap = 12) {
  const base = columns(width, gap);
  const max = kinds.length <= 3 ? MAX_CELL_FEW : MAX_CELL;
  // The same tiles with as few rows as possible, for when the favourite sizes are too tall.
  const low = kinds.map((kind) => (fixed(kind) ? [SMALL] : [SMALL, WIDE, BIG]));
  let gappy: { cols: number; slots: Slot[]; row: number } | null = null;
  for (let cols = 2; cols <= base; cols++) {
    const cell = (width - gap * (cols - 1)) / cols;
    if (cell > max) continue;
    const least = Math.round(cell * 0.8);
    // Every tile takes at least one box, so a long list is ruled out without laying it out.
    if (kinds.length > cols * Math.floor((height + gap) / (least + gap))) continue;
    for (const slots of [pack(wishes(kinds), cols), pack(low, cols), plain(kinds.length, cols)]) {
      if (!slots) continue;
      const rows = Math.max(0, ...slots.map((q) => q.r + q.h));
      const row = Math.min(rowHeight(width, cols, gap), Math.floor((height + gap) / rows) - gap);
      if (row < least) continue;
      const full = slots.reduce((sum, q) => sum + q.w * q.h, 0) === rows * cols;
      if (full) return { cols, slots, row };
      gappy ??= { cols, slots, row };
    }
  }
  return gappy ?? { cols: base, slots: bento(kinds, base), row: rowHeight(width, base, gap) };
}
