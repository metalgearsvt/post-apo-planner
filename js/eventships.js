// Event Ships (Christmas Ships event 1, Pink Fish event 9): how much each spot catches, and where to put
// the ships. All of it is the game's own rules (event_fishing.js):
//
//   GetEventSingleShipIncome: every tile in the square of radius 5 around the ship adds
//     fish_small 2, else fish 3, else fish_big 5, else fish_huge 7, else open water 1, and deep water +1 more.
//     Tiles that are polluted, oil, water rocks or have a road add nothing.
//     A Lighthouse inside the inner square (radius 4) adds 40 %, rounded.
//   CanSendEventShip: no other ship of the same kind within 2 x radius (their squares can't share a tile).
//
// Checked against an account export: all 22 ships matched the game's own catch exactly.
import { TF } from './income.js';

export const SHIP_RADIUS = 5;           // GetEventShipRadius()
export const LIGHTHOUSE_BONUS = 40;     // LIGHTHOUSE_FISH_BONUS, %
export const BASE_SHIP_SLOTS = 12;      // GetMaxEventShips() before restored water and upgrades

// The game's event types (events.js EVENT_*), and which ship each fishing event uses.
export const EVENTS = {
  1: 'Christmas Ships', 2: 'Satellites', 3: 'Giger', 4: 'Concrete', 5: 'Halloween', 6: 'Thanksgiving',
  7: 'Christmas Toys', 8: 'Gym Demolisher', 9: 'Pink Fish', 10: 'Rabbits', 11: 'Blue Experiment',
  12: 'Project Ecology', 13: 'Turtles', 14: 'Socktober',
};
export const EVENT_SHIP = { 1: 'event_ship', 9: 'ship_pink' };

const WATER = new Set(['water', 'deepwater', 'gemrock', 'shipwreck']); // tiles the game flags as `water`
const PLACE = new Set(['water', 'deepwater']);                         // where an Event Ship can go

/**
 * Catch for a ship on every tile.
 * @param plan    planner plan (terrain, bld, tflag, landmark, w, h)
 * @param opts    { radius, isRoad(id) -> bool, key: the ship's building id }
 * @returns {{ score: Int32Array, can: Uint8Array, tile: Uint8Array }}
 *   score = what a ship on that tile catches; can = 1 where a ship of this kind may go (its own ships' tiles included);
 *   tile  = what each tile adds to a ship whose square covers it.
 */
export function shipScores(plan, { radius = SHIP_RADIUS, isRoad, key }) {
  const { w, h, terrain, bld, tflag, landmark } = plan, n = w * h;
  const tile = new Uint8Array(n), light = new Uint8Array(n), can = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = terrain[i], f = tflag[i] || 0, b = bld[i];
    if (b === 'lighthouse') light[i] = 1;
    if (PLACE.has(t) && !landmark[i] && !(f & (TF.ROCKS | TF.SHIP)) && (!b || b === key)) can[i] = 1;
    if (f & (TF.DIRTY | TF.ROCKS) || t === 'wateroil' || (b && isRoad(b))) continue;
    let v = f & TF.FISH_S ? 2 : f & TF.FISH ? 3 : f & TF.FISH_B ? 5 : f & TF.FISH_H ? 7 : WATER.has(t) ? 1 : 0;
    if (f & TF.DEEP || t === 'deepwater') v += 1;
    tile[i] = v;
  }
  // Square sums with summed-area tables: catch over radius r, lighthouses over radius r - 1.
  const W = w + 1, S = new Int32Array(W * (h + 1)), L = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0, rl = 0;
    for (let x = 0; x < w; x++) {
      rs += tile[y * w + x]; rl += light[y * w + x];
      S[(y + 1) * W + x + 1] = S[y * W + x + 1] + rs; L[(y + 1) * W + x + 1] = L[y * W + x + 1] + rl;
    }
  }
  const box = (T, x, y, r) => {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w - 1, x + r) + 1, y1 = Math.min(h - 1, y + r) + 1;
    return T[y1 * W + x1] - T[y0 * W + x1] - T[y1 * W + x0] + T[y0 * W + x0];
  };
  const score = new Int32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = box(S, x, y, radius);
    if (radius > 0 && box(L, x, y, radius - 1)) c = Math.round(c * (1 + LIGHTHOUSE_BONUS / 100));
    score[y * w + x] = c;
  }
  return { score, can, tile };
}

/**
 * Where to put the ships.
 * @param plan
 * @param sc      from shipScores()
 * @param opts    { radius, slots: ships you may have, existing: cells with a ship now, move: may existing ships move? }
 * @returns {{
 *   ships: { cell, orig }[]   final layout (orig = where it is now, -1 for a new ship),
 *   steps: { moves: [{ from, to }], gain }[]   (move mode) moves in order, best first; each works on the map as it is after the earlier ones,
 *   before, after: total catch now / with the result, fresh: total of a layout from scratch (move mode)
 * }}
 */
