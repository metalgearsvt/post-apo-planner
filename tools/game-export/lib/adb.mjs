// adb helpers: find adb, find the game's WebView DevTools socket on the emulator and forward it to a local port.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

export const PACKAGE = 'studio.powerplay.tycoonwrapper';

let adbPath;
export function findAdb() {
  if (adbPath) return adbPath;
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkDirs = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.env.HOME && path.join(process.env.HOME, 'Library', 'Android', 'sdk'),
    process.env.HOME && path.join(process.env.HOME, 'Android', 'Sdk')].filter(Boolean);
  const candidates = [process.env.ADB, ...sdkDirs.map((d) => path.join(d, 'platform-tools', exe))].filter(Boolean);
  adbPath = candidates.find((c) => fs.existsSync(c));
  if (!adbPath) {
    try { execFileSync('adb', ['version'], { stdio: 'ignore' }); adbPath = 'adb'; } catch {
      throw new Error('adb not found. Install Android Studio (it ships platform-tools), add platform-tools to PATH, or set ADB=<path to adb>.');
    }
  }
  return adbPath;
}

// target: [] for the only device, ['-e'] for the emulator, ['-d'] for a USB phone.
export function adb(args, target = ['-e'], opts = {}) {
  return execFileSync(findAdb(), [...target, ...args], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

const sdkRoot = () => {
  const a = findAdb();
  return a === 'adb' ? null : path.dirname(path.dirname(a));
};

// AVDs that can expose the game's WebView: "Google APIs" images (not "Google Play", whose builds block WebView debugging).
export function debuggableAvds() {
  const dir = process.env.ANDROID_AVD_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.android', 'avd');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.ini')).map((f) => {
    const name = f.slice(0, -4);
    const ini = fs.readFileSync(path.join(dir, f), 'utf8');
    const avdPath = (/^path=(.+)$/m.exec(ini) || [])[1]?.trim() || path.join(dir, `${name}.avd`);
    const cfgFile = path.join(avdPath, 'config.ini');
    const cfg = fs.existsSync(cfgFile) ? fs.readFileSync(cfgFile, 'utf8') : '';
    return { name, tag: (/^tag\.id=(.+)$/m.exec(cfg) || [])[1]?.trim() };
  }).filter((a) => a.tag === 'google_apis').map((a) => a.name);
}

// Starts the emulator (unless one is running), waits for it to boot, then opens the game.
export async function startEmulator(avd) {
  let running = false;
  try { running = adb(['get-state']).trim() === 'device'; } catch {}
  if (!running) {
    const root = sdkRoot();
    const exe = root && path.join(root, 'emulator', process.platform === 'win32' ? 'emulator.exe' : 'emulator');
    if (!exe || !fs.existsSync(exe)) throw new Error('Android emulator not found. Install it from Android Studio > SDK Manager > SDK Tools.');
    const name = avd || debuggableAvds()[0];
    if (!name) throw new Error('No "Google APIs" emulator found. Create one in Android Studio (see README), or pass --avd <name>.');
    console.log(`Starting emulator ${name}...`);
    spawn(exe, ['-avd', name], { detached: true, stdio: 'ignore' }).unref();
    adb(['wait-for-device'], ['-e'], { timeout: 180000 });
  }
  for (let i = 0; i < 90; i++) {
    let booted = '';
    try { booted = adb(['shell', 'getprop', 'sys.boot_completed']).trim(); } catch {}
    if (booted === '1') break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!appVersion()) throw new Error('The game is not installed on the emulator. Run "export.mjs install" first.');
  adb(['shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1']);
  console.log('The game is opening on the emulator. Wait until the map shows (sign in if asked), then run an export.');
}

export function appVersion() {
  try { return (/versionName=(\S+)/.exec(adb(['shell', 'dumpsys', 'package', PACKAGE])) || [])[1] || null; } catch { return null; }
}

// Finds the game page and returns its DevTools WebSocket URL.
export async function connect({ port = 9333, ws } = {}) {
  if (ws) return ws;
  try { adb(['get-state']); } catch {
    throw new Error('No emulator found by adb. Start the emulator (Android Studio > Device Manager > Play) and try again.');
  }
  let pid = '';
  try { pid = adb(['shell', 'pidof', PACKAGE]).trim(); } catch {}
  if (!pid) throw new Error('The game is not running on the emulator. Run "export.mjs start" (or open it on the emulator).');
  // Only the game's own process: stale sockets of other processes can hang.
  const socket = `webview_devtools_remote_${pid}`;
  if (!adb(['shell', 'cat', '/proc/net/unix']).includes(`@${socket}`)) {
    throw new Error('The game has no WebView DevTools socket yet. Wait until the map shows. '
      + 'If it still fails, the emulator must use a "Google APIs" system image (not "Google Play"), which allows WebView debugging.');
  }
  adb(['forward', `tcp:${port}`, `localabstract:${socket}`]);
  let list = [];
  try { list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(10000) })).json(); } catch (e) {
    throw new Error(`Could not list the game's WebView pages (${e.message}). Restart the game and try again.`);
  }
  const game = list.find((p) => p.type === 'page' && (/post\s*apo/i.test(p.title || '') || /postapo-tycoon/.test(p.url || '')));
  if (game?.webSocketDebuggerUrl) return game.webSocketDebuggerUrl;
  throw new Error('The game page is not open yet. Sign in (or continue as guest) and wait until the map shows, then try again.');
}
