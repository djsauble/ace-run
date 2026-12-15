# Ace Run — balance

The playtest record for DESIGN §19, on five courses. Bots played every number here, on the tuning, course, and golfer files as they stand after this pass, with the caddie that knows walls. The baseline columns are the published build before this pass, on the same seeds.

## How the bots play

A bot is a person at the controls, boiled down to the few numbers in §18. For each throw it:

1. Asks the caddie for the shot, as the game does when the caddie sets the lie.
2. Now and then slips the aim, by the persona's chance and size. A putt the game aims never slips.
3. Presses the real swing controller. The release press misses the line by a Gaussian error: 75 ms for a novice, 45 for a casual player, 28 for a skilled one, and 16 for an expert, one sigma. The power press misses the caddie's tick by the persona's power spread.
4. Holds the power press badly now and then, at 2.2 times the spread: one press in five for a novice, one in sixteen for a casual player, and one in fifty for a skilled one.

The power spread is a timing miss on a drive's meter, so the same hand misses by less power on a slower meter (Rookie, and putts) and by more on a faster one (Pro and Tour). The throw then runs through the same code as a live round: the release model, the flight simulator with its walls, and the round engine's lies, relief, penalties, gimmes, tap-ins, and pickups. The caddie and the preview read the steady wind. Each throw flies its own gust.

**Why they stand in for people.** A persona is a set of human press errors, in milliseconds and fractions of a meter. It is not a score. A change that helps a bot helps a person the same way, through the same controller. Nobody touched a persona to make a target pass.

**Where they differ from people.**

- They take the caddie's shot every time, on Tour too, where a person picks their own. They read the steady wind on Pro and Tour, where the preview hides it. So Pro and Tour scores are a little kind.
- They don't learn, tire, or tilt. Each plays alone.
- An analog putt carries no press error, because §6 gives putts a timing term and no path term.

## Method

`npx tsx tools/playtest.ts --suite targets --rounds 40` with seeds 7919 and 60013, and `--suite core --rounds 40` with seed 271828. Unless a row says otherwise: Bo Whitaker, 3-click, pro tee, the course's own wind (Foundry Park calm, Saltgrass breezy, Cedar Hollow calm, Copper Mesa breezy, Stag Moor windy), gimmes inside 3 m, and a pickup at par plus four. Round r has the same wind and the same bot draws in every cell, so cells compare like with like. "Pooled" is every seed that ran the cell: 120 rounds, or 80 for the golfer and mechanics cells, which only the targets suite runs. A row that compares golfers or mechanics pools only those two seeds on both sides, so Bo's 3-click cells there are 80 rounds too.

The targets suite grew from 53 cells to 60, by only the cells the new targets read: Foundry Park Rookie novice, Amateur novice, and Amateur casual; Stag Moor Amateur casual, Pro skilled, and Tour expert; and Stag Moor Amateur casual in calm air. The golfer and mechanics cells stay on the three original courses. That is 2,400 rounds a seed against 2,120. The core suite grew from 26 cells to 33. On a machine shared with other work, a targets seed took 318 s and 309 s on 12 workers, and the core seed 181 s.

Every current number below comes from one set of runs on the published code ("Balance for five courses"). They are the three suites, the friends on two seeds, Amateur casual on every course again with each throw kept (for the putting table), and the shortest arm on Stag Moor. The commands are under "Rerun it".

Rounds are seeded, but the results depend a little on how the cells fall on the workers, not only on how many workers there are. Run alone, Foundry Park Rookie novice on 60013 reads −4.35 on 12 workers, as in the suite, and −4.475 on 3. Stag Moor Tour expert on 7919, run alone on 12 workers, keeps the suite's total but moves strokes between holes 14 and 15; run alone on 3, it matches the suite. So a rerun can differ even on the same worker count, if it runs a different set of cells. Something appears to carry from one round to the next inside a worker. The cause is not found yet.

Three checks compared cells cell by cell: those single-cell reruns, the Amateur casual reruns with throws kept, and an earlier run of the same three suites on 10 workers. In all three, only Foundry Park and Stag Moor cells moved, by up to 0.125 of a stroke in a cell's total. The earlier run's targets differ from these on five lines: Foundry Park Rookie novice on 60013 (−4.5, now −4.3), Foundry Park Amateur novice on 271828 (+4.1, now +4.0), Stag Moor Tour expert on 7919 (+4.8, now +4.9) and on 271828 (+4.3, now +4.2), and the putts inside 3.3 m on 7919 (94, now 93). That last one is Foundry Park Amateur casual alone, 24 putts then and 23 now.