export function planShips(plan, sc, { radius = SHIP_RADIUS, slots, existing, move }) {
  const { w, h } = plan, n = w * h, { score, can } = sc, gap = 2 * radius;
  // Candidate tiles, best first.
  const cand = [];
  for (let i = 0; i < n; i++) if (can[i] && score[i] > 0) cand.push(i);
  cand.sort((a, b) => score[b] - score[a]);

  const block = new Uint16Array(n);
  const stamp = (c, d) => {
    const x = c % w, y = (c / w) | 0;
    const x0 = Math.max(0, x - gap), x1 = Math.min(w - 1, x + gap), y0 = Math.max(0, y - gap), y1 = Math.min(h - 1, y + gap);
    for (let yy = y0; yy <= y1; yy++) { const o = yy * w; for (let xx = x0; xx <= x1; xx++) block[o + xx] += d; }
  };
  const bestFree = () => { for (const c of cand) if (!block[c]) return c; return -1; };
  const near = (a, b) => Math.max(Math.abs(a % w - b % w), Math.abs(((a / w) | 0) - ((b / w) | 0))) <= 2 * gap + 1;
  const total = (S) => S.reduce((s, sh) => s + score[sh.cell], 0);

  // Move ship k to the best free tile if that catches more. Returns the gain (0 = stayed).
  const relocate = (S, k, apply = true) => {
    const sh = S[k];
    stamp(sh.cell, -1);
    const c = bestFree(), gain = c >= 0 ? score[c] - score[sh.cell] : 0;
    if (gain > 0 && apply) { sh.cell = c; stamp(c, 1); return gain; }
    stamp(sh.cell, 1);
    return gain > 0 ? gain : 0;
  };
  // Pick up two ships near each other and put both back as well as possible. Returns the gain.
  const repair = (S, a, b) => {
    const A = S[a], B = S[b], old = score[A.cell] + score[B.cell];
    stamp(A.cell, -1); stamp(B.cell, -1);
    const c1 = bestFree(); if (c1 >= 0) stamp(c1, 1);
    const c2 = c1 >= 0 ? bestFree() : -1;
    if (c2 >= 0 && score[c1] + score[c2] > old) {
      stamp(c2, 1);
      const keep = score[c1] >= score[c2]; // the better tile goes to whichever ship ends up closer, order doesn't matter for the total
      A.cell = keep ? c1 : c2; B.cell = keep ? c2 : c1;
      return score[c1] + score[c2] - old;
    }
    if (c1 >= 0) stamp(c1, -1);
    stamp(A.cell, 1); stamp(B.cell, 1);
    return 0;
  };
  // Improve the ships in `idx` until nothing helps (single moves, then pairs).
  const polish = (S, idx) => {
    for (let pass = 0; pass < 30; pass++) {
      let got = 0;
      for (const k of idx) got += relocate(S, k);
      if (!got) for (let i = 0; i < idx.length && !got; i++) for (let j = i + 1; j < idx.length; j++) {
        if (near(S[idx[i]].cell, S[idx[j]].cell)) got += repair(S, idx[i], idx[j]);
      }
      if (!got) break;
    }
  };
  const fill = (S, upTo) => {
    while (S.length < upTo) { const c = bestFree(); if (c < 0) break; S.push({ cell: c, orig: -1 }); stamp(c, 1); }
  };
  const range = (a, b) => Array.from({ length: b - a }, (_, k) => a + k);

  const now = existing.map((c) => ({ cell: c, orig: c }));
  const before = total(now);

  // A layout from scratch, to compare with (and the whole answer when there are no ships yet).
  let fresh = null;
  if (move || !existing.length) {
    block.fill(0);
    const F = []; fill(F, slots); polish(F, range(0, F.length));
    fresh = total(F);
    if (!existing.length) return { ships: F, steps: [], before: 0, after: fresh, fresh };
  }

  block.fill(0);
  const S = now.map((s) => ({ ...s }));
  for (const s of S) stamp(s.cell, 1);
  const firstNew = S.length;
  fill(S, slots);
  const newIdx = range(firstNew, S.length);
  polish(S, newIdx);
  if (!move) return { ships: S, steps: [], before, after: total(S), fresh };

  // Move mode: the best single move each time (or the best pair when no single move helps), new ships
  // re-settled after each, so the list reads best first and can be stopped anywhere.
  const steps = [];
  for (let guard = 0; guard < 4 * S.length + 20; guard++) {
    let bk = -1, bg = 0;
    for (let k = 0; k < firstNew; k++) { const g = relocate(S, k, false); if (g > bg) { bg = g; bk = k; } }
    const t0 = total(S);
    if (bk >= 0) {
      const from = S[bk].cell; relocate(S, bk);
      steps.push({ moves: [{ ship: bk, from, to: S[bk].cell }], gain: 0 });
    } else {
      let done = false;
      for (let a = 0; a < firstNew && !done; a++) for (let b = a + 1; b < firstNew; b++) {
        if (!near(S[a].cell, S[b].cell)) continue;
        const fa = S[a].cell, fb = S[b].cell;
        if (repair(S, a, b)) { steps.push({ moves: [{ ship: a, from: fa, to: S[a].cell }, { ship: b, from: fb, to: S[b].cell }], gain: 0 }); done = true; break; }
      }
      if (!done) break;
    }
    polish(S, newIdx);
    steps[steps.length - 1].gain = total(S) - t0;
  }
  return { ships: S, steps, before, after: total(S), fresh };
}
