// Builds an "account profile" for the planner: the building values YOUR upgrades produce, as overrides
// on top of the base game data. Import it in the app (Menu > My account values) to get totals that
// match your game.
//
// Input (from reading your logged-in game with tools/game-export/export.mjs account, see tools/game-export/README.md):
//   tools/game-export/output/account/eff_tables.json   BUILDINGS (+ SUPER_FACTORY_INCOME) with upgrades applied
//   tools/game-export/output/account/eff_getters.json  production / storage / radius getters with upgrades applied
//   tools/game-export/output/account/eff_roads.json, eff_forests.json
//   tools/game-export/output/account/player.json       upgrade levels and town level (identifiers already stripped)
// plus the base raw data in tools/game-export/output/base/raw/ (levels.json, meta.json, tables.json for the non-building tables).
//
// Output: tools/game-export/output/account/profile.json (private: keep it out of git; it holds no names, emails or ids).
// usage: node tools/game-export/build/build_profile.mjs [accountDir=tools/game-export/output/account] [baseRawDir=tools/game-export/output/base/raw]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRecords } from './build_catalog.mjs';
import { buildRates } from './rates.mjs';

const acc = process.argv[2] || 'tools/game-export/output/account';
const baseRaw = process.argv[3] || 'tools/game-export/output/base/raw';
const here = path.dirname(fileURLToPath(import.meta.url));
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// 1. Assemble a raw folder for the account in the same shape as the base extraction, then normalize it.
const rawDir = path.join(acc, 'raw'), gameDir = path.join(acc, 'game');
fs.mkdirSync(rawDir, { recursive: true });
const eff = J(path.join(acc, 'eff_tables.json'));
// Upgrades change a building's live electricity / polution; base_* keep the original. Use the live values.
const effBuildings = eff.BUILDINGS.map((b) => ({ ...b, base_electricity: b.electricity ?? b.base_electricity, base_polution: b.polution ?? b.base_polution }));
const tables = { ...J(path.join(baseRaw, 'tables.json')), BUILDINGS: effBuildings, SUPER_FACTORY_INCOME: eff.SUPER_FACTORY_INCOME };
fs.writeFileSync(path.join(rawDir, 'tables.json'), JSON.stringify(tables));
fs.copyFileSync(path.join(baseRaw, 'levels.json'), path.join(rawDir, 'levels.json'));
fs.copyFileSync(path.join(acc, 'eff_getters.json'), path.join(rawDir, 'getters.json'));
fs.copyFileSync(path.join(acc, 'eff_roads.json'), path.join(rawDir, 'roads.json'));
fs.copyFileSync(path.join(acc, 'eff_forests.json'), path.join(rawDir, 'forests.json'));
if (fs.existsSync(path.join(baseRaw, 'meta.json'))) fs.copyFileSync(path.join(baseRaw, 'meta.json'), path.join(rawDir, 'meta.json'));
execFileSync(process.execPath, [path.join(here, 'normalize.mjs'), rawDir, gameDir], { stdio: 'inherit' });

// 2. Planner records for base vs account, and keep only what differs.
const base = new Map(buildRecords('data/game').records.map((r) => [r.id, r]));
const mine = buildRecords(gameDir).records;
const FIELDS = ['cost', 'power', 'poll', 'income', 'uranium', 'radius', 'pave', 'storage', 'fieldFood', 'waterWithin', 'road'];
const buildings = {};
for (const r of mine) {
  const b = base.get(r.id); if (!b) continue;
  const o = {};
  for (const f of FIELDS) if (r[f] !== undefined && JSON.stringify(r[f]) !== JSON.stringify(b[f])) o[f] = r[f];
  if (Object.keys(o).length) buildings[r.id] = o;
}

