# Ace Run — balance

The playtest record for DESIGN §19. Bots played every number here, on the shipped tuning and course files, with seeds no earlier pass used. Nothing is carried over from an earlier report.

## How the bots play

A bot is a person at the controls, boiled down to the few numbers in §18. For each throw it:

1. Asks the caddie for the shot, as the game does when the caddie sets the lie.
2. Now and then slips the aim, by the persona's chance and size. A putt the game aims never slips.
3. Presses the real swing controller. The release press misses the line by a Gaussian error: 75 ms for a novice, 45 for a casual player, 28 for a skilled one, and 16 for an expert, one sigma. The power press misses the caddie's tick by the persona's power spread.
4. Holds the power press badly now and then, at 2.2 times the spread: one press in five for a novice, one in sixteen for a casual player, and one in fifty for a skilled one.

The power spread is a timing miss on a drive's meter, so the same hand misses by less power on a slower meter (Rookie, and putts) and by more on a faster one (Pro and Tour). The throw then runs through the same code as a live round: the release model, the flight simulator, and the round engine's lies, penalties, gimmes, and pickups. The caddie and the preview read the steady wind. Each throw flies its own gust.

**Why they stand in for people.** A persona is a set of human press errors, in milliseconds and fractions of a meter. It is not a score. A change that helps a bot helps a person the same way, through the same controller. Nobody touched a persona to make a target pass.

**Where they differ from people.**

- They take the caddie's shot every time, on Tour too, where a person picks their own. They read the steady wind on Pro and Tour, where the preview hides it. So Pro and Tour scores are a little kind.
- They don't learn, tire, or tilt. Each plays alone.
- An analog putt carries no press error, because §6 gives putts a timing term and no path term.

**Method.** `npx tsx tools/playtest.ts --suite targets --rounds 40` with seeds 7919 and 60013: 53 cells, 40 rounds each, 4,240 rounds. A third seed, 271828, reran the score, putting, driving, and wind cells (`--suite core`). Unless a row says otherwise: Bo Whitaker, 3-click, pro tee, the course's own wind (Saltgrass breezy, Cedar Hollow calm, Copper Mesa breezy), gimmes inside 3 m, and a pickup at par plus four. Round r has the same wind and the same bot draws in every cell, so cells compare like with like. "Pooled" is every seed that ran the cell: 120 rounds, or 80 for the golfer and mechanics cells.

## Targets

| Target | Want | 7919 | 60013 | 271828 | Pooled | |
| --- | --- | --- | --- | --- | --- | --- |
| Rookie, novice | −2 to +6 | +3.0 | +3.7 | +3.5 | +3.4 | pass |
| Rookie, casual | −8 to −1 | −6.0 | −5.0 | −5.7 | −5.6 | pass |
| Amateur, novice | +6 to +16 | +14.1 | +14.0 | +12.8 | +13.6 | pass |
| Amateur, casual | −1 to +7 | −0.3 | +0.2 | −0.6 | −0.2 | pass |
| Amateur, skilled | −9 to −2 | −6.3 | −5.6 | −6.2 | −6.0 | pass |
| Pro, skilled | −4 to +4 | −1.2 | −0.5 | −1.3 | −1.0 | pass |
| Pro, expert | −10 to −3 | −5.1 | −4.6 | −5.0 | −4.9 | pass |
| Tour, expert | −5 to +3 | −0.7 | −0.9 | −1.1 | −0.9 | pass |
| Worst hole, Amateur casual | +1.0 or better | +0.8 | +0.8 | +0.5 | +0.6 (Copper Mesa 3) | pass |
| Holes at par +4 or worse | under 3% | 0.60% | 0.42% | 0.23% | 0.42% | pass |
| A carry the shortest arm can't make or avoid | none | | | | none | pass |
| Putts inside 3.3 m | 97% or better | 100% of 69 | 98.4% of 61 | 98.5% of 67 | 99.0% of 197 | pass |
| C1X (3.3–10 m) | 65–80% | 70.4% | 71.7% | 72.5% | 71.5% | pass |
| C2 (10–20 m) | 18–35% | 24.6% | 23.6% | 23.0% | 23.7% | pass |
| Fairways, forest | 45–65% | 51.4% | 43.9% | 53.2% | 49.5% | pass pooled |
| Fairways, links | 60–80% | 70.8% | 63.3% | 75.3% | 69.8% | pass |
| Fairways, desert | 55–75% | 63.9% | 61.7% | 66.4% | 64.0% | pass |
| OB per 18, forest | 1.0 or less | 0.15 | 0.23 | 0.15 | 0.17 | pass |
| OB per 18, links | 2.0 or less | 0.20 | 0.23 | 0.15 | 0.19 | pass |
| OB per 18, desert | 1.5 or less | 0.57 | 0.60 | 0.40 | 0.53 | pass |
| Farthest golfer from the roster mean | 1.5 or less | 0.62 | 0.91 | | 0.65 (Dane) | pass |
| Each golfer leads a stat | all eight | 5 of 8 | 4 of 8 | | 5 of 8 | **fail** |
| Analog minus 3-click, casual | within 2 | −0.87 | −0.46 | | −0.67 | pass |
| Analog minus 3-click, skilled | within 2 | +0.66 | +0.23 | | +0.44 | pass |
| Analog minus 3-click, novice | within 2 | −5.76 | | | | **fail** |
| Analog minus 3-click, expert | within 2 | +0.05 | | | | pass |
| Windy adds, Saltgrass | +2 to +6 | +4.07 | +3.40 | +5.27 | +4.25 | pass |
| Windy adds, Cedar Hollow | 3 or less | +1.60 | +1.65 | +1.02 | +1.42 | pass |
| Courses rank Saltgrass, Cedar Hollow, Copper Mesa | in order | −5.2, +0.2, +4.2 | −4.0, +1.2, +3.5 | −5.8, +0.3, +3.6 | −5.0, +0.6, +3.8 | pass |

