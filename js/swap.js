// Tile Swapper planner: find dense patches of one tile type and work out how to pull them together into a
// compact cluster with as few swappers as possible: square when that's as cheap, otherwise a near-square block
// with a partial row or column of extras along one side.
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
 *   rect = the target block's bounding box { x, y, w, h },
 *   parts = the rectangles the block is made of, shape = its size as text ("4×4", "3×3 + 2"), K = tiles in the finished block, inPlace = already there.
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
  // Then the squarer block.
  areas.sort((a, b) => (opts.want ? a.swappers - b.swappers || b.K - a.K : b.K - a.K || a.swappers - b.swappers) || a.sq - b.sq);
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

  // Every block shape at every position inside the gather square. The positions already holding the most tiles of
  // the type (overall, and among the squarest shapes) and the most central ones are worked out in full. The one
  // needing the fewest swappers wins, the squarer shape on a tie: a lopsided cluster that uses a natural clump can
  // beat a square that has to be built, and a block at the edge of the square can leave far tiles out of range.
  const byHave = (p, q) => p.have > q.have || (p.have === q.have && p.d < q.d);
  let top, topSq, central, n;
  for (;;) {
    const shapes = blockShapes(K), minSq = Math.min(...shapes.map((s) => s.sq));
    top = topN(12, byHave); topSq = topN(6, byHave); central = topN(4, (p, q) => p.d < q.d || (p.d === q.d && p.have > q.have));
    n = 0;
    for (const sh of shapes) {
      for (let y = win.y0; y + sh.bh - 1 <= win.y1; y++) for (let x = win.x0; x + sh.bw - 1 <= win.x1; x++) {
        let usable = 0, have = 0;
        for (const p of sh.parts) {
          const x0 = x + p.x, y0 = y + p.y, x1 = x0 + p.w - 1, y1 = y0 + p.h - 1;
          usable += p.w * p.h - f.cntBlocked(x0, y0, x1, y1);
          have += f.cntX(x0, y0, x1, y1);
        }
        if (usable < K) continue; // not enough usable tiles
        n++;
        const c = { x, y, sh, have: Math.min(K, have), d: Math.abs(x + sh.bw / 2 - cx - 0.5) + Math.abs(y + sh.bh / 2 - cy - 0.5) };
        if (top.wants(c)) top.push(c);
        if (sh.sq === minSq && topSq.wants(c)) topSq.push(c);
        if (central.wants(c)) central.push(c);
      }
    }
    if (n || K <= 2) break;
    K = Math.floor(K * 0.9); // the gather square is too blocked for a block this big
  }
  if (!n) return null;
  let best = null;
  for (const c of new Set([...top.a, ...topSq.a, ...central.a])) {
    const parts = c.sh.parts.map((p) => ({ x: c.x + p.x, y: c.y + p.y, w: p.w, h: p.h }));
    const rect = { x: c.x, y: c.y, w: c.sh.bw, h: c.sh.bh };
    const r = blockSteps(plan, win, R, K, parts, c.have, f);
    if (!best || r.swappers < best.swappers || (r.swappers === best.swappers
      && (c.sh.sq < best.sq || (c.sh.sq === best.sq && (c.have > best.inPlace || (c.have === best.inPlace && c.sh.slack < best.slack)))))) {
      best = { ...r, rect, parts, shape: c.sh.label, sq: c.sh.sq, slack: c.sh.slack, inPlace: c.have };
    }
  }
  return { cx, cy, win, rect: best.rect, parts: best.parts, shape: best.shape, sq: best.sq, K: best.inPlace + best.steps.length,
    inPlace: best.inPlace, steps: best.steps, swappers: best.swappers, found };
}

