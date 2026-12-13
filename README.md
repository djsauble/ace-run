# Ace Run

A disc golf simulator for the browser. Real flight physics, three 18-hole courses, eight golfers, and local play for one to four. Pick a disc, shape the shot, read the preview, then swing with a 3-click meter or an analog stick. The design lives in `docs/DESIGN.md`. The contracts live in `src/core/types.ts`.

## Run it

```sh
npm install
npm run dev        # http://localhost:5199
```

It needs Node 22 or later. Screenshots and the end-to-end test need Google Chrome installed. Nothing else downloads a browser.

## Controls

Menus take any device. In a round, each player uses the device they picked in Setup.

| Action | Keyboard and mouse | Gamepad |
| --- | --- | --- |
| Aim left and right | A and D, or ← and → | Left stick |
| Fine adjust | Hold Shift | Hold LT |
| Look around | Right-drag | Right stick with LB held |
| Next and previous disc | E and Q, or the wheel | RB and LB, tapped |
| Throw style | F | X |
| Shot type | T | Y |
| Hyzer more and less | ] and [ | D-pad → and ← |
| Launch up and down | ↑ and ↓ | D-pad ↑ and ↓ |
| Nose up and down | . and , | LT with D-pad ↑ and ↓ |
| Target view, held | V | RT |
| Hole map | M | View |
| Scorecard, held | Tab | Left stick click |
| Caddie reset | C | Right stick click |
| Swing, 3-click | Space or left click | A |
| Swing, analog | Left-drag down, flick up | Right stick down, then up |
| Skip or fast-forward | Space or Enter | A |
| Retry, in practice | R | View, held |
| Pause | Esc | Menu |
| Menus | Arrows or WASD, Enter, Esc | D-pad or left stick, A, B |

The 3-click swing: press to start the meter, press again to lock the power, press a third time at the line.

## Quick start

Skip the menus with a URL. Everything after `?` is optional except `quick` or `autoplay`.

| URL | Does |
| --- | --- |
| `/?quick=1` | One player, the first course, default picks |
| `/?quick=1&course=cedar-hollow&holes=1-3` | Holes 1 to 3. `holes=1,5,9` works too, and so do `front` and `back` |
| `/?quick=1&players=2&golfers=kofi,mara&mode=match` | Two players, chosen golfers, match play |
| `/?quick=1&device=pad0&mechanic=analog` | First gamepad, analog swing |
| `/?quick=1&startDistanceM=8` | Start the first hole 8 m from the basket. A testing aid |
| `/?autoplay=casual&players=2&speed=8` | Bots play, at eight times speed |
| `/?autoplay=casual,expert&players=2` | One persona per player |

The rest: `mode` (stroke, match, skins, practice), `difficulty` (rookie, amateur, pro, tour), `mechanic` (threeClick, analog), `device` (kbm, pad0 to pad3), `tee` (pro, am), `wind` (calm, breezy, windy, gusty), `time` (morning, midday, golden, overcast), `seed`, `gimme` in meters, and `pickup` (strokes over par before a pickup, 0 for none). Per-player values take a comma list. Personas are novice, casual, skilled, and expert. A quick-start round uses seed 1 unless told otherwise, so it plays the same each time.

`window.__game.snapshot()` reports the round for tests.

## Scripts

| Script | Does |
| --- | --- |
| `npm run dev` | Vite dev server on port 5199 |
| `npm run build` | Typecheck, then production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit tests, in Node |
| `npm run shot -- --url "/?scene=hello" --out shots/hello.png` | Screenshot a page in headless Chrome |
| `npm run assets` | Download CC0 assets |
| `npm run validate` | Check every course |
| `npm run playtest -- ...` | Bot rounds, with balance tables |
| `npm run e2e` | Full-browser playthroughs, with screenshots |
| `npm run portraits` | Render the roster's menu portraits into `public/golfers/<id>/portrait.png` |

`/?scene=<name>` runs `src/debug/scenes/<name>.ts` and skips the app. Start with `hello`.

The shot tool takes `--size 1280x720`, `--wait <ms>`, `--eval "<js>"`, `--script <file.mjs>`, `--base <url>`, and `--timeout <ms>`. It uses the dev server on 5199 when that server serves this checkout (it asks `/__ace-run-root`), and starts its own when it does not. It waits for `window.__READY__`, fails on `window.__ERROR__`, a page exception, or a non-OK page response, and exits non-zero when anything goes wrong. When a module fails to compile, the failure message carries Vite's own reason.

The e2e tool runs each scenario in a fresh browser, saves `shots/e2e-<scenario>-<step>.png`, prints a JSON summary, and exits non-zero on a failure. It takes `--only <name,name>`, `--base <url>`, `--list`, and `--private`, which uses its own server so a busy shared one cannot reload the page mid-run.

## Typecheck

`npx tsc --noEmit` checks `src`, `tools`, and `vite.config.ts` in one program, with DOM and Node types both loaded, so Node scripts in `tools/` can use `process` and `node:fs`. One cost: a bare `setTimeout` returns Node's `Timeout`. In browser code, use `window.setTimeout` when you need a number.

`src/testing/__tests__/contracts.test.ts` pins every export in DESIGN §3. If it fails after you change your module, your export drifted from the design. Fix the export, not the test.