## Targets

Baseline is the published build before this pass. It had no Foundry Park or Stag Moor, its hole, putting, driving, and OB rows read three courses, and its course-order row ranked three. Now those rows read all five.

| Target | Want | Baseline 7919 | 60013 | 271828 | Now 7919 | 60013 | 271828 | Pooled | |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rookie, novice | −2 to +6 | +3.0 | +3.7 | +3.5 | +2.5 | +2.8 | +2.3 | +2.5 | pass |
| Rookie, casual | −8 to −1 | −6.0 | −5.0 | −5.7 | −6.0 | −5.2 | −5.1 | −5.4 | pass |
| Amateur, novice | +6 to +16 | +14.1 | +14.0 | +12.8 | +12.2 | +12.5 | +12.8 | +12.5 | pass |
| Amateur, casual | −1 to +7 | −0.3 | +0.2 | −0.6 | −0.4 | +0.2 | −0.4 | −0.2 | pass |
| Amateur, skilled | −9 to −2 | −6.3 | −5.6 | −6.2 | −6.3 | −5.2 | −6.3 | −6.0 | pass |
| Pro, skilled | −4 to +4 | −1.2 | −0.5 | −1.3 | −1.3 | −1.1 | −1.0 | −1.1 | pass |
| Pro, expert | −10 to −3 | −5.1 | −4.6 | −5.0 | −4.8 | −5.2 | −5.4 | −5.1 | pass |
| Tour, expert | −5 to +3 | −0.7 | −0.9 | −1.1 | −1.4 | −0.9 | −1.2 | −1.2 | pass |
| Foundry Park, Rookie, novice | −6 to +2 | | | | −3.9 | −4.3 | −4.3 | −4.2 | pass |
| Foundry Park, Amateur, novice | −2 to +8 | | | | +4.8 | +2.6 | +4.0 | +3.8 | pass |
| Foundry Park, Amateur, casual | −9 to −2 | | | | −7.2 | −7.3 | −8.3 | −7.6 | pass |
| Stag Moor, Amateur, casual | +3 to +12 | | | | +5.0 | +5.3 | +5.8 | +5.4 | pass |
| Stag Moor, Pro, skilled | 0 to +9 | | | | +5.9 | +4.4 | +4.5 | +4.9 | pass |
| Stag Moor, Tour, expert | −3 to +7 | | | | +4.9 | +5.2 | +4.2 | +4.8 | pass |
| Worst hole, Amateur casual | +1.0 or better | +0.8 | +0.8 | +0.5 | +0.9 (Copper Mesa 3) | +0.9 (Stag Moor 18) | +0.7 (Stag Moor 9) | +0.6 (Stag Moor 18) | pass |
| Holes at par +4 or worse | under 3% | 0.60% | 0.42% | 0.23% | 0.58% | 0.56% | 0.50% | 0.55% | pass |
| A carry the shortest arm can't make or avoid | none | | | | none on Stag Moor | | | | pass on Stag Moor, 7919 only |
| Putts inside 3.3 m | 97% or better | 100% of 69 | 98.4% of 61 | 98.5% of 67 | 98.9% of 93 | 98.9% of 95 | 98.1% of 103 | 98.6% of 291 | pass |
| C1X (3.3–10 m) | 65–80% | 70.4% | 71.7% | 72.5% | 70.3% | 70.9% | 69.6% | 70.3% | pass |
| C2 (10–20 m) | 18–35% | 24.6% | 23.6% | 23.0% | 21.8% | 22.5% | 22.3% | 22.2% | pass |
| Fairways, forest | 45–65% | 51.4% | **43.9%** | 53.2% | 48.2% | 45.0% | 50.4% | 47.9% | pass |
| Fairways, links | 60–80% | 70.8% | 63.3% | 75.3% | 71.0% | 66.5% | 73.3% | 70.3% | pass |
| Fairways, desert | 55–75% | 63.9% | 61.7% | 66.4% | 65.6% | 61.9% | 66.4% | 64.6% | pass |
| Fairways, urban | 65–90% | | | | 69.6% | 66.7% | 72.5% | 69.6% | pass |
| Fairways, highlands | 40–65% | | | | 45.2% | 42.9% | 47.5% | 45.2% | pass |
| OB per 18, forest | 1.0 or less | 0.15 | 0.23 | 0.15 | 0.15 | 0.38 | 0.17 | 0.23 | pass |
| OB per 18, links | 2.0 or less | 0.20 | 0.23 | 0.15 | 0.15 | 0.30 | 0.23 | 0.23 | pass |
| OB per 18, desert | 1.5 or less | 0.57 | 0.60 | 0.40 | 0.55 | 0.70 | 0.60 | 0.62 | pass |
| OB per 18, urban | 1.0 or less | | | | 0.10 | 0.07 | 0.03 | 0.07 | pass |
| OB per 18, highlands | 2.5 or less | | | | 0.80 | 1.10 | 0.82 | 0.91 | pass |
| Farthest golfer from the roster mean | 1.5 or less | 0.62 | 0.91 | | 0.63 (Kofi) | 0.74 (Dane) | | 0.65 (Dane) | pass |
| Each golfer leads a stat | all eight | **5 of 8** | **4 of 8** | | **5 of 8** | **6 of 8** | | **5 of 8** | fail, as before |
| Analog minus 3-click, casual | within 2 | −0.87 | −0.46 | | −0.42 | −1.08 | | −0.75 | pass |
| Analog minus 3-click, skilled | within 2 | +0.66 | +0.23 | | +0.34 | −0.29 | | +0.03 | pass |
| Windy against default, Saltgrass | +2 to +6 | +4.07 | +3.40 | +5.27 | +3.83 | +4.75 | +4.82 | +4.47 | pass |
| Windy against default, Cedar Hollow | 3 or less | +1.60 | +1.65 | +1.02 | +1.95 | +1.18 | +0.38 | +1.17 | pass |
| Calm against default, Stag Moor | 2 to 8 better | | | | −6.25 | −5.85 | −7.17 | −6.42 | pass |
| Courses in order, Amateur casual | easiest to hardest | −5.2, +0.2, +4.2 | −4.0, +1.2, +3.5 | −5.8, +0.3, +3.6 | −7.2, −4.5, −0.8, +4.1, +5.0 | −7.3, −4.5, +1.2, +4.0, +5.3 | −8.3, −5.1, +0.1, +3.7, +5.8 | −7.6, −4.7, +0.1, +3.9, +5.4 | pass |
| Saltgrass minus Foundry Park | +1.0 or more | | | | +2.63 | +2.90 | +3.25 | +2.92 | pass |
| Stag Moor minus Copper Mesa | +1.0 or more | | | | **+0.95** | +1.30 | +2.05 | +1.43 | pass on the mean; under on 7919 |

