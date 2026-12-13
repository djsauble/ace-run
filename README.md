# Ace Run

A disc golf simulator for the browser. Real flight physics, three 18-hole courses, eight golfers, and local play for one to four. Pick a disc, shape the shot, read the preview, then swing with a 3-click meter or an analog stick. The design lives in `docs/DESIGN.md`. The contracts live in `src/core/types.ts`.

## Run it

```sh
npm install
npm run dev        # http://localhost:5199
```

It needs Node 22 or later. Screenshots and the end-to-end test need Google Chrome installed. Nothing else downloads a browser.

## Starting a round

Play (or Practice) opens Setup: the course, the holes, the mode, the wind, the time of day, and the gimme. Next: players opens the lobby, where everyone joins on the controller they will play with. Nobody picks a device from a list.

- **Join.** Pick up a controller and press A, or Space on a keyboard. That device takes the next open slot and buzzes. From then on its buttons move only its own slot, so everyone picks at once.
- **Pick.** Left and right change the golfer; friends come first. Down opens the rest: swing (3-click or analog), difficulty, tee, and, on a keyboard, a name. Enter saves the name and closes the options. The defaults are 3-click, Amateur, the pro tee, and the golfer's name. Two players may pick the same golfer; the second gets a number after the name.
- **Which slot is mine?** Hold any button or stick. Your slot lights up and says so.
- **Ready.** A marks the slot ready. B (Esc on a keyboard) un-readies it, and again leaves the slot. B from a device with no slot goes back to Setup; while others are in, it asks for a second B first, since everyone would have to join again.
- **Share a device.** For pass-and-play on one keyboard or one pad, press Tab on the keyboard or X on the pad to add another player on it. The device picks for its newest player first.
- **Start.** When everyone who joined is ready, the next A from any of them tees off. Practice is one player, match play two, skins two to four, and stroke play one to four. The screen says what is missing.
- **Drops.** A controller that drops leaves its slot waiting. The next free controller to press A takes it over, golfer and all. A shared controller that comes back brings all its players back with one press.
- **Other pads.** Each joined slot shows its own pad's buttons. When every pad in use is a PlayStation pad, the open slots say ✕ and □ instead of A and X; on Nintendo pads, B and Y.
- **Mouse.** Clicks act as the keyboard: Join, the arrows, Ready, and Start round.

The lobby remembers each slot's golfer and options for next time, but everyone presses to join every time. Play again and Restart keep the same players. In the round, the player chip names the device whose turn it is, and that controller buzzes as the turn starts (when Rumble is on in Settings).

## Controls

Menus take any device. In a round, each player uses the device they joined with in the lobby.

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
| Next, skip, or fast-forward (held) | Enter, or click Next | B |
| Retry, in practice | R | View, held |
| Pause | Esc | Menu |
| Menus | Arrows or WASD, Enter, Esc | D-pad or left stick, A, B |

The 3-click swing: press to start the meter, press again to lock the power, press a third time at the line.

The swing button only swings (and confirms in menus). Next after a throw, skipping the flyover, and fast-forward are on B or Enter, which do nothing while aiming, so anyone can press Next without starting the next player's throw. A new turn also ignores the swing button until its player has let go of it for a moment.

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
