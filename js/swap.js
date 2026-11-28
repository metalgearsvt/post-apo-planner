// Tile Swapper planner: find dense patches of one tile type and work out how to pull them together into a
// near-square block with as few swappers as possible.
//
// Game rules used here:
// - A swap exchanges two tiles. The destination may be anywhere in a (2R+1) × (2R+1) square centred on the
//   source, R = TileSwapRange (20) + Distant Swapping levels.
// - Farther moves take ceil(distance / R) swappers (several hops, or one swap with Infinite Swapping), where
//   distance is the larger of |dx| and |dy|.
// - Settlements, landmarks and unexplored tiles can't be swapped. Tiles with buildings are left alone by default.

export const BASE_SWAP_RANGE = 20;

const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

// 2D prefix sums of a 0/1 grid, so any rectangle's count is O(1).
function prefix(w, h, fn) {
  const P = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += fn(y * w + x) ? 1 : 0;
      P[(y + 1) * (w + 1) + x + 1] = P[y * (w + 1) + x + 1] + row;
    }
  }
  // count in [x0..x1] × [y0..y1], inclusive
  return (x0, y0, x1, y1) => P[(y1 + 1) * (w + 1) + x1 + 1] - P[y0 * (w + 1) + x1 + 1] - P[(y1 + 1) * (w + 1) + x0] + P[y0 * (w + 1) + x0];
}

/**
 * @param plan  planner plan ({ w, h, terrain, bld, landmark })
 * @param opts  { type: terrain id, range: R, want: tiles to gather (0 = every one in range),
 *               skipBuildings: leave tiles with buildings where they are, isFixed(terrainId): never swappable,
 *               max: how many areas to return }
 * @returns areas, best first: { cx, cy, win, rect, K, inPlace, steps: [{ src, dst, cost }], swappers, found }
 *   win  = the (2R+1)² square around the area centre that tiles are gathered from,
 *   rect = the target block { x, y, w, h }, K = tiles in the finished block, inPlace = already there.
 */
export function findSwapAreas(plan, opts) {
  const { w, h, terrain, bld, landmark } = plan;
  const R = Math.max(1, opts.range | 0), type = opts.type;
  const isX = (i) => terrain[i] === type;
  const fixed = (i) => !!landmark[i] || opts.isFixed(terrain[i]) || (opts.skipBuildings && !!bld[i]);
  const movable = (i) => isX(i) && !fixed(i);
  const cntX = prefix(w, h, isX), cntMov = prefix(w, h, movable);
  const cntBlocked = prefix(w, h, (i) => !isX(i) && fixed(i)); // can't become part of the block

  // Density: movable tiles of the type in the gather square around every tile.
  const n = w * h, dens = new Int32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    dens[y * w + x] = cntMov(Math.max(0, x - R), Math.max(0, y - R), Math.min(w - 1, x + R), Math.min(h - 1, y + R));
  }
  // Densest centres, at least R apart so the areas don't mostly overlap.
  const picks = [], tries = Math.max(8, (opts.max || 5) + 3);
  const gone = new Uint8Array(n);
  while (picks.length < tries) {
    let best = -1, bv = 1;
    for (let i = 0; i < n; i++) if (!gone[i] && dens[i] > bv) { bv = dens[i]; best = i; }
    if (best < 0) break;
    const bx = best % w, by = (best / w) | 0;
    picks.push([bx, by]);
    for (let y = Math.max(0, by - R); y <= Math.min(h - 1, by + R); y++) for (let x = Math.max(0, bx - R); x <= Math.min(w - 1, bx + R); x++) gone[y * w + x] = 1;
  }

  const areas = [];
  for (const [cx, cy] of picks) {
    const a = planArea(plan, cx, cy, R, opts, { isX, fixed, movable, cntX, cntMov, cntBlocked });
    if (a && a.steps.length) areas.push(a);
  }
  // Gathering everything: biggest block first. Gathering a set number: cheapest first.
  areas.sort((a, b) => opts.want ? a.swappers - b.swappers || b.K - a.K : b.K - a.K || a.swappers - b.swappers);
  // Neighbouring centres can settle on the same block: keep only the better of any two whose blocks overlap.
  const overlap = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  const out = [];
  for (const a of areas) if (!out.some((b) => overlap(a.rect, b.rect))) out.push(a);
  return out.slice(0, opts.max || 5);
}

