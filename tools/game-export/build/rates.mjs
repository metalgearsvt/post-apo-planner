// Income "rates": every number js/income.js needs to work out production the way the game does
// (hrac_income_stats.js and the helpers it calls), resolved for one account.
//
// buildRates(gameDir, owned, player)
//   gameDir  a normalized game data folder: data/game (base values) or tools/game-export/output/account/game (your upgrades)
//   owned    Map upgrade id -> level (empty for the base game)
//   player   the account's player object (hrac), or null for the base game. Only account-wide amounts
//            that aren't on the map come from it (artifacts, upgrade gold, events…).
// Used by build_rates.mjs (base values, js/rates_base.js) and build_profile.mjs (your account).
import fs from 'node:fs';
import path from 'node:path';

const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
// Building fields income.js reads (game names).
const FIELDS = ['gold_income', 'food_income', 'chip_production', 'steel_production', 'ub_income', 'ub_drain',
  'red_chips_production', 'titanium_income', 'draw_radius_rect'];

export function buildRates(gameDir, owned = new Map(), player = null, extra = {}) {
  const buildings = J(path.join(gameDir, 'buildings.json')).data;
  const C = J(path.join(gameDir, 'constants.json')).data;
  const upgrades = J(path.join(gameDir, 'upgrades.json')).data;
  const byId = new Map(upgrades.map((u) => [u.id, u]));
  const lvl = (id) => owned.get(id) || 0;
  // upgrades.js GetPlayerUpgradeValue(id, def): level × value, or `def` when not owned.
  const val = (id, def = 0) => (lvl(id) ? lvl(id) * (byId.get(id)?.value || 0) : def);
  const perc = (id) => 1 + 0.01 * val(id);                                   // GetUpgradePercValue

  const b = {};
  for (const g of buildings) {
    const raw = g.raw || {}, o = {};
    for (const f of FIELDS) if (typeof raw[f] === 'number' && raw[f]) o[f] = raw[f];
    if (raw.pavement_bonus?.value) o.pave = raw.pavement_bonus.value;
    // Gathering radius: normalize.mjs drops draw_radius_rect, so the account's comes from its live table.
    const r = extra.radius?.[g.key]; if (r) o.draw_radius_rect = r;
    if (Object.keys(o).length) b[g.key] = o;
  }

  const h = player || {}, st = h.stats || {};
  // Upgrade levels that count for gold per upgrade (upgrades.js GetOtherPlayerTotalNonTemporaryUpgradeLevel).
  let upgradeLevels = 0;
  for (const [id, l] of owned) { const u = byId.get(id); if (u && !u.hidden && !u.temporary) upgradeLevels += l; }
  const goldPerUpgrade = val(273) + val(274) + val(275) + val(326);         // GetGoldIncomeForSingleUpgrade
  const event = [6, 10].includes(h.event_last_event_type) && h.event_tracking_data_2 ? h.event_last_event_type : 0;

  return {
    b,
    // Gold per mine (the Get…MineProduction getters, upgrades included).
    goldMine: {
      golden_mine: C.GoldenMineProduction, golden_mine_2: C.AdvancedGoldMineProduction,
      golden_mine_3: C.HeavyGoldMineProduction, golden_mine_4: C.DualGoldMineProduction,
      golden_mine_premium: C.GoldenPremiumMineProduction, golden_mine_premium_2: C.GoldenPremium2MineProduction,
      golden_mine_premium_3: C.GoldenPremium3MineProduction, golden_mine_eco: C.GoldenEcoMineProduction,
      golden_titan_eco: C.TitanGoldenEcoMineProduction, golden_titan_complex: C.TitanGoldenEcoMineProduction,
      golden_titan_dual: C.TitaniumDualGoldMineProduction,
    },
    superFactory: C.SUPER_FACTORY_INCOME ?? 5000,
    forestBonus: extra.forestIncomeBonus || 0,                                // FOREST_INCOME_BONUS
    // towns.js GetTownIncome: mega cities pay ×5 (+upgrade 339), Eco Cities +500 / +800, and towns by water
    // or a river earn upgrade 521's % more.
    town: { mult: perc(3), u450: val(450), u447: val(447), u593: val(593), u741: val(741),
      mega: Math.round(5 * (1 + val(339) * 0.01)), water: perc(521), eco: 500, eco2: 800 },
    sakura: { pct: C.SakuraPercentBonus ?? 0.2, max: 200 },
    oceanSweep: val(137) + val(150) + val(333), shipsSweep: lvl(773) > 0,
    riverTrees: val(113),
    shipyardNearTown: { shipyard_heavy: C.GoldPerHeavyShipYardNearTown, shipyard_market: C.GoldPerShipyardMarketNearTown },
    riftUraniumCap: C.MaxUraniumRifts,
    // Food
    field: C.FarmFieldFoodProduction, field2: C.AdvancedFarmFieldFoodProduction, fields658: lvl(658) > 0,
    fishingRange: val(26, 1), lighthouseRadius: C.LighthouseRadius,
    // Lumber (lumber_wood.js)
    lumberCut: val(23, 1), harvestSt: lvl(710) > 0, premiumMill: 7, droneLumber: Math.round(600 * perc(530)),
    // Stone (resource_storage.js)
    stoneAdd: val(22), seaStoneAdd: val(496) + val(609),
    // Steel / chips (iron_steel_foundry.js, copper_chip.js)
    steelPerMine: 10, mineCap: val(36, 1), ecoFoundry: 8, foundryRange: 3, chipFoundryRange: 8,
    chipAnywhere: val(46) > 0, chipMult: val(40, 1) * val(41, 1), chipBigMult: perc(482),
    // Oil (oil_benzin.js)
    groundOil: C.GroundOilRigProduction, waterOil: 20, riftOil: C.RiftMinerProduction, tankerRadius: 5 + val(56),
    // Account-wide amounts, not on the map (zero for the base game).
    account: player ? {
      gold: [
        ['Artifacts', st.gold_from_artifacts || 0],
        ['Gold per upgrade level', upgradeLevels * goldPerUpgrade],
        ['Upgrade 390', val(390)],
        ['Dissolved towns', (st.removed_towns_by_dissolve || 0) * 7500],
        ...(event && b[event === 6 ? 'farmfield_turkey' : 'farmfield_rabbits']?.gold_income
          ? [['Event fields (until the event ends)', h.event_tracking_data_2 * b[event === 6 ? 'farmfield_turkey' : 'farmfield_rabbits'].gold_income]] : []),
      ].filter(([, v]) => v),
      food: [
        ['Food upgrades', val(219) + val(695) + val(324) + val(391)],
        ...(event ? [['Event fields (until the event ends)', h.event_tracking_data_2 * (event === 6 ? C.FoodIncomePerTurkeyField : C.FoodIncomePerRabbitField)]] : []),
      ].filter(([, v]) => v),
      // Gold multipliers: Sea to Land (791) needs the right sea/land mix, taken from the game.
      goldMult: lvl(791) && h.stats ? perc(791) : 1,
      // Pollution level where the gold penalty starts (pollution_clear_purifier.js GetBasePollution).
      basePollution: basePollution(h, extra.expandRules || []),
    } : null,
  };
}

function basePollution(h, expandRules) {
  let base = 100000;
  for (const e of expandRules) if (h.map_size >= e.map_size) base += e.pollution;
  const L = h.level ?? 0;
  const minus = L >= 212 ? 105000 : L >= 82 ? 55000 : L >= 69 ? 40000 : L >= 62 ? 25000 : L >= 58 ? 10000 : 0;
  return base - minus;
}
