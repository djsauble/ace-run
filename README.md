# Ace Run

A disc golf simulator for the browser. Real flight physics, six 18-hole courses, twelve golfers (eight on the roster, four friends), and play for one to four, on one screen or online. Pick a disc, shape the shot, read the preview, then swing with a 3-click meter or an analog stick. The design lives in `docs/DESIGN.md`. The contracts live in `src/core/types.ts`.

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

## Playing online

Play online is a round with friends, each on their own screen. There is no server and no account: the browsers connect to each other.

- **Host.** Play online opens Setup, then the room. The room shows a link. Copy it and send it to up to three friends.
- **Join.** Open the link. It lands in the room, where each player picks their own golfer, swing, difficulty, tee, and name, then presses Ready.
- **Start.** The host starts once every guest is ready. Match play takes two players, skins two to four, stroke play one to four. Practice stays a one-screen thing.
- **The round.** Each player throws on their own screen, on whichever device they last touched in the room. Everyone else sees the golfer turn as the aim moves, then the swing and the same flight. Next is everyone's, as it is on one screen: when any player presses it after a throw, over a flyover, or on the hole summary, every screen moves on. Pause stops only your own screen; the others play on, and your screen catches up.
- **Leaving.** If someone closes the tab or quits, the round goes on: the player in the lowest seat still there plays for them, pass-and-play style. Nobody can come back into a round under way.
- **Again.** Results offer Back to the room. The room stays open, so the same people ready up and the host starts another round. A different course means a new room.

