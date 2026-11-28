// Every path the export uses, in one place. Everything under output/ is git-ignored.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ROOT = path.resolve(TOOL, '..', '..');
export const OUT = path.join(TOOL, 'output');

export const P = {
  queries: path.join(TOOL, 'queries'),
  build: path.join(TOOL, 'build'),

  // You put the game's APK files here (or `export.mjs pull-apk` does).
  apk: path.join(OUT, 'apk'),
  // Images unpacked from base.apk, for the icon pack.
  apkImages: path.join(OUT, 'apk_unpacked', 'assets', 'flutter_assets', 'lib', 'assets', 'webview_game', 'public', 'images'),
  apkUnpacked: path.join(OUT, 'apk_unpacked'),

  // Base game data, read from a fresh guest account.
  base: path.join(OUT, 'base'),
  baseRaw: path.join(OUT, 'base', 'raw'),
  bundle: path.join(OUT, 'base', 'bundle.js'),
  src: path.join(OUT, 'base', 'src'),

  // Your account, read from your logged-in game.
  account: path.join(OUT, 'account'),

  // Optional full page dump (`export.mjs dump`), for reading the game's code.
  dump: path.join(OUT, 'dump'),

  // Committed outputs of the base export, and the local icon pack the app loads.
  dataGame: path.join(ROOT, 'data', 'game'),
  icons: path.join(ROOT, 'icons', 'game'),
};

export const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
