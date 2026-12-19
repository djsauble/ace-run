# Ace Run — design

A disc golf simulator for the browser. Real flight physics, six 18-hole courses, a roster of golfers, multiplayer for one to four on one screen or online, and tour-style golf-sim controls on mouse, keyboard, or gamepad.

This document is the source of truth for the build. `src/core/types.ts` holds the frozen contracts. Read both in full before you write code.

## 1. Product

### Pillars

1. **The disc flies right.** Flight comes from aerodynamics and rigid-body physics, not canned curves. Speed, glide, turn, and fade behave the way a disc golfer expects. So do hyzer, anhyzer, nose angle, wind, skips, rollers, tree kicks, and chains.
2. **It plays like a big-budget golf sim.** Pick a disc, shape the shot, read the preview, then swing with a 3-click meter or an analog stick. A caddie suggests the shot. Broadcast-style cameras and score graphics carry the round. All names, art, courses, and UI are our own.
3. **It is fair.** Default settings are friendly to a first-timer. Harder presets exist for those who want them. Golfers and discs are balanced. Section 19 sets the targets, and bots playtest against them.
4. **It looks like a real place.** Physically based lighting, real sky captures, photo-scanned ground, dense trees, and water. See section 11.
5. **Friends become golfers.** A golfer is data plus an optional face photo. Adding one never needs new code. See section 12.

### Scope for v1

- Five designed courses, 18 holes each, one at each difficulty: Foundry Park (a city park), Saltgrass Links (coast), Cedar Hollow (forest), Copper Mesa (desert), and Stag Moor (Scottish highlands).
- One surveyed course: Champoeg Oak Grove, a real course in Oregon laid out tree for tree.
- Eight roster golfers with different strengths and looks. Left- and right-handed.
- Eighteen discs. Each golfer carries ten.
- Modes: stroke play, match play, skins, and practice. One to four players, pass-and-play, each on their own device and difficulty.
- Throws: backhand, forehand, tomahawk, thumber. Shots: drive, approach, roller, putt.
- Input: keyboard and mouse, or any standard gamepad. Menus work with all of them.
- Online play for the same one to four, each on their own screen, with no server: the browsers connect to each other from a shared link (§17).
- No career mode, no CPU opponents in v1. Bots exist for playtests only.

## 2. Conventions

- **Units.** SI everywhere in code: meters, seconds, kilograms, radians. Field names say when they are not SI (`hyzerDeg`, `timingSdMs`). The UI shows feet and mph by default, with a metric option.
- **Axes.** Right-handed, +Y up. Three.js defaults.
- **Heading.** `direction = (sin h, 0, -cos h)`. Heading 0 faces -Z, which hole maps draw as up. Positive headings turn clockwise seen from above. Use `headingToDir` and `dirToHeading` from `core/math.ts`. Never re-derive them.
- **Hole frame.** Each hole has its own local frame. The pro tee sits near the origin and the first fairway leg runs toward -Z.
- **Disc frame.** Local +Y is the top of the disc.
- **Spin sign.** +1 is counter-clockwise seen from above; the spin vector points along the disc's +Y. Right-hand backhand (RHBH) and left-hand forehand are -1. Right-hand forehand and left-hand backhand are +1. Overhand throws use the forehand sign for a tomahawk and the backhand sign for a thumber.
- **Fade side.** A disc fades left for spin -1 and right for spin +1. Hyzer is positive when the disc banks toward its fade side. Anhyzer is negative.
- **Timing sign.** A late release ("griplock") sends the disc toward the side opposite the fade: right for RHBH. Heading error is `-spinSign * timingTerm`.
- **Nose.** `noseDeg` is the disc's pitch relative to its velocity. Negative is nose down.
- **Determinism.** All randomness comes from `createRng(seed)`. Never call `Math.random()` in game code. The same inputs and seed must give the same throw.
- **Circles.** Circle 1 is 10 m from the basket. Circle 2 is 20 m.

## 3. Stack and layout

- **Runtime:** TypeScript (strict), Vite, three.js (WebGL2). No UI framework. DOM and CSS for menus and HUD. Web Audio for sound.
- **Runtime dependencies:** `three`, and `@dgreenheck/ez-tree` (loaded with a dynamic import when a course loads). Nothing else without a strong reason. Small beats clever.
- **Dev dependencies:** `vite`, `typescript`, `vitest`, `tsx`, `playwright-core` (drives the installed Google Chrome with `channel: 'chrome'`), `@types/three`.
- **Efficiency is a feature.** The menu must appear at once; course assets load behind a progress bar when a round starts. No per-frame allocation in hot loops. No layout thrash in the HUD. Dispose GPU resources when a hole unloads.

### npm scripts

| Script | Does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | Typecheck, then production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | `vitest run` |
| `npm run shot -- --url "/?scene=x" --out shots/x.png` | Screenshot a page in headless Chrome |
| `npm run assets` | Download CC0 assets listed in `assets/manifests/*.json` |
| `npm run music` | Re-fetch the soundtrack from `assets/manifests/music.json`, check each license, and measure loudness |
| `npm run portraits` | Render the roster golfers' menu portraits |
| `npm run faces` | Bake each friend's photo face ahead of time |
| `npm run validate` | Validate every course |
| `npm run playtest -- ...` | Headless bot rounds; prints balance tables |
| `npm run e2e` | Full-browser playthrough with screenshots |

### Files and owners

One owner per file. Do not edit files you do not own. If another module blocks you, work around it in your own files and report it.

| Path | Owner | Holds |
| --- | --- | --- |
| `src/core/types.ts` | orchestrator | Frozen contracts |
| `src/core/{constants,math,rng,noise,events,units,storage}.ts` | foundation | Shared helpers and numbers |
| `src/tuning/{throw,putt,swing,lie,caddie}.ts`, `src/tuning/index.ts` | foundation writes the starting numbers. Then the module that reads a section owns it: `throw` and `putt` physics-throw, `swing` input, `lie` game-rules, `caddie` caddie-bot. The balance pass owns them all at the end. | Tunable gameplay numbers, exported together as `TUNING` |
| `src/testing/worlds.ts` | foundation | `makeTestWorld(opts)`: a simple flat or sloped `HoleWorld` with optional trees, rocks, water, and a basket, for tests and debug scenes |
| `src/data/{discs,golfers,difficulty,personas,wind}.ts` | foundation | Catalogs from section 18 |
| `src/physics/{aero,sim,ground,colliders}.ts` | physics-flight | Flight and contact |
| `src/physics/{basket,throwModel,wind,predict,putt}.ts`, `src/physics/index.ts` | physics-throw | Basket, release, wind, previews |
| `src/course/*` | world-gen | Hole worlds, species, themes, hole maps, validation |
| `src/courses/*` | foundation, then one agent per course | Course data |
| `src/game/*` | game-rules | Round engine, rules, lies, stats |
| `src/ai/*`, `tools/playtest.ts` | caddie-bot | Caddie, bots, balance harness |
| `src/input/*` | input | Devices, bindings, swing controllers |
| `src/render/{renderer,environment,quality,assets,post}.ts`, `src/render/index.ts`, `tools/fetch-assets.mjs` | render-core | Renderer, sky, light, post, asset loading |
| `src/render/terrain/*`, `src/render/holeView.ts` | render-terrain | Ground, water, grass, backdrop, boundary lines |
| `src/render/props/*` | render-props | Trees, shrubs, rocks, basket, disc, tee pad |
| `src/render/character/*` | character | Golfer models, motion, portraits |
| `src/render/camera/*`, `src/render/fx/*` | camera-fx | Camera director, trails, aim arc, markers |
| `src/ui/*`, `src/styles/*` | ui | Menus, HUD, scorecard |
| `src/audio/*` | audio | Synth sound |
| `src/net/*`, `src/ui/online.ts`, `tools/online-e2e.mjs` | online | Rooms, the invite link, and what crosses between screens |
| `src/app/*`, `src/main.ts`, `index.html` | foundation, then integration | Boot and the director |
| `src/debug/index.ts`, `tools/shot.mjs` | foundation | Debug scene runner, screenshot tool |
| `src/debug/scenes/<owner>-*.ts` | each owner | That owner's debug scenes |
| `assets/manifests/<owner>.json` | each owner | CC0 downloads that owner needs |

### Module exports

Each module has an `index.ts` that exports exactly these. Types are in `core/types.ts`.

```ts
// core/math.ts
headingToDir(h: number, out?: Vec3): Vec3
dirToHeading(x: number, z: number): number
wrapAngle(a: number): number            // to (-PI, PI]
angleDiff(a: number, b: number): number // a - b, wrapped
clamp, lerp, smoothstep, dist2D, degToRad, radToDeg
quatFromAxisAngle, quatMultiply, quatRotate, quatSlerp, quatNormalize   // on plain Quat/Vec3 objects

// core/rng.ts
createRng(seed: number): Rng   // { next(): number; range(a, b): number; gauss(): number; int(n: number): number; fork(label: string | number): Rng }
hashSeed(...parts: (string | number)[]): number

// core/noise.ts
createNoise2D(seed: number): (x: number, z: number) => number   // -1..1
fbm2D(noise, x, z, octaves, lacunarity, gain): number

// core/units.ts
formatDistance(m: number, units: 'ft' | 'm'): string
formatSpeed(ms: number, units: 'ft' | 'm'): string   // mph or km/h
formatToPar(toPar: number): string                   // "E", "-2", "+1"

// core/storage.ts
loadJSON<T>(key: string, fallback: T): T
saveJSON(key: string, value: unknown): void
defaultSettings(): Settings

// data
DISCS, discById(id) · GOLFERS, golferById(id) · DIFFICULTIES · PERSONAS · WIND_PRESETS

// physics
simulateThrow(world: HoleWorld, wind: WindField, disc: DiscDef, release: ReleaseState, opts?: SimOptions): ThrowResult
computeRelease(input: ReleaseInput): ReleaseState
topSpeed(golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType): number
defaultSetup(golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType, heading: number): ShotSetup
predictFlight(world: HoleWorld, wind: WindField | null, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo): FlightPrediction
solvePutt(world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef): PuttSolution
createWindField(state: WindState, world: HoleWorld, seed: number, scale?: number): WindField
rollWind(preset: WindPresetId, seed: number): WindState

// course
buildHoleWorld(course: CourseDef, holeNumber: number): HoleWorld          // cached
drawHoleMap(ctx: CanvasRenderingContext2D, world: HoleWorld, opts: HoleMapOptions): void
validateCourse(course: CourseDef): CourseValidation
SPECIES: Record<SpeciesId, SpeciesDef>

// courses
COURSES: CourseDef[] · courseById(id)

// game
createRound(config: RoundConfig): RoundEngine
makeLie(world: HoleWorld, x: number, z: number, onTee: boolean, golfer: GolferDef): LieInfo
scoreName(strokes: number, par: number): string
defaultRoundConfig(): RoundConfig

// ai
suggestShot(ctx: CaddieContext): CaddieSuggestion
createBot(persona: BotPersona, seed: number): Bot
simulateRound(config: RoundConfig, personas: BotPersona['id'][], seed: number): RoundReport

// input
createInput(target: Window): InputManager
createSwingController(mechanic: SwingMechanic): SwingController

// render
createGameRenderer(canvas: HTMLCanvasElement, settings: Settings): Promise<GameRenderer>
buildHoleView(gr: GameRenderer, world: HoleWorld): Promise<HoleView>
createDiscView(disc: DiscDef): DiscView
createCharacter(def: GolferDef): CharacterView
renderPortrait(gr: GameRenderer, def: GolferDef, size: number): Promise<string>
createCameraDirector(gr: GameRenderer, settings: Settings): CameraDirector
createFlightFx(gr: GameRenderer): FlightFx

// ui · audio · app
createUI(root: HTMLElement, deps: UiDeps): UI
createAudio(): AudioEngine
startApp(root: HTMLElement): void
```

`HoleMapOptions`, `CourseValidation`, and `RoundReport` are defined by their owning modules and exported from them.

### Rules for everyone

- Pure-logic modules (`core`, `data`, `physics`, `course`, `courses`, `game`, `ai`, and the swing controllers in `input`) must run in Node with no DOM and no WebGL. They may use three.js math classes but nothing that touches a canvas.
- Unit tests live beside the code in `__tests__/*.test.ts`. Run your own with `npx vitest run src/<module>`.
- Typecheck with `npx tsc --noEmit`. Other agents are editing at the same time, so errors in files you do not own are not yours to fix. Yours must be clean.
- Tunable gameplay numbers live in `src/tuning/<section>.ts`, not as literals in logic. `src/tuning/index.ts` exports them together as `TUNING`. Add fields to your own section as you need them. The balance pass edits only these files.
- Never start a dev server that blocks your shell. Use the screenshot tool.
- Never run git commands that change the repo (commit, checkout, reset, stash, clean). Never delete files you do not own.
- Code comments say why, not what. Keep them short. No personal names in code or docs.
- Downloads use a generic `User-Agent` and carry no personal details. Assets are CC0 only, credited per owner in `public/assets/credits/`. The two runtime packages, three and @dgreenheck/ez-tree (whose leaf images the trees use), are MIT; their notices ship in `public/assets/credits/third-party-licenses.txt`.

