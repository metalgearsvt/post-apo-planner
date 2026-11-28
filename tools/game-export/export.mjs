#!/usr/bin/env node
// Post Apo Tycoon data export. See README.md next to this file.
//
//   node tools/game-export/export.mjs start       start the emulator and open the game
//   node tools/game-export/export.mjs account     your map + account values (run whenever your map changes)
//   node tools/game-export/export.mjs base        base game data from a guest account (after a game update)
//   node tools/game-export/export.mjs icons       local icon pack from the APK (after a game update)
//   node tools/game-export/export.mjs check       is everything set up and is the game reachable?
//   node tools/game-export/export.mjs install     install the APKs in output/apk/ on the emulator
//   node tools/game-export/export.mjs pull-apk    copy the game's APKs from a USB-connected phone into output/apk/
//   node tools/game-export/export.mjs dump        full page dump (game code, for reading), to output/dump/
//
// Options: --ws <DevTools WebSocket URL> (skip adb discovery), --port <n> (local port, default 9333),
//          --force (base: continue even if the account has upgrades), --avd <name> (start: which emulator).
// Reading the game is read-only: nothing in the game or on the server is changed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { P, ROOT, OUT, rel } from './lib/paths.mjs';
import { adb, appVersion, connect, findAdb, PACKAGE, startEmulator } from './lib/adb.mjs';
import { Cdp } from './lib/cdp.mjs';
import { splitBundle, levelConstNames } from './lib/bundle.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 1), true) : false; };
const ws = opt('--ws');
const port = +(opt('--port') || 9333);
const force = flag('--force');
const avd = opt('--avd');
const cmd = args[0] || 'help';