The suite checks the mechanics for casual and skilled only. The novice and expert rows come from a separate run (Amateur, both mechanics, seed 7919). The novice gap was −5.45 before this pass, so it is not new. See "Still imperfect".

## Scores by course

Mean score to par over 18, pooled over three seeds (120 rounds a cell).

| Difficulty | Persona | Saltgrass | Cedar Hollow | Copper Mesa | Mean |
| --- | --- | --- | --- | --- | --- |
| Rookie | novice | −1.7 | +5.0 | +6.9 | +3.4 |
| Rookie | casual | −10.3 | −5.1 | −1.3 | −5.6 |
| Amateur | novice | +7.1 | +16.3 | +17.4 | +13.6 |
| Amateur | casual | −5.0 | +0.6 | +3.8 | −0.2 |
| Amateur | skilled | −10.4 | −5.9 | −1.7 | −6.0 |
| Pro | skilled | −6.1 | −0.4 | +3.5 | −1.0 |
| Pro | expert | −9.4 | −4.8 | −0.5 | −4.9 |
| Tour | expert | −5.9 | −0.1 | +3.4 | −0.9 |

One 40-round seed moves a three-course mean by about a third of a stroke.

## Putting and driving

Amateur, casual, pooled over three seeds. A putt is a throw from inside 20 m. Gimmes inside 3 m are not thrown, so the first row is 3.0–3.3 m.

| Distance | Made |
| --- | --- |
| 3.0–3.3 m | 99.0% of 197 |
| 3.3–5 m | 95.4% of 1043 |
| 5–7.5 m | 79.1% of 1700 |
| 7.5–10 m | 52.7% of 2007 |
| 10–15 m | 29.7% of 2083 |
| 15–20 m | 12.6% of 1125 |

| Course | C1X | C2 | Fairways | OB per 18 | Par 4 and 5 drive | Tree hits a round | Birdies a round |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Saltgrass Links | 72.1% | 23.7% | 69.8% | 0.19 | 128 m | 0.4 | 8.2 |
| Cedar Hollow | 71.2% | 22.7% | 49.5% | 0.17 | 100 m | 8.2 | 5.4 |
| Copper Mesa | 71.3% | 24.5% | 64.0% | 0.53 | 123 m | 3.7 | 4.2 |

**Feel.** A 105 m Compass drive, Bo, flat ground, still air, released 45 ms late: 1.7 m offline on Rookie (rated perfect), 4.6 m on Amateur (good), 8.5 m on Pro (good), and 15.3 m on Tour (ok). A perfect press on Amateur still spreads 6.3 m sideways and 4.7 m long, one sigma, from the golfer alone. Before this pass the same late press cost 3.8 m on Amateur.

## Golfers

Amateur, skilled, 3-click, pooled over two seeds (80 rounds a course). The roster mean is −5.69.

| Golfer | To par | Off the mean | Fairways | C1X | C2 | Longest throw | Scrambles | Leads |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Mara | −5.72 | −0.03 | 79.8% | 81.3% | 30.1% | 136 m | 77.9% | fairways, fewest tree hits |
| Dane | −6.33 | −0.65 | 49.7% | 75.9% | 28.5% | 177 m | 79.6% | score, longest throw, birdies |
| Priya | −5.44 | +0.24 | 78.3% | 87.1% | 37.8% | 133 m | 81.5% | C1X, C2, longest putt, scrambles |
| Tomás | −5.10 | +0.58 | 71.2% | 76.4% | 27.6% | 142 m | 76.2% | fewest OB |
| June | −5.54 | +0.14 | 71.1% | 80.4% | 29.4% | 143 m | 77.6% | nothing |
| Bo | −5.95 | −0.26 | 70.6% | 79.3% | 30.0% | 141 m | 78.7% | nothing |
| Ingrid | −5.38 | +0.31 | 77.5% | 77.7% | 26.6% | 137 m | 75.1% | nothing |
| Kofi | −6.03 | −0.34 | 53.4% | 76.0% | 27.2% | 169 m | 79.1% | C1 in regulation |

