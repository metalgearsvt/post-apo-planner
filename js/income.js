// Production the way the game works it out (hrac_income_stats.js CalculateBlock and the end of the income pass),
// from the "rates" an account profile carries (tools/game-export/build/rates.mjs), or the base game's (js/rates_base.js).
// Buildings only produce when road-connected, except the gold buildings and trees the game counts anyway.
import { RATES_BASE } from './rates_base.js';

// Per-tile flags from a game map import (plan.tflag). ROCKS = water rocks (the game's `water_rocks`; the planner
// shows them as plain water), DIRTY = a polluted tile (`znecistenie`). Event Ships catch nothing on either.
export const TF = { DEEP: 1, ECO: 2, ECO2: 4, FISH_S: 8, FISH: 16, FISH_B: 32, FISH_H: 64, SHIP: 128, ROCKS: 256, DIRTY: 512 };
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ROAD_TYPE = { river_bridge: 1, dirt_road: 1, paved_road: 2, basic_road: 3, street_road: 4, fast_road: 5, eco_road: 6,
  eco_highway: 7, super_highway: 8, sea_bridge_t1: 4, sea_bridge_t2: 5, sea_bridge_t3: 6 };
const ROAD_GOLD = { 2: 1, 3: 2, 4: 3, 5: 5, 6: 5, 7: 10, 8: 20 };            // road_streets.js GetRoadIncomeByType
const FOREST_GOLD = { 1: 1, 2: 2, 3: 4, 4: 6, 5: 7, 6: 8 };                 // lumber_wood.js GetForestIncome
const FISH = [[TF.FISH_S, 1], [TF.FISH, 2], [TF.FISH_B, 4]];                // fish.js GetFishIncome
const MINE_WEIGHT = { iron_mine: 1, premium_iron_mine: 3, rockyiron: 2 };
const FOUNDRY_MULT = { foundry: 1, foundry_big: 3 };                         // foundry_eco: rates.ecoFoundry
const TREE_GOLD = ['palms', 'palms2', 'winter_tree', 'gem_tree', 'sekvoja', 'tree_of_life_1', 'sakura', 'bambus', 'bambus_small', 'mangrove'];
const FLORA = /^flora_[1-6]$/;
const OTHER_GOLD = ['lighthouse', 'guardian_statue_1', 'cytrium_purifier', 'farm_pumpkin'];
const PAVED_GOLD = ['bio_dom_big', 'bio_dom_cytrium', 'light_monument'];
const SOLAR = ['golden_solar', 'solar_big', 'solarpanels'];
const CLEAN_DEEP = ['mangrove', 'water_generator', 'water_generator_2', 'golden_solar'];
const NON_STORAGE_SHIPYARDS = ['shipyard_small', 'shipyard_heavy', 'shipyard_market', 'shipyard_cytrium'];

const add = (o, k, v) => { if (v) o[k] = (o[k] || 0) + v; };

/**
 * ctx: { plan, key(i) -> game key or null, connected (Uint8Array or null), fieldsOf(i) -> farm fields,
 *        settlement(i), rates (or null for base) }
 * Returns { cell: Map(i -> income), parts: { gold: [[label, v]], food: [...] }, income, goldBeforeMult }.
 */