const step = (s) => console.log(`\n== ${s}`);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };
const lines = (f) => fs.readFileSync(path.join(P.queries, f), 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const query = (f) => readJson(path.join(P.queries, f));
const runBuild = (script, ...a) => execFileSync(process.execPath, [path.join(P.build, script), ...a], { cwd: ROOT, stdio: 'inherit' });
const today = () => new Date().toISOString().slice(0, 10);

async function openGame() {
  const url = await connect({ port, ws });
  const cdp = await Cdp.open(url);
  const { data } = await cdp.evaluate({
    ready: "typeof BUILDINGS !== 'undefined' && typeof hrac !== 'undefined' && typeof myGridData !== 'undefined' && Object.keys(myGridData).length > 0",
    level: 'GetPlayerLevel()',
    upgrades: 'upgrades.filter(u => GetPlayerUpgrade(u) > 0).length',
  });
  if (!data.ready) { cdp.close(); throw new Error('The game page is open but not loaded yet. Wait until the map shows, then run this again.'); }
  console.log(`Connected to the game: level ${data.level}, ${data.upgrades} upgrades owned.`);
  return { cdp, level: data.level, upgrades: data.upgrades };
}

// Evaluates {label: expr} in the game and saves the result. Fails if any expression threw, unless optional
// (getters: some only work while their event runs, and are simply left out otherwise).
async function extract(cdp, outFile, exprs, { optional = false } = {}) {
  const { data, missing } = await cdp.evaluate(exprs);
  if (missing.length && optional) console.log(`  note: not available right now (left out): ${missing.join(', ')}`);
  else if (missing.length) throw new Error(`${path.basename(outFile)}: these could not be read: ${missing.join(', ')}. `
    + 'The game may have changed (see README "When something breaks").');
  writeJson(outFile, data);
  console.log(`  ${rel(outFile)}  (${Object.keys(data).length} values)`);
  return data;
}
const names = (list) => Object.fromEntries(list.map((n) => [n, n]));
// Saved under "Name()" keys, which is what build/normalize.mjs looks up.
const calls = (list) => Object.fromEntries(list.map((n) => [`${n}()`, `${n}()`]));

// ---------------------------------------------------------------------------------------------------------------

async function account() {
  if (!fs.existsSync(path.join(P.baseRaw, 'tables.json'))) {
    throw new Error(`Base game data is missing (${rel(P.baseRaw)}). Run "export.mjs base" once with a guest account first.`);
  }
  const { cdp, upgrades } = await openGame();
  if (upgrades === 0) console.warn('Warning: this account owns no upgrades. Is this your own account, not a guest?');
  const acc = P.account;
  try {
    step('Reading your map and account');
    const grid = await extract(cdp, path.join(acc, 'grid.json'), query('grid.json'));
    console.log(`  map tiles: ${grid.grid.length.toLocaleString('en-US')}`);
    await extract(cdp, path.join(acc, 'player.json'), query('player.json'));
    await extract(cdp, path.join(acc, 'eff_tables.json'), names(lines('account_tables.txt')));
    await extract(cdp, path.join(acc, 'eff_getters.json'), calls(lines('getters.txt')), { optional: true });
    await extract(cdp, path.join(acc, 'eff_roads.json'), query('roads.json'));
    await extract(cdp, path.join(acc, 'eff_forests.json'), query('forests.json'));
  } finally { cdp.close(); }

  const baseVer = readJson(path.join(P.baseRaw, 'meta.json')).app_version, nowVer = ws ? null : appVersion();
  if (nowVer && baseVer && nowVer !== baseVer) {
    console.warn(`\nWarning: base data is from game ${baseVer}, the emulator has ${nowVer}. Run "export.mjs base" (guest account) to refresh it.`);
  }
  step('Building your account profile');
  runBuild('build_profile.mjs', acc, P.baseRaw);
  step('Planner vs game totals (should be within a few percent)');
  runBuild('check_totals.mjs', acc);
  console.log(`
Done. In the planner (npm start, then open http://localhost:8080):
  Menu > My account values...  pick  ${rel(path.join(acc, 'profile.json'))}
  Menu > Import game map...    pick  ${rel(path.join(acc, 'grid.json'))}`);
}

async function base() {
  const { cdp, upgrades } = await openGame();
  if (upgrades > 0 && !force) {
    cdp.close();
    throw new Error(`This account owns ${upgrades} upgrades. Base data must come from a fresh guest account so it holds base values.\n`
      + 'Sign out in the game and start as a guest (or pass --force if you know what you are doing).');
  }
  try {
    step('Reading the game code');
    const b = await cdp.resourceSource(/\/bundle-[^/?]+\.js/);
    if (!b?.source) throw new Error('Could not find the game bundle (bundle-<hash>.js) in the page.');
    fs.mkdirSync(P.base, { recursive: true });
    fs.writeFileSync(P.bundle, b.source);
    const files = splitBundle(b.source, P.src);
    console.log(`  ${path.basename(new URL(b.url).pathname)}: ${files} source files -> ${rel(P.src)}`);

    step('Reading base game tables');
    const raw = P.baseRaw;
    await extract(cdp, path.join(raw, 'tables.json'), names(lines('base_tables.txt')));
    await extract(cdp, path.join(raw, 'levels.json'), names(levelConstNames(path.join(P.src, 'town_levels_config.js'))));
    await extract(cdp, path.join(raw, 'getters.json'), calls(lines('getters.txt')), { optional: true });
    await extract(cdp, path.join(raw, 'roads.json'), query('roads.json'));
    await extract(cdp, path.join(raw, 'forests.json'), query('forests.json'));
    const meta = { app_version: ws ? null : appVersion(), bundle: path.basename(new URL(b.url).pathname), extracted: today() };
    writeJson(path.join(raw, 'meta.json'), meta);
    console.log(`  game ${meta.app_version}, ${meta.bundle}`);
  } finally { cdp.close(); }

  step('Rebuilding the planner data (committed files)');
  runBuild('normalize.mjs', P.baseRaw, P.dataGame);
  runBuild('build_catalog.mjs');
  runBuild('build_rates.mjs');
  runBuild('compare_wiki.mjs');
  console.log('\nDone. Review the changes with "git diff data/game js/gamedata.js js/rates_base.js" before committing.'
    + '\nThen run "export.mjs account" with your own account, since your profile is built on top of this.');
}

async function icons() {
  const baseApk = path.join(P.apk, 'base.apk');
  if (!fs.existsSync(baseApk)) throw new Error(`${rel(baseApk)} is missing. Put the game's APK files in ${rel(P.apk)} (see README).`);
  for (const f of [path.join(P.src, 'image_preloader.js'), path.join(P.baseRaw, 'tables.json')]) {
    if (!fs.existsSync(f)) throw new Error(`${rel(f)} is missing. Run "export.mjs base" first.`);
  }
  step('Unpacking images from base.apk');
  fs.rmSync(P.apkUnpacked, { recursive: true, force: true });
  fs.mkdirSync(P.apkUnpacked, { recursive: true });
  const inner = 'assets/flutter_assets/lib/assets/webview_game/public/images';
  if (process.platform === 'win32') {
    // Windows' own tar (bsdtar) reads zip files; Git Bash's GNU tar does not, so use the system one explicitly.
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', baseApk, '-C', P.apkUnpacked, inner], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-q', '-o', baseApk, `${inner}/*`, '-d', P.apkUnpacked], { stdio: 'inherit' });
  }
  step('Building the icon pack');
  runBuild('build_icons.mjs', P.apkImages, path.join(P.src, 'image_preloader.js'), path.join(P.baseRaw, 'tables.json'));
  console.log(`\nDone: ${rel(P.icons)} (git-ignored; never commit or host it). Reload the planner to see the icons.`);
}