// Pollution that depends on the account rather than the map (hrac_income_stats.js, end of the income pass),
// plus the upgrade factors js/analyze.js needs for the map terms (towns, farm fields, Trees of Life).
function accountPollution(h, owned) {
  const upgrades = J('data/game/upgrades.json').data;
  const val = (id) => (owned.get(id) || 0) * (upgrades.find((u) => u.id === id)?.value || 0); // GetPlayerUpgradeValue
  const st = h.stats || {};
  const removeWaterOil = J(path.join(baseRaw, 'tables.json')).BUILDINGS.find((b) => b.grid_key === 'remove_water_oil_notsaved')?.polution ?? -45;
  const expand = J(path.join(baseRaw, 'tables.json')).EXPAND_RULES || [];
  const parts = [
    ['Base pollution', 100000 + 5],                                              // BASE_POLLUTION + BASE_POLLUTION_start
    ['Map expansions', expand.filter((e) => h.map_size >= e.map_size).reduce((s, e) => s + e.pollution, 0)],
    ['Pollution Purifier upgrades', -(val(464) + val(465) + val(585))],
    ['Nuked experiments', ((st.number_of_experiements_nuked || 0) - (st.number_of_experiements_cleared || 0)) * 500],
    ['Rockets sent', -(h.rocket_types_sent?.[1] || 0) * 1000],
    ['Anti-pollution (offers, rewards)', -(h.anti_pollution || 0) - (h.bonus_pollution || 0)],
    ['Cleared broken power lines', -(st.cleared_broken_power || 0) * 20],
    ['Uranium barrels cleared', -(st.uranium_barrels_polution_bonus || 0) - (st.special_uranium_cleared || 0)
      - (st.water_barrels_cleared || 0) * 20 - (st.uran_lakes_cleared || 0) * 100],
    ['Ground oil removed / added', ((st.new_ground_oil || 0) - (st.ground_oil_removal || 0)) * 5],
    ['Sea oil removed / added', ((st.removed_water_oils || 0) - (st.created_water_oils || 0)) * removeWaterOil],
  ];
  // Thanksgiving (6) / Rabbits (10): each event field cleans by upgrade 200's value while the event runs.
  if ([6, 10].includes(h.event_last_event_type) && h.event_tracking_data_2) {
    parts.push(['Event fields (until the event ends)', -h.event_tracking_data_2 * val(200)]);
  }
  const kept = parts.filter(([, v]) => v);
  return {
    account: kept.reduce((s, [, v]) => s + v, 0),
    parts: kept,
    townFactor: (1 - 0.01 * val(66)) * (1 - 0.01 * val(285)) * (1 - 0.01 * val(555)), // Town Cleaner upgrades
    fieldBonus: owned.get(200) ? val(200) : 0,                                     // Stop Burping, Cows
    forestBonusPct: Math.min(16, h.buildings?.tree_of_life_1 || 0),                // Trees of Life, MAX_TREES_OF_LIFE
    gameTotal: h.real_polution,                                                    // what the game showed, for comparison
  };
}

// Power that depends on the account (hrac_income_stats.js / electricity.js), plus the Town Power Generator
// factors js/analyze.js needs for towns.
function accountPower(h, owned) {
  const upgrades = J('data/game/upgrades.json').data;
  const val = (id) => (owned.get(id) || 0) * (upgrades.find((u) => u.id === id)?.value || 0);
  const parts = [
    ['Power upgrades', val(100) + val(132) + val(166) + val(487)],                 // GetPowerFromUpgrades
    ['Extra power (offers, rewards)', h.extra_electricity || 0],
    ['Level power drain', -(h.electricity_perma_drain || 0)],
  ].filter(([, v]) => v);
  return {
    account: parts.reduce((s, [, v]) => s + v, 0),
    parts,
    townFactor: (1 - 0.01 * val(67)) * (1 - 0.01 * val(140)) * (1 - 0.01 * val(455)),
    townFreeBelow: val(454),
    gameNet: h.electricity,                                                       // what the game showed, for comparison
  };
}

// Tile Swapper range (the game's own GetTileSwapRange: TileSwapRange + Distant Swapping levels) and whether
// Infinite Swapping (295) is owned. The Swap tab starts at this range.
function swapInfo(owned) {
  const g = J(path.join(acc, 'eff_getters.json'))['GetTileSwapRange()'];
  const upgrades = J('data/game/upgrades.json').data;
  const val = (id) => (owned.get(id) || 0) * (upgrades.find((u) => u.id === id)?.value || 0);
  const range = Number.isFinite(g) ? g : J('data/game/constants.json').data.TileSwapRange + val(293) + val(369);
  return { range, infinite: (owned.get(295) || 0) > 0 };
}