Two targets miss somewhere. The stat leads fail on both seeds and pooled, as they did at baseline. Stag Moor stands 0.95 above Copper Mesa on 7919, a twentieth of a stroke under the step §19 asks for; it stands 1.30 and 2.05 above on the other seeds, and 1.43 on the mean, which is where §19 reads the ladder. Every other target passes on every seed that measured it. The carry target was measured on one seed only: Stag Moor, 7919, Amateur. Forest fairways, which failed on 60013 at baseline, pass there at 45.0%, on the floor.

The mechanics rows for the novice and the expert are not in the suite; the last pass measured them (novice −5.76, expert +0.05) and this pass did not rerun them.

## Scores by course

Mean score to par over 18, pooled over three seeds (120 rounds a cell). Blank cells are not in the suite.

| Difficulty | Persona | Foundry Park | Saltgrass | Cedar Hollow | Copper Mesa | Stag Moor | Three original |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rookie | novice | −4.2 | −2.0 | +3.7 | +5.9 | | +2.5 |
| Rookie | casual | | −10.1 | −5.1 | −1.1 | | −5.4 |
| Amateur | novice | +3.8 | +6.9 | +14.7 | +15.8 | | +12.5 |
| Amateur | casual | −7.6 | −4.7 | +0.1 | +3.9 | +5.4 | −0.2 |
| Amateur | skilled | | −10.0 | −6.3 | −1.7 | | −6.0 |
| Pro | skilled | | −5.9 | −0.7 | +3.2 | +4.9 | −1.1 |
| Pro | expert | | −9.2 | −5.0 | −1.2 | | −5.1 |
| Tour | expert | | −6.0 | −0.6 | +3.2 | +4.8 | −1.2 |