// Block shapes for K tiles, as rectangles offset inside their bounding box:
// - the near-square rectangle (cols × rows, the last row may be short), both orientations;
// - exact, nearly square rectangles of K tiles;
// - a nearly square core with a partial row or column of extras along one side, anywhere along it (e.g. a 3×3 with
//   two more under it), the extras always shorter than the side they hang off.
// sq = how far the bounding box is from square, slack = cells left empty (only the first shape has any).
function blockShapes(K) {
  const out = [], MAXSQ = 2;
  const add = (bw, bh, parts, label) => out.push({ bw, bh, parts, label, sq: Math.abs(bw - bh), slack: parts.reduce((n, p) => n + p.w * p.h, 0) - K });
  const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
  for (const [bw, bh] of cols === rows ? [[cols, rows]] : [[cols, rows], [rows, cols]]) add(bw, bh, [{ x: 0, y: 0, w: bw, h: bh }], bw * bh === K ? `${bw}×${bh}` : `${bw}×${bh}, ${bw * bh - K} short`);
  for (let a = 1; a * a <= K; a++) {
    const b = K / a;
    if (b !== Math.floor(b) || b - a > MAXSQ || a * b === cols * rows) continue; // not exact, too long, or already in
    add(a, b, [{ x: 0, y: 0, w: a, h: b }], `${a}×${b}`);
    if (a !== b) add(b, a, [{ x: 0, y: 0, w: b, h: a }], `${b}×${a}`);
  }
  for (let a = 2; a * 2 < K; a++) for (let b = Math.max(2, a - 1); b <= a + 1 && a * b < K; b++) { // core: square or one off
    const r = K - a * b, label = `${a}×${b} + ${r}`;
    if (r < a && Math.abs(a - b - 1) <= MAXSQ) { // extras along the top or bottom
      for (let o = 0; o + r <= a; o++) {
        add(a, b + 1, [{ x: 0, y: 1, w: a, h: b }, { x: o, y: 0, w: r, h: 1 }], label);
        add(a, b + 1, [{ x: 0, y: 0, w: a, h: b }, { x: o, y: b, w: r, h: 1 }], label);
      }
    }
    if (r < b && Math.abs(a + 1 - b) <= MAXSQ) { // extras along the left or right
      for (let o = 0; o + r <= b; o++) {
        add(a + 1, b, [{ x: 1, y: 0, w: a, h: b }, { x: 0, y: o, w: 1, h: r }], label);
        add(a + 1, b, [{ x: 0, y: 0, w: a, h: b }, { x: a, y: o, w: 1, h: r }], label);
      }
    }
  }
  return out;
}

// Keeps the n best items, `better(p, q)` true when p beats q.
function topN(n, better) {
  const a = [];
  return {
    a,
    wants: (c) => a.length < n || better(c, a[a.length - 1]),
    push(c) {
      let k = a.length;
      while (k > 0 && better(c, a[k - 1])) k--;
      a.splice(k, 0, c);
      if (a.length > n) a.pop();
    },
  };
}

// The swaps that fill the block (`parts`, a list of rectangles) up to K tiles of the type, `inRect` already there.
function blockSteps(plan, win, R, K, parts, inRect, f) {
  const { w } = plan;
  // Target tiles: the block's free tiles in reading order, so any gap ends up at the end of the last row.
  const targets = [];
  const inBlock = (x, y) => parts.some((p) => x >= p.x && y >= p.y && x < p.x + p.w && y < p.y + p.h);
  const bx0 = Math.min(...parts.map((p) => p.x)), by0 = Math.min(...parts.map((p) => p.y));
  const bx1 = Math.max(...parts.map((p) => p.x + p.w)), by1 = Math.max(...parts.map((p) => p.y + p.h));
  let need = K - inRect;
  for (let y = by0; y < by1 && need > 0; y++) for (let x = bx0; x < bx1 && need > 0; x++) {
    const i = y * w + x;
    if (!inBlock(x, y) || f.isX(i) || f.fixed(i)) continue;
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
    let d = Infinity;
    for (const p of parts) d = Math.min(d, Math.max(p.x - x, x - (p.x + p.w - 1), p.y - y, y - (p.y + p.h - 1), 0));
    return d;
  };
  const ctr = (i) => Math.abs((i % w) - (bx0 + bx1 - 1) / 2) + Math.abs(((i / w) | 0) - (by0 + by1 - 1) / 2);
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
