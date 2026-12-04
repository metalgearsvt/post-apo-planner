# Game export

Reads data out of Post Apo Tycoon running on an Android emulator, so the planner can use it:

| What | Command | When to run it | Where it goes |
|---|---|---|---|
| **Your map + account values** | `export.mjs account` | whenever your map or upgrades change | `output/account/` (git-ignored) |
| Base game data | `export.mjs base` | after a game update (guest account) | `data/game/`, `js/gamedata.js`, `js/rates_base.js` (committed) |
| Icon pack | `export.mjs icons` | after a game update | `icons/game/` (git-ignored) |

Everything the export reads or produces is kept in `tools/game-export/output/`, which is **always git-ignored**.
The only files the export changes that you commit are those `base` regenerates (facts, no game code or art).

Reading is read-only. The scripts evaluate side-effect-free expressions in the game page through the
WebView DevTools protocol. They never call the game's server, never write saves, and change nothing in the game.

```
tools/game-export/
  README.md        this file
  export.mjs       the one command you run
  lib/             adb + DevTools plumbing, bundle splitting, paths
  queries/         what is read from the game (expressions and name lists)
  build/           turns what was read into planner data (normalize, catalog, profile, icons, checks)
  NOTES.md         what the app is, the save format, how the planner uses the data
  FINDINGS.md      how the game computes power, pollution and income
  output/          git-ignored: APKs, game code, your account data
```

You need **Node 22 or newer** and **Android Studio**. Run every command from the repository root, in any shell
(PowerShell, cmd or Git Bash). `npm run export -- <command>` works too.

---

## One-time setup

1. **Install Android Studio** (it includes adb and the emulator). The scripts find them in the default SDK folder
   (`%LOCALAPPDATA%\Android\Sdk`). For a different location, set `ANDROID_HOME`.
2. **Create the emulator.** In Android Studio, open *Device Manager* > *Create device*. Pick any phone (for example
   Pixel 7), then on the system image page choose **API 34, x86_64, "Google APIs"**.
   - It must be **Google APIs**, not **Google Play**. Only Google APIs images let DevTools see the game's WebView.
     A real phone doesn't work either.
3. **Get the game's APK files** into `tools/game-export/output/apk/`. You need `base.apk` and the
   `split_config.*.apk` files. Either:
   - plug in an Android phone that has the game, with USB debugging on, and run
     ```
     node tools/game-export/export.mjs pull-apk
     ```
   - or copy the files there yourself.
4. **Install the game on the emulator:**
   ```
   node tools/game-export/export.mjs start      # boots the emulator (the first Google APIs one, or --avd <name>)
   node tools/game-export/export.mjs install
   ```
5. **Build the base data once**, so your account values have something to build on. In the game on the emulator,
   start as a **guest** (fresh account, no upgrades), get past the loading screen, then run:
   ```
   node tools/game-export/export.mjs base
   ```
6. **Sign in to your own account** in the game on the emulator (*Continue with Google*). The emulator may ask
   again after it restarts.

`node tools/game-export/export.mjs check` tells you what is set up and what is missing.

---

## Updating your map and account values (the usual case)

```
node tools/game-export/export.mjs start
```
Sign in if the game asks (*Continue with Google*; *Continue* alone would start a guest game), wait until your
map shows, then:
```
node tools/game-export/export.mjs account
```