export function gameIncome(ctx) {
  const R = ctx.rates || RATES_BASE;
  const { plan, key, connected } = ctx;
  const { w, h, terrain, pave } = plan;
  const n = w * h;
  const forest = plan.forest || [], town = plan.town || [], tf = plan.tflag || [];
  const landmark = plan.landmark || []; // landmark tiles aren't open water (the harbor has its own road)
  const conn = (i) => !connected || !!connected[i];
  const xy = (i) => [i % w, (i / w) | 0];
  const near4 = (i, pred) => { const [x, y] = xy(i); return N4.some(([dx, dy]) => { const X = x + dx, Y = y + dy; return X >= 0 && Y >= 0 && X < w && Y < h && pred(Y * w + X); }); };
  const square = (i, r, fn) => { const [cx, cy] = xy(i);
    for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) fn(y * w + x); };
  const count = (i, r, pred) => { let k = 0; square(i, r, (j) => { if (pred(j)) k++; }); return k; };
  const B = (k) => R.b[k] || {};
  const paveMult = (i, k) => (pave[i] && B(k).pave ? 0.01 * B(k).pave : 0);

  const cell = new Map();                       // i -> { gold, food, … } for the Inspect panel
  const put = (i, res, v) => { if (!v) return; let c = cell.get(i); if (!c) cell.set(i, c = {}); add(c, res, v); };
  const sum = {};                                // resource totals (gold split below)
  const gold = {};                               // gold by source
  const keys = new Array(n);
  const counts = {};
  for (let i = 0; i < n; i++) { const k = key(i); keys[i] = k; if (k && conn(i)) counts[k] = (counts[k] || 0) + 1; }
  const isForest = (j) => !!(forest[j] || terrain[j] === 'forest');

  // Mines feeding foundries: each mine is shared by at most `mineCap` foundries (first come, top-left first).
  const mineUses = new Uint8Array(n);
  // Oil rigs boosted by tankers: each rig by one tanker.
  const rigUsed = new Uint8Array(n);
  const foundryAt = (j) => conn(j) && (keys[j] === 'foundry' || keys[j] === 'foundry_big' || keys[j] === 'foundry_eco');
  let anyFoundry = false; for (let i = 0; i < n; i++) if (foundryAt(i)) { anyFoundry = true; break; }

  let goldMine = 0, riftUranium = 0;
  for (let i = 0; i < n; i++) {
    // Map tiles: forests, towns, deep water, roads.
    const f = forest[i] || (terrain[i] === 'forest' ? 1 : 0);
    if (f) { const g = (FOREST_GOLD[f] ?? f) + R.forestBonus; add(gold, 'Forest tiles', g); }
    if (town[i]) {
      const T = R.town;
      let g = (70 + townGold(town[i], terrain[i] === 'mainsettlement', T)) * (terrain[i] === 'megacity' ? T.mega || 5 : 1);
      g += tf[i] & TF.ECO2 ? T.eco2 || 800 : tf[i] & TF.ECO ? T.eco || 500 : 0;
      if (near4(i, ctx.water)) g *= T.water || 1;
      add(gold, 'Towns', Math.round(g * T.mult));
    }
    const k = keys[i];
    if (tf[i] & TF.DEEP && !landmark[i]) {
      const clean = !k ? !(tf[i] & TF.SHIP) && terrain[i] !== 'wateroil' : CLEAN_DEEP.includes(k) || (R.shipsSweep && ['ship_big', 'tanker'].includes(k));
      if (clean || (R.shipsSweep && (tf[i] & TF.SHIP))) add(gold, 'Ocean sweep', R.oceanSweep);
    }
    if (tf[i] & TF.SHIP) { const v = fishFor(i, false); add(sum, 'food', v); }
    if (!k) continue;
    const t = ROAD_TYPE[k];
    if (t) { add(gold, 'Roads', ROAD_GOLD[t] || 0); continue; }   // type 7 is capped at 5,000 tiles below

    // Gold buildings and trees (counted whether connected or not).
    const b = B(k);
    if (k === 'super_factory' || k === 'super_factory_2') {
      const m = k === 'super_factory' ? 1 : 2;
      const v = m * (R.superFactory + (pave[i] && b.pave ? Math.round(b.pave * 0.01 * R.superFactory) : 0));
      add(gold, 'Other buildings', v); put(i, 'gold', v);
    } else if (SOLAR.includes(k)) { add(gold, 'Solar', b.gold_income); put(i, 'gold', b.gold_income); }
    else if (TREE_GOLD.includes(k) || FLORA.test(k)) {
      const g = FLORA.test(k) ? B('flora_1').gold_income : k === 'palms2' ? B('palms').gold_income : b.gold_income;
      add(gold, 'Trees', g); put(i, 'gold', g);
      if (k === 'palms' || k === 'palms2') { add(sum, 'food', B('palms').food_income); put(i, 'food', B('palms').food_income); }
    } else if (OTHER_GOLD.includes(k)) { add(gold, 'Other buildings', b.gold_income); put(i, 'gold', b.gold_income); }
    else if (PAVED_GOLD.includes(k)) {
      const v = (b.gold_income || 0) + (pave[i] && b.pave ? Math.round(b.pave * 0.01 * (b.gold_income || 0)) : 0);
      add(gold, 'Other buildings', v); put(i, 'gold', v);
      if (b.food_income) { add(sum, 'food', b.food_income); put(i, 'food', b.food_income); }
    } else if (k === 'bio_dom') {
      const v = pave[i] && b.pave ? Math.round((1 + b.pave * 0.01) * b.food_income) : b.food_income;
      add(sum, 'food', v); put(i, 'food', v);
    }
    if (!conn(i)) continue;

    // Connected production.
    const pm = paveMult(i, k);
    switch (k) {
      case 'ship_big': { const v = fishFor(i, true); add(sum, 'food', v); put(i, 'food', v); break; }
      case 'drones_rocks_lumber': {
        const l = Math.round(R.lumberCut * R.droneLumber * 3 * (1 + pm)); add(sum, 'lumber', l); put(i, 'lumber', l);
        const s = Math.round((250 + R.stoneAdd) * stoneBoost(i) * (1 + pm)); add(sum, 'stone', s); put(i, 'stone', s); break;
      }
      case 'lumber_mill_drone': { const l = Math.round(R.lumberCut * R.droneLumber * (1 + pm)); add(sum, 'lumber', l); put(i, 'lumber', l); break; }
      case 'saw_mill': case 'heavy_lumber_mill': case 'premium_lumber_mill': {
        const r = k === 'saw_mill' ? B('saw_mill').draw_radius_rect || 1 : B('heavy_lumber_mill').draw_radius_rect || 3;
        const m = k === 'saw_mill' ? 1 : k === 'heavy_lumber_mill' ? 2 : R.premiumMill;
        const v = R.lumberCut * m * count(i, r, isForest); add(sum, 'lumber', v); put(i, 'lumber', v); break;
      }
      case 'rock_mine': case 'rock_mine2': case 'rockyiron': case 'rock_water_mine': {
        const base = { rock_mine: 10, rock_mine2: 25, rockyiron: 30, rock_water_mine: 50 + R.seaStoneAdd }[k];
        const v = (base + R.stoneAdd) * stoneBoost(i); add(sum, 'stone', v); put(i, 'stone', v);
        if (k === 'rockyiron') { add(gold, 'Hybrid mines', b.gold_income); put(i, 'gold', b.gold_income); }
        break;
      }
      case 'foundry': case 'foundry_big': case 'foundry_eco': {
        let m = 0;
        square(i, R.foundryRange, (j) => {
          const wgt = MINE_WEIGHT[keys[j]]; if (!wgt || !conn(j) || mineUses[j] >= R.mineCap) return;
          mineUses[j]++; m += wgt;
        });
        const v = R.steelPerMine * m * (k === 'foundry_eco' ? R.ecoFoundry : FOUNDRY_MULT[k]);
        add(sum, 'steel', v); put(i, 'steel', v); break;
      }
      case 'shipyard_heavy': case 'shipyard_market':
        if (near4(i, ctx.settlement)) { add(gold, 'Shipyards by a town', R.shipyardNearTown[k]); put(i, 'gold', R.shipyardNearTown[k]); }
        break;
      case 'chip_factory': case 'chip_factory_big': {
        if (!(R.chipAnywhere || (anyFoundry && count(i, R.chipFoundryRange, foundryAt)))) break;
        const base = Math.round((b.chip_production || 0) * R.chipMult * (k === 'chip_factory_big' ? R.chipBigMult : 1));
        const v = base + (pave[i] && b.pave ? Math.round(base * 0.01 * b.pave) : 0);
        add(sum, 'chips', v); put(i, 'chips', v);
        if (k === 'chip_factory_big' && b.gold_income) { add(gold, 'Chip factories', b.gold_income); put(i, 'gold', b.gold_income); }
        break;
      }
      case 'chip_scrap_factory':
        if (terrain[i] === 'copperfield' || near4(i, (j) => terrain[j] === 'copperfield')) {
          const v = Math.round((b.chip_production || 0) * R.chipMult); add(sum, 'chips', v); put(i, 'chips', v);
          add(gold, 'Chip factories', b.gold_income); put(i, 'gold', b.gold_income);
        }
        break;
      case 'chip_factory_red': {
        const red = (b.red_chips_production || 0) + (pave[i] && b.pave ? Math.round((b.red_chips_production || 0) * 0.01 * b.pave) : 0);
        add(sum, 'red_chips', red); add(sum, 'steel', b.steel_production); put(i, 'steel', b.steel_production); break;
      }
      case 'golden_mine_premium_3': case 'golden_titan_complex':
        add(sum, 'chips', B('golden_mine_premium_3').chip_production); add(sum, 'steel', B('golden_mine_premium_3').steel_production);
        put(i, 'chips', B('golden_mine_premium_3').chip_production); put(i, 'steel', B('golden_mine_premium_3').steel_production);
        break;
      case 'oil_rig_ground': { const v = R.groundOil + (pave[i] && b.pave ? Math.round(R.groundOil * 0.01 * b.pave) : 0); add(sum, 'oil', v); put(i, 'oil', v); break; }
      case 'rift_miner': add(sum, 'oil', R.riftOil); put(i, 'oil', R.riftOil); break;
      case 'oil_rig': add(sum, 'oil', R.waterOil); put(i, 'oil', R.waterOil); break;
      case 'tanker': {
        let k2 = 0; square(i, R.tankerRadius, (j) => { if (keys[j] === 'oil_rig' && !rigUsed[j]) { rigUsed[j] = 1; k2++; } });
        add(sum, 'oil', k2 * R.waterOil); put(i, 'oil', k2 * R.waterOil); break;
      }
      case 'uranium_factory_1': case 'uranium_factory_2': {
        const v = (b.ub_income || 0) + (pave[i] && b.pave ? b.pave : 0); add(sum, 'uranium', v); put(i, 'uranium', v); break;
      }
      case 'titan_factory': case 'titan_factory_gem': case 'titan_factory_rift': {
        const v = (b.titanium_income || 0) + (pave[i] && b.pave && k !== 'titan_factory_rift' ? b.pave : 0); add(sum, 'titanium', v); put(i, 'titanium', v); break;
      }
      case 'rift_mine_uranium': riftUranium += b.gold_income || 0; put(i, 'gold', b.gold_income); break;
      case 'rift_big_storage': add(gold, 'Rift storages', b.gold_income); put(i, 'gold', b.gold_income); break;
      case 'river_cytrium': add(gold, 'Trees', b.gold_income); put(i, 'gold', b.gold_income); break;
      case 'river_trees': add(gold, 'Trees', R.riverTrees); put(i, 'gold', R.riverTrees); break;
    }
    if (b.ub_drain) add(sum, 'uraniumDrain', b.ub_drain);
    if (R.goldMine[k]) {
      const v = (1 + (k === 'golden_mine' ? 0 : pm)) * R.goldMine[k];
      goldMine += v; put(i, 'gold', Math.round(v));
    }
  }
  if (goldMine) add(gold, 'Gold mines', Math.round(goldMine));
  if (riftUranium) add(gold, 'Rift uranium diggers', Math.min(riftUranium, R.riftUraniumCap * (B('rift_mine_uranium').gold_income || 0)));
  // Titanium roads (type 7) pay only for the first 5,000 tiles.
  let t7 = 0; for (let i = 0; i < n; i++) if (ROAD_TYPE[keys[i]] === 7) t7++;
  if (t7 > 5000) add(gold, 'Roads', -(t7 - 5000) * ROAD_GOLD[7]);
  // Farm fields.
  for (let i = 0; i < n; i++) {
    const k = keys[i]; if (!k || !conn(i)) continue;
    const per = k === 'farm' ? R.field : k === 'farm_big' || k === 'farm_pumpkin' ? R.field2 : 0;
    if (per) { const v = ctx.fieldsOf(i) * per; add(sum, 'food', v); put(i, 'food', v); }
  }
  // Cytrium shipyards: 25,000 each under 50, else by how many shipyards there are (ships.js).
  if (counts.shipyard_cytrium) {
    const all = NON_STORAGE_SHIPYARDS.reduce((s, k) => s + (counts[k] || 0), 0);
    const per = counts.shipyard_cytrium < 50 || all <= 400 ? 25000 : all <= 1000 ? 6000 : all <= 3000 ? 1000 : 0;
    add(gold, 'Cytrium shipyards', counts.shipyard_cytrium * per);
  }
  // Sakura: +0.2% of town gold each, up to 200%.
  if (counts.sakura && gold.Towns) add(gold, 'Sakura (town bonus)', Math.round(gold.Towns * Math.min(R.sakura.max, counts.sakura * R.sakura.pct) * 0.01));

  const A = R.account;
  const parts = { gold: Object.entries(gold).sort((a, b) => b[1] - a[1]), food: [] };
  let g = Object.values(gold).reduce((s, v) => s + v, 0);
  if (A) { for (const [k, v] of A.gold) g += v; for (const [, v] of A.food) add(sum, 'food', v); }
  if (A?.goldMult && A.goldMult !== 1) g *= A.goldMult;
  const income = { ...sum, gold: Math.round(g) };
  delete income.uraniumDrain;
  return { cell, parts, income, uraniumDrain: sum.uraniumDrain || 0, account: A };

  function stoneBoost(i) {
    let five = false; square(i, 2, (j) => { if (keys[j] === 'rock_mine_boost_2') five = true; });
    if (five) return 5;
    return near4(i, (j) => keys[j] === 'rock_mine_boost') ? 3 : 1;
  }
  function fishFor(i, big) {
    const r = big ? (B('ship_big').draw_radius_rect || 1) : R.fishingRange;
    if (big) { let other = false; square(i, 1, (j) => { if (j !== i && keys[j] === 'ship_big') other = true; }); if (other) return 0; }
    let p = 0;
    square(i, r, (j) => { for (const [bit, v] of FISH) if (tf[j] & bit) { p += v; return; } if (big && (tf[j] & TF.FISH_H)) p += 10; });
    if (big) p *= 2;
    if (counts.lighthouse) {
      const [x, y] = xy(i); let lit = false;
      square(i, R.lighthouseRadius, (j) => { if (keys[j] === 'lighthouse') { const [a, c] = xy(j); if ((a - x) ** 2 + (c - y) ** 2 <= R.lighthouseRadius ** 2) lit = true; } });
      if (lit) p = Math.round(p * 1.4);
    }
    return p;
  }
}