// The last event the account played (the game's hrac.event_last_event_type; the app's Event tab opens on it)
// and the numbers the Event Ship tool needs (event_fishing.js):
//   slots  = GetMaxEventShips() without the +3 of the last 4 days: 12 + 1 per 5,000 restored water and
//            river tiles + Event Ship slot upgrades (94, 96, 404)
//   income = (ship catch + flat + Self-Replicating Fish 397) x (1 + Eventium Bonus 95 %) x (1 + 97 %)
//            (GetXmasFishingIncome; Replicators add on top, not counted here)
function eventInfo(h, owned) {
  const upgrades = J('data/game/upgrades.json').data;
  const val = (id) => (owned.get(id) || 0) * (upgrades.find((u) => u.id === id)?.value || 0);
  const st = h.stats || {}, b = h.buildings || {}, s = h.storage || {};
  return {
    last: h.event_last_event_type || 0,
    lastName: h.event_lb_value_is_from_event || null,
    lastTime: h.event_last_event_time || null,
    ships: {
      slots: 12 + Math.floor(((st.water_tiles || 0) + (st.river_tiles || 0)) / 5000) + val(94) + val(96) + val(404),
      waterTiles: (st.water_tiles || 0) + (st.river_tiles || 0),
      owned: { event_ship: (b.event_ship || 0) + (s.event_ship || 0), ship_pink: (b.ship_pink || 0) + (s.ship_pink || 0) },
      flat: (h.event_extra_flat_income || 0) + val(397),
      mult: (1 + 0.01 * val(95)) * (1 + 0.01 * val(97)),
      catch: h.event_fish_income || 0,          // what the game showed, for comparison
      total: h.event_item_income_complete || 0,
    },
  };
}

// 3. Planner upgrade toggles. Effects already in the numbers above are "baked" and the toggles are ignored,
//    so they can't be counted twice. The others come from what you own.
const player = J(path.join(acc, 'player.json'));
const owned = new Map(player.upgrade_levels);
// Upgrades js/analyze.js checks by id: road exemptions (ROAD_FREE_UPGRADES), Advanced Infrastructure (51),
// Faster Iron Mines (36), Filter Arrays without a town (300).
const CHECKED = [25, 28, 52, 105, 149, 164, 212, 241, 358, 407, 428, 449, 468, 542, 51, 36, 300];
const profile = {
  kind: 'post-apo-planner-profile', version: 1,
  note: 'Building values with your game upgrades applied. Personal; contains no account identifiers.',
  app_version: J(path.join(baseRaw, 'meta.json')).app_version,
  extracted: fs.statSync(path.join(acc, 'eff_tables.json')).mtime.toISOString().slice(0, 10),
  level: player.level,
  upgrades: {
    advSaw: owned.has(12), roadless: owned.has(28),
    owned: Object.fromEntries(CHECKED.filter((id) => owned.get(id) > 0).map((id) => [id, true])),
  },
  baked: ['bigFarms', 'farmImplements', 'farmWatering'],
  swap: swapInfo(owned),
  pollution: accountPollution(player.player, owned),
  power: accountPower(player.player, owned),
  event: eventInfo(player.player, owned),
  rates: buildRates(gameDir, owned, { ...player.player, level: player.level }, {
    forestIncomeBonus: eff.FOREST_INCOME_BONUS || 0,
    radius: Object.fromEntries(eff.BUILDINGS.filter((b) => b.draw_radius_rect).map((b) => [b.grid_key, b.draw_radius_rect])),
    expandRules: J(path.join(baseRaw, 'tables.json')).EXPAND_RULES || [],
  }),
  buildings,
};
fs.writeFileSync(path.join(acc, 'profile.json'), JSON.stringify(profile, null, 1));
console.log(`profile: level ${profile.level}, ${Object.keys(buildings).length} buildings with upgraded values -> ${path.join(acc, 'profile.json')}`);
for (const [id, o] of Object.entries(buildings).slice(0, 12)) console.log(' ', id, JSON.stringify(o));