function planArea(plan, cx, cy, R, opts, f) {
  const { w, h } = plan;
  const win = { x0: Math.max(0, cx - R), y0: Math.max(0, cy - R), x1: Math.min(w - 1, cx + R), y1: Math.min(h - 1, cy + R) };
  const found = f.cntMov(win.x0, win.y0, win.x1, win.y1);
  let K = opts.want > 0 ? Math.min(opts.want, found) : found;
  if (K < 2) return null;

  // Block shape: as square as possible (cols × rows, the last row may be short), both orientations, any position
  // inside the gather square. The positions already holding the most tiles of the type are worked out in full and
  // the one needing the fewest swappers wins (a block at the edge of the square can leave far tiles out of range).
  let cands = [];
  for (;;) {
    const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
    for (const [bw, bh] of cols === rows ? [[cols, rows]] : [[cols, rows], [rows, cols]]) {
      for (let y = win.y0; y + bh - 1 <= win.y1; y++) for (let x = win.x0; x + bw - 1 <= win.x1; x++) {
        const x1 = x + bw - 1, y1 = y + bh - 1;
        if (bw * bh - f.cntBlocked(x, y, x1, y1) < K) continue; // not enough usable tiles
        const have = Math.min(K, f.cntX(x, y, x1, y1));
        const d = Math.abs(x + bw / 2 - cx - 0.5) + Math.abs(y + bh / 2 - cy - 0.5);
        cands.push({ rect: { x, y, w: bw, h: bh }, have, d });
      }
    }
    if (cands.length || K <= 2) break;
    K = Math.floor(K * 0.9); // the gather square is too blocked for a block this big
  }
  if (!cands.length) return null;
  cands.sort((p, q) => q.have - p.have || p.d - q.d);
  // Also try the most central positions: fewer tiles in place, but often everything stays in range.
  const tryList = [...cands.slice(0, 10), ...[...cands].sort((p, q) => p.d - q.d || q.have - p.have).slice(0, 4)];
  let best = null;
  for (const c of tryList) {
    const r = blockSteps(plan, win, R, K, c.rect, c.have, f);
    if (!best || r.swappers < best.swappers || (r.swappers === best.swappers && c.have > best.inPlace)) best = { ...r, rect: c.rect, inPlace: c.have };
  }
  return { cx, cy, win, rect: best.rect, K: best.inPlace + best.steps.length, inPlace: best.inPlace, steps: best.steps, swappers: best.swappers, found };
}

// The swaps that fill `rect` up to K tiles of the type, `inRect` of which are already there.
function blockSteps(plan, win, R, K, rect, inRect, f) {
  const { w } = plan;
  // Target tiles: the block's free tiles in reading order, so any gap ends up at the end of the last row.
  const targets = [];
  const inBlock = (x, y) => x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h;
  let need = K - inRect;
  for (let y = rect.y; y < rect.y + rect.h && need > 0; y++) for (let x = rect.x; x < rect.x + rect.w && need > 0; x++) {
    const i = y * w + x;
    if (f.isX(i) || f.fixed(i)) continue;
    targets.push(i); need--;
  }
  // Sources: movable tiles of the type in the gather square, outside the block.
  const srcs = [];
  for (let y = win.y0; y <= win.y1; y++) for (let x = win.x0; x <= win.x1; x++) {
    const i = y * w + x;
    if (f.movable(i) && !inBlock(x, y)) srcs.push(i);
  }
  // Use the sources nearest the block. The farthest of them pick their target first, each taking the nearest free
  // one, so they get the block's near side and the close-by tiles fill what is left (all still within range).
  const toBlock = (i) => {
    const x = i % w, y = (i / w) | 0;
    return Math.max(rect.x - x, x - (rect.x + rect.w - 1), rect.y - y, y - (rect.y + rect.h - 1), 0);
  };
  const ctr = (i) => Math.abs((i % w) - (rect.x + (rect.w - 1) / 2)) + Math.abs(((i / w) | 0) - (rect.y + (rect.h - 1) / 2));
  const chosen = srcs.map((i) => [i, toBlock(i), ctr(i)]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).slice(0, targets.length)
    .sort((a, b) => b[1] - a[1] || b[2] - a[2]);
  const taken = new Uint8Array(targets.length), steps = [];
  for (const [s] of chosen) {
    const sx = s % w, sy = (s / w) | 0;
    let bk = -1, bd = Infinity, be = Infinity;
    for (let k = 0; k < targets.length; k++) {
      if (taken[k]) continue;
      const tx = targets[k] % w, ty = (targets[k] / w) | 0;
      const d = cheb(sx, sy, tx, ty), e = (sx - tx) ** 2 + (sy - ty) ** 2;
      if (d < bd || (d === bd && e < be)) { bk = k; bd = d; be = e; }
    }
    taken[bk] = 1;
    steps.push({ src: s, dst: targets[bk], cost: Math.ceil(bd / R) });
  }
  // Swaps never touch another step's tiles, so any order works; number them so the block fills row by row.
  steps.sort((a, b) => a.dst - b.dst);
  const swappers = steps.reduce((s, st) => s + st.cost, 0);
  return { steps, swappers };
}