One 40-round Amateur casual cell has a standard error of about 0.6 of a stroke (0.44 to 0.77 over these fifteen cells), so a single seed moves one course's mean by that much, one sigma.

## Putting and driving

Amateur, casual. A putt is a throw from inside 20 m. Gimmes inside 3 m are not thrown, so the first row is 3.0–3.3 m.

| Distance | Made |
| --- | --- |
| 3.0–3.3 m | 99.0% of 204 |
| 3.3–5 m | 95.2% of 1323 |
| 5–7.5 m | 76.7% of 2142 |
| 7.5–10 m | 50.3% of 2472 |
| 10–15 m | 27.6% of 2747 |
| 15–20 m | 12.0% of 1409 |

The distance table needs every throw, so it comes from a rerun of the fifteen Amateur casual cells with `--throws` on 6 workers. Four rerun cells came out a little differently from the suite's (see Method): Foundry Park on all three seeds, and Stag Moor on 271828, whose hole scores match but whose C1X and C2 tries do not (561 against 560, and 458 against 459). The table leaves those four out and reads the other eleven, which match the suite exactly. Its counts are the suite's own for those cells: 204 putts inside 3.3 m with 202 made, 5,937 C1X tries with 4,145 made, and 4,156 C2 tries with 926 made. The Targets rows read all fifteen cells, so they count more putts.

| Course | To par | C1X | C2 | Fairways | OB per 18 | Par 4 and 5 drive | Tree hits a round | Birdies a round | Par +4 or worse | Worst hole |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Foundry Park | −7.6 | 74.7% | 26.0% | 69.6% | 0.07 | 115 m | 1.9 | 10.0 | 0.23% | 2 (E) |
| Saltgrass Links | −4.7 | 71.0% | 25.4% | 70.3% | 0.23 | 128 m | 0.3 | 7.9 | 0.23% | 15 (E) |
| Cedar Hollow | +0.1 | 70.7% | 24.6% | 47.9% | 0.23 | 101 m | 8.0 | 5.5 | 0.32% | 11 (+0.5) |
| Copper Mesa | +3.9 | 69.5% | 21.8% | 64.6% | 0.62 | 123 m | 3.6 | 4.1 | 0.97% | 3 (+0.6) |
| Stag Moor | +5.4 | 65.5% | 15.9% | 45.2% | 0.91 | 123 m | 0.9 | 3.4 | 0.97% | 18 (+0.6) |

In the Worst hole column, E is even par. Stag Moor's putting rates are the lowest of the five. The wind is the likely cause, since a windy day moves a 15 m putt more than the bots' make chance allows for, but these runs have no calm-air putting breakdown to prove it. The putting targets hold over the five courses together.

## Golfers

Amateur, skilled, 3-click, the three original courses, pooled over two seeds (80 rounds a course, 240 a golfer). The roster mean is −5.82, and the roster runs from −6.47 (Dane) to −5.42 (June).

| Golfer | To par | Off the mean | Fairways | C1X | C2 | Longest throw | Scrambles | OB per 18 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Mara | −5.91 | −0.09 | 78.6% | 80.8% | 30.3% | 136 m | 80.9% | 0.19 |
| Dane | −6.47 | −0.65 | 46.9% | 75.7% | 27.2% | 176 m | 81.6% | 0.27 |
| Priya | −5.55 | +0.28 | 77.5% | 88.2% | 39.0% | 133 m | 84.7% | 0.22 |
| Tomás | −5.45 | +0.38 | 71.2% | 76.5% | 28.4% | 143 m | 78.6% | 0.13 |
| June | −5.42 | +0.41 | 71.6% | 78.7% | 29.7% | 142 m | 79.7% | 0.23 |
| Bo | −5.79 | +0.03 | 69.8% | 79.3% | 28.9% | 141 m | 80.7% | 0.18 |
| Ingrid | −5.60 | +0.23 | 77.5% | 77.8% | 28.8% | 137 m | 78.9% | 0.20 |
| Kofi | −6.40 | −0.58 | 53.0% | 77.0% | 27.1% | 169 m | 81.3% | 0.19 |
| Marcus | −5.73 | +0.09 | 52.6% | 74.7% | 27.7% | 168 m | 79.3% | 0.26 |
| Nathan | −5.88 | −0.05 | 68.4% | 80.0% | 31.2% | 148 m | 80.6% | 0.23 |
| Caleb | −5.81 | +0.01 | 61.1% | 81.0% | 33.0% | 146 m | 81.3% | 0.28 |
| Daniel | −5.92 | −0.10 | 72.0% | 83.9% | 35.7% | 138 m | 83.9% | 0.21 |