async function check() {
  let ok = true;
  const line = (good, what, hint = '') => { console.log(`${good ? ' ok ' : 'FAIL'}  ${what}${!good && hint ? `\n      ${hint}` : ''}`); ok &&= good; };
  line(typeof WebSocket === 'function', `Node ${process.version}`, 'Node 22 or newer is needed (built-in WebSocket).');
  let adbOk = false;
  try { line(true, `adb: ${findAdb()}`); adbOk = true; } catch (e) { line(false, 'adb', e.message); }
  if (adbOk && !ws) {
    let state = null; try { state = adb(['get-state']).trim(); } catch {}
    line(state === 'device', 'emulator running', 'Start the emulator from Android Studio > Device Manager.');
    if (state === 'device') {
      const v = appVersion();
      line(!!v, `game installed${v ? ` (${v})` : ''}`, 'Run "export.mjs install" (APKs in output/apk/).');
    }
  }
  try { const g = await openGame(); g.cdp.close(); line(true, 'game page reachable and loaded'); } catch (e) { line(false, 'game page', e.message); }
  for (const [what, f, hint] of [
    ['base data', path.join(P.baseRaw, 'tables.json'), 'Run "export.mjs base" with a guest account.'],
    ['account export', path.join(P.account, 'profile.json'), 'Run "export.mjs account".'],
    ['APK files', path.join(P.apk, 'base.apk'), `Only needed for "install" and "icons". Put them in ${rel(P.apk)}.`],
  ]) {
    const has = fs.existsSync(f);
    console.log(`${has ? ' ok ' : ' -- '}  ${what}${has ? ` (${fs.statSync(f).mtime.toISOString().slice(0, 10)})` : `: none yet. ${hint}`}`);
  }
  if (!ok) process.exitCode = 1;
}

function install() {
  const apks = fs.existsSync(P.apk) ? fs.readdirSync(P.apk).filter((f) => f === 'base.apk' || /^split_config\..+\.apk$/.test(f)) : [];
  if (!apks.includes('base.apk')) throw new Error(`No base.apk in ${rel(P.apk)}. Copy the APKs there or run "export.mjs pull-apk".`);
  console.log(`Installing ${apks.join(', ')}`);
  adb(['install-multiple', '-r', ...apks.map((f) => path.join(P.apk, f))], ['-e'], { stdio: 'inherit' });
}

function pullApk() {
  const paths = adb(['shell', 'pm', 'path', PACKAGE], ['-d']).split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
  if (!paths.length) throw new Error(`The game (${PACKAGE}) is not installed on the USB-connected phone.`);
  fs.mkdirSync(P.apk, { recursive: true });
  for (const p of paths) { adb(['pull', p, path.join(P.apk, path.basename(p))], ['-d'], { stdio: 'inherit' }); }
  console.log(`Pulled ${paths.length} APK files into ${rel(P.apk)}`);
}

async function dump() {
  const { cdp } = await openGame();
  try { console.log(`${await cdp.dump(P.dump)} items -> ${rel(P.dump)}`); } finally { cdp.close(); }
}

const commands = { start: () => startEmulator(avd), account, base, icons, check, install, 'pull-apk': pullApk, dump };
if (!commands[cmd]) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd === 'help' ? 0 : 1);
}
fs.mkdirSync(OUT, { recursive: true });
try { await commands[cmd](); } catch (e) { console.error(`\nError: ${e.message}`); process.exit(1); }