This reads your map, your player data and your upgraded building values. It builds
`output/account/profile.json`, then prints planner-vs-game totals. They should be within a few percent; see
`FINDINGS.md` for the known gaps. Then, in the planner (`npm start`, http://localhost:8080):

- **Menu > My account values…**: pick `tools/game-export/output/account/profile.json`
- **Menu > Import game map…**: pick `tools/game-export/output/account/grid.json`

Load both together each time. A map imported before a profile refresh undercounts.
The profile also says which event you played last, so the planner's Event tab opens on it.

You can close the emulator afterwards. Next time, it's just `start`, wait for the map, then `account`.

---

## After a game update

1. On the emulator, update the game: put the new APKs in `output/apk/` (with `pull-apk` or by hand) and run `install`.
2. Base data: sign out in the game, start as a **guest**, wait for the map, then run `export.mjs base`.
   It refuses to run on an account that owns upgrades, because the base values would be wrong.
   Check `git diff data/game js/gamedata.js js/rates_base.js` and `data/game/WIKI_DIFF.md`, then commit.
3. Icons: `export.mjs icons` (offline; it needs the APK and the base export).
4. Sign back in to your account and run `export.mjs account`.

If `account` warns that the base data is from an older game version than the emulator has, do step 2.

---

## Icon pack

The planner can show the game's own building and terrain art. That art is copyrighted, so the pack is built
locally from your copy of the APK and is never committed or hosted.

```
node tools/game-export/export.mjs icons
```

- Needs `output/apk/base.apk` and a `base` export, which supplies the sprite coordinates from the game code.
- It unpacks the images from the APK into `output/apk_unpacked/`. It then writes `icons/game/` (sprite sheets +
  `manifest.json`), which the planner loads automatically; reload the page to see the icons.
- To use the icons on another device, open the planner on this machine and use **Export icon pack**, then import the
  file on the other device (see the icons dialog in the app).
- It lists buildings and terrain that have no image. Those keep the planner's drawn icons.

---

## What ends up in `output/`

| Path | Contents | Private? |
|---|---|---|
| `apk/` | the game's APK files | copyrighted, never share |
| `apk_unpacked/` | images from `base.apk` | copyrighted |
| `base/bundle.js`, `base/src/` | the game code, split into its ~126 source files (readable) | copyrighted |
| `base/raw/` | base tables read from a guest account (input to `data/game/`) | no |
| `account/grid.json` | your map: terrain, buildings, roads per tile | yours |
| `account/player.json` | your resources, income, building counts, upgrade levels | yours |
| `account/eff_*.json` | building tables with your upgrades applied | yours |
| `account/profile.json` | what the planner imports as "My account values" | yours |
| `dump/` | optional full page dump (`export.mjs dump`) | may contain session details |

Your name, email, player id, country, language, town names and visited players are removed before anything is
saved, and session tokens are redacted from URLs. Even so, treat `output/` as private.

---

## When something breaks

- **"No emulator found"**: run `export.mjs start`, or start it from Android Studio > Device Manager.
- **"No WebView DevTools socket" / "none is the game"**: the game isn't open, or it's still loading. Or the
  emulator uses a Google Play image; it has to be Google APIs.
- **"not loaded yet"**: wait until the map is on screen and run the command again.
- **Several emulators or devices connected**: the scripts talk to the emulator (`adb -e`); `pull-apk` uses the USB
  phone (`adb -d`). With more than one emulator running, close the others.
- **Connecting by hand**: forward the socket yourself and pass the URL:
  ```
  adb shell "cat /proc/net/unix | grep devtools_remote"      # -> @webview_devtools_remote_<pid>
  adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>
  curl http://127.0.0.1:9333/json                            # the game page's webSocketDebuggerUrl
  node tools/game-export/export.mjs account --ws <that url>
  ```
- **"these could not be read: …"**: a game update renamed something. Find the new name in `output/base/src/`
  (identifiers are often Slovak: `hrac` = player, `mesto` = town) and update the matching file in `queries/`:

  | File | Read by | What it holds |
  |---|---|---|
  | `base_tables.txt` | `base` | global tables, one name per line |
  | `account_tables.txt` | `account` | the tables re-read with your upgrades applied |
  | `getters.txt` | `base`, `account` | getter functions, called with no arguments |
  | `grid.json`, `player.json`, `roads.json`, `forests.json` | `base`, `account` | `{label: JS expression}` |

  Level requirements are read automatically: every ALL_CAPS constant in `town_levels_config.js`.
- **Totals far off after `account`**: re-import both the map and the profile. If a gap persists, see `FINDINGS.md`.

The build steps also run on their own, from the repository root. For example,
`node tools/game-export/build/build_profile.mjs` rebuilds the profile from what is already in `output/account/`.