The four friends are not in the roster targets, but each should play like a roster golfer: inside the roster's range, and within half a stroke of its mean. All four are, on each seed as well as pooled.

| Friend | Before: ratings | Before: to par, off the mean | After: ratings | After: to par, off the mean |
| --- | --- | --- | --- | --- |
| Marcus | 88/70/68/72/76/76 | −6.82, −1.00 (out of range) | 88/67/67/66/81/81 | −5.73, +0.09 |
| Nathan (left) | 75 across | −5.88, −0.05 | unchanged | −5.88, −0.05 |
| Caleb | 80/62/62/76/82/88 | −5.07, +0.75 (out of range) | 80/65/65/80/80/80 | −5.81, +0.01 |
| Daniel | 70/76/78/90/68/68 | −6.80, −0.98 (out of range) | 70/70/70/90/75/75 | −5.92, −0.10 |

Ratings are power, accuracy, control, putting, forehand, and scramble. The Before columns are history. They were measured on this pass's tuning and the same seeds, with the old ratings, before the caddie learned walls, and were not rerun. The After columns are this rerun.

What the owner said stays plain in the numbers. Marcus has the biggest arm of the four (88; the others 80, 75, and 70) and the longest throws (168 m against 148 m at most). Caleb has the lowest accuracy and control (65 and 65; the others 67 or more). Nathan is the left-hander. Daniel is the best putter (90; the others 80 or less), with the best C1X and C2 of the four. Every friend sums to 450. The bags are unchanged: none held a disc wrong for its arm. The ratings were picked from runs of thirteen variants on the same two seeds, with a runner that patches a golfer's ratings in each worker; its results matched the full playtest to the hundredth wherever both ran.

"Leads" uses the stats the results screen shows: score, longest throw, longest putt, tree hits, fairways, C1X, C2, OB, scrambles, C1 in regulation, and birdies. Pooled, June, Bo, and Ingrid lead nothing, as at baseline. On 7919 it is Tomás, June, and Ingrid; on 60013, June and Bo.

## The ladder

- **Foundry Park, Rookie novice: −4.2; Amateur novice: +3.8.** On the easiest course a first-timer shoots about four under on Rookie, reaching the pickup on 0.23% of holes, and about four over on Amateur, the default, reaching it on 1.30%. No hole there averages more than +0.75 for anyone measured, on any seed. Engine House (10), whose gateway and walls once drew the caddie's throws, now sends a first-timer to the pickup in 0 of 120 rounds on Rookie and 2 of 120 on Amateur.
- **Rookie, novice: +2.5** on the three original courses. Comfortable on every course: the pickup comes on 0.4% of holes at Saltgrass, 0.6% at Cedar Hollow, and 1.9% at Copper Mesa.
- **Amateur, casual: −0.2.** Par golf on the original three, −7.6 at Foundry Park, and +5.4 on Stag Moor. It reaches the pickup on 0.55% of holes across the five courses.
- **Tour, expert: −1.2** on the original three, +4.8 on Stag Moor.
- **Amateur, novice: +12.5.** Better than bogey golf, as §19 asks. The pickup comes on 1.5% of holes at Saltgrass, 3.4% at Cedar Hollow, and 4.3% at Copper Mesa, most on Copper Mesa 2, 3, and 6 (11 of 120 rounds each) and Cedar Hollow 2 and 16 (9 each).
- **The courses rank as designed** on every seed: Foundry Park, Saltgrass, Cedar Hollow, Copper Mesa, Stag Moor. Pooled, Foundry Park sits 2.9 strokes under Saltgrass and Stag Moor 1.4 over Copper Mesa.
- **One step is thin.** Stag Moor minus Copper Mesa reads +0.95 on 7919, +1.30 on 60013, and +2.05 on 271828: +1.43 on the mean, which passes, and under the one-stroke step on 7919. One 40-round cell carries about 0.6 of a stroke of noise, so a single seed's gap between two courses can move by most of a stroke. Stag Moor is to be made a touch harder next, so the step holds on every seed.
- **Stag Moor is hard in sum, not in one hole.** For a casual player no hole averages more than +0.64 pooled (18), and the next costliest are spread round the course: 3, 12, 13, and 9, at +0.38 to +0.40. Calm air there saves 6.4 strokes.
- No hole hit the 20-throw cap in any run.

