# Findings: matching the planner to the game

Reference notes from reverse-engineering how Post Apo Tycoon 1.0.67 computes power, pollution and income,
and how the planner now mirrors it. Game source references are files in the split bundle (`tools/game-export/output/base/src/`,
git-ignored; see [README.md](README.md) for how to get it).

## Where things stand (Nov 26 snapshot, map and account read at the same moment)

| Number | Planner | Game | Gap |
|---|---|---|---|
| Power net | +51,663 | +51,663 | exact |
| Pollution | −238,065 | −238,893 | 0.35% (likely Eco City 2.0 towns, not in that export) |
| Gold (with the zero-pollution ×1.1) | 3,367,879 | 3,359,948 | +0.24% (ocean sweep counts ~1,500 tiles more) |
| Food | 488,306 | 497,873 | −1.9% (Halloween pumpkin fields, not modelled) |
| Lumber, stone, chips, oil, uranium | — | — | exact |
| Steel | 252,610 | 252,050 | +0.2% (mine-sharing order, see below) |

Check again after a fresh export: `node tools/game-export/export.mjs account` (it ends with the planner-vs-game totals; `build/check_totals.mjs` alone re-runs them).

## Getting data out of the game: emulator only

- The game is a JS bundle in a WebView inside a Flutter app. All data is read through WebView DevTools.
- **A real phone does not work** (tested: the WebView doesn't show in `chrome://inspect`). The game WebView
  is `flutter_multiple_webview_plugin` (obfuscated package `a5` in `classes3.dex`). `a5/d.c` reads a
  `debuggingEnabled` launch argument and `a5/b.run` passes it to `WebView.setWebContentsDebuggingEnabled`.
  The value comes from the Dart code (AOT, `libapp.so`) and is off in release. Only the emulator's debuggable
  system image exposes the WebView.
- Not worth pursuing: calling the game server with the session token (account risk, likely against terms);
  the local save (`localStorage` `hrac` / `gridData`) is only reachable through the same DevTools.
- After each export (`export.mjs account` builds the profile), in the app load the profile
  (Menu → My account values) **and re-import the map** (Menu → Import game map). Older imported plans lack the
  forest / town / tile-flag layers and undercount everything.
- The export (`queries/grid.json`) keeps every tile flag. Earlier exports kept only a list of flags and dropped, among others,
  `oil` (sea oil without a rig), `water_rocks_gem`, `ship` and the `*_plus` boost counters.

## Plan data (js/app.js encode/decode, js/gamemap.js import)

| Layer | Saved as | Meaning |
|---|---|---|
| `terrain`, `bld`, `pave`, `rail` | `t`, `b`, `p`, `x` | as before |
| `forest` | `f: [[i, level]]` | the game's `forest` flag, level 1–6 (skipped under `uranium_cloud`). Painted Forest = level 1 |
| `town` | `tl: [[i, level]]` | the game's `mesto` (town level) |
| `tflag` | `tf: [[i, bits]]` | bits in `js/income.js` `TF`: 1 deep water, 2 Eco City, 4 Eco City 2.0, 8/16/32/64 fish small/normal/big/huge, 128 fishing boat |

Painting terrain clears `forest`, `town` and `tflag` on that tile. Fishing boats (`building_type: 'ship'`, no
`ship` flag) are spawned by shipyards, so they're a flag, not a building.

## Account profile (build/build_profile.mjs → output/account/profile.json, private)

- `buildings`: per-building values that differ from base (upgrades applied).
- `pollution`: `account` (off-map total), `parts`, `townFactor`, `fieldBonus`, `forestBonusPct`, `gameTotal`.
- `power`: `account`, `parts`, `townFactor`, `townFreeBelow`, `gameNet`.
- `rates`: everything `js/income.js` needs (`tools/game-export/build/rates.mjs`), incl. upgraded gathering radii taken from
  `eff_tables.json` (`normalize.mjs` drops `draw_radius_rect`). Base game rates: `js/rates_base.js`
  (`node tools/game-export/build/build_rates.mjs`).
- Upgrade value rule (`upgrades.js GetPlayerUpgradeValue`): level × value, or the default when not owned.
  `GetUpgradePercValue(id)` = 1 + 0.01 × that.

## Pollution (hrac_income_stats.js; planner: js/analyze.js)

Map terms:
- Buildings: their `polution`. Cleaners on pavement add the pavement % (Super Air Purifier, Massive Air Cleaner
  50%, Underground Purifier, Filter Array).
- Roads by type (`road_streets.js GetRoadPollutionByType`), not on town tiles or shipyards.
- Forest tiles: −level each. Deep water: −2 per tile (`ships.js DEEP_WATER_POLLUTION`), including under oil, gem
  rocks, wrecks.
- Towns past level 20: `30 + (L−20)×10`, plus `(1+L−116)×10` from level 116; × Town Cleaner upgrades
  (66, 285, 555); ×1.5 mega city; ×0.75 Eco City; ×0.65 Eco City 2.0 (`pollution_clear_purifier.js`).
- Farm fields × upgrade 200 (Stop Burping, Cows).
- Massive Air Cleaner: −300 on a Thermal Spot, −180 elsewhere. Filter Array: 0 unless touching a town or
  village (4 sides), or upgrade 300.

Account terms (profile): base +100,005, map expansions (`EXPAND_RULES`), purifier upgrades 464/465/585,
nukes, rockets, anti-pollution, cleared broken power ×20, uranium barrels, ground/sea oil, event fields
(Thanksgiving / Rabbits × upgrade 200, only while the event runs), Trees of Life %.

## Power (planner: js/analyze.js)

- Building electricity; pavement adds its % to any producer unless the pavement boosts pollution.
- Towns past level 20 use `(30 + (L−20)×30)` × 1.5 mega × Town Power Generator upgrades (67, 140, 455);
  none below upgrade 454's level (`electricity.js`). Main town at level 45 counts as mega.
- Account: power upgrades (100, 132, 166, 487) + `extra_electricity` − level drain.

## Income (js/income.js, ported from CalculateBlock and the end of the income pass)

Connection: road-needing buildings produce only when connected; road-free ones always do (the game's
`ignores_connection`). With that rule the planner matched the game's `is_connected` on every building.

Gold, by source:
- Towns: `((70 + GetTownIncomeByLevel) × mega 5 + Eco 500/800) × (by water or river: upgrade 521 %)`
  × upgrade 3 %. Sakura: +0.2% of town gold each, max 200%.
- Gold mines: per connected mine × getter, × (1 + pavement %) except the basic mine.
- Forest tiles: 1/2/4/6/7/8 by level (+`FOREST_INCOME_BONUS`). Trees and river trees (upgrade 113),
  Citrhodium Cleaners.
- Ocean sweep: clean deep tiles × (upgrades 137 + 150 + 333). Clean = no building/oil/road/boat, or a mangrove,
  sea generator or golden solar.
- Roads by type (1, 2, 3, 5, 5, 10, 20); titanium roads only for the first 5,000.
- Other buildings: super factory, bio domes, monuments, lighthouse, guardian, cytrium purifier, pumpkin farm
  (paved ones + %). Solar. Shipyards by a town. Chip factory gold. Rift storages. Hybrid mines.
- Cytrium shipyards: 25,000 each under 50 (else 6,000 / 1,000 by shipyard count).
- Account: artifacts, gold per upgrade level (upgrades 273+274+275+326), upgrade 390, dissolved towns,
  event fields, Sea to Land (791).
- Then × the pollution/power multiplier (`GetPolutionPerc`): ×1.1 at pollution ≤ 0, penalties above the base
  pollution (100,000 + expansions − level reductions) or below 0 power. **Gold only.**

Resources:
- Food: farm fields × getters, fishing boats (fish tiles in range: 1/2/4, huge 10 for big ships; big ships ×2,
  0 if another big ship touches; lighthouse +40%), palms, bio domes, account food upgrades and event fields.
- Lumber: forest tiles in range × upgrade 23 (Heavy ×2, Premium ×7 over the Heavy Mill's radius); drones.
- Stone: base 10/25/30/50 + upgrade 22 (sea +496 +609), ×3 next to a Stone Conveyor, ×5 within 2 of a Mega one.
- Steel: 10 × (iron 1, adv 3, hybrid 2) per connected mine within 3, ×1 / ×3 Heavy / ×8 Eco foundry. Each
  mine feeds `GetPlayerUpgradeValue(36,1)` foundries; the game remembers who claimed it (`countedBy`), so the
  order can't be reproduced exactly.
- Chips: production × upgrades 40 × 41 (Heavy × 482 %), needs a connected foundry within 8 (or upgrade 46);
  Space Age needs copper under or beside it. Complex gold mines add chips and steel.
- Oil: ground rig getter (+ pavement), rift miner getter, offshore 20, tankers +20 per rig in range (each rig once).
- Uranium: factory `ub_income` (+ pavement value). Drain shown separately.

## Known gaps

- Halloween pumpkin farm fields (grown by clicking; the planner gives pumpkin farms no fields).
- Trains / suburbs (primestie) gold and population: 0 on this account, not modelled.
- Ocean sweep: the game counts ~1,500 fewer clean tiles than the export suggests (cause unknown; block stats may
  be stale).
- Eco City 2.0: only with an export made after this work.
- Without account values: base rates plus the Settings toggles (Farming Implements, Advanced Saw); no account
  pollution, power or gold multiplier.
