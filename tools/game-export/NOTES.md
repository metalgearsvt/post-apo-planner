# Notes on the game and its data

Background for the export in this folder. To run it, see [README.md](README.md). For how the game computes power,
pollution and income, and how the planner mirrors it, see [FINDINGS.md](FINDINGS.md).

## What the app is

- `studio.powerplay.tycoonwrapper` 1.0.67 is a **Flutter wrapper** around a **WebView game**.
- The APK only ships art (`assets/flutter_assets/lib/assets/webview_game/public/images/`, 444 PNGs) and sounds.
- The game code is a single JS bundle served by `https://postapo-tycoon-live.powerplay.studio/public/bundle-<hash>.js`.
  The page needs a per-player session token, so it can only be opened through the app.
- The bundle is not minified. It's ~126 source files joined with `//# sourceURL=<file>.js` markers, and identifiers are often Slovak
  (`hrac` = player, `mesto` = town, `polution`, `otocenie` = rotation, `cena` = price).

## How the planner uses it

- `tools/game-export/build/mapping.mjs`: planner id ↔ game key (`WIKI_TO_GAME`) and game tile ↔ planner terrain (`TILE_TO_TERRAIN`).
- `tools/game-export/build/build_catalog.mjs`: converts `data/game/` into planner-format records in `js/gamedata.js`. It skips
  auto-placed fields, map wrecks and duplicate variants, and derives categories, tiles, pavement bonus and road needs.
- `js/data.js`: merges field by field. The game value wins and the wiki value is a fallback. Planner-only logic (rules,
  radius kind, notes, flags) stays from `js/data_wiki.js`; placement rules found in game data are added to it.

## Save format (from `saving.js`, `saveload.js`, `http.js`)

The save lives **on the server**, tied to the account. Local storage only holds `already_playing`.

- **Player state** is one JS object, `hrac`, plus `chests`, `activists`, and the map grid.
- **Legacy save:** `POST /userGameData/save`. The body is gzip (via `fflate`) of
  `JSON.stringify({ hrac, chests, activists, myGridData })`, where `myGridData = GetAllOptimizedGridData()`.
- **Current save (v2):** `POST /userGameData/v2/save` as multipart form data: a `playerData` blob (`{hrac, chests}`),
  one blob per changed **grid chunk** (`saveGridMarker.getChunksToSave()`), `gameTick` (= `income_ticks*10 + n`), `saveTime`,
  optional `resourceLogs` and `claimedPayments`, and an `integrity` field.
- **Load:** `GET /userGameData/v2` (JSON) or legacy `GET /userGameData` (gzip). Other players' saves can be read with
  `GET /userGameData/<userId>`; the "visit player" feature uses this.
- `hrac.buildings` holds counts per building key; grid tiles store keys as flags (`_grid.coal_plant`, `_grid.has_street = <road type>`,
  `_grid.forest`, …). The `key` values in `data/game/buildings.json` are these same names.

### Save import: what's implemented

The planner imports the map, not the save file itself. While the game runs on the emulator, `queries/grid.json` (run by `export.mjs account`) reads the
decoded map the game keeps in memory (`myGridData`): one `[x, y, {flags}]` row per explored tile, with every flag the game keeps on the tile (values that are
undefined, null, false, empty or functions are left out). `js/gamemap.js` turns a region of it into a plan:

- Terrain comes from tile flags, most specific first. Town tiles become settlements, and (0, 0) is the main settlement.
- A building key on a tile maps to the planner building via its `gameKey`. `has_street = n` becomes road type n
  (on a river it's a River Bridge for dirt roads, at sea Sea Bridge T1–T3 for road types 4–6).
- The game drops some terrain flags once something is built (an oil rig's oil spot, for example), so plain ground or water under a
  building that needs a special tile takes that tile.
- Farm fields and fishing boats are skipped: the planner works out fields itself.

We deliberately don't call the save endpoints ourselves, and we don't study or reproduce the `integrity` value.
Writing saves back is out of scope.