## What changed

### This pass

The caddie now prices lines out of trouble and knows walls, free relief moved, the power tick changed, and two courses arrived. Before this pass's changes, on the same three seeds, Amateur casual read −0.8, −0.1, and −1.1: the last outside its band, and the first within 0.2 of a stroke of the floor. The lowest seed now sits 0.55 above it.

| Number | Before | After | Why |
| --- | --- | --- | --- |
| `throw` golfer spread: heading, hyzer, launch, nose, speed | 1.4, 1.4, 0.7, 0.7, 0.0165 | 1.47, 1.47, 0.735, 0.735, 0.0173 | Five percent more of the golfer's own spread gives back what the smarter caddie and kinder relief took. It reaches both swings alike, so the mechanics stay together. Amateur casual went to −0.4, +0.2, and −0.4. |
| Marcus, Caleb, Daniel | see "Golfers" | see "Golfers" | Each now plays like a roster golfer. |
| Stag Moor 12 | | | The loch's near shore 5 m farther right and the landing 1 m wider each side. It averaged +1.0 for a casual player on one seed; now +0.58, +0.45, and +0.17. |
| Stag Moor 18 | | | The green's knoll 3 m high, not 4. Approaches and putts that missed it rolled down the slopes: the hole averaged +1.1 for a casual player on one seed, and now +0.40, +0.90, and +0.63. |
| Stag Moor 2, 5, and 7 | exposure 0.9, 0.95, 0.85 | the theme's 1.0 | Gives back the strokes the knoll took, spread over three holes, toward Stag Moor's step above Copper Mesa. The step holds on the mean and on two seeds, but not on 7919 (+0.95). Hole 1 keeps its shelter as the gentle start. |
| Foundry Park 16 | | | The works wall ends 12 m short of the basket, not 14 m past it. Drives that finished behind it took throw after throw into the brick: a first-timer on Rookie or Amateur reached the pickup there in 17 of 240 rounds before, and in 1 of 240 after. |
| Foundry Park 12 | `bank` −0.02 | +0.02 | `bank` is rise toward the right, so the lawn fell away from the millrace. It now leans toward it, as the hole means, and the tip says so. |
| Foundry Park 8 | | | The tip said a short miss stays dry; short and left is in the pond. It now says to miss right. |

Tried and dropped:

- A costlier late press (`throw.headingTimingDeg` 7 to 8, `hyzerTimingDeg` 1.0 to 1.15). Casual rose 1.1 on 7919, but only on 3-click: analog minus 3-click for the casual player went from −0.90 to −1.98, and Copper Mesa rose 1.4 strokes, leaving Stag Moor 0.6 above it.
- Ten percent more golfer spread. Forest fairways fell to 40.7% on one seed.
- Harsher lies off the fairway (rough, deepRough, and forestFloor up to 0.88 / 1.45, 0.82 / 1.60, and 0.88 / 1.45 in power and error). It held every target, but three of the caddie's progress tests fail with it: from a harsher rough lie the caddie picks shots that start too near a shrub, and a forest pitch-out comes up short of the fairway. Those tests describe the caddie, not the tuning, so the change went.
- Harder putting (putt heading, hyzer, and speed noise times 1.1). It flips the physics test that checks the make chance falls with difficulty.

The tried-and-dropped numbers were measured before the caddie learned walls and were not rerun.

`src/ai/balance.ts` now checks every §19 target: the two new course bands, driving and OB for urban and highlands, Stag Moor in calm air, the five-course order, the one-stroke steps at each end, and the hole, putting, driving, and OB rules over every course that ran.

### Before this pass

The second pass set the golfer's own spread, the forehand scale, flatter putts, and Rookie, Pro, and Tour noise; moved Cedar Hollow 18's fairway through the blowdown; and set the friends' first ratings. The first fixed the error model, gave each throw its own gust, made the bots' power press follow meter speed, raised the caddie's price for off-fairway lies, and reworked each original course.

## Still imperfect