"Leads" uses the stats the results screen shows: score, longest throw, longest putt, tree hits, fairways, C1X, C2, OB, scrambles, C1 in regulation, and birdies.

## The ladder

- **Rookie, novice: +3.4.** Comfortable on every course. A first-timer on Rookie reaches the pickup on 0.2% of holes at Saltgrass, 1.0% at Cedar Hollow, and 2.0% at Copper Mesa. The worst single hole is Copper Mesa 7, at 7 of 120 rounds (5.8%).
- **Amateur, casual: −0.2.** Par golf. It reaches the pickup on 0.7% of holes or fewer, and on no hole more than 2.5% of rounds.
- **Tour, expert: −0.9.** Hard but fair. Copper Mesa plays over par even for an expert (+3.4), and no hole averages worse than +0.52.
- **Amateur, novice: +13.6.** This is a first-timer on default settings: better than bogey golf, as §19 asks. It reaches the pickup on 1.4% of holes at Saltgrass, 4.5% at Cedar Hollow, and 5.5% at Copper Mesa. That happens most on long holes: Cedar Hollow 11 (15% of rounds), Cedar Hollow 2 (11%), and Copper Mesa 6 and 9 (10%). Before this pass, Cedar Hollow 11 and Copper Mesa 6 were each at 19%.
- No hole hit the 20-throw cap in any run.
- **The shortest arm.** Priya (power 64), casual and novice, Rookie and Amateur, 40 rounds a course. No hole asks her for a carry she can't make. Her wettest hole is Cedar Hollow 16, the pond, where Bo goes wet about as often on the same seed: novice tee shots 10 and 5 wet of 40 for her, 6 and 11 for him. Her median tee shot there flies 91 to 101 m over a 32 m carry. Her costliest holes are long uphill ones, where distance costs a stroke, not a penalty: Copper Mesa 9 (+0.80 against Bo's +0.33) and Copper Mesa 5 (+0.65 against +0.23).

## What changed

### This pass

| Number | Before | After | Why |
| --- | --- | --- | --- |
| `throw.timingExponent` | 1.6 | 1.3 | A flatter error curve. A 45 ms miss costs about the same; a first-timer's 120 ms miss costs less. Amateur novice dropped about half a stroke, and casual barely moved. |
| `throw` golfer spread: heading, hyzer, launch, nose, speed | 1.1, 1.1, 0.55, 0.55, 0.013 | 1.4, 1.4, 0.7, 0.7, 0.0165 | Casual sat on its floor (−0.6). Spread costs a casual player about one and a half times what it costs a novice, whose misses are mostly the press. It also rewards accuracy and control, which pulled Dane back toward the roster. More of it costs forest fairways. |
| `throw.forehandErrBase` | 1.5 | 1.4 | The roster's forehand specialist drifted 1.3 to 1.7 strokes behind once the spread grew. A forehand of 95 now scales misses by 0.83. |
| `putt.headingTimingDeg` | 1.8 | 1.4 | A first-timer's late release costs less on the green. It also helps the 3-click putter against analog. |
| `putt.loftBaseDeg`, `putt.loftPerM` | 9, 0.25 | 8, 0.15 | Flatter putts. A lofted putt drops so far that a small power miss lands in the cage or over the band. C2 was 17.7%; it is now 23.7%. A firm short putt now stays in the chains: with three times the casual power miss, 3.1 m putts on a flat green went from 82% to 89% made. |
| Rookie `noiseScale` | 0.9 | 1.0 | Rookie casual sat on its floor (−8.0). |
| Pro and Tour `noiseScale` | 1.2, 1.3 | 1.1, 1.2 | The golfer spread grew for everyone. These hold Pro and Tour near where they were. A trial with Pro at 1.2 read Pro expert at −2.5, past its −3 ceiling. |
| Cedar Hollow 18 | | | The fairway now runs through the blowdown, where a fading drive comes to rest: two path points move to x = −8, and a clearing at (5, −98) keeps the drive's line open. Casual fairway hits on the hole went from 5% to 23%. The hole plays about the same: casual +0.06 before, +0.19 after; novice +1.19 before, +0.82 after, with the rest of this pass in both. Before, it held the forest fairway rate down alone. |