## 4. Debug scenes and screenshots

Seeing is the only real test of a renderer, a character, or a HUD. Every visual owner must screenshot their work, look at it, and fix what looks wrong.

- **Debug scenes.** `/?scene=<name>&...` skips the app and runs `src/debug/scenes/<name>.ts`, loaded with `import.meta.glob` so one broken module cannot break another owner's scene. A scene default-exports a `DebugScene`. It draws, then calls `ctx.ready()`, which sets `window.__READY__ = true`.
- **Screenshot tool.** `npm run shot -- --url "/?scene=character&golfer=bo" --out shots/character-bo.png`. Options: `--size 1280x720`, `--wait <ms>` after ready, `--eval "<js>"` to run in the page before the shot, `--script <file.mjs>` for a custom Playwright flow (`export default async (page, helpers) => {}`), `--base <url>`. It uses the shared dev server at `http://localhost:5199` when that is up, and starts its own on a free port when not. It exits non-zero on page errors and prints them.
- Screenshots go in `shots/`, which is git-ignored. View them with the Read tool.
- **Autoplay.** `/?autoplay=casual&course=cedar-hollow&holes=1-3&players=2&seed=7&speed=8` starts a round at once with bots at the controls, running the real director. `window.__game.state()` returns a JSON snapshot. Built by integration.

## 5. Flight physics

Pure TypeScript. Deterministic. Fast: a full throw simulates in a few milliseconds, because previews and bots run thousands.

### State and stepping

- State: position, velocity, orientation quaternion, and angular momentum `L` in the world frame.
- Fixed step of 1 ms. Integrate `L += torque * dt`. The disc is axisymmetric, so angular velocity is `ω = L/Ixx + (1/Izz − 1/Ixx)(L·n)n`, where `n` is the disc normal. Rotate the orientation by `ω dt` with an exact axis-angle update. This form does not blow up at 1300 rpm; explicit Euler on body rates does.
- Mass is from the disc. `Izz ≈ 0.62 m r²` and `Ixx ≈ 0.5 Izz` are fair starts for rim-heavy golf discs.
- Record a sample at `sampleHz` (default 120): position and orientation. Record events as they happen.

### Aerodynamics

With `u = v − wind`, `V = |u|`, `q = ½ ρ V² A`:

- Angle of attack: `sin α = −(û · n)`.
- Lift `q CL(α)` along the part of `n` perpendicular to `û`. `CL = CL0 + CLα α`, with a soft stall past about 25°.
- Drag `q CD(α)` against `û`. `CD = CD0 + CDα (α − α0)²`, where `α0` is the zero-lift angle. Add a flat-plate term at large angles so a disc falling flat or edge-on behaves.
- Pitching moment `M = q d CM(α)` about the in-plane axis across the airflow. Positive `M` lifts the nose. With spin this precesses into roll: negative `M` at low `α` and high speed makes the disc turn; positive `M` at higher `α` and low speed makes it fade. This one curve is what makes a disc understable, stable, or overstable. Give `CM(α)` enough shape (an offset, a slope, and a steeper rise at high `α`) that turn and fade can be set apart.
- Rate damping on pitch and roll, and a slow spin decay (no more than about 25% over six seconds).
- Wobble: a release with off-axis angular velocity nutates, damps out over about a second, and costs drag and stability while it lasts.

`aero.ts` maps flight numbers to coefficients:

- **Speed** lowers `CD0` and narrows the lift curve. High-speed discs need speed to fly their numbers and act overstable for slow arms. This must emerge, not be scripted.
- **Glide** raises lift.
- **Turn** sets how negative `CM` is at low `α`.
- **Fade** sets how positive `CM` is at high `α`.