- **Stag Moor's step above Copper Mesa** is 0.95 on 7919, under the stroke §19 asks for, though 1.43 on the mean. Stag Moor is to be made a touch harder next, so the step holds on every seed. It has not been changed yet.
- **Thin margins on Stag Moor.** Calm air saved 7.17 strokes on 271828, where eight is the ceiling. The bands leave little room: on every course an expert on Tour scores within a stroke or so of a casual player on Amateur, so Stag Moor's casual band, its Tour band, and the step above Copper Mesa leave a window about two strokes wide. Making Stag Moor harder spends some of that window.
- **Stag Moor 18's back wall** still stands about 35 m behind the basket, off the hole map. The plan was to bring it to about 14 m once the caddie knows walls, if bots then stop ringing it. The caddie now knows walls, but this rerun did not count throws that ring that wall, so it is unchanged and still to be judged.
- **Stat leads.** June, Bo, and Ingrid lead nothing pooled, as at baseline. This needs roster data or a results-screen stat that rewards their traits, not tuning.
- **Forest fairways** sit at 45.0% on 60013, on the floor. Pooled over three seeds, Cedar Hollow 18 (23.3%), 9 (41.7%), 17 (44.2%), and 2 (45.0%) hold the rate down.
- **Analog novice.** Not rerun. Last pass the analog novice played 5.8 strokes better than the 3-click novice, because the persona's path spread is far gentler than its timing spread and an analog putt carries no press error.
- **Novice pickups.** Copper Mesa 2, 3, and 6 take a first-timer on Amateur to the pickup in 11 rounds of 120 each, and Cedar Hollow 2 and 16 in 9.
- **The shortest arm** was rerun on Stag Moor only, on seed 7919, on Amateur, with Bo on the same rounds. Priya (power 64) needs no carry there she can't make or avoid. As a casual player she shoots +5.85 against Bo's +5.03, her costliest hole averages +0.67 (15), and she reaches the pickup on 0.83% of holes against his 1.25%. As a novice she shoots +18.18 against his +19.23. Her median tee shot runs from 91 m to 125 m by hole, against his 97 m to 136 m. Her clearest extra cost is hole 15, where her approaches find the water: 7 penalties in 40 casual rounds against his 1, about half a stroke a round. Hole 13 costs her another third of a stroke. The tee shot on 2 drew a penalty 6 times against his 3, but she scores no worse than him there. The three original courses and Foundry Park were not rerun for her this pass.
- **Pro and Tour are a little kind.** The bots read the steady wind there, and on Tour they take the caddie's shot.

## Rerun it

```sh
npx tsx tools/playtest.ts --suite targets --rounds 40 --seed 7919 --workers 12 --json t7919.json
npx tsx tools/playtest.ts --suite targets --rounds 40 --seed 60013 --workers 12 --json t60013.json
npx tsx tools/playtest.ts --suite core --rounds 40 --seed 271828 --workers 12 --json c271828.json
npx tsx tools/playtest.ts --golfer marcus,nathan,caleb,daniel --difficulty amateur --persona skilled --course saltgrass-links,cedar-hollow,copper-mesa --rounds 40 --seed 7919 --workers 12 --json friends7919.json
npx tsx tools/playtest.ts --golfer marcus,nathan,caleb,daniel --difficulty amateur --persona skilled --course saltgrass-links,cedar-hollow,copper-mesa --rounds 40 --seed 60013 --workers 12 --json friends60013.json
npx tsx tools/playtest.ts --course all --difficulty amateur --persona casual --rounds 40 --seed 7919 --workers 6 --throws --json putts7919.json
```

The last runs again with seeds 60013 and 271828; it repeats the suites' Amateur casual cells with every throw kept, for the putting table. For the shortest arm:

```sh
npx tsx tools/playtest.ts --golfer priya,bo --course stag-moor --difficulty amateur --persona novice,casual --rounds 40 --seed 7919 --workers 12 --throws --json priya7919.json
```

Each prints the targets it can answer. The friends run pairs with the targets suite on the same seed: round r is the same round in both. `--golfer <id>` plays any golfer, friends included; `--golfer all` is the eight roster golfers. `--json <file>` keeps every cell, and `--throws` every throw. `--tune '{"throw":{...},"difficulty":{"pro":{...}}}'` tries numbers without editing a file; it merges onto the files as they stand. Use 40 rounds or more a cell, and two seeds for anything near an edge.
