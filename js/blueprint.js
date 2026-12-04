// Blueprints: generic tools for "take the tiles of some kind in an area, and build a compact layout from them".
//
//   tilesInRect   - the tiles in a selected rectangle that match a test (e.g. every Copper Field)
//   packPattern   - lay out n copies of a pattern (cells relative to an anchor) as tightly as possible
//   planMoves     - which source tile goes to which target tile, and what it costs in swappers
//   evaluate      - put a packed layout at a spot on the map: the moves, and whether each cell can be built
//
// Nothing here knows about particular buildings; recipes (js/recipes.js) describe the pattern.
//
// A pattern cell is { dx, dy, terrain?, bld?, role? }:
//   terrain - the tile must become this terrain; source tiles are moved (swapped) in to fill it
//   bld     - the building to put on the cell

const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const mod = (a, n) => ((a % n) + n) % n;

/** Rectangle {x0, y0, x1, y1} spanned by two cell indices. */
export function rectFrom(w, a, b) {
  const ax = a % w, ay = (a / w) | 0, bx = b % w, by = (b / w) | 0;
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/** Indices of the tiles inside rectangle r for which pred(i) is true. */
export function tilesInRect(plan, r, pred) {
  const out = [];
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) { const i = y * plan.w + x; if (pred(i)) out.push(i); }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Packing
// ---------------------------------------------------------------------------------------------------------
// Copies of a pattern are laid out on a lattice: anchors at o + j·(a, 0) + k·(b, c) (Hermite normal form, so every
// 2D lattice appears exactly once). A lattice works when no two copies overlap, i.e. no difference between two
// pattern cells is a lattice vector. The densest lattices tile the plane (a plus shape: every 5th tile).
// The layout is the smallest box (as square as possible) that holds n whole copies on some lattice.

function lattices(cells, n) {
  const m = cells.length, diffs = [];
  for (const p of cells) for (const q of cells) if (p !== q) diffs.push([p.dx - q.dx, p.dy - q.dy]);
  const inL = (L, x, y) => mod(y, L.c) === 0 && mod(x - (y / L.c) * L.b, L.a) === 0;
  const out = [];
  let minD = 0;
  // A few looser lattices too: for a handful of copies a row with gaps can beat a dense diagonal packing.
  for (let D = m; D <= 3 * m + 4; D++) {
    if (minD && D > minD + (n <= 6 ? m + 2 : 0)) break;
    for (let a = 1; a <= D; a++) {
      if (D % a) continue;
      const c = D / a;
      for (let b = 0; b < a; b++) {
        const L = { a, b, c, D };
        if (!diffs.some(([x, y]) => inL(L, x, y))) { out.push(L); if (!minD) minD = D; }
      }
    }
  }
  return out;
}

const normCells = (cells) => {
  const mx = Math.min(...cells.map((c) => c.dx)), my = Math.min(...cells.map((c) => c.dy));
  const cs = cells.map((c) => ({ ...c, dx: c.dx - mx, dy: c.dy - my }));
  return { cs, bw: Math.max(...cs.map((c) => c.dx)) + 1, bh: Math.max(...cs.map((c) => c.dy)) + 1 };
};

/**
 * Lay out n copies of `cells` as compactly as possible.
 * @returns variants (equally compact alternatives, e.g. mirror images or the other orientation), each
 *   { w, h, anchors: [[x, y]], cells: [{ x, y, copy, ...cell }] } with x, y relative to the layout's top-left.
 */
export function packPattern(cells, n, { maxVariants = 8 } = {}) {
  if (!cells.length || n < 1) return [];
  const { cs, bw, bh } = normCells(cells);
  const build = (anchors) => {
    const mx = Math.min(...anchors.map((p) => p[0])), my = Math.min(...anchors.map((p) => p[1]));
    const an = anchors.map(([x, y]) => [x - mx, y - my]);
    const out = [];
    an.forEach(([ax, ay], k) => { for (const c of cs) out.push({ ...c, x: ax + c.dx, y: ay + c.dy, copy: k }); });
    return { w: Math.max(...out.map((c) => c.x)) + 1, h: Math.max(...out.map((c) => c.y)) + 1, anchors: an, cells: out };
  };
  if (n === 1) return [build([[0, 0]])];

  const Ls = lattices(cs, n);
  // Box sizes, smallest first, then the squarer; boxes much longer than wide are left out.
  const S = Math.max(bw, bh) * 3 + Math.ceil(Math.sqrt(n * Ls[0].D)) * 2 + 2;
  const boxes = [];
  for (let W = bw; W <= S; W++) for (let H = bh; H <= S; H++) if (2 * Math.max(W, H) <= 3 * Math.min(W, H) + 4) boxes.push([W, H]);
  boxes.sort((p, q) => p[0] * p[1] - q[0] * q[1] || Math.abs(p[0] - p[1]) - Math.abs(q[0] - q[1]));

  // Anchors of one lattice coset whose copy fits inside a W × H box.
  const anchorsIn = (L, ox, oy, W, H) => {
    const X = W - bw, Y = H - bh, pts = [];
    for (let k = Math.ceil((0 - oy) / L.c); oy + k * L.c <= Y; k++) {
      const y = oy + k * L.c, r = mod(ox + k * L.b, L.a);
      for (let x = r; x <= X; x += L.a) pts.push([x, y]);
    }
    return pts;
  };
  const countIn = (L, ox, oy, W, H) => {
    const X = W - bw, Y = H - bh; let n2 = 0;
    for (let k = Math.ceil((0 - oy) / L.c); oy + k * L.c <= Y; k++) { const r = mod(ox + k * L.b, L.a); if (r <= X) n2 += Math.floor((X - r) / L.a) + 1; }
    return n2;
  };

  let found = null;
  const variants = [], seen = new Set();
  for (const [W, H] of boxes) {
    if (found && (W * H !== found.area || Math.abs(W - H) !== found.sq)) break;
    for (const L of Ls) for (let ox = 0; ox < L.a; ox++) for (let oy = 0; oy < L.c; oy++) {
      if (countIn(L, ox, oy, W, H) < n) continue;
      found = found || { area: W * H, sq: Math.abs(W - H) };
      // More room than needed: keep the n copies nearest the middle so the gaps end up on the outside.
      const cx = (W - bw) / 2, cy = (H - bh) / 2;
      const pts = anchorsIn(L, ox, oy, W, H).sort((p, q) => (p[0] - cx) ** 2 + (p[1] - cy) ** 2 - ((q[0] - cx) ** 2 + (q[1] - cy) ** 2) || p[1] - q[1] || p[0] - q[0]).slice(0, n);
      const v = build(pts), key = v.anchors.map((p) => p.join(',')).sort().join(';');
      if (seen.has(key)) continue;
      seen.add(key); variants.push(v);
    }
  }
  // Fewest empty tiles in the box first.
  variants.sort((p, q) => p.w * p.h - q.w * q.h);
  return variants.slice(0, maxVariants);
}

// ---------------------------------------------------------------------------------------------------------
// Moving tiles in
// ---------------------------------------------------------------------------------------------------------
/**
 * Fill `targets` with tiles taken from `sources` (both cell indices). The sources nearest the targets are used;
 * the farthest of them pick first, each taking its nearest free target.
 * @param R  swapper range: a move of Chebyshev distance d costs ceil(d / R) swappers
 * @returns { steps: [{ src, dst, cost }], swappers, unfilled } (unfilled = targets no source was left for)
 */
export function planMoves(w, sources, targets, R) {
  if (!targets.length || !sources.length) return { steps: [], swappers: 0, unfilled: targets.length };
  const tx = targets.map((t) => t % w), ty = targets.map((t) => (t / w) | 0);
  const near = (i) => {
    const x = i % w, y = (i / w) | 0; let d = Infinity;
    for (let k = 0; k < targets.length; k++) d = Math.min(d, cheb(x, y, tx[k], ty[k]));
    return d;
  };
  const chosen = sources.map((i) => [i, near(i)]).sort((a, b) => a[1] - b[1]).slice(0, targets.length).sort((a, b) => b[1] - a[1]);
  const taken = new Uint8Array(targets.length), steps = [];
  for (const [s] of chosen) {
    const sx = s % w, sy = (s / w) | 0;
    let bk = -1, bd = Infinity, be = Infinity;
    for (let k = 0; k < targets.length; k++) {
      if (taken[k]) continue;
      const d = cheb(sx, sy, tx[k], ty[k]), e = (sx - tx[k]) ** 2 + (sy - ty[k]) ** 2;
      if (d < bd || (d === bd && e < be)) { bk = k; bd = d; be = e; }
    }
    taken[bk] = 1;
    steps.push({ src: s, dst: targets[bk], cost: Math.max(1, Math.ceil(bd / Math.max(1, R))) });
  }
  steps.sort((a, b) => a.dst - b.dst);
  return { steps, swappers: steps.reduce((n, s) => n + s.cost, 0), unfilled: targets.length - steps.length };
}

// ---------------------------------------------------------------------------------------------------------
// Placing a layout on the map
// ---------------------------------------------------------------------------------------------------------
/**
 * Put `layout` (from packPattern) with its top-left at (ox, oy) and check it.
 * @param rules {
 *   sources:  cell indices of the tiles that can be moved in (e.g. the copper fields picked),
 *   range:    swapper range,
 *   isFixed(i):            the tile can't be swapped or built over (settlement, landmark, unexplored…),
 *   canBuild(bldId, terr): the building may stand on that terrain }
 * @returns { cells: [{ i, x, y, cell, lvl: 'ok'|'warn'|'bad', why }], moves, bad, warn, replaced }
 *   i = -1 for a cell off the map. moves = planMoves result.
 */
export function evaluate(plan, layout, ox, oy, rules) {
  const { w, h } = plan;
  const at = layout.cells.map((c) => {
    const x = ox + c.x, y = oy + c.y;
    return { x, y, cell: c, i: x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1 };
  });
  // Targets: cells that need a terrain they don't have yet. Sources already sitting on such a cell stay there.
  const onTarget = new Set(at.filter((a) => a.i >= 0 && a.cell.terrain && plan.terrain[a.i] === a.cell.terrain).map((a) => a.i));
  const targets = at.filter((a) => a.i >= 0 && a.cell.terrain && !onTarget.has(a.i) && !rules.isFixed(a.i)).map((a) => a.i);
  const srcs = rules.sources.filter((i) => !onTarget.has(i));
  const moves = planMoves(w, srcs, targets, rules.range);
  // Terrain after the moves (a swap exchanges the two tiles).
  const after = new Map();
  for (const { src, dst } of moves.steps) { after.set(dst, plan.terrain[src]); after.set(src, plan.terrain[dst]); }
  const terr = (i) => (after.has(i) ? after.get(i) : plan.terrain[i]);
  const filled = new Set(moves.steps.map((s) => s.dst));

  // A building on ground it can't stand on (Gold Ore, Oil, a Thermal spot…) doesn't block the spot: a swapper
  // brings in the nearest free tile it can stand on, and the odd tile goes out to where that one was. These swaps
  // come after the ones above, since a tile picked up from under the layout leaves other ground behind.
  const footprint = new Set(at.filter((a) => a.i >= 0).map((a) => a.i));
  const needed = new Set(layout.cells.filter((c) => c.terrain).map((c) => c.terrain));
  const used = new Set([...rules.sources, ...moves.steps.flatMap((s) => [s.src, s.dst])]);
  const reach = Math.max(1, rules.range) * 3;
  const free = (j, ok) => !footprint.has(j) && !used.has(j) && !plan.bld[j] && !rules.isFixed(j)
    && !needed.has(plan.terrain[j]) && ok(plan.terrain[j]);
  const nearestFree = (i, ok) => {
    const x = i % w, y = (i / w) | 0;
    for (let d = 1; d <= reach; d++) {
      let best = -1, be = Infinity;
      for (let yy = y - d; yy <= y + d; yy++) {
        if (yy < 0 || yy >= h) continue;
        const edge = yy === y - d || yy === y + d;
        for (let xx = x - d; xx <= x + d; xx += edge ? 1 : 2 * d) {
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx, e = (xx - x) ** 2 + (yy - y) ** 2;
          if (e < be && free(j, ok)) { best = j; be = e; }
        }
      }
      if (best >= 0) return [best, d];
    }
    return [-1, 0];
  };
  const clears = [];
  for (const { i, cell } of at) {
    if (i < 0 || !cell.bld || cell.terrain || rules.isFixed(i) || rules.canBuild(cell.bld, terr(i))) continue;
    const [j, d] = nearestFree(i, (t) => rules.canBuild(cell.bld, t));
    if (j < 0) continue;
    used.add(j);
    const out = terr(i);
    after.set(i, plan.terrain[j]); after.set(j, out);
    clears.push({ src: j, dst: i, cost: Math.max(1, Math.ceil(d / Math.max(1, rules.range))), clear: true });
  }
  if (clears.length) {
    moves.steps.push(...clears);
    moves.swappers += clears.reduce((n, s) => n + s.cost, 0);
  }

  let bad = 0, warn = 0, replaced = 0;
  const cells = at.map((a) => {
    let lvl = 'ok', why = '';
    const { i, cell } = a;
    if (i < 0) { lvl = 'bad'; why = 'off the map'; }
    else if (rules.isFixed(i)) { lvl = 'bad'; why = 'can’t be changed (settlement, landmark or unexplored)'; }
    else if (cell.terrain && terr(i) !== cell.terrain && !filled.has(i)) { lvl = 'bad'; why = 'no tile left to move here'; }
    else if (cell.bld && !rules.canBuild(cell.bld, cell.terrain || terr(i))) { lvl = 'bad'; why = 'the building can’t stand on this tile and no free tile nearby can be swapped in'; }
    else if (plan.bld[i] && plan.bld[i] !== cell.bld) { lvl = 'warn'; why = 'a building here will be replaced'; replaced++; }
    if (lvl === 'bad') bad++; else if (lvl === 'warn') warn++;
    return { ...a, lvl, why };
  });
  return { cells, moves, bad, warn, replaced, inPlace: onTarget.size, cleared: clears.length };
}