// towns.js GetTownIncomeByLevel (GetTownIncome adds 70 and the mega / eco / water bonuses).
export function townGold(L, main, u) {
  let g = 10 * L + (main ? 50 : 0);
  const steps = [[3, 5], [5, 10], [8, 10], [10, 20], [12, 10], [15, 30], [17, 15], [20, 35], [22, 20], [25, 30], [30, 30], [40, 50], [50, 60],
    [60, 70], [70, 80], [80, 90], [90, 100], [100, 200], [110, 120], [120, 130], [130, 140], [140, 150], [150, 300], [160, 150], [170, 150],
    [180, 150], [190, 150], [200, 500], [210, 175], [220, 175], [230, 175], [240, 175], [250, 600]];
  for (const [l, v] of steps) if (L >= l) g += v;
  if (L >= 30) g += u.u450 || 0;
  if (L >= 40) g += u.u447 || 0;
  if (L >= 100) g += (u.u593 || 0) + (u.u741 || 0);
  return g;
}

// pollution_clear_purifier.js GetPolutionPerc: the gold multiplier from pollution and power.
export function pollutionGoldMult(pollution, power, base) {
  const p = Math.max(0, pollution);
  const tiers = [[0, 0, 0.95], [50, -50, 0.9], [100, -100, 0.85], [200, -200, 0.8], [500, -400, 0.75], [750, -600, 0.7],
    [1000, -1000, 0.65], [1500, -1500, 0.6], [2000, -2000, 0.55], [3000, -2500, 0.5], [5000, -3500, 0.4]];
  let m = 0;
  for (const [dp, dw, v] of tiers) if (p > base + dp || power < dw) m = v;
  if (pollution <= 0 && !m) m = 1.1;
  return m || 1;
}