How it connects: the browsers find each other through public Nostr relays (the [Trystero](https://github.com/dmotz/trystero) library), then talk directly over WebRTC, encrypted with the room code. Only that introduction touches a relay; throws go straight from player to player. A network that blocks direct connections (some offices and phone hotspots) can keep two players from meeting, and the room then says so. The game stays a static site, so GitHub Pages hosts all of it.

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
| `/?quick=1` | One player, the first course (Foundry Park), default picks |
| `/?quick=1&course=stag-moor&holes=11` | One hole of another course: here the Standing Stones on Stag Moor |
| `/?quick=1&course=foundry-park&holes=10` | The Engine House on Foundry Park |
| `/?quick=1&course=champoeg&holes=10` | The Wolf on Champoeg Oak Grove, the course surveyed from a real one |
| `/?quick=1&course=cedar-hollow&holes=1-3` | Holes 1 to 3. `holes=1,5,9` works too, and so do `front` and `back` |
| `/?quick=1&players=2&golfers=kofi,mara&mode=match` | Two players, chosen golfers, match play |
| `/?quick=1&device=pad0&mechanic=analog` | First gamepad, analog swing |
| `/?quick=1&startDistanceM=8` | Start the first hole 8 m from the basket. A testing aid |
| `/?autoplay=casual&players=2&speed=8` | Bots play, at eight times speed |
| `/?autoplay=casual,expert&players=2` | One persona per player |

The rest: `course` (foundry-park, saltgrass-links, champoeg, cedar-hollow, copper-mesa, stag-moor, easiest first), `mode` (stroke, match, skins, practice), `difficulty` (rookie, amateur, pro, tour), `mechanic` (threeClick, analog), `device` (kbm, pad0 to pad3), `tee` (pro, am), `wind` (calm, breezy, windy, gusty), `time` (morning, midday, golden, overcast), `seed`, `gimme` in meters, and `pickup` (strokes over par before a pickup, 0 for none). Per-player values take a comma list. Personas are novice, casual, skilled, and expert. A quick-start round uses seed 1 unless told otherwise, so it plays the same each time.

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
| `npm run music` | Fetch the soundtrack from `assets/manifests/music.json`, check each license page, measure loudness, and write the playlist and `public/assets/credits/music.md`. Needs macOS. `--offline` re-measures what is on disk |
| `npm run validate` | Check every course |
| `npm run survey` | Rebuild `src/courses/champoeg-survey.ts` from state lidar and OpenStreetMap, downloading what is missing into `.cache/survey/`. `--check` compares without writing; `--map <png>` draws the ground, the detected trees, and the mapped lines to look over |
| `npm run playtest -- ...` | Bot rounds, with balance tables |
| `npm run e2e` | Full-browser playthroughs, with screenshots |
| `npm run e2e:online` | An online round in headless Chrome: a host and a guest play a hole on two pages, agree on the card, play again, and one drops. Offline by default (`?net=local` joins pages of one browser); `--network` uses the real connection between two browser profiles |
| `node tools/audio-capture.mjs capture --url "/?quick=1&course=cedar-hollow&holes=1" --out <dir>` | Record each audio bus in headless Chrome and measure it for throbs, wobbles, retriggers, and audible loops. Also `offline`, `analyze`, `selftest`, and `compare` (see the file's header) |
| `node tools/hitch.mjs --target before=root:<checkout> --target after=root:. --runs 8 --out shots/hitch.json` | Play a hole, its summary, and the next flyover with bots in headless Chrome, GPU on and frame-rate limit off, and list every frame over 20 ms by moment (flyover, next hole, early flight, impact, turn start) with the main-thread jobs in it. Frame times are main-thread time, with the wait for a GPU process that has fallen behind measured apart (`--no-drain` turns that off). Targets interleave; `--courses`, `--threshold`, and `--report <json>` are in the file's header |
| `npm run portraits` | Render the roster's menu portraits into `public/golfers/<id>/portrait.png` |
| `npm run faces` | Bake each friend's photo face into `public/golfers/<id>/face-bake.json` and `.png`, so the game never fits one while it loads. `--check` compares without writing |

`/?scene=<name>` runs `src/debug/scenes/<name>.ts` and skips the app. Start with `hello`.

The shot tool takes `--size 1280x720`, `--wait <ms>`, `--eval "<js>"`, `--script <file.mjs>`, `--base <url>`, and `--timeout <ms>`. It uses the dev server on 5199 when that server serves this checkout (it asks `/__ace-run-root`), and starts its own when it does not. It waits for `window.__READY__`, fails on `window.__ERROR__`, a page exception, or a non-OK page response, and exits non-zero when anything goes wrong. When a module fails to compile, the failure message carries Vite's own reason.

The e2e tool runs each scenario in a fresh browser, saves `shots/e2e-<scenario>-<step>.png`, prints a JSON summary, and exits non-zero on a failure. It takes `--only <name,name>`, `--base <url>`, `--list`, and `--private`, which uses its own server so a busy shared one cannot reload the page mid-run.

## Add a friend

Friends are golfers made from a photo. They live in `FRIENDS` in `src/data/friends.ts`, and DESIGN §12 (Custom golfers) says why they work the way they do. The photo stays on this machine; only the crops the tool writes go into the repo. Use a first name only, and keep the id the same name in lower case. The nickname and hometown stay blank, and the bio invents nothing.

1. **Cut the face.** On a Mac, run `swift tools/golfer-face.swift --input <photo> --out-dir public/golfers/<id> --overlay shots/<id>-overlay.png`. It finds the face with Apple's Vision framework and writes `face.jpg`, `face.json`, and `portrait.jpg`. Look at the overlay. If a dot is off, run it again with `--grid shots/<id>-grid.png`, read the right spot off the grid, and pass it back as an override such as `--chin x,y` (`--help` lists them).
2. **Add the golfer.** Add `friend('<id>', '<Name>', appearance, reactions)` to `FRIENDS`. Copy `leftEye`, `rightEye`, `mouth`, `chin`, and `contour` from `face.json` into `appearance.face`, with `url: publicUrl('golfers/<id>/face.jpg')`. Set the rest of the appearance from the photo. `skinTone` colors the face, neck, and body alike; the photo's own colors are not used. `friend()` fills in even attributes that sum to 450, the all-round bag, a right-handed backhand, a neutral bio, and the portrait. When you know how your friend plays, pass a fifth argument with any of `attributes` (still 450, each 40 to 99), `bag` (ten discs in the same class mix), `putterId`, `handedness`, `preferredStyle`, and `bio`, as the four friends there do. A bio says only what you know.
3. **Give them a signature.** Every golfer has one celebration nobody else uses. Add it to `REACTIONS` in `src/render/character/reactions.ts` with `signature: '<id>'`, and add its keyframes to `SIGNATURE` in `src/render/character/reactions-lib-signature.ts`. Start from a copy of the closest one. Look at it with `npm run shot -- --url "/?scene=reactions-strip&golfer=<id>&clip=<name>" --out shots/<id>-signature.png`. In the golfer's reactions, the signature stands alone under `ace` and comes first under `great`. Then come two or three clips for `good`, one quiet one for `ok`, and two each for `bad` and `awful`, with no hands through a hood or a brim. `src/data/__tests__/reactions.test.ts` checks these rules.
4. **Update the tests that pin the friends.** Add the id to the friend lists in `src/data/__tests__/data.test.ts` and `src/data/__tests__/friendPhotos.test.ts`. `data.test.ts` also pins what each photo shows and expects every friend to have the `masc` frame, and `src/render/character/__tests__/options.test.ts` expects every friend to wear a hat or glasses. Widen those two checks if your friend is different.
5. **Bake the face.** Run `npm run faces`. It runs the game's face fit in headless Chrome and writes `face-bake.json` and `face-bake.png` beside the photo. Run it again whenever a friend's face, skin tone, body, or facial hair changes; the game ignores a bake that no longer matches and computes the face while loading instead.
6. **Test.** Run `npm test`. `src/render/human/__tests__/face-bake.test.ts` stays red until step 5 is done.

To check the result, `/?scene=character-friend&golfer=<id>` puts the golfer beside the photo, and `/?quick=1&golfers=<id>` starts a round with them. A build with `VITE_FRIEND_PHOTOS=0` leaves every friend's photo files out, and those golfers get painted faces.

## Credits and licenses

Asset credits are in `public/assets/credits/`. `public/assets/credits/third-party-licenses.txt` carries the MIT notices of the two runtime dependencies, three.js and `@dgreenheck/ez-tree`. It ships with every build, because minifying strips those notices from the scripts. If you add a runtime dependency, copy its license there. `src/core/__tests__/third-party-licenses.test.ts` fails until you do.

## Typecheck

`npx tsc --noEmit` checks `src`, `tools`, and `vite.config.ts` in one program, with DOM and Node types both loaded, so Node scripts in `tools/` can use `process` and `node:fs`. One cost: a bare `setTimeout` returns Node's `Timeout`. In browser code, use `window.setTimeout` when you need a number.

`src/testing/__tests__/contracts.test.ts` pins every export in DESIGN §3. If it fails after you change your module, your export drifted from the design. Fix the export, not the test.