Published wind-tunnel work on golf discs (Potts and Crowther; Kamaruddin; Hummel's frisbee model) gives sane magnitudes: `CD0` near 0.05 for drivers and 0.08 for putters, `CLα` near 2.5 per radian, `CM` within ±0.03 at small angles. Start there and calibrate.

### Calibration targets

Reference throw: RHBH, hyzer 0, launch 9°, nose −1°, spin ratio 0.5 (rim speed over forward speed), no wind, flat fairway, release height 1 m. Release speed is `topSpeed` for a golfer with power 75: about 25.3 m/s for a speed-2 putter up to 28.6 m/s for a speed-12 driver. "Left" and "right" are for RHBH.

| Disc | Numbers | Total distance | Shape |
| --- | --- | --- | --- |
| Anchor | 2 / 3 / 0 / 1 | 80–92 m | Straight. Ends 3–8 m left. |
| Compass | 5 / 5 / −1 / 1 | 98–110 m | Drifts 2–6 m right, comes back near the line. |
| Keystone | 5 / 4 / 0 / 3 | 88–100 m | Ends 10–18 m left. |
| Ridgeline | 7 / 5 / −1 / 2 | 108–120 m | Ends 6–14 m left. |
| Switchback | 7 / 6 / −3 / 1 | 110–124 m | Drifts 8–16 m right. Ends on or right of the line. |
| Talon | 9 / 3 / 0 / 4 | 100–112 m | Ends 18–28 m left. |
| Tempest | 12 / 5 / −1 / 3 | 125–138 m | Drifts 1–5 m right, ends 12–22 m left. |
| Mirage | 11 / 5 / −3 / 1 | 125–140 m | Drifts 10–20 m right, ends near the line. |
| Zephyr | 13 / 6 / −2 / 2 | 132–146 m | Longest disc in the catalog. |

Flight time for a full drive is 5–8 s with an apex of 6–12 m. These must also hold, and each needs a test:

- **Arm speed.** Tempest at power 95 (31.7 m/s) goes 145–160 m and turns more. At power 55 (25.5 m/s) it goes 100–112 m and fades harder, ending 18–28 m left.
- **Hyzer.** +15° on Tempest lands 8–15% shorter and ends at least 1.5 times as far left as the flat throw.
- **Anhyzer.** −15° on an overstable disc flexes: right, then back left. On an understable disc it holds right. Past about −30° an understable disc turns over into the ground.
- **Nose.** +6° of nose raises the apex by half or more, cuts distance by 15% or more, and fades harder.
- **Wind.** A 5 m/s headwind adds lift and turn; understable discs flip, overstable ones hold. A tailwind does the reverse and the disc drops sooner. A crosswind pushes the disc and lifts it when it gets under the flight plate.
- **Roller.** Switchback at about −70° hyzer, launch 5°, 26 m/s lands on edge within 50 m and rolls at least 40 m more on fairway.
- **Skip.** Talon on a low 20° hyzer onto dirt skips 5–15 m.
- **Sanity.** No NaN. Every throw comes to rest within 30 s, on the ground, not under it.

### Ground, trees, rocks, water

- **Ground.** Contact at the lowest rim point (and a few rim samples when nearly flat) against `world.heightAt` and `normalAt`. Normal force with restitution, Coulomb friction at the contact point including rim spin, and a per-surface drag while sliding or rolling. Use `surfaceProps(theme, surface)`: `SURFACE_PROPS`, less what a theme plays differently (`THEME_SURFACE_PROPS`). In the oak grove the fairway and the green are field grass cut rough, which grabs a disc where a lawn lets it skip and slide, and the rough is the same grass a little longer. Skips, slides, edge rolls, and rollers should come out of this contact model. A disc comes to rest when it is slow and settled for 0.3 s.
- **Trunks.** Vertical cylinders from `world.treesNear`. Reflect about the contact normal with restitution near 0.4, friction, a little seeded scatter, spin loss, and wobble. Glancing hits deflect less than square ones. Emit `trunk`.
- **Canopies.** Cones for conifers, ellipsoids for broadleafs. Inside a canopy each meter carries a `branchiness` chance of a branch strike that takes 30–80% of the speed and deflects the disc, plus light leaf drag. Seeded. With `ideal: true` there are no random strikes. Emit `foliage`.
- **Shrubs.** Soft and low. They stop discs. Wild brush is the same thing grown wilder: `bramble` in low mounds and `thicket` over head height.
- **Rocks.** Squashed spheres, hard and bouncy. Emit `rock`.
- **Walls.** Solid boxes from `world.wallsNear`: brick and stone walls, railings, posts, and deadfall (`log`: a fallen trunk or a stump, dead and soft, restitution near 0.2, which thumps like a trunk and calls out as deadfall). The disc is swept against each box from one step to the next, so a fast disc cannot tunnel through a thin railing. Reflect about the face it meets, with friction, spin loss, and a little seeded scatter. Stone and brick are hard and dead (restitution near 0.3); a railing or a post gives a little more (0.45). An opening is simply no box: a disc flies through a gateway or a window if it fits. A disc never rests on top of a wall: the top sheds it to the nearer side. A disc that touches a top while still moving fast (over 2 m/s across the ground) is only skimming it and flies on. The throw itself is swept too: the hand's path from over the lie to the release point (`ReleaseState.from`) is checked first, so a throw cannot begin on the far side of a railing or inside a wall; it strikes the wall at once. The hand's path only finds the wall: the disc meets it on the face it is thrown at, of those facing the lie, so a hand that clips the side of a post still throws the disc into its front. Emit `wall` with the box's id. Quiet knocks that follow one another within a fifth of a second make one sound, but the first knock on each kind of wall is always kept, because the callout comes from it.
- **Water.** Below `waterLevelAt`, heavy drag, a `water` event, and the disc settles. `rest.inWater` is true.

### Basket

Dimensions are in `core/constants.ts` (`BASKET`): pole radius 0.022 m; tray rim at 0.82 m with radius 0.33 m and depth 0.19 m; chains hang from radius 0.27 m at 1.33 m down to radius 0.06 m at 0.70 m, with an inner set from 0.17 m; band from 1.33 m to 1.44 m at radius 0.28 m.

Model in `basket.ts`: the pole and band are rigid. The tray is a rigid shell with a floor. The chains are two curtains of strands that soak up momentum; each strand the disc pushes through takes speed and adds seeded sideways scatter. A fast, off-center disc can cut through or spit out. Emit `chains`, `cage`, `pole`, and `band`, and `holed` once the disc rests in the tray or hangs in the chains. `rest.inBasket` is true only then. A disc resting on top of the band is not holed.

Targets, by speed at the basket and offset from the pole: center hits at 6–11 m/s are caught at least 97% of the time. Hits 0.20–0.27 m off center are caught 60–85%. Center hits above 15 m/s are caught 85–95%. A disc that hits below the rim bounces off the cage.

## 6. Throw model

`computeRelease` turns intent (the `ShotSetup`), execution (the `SwingResult`), the golfer, the lie, and the difficulty into a `ReleaseState`. The numbers below are the shipped values in `TUNING.throw` and `TUNING.putt`, as tuned by the balance pass (see `docs/BALANCE.md`).

### Speed

- Drive speed: `vDrive = 17 + 0.155 × power` m/s. Power 55 gives 25.5, power 75 gives 28.6, power 95 gives 31.7.
- Disc factor: `0.86 + 0.14 × min(1, disc.speed / 12)`. Putters come out slower than drivers.
- Shot factor: drive 1.0, roller 0.95, approach 0.72, tomahawk and thumber 0.85. Putts ignore `vDrive` and top out at 16 m/s.
- Forehand factor: `0.70 + 0.30 × forehand / 100`.
- `topSpeed` is the product. Release speed is `topSpeed × (0.25 + 0.75 × swing.power) × lie.powerFactor`.
- Overswing: power above 1 adds speed along the same line, and multiplies every error by `1 + 4 × (power − 1)`.
- Spin ratio: backhand 0.50, forehand 0.42, overhand 0.40, putt 0.42, each with ±5% seeded spread.

### Errors

Let `f(t) = sign(t) × |t|^1.3`. Let `acc = 1.9 − 0.012 × accuracy`, `ctl = 1.9 − 0.012 × control`, `put = 1.9 − 0.012 × putting`. Forehands multiply errors by `1.4 − 0.6 × forehand / 100`. `E = difficulty.errorScale × lie.errorFactor` scales input errors. `N = difficulty.noiseScale × lie.errorFactor` scales the golfer's own spread.

| Error | Full throws | Putts |
| --- | --- | --- |
| Heading (deg) | `E × acc × (7 f(timing) + 7 path) × −spinSign` plus `N × acc × gauss × 1.47` | `E × put × 1.4 f(timing) × −spinSign` plus `N × put × gauss × 1.4` |
| Hyzer (deg) | `E × ctl × 1.0 f(timing)` plus `N × ctl × gauss × 1.47` | `N × put × gauss × 1.5` |
| Launch (deg) | `N × ctl × gauss × 0.735` | `N × put × gauss × 0.6` |
| Nose (deg) | `E × ctl × 2.0 × tempo` plus `N × ctl × gauss × 0.735` | `N × put × gauss × 0.5` |
| Speed (fraction) | `N × ctl × gauss × 0.0173`; rushed or slow tempo costs up to 6% | `N × put × gauss × 0.02` |
| Wobble | Grows with `|timing|` and `|tempo|` | Small |

A shank (`quality === 'shank'`) also loses 25% of its speed.

### Release point

Over the lie, at `RELEASE_HEIGHT[style]` scaled by golfer height, a little forward and to the throwing side. On the tee, the lie is the front of the pad.

### Lies

`makeLie` (in `game`) reads the surface under the disc, the slope, and nearby trunks. `powerFactor` and `errorFactor` start from `SURFACE_PROPS`. Slope adds up to 15% error at 20°. A trunk within a meter of the lie costs up to 20% power. The golfer's scramble attribute removes up to 60% of the penalty at 99. Tee, fairway, and green lies are clean.

## 7. Swing mechanics

Two mechanics, chosen per player. Both are pure state machines in `input/` that turn `SwingInput` frames into a `SwingResult`. The HUD draws `SwingState`. Bots drive the same controllers with human-like input, so playtests measure the real thing. Numbers live in `TUNING.swing`.

A swing is a timing game, so it must not depend on the frame rate:

- **Wall clock.** A human's swing runs on real elapsed time, never a clamped frame step. A long frame cannot slow the meter or shift the judged timing. Bots keep a synthetic clock.
- **Presses are judged when they happen.** Keyboard and mouse presses carry their event time. Gamepads are sampled every few milliseconds between frames, and short taps are latched.
- **Dating a controller press.** A browser shows a pad's buttons only when the page reads them, with one timestamp for the whole pad. A press is dated at that timestamp when the stamp moved in the read that showed the press and lies after the previous read and no later than this one. Otherwise it is dated at the middle of the two reads around it. The first time a pad's stamp moves in a read where none of its buttons or sticks changed, that stamp is plainly not a record of changes (a wobbling stick, or a pad that stamps every poll), and from then on, while the pad stays connected, its presses are dated between reads. That mark never comes off by itself. Nothing ever shifts a press to make up for latency. (A later rule that re-decided from the last 64 stamps left wobbling pads in stamp mode and dated their presses late; three attempts at a rule that judged every read alone each failed a new edge case. This is the rule of the build that felt right, restored as written.)
- **One straight line.** The needle runs at one speed from the lock, through the release line, to the shank point. The zones are drawn at that same scale, so a zone's width on screen is its width in time. No estimates, no rescaling near the line.
- **One layer, no lengths.** While the power climbs, the fill and the needle are one layer moved by one animation. Every moving part of the meter is placed by a fraction of the track, never by a pixel distance, so a zoomed HUD, a dense display, or a slow frame cannot part the needle from the bar or shift either off the drawn scale. (The HUD is drawn larger in big windows. A needle moved by pixels once travelled 1/1.2 of the bar's distance there.)
- **Off the main thread.** The controller exposes its timeline as straight-line keys. The director stamps them onto the wall clock (`HudViewModel.meterTracks`) and the HUD moves the fill and the needle along them with transform-only animations, so they glide through a busy frame.
- **The needle comes first.** When the GPU cannot hold 60 Hz, the scene draws every other frame for the length of a human's swing, so the needle keeps its frames. The throw itself is simulated in a worker at the release press, off the frame.
- **Mouse and stick.** A mouse flick is timed by its pointer events, each at its own time, not by the frame that delivered them.
- **Resolution never changes mid-swing.** Adaptive resolution holds from the first press until half a second into the flight.

### Three-click

1. **Press.** The power marker climbs from 0 to 100% in `1.25 s / meterSpeed` (putts: `1.6 s / meterSpeed`), then on to 110% in another 0.2 s. It holds a beat and falls back. If it falls to zero the swing cancels at no cost.
2. **Press.** Power locks. The caddie's tick marks the power that carries the disc and shape in hand to the target (section 8, "The power tick"). The marker then runs to the release line. The run takes `(0.55 + 0.45 × lockedPower) s / meterSpeed`.
3. **Press at the line.** With Δt the miss in milliseconds, `goodMs = 80 × sweetSpot × forgiveness` and `perfectMs = 30 × sweetSpot × forgiveness`. `timing = clamp(Δt / goodMs, −1.5, 1.5)`. Quality: perfect inside `perfectMs`, good inside `goodMs`, ok to 1.25, poor beyond. No press by 1.5 is a shank at +1.5.

### Analog

Gamepad: the right stick. Mouse: hold the left button and drag.

1. **Pull back** (`stickY < −0.5`, or drag down 20 px). Power climbs on the same clock as the 3-click meter.
2. **Push forward.** Power locks when the stick passes `−0.2` going up (or the drag reverses by 15 px).
3. **Follow through.** Tempo is the time from `−0.2` to `+0.8`. Ideal is 90–160 ms, widened by `sweetSpot × forgiveness`. Faster is rushed (`tempo > 0`); slower is lazy (`tempo < 0`). No follow-through within 400 ms is a weak throw. Path is the mean sideways drift of the push: `path = clamp(meanX / 0.5, −1, 1)`. For the mouse, tempo comes from flick speed and path from sideways drift over the flick.
4. `timing` is 0 for analog swings. Quality comes from the larger of `|path|` and `|tempo|`.

`forgiveness` in the `SwingContext` is 1 on a clean lie and lower on a bad one.

## 8. Aiming, the caddie, previews, and putting

### Aim phase

The player sees the golfer from behind, the hole ahead, and the preview. They can:

- Turn the aim left and right. Hold `fine` for small steps.
- Change disc.
- Cycle throw style (backhand, forehand, tomahawk, thumber) and shot type (drive, approach, roller, putt).
- Shape the shot: hyzer and anhyzer in 1° steps, launch angle in 1° steps, nose angle in 0.5° steps.
- Look around, jump to the target view over the landing zone, or open the hole map.
- Ask the caddie to reset the shot.

`defaultSetup` gives sane angles for a new style or shot: drives launch at 9° with nose −1°; approaches at 10°; rollers at hyzer −65° and launch 6°; overhands near vertical.

### Preview

`predictFlight` simulates the shot thrown perfectly at a given power, with `ideal: true`. It must run in under 4 ms so the arc follows the stick. Recompute when the setup changes. Until the player swings, the preview flies the setup in hand at the power tick (see "The power tick").

What shows depends on `difficulty.preview`: `full` draws the arc with wind, the landing ring, and the rest marker. `noWind` draws the same from a no-wind simulation. `landing` draws only a landing ring from a no-wind simulation. `none` draws a short aim line. A blocked path ends in a red marker at the trunk, rock, or wall.

### Caddie

`suggestShot` picks the disc, style, angles, heading, and power for a lie:

- Target: the basket when a perfect throw can reach it. Otherwise the farthest fairway point the golfer can reach that leaves a clear next shot. Use `world.path`.
- Search discs, power, hyzer, and heading with `predictFlight`. Score by distance left to the target, with penalties for OB, water, blocked paths, and rough.
- **Walls.** A wall blocks a line as a trunk does. The caddie plays over a low wall, through an opening wide enough for the golfer's spread, or around an end, and never asks for a roller or a skip into one. Over a wall the usual line does not clear, it launches about 20° higher. Toward a basket a wall hides, each gateway, gap, or window is a target, played on the line through its middle to the spot nearest the basket. A wall a real throw may meet is priced like a trunk: beside the flight, over or under it, and round the landing, with the caddie's own spread and a crosswind term for gusts. A strike or a rest at the foot of a run of wall, too close for any throw to rise over it, costs the wasted throw it is. A perfect throw that meets a wall is never the plan while one that misses every wall gets somewhere. A line may leave a wall the lie stands beside. Inside circle 2 a run of wall, not a post or a stone, hides the basket, and a putt a wall may stop is weighed against the full search. The note names the play: "Over the wall." "Through the gate." "Through the window." "Round the end of the wall." "Lay up short of the wall." A gate is an opening in a run of wall or between its piers; two standing stones are never a gate. On a hole without walls none of this changes a plan.
- Prefer the golfer's `preferredStyle`. Use the other when the shape needs it.
- Inside circle 2, return `solvePutt` (unless a wall may stop the putt: see Walls).
- **Expected strokes.** The caddie chooses by expected strokes to hole out. A shot makes progress when its full preview leaves fewer expected strokes than the lie, both overall and at its planned rest, and covers a fair share of the way to its target. Every plan from every lie must beat standing still: no sideways punch-out that leads to another.
- **Out of trouble.** Off the short grass, targets come from straight lines out of the lie, each priced in expected strokes with the chance and cost of a trunk, shrub, rock, crown, or bank on the way. When the best shot saves little, the caddie also tries a high launch and the overhands. When the full preview of the chosen shot makes no progress, it flies a spot with a clear look and the escapes it skipped, and previews up to two more candidates. A bank or a wall in front of a lie that had only the basket in mind feeds that same rescue: the gated spots, the open line, and the cheapest priced lines.
- **A clear start.** Off the short grass a throw never starts through a shrub, trunk, or rock in its first 8 m when an open line makes progress. A start that only passes close is priced at its measured chance of clipping, a little under half. On the short grass the start is left to the probes' own risk. A line that would cross a mando's miss line is never offered.
- **Budget.** 32 air probes, 12 more for escapes and 10 for a rescue, and 4 full previews plus 2 for a rescue, per plan; a bank or a wall in front of the lie may add up to 3 priced lines to the rescue, and a plan whose every finalist meets a wall previews up to 3 wall-free probes in their place. It must finish in under 150 ms for a full throw.
- `note` is one short line in the game's voice: "Tempest, flat, right edge. It fades home." It names the play it describes and never contradicts the shot: "Keep it low through the gap." only for a low line, "Up and over the trouble." for a lofted one.

With `difficulty.caddieAuto` the caddie sets every new lie. The player may change anything. The shot for a new turn is planned in the preview worker: the turn shows at once with the golfer's last disc and style aimed at the basket (a putt inside circle 2), with no tick and no arc until the plan lands a few frames later. A setup the player changed meanwhile stands, and a swing begun before the plan lands is planned on the spot. A putter picked while the plan is out stands too, and its putt is solved when the plan lands, exactly as for a putter picked afterwards. Only the last putter picked is solved.

### The power tick

The tick on the meter and the preview describe the setup in hand, on every difficulty. They never describe a shot the player is not about to throw.

- **Target.** The caddie's suggestion carries its target (`CaddieSuggestion.target`): the basket, or the spot it is playing to.
- **The caddie's own shot.** While the setup in hand is the caddie's (same disc, style, shot, and angles, and an aim within a quarter of a degree), the tick is the caddie's power.
- **Any other setup.** The tick is solved for it: the power, 0.05 to 1, at which a perfect throw of this disc and shape comes to rest as far from the lie as the target is. It matches range, not the point, because the player may aim anywhere and the tick should not wander as they turn. When no power reaches that range, the tick sits where the throw comes nearest it: at 1 for a target out of reach, lower when full power only runs into a trunk.
- **When.** At the start of a turn where the player kept their own disc (Tour), and after any change of disc, style, shot, hyzer, launch, or nose. Turning the aim alone re-solves only after ten degrees. Caddie reset puts back the caddie's shot, power, and preview.
- **Whose wind.** The tick is the caddie's, so it is solved in the caddie's model: the hole's steady wind as the difficulty feels it. The preview then flies the setup at the tick in the difficulty's own model. On Pro and Tour the tick allows for wind the preview does not draw, as the caddie's own shot does.
- **Putts.** A putt whose launch, hyzer, or nose the player changed gets the power that carries those angles into the chains. The make chance shows only for the solved putt.
- **Cost.** The solve runs in the preview worker: bracket and bisect on range, twelve simulated throws at most. An aim frame never pays for it. Without the worker it advances one simulation a frame. While it runs, the tick and the arc keep their last values; a turn that has no tick yet shows none. A result that lands after the swing has started is dropped, so the meter keeps the tick the player saw.
- **Bots.** They take the caddie's shot and the caddie's power, so none of this moves a score.

### Putting

Inside circle 2 the shot type defaults to putt. `solvePutt` finds the heading, launch angle, and power that put a perfect putt into the heart of the chains, wind included. It also returns `makeChance` from a small seeded Monte Carlo run with this golfer's putting spread at this difficulty.

- `puttAssist: 'aimAndLine'` aims for the player and draws the line. `'line'` draws the line but aims straight at the pole, so the player must allow for wind. `'none'` draws nothing.
- The power tick on the meter marks the solved power. Stop short and the putt dies at the cage. Go long and it sails past.
- Putts inside `gimmeM` are given: one stroke, no swing.

## 9. Rules and modes

`createRound` returns a `RoundEngine`. It is pure logic with full unit tests.

- **Order.** On the first tee, config order. After that, lowest score on the last hole tees first. In the fairway, the player farthest from the basket throws next.
- **Scoring.** Each throw is a stroke. Penalties add strokes.
- **OB.** Resting on OB ground or in water costs one stroke. The next lie is where the disc last crossed in bounds, one meter inside the line, or the hole's drop zone if it has one. Find the crossing by walking the throw samples back from rest.
- **Hazard.** One stroke. Play it where it lies.
- **Free relief.** A disc at rest inside a shrub or sage, or within 0.3 m of a trunk, a rock, or a wall, cannot be thrown from where it lies. The lie moves, at no cost, to the nearest playable spot within 8 m. A lintel 2 m or more above the ground is overhead: it neither crowds a lie nor blocks the walk.
  - *Every spot* is no nearer the basket, in bounds, dry, and of the same hazard status (a hazard lie stays in its hazard, penalty and all). The straight walk to it crosses no OB, water, or hazard edge, and no wall: relief never carries a lie to the far side of one. It has 0.6 m of air to every shrub, trunk, rock, and wall.
  - *A playable spot* also has room to stand and an open line, for a throw toward the basket or toward the fairway 30 m ahead. Room to stand is a half-meter circle 0.8 m behind the lie, free of obstacles, in bounds, and dry, on ground of 20° or less. (The circle may reach into a hazard; only the lie counts.) An open line is a flight's first 8 m, from 1 m up and rising at 9°, that meets no shrub, trunk, low crown, rock, wall, or rising ground. It is checked from the lie itself, so a release inside a low crown is not an open line, and it stops at the basket when the basket is nearer. Every obstacle counts as a quarter meter wider on both sides, the release's own offset, because relief does not know which hand will throw.
  - *The search* rings outward a quarter meter at a time, tries spots a quarter meter apart along each ring, and starts each ring straight back from the basket. A playable spot anywhere in reach beats a lesser one nearer by. Among playable spots, one with an open line to the basket beats a nearer one that is open only toward the fairway, if it is no more than 2 m farther. With nothing playable, the lie goes to the nearest spot with room to stand; with none of those, to the nearest clear one; and with nothing clear, the disc is played where it lies.
  - A putt that will be given gets no relief. Nor does a lie that is merely behind a tree.
  - `ObstacleRelief` (from `game`) says where the disc lay, where the lie went, what it was in, and which kind of spot it found. The numbers live in `TUNING.lie`.
- **Mando.** A ground track that crosses a mando's miss line costs one stroke and goes to the drop zone, or back to the previous lie if there is none.
- **Holing out.** `rest.inBasket` ends the hole for that player.
- **Gimmes.** If the disc rests in bounds within `gimmeM`, add one stroke and hole out. Set `gimme` on the outcome.
- **Tap-ins.** A disc at rest in bounds within 1 m of the pole is tapped in, whatever the gimme setting: one stroke, no swing. Nobody can take a stance against the basket, and a putt cannot start inside the chains. It sets `gimme` on the outcome and gives the `tapIn` callout in place of `gimme`. With gimmes off, every putt from a meter out still counts.
- **Pickup.** With `maxOverPar > 0`, a player who reaches par plus that many strokes picks up with that score.
- **Stroke play.** Low total wins.
- **Match play.** Low score wins the hole. `holesWon` tracks it. `Standing.detail` reads "2 UP" or "AS". The round may run all holes.
- **Skins.** Each hole is worth one skin. Ties carry over. `skinsWon` tracks it.
- **Practice.** One player, no totals that matter, and `retry()` puts the disc back.
- **Wind.** `rollWind(config.wind, seed)` sets the day. Each hole nudges heading and speed a little. `wind()` builds the field for the hole with the hole's exposure.
- **Stats.** Fill `PlayerStats` as throws resolve. A fairway hit is a tee shot on a par 4 or 5 that rests on fairway or green. C1X is 3.3–10 m. C2 is 10–20 m. A scramble is par or better after missing the fairway.
- **Callouts.** Fill `ThrowOutcome.callouts` from the result: `ace`, score names when holed, `parked` (rests within 3 m from outside circle 2), `chains`, `spitOut` (hit chains but not holed), `longPutt` (holed from beyond 10 m), `throwIn` (holed from beyond 20 m), `ob`, `water`, `mando`, `treeHit`, `brickHit`, `stoneHit`, `ironHit` (a railing or a post), `skip`, `bigDrive` (over 130 m), `fairway`, `gimme`, `pickup`.

## 10. Courses

A course is data: a `CourseDef` with 18 `HoleDef`s. `buildHoleWorld` turns one hole into a `HoleWorld`. The same world feeds physics, rules, AI, the hole map, and the renderer, so what you see is what you hit.

### Building a world

1. **Path.** Smooth `HoleDef.path` with a Catmull-Rom spline. Sample it every 2 m. Carry half-width, height, and bank along it.
2. **Bounds.** The box around the fairway plus a margin: 45 m in forest and urban, 70 m in links, desert, and highlands.
3. **Height.** A function valid everywhere: the path's height profile carried outward with a soft falloff, plus theme noise scaled by `terrain.roughness` (quieter on the fairway), plus cross slope from `bank`, plus features, minus water carving. A `heightfield` feature is surveyed ground: a grid of heights read bilinearly, zero at the pro tee. Flatten the tee pads and ease the ground inside the green. Rasterize into `grid.heights` at 1 m; `heightAt` reads the raster inside the bounds and the function outside.
4. **Surfaces.** Tee pads are `tee`. Inside the half-width is `fairway`. Within `greenRadius` of the basket is `green`. Sand circles are `sand`. Rocks and steep ground are `rock`. Water is `water`, with a sand or dirt bank. Beyond the fairway is `rough`, then `deepRough` or `forestFloor` under trees, by theme. A hole that knows where its grass is left long says so with `HoleDef.unmown`, a grid of mown and unmown ground: off the fairway an unmown node is `deepRough` and a mown one `rough`, however far from the lane. In the oak grove each trunk keeps a collar of `deepRough` a meter wide, where no mower reaches. Paved strips (`HoleDef.paving`) are `path`, with clean edges: pavement is drawn with a ruler. Break up every other edge with noise so nothing else looks that way.
5. **OB.** Rasterize OB polygons and water into `grid.ob`. Outside the bounds is OB.
6. **Trees.** Poisson-disc scatter by `vegetation.density` outside the fairway plus margin, thinned in clearings and thickened in groves. Then the singles. Sizes come from `SPECIES`; a single may carry a surveyed `height` and `canopy` instead. Never put a trunk within 3 m of a tee or 2.5 m of the basket, or in water. Build a spatial hash for `treesNear`.
7. **Walls.** Cut each `WallDef` into boxes no longer than 3 m, each standing on the ground under its middle, and leave the openings out: a gateway leaves no box, a window keeps the wall under its sill and over its head. A one-point wall is a square pillar: a lamp post, a gate pier, a standing stone, a stump. Under a wall the ground is `rock` (stone) or `path` (brick, railings, posts), so no grass grows through it; a `log` lies on the ground as it finds it. No scattered trunk stands within 1.5 m of a wall, and no boulder within 1 m. `wallsNear` reads a bucket grid over the box footprints and allocates nothing. Walls sit in the world, not in the renderer, so physics, rules, the caddie, the camera, and the map all see the same ones.
8. **Mandos, drop zones, and both tees.** The am tee sits on the path at `amTeeAt`.

Worlds are deterministic and cached. Building one should take well under a second.

### Themes

| | Forest | Links | Desert | Urban | Highlands | Savanna |
| --- | --- | --- | --- | --- | --- | --- |
| Feel | Wet old growth. Tight corridors. Ferns and moss. | Dunes by the sea. Wide and windy. | Canyon rims, washes, red rock. | A city park on an old ironworks. Lawns, paths, brick, and lamp posts. | Open moor under mountains. Heather, peat, granite, and stone walls. | An oak grove on a valley terrace. Field grass cut rough under mossy, low-limbed oaks, long grass and brush where the mower does not go, deadfall, creek woods all round. |
| Trees | fir, cedar, maple, alder, snag, shrub | pine, oak, shrub | juniper, pinyon, cottonwood near water, snag, sage | oak, maple, birch, cottonwood near water, shrub (clipped, as hedges) | pine, birch, alder near water, snag, shrub (gorse) | garry (Oregon white oak), fir, maple, alder and cottonwood near water, bramble and thicket (wild brush) |
| Ground off the fairway | forestFloor | deepRough (long fescue) and sand | dirt and rock | rough (park grass) and path | deepRough (heather) and rock | deepRough (long grass), rough where it is mown, and path |
| Default exposure | 0.25 | 0.95 | 0.7 | 0.45 | 1.0 | 0.4 |
| Relief | Rolling, with ravines | Low dunes and hollows | Big drops and mesas | Level lawns and landscaped mounds | Knolls, ridges, and glens | Level, or the surveyed ground |
| Walls | none | none | none | brick ruins, railings, lamp posts | dry-stone walls, standing stones | none |

Heather is ground, not bushes: on the moor `deepRough` is a carpet of it, and a disc in it is played where it lies. Only gorse (`shrub`) gives relief there.

### The courses

Each needs a clear character, a gentle start, a signature hole, and a strong finish. No two holes on a course should play alike. Mix straight shots, both dogleg directions, uphill, downhill, tunnels, open bombs, guarded greens, risk-and-reward carries, and island greens. Give every forced carry a bail-out.

One designed course stands at each difficulty, and the menu lists them easiest first: Foundry Park, Saltgrass Links, Cedar Hollow, Copper Mesa, Stag Moor. The first is the default. Champoeg Oak Grove is a survey, not a design, so the rules above do not bind it. It sits in the menu at difficulty 3, before Cedar Hollow.

- **Foundry Park** (urban, difficulty 1). Par 61: twelve par 3s, five par 4s, one par 5. A city park laid over an old ironworks. Short holes on wide lawns (half-width 12–18 m), specimen trees, paved paths that skip, a millrace and a boating pond with easy ways round, low brick ruins to throw over or through, lamp posts, and railings along the streets. Calm by default. The gentlest course: nothing here should cost a newcomer more than a stroke.
- **Stag Moor** (highlands, difficulty 5). Par 70: six par 3s, eight par 4s, four par 5s. Long holes over open moor, near the top of each par's range. Heather off every fairway, peat bogs (hazards), a loch and its burns, granite, dry-stone walls across the line, greens on knolls, a ring of standing stones, a few bent pines. Windy by default and fully exposed. The hardest course: it asks for placement in wind, and every carry still has a way round.
- **Cedar Hollow** (forest, difficulty 3). About par 62: eleven par 3s, six par 4s, one par 5. Tight fairways (half-width 5–9 m), a creek in play on four or five holes, one pond, two mandos, elevation up to ±12 m. Accuracy beats power.
- **Saltgrass Links** (links, difficulty 2). Par 66: eight par 3s, eight par 4s, two par 5s. Wide fairways (half-width 12–22 m), the sea along several holes, sand blowouts, pot bunkers, a few wind-bent pines. Wind is the hazard.
- **Copper Mesa** (desert, difficulty 4). Par 65: nine par 3s, seven par 4s, two par 5s. Long, with drops of 20–35 m on the signature holes, rock outcrops, dry washes, and hardpan that skips. A drop comes down as an escarpment, not a staircase: a lip, one or two cliff bands, ledges of different widths, and talus at the foot, different on each hole.

- **Champoeg Oak Grove** (savanna, difficulty 3). Par 58: fifteen par 3s and three par 4s, 2,100 m. The Oak Grove course at Champoeg State Heritage Area, Oregon, from the long tees. `src/courses/champoeg.ts` holds the layout in park meters (east and south of a fixed point): tees, baskets, and doglegs as the course's players have mapped them, hole names and mando trees from the tee signs. `src/courses/champoeg-survey.ts` holds what was measured: the ground on a 4 m grid and every tree with its height and crown (state lidar), and the roads, the bike path, the creeks, and the parking loop (OpenStreetMap). `npm run survey` builds that file (`tools/survey-champoeg.mjs`): it finds each tree top and crown in the canopy model, and moves the mapped creeks onto the lowest ground. The lidar also tells mown ground from long grass and brush: the survey file holds that on a 2 m grid, and each hole takes it as its `unmown` mask, so the lanes run through the meadows where the mower went. Under a crown, where the lidar sees only leaves, a node copies the nearest open ground, except that a shaded bank or a creek bottom is always brush. Brush under the crowns is grown in on that reasoning, and the stumps and fallen wood (`log` walls) are invented outright, hung on the surveyed trees by a fixed hash: no survey shows either. `localize` turns the park to each hole's own frame, so a tree that guards one hole is the same tree seen from the next. The road, the bike path, the parking loop, and both creeks are OB, as on the course map. Hole 10 is a par 4, as its tee sign has the long pin. Four holes (7, 9, 15, 18) have names of ours until someone reads their signs. The short tees sit on the line at the real short tees' distances. The balance ladder leaves this course out; the suite still measures it.

Length by par, from the pro tee, along the path: par 3 is 65–140 m, par 4 is 145–250 m, par 5 is 255–370 m. Downhill holes can run long; uphill holes short. The am tee is 12–25% shorter.

### Validation

`validateCourse` checks every hole: tee and basket on dry, in-bounds, gentle ground; length fits par; path stays inside the bounds; no trunk in the center third of the fairway unless it is a single; trees leave a flyable gap; the green is clear; a basket is reachable. Walls count: none within 3 m of a tee or 4 m of the basket; a wall over 2.5 m high closes the flyable gap except at its openings; and where a wall crosses the fairway there is a way over it (1.5 m or lower), through it (an opening 6 m wide or more), or around its end inside the bounds. `npm run validate` prints a table. Course authors also run the caddie bot over each hole (see `simulateRound`) and look at each hole map.

## 11. Rendering

The bar: a still frame should read as a photo of a real course at a glance. Flat colors, plastic shine, and toy trees miss it.

### Pipeline

- `WebGLRenderer`, sRGB output, ACES or AgX tone mapping, physically based materials, exposure set per environment.
- **Sky and light.** A CC0 sky-only HDRI from Poly Haven per theme and time of day lights the scene through PMREM and shows as the backdrop. A directional sun matched to the HDRI's sun casts cascaded shadow maps. Height fog tinted from the HDRI's horizon hides the far edge. If an HDRI is missing, fall back to the `Sky` shader. A clear sky photographed beside a sun it was exposed for is darker than the eye sees it, so the clear morning and midday skies carry more of their own light against the sun: shade stays readable and the sky is pale near the horizon. Golden hour on the park, the links, and the moor puts the sun low, ahead of play and to one side, with a warmer white balance and an amber glow along the horizon toward it; the desert and the forest keep their own golden hour. The fog's glow toward the sun lies along the horizon and fades as a view ray tilts down, so the overhead map shows none.
- **Post.** From three's own addons: ambient occlusion (GTAO), bloom held low, SMAA, tone map, and a faint vignette. Camera shake and depth of field belong to the camera director.
- **Hair and beards.** Hair is strand cards whose soft edges come from alpha to coverage, which needs the multisampled scene target (High and Ultra); below that the cards fall back to a cutout. Beards are blended shells on every tier, drawn inner layer to outer, and they write no depth, so ambient occlusion reads the skin under them and not a speckle of strands.
- **Quality tiers.**

| | Low | Medium | High (default) | Ultra |
| --- | --- | --- | --- | --- |
| Pixel ratio cap | 1 | 1.25 | 1.5 | 2 |
| Shadow cascades | 1 × 1024 | 2 × 1536 | 3 × 2048 | 4 × 2048 |
| Ambient occlusion | off | off | half-res | full |
| Bloom | off | on | on | on |
| Multisampling (scene target) | off | off | 4× | 4× |
| Grass blades | none | 20k | 60k | 120k |
| Full-detail tree range | 30 m | 50 m | 80 m | 120 m |
| Water reflection | horizon map | horizon map | planar 512 | planar 1024 |

- **Budget.** 60 fps at 1440p on High on a recent laptop GPU. Instancing for anything repeated. Frustum culling on. Dispose on unload.

### Assets

CC0 only, from Poly Haven (`api.polyhaven.com`). Each owner lists what they need in `assets/manifests/<owner>.json`; `tools/fetch-assets.mjs` downloads to `public/assets/` and resizes with `sips`. Keep textures at 1k, JPEG, quality near 75. HDRIs at 1k `.hdr` for light plus a 4k JPEG for the visible sky. The whole of `public/assets` should stay under 60 MB. Load per course, not at boot. (It stands near 66 MB, over the line. The urban and highlands themes may add ground and wall textures only, 5 MB between them, and no sky files.)

### Ground

- One mesh from `world.grid` at 1 m, plus a coarse skirt of rings out to about 850 m (3,600 m in the desert) from `world.heightAt`, so the world never ends in a cliff. The ring on the grid's edge is the grid's own vertices. A ring's vertices are a meter apart along it, but the next ring is a meter away at the bounds and hundreds of meters away far out, so the skirt can carry no detail finer than that gap. Each ring's heights are therefore filtered along the ring over its gap to its neighbors: the median, then a short mean. Rings closer than 2 m to their neighbors are left as the world has them. A cliff the rings cross, or a rim that wanders across one, is then drawn as one face and never as a row of fins a meter wide; a cliff or canyon that runs straight out from the bounds stays sharp. Ground within 5 m of a creek or a pond keeps the world's own heights, so a creek that runs on past the bounds keeps its channel. The far ground is only as steep as the world and the ring gap allow: an escarpment narrower than a few ring gaps is one sloping face without its ledges. Whatever stands on the far ground takes its height from the drawn skirt, not from `world.heightAt`.
- A splat shader blends photo-scanned ground by surface type: mown grass on fairway and green, long grass in rough, forest floor, dirt, sand, rock, and a concrete tee pad. Use albedo, normal, and roughness. Soften the seams. Break up tiling with a second scale and slow color drift. Darken and wet the ground at the water's edge.
- In open country (links, desert, moor) the edge where one surface meets another frays at about a meter, and its width varies along it, from crisp to a gradient over a meter or two; the grass blades follow the same edge. Forest and park ground keep their crisp mown edges. Level rock in open country shows through a thin skin of turf in fragments, never as a uniform patch; cliff faces stay rock. Bunkers, blowouts, and dry washes read as cuts: the sand under the near lip lies in its shadow, the far side shows a darker broken face, the floor is never one flat fill, and there is no rim line. A fairway is the line a player steers by, so on every theme it reads as its own band from the tee and from a lie; the desert's is paler than the soil around it.
- Instanced grass blades near the camera, tall in the rough and short on the fairway, swaying with the wind. Blade color is read inside each blade (centroid interpolation), so multisampling leaves no lone bright speck on a lawn.
- Water: reflective, with moving normals, a depth tint, and soft banks. The sea gets a far plane to the horizon. Water must read as water on every tier. High and Ultra mirror the scene. On a town hole with a pond, the mirror's pass raises the town's backdrop by what the pond's far bank would hide from the mirrored eye, so the reflection keeps the view's order: the park's tree line at the waterline, the town over it, where a true mirror would stand the houses on the waterline. The raise is for ponds only, never a creek or a canal, and it fades out as the eye looks down on the far bank (full to a tangent of 0.04, none past 0.07), so from high up or beside a small pond the mirror is the plain one. The ground is not raised: the lawn in front of the tree line stays hidden by the bank, as in a true mirror. Low and Medium have no extra pass: they reflect the sky over a horizon map built once a hole (how high the bank, the nearest crowns, and the tree line stand in 32 directions around each pond and creek), so a forest pond shows dark trunks and sky, not a green patch. What that map reflects is toned as a share of the sky behind it, by four rules that keep it close to the mirror's tiers: reflected land is lit by the whole sky and never by more than 1.25 times its mean, so toward a low sun a tree line stays dark in the water; its haze is the day's own, so a clear evening's far tree line stays dark and a misty morning's near wood pales; sky shows through the crowns in flecks and between the trunks in broken gaps, over about as much of the tree line as the mirror shows; and the far skyline past the hole stands on the land, at the water's level where the water itself runs to the hole's edge. Water is as calm on Low as on High: no hard-edged glints, nothing that flickers from frame to frame. A creek runs on past the hole's ground grid, so its horizon map keeps reading the world's own ground out there; in the open its banks reflect lit and its ripples break the bank's reflection with patches of sky, as the mirror does, and under trees it stays calm. A creek drawn fuller than it lies sees over its banks under trees too: only its ripples are calmed there, so it mirrors the wood over the bank and reads lighter than its own mud from a tee or a lie, as it does with the mirror. The sea reflects only its sky, and it lightens toward the horizon, where it meets the sky softly. A creek or burn is drawn fuller than it lies, a little near the camera and most of the way up its banks far off (from about 15 m to 55 m), so from a tee or a lie it shows as a sky-tinted ribbon, never an empty trench; only the drawing changes, never the water's place, its depth, or what counts as wet. Its far waterline carries a glint: a thin sky-lit line among the mirror's reflections on High and Ultra; without the mirror, a dim one in the color of the sky's haze, no brighter than a ripple, soft across its width, and broken in runs and flecks, never even dashes. Nothing drawn over the world for the player (the preview arc, the landing ring, the trail, lie markers) appears in the mirror. Seen from high overhead (the map), water is a slate blue under the sky's light, clearer at the shallow edge, and the mirror pass is skipped. Reeds grow in clumps with bare bank between them, at least 30% of a shore open; surf leaves thin, broken lace, not solid bands.
- OB lines: painted lines or rope with stakes along OB polygons. They must be easy to see.
- Hazards look like what their label says. A hazard labelled as a marsh is drawn as one, inside the painted line: a dark olive-brown sward, never a lawn's green; bare wet mud around its pans and in drifts between the stands; shallow pools that reflect the sky at a grazing angle; and sedge in ragged clumps of two sizes, taller in the clumps, shorter toward the edge, never on the mud or in the water. It is drawn from the region and its label, never from a hole number, and it changes nothing the rules or physics read. The hole map and mini map give a hazard its own fill.
- Backdrop, by theme: far ridgelines; a tree line (and round the oak grove a nearer wall of broadleaf woods, lumpy and uneven, standing over the fields); sea and headlands; a city's roofs, a works chimney, and a spire over the park's own trees; bare mountains with scree, a snow patch or two, and a far loch. The town and the moor's hills stand on the ground, not at infinity: each piece sits at its own distance, or just past the hole's edge if that is farther, at the height that keeps its drawn angle from a standing eye. So the ground in front hides its foot, it hides the ground behind it, a higher camera looks down on it, and its haze is the ground's own height fog along the ray. The desert's buttes and ranges stand where the ground's outer strip ends. No backdrop repeats one shape at an even spacing: a ridge of conifers varies in height, width, and gap, and a terrace of houses steps, changes its brick, and varies its windows.
- The oak grove is rough ground, never a lawn. Its fairway is the same field grass as everything else, cut a few times a year: paler and yellower than what is left, tussocky, with thatch lying in swathes and bare earth worn through round each tee and basket and in scuffs. There is no green to see, only the same cut. Its rough is the same grass longer and darker. What the mower leaves (`deepRough`) is knee-high grass under straw seed heads, which waves in the wind. Under the oaks the grass thins to last year's leaves and twigs. The fairway still reads as its own band from the tee, as it does when the real one has been mown.
- New themes are made from what is already here where they can be. The park is mown grass, park grass, and paving. The moor is cropped turf, heather in bloom (a carpet of low tufts over a dark ground, never bushes), peat, and grey granite; a hazard labelled as a bog is drawn as the marsh is, in peat's colors. Both reuse the forest and links skies with their own exposure, fog, and tint.

### Trees and props

- Trees from `ez-tree`, a few variants per species, drawn with `InstancedMesh` at two or three levels of detail. Trunk radius, height, and canopy must match the `TreeInstance` so collisions look right. Leaves need alpha-tested shadows and a little translucency. Sway in the wind.
- Shrubs, ferns, and sage as cheap instanced clusters. Wild brush (`bramble`, `thicket`) is grown as canes rooted across a patch of ground and in leaf to the ground, so a stand of them closes into one mass with no trunks showing. Ferns grow on the forest floor and in the forest's rough, clear of the fairway's edge, and in the oak grove's long grass wherever a crown shades it. A row of park shrubs standing shoulder to shoulder is drawn as one clipped hedge, as tall and as wide as the shrubs a disc meets, with any gap in the row kept.
- **The wood beyond the hole.** A wooded hole is ringed by drawn-only trees past its bounds, copies of the hole's commonest species tinted part way toward the hole's own crown color, so a forest never reads as a ribbon of trees on open hills. From the ground they are drawn out to 60 to 70 m by tier, thinning toward the edge of that reach; from above (the map) they fill the frame. They take no shadow and no reflection, and nothing can hit them: they stand where no disc is in play. They stand on the skirt as it is drawn. Each tree level is drawn after the nearer one, and all but the nearest after the ground, so what the near wood and the ground hide of the far trees is never shaded: the wood past the bounds costs 2% of the frame or less on High at Cedar Hollow 1 from the basket.
- **Oregon white oak** (`garry`). A crooked, pale, mossy trunk that forks low into a few heavy limbs, each kinking out and up to a broad, open crown with the wood showing through it. The crown starts at a fifth to a third of the tree's height, so limbs hang over a lane at throwing height.
- **Moss.** Fir, cedar, maple, and alder carry moss on their trunks: patches at the foot, more on one side, thinning out upward over a meter or two with a ragged edge, never a coat and never a line.
- Nothing solid is drawn where a disc can land unless a disc can hit it: no fallen logs or boulders for looks alone. Deadfall is a wall of kind `log`, drawn from its own boxes (`deadfall.ts`): a run is one round of old wood lying along the ground, mossy on top, with a pale broken end; a one-point log is a sawn stump.
- Rocks from displaced icospheres with a rock material.
- **Walls.** Drawn from `world.walls`, box for box, so what stops a disc is what shows and an opening looks as wide as it plays. Brick: coursed red brick under a stone coping. A brick wall with a free run end is a ruin: each broken end steps down irregularly in columns of whole and half bricks, lowest at the very end, with a loose brick left on a step here and there; a short wall standing alone breaks back at most a quarter of its length at each end; within about 4 m of a broken end a coping has fallen here and there, and the rest of the wall keeps a clean, continuous coping. A square brick pillar at least 6 m tall and four times as tall as it is wide is a works chimney: a plinth under a stone band, a slightly tapering shaft, a corbelled cap round a black flue, and soot from the cap down. Stone: dry-stone, battered from the foot to a narrower head, under a row of upright copes that weather darker than the face. Where a run steps down a slope, the drawn top runs as one line along the ground at the wall's height, never more than 0.15 m above or below a box's own top, and the foot follows the ground. A free end is rounded off and slumps a little, its face leaning in no more than 4 cm, so an opening still looks as wide as it plays. A one-point stone wall at least 1.75 times as tall as it is wide is a standing stone, never square; a squatter one is a cairn, loose stones heaped broad at the foot, every stone inside its box. The ground under a wall is drawn bare to its full footprint, a chimney's square footing included. Railings: black iron bars on a low kerb, thin enough to see the street through. Posts: cast-iron lamp posts, lit at golden hour and under cloud. Railing iron is real geometry within 24 m, with thin parts kept a pixel wide, and a filtered see-through card beyond, so a railing holds at any distance on every tier. A hole's walls are one merged mesh with a material per vertex: a few draws in all, with shadows. Birch bark is painted in the shader, white with dark lenticels, over an existing bark set.
- **Basket.** Built to the `BASKET` dimensions: galvanized pole, wire tray, two tiers of chain links, a yellow band with the hole number. Chains swing and settle when `hit` is called.
- **Disc.** A lathe profile per class: tall blunt putter, wide sharp driver. Slightly translucent plastic with a foil stamp. Every catalog disc is distinct at a glance by color.
- **Tee.** A concrete pad, a tee sign with the hole number, par, and length, and a bench or post nearby. A forward tee's sign carries the hole number and its name in full ("Amateur tee"), with its own distance.

### Wildlife

Each hole has animals that live their own lives and notice the golfer and the disc (`src/render/wildlife`). They are scenery: nothing living stops a disc, and physics and rules never read them.

- **Cast by theme.** Forest: squirrels, robins, juncos, crows, mallards on a pond, black-tailed deer. Links: gulls, rabbits, sanderlings, and pelicans in lines over the sea, afloat, standing, and fishing. Desert: a hawk, ravens, quail, lizards, a jackrabbit, mule deer. The park: squirrels, robins, sparrows, crows, mallards on the pond, a rabbit at the lawn's edge, and no deer; park animals are tame and let a golfer come closer. The moor: red deer (stags and hinds), a mountain hare, red grouse in the heather, ravens, a buzzard overhead. The new themes re-dress the kinds that exist; they add no new models.
- **How many.** Counts rise with the quality tier, 36 animals a hole at most; Low drops the many-small kinds. Deer stand on twelve holes in eighteen, the same twelve every time.
- **Noticing.** Each kind looks up, then moves off, at its own distances from the golfer and from a flying disc. Nothing is ever within half a meter of a disc in the air, and no deer within two: an animal gets clear in time, without a shove of more than 0.3 m in a frame at normal speed.
- **Deer** are wary. They watch a golfer from 35 m and leave at 20. A group is placed where it can be seen from the tee or the landing area, 40 m or more from the golfer. No two that are not fleeing stand within 1.2 m of each other: one walks clear at once. On the moor the red deer always part. Of the two, the one that can get clear soonest turns where it stands and walks straight out, on a line that goes no deeper into brush, a ring, the bounds' margin, a wall's keep-out, water, or a bog than it already is. Only when no such line exists may it step into a wall's keep-out (never nearer the wall than 1 m), and then cross a ring, stopping no deeper in one than it started. Two cases are slower than the rest, at up to 3 s: a deer that starts inside a wall's keep-out bolts before it parts, and three deer on one spot get in each other's way. The forest's and the desert's deer part as they always have, so those courses play exactly as before; there two deer can, rarely, be left standing inside each other. To a deer, a shrub or any crown that starts under 1.2 m is brush, and it never stands, grazes, or walks inside one.
- **Walls.** Animals do not live near walls: nothing on foot stands, feeds, or walks within 3 m of one, and no deer within 6 m, so none is ever caught between a wall and a disc. A crow or a raven may perch on top of a wall or a standing stone. A fleeing animal that meets a wall turns along it, and none is ever inside one.
- **The game clock.** The director tells the hole how fast the clock runs (`HoleView.setPace`): 1 in normal play, 4 while a flight is hurried. Wildlife keeps to that clock and never guesses it from how the disc moves.
- **Cost.** Instanced, a few draws a kind. Deer cast shadows out to 90 m, where they are placed to be seen; other animals by their size. The sim's step stays under half a millisecond.

## 12. Characters

Golfers are built at load from a `GolferDef`: data plus, for friends, a face photo. Nothing is modeled by hand. This is what lets a friend become a golfer from a photo and a few numbers.

Two renderers share one rig and one motion system. The game uses the realistic one in `src/render/human`: the MakeHuman project's CC0 base mesh, shaped per golfer by its shape targets, with photographic skin tinted to `skinTone`, real eyes, clothes grown as shells from the body, fitted CC0 hair and shoes, and hats and glasses fitted to each skull. `tools/human-import.mjs` rebuilds its assets in `public/assets/human`. The first renderer in `src/render/character` builds bodies from signed-distance fields. It is the fallback when those assets cannot load, and `?bodies=first` forces it.

- **Body.** One skinned mesh, shaped by `GolferAppearance`: height, build, muscle, shoulders, hips, chest. Real human proportions. Smooth joints. Hands that can hold a disc.
- **Clothes.** Layered geometry or painted regions for each `TopStyle` and `BottomStyle`, with cloth-like shading. Shoes and socks.
- **Head.** A shaped head with ears, nose, brow, and jaw. Hair meshes for each `HairStyle`, facial hair, headwear, and eyewear. Without a photo, paint the eyes, brows, and mouth onto a face texture in the golfer's colors.
- **Photo faces.** With `appearance.face`, first shape the head to the person: solve the face-shape targets so the mesh's eyes, mouth, chin, and jaw sit where the photo's landmarks and contour put them. Then lay the photo on it, masked to the jaw contour, feathered into the skin, and tinted to `skinTone`. The photo's own colors are never trusted. Nor is its light: plain skin keeps the photo's fine grain but little of its blotches (stubble, creases, the shade of a brim). Where a facial-hair style grows, the photo's own beard is flattened to skin, because the beard part draws it there, right up to the lips: a beard closes round the mouth it is drawn on, with no ring of bare skin, and a friend's style is the one that matches their photo (a moustache joined to a chin beard is a goatee). The head's mouth is closed, so a photographed grin is rebuilt as closed lips in the photo's own lip color, relaxed, with the corners level and no crease turning them down. This must hold up in the portrait and in the behind-the-back camera.
- **Dark skin in shade.** In shade a dark skin tone falls in the toe of the tone curve, and without help the face goes black. So skin turned from the sun carries a sheen of the scene's own sky, read along the reflection and tinted with the skin's own color: the face reads as brown with a cool cast, and brow, nose, cheek, and jaw separate. It goes by how far the skin is turned from the sun, not by cast shadows, so a visor's shadow on a sunlit face gets none. Where the reflection looks down (under the brow, the eyes, the nose) it sees the ground, which is lit: there the sheen takes the brightness of the image light's lower half, in the sky's color, so the underside of a brow or a nose is darker than the cheek but never a black patch. That part fades where the skin turns edge-on, so the jaw's edge does not glow, and it leaves alone the undersides of a face turned to the sun. The sheen fades out where the sun is not most of the light (under overcast the diffuse light already shows the face). Under trees it drops to 0.7, no further: the renderer keeps the sky's diffuse light on every golfer there, so a dark face keeps about the place beside a pale face that it has in open shade. It rises toward grazing angles only as rough skin does. Only dark tones get it: full at a linear luminance of 0.04 of `skinTone`, none from 0.13. Sunlit skin and every lighter golfer look exactly as they did. Its strength is set so that at midday on the links, on High, a dark face in the sun is at least 1.7 times as bright as the same face in shade: shade still reads as shade.
- **Reactions.** Each golfer has a personal set of celebrations and frustrations (`GolferDef.reactions`), drawn from a shared library, with one signature move nobody else has. After a made putt the camera shows the chains, then the golfer.
- **Motion.** Keyframed in code and scrubbed by `setThrowPose`: a backhand with an x-step and reach-back, a standstill approach, a forehand, an overhand, and a staggered-stance putt. Each has an address pose, a backswing that follows the swing meter, and a forward phase with a clear release at `THROW_TIMING[...].releaseT`. Clips: idle, celebrate, fist pump, dejected, shrug, wave. Left-handers mirror.
  - *The backhand.* The off arm stays compact from address to finish: elbow bent, the hand loose in front of the hip and below the ribs, turning with the torso, never out to the side. The disc comes round the body and joins the throw line a few frames before release, and the hand pulls along that line through release. After release the throwing arm carries on out to the side and settles low with the elbow soft. Nobody finishes with both arms spread.
  - *Short backswings.* The backswing follows the meter, so at the power lock it has stopped early on most throws. The director then finishes the reach-back to its top before the forward swing, whatever the power, so every throw in play comes forward from the full reach-back and the hand is at the release socket at the release time. Anything that scrubs a throw straight from a short reach-back into the forward phase (the debug scenes do) gets a blend into the full motion over the first third of the forward phase, with no jump at either end.
  - *Tests keep it honest.* Hands stay clear of the other arm, the disc, and each golfer's own hips and waist as built and clothed; joints do not snap; the release socket does not move when a motion is retouched.
- **Portraits.** `renderPortrait` draws a head-and-shoulders shot on a plain backdrop for menus. A golfer with `portrait` set shows that photo instead.

### Custom golfers

Friends live in `src/data/friends.ts` as `FRIENDS`, each a `GolferDef` with `custom: true`. `GOLFERS` is the roster followed by the friends. Menus list friends first.

To add one:

1. Run `swift tools/golfer-face.swift --input <photo> --out-dir public/golfers/<id> --overlay shots/<id>-overlay.png`. It finds the face on this machine with Apple's Vision framework and writes `face.jpg`, `face.json` (landmarks and jaw contour), and `portrait.jpg`. Check the overlay. Use the override flags when a dot is off.
2. Add a `GolferDef` to `FRIENDS`: appearance from the photo, `appearance.face` from `face.json`, and `portrait`.
3. Say how they play: `friend()` takes an optional last argument with attributes that sum to 450, a bag of ten, the putter, the hand, the style, and a bio. Left out, the friend gets 75 across the board, the all-round bag, and a right-handed backhand.
4. Give them reactions: a block in `reactions`, with a signature move of their own.
5. Run `npm run faces` to bake the photo face, add the new id to the tests that pin the friends list, and run `npm test`.

`npx tsx tools/playtest.ts --golfer <id>` plays bot rounds as any golfer, friends included, to check a new set of attributes.

The photo's colors are not trusted. `appearance.skinTone` is the truth, and the renderer tints the face to match. Photos of people stay on the machine: crops only, no uploads. Use first names, an empty nickname and hometown, and a bio that invents nothing.

## 13. Cameras and effects

The camera director blends between `CameraShot`s, stays above the ground and out of trunks and walls, and never makes the player wait: every scripted move can be cut short. A wall never stands between the camera and the golfer at the lie, or between the camera and the disc for more than a moment: the camera rises to look over a low wall and comes round or in front of a high one.

- **Flyover.** A spline from the basket back to the tee, low and wide, about six seconds.
- **Aim.** About 5 m behind and 2 m up, golfer low in the frame, the aim line down the middle. On a slope the golfer's feet, at the start of the run-up, sit no lower in the frame than they do on level ground, so an uphill lie never leaves only a head showing. Putts sit lower and closer, with the golfer to one side and the basket standing clear beside them: the chains are never behind the golfer, and the line reads from the hand to the basket.
- **Target.** High above the landing ring, looking down the line.
- **Flight.** Hold behind the release for a beat, then chase the disc, easing in. Near the ground, swing to the side for the landing. For putts, stay behind the golfer and frame the basket.
- **Hold and orbit.** The resting disc with its distance to the pin; the basket after a make; the golfer for reactions.
- **Effects.** The preview arc as a thin ribbon that fades with distance; a landing ring and rest marker on the ground; a flight trail in the player's color; lie markers for waiting players; the putt line. Shake on trunk hits and big chain hits, scaled by intensity.
- **Ghosts.** Each effect also draws a faint ghost where a rise, a trunk, or a wall hides it, so a landing spot behind cover still shows. Ground close to the camera is the exception. Where the hole's ground within 25 m of the camera hides an effect, there is no ghost, and the ghost fades back in by 50 m. From a rim tee the landing spot below the lip is then never painted on the turf at the golfer's feet, and the line never seems to come back toward the thrower; the HUD's carry and the map still say where the disc lands. The test runs on the CPU against the ground's heights, so every tier shows the same, and only when the camera or the effect has moved. The camera does not rise to show the drop.

## 14. UI and HUD

### House style

- **Colors.** Off-black `#343231`, off-white `#FAF9F6`, and one accent, lime `#32CD32`. Lime is for the thing that matters now: focus, the active player, the sweet spot. Lime text goes on off-black only. On off-white, text is off-black and lime is a fill or a rule.
- **Type.** Serif throughout: `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`. Tabular lining figures for numbers. Body at 16 px or more; HUD numbers at 20 px or more.
- **Shape.** Solid panels, square or barely rounded corners, firm rules. No gradients, glows, or glass. Links are underlined.
- **Motion.** Nothing may add latency. Screens switch at once. No fades or slides between a press and its result. The swing meter and flight are the only moving parts.
- **Access.** High contrast. A thick lime focus ring. Never color alone: pair it with a label or a shape. Everything works by keyboard and by gamepad. Honor `prefers-reduced-motion` by turning off camera shake.
- **Voice.** Short sentences made of short phrases. Plain words, with a rare ten-dollar word for spice. Oxford commas. No exclamation marks. "Parked." "Chains." "Out of bounds. One stroke." "Tempest, flat, right edge. It fades home."

### Screens

- **Title.** The name, "Press any button."
- **Main.** Play, Play online, Practice, Settings, Controls.
- **Setup.** The courses as a list, easiest first, each with its difficulty in pips, over a card for one course (location and theme, par, length, difficulty, blurb, and a hole map of the signature hole). Moving the focus through the list previews a course on the card and changes nothing; confirm picks it, and the picked course is marked by more than color. Nobody changes course by walking past the list. Then holes (front nine, back nine, all eighteen, or a custom range), mode, wind, time of day, and gimme distance. Any device drives it. Its main button is "Next: players", where the focus starts. Every row keeps room for the picked course's mark, so the names stand in one column whichever course is picked, and stepping into the list from outside lands on the picked course.
- **Players.** The lobby. Nobody picks a device from a list, because a person holding a controller cannot see its number. A device joins by pressing (A or Space) and takes the next of four slots; that controller buzzes, and a slot lights while its device has anything held. Each slot answers only to its own device, and everyone picks at once: golfer (friends first), then swing mechanic, difficulty, tee, and a name if wanted. Confirm readies a slot; when every joined slot is ready, the next confirm starts the round. One device can add more players for pass-and-play. Modes set limits: practice one, match play two, skins two to four, stroke play one to four. The lobby remembers each slot's last picks but never joins anyone by itself.
- **Online.** The room before an online round. The host reaches it from Setup (opened by Play online, where practice is not offered); a guest lands on it by opening the invite link (`?room=<code>`). On the left, this player's own picks: golfer, swing, difficulty, tee, name. On the right, the invite link with a Copy button, and the seats in join order, each Host, Ready, Picking, or Open. A guest's main button is Ready, which locks their picks; the host's is Start round, live once every guest is ready and the mode has its players. Any device drives it, and the device last touched there is the one that plays the round. Back leaves the room; when the host leaves, the room closes for everyone. After a round the results lead back here with the same people.
- **Loading.** A bar and a line of text.
- **HUD.** Top left: hole, par, length; the player's name, score to par, throw number, and what the throw is for. Top right: wind arrow and speed; the mini map. Bottom left: the disc card with name, class, and flight numbers. Bottom center: lie, distance to the pin, elevation; the swing meter while swinging; the putt make chance. Bottom right: style, shot, hyzer, launch, and nose readouts, then control hints for the active device. During flight: distance, height, and speed. A standings strip for multiplayer. The map draws the bounds as a dashed line over dry ground only: the sea or a creek that runs on past the bounds gets no fence. Past the bounds it keeps a dimmed relief of the ground, easing out from the edge's own color, never a flat fill.
- **Hole card, callouts, hole summary, scorecard, pause, results.** Results show the final table, a winner line, and each player's stats. The hole summary and the scorecard opened from it close only on confirm or a click, never on Back. While pause, the scorecard, or the summary is up, the HUD's bottom panels hide. Outcome lines lead with the score name when a hole ends, and name the miss after a poor or shanked swing ("Late. Shanked."). The scorecard measures from the am tee when every player plays it, otherwise from the pro tee.
- **Settings.** Units, graphics quality, resolution scale, adaptive resolution, volumes (master, effects, ambience, music), rumble, camera shake, flight trail, fast play, and the performance overlay (also F3, or `?perf=1`).
- **Controls.** The binding table for keyboard and for gamepad.

## 15. Input

One action layer over keyboard, mouse, and up to four gamepads (standard mapping). Each player is bound to the device they joined with. Menus accept any device, except the Players lobby, where each slot answers only to its own. Hints show glyphs for the device in use. In a round the HUD names the device that plays each turn, and that controller buzzes when its turn starts.

| Action | Keyboard and mouse | Gamepad |
| --- | --- | --- |
| Aim left and right (`aimX`) | A and D, or ← and → | Left stick |
| Fine adjust (`fine`) | Hold Shift | Hold LT |
| Look around (`lookX`, `lookY`) | Right-drag | Right stick while holding LB |
| Disc next and previous | E and Q, or the wheel | RB and LB (tap) |
| Throw style | F | X |
| Shot type | T | Y |
| Hyzer more and less | ] and [ | D-pad right and left |
| Launch up and down | ↑ and ↓ | D-pad up and down |
| Nose up and down | . and , | LT plus D-pad up and down |
| Target view (hold) | V | RT |
| Hole map | M | View |
| Scorecard (hold) | Tab | Left stick click |
| Caddie reset | C | Right stick click |
| Swing, 3-click | Space or left click | A |
| Swing, analog | Left-drag down, then flick up | Right stick down, then up |
| Next, skip, or fast-forward | Enter | B |
| Retry (practice) | R | View, held |
| Pause | Esc | Menu |
| Menus | Arrows or WASD, Enter, Esc | D-pad or left stick, A, B |

Dead zone 0.15. Rumble on chains, trunk hits, and a perfect swing when `settings.rumble` is on. Handle connect and disconnect at any time. If a player's pad drops during a turn, pause and say so. During loading, the hole summary, or the results, only say so. A turn whose pad is still gone names the missing controller, and the first confirm on any other connected device takes over that seat for the rest of the round.

## 16. Audio

Nothing long is synthesized on the frame: the basket's sounds and the beds' far calls are rendered in a worker from the voice's seed (the same samples), and the noise bank builds in the background before the first bed plays.

Every sound effect and ambience is synthesized with Web Audio. No samples. The soundtrack is the one exception: recorded music, public domain (CC0) only.

- Soundtrack: a menu theme and a round playlist, streamed, never decoded whole, and not requested until music is wanted. `setMusic('menu' | 'round' | null)` crossfades between them. The default level sits under the effects so the chains ring over it. `assets/manifests/music.json` lists the tracks; `npm run music` re-fetches them, checks each license page, measures loudness, and writes `public/assets/credits/music.md`. Swap a track by editing the manifest.

- Ambience by theme: wind through firs and a creek; surf and gulls; dry wind and a far raven; a city park's far traffic hush (steady, with no engine notes), light air in broad leaves, sparrows in short bursts, and now and then a far church bell or a dog a few streets off; moor wind over heather, a curlew, a burn, and now and then a stag far off, always under the wind. Wind level follows wind speed.
- Nothing in a bed may pulse or repeat at a rate an ear can follow. A filter that moves is driven by slow band-limited noise, never by sine oscillators, and is held inside a safe range. Looped noise runs 15 s or longer (the beds use 23 s). The forest creek once swept its band on three sines over a two-second noise loop, and throbbed at 4 Hz.
- The disc: a snap at release, a whir in flight that follows speed and pans with position. The whir fades by itself if nothing refreshes it for a moment, so it can never be left on.
- Nobody on the build can listen, so sound is checked by measurement. `node tools/audio-capture.mjs` records each bus (master, effects, ambience, music) in headless Chrome through the engine's debug handle (`window.__aceAudio`), and reports levels, the modulation spectrum, and any repeat. Run it after changing a bed: no modulation peak 6 dB over its neighbors from 0.2 to 30 Hz, and no repeat inside 20 s.
- Hits: a woody knock for trunks, a rustle for foliage, a thud by surface for ground, a scrape for skips, a splash, a rock clack. Walls: a hard, dead clack for brick and stone; a short ring for a railing or a lamp post.
- The basket: chains are a burst of bright, inharmonic, short-decay partials, heavier with intensity. A dull clang for the cage, a ping for the pole, a clank for the band.
- The meter: a soft lock tick, and a brighter one for a perfect swing.
- The gallery: light claps for good shots, a cheer for an ace, a groan for a spit-out. Sparse.
- UI: three quiet ticks for move, select, and back.

## 17. Game flow

No stall between holes: the next hole is made while the current one is played and behind its summary. Its world is built a few milliseconds a frame. The preview worker makes, from its own copy of the world, everything that is plain data: the ground's geometry, the splat data, the water's horizon map and surface, the tee sign map's ground, the wood past the bounds, the wildlife's habitat, and where the ferns and reeds grow. The ground is asked for before the pieces: the wood past the bounds stands on the skirt the ground's job has just made, and makes the skirt's heights itself, a ring a step, only when none is there. The build waits at most 2.5 s for the worker, then makes what is missing itself, with the same result. The view is built in pieces paced to 4 ms a frame (16 ms on the loading screen between holes, and 50 ms on the round's first, where the scene is not drawn); then its shaders are compiled and its textures and buffers uploaded before it shows. Programs compiled in a round are kept until the round ends.

No stall at the start of a turn: the mini map's ground for a hole is painted a few rows a frame during the flyover, so a turn's first frame only copies it; the turn's HUD is written in that first frame; and each golfer's reach is simulated while the round loads.

`tools/hitch.mjs` measures the worst frame at each of these moments with the frame-rate limit off. The targets, in its main-thread time: under 50 ms for every frame of the next hole's build, and under 20 ms at the start of a turn. Main-thread time leaves out waits on the GPU process. With those left in (`--no-drain`), one frame of 150 to 250 ms remains behind the summary, where the next hole's programs are first used, and a 54 ms texture upload remains in Cedar Hollow's flyover.

The director (`src/app`) owns the frame loop and the sequence. It reads input, runs the round engine, calls physics, and drives the renderer, cameras, UI, and audio.

1. **Boot.** Show the title at once. Load settings. Create input, UI, and audio. Create the renderer when first needed.
2. **Menu.** The UI emits `startRound`.
3. **Load.** Build the world for the first hole, load the theme's assets, build the hole view and the golfers. Show progress.
4. **Hole intro.** Flyover with the hole card. Any press skips. `fastPlay` skips it.
5. **Turn.** Place the golfer at the lie. Ask the caddie. Then loop:
   - **Aim.** Read input, update the setup, recompute the preview, feed the camera and the HUD.
   - **Swing.** Run the player's swing controller. The golfer's backswing follows the meter. A cancel returns to aim.
   - **Release.** Call `computeRelease` and `simulateThrow`. Play the forward motion; start the flight at `releaseT`.
   - **Flight.** Play the samples back in real time. Fire sounds, shake, rumble, and chain hits from the events. Show live distance. Holding skip runs at four times speed.
   - **Outcome.** Call `resolveThrow`. Show callouts, the distance thrown, and the distance left. Play the golfer's reaction. Any press moves on.
6. **Advance.** Next turn, the hole summary and scorecard, the next hole, or the results.
7. **Pause** at any time: resume, scorecard, settings, controls, restart, quit.

Hot-seat rules: show whose turn it is, in their color, and read only their device during aim and swing.

### Online rounds

An online round has no server. `src/net` joins up to four browsers in a room named by a six-character code, which the invite link carries. The browsers find each other through public relays and then talk directly (WebRTC data channels, by way of the Trystero library, loaded only when a room opens). `?net=local` swaps that for a BroadcastChannel between pages of one browser, for tests and for working offline.

- **The lobby has one authority, the host's screen.** A guest sends `hello` with their picks; the host answers everyone with the whole lobby; `start` carries the one `RoundConfig`, seed included, and which screen owns each seat. Messages carry a protocol version, and a guest on another build is turned away with a line that says to reload.
- **The round has none.** Every screen runs the whole round itself with the same config, through the same director. The director gets a `RoundLink` (`RoundOptions.net`) and treats a seat the link calls remote the way it treats a bot's: the swing is played back, not read from a device.
- **Only throws cross, and they cross as flights.** When a player releases, their screen sends the setup, the swing, and the simulated flight itself (samples, events, rest). The other screens replay that swing on the meter and fly that flight, then resolve it through their own round engine. Nothing depends on two machines simulating alike: the disc rests where the thrower's screen says it did. Throws are numbered from zero, a screen plays them in order, and one that arrives early waits. A throw for the wrong seat means the screens disagree, and the round stops with an error rather than play on apart.
- **Aim crosses too, a few times a second**, so the others see the golfer turn and the line move. It is display only.
- **Next is shared.** An outcome holds on every screen until any player presses Next, and that press moves every screen on, as any controller's does on one screen; the same for skipping a flyover and for Continue on the hole summary. A screen that watched the throw reaches its outcome a beat after the thrower's (it replays the swing first), so another player's Next waits there until the result has shown, and the celebration after a make. Fast play still moves its own screen on alone, and a next throw that has already arrived moves a waiting screen on too.
- **Pause is each screen's own.** A screen that falls behind catches up from its queue; the round waits only for the player whose turn it is.
- **Someone who leaves is not waited for.** Their seats pass to the screen that owns the lowest seat still connected, which every screen works out alike, and that screen's device plays them. The heir waits two seconds first, and every screen sends its latest throw again, so a throw made on the way out still reaches everyone. A round under way cannot be joined.
- **No Restart online.** Results lead back to the room, which stays open for another round.

The swing button never moves the game along. Next, skip, and fast-forward live on their own button (B, or Enter), which does nothing during aim, so a second press can never start a throw. Any player's device may press it. A new turn also ignores the swing button until that player has let go of it and a short beat has passed.

## 18. Data

### Discs

All 175 g except putters at 174 g. Diameters: putters 0.212 m, midranges 0.217 m, drivers 0.211 m. Rim width grows with speed, from 0.010 m to 0.023 m. Makers are fictional.

| id | Name | Maker | Class | Speed | Glide | Turn | Fade | Color |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| anchor | Anchor | Tidewater | putter | 2 | 3 | 0 | 1 | `#F2F0E8` |
| wisp | Wisp | Tidewater | putter | 2 | 4 | −1 | 0 | `#F4C542` |
| bulwark | Bulwark | Ironwood | putter | 3 | 2 | 0 | 3 | `#3B5BA5` |
| compass | Compass | Ironwood | midrange | 5 | 5 | −1 | 1 | `#E4572E` |
| keystone | Keystone | Ironwood | midrange | 5 | 4 | 0 | 3 | `#6C4AB6` |
| drifter | Drifter | Tidewater | midrange | 4 | 5 | −2 | 0 | `#7BC8F6` |
| ridgeline | Ridgeline | Northfork | fairway | 7 | 5 | −1 | 2 | `#2E9E5B` |
| switchback | Switchback | Northfork | fairway | 7 | 6 | −3 | 1 | `#FF8FB1` |
| talon | Talon | Ironwood | fairway | 9 | 3 | 0 | 4 | `#B3202A` |
| kestrel | Kestrel | Northfork | fairway | 9 | 5 | −2 | 2 | `#F28C28` |
| feather | Feather | Tidewater | fairway | 6 | 5 | −4 | 0 | `#C9F0C1` |
| javelin | Javelin | Ironwood | distance | 10 | 4 | 0 | 3 | `#1F6F78` |
| halcyon | Halcyon | Tidewater | distance | 10 | 6 | −2 | 1 | `#9AD1D4` |
| mirage | Mirage | Northfork | distance | 11 | 5 | −3 | 1 | `#D96BFF` |
| tempest | Tempest | Northfork | distance | 12 | 5 | −1 | 3 | `#2D7DD2` |
| monolith | Monolith | Ironwood | distance | 12 | 3 | 0 | 4 | `#4A4A4A` |
| zephyr | Zephyr | Tidewater | distance | 13 | 6 | −2 | 2 | `#FFD23F` |
| gale | Gale | Northfork | distance | 13 | 4 | −1 | 3 | `#00A6A6` |

### Golfers

Six attributes, each 40–99. Every golfer sums to 450.

| id | Name | Nickname | Hand | Style | Pow | Acc | Ctl | Putt | FH | Scr |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mara | Mara Okafor | The Surveyor | right | backhand | 68 | 92 | 84 | 78 | 62 | 66 |
| dane | Dane Halvorsen | Cannon | right | backhand | 95 | 66 | 64 | 68 | 80 | 77 |
| priya | Priya Raman | Deadbolt | right | backhand | 64 | 76 | 78 | 95 | 67 | 70 |
| tomas | Tomás Vega | Sidewinder | right | forehand | 82 | 72 | 70 | 70 | 95 | 61 |
| june | June Castellanos | Houdini | right | backhand | 74 | 70 | 76 | 76 | 70 | 84 |
| bo | Bo Whitaker | Steady | right | backhand | 75 | 75 | 75 | 75 | 75 | 75 |
| ingrid | Ingrid Solheim | The Sculptor | right | backhand | 70 | 80 | 95 | 72 | 68 | 65 |
| kofi | Kofi Mensah | Southpaw | left | backhand | 86 | 78 | 70 | 66 | 72 | 78 |

Looks should differ in height, build, skin tone, hair, and kit, so each golfer reads from behind at a glance. Heights from 1.60 m to 1.96 m. Write a two-line bio and a hometown for each. Ten discs each: every bag has two putters (one is `putterId`), two or three midranges, two or three fairway drivers, and three or four distance drivers, picked to suit the golfer. Slower arms carry more understable drivers.

The four friends (`src/data/friends.ts`), as power, accuracy, control, putting, forehand, scramble, each summing to 450: Marcus 88, 67, 67, 66, 81, 81 (the biggest arm on the roster); Nathan 75 across the board (left-handed); Caleb 80, 65, 65, 80, 80, 80 (the least accurate and the least steady); Daniel 70, 70, 70, 90, 75, 75 (the best putter). With the skilled persona on Amateur each scores within a tenth of a stroke of the roster mean.

Player colors, in order: `#32CD32`, `#F2A541`, `#5AB1F2`, `#E86A92`.

### Difficulty

| id | Label | Meter speed | Sweet spot | Error scale | Noise scale | Wind scale | Preview | Putt assist | Caddie auto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| rookie | Rookie | 0.75 | 1.6 | 0.65 | 1.0 | 0.6 | full | aimAndLine | yes |
| amateur | Amateur | 1.0 | 1.0 | 1.0 | 1.0 | 1.0 | full | aimAndLine | yes |
| pro | Pro | 1.2 | 0.75 | 1.3 | 1.1 | 1.0 | noWind | line | yes |
| tour | Tour | 1.4 | 0.55 | 1.6 | 1.2 | 1.0 | landing | none | no |

Amateur is the default. Gimmes default to 3 m. Pickup defaults to par plus four.

### Wind presets

Speed ranges in m/s at 10 m: calm 0–1.5 (gust 0.1), breezy 2–4.5 (0.3), windy 5–8 (0.4), gusty 4–9 (0.9).

### Bot personas

| id | Timing SD (ms) | Power SD | Path SD | Tempo SD | Aim slip chance | Aim slip (deg) |
| --- | --- | --- | --- | --- | --- | --- |
| novice | 75 | 0.07 | 0.45 | 0.50 | 0.35 | 6 |
| casual | 45 | 0.045 | 0.30 | 0.35 | 0.15 | 3 |
| skilled | 28 | 0.025 | 0.18 | 0.20 | 0.05 | 2 |
| expert | 16 | 0.015 | 0.10 | 0.12 | 0 | 0 |

A persona presses the swing button at the right moment plus Gaussian error, through the real swing controller. The novice also holds the power press late or early more often.

### Constants

`core/constants.ts` holds: `TITLE = 'Ace Run'`; `GRAVITY = 9.81`; `AIR_DENSITY = 1.2`; `CIRCLE1_M = 10`; `CIRCLE2_M = 20`; `SURFACE_TYPES` in the order of the `SurfaceType` union (raster codes); `BASKET` as in section 5; `RELEASE_HEIGHT = { backhand: 1.0, forehand: 0.95, tomahawk: 2.0, thumber: 2.0, putt: 1.05 }` for a 1.8 m golfer; `THROW_TIMING` by shot: drive and roller `{ forwardS: 0.42, releaseT: 0.62 }`, approach `{ 0.36, 0.60 }`, putt `{ 0.30, 0.55 }`, overhand `{ 0.40, 0.60 }`; `PLAYER_COLORS`; and `SURFACE_PROPS`:

| Surface | Friction | Restitution | Drag (1/m) | Lie power | Lie error |
| --- | --- | --- | --- | --- | --- |
| tee | 0.55 | 0.35 | 0.25 | 1.00 | 1.00 |
| fairway | 0.45 | 0.25 | 0.55 | 1.00 | 1.00 |
| green | 0.42 | 0.22 | 0.45 | 1.00 | 1.00 |
| rough | 0.55 | 0.15 | 1.4 | 0.93 | 1.18 |
| deepRough | 0.60 | 0.10 | 2.4 | 0.86 | 1.35 |
| forestFloor | 0.50 | 0.18 | 1.0 | 0.92 | 1.20 |
| dirt | 0.50 | 0.38 | 0.35 | 0.97 | 1.08 |
| sand | 0.70 | 0.05 | 3.5 | 0.88 | 1.25 |
| rock | 0.45 | 0.50 | 0.20 | 0.95 | 1.15 |
| path | 0.55 | 0.42 | 0.20 | 1.00 | 1.00 |
| water | 0.90 | 0.00 | 8.0 | 1.00 | 1.00 |

The physics owner may tune friction, restitution, and drag. The balance pass may tune lie power and lie error.

## 19. Balance

The game must not be too hard. A first-timer on default settings should finish every hole, score near bogey golf or better, and improve fast. Bots stand in for people: each persona drives the real swing controllers with human-sized timing error, takes the caddie's advice, and plays full rounds headless.

`npm run playtest` runs many seeded rounds and prints, per course, difficulty, persona, and golfer: mean and spread of score to par, per-hole means, fairway hits, circle-1 and circle-2 putting, OB per round, drive distance, and the rate of holes at par plus four or worse.

### Targets

Score to par over 18 holes, Bo Whitaker, 3-click, the course's default wind, averaged over the three original courses (Saltgrass Links, Cedar Hollow, Copper Mesa). These bands were set before the other two courses existed, and they stay as they are:

| Difficulty | Persona | Mean score to par |
| --- | --- | --- |
| Rookie | novice | −2 to +6 |
| Rookie | casual | −8 to −1 |
| Amateur | novice | +6 to +16 |
| Amateur | casual | −1 to +7 |
| Amateur | skilled | −9 to −2 |
| Pro | skilled | −4 to +4 |
| Pro | expert | −10 to −3 |
| Tour | expert | −5 to +3 |

The easiest and the hardest course each have their own bands, same golfer, mechanic, and default wind:

| Course | Difficulty | Persona | Mean score to par |
| --- | --- | --- | --- |
| Foundry Park | Rookie | novice | −6 to +2 |
| Foundry Park | Amateur | novice | −2 to +8 |
| Foundry Park | Amateur | casual | −9 to −2 |
| Stag Moor | Amateur | casual | +3 to +12 |
| Stag Moor | Pro | skilled | 0 to +9 |
| Stag Moor | Tour | expert | −3 to +7 |

Also:

- **Holes.** On Amateur with the casual persona, no hole on any course averages worse than par plus one. Holes at par plus four or worse stay under 3%. No hole needs a carry the shortest-armed golfer cannot make or avoid. The hardest course is hard in sum, never in one hole.
- **Putting** (Amateur, casual, putting 75). Inside 3.3 m: 97% or better. Circle 1 beyond that (C1X): 65–80%. Circle 2: 18–35%.
- **Driving** (Amateur, casual). Fairway hits: forest 45–65%, links 60–80%, desert 55–75%, urban 65–90%, highlands 40–65%.
- **OB per 18** (Amateur, casual). Forest 1.0 or less. Links 2.0 or less. Desert 1.5 or less. Urban 1.0 or less. Highlands 2.5 or less.
- **Golfers.** With the skilled persona on Amateur, each golfer's mean over the three original courses is within 1.5 strokes of the roster mean. Each golfer leads the roster in at least one stat.
- **Analog and 3-click.** For the same persona the two mechanics score within 2 strokes of each other.
- **Wind.** Windy adds 2–6 strokes on the links and 3 or fewer in the forest. Stag Moor in calm air scores 2–8 strokes better than in its own default wind.
- **Courses.** Mean score to par ranks Foundry Park, Saltgrass, Cedar Hollow, Copper Mesa, then Stag Moor, easiest to hardest, each in its default wind. Foundry Park sits at least a stroke below Saltgrass, and Stag Moor at least a stroke above Copper Mesa. The ladder and its two steps hold on each of the record's three seeds, not only on their mean. One 40-round cell has a standard error near 0.6 strokes, so a single seed's gap between two courses carries most of a stroke of noise, and a step that only just clears a stroke on one seed can dip under it when either course is next changed; the record's panel of twelve more seeds says how much room a step really has.

Tune `TUNING` first. Change course data when a single hole is the outlier. Change physics only when the physics is wrong.

The third balance pass widened every golfer's own throw spread by a twentieth (the noise terms in §6), because a caddie that prices lines out of trouble took most of a stroke off a casual round. A harsher lie off the fairway met the same targets but broke the caddie's guarantees from the rough, so the lie table stays as it was.