The throw-model and data tests now read these values from `TUNING` and `DIFFICULTIES` instead of pinning the design's starting numbers.

Same two seeds, before and after this pass:

| | Before | After |
| --- | --- | --- |
| Targets passed | 23 of 26 | 25 of 26 |
| Rookie, novice and casual | +2.0, −8.0 | +3.3, −5.5 |
| Amateur, novice, casual, and skilled | +14.3, −0.6, −7.3 | +14.0, 0.0, −5.9 |
| Pro skilled and expert, Tour expert | −1.2, −5.8, −2.3 | −0.8, −4.9, −0.8 |
| Putts inside 3.3 m, C1X, C2 | 96.9%, 69.0%, 17.7% | 99.2%, 71.0%, 24.1% |
| Fairways: forest, links, desert | 49.1%, 71.9%, 68.8% | 47.7%, 67.0%, 62.8% |
| Farthest golfer from the mean | 1.36 (Dane) | 0.65 (Dane) |
| Windy adds, Saltgrass | +4.72 | +3.74 |

### Before this pass

The first balance pass fixed the error model: a late release used to send heading and hyzer in opposite directions, so a mistimed drive barely moved. It gave each throw its own gust while the caddie and the preview read the steady wind, and made the bots' power press follow meter speed. It also raised the caddie's price for off-fairway lies, made desert hardpan and rock real lies, and set Rookie and Pro's scales. Then each course was reworked. Cedar Hollow's landing zones moved to where drives finish, Saltgrass got longer holes and sea that comes into play, and Copper Mesa got raised greens, closer washes, and longer holes.

## Still imperfect

- **Stat leads.** June, Bo, and Ingrid lead nothing. Bo is 75 at everything, so he can only lead by chance. June's scramble of 84 doesn't win scrambles: the attribute only trims a lie's penalty, and Priya's putting saves more pars (81.5% against 77.6%). Ingrid's control of 95 doesn't win fairways, which Mara takes (79.8% against 77.5%). This needs roster data or a results-screen stat that rewards the trait, not tuning.
- **Analog novice.** The analog novice plays 5.8 strokes better than the 3-click novice. The persona's 0.45 path spread is far gentler than its 75 ms timing spread, and an analog putt carries no press error at all. This needs a persona review or a path term on putts in the throw model. Casual, skilled, and expert are all within 1 stroke.
- **Forest fairways.** 49.5% over three seeds, but 43.9% on one. One 40-round seed has a 3-point standard error on this rate. Cedar Hollow 2 and 17 (about 40%) and 18 (23%) hold it down. Use two seeds before trusting a reading.
- **Casual sits at par.** −0.2, on the low side of its band, because Saltgrass plays 5 under. There is about 0.8 of a stroke above the floor and 2.4 below the novice ceiling. A tougher links course would center both.
- **Novice pickups on long holes.** See the ladder. Cedar Hollow 11 is still a grind through forest floor for a first-timer, and the caddie lays up 48 m "short of the water" with the creek about 65 m away.
- **Copper Mesa 7.** A putt from below the butte that comes up short rolls back down the face. Flatter putts made that more common for Rookie novices: 14% of their off-green putts ended farther away, against 2% before. A 200-round test of the hole alone put their pickups at 2%. Softening the edge didn't measurably help, so the hole is unchanged.
- **Tomás on Cedar Hollow.** He plays it 2.1 strokes worse than the roster, mostly on holes 2, 5, 6, and 9. The clearings sit where a left-fading backhand finishes, and his right-fading forehand finds trees. Roster parity holds across the three courses.
- **Pro and Tour are a little kind.** The bots read the steady wind there, and on Tour they take the caddie's shot.
- **The make chance is coarse.** The HUD's 48-putt estimate is good to about 7 points at 50%. At 9 m it reads Rookie 54%, Amateur 52%, Pro 44%, and Tour 35%; 400 putts give 55.5, 55.0, 45.3, and 36.5. Small putting changes can flip the physics test that checks this order. More samples would break the 40 ms solve budget.

## Rerun it

```sh
npx tsx tools/playtest.ts --suite targets --rounds 40 --seed 7919
npx tsx tools/playtest.ts --suite targets --rounds 40 --seed 60013
npx tsx tools/playtest.ts --suite core --rounds 40 --seed 271828
```

A full suite takes five to ten minutes on a 14-core machine. Use 40 rounds or more a cell, and two seeds for anything near an edge. `--tune '{"throw":{...},"difficulty":{"pro":{...}}}'` tries numbers without editing a file. It merges onto the files as they stand, not onto the design's starting values.
