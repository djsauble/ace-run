# Ace Run — balance

The playtest record for DESIGN §19, on five courses. Bots played every number here, on the tuning, course, and golfer files as they stand now, with the caddie that knows walls. This is a rerun of the five-course pass's record after the changes under "This rerun": Stag Moor lengthened, two changes to how courses look, and a caddie fix. The baseline columns are the published build before the five-course pass, on the same seeds.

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

The targets suite has 60 cells: the 53 of the three-course record, and the seven the new targets read (Foundry Park Rookie novice, Amateur novice, and Amateur casual; Stag Moor Amateur casual, Pro skilled, and Tour expert; and Stag Moor Amateur casual in calm air). The golfer and mechanics cells stay on the three original courses. That is 2,400 rounds a seed. The core suite has 33 cells. On a machine shared with other work, a targets seed took 343 s and 338 s on 12 workers, and the core seed 192 s.

Every current number below comes from one set of runs on the current files. They are the three suites, the friends on two seeds, Amateur casual on every course again with each throw kept (for the putting table), and the shortest arm on Stag Moor. The commands are under "Rerun it".

Rounds are seeded, and a rerun gives the same rounds on any number of workers. The core suite on 271828, run again on 5 workers, matched the 12-worker run in every round of all 33 cells, and its file is the same byte for byte once the timings are left out. The putting reruns on 6 workers match the suites' cells exactly too. The tool adds up each cell's rounds in round order, whatever order the workers finish them in, so a cell's stored means match to the last digit as well.

A round is one stream of play: what happens on one hole moves the random draws of every hole after it. So a change to one hole draws the rest of that course's rounds again, and a course's score on one seed can move by a stroke or more even where the change is small.

## Targets

Baseline is the published build before the five-course pass. It had no Foundry Park or Stag Moor, its hole, putting, driving, and OB rows read three courses, and its course-order row ranked three. Now those rows read all five.

| Target | Want | Baseline 7919 | 60013 | 271828 | Now 7919 | 60013 | 271828 | Pooled | |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rookie, novice | −2 to +6 | +3.0 | +3.7 | +3.5 | +2.8 | +2.7 | +2.4 | +2.6 | pass |
| Rookie, casual | −8 to −1 | −6.0 | −5.0 | −5.7 | −6.0 | −5.0 | −5.1 | −5.4 | pass |
| Amateur, novice | +6 to +16 | +14.1 | +14.0 | +12.8 | +12.5 | +12.6 | +12.9 | +12.7 | pass |
| Amateur, casual | −1 to +7 | −0.3 | +0.2 | −0.6 | −0.2 | +0.3 | −0.3 | −0.1 | pass |
| Amateur, skilled | −9 to −2 | −6.3 | −5.6 | −6.2 | −6.4 | −5.3 | −6.3 | −6.0 | pass |
| Pro, skilled | −4 to +4 | −1.2 | −0.5 | −1.3 | −1.4 | −1.2 | −1.1 | −1.2 | pass |
| Pro, expert | −10 to −3 | −5.1 | −4.6 | −5.0 | −4.6 | −5.1 | −5.4 | −5.0 | pass |
| Tour, expert | −5 to +3 | −0.7 | −0.9 | −1.1 | −1.3 | −0.8 | −1.1 | −1.1 | pass |
| Foundry Park, Rookie, novice | −6 to +2 | | | | −3.9 | −4.5 | −4.3 | −4.2 | pass |
| Foundry Park, Amateur, novice | −2 to +8 | | | | +4.8 | +2.6 | +4.0 | +3.8 | pass |
| Foundry Park, Amateur, casual | −9 to −2 | | | | −7.2 | −7.3 | −8.3 | −7.6 | pass |
| Stag Moor, Amateur, casual | +3 to +12 | | | | +5.7 | +6.4 | +6.3 | +6.1 | pass |
| Stag Moor, Pro, skilled | 0 to +9 | | | | +6.0 | +5.2 | +4.7 | +5.3 | pass |
| Stag Moor, Tour, expert | −3 to +7 | | | | +5.8 | +5.7 | +5.0 | +5.5 | pass |
| Worst hole, Amateur casual | +1.0 or better | +0.8 | +0.8 | +0.5 | +0.9 (Copper Mesa 3) | +0.9 (Stag Moor 12) | +0.7 (Stag Moor 9) | +0.6 (Stag Moor 10) | pass |
| Holes at par +4 or worse | under 3% | 0.60% | 0.42% | 0.23% | 0.47% | 0.69% | 0.58% | 0.58% | pass |
| A carry the shortest arm can't make or avoid | none | | | | none on Stag Moor | | | | pass on Stag Moor, 7919 only |
| Putts inside 3.3 m | 97% or better | 100% of 69 | 98.4% of 61 | 98.5% of 67 | 97.8% of 90 | 99.0% of 103 | 97.9% of 94 | 98.3% of 287 | pass |
| C1X (3.3–10 m) | 65–80% | 70.4% | 71.7% | 72.5% | 70.0% | 70.3% | 70.3% | 70.2% | pass |
| C2 (10–20 m) | 18–35% | 24.6% | 23.6% | 23.0% | 21.6% | 22.0% | 23.0% | 22.2% | pass |
| Fairways, forest | 45–65% | 51.4% | **43.9%** | 53.2% | 48.2% | 45.0% | 50.4% | 47.9% | pass |
| Fairways, links | 60–80% | 70.8% | 63.3% | 75.3% | 71.0% | 66.5% | 73.3% | 70.3% | pass |
| Fairways, desert | 55–75% | 63.9% | 61.7% | 66.4% | 66.4% | 64.2% | 65.6% | 65.4% | pass |
| Fairways, urban | 65–90% | | | | 69.6% | 66.3% | 72.5% | 69.4% | pass |
| Fairways, highlands | 40–65% | | | | 48.3% | 42.5% | 45.6% | 45.5% | pass |
| OB per 18, forest | 1.0 or less | 0.15 | 0.23 | 0.15 | 0.15 | 0.38 | 0.17 | 0.23 | pass |
| OB per 18, links | 2.0 or less | 0.20 | 0.23 | 0.15 | 0.15 | 0.30 | 0.23 | 0.23 | pass |
| OB per 18, desert | 1.5 or less | 0.57 | 0.60 | 0.40 | 0.68 | 0.65 | 0.75 | 0.69 | pass |
| OB per 18, urban | 1.0 or less | | | | 0.10 | 0.07 | 0.03 | 0.07 | pass |
| OB per 18, highlands | 2.5 or less | | | | 0.65 | 0.82 | 0.85 | 0.78 | pass |
| Farthest golfer from the roster mean | 1.5 or less | 0.62 | 0.91 | | 0.69 (Tomás) | 0.76 (Dane) | | 0.62 (Dane) | pass |
| Each golfer leads a stat | all eight | **5 of 8** | **4 of 8** | | **5 of 8** | **6 of 8** | | **5 of 8** | fail, as before |
| Analog minus 3-click, casual | within 2 | −0.87 | −0.46 | | −0.67 | −1.06 | | −0.87 | pass |
| Analog minus 3-click, skilled | within 2 | +0.66 | +0.23 | | +0.38 | −0.27 | | +0.05 | pass |
| Windy against default, Saltgrass | +2 to +6 | +4.07 | +3.40 | +5.27 | +3.83 | +4.75 | +4.82 | +4.47 | pass |
| Windy against default, Cedar Hollow | 3 or less | +1.60 | +1.65 | +1.02 | +1.95 | +1.18 | +0.38 | +1.17 | pass |
| Calm against default, Stag Moor | 2 to 8 better | | | | −5.58 | −6.45 | −6.85 | −6.29 | pass |
| Courses in order, Amateur casual | easiest to hardest | −5.2, +0.2, +4.2 | −4.0, +1.2, +3.5 | −5.8, +0.3, +3.6 | −7.2, −4.5, −0.8, +4.6, +5.7 | −7.3, −4.5, +1.2, +4.1, +6.4 | −8.3, −5.1, +0.1, +4.1, +6.3 | −7.6, −4.7, +0.1, +4.3, +6.1 | pass |
| Saltgrass minus Foundry Park | +1.0 or more | | | | +2.63 | +2.90 | +3.25 | +2.92 | pass |
| Stag Moor minus Copper Mesa | +1.0 or more | | | | +1.08 | +2.25 | +2.17 | +1.83 | pass |

One target misses: the stat leads fail on both seeds and pooled, as they did at baseline. Every other target passes on every seed that measured it, the step from Copper Mesa to Stag Moor included. That step is thinnest on 7919, at 1.08. The carry target was measured on one seed only: Stag Moor, 7919, Amateur. Forest fairways, which failed on 60013 at baseline, pass there at 45.0%, on the floor.

The mechanics rows for the novice and the expert are not in the suite; an earlier pass measured them (novice −5.76, expert +0.05), and they were not rerun.

## Scores by course

Mean score to par over 18, pooled over three seeds (120 rounds a cell). Blank cells are not in the suite.

| Difficulty | Persona | Foundry Park | Saltgrass | Cedar Hollow | Copper Mesa | Stag Moor | Three original |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rookie | novice | −4.2 | −2.0 | +3.7 | +6.2 | | +2.6 |
| Rookie | casual | | −10.1 | −5.1 | −0.9 | | −5.4 |
| Amateur | novice | +3.8 | +6.9 | +14.7 | +16.5 | | +12.7 |
| Amateur | casual | −7.6 | −4.7 | +0.1 | +4.3 | +6.1 | −0.1 |
| Amateur | skilled | | −10.0 | −6.3 | −1.7 | | −6.0 |
| Pro | skilled | | −5.9 | −0.7 | +3.0 | +5.3 | −1.2 |
| Pro | expert | | −9.2 | −5.0 | −0.9 | | −5.0 |
| Tour | expert | | −6.0 | −0.6 | +3.4 | +5.5 | −1.1 |

One 40-round Amateur casual cell has a standard error of about 0.6 of a stroke (0.44 to 0.83 over these fifteen cells), so a single seed moves one course's mean by that much, one sigma.

## Champoeg Oak Grove

Champoeg is a survey of a real course, so it is measured but not tuned, and the ladder leaves it out (`SURVEYED` in `src/ai/balance.ts`). The targets suite still runs its Amateur casual cell, which the savanna rows for driving and OB read. One seed (7919), 40 rounds a cell, Bo, 3-click, calm:

| Difficulty | Persona | To par | Fairways | OB per 18 |
| --- | --- | --- | --- | --- |
| Rookie | novice | +0.7 | 59% | 0.50 |
| Rookie | casual | −5.3 | 73% | 0.15 |
| Amateur | novice | +10.4 | 46% | 0.80 |
| Amateur | casual | −1.6 | 53% | 0.38 |
| Amateur | skilled | −5.0 | 59% | 0.20 |
| Pro | skilled | −1.5 | 77% | 0.23 |
| Pro | expert | −4.7 | 76% | 0.03 |
| Tour | expert | −1.7 | 65% | 0.28 |

It plays between Saltgrass Links and Cedar Hollow, which is where the menu lists it. The hardest holes for the Amateur casual are 10 (+1.0, the long par 4 through the mando gate, under low limbs) and 12 (+0.5); the easiest are 4 and 5 (−0.6 each). Fairways run lower than in a park because the lanes are narrow, the grass grabs a disc where it lands, and each trunk in a lane keeps a collar of long grass.

```sh
npx tsx tools/playtest.ts --course champoeg --difficulty rookie,amateur,pro,tour --persona novice,casual,skilled,expert --rounds 40 --seed 7919
```

## Putting and driving

Amateur, casual. A putt is a throw from inside 20 m. Gimmes inside 3 m are not thrown, so the first row is 3.0–3.3 m.

| Distance | Made |
| --- | --- |
| 3.0–3.3 m | 98.3% of 287 |
| 3.3–5 m | 95.0% of 1858 |
| 5–7.5 m | 76.4% of 2911 |
| 7.5–10 m | 50.6% of 3282 |
| 10–15 m | 27.6% of 3687 |
| 15–20 m | 11.2% of 1825 |

The distance table needs every throw, so it comes from a rerun of the fifteen Amateur casual cells with `--throws` on 6 workers. Every rerun cell matches the suite's cell exactly, so the table reads all fifteen, and its counts are the Targets rows' own: 287 putts inside 3.3 m with 282 made, 8,051 C1X tries with 5,651 made, and 5,512 C2 tries with 1,223 made.

| Course | To par | C1X | C2 | Fairways | OB per 18 | Par 4 and 5 drive | Tree hits a round | Birdies a round | Par +4 or worse | Worst hole |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Foundry Park | −7.6 | 74.7% | 26.0% | 69.4% | 0.07 | 115 m | 1.9 | 10.0 | 0.23% | 2 (E) |
| Saltgrass Links | −4.7 | 71.0% | 25.4% | 70.3% | 0.23 | 128 m | 0.3 | 7.9 | 0.23% | 15 (E) |
| Cedar Hollow | +0.1 | 70.7% | 24.6% | 47.9% | 0.23 | 101 m | 8.0 | 5.5 | 0.32% | 11 (+0.5) |
| Copper Mesa | +4.3 | 69.8% | 21.4% | 65.4% | 0.69 | 123 m | 3.6 | 3.9 | 0.97% | 3 (+0.6) |
| Stag Moor | +6.1 | 64.8% | 16.5% | 45.5% | 0.78 | 123 m | 0.8 | 3.1 | 1.16% | 10 (+0.6) |

In the Worst hole column, E is even par. Stag Moor's putting rates are the lowest of the five. The wind is the likely cause, since a windy day moves a 15 m putt more than the bots' make chance allows for, but these runs have no calm-air putting breakdown to prove it. The putting targets hold over the five courses together.

## Golfers

Amateur, skilled, 3-click, the three original courses, pooled over two seeds (80 rounds a course, 240 a golfer). The roster mean is −5.82, and the roster runs from −6.43 (Dane) to −5.30 (Tomás).

| Golfer | To par | Off the mean | Fairways | C1X | C2 | Longest throw | Scrambles | OB per 18 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Mara | −5.90 | −0.08 | 78.8% | 80.4% | 30.6% | 136 m | 81.2% | 0.18 |
| Dane | −6.43 | −0.62 | 46.8% | 75.9% | 27.4% | 176 m | 81.9% | 0.29 |
| Priya | −5.55 | +0.27 | 78.0% | 88.3% | 38.8% | 133 m | 84.1% | 0.23 |
| Tomás | −5.30 | +0.52 | 71.1% | 76.1% | 27.6% | 143 m | 78.0% | 0.13 |
| June | −5.45 | +0.37 | 71.6% | 78.6% | 29.6% | 142 m | 80.4% | 0.23 |
| Bo | −5.84 | −0.02 | 69.9% | 78.9% | 29.0% | 141 m | 81.0% | 0.17 |
| Ingrid | −5.64 | +0.17 | 77.4% | 77.7% | 29.3% | 137 m | 78.5% | 0.22 |
| Kofi | −6.42 | −0.60 | 53.0% | 76.9% | 27.6% | 169 m | 81.2% | 0.20 |
| Marcus | −5.80 | +0.02 | 53.5% | 74.9% | 28.2% | 168 m | 79.4% | 0.26 |
| Nathan | −5.85 | −0.03 | 68.0% | 79.7% | 31.1% | 148 m | 80.9% | 0.22 |
| Caleb | −5.79 | +0.03 | 60.9% | 80.8% | 33.2% | 146 m | 81.2% | 0.28 |
| Daniel | −5.85 | −0.03 | 71.9% | 83.8% | 35.4% | 138 m | 83.1% | 0.23 |

The four friends are not in the roster targets, but each should play like a roster golfer: inside the roster's range, and within half a stroke of its mean. All four are, on each seed as well as pooled.

| Friend | Before: ratings | Before: to par, off the mean | After: ratings | After: to par, off the mean |
| --- | --- | --- | --- | --- |
| Marcus | 88/70/68/72/76/76 | −6.82, −1.00 (out of range) | 88/67/67/66/81/81 | −5.80, +0.02 |
| Nathan (left) | 75 across | −5.88, −0.05 | unchanged | −5.85, −0.03 |
| Caleb | 80/62/62/76/82/88 | −5.07, +0.75 (out of range) | 80/65/65/80/80/80 | −5.79, +0.03 |
| Daniel | 70/76/78/90/68/68 | −6.80, −0.98 (out of range) | 70/70/70/90/75/75 | −5.85, −0.03 |

Ratings are power, accuracy, control, putting, forehand, and scramble. The Before columns are history. They were measured in the five-course pass, on its tuning and the same seeds, with the old ratings, before the caddie learned walls, and were not rerun. The After columns are this rerun. The friends play the three original courses, so only Copper Mesa's new benches moved them.

What the owner said stays plain in the numbers. Marcus has the biggest arm of the four (88; the others 80, 75, and 70) and the longest throws (168 m against 148 m at most). Caleb has the lowest accuracy and control (65 and 65; the others 67 or more). Nathan is the left-hander. Daniel is the best putter (90; the others 80 or less), with the best C1X and C2 of the four. Every friend sums to 450. The bags are unchanged: none held a disc wrong for its arm. The ratings were picked from runs of thirteen variants on the same two seeds, with a runner that patches a golfer's ratings in each worker; its results matched the full playtest to the hundredth wherever both ran.

"Leads" uses the stats the results screen shows: score, longest throw, longest putt, tree hits, fairways, C1X, C2, OB, scrambles, C1 in regulation, and birdies. Pooled, June, Bo, and Ingrid lead nothing, as at baseline. On 7919 it is Tomás, June, and Ingrid; on 60013, June and Bo.

## The ladder

- **Foundry Park, Rookie novice: −4.2; Amateur novice: +3.8.** On the easiest course a first-timer shoots about four under on Rookie, reaching the pickup on 0.19% of holes, and about four over on Amateur, the default, reaching it on 1.25%. No hole there averages more than +0.80 for anyone measured, on any seed. Engine House (10), whose gateway and walls once drew the caddie's throws, sends a first-timer to the pickup in 0 of 120 rounds on Rookie and 2 of 120 on Amateur.
- **Rookie, novice: +2.6** on the three original courses. Comfortable on every course: the pickup comes on 0.4% of holes at Saltgrass, 0.6% at Cedar Hollow, and 1.9% at Copper Mesa.
- **Amateur, casual: −0.1.** Par golf on the original three, −7.6 at Foundry Park, and +6.1 on Stag Moor. It reaches the pickup on 0.58% of holes across the five courses.
- **Tour, expert: −1.1** on the original three, +5.5 on Stag Moor.
- **Amateur, novice: +12.7.** Better than bogey golf, as §19 asks. The pickup comes on 1.5% of holes at Saltgrass, 3.4% at Cedar Hollow, and 4.7% at Copper Mesa, most on Copper Mesa 2, 3, and 6 (11 of 120 rounds each), Copper Mesa 14 (10), and Cedar Hollow 2 and 16 (9 each).
- **The courses rank as designed** on every seed: Foundry Park, Saltgrass, Cedar Hollow, Copper Mesa, Stag Moor. Pooled, Foundry Park sits 2.9 strokes under Saltgrass and Stag Moor 1.8 over Copper Mesa.
- **The top step holds on every seed.** Stag Moor minus Copper Mesa reads +1.08 on 7919, +2.25 on 60013, and +2.17 on 271828: +1.83 pooled. One 40-round cell carries about 0.6 of a stroke of noise, so a later change to either course can move a single seed's step by most of a stroke. That is why the step was also read on a panel of twelve other seeds, Amateur casual, 40 rounds each. Before the longer holes it averaged +1.91, varied from seed to seed with a standard deviation of 0.83, and fell under 1.0 on 2 of the 12 (lowest +0.17). Now it averages +2.61, with a standard deviation of 0.88, and none of the 12 falls under 1.0 (lowest +1.40). Over those twelve seeds Stag Moor rose from +5.25 to +5.94 and Copper Mesa stayed at +3.34.
- **Stag Moor is hard in sum, not in one hole.** For a casual player no hole averages more than +0.63 pooled (10), and the next costliest are spread round the course: 13, 9, and 12, at +0.53 to +0.61. Calm air there saves 6.3 strokes.
- No hole hit the 20-throw cap in any run.

## What changed

### This rerun

Five things changed since the last record, and the whole record was run again for them.

**Stag Moor is longer.** §10 puts its holes near the top of each par's range, and several were not. Six holes grew, each by moving the basket on along its last leg, with the green's mound, plateau, or ridge moving with it. Hazards, walls, burns, and bogs stay where they were.

| Hole | Par | Before | After | Moved with the basket |
| --- | --- | --- | --- | --- |
| 1, The Drove Road | 4 | 211 m | 240 m | the green's mound; the ridges beside the hole run 29 m farther |
| 4, Sheep Fank | 4 | 230 m | 241 m | the green's mound |
| 7, Corrie | 4 | 244 m | 247 m | the green's hollow and the ridge behind it |
| 10, Peat Hags | 4 | 229 m | 245 m | the green's mound |
| 11, Standing Stones | 3 | 112 m | 122 m | the knoll and the ring of stones |
| 15, Black Burn | 4 | 241 m | 245 m | the green's mound |

Hole 1's tip said the green is just through the gate in the dyke. It is now 90 m past it, and the tip says "The green is a long way past it." The course is 4,024 m long before and 4,097 m after.

The aim was about seven tenths of a stroke for a casual player on Amateur, so that the step above Copper Mesa holds on every seed. Each hole was first played alone at several lengths, 2,000 rounds a length. Summed over the six holes, the lengths add about 0.67 of a stroke for a casual player in the course's wind and 0.71 in calm air, and about 0.65 for a skilled player on Pro and 0.67 for an expert on Tour. In the course's wind, fairway hits on the six holes moved by two points or less. In calm air hole 4's fell from about 40% to about 11%: at the new length the caddie takes a different line on the dogleg.

It took four tries. The first ran the three suites, the second and the third ran only the suite on 7919 before they were dropped, and the fourth is the whole record. Each try on different lengths draws every Stag Moor round again, and the step on 7919 came out at 1.10, 1.25, 0.97, and 1.08. The first lengthened four of these holes (1, 4, 10, and 11), adding about 0.56 of a stroke by the single-hole runs; it kept every target that passed before, but its step on 7919 was under the 1.15 aimed for. The second also lengthened hole 14 to 138 m, which played alone cost a skilled player on Pro 0.24 of a stroke, too much for the Pro and Tour budget, so it went. The third lengthened hole 15 instead, and its step on 7919 fell to 0.97. The fourth added 3 m on hole 7 as well. The first and the fourth both keep every target that passed before; the record above is the fourth, which spends more of the budget for a casual player and less of the Tour band on 7919 (+5.8 against +6.2).

**Copper Mesa's benches.** The escarpment on holes 7, 13, and 15 came down in rows of identical steps, which read as a washboard. It now comes down in a few uneven bands: a lip, one or two cliffs, ledges of different widths, and talus at the foot. This was for looks. For a casual player on Amateur, pooled, hole 7 went from +0.25 to +0.30, hole 13 stayed at +0.32, and hole 15 went from +0.22 to +0.16. The course as a whole reads +4.3 against +3.9 before. Almost all of that is on holes the change did not touch, whose rounds it draws again.

**Stag Moor 12's loch.** Most of the loch lay past the edge of the hole's detailed ground, where its far shore drew as straight lines. It now lies wholly inside that ground, with an irregular far shore. The shore beside the fairway is where it was. Inside the bounds the loch is about a third smaller, and a strip of dry ground now lies between its right shore and the boundary. This was for looks too: played alone, 2,000 rounds before and after, the hole reads +0.49 and +0.51 for a casual player on Amateur.

**A caddie fix.** On a hole with walls, the caddie's plan depended on what it had planned before on that hole. The marks it uses to price a wall could be overwritten by an earlier plan before it read them. So a seeded round on Foundry Park or Stag Moor, the two courses with walls, could come out differently from one run to the next, and in the game a bot's throw, or the caddie's advice, could differ for the same lie. The wall pricing now reads its marks before anything can overwrite them. The same rounds, with only this fix, moved these cells against the last record: Foundry Park Rookie novice on all three seeds (60013 −4.35 to −4.475, 7919 −3.85 to −3.925, 271828 −4.325 to −4.3), Foundry Park Amateur novice on 7919 (+4.775 to +4.8), Stag Moor Tour expert on 7919 (+4.925 to +4.825) and 271828 (+4.15 to +4.25), Stag Moor Pro skilled on 7919 (+5.9 to +5.875), and Stag Moor Amateur casual in calm air on 7919 (−1.225 to −1.2) and 60013 (−0.55 to −0.425). A few more Foundry Park and Stag Moor cells kept their score and moved only in their stats, such as Foundry Park's urban fairways on 60013 (66.7% to 66.3%). No target changed pass or fail for it, and no round on the other three courses moved.

**The playtest tool** now adds each cell's rounds up in round order, not in the order its workers finish them. A cell's printed numbers are the same as before to every digit shown; its stored means no longer differ in their last digits from one run to the next.

### The five-course pass

The figures in this part are as that pass measured them.

The caddie now prices lines out of trouble and knows walls, free relief moved, the power tick changed, and two courses arrived. Before that pass's changes, on the same three seeds, Amateur casual read −0.8, −0.1, and −1.1: the last outside its band, and the first within 0.2 of a stroke of the floor.

| Number | Before | After | Why |
| --- | --- | --- | --- |
| `throw` golfer spread: heading, hyzer, launch, nose, speed | 1.4, 1.4, 0.7, 0.7, 0.0165 | 1.47, 1.47, 0.735, 0.735, 0.0173 | Five percent more of the golfer's own spread gives back what the smarter caddie and kinder relief took. It reaches both swings alike, so the mechanics stay together. Amateur casual went to −0.4, +0.2, and −0.4. |
| Marcus, Caleb, Daniel | see "Golfers" | see "Golfers" | Each now plays like a roster golfer. |
| Stag Moor 12 | | | The loch's near shore 5 m farther right and the landing 1 m wider each side. It averaged +1.0 for a casual player on one seed; then +0.58, +0.45, and +0.17. |
| Stag Moor 18 | | | The green's knoll 3 m high, not 4. Approaches and putts that missed it rolled down the slopes: the hole averaged +1.1 for a casual player on one seed, and then +0.40, +0.90, and +0.63. |
| Stag Moor 2, 5, and 7 | exposure 0.9, 0.95, 0.85 | the theme's 1.0 | Gives back the strokes the knoll took, spread over three holes, toward Stag Moor's step above Copper Mesa. Hole 1 keeps its shelter as the gentle start. |
| Foundry Park 16 | | | The works wall ends 12 m short of the basket, not 14 m past it. Drives that finished behind it took throw after throw into the brick: a first-timer on Rookie or Amateur reached the pickup there in 17 of 240 rounds before, and in 1 of 240 after. |
| Foundry Park 12 | `bank` −0.02 | +0.02 | `bank` is rise toward the right, so the lawn fell away from the millrace. It now leans toward it, as the hole means, and the tip says so. |
| Foundry Park 8 | | | The tip said a short miss stays dry; short and left is in the pond. It now says to miss right. |

Tried and dropped:

- A costlier late press (`throw.headingTimingDeg` 7 to 8, `hyzerTimingDeg` 1.0 to 1.15). Casual rose 1.1 on 7919, but only on 3-click: analog minus 3-click for the casual player went from −0.90 to −1.98, and Copper Mesa rose 1.4 strokes, leaving Stag Moor 0.6 above it.
- Ten percent more golfer spread. Forest fairways fell to 40.7% on one seed.
- Harsher lies off the fairway (rough, deepRough, and forestFloor up to 0.88 / 1.45, 0.82 / 1.60, and 0.88 / 1.45 in power and error). It held every target, but three of the caddie's progress tests fail with it: from a harsher rough lie the caddie picks shots that start too near a shrub, and a forest pitch-out comes up short of the fairway. Those tests describe the caddie, not the tuning, so the change went.
- Harder putting (putt heading, hyzer, and speed noise times 1.1). It flips the physics test that checks the make chance falls with difficulty.

The tried-and-dropped numbers were measured before the caddie learned walls and were not rerun.

`src/ai/balance.ts` checks every §19 target: the two new course bands, driving and OB for urban and highlands, Stag Moor in calm air, the five-course order, the one-stroke steps at each end, and the hole, putting, driving, and OB rules over every course that ran.

### Before that

The second pass set the golfer's own spread, the forehand scale, flatter putts, and Rookie, Pro, and Tour noise; moved Cedar Hollow 18's fairway through the blowdown; and set the friends' first ratings. The first fixed the error model, gave each throw its own gust, made the bots' power press follow meter speed, raised the caddie's price for off-fairway lies, and reworked each original course.

## Still imperfect

- **The top step is thinnest on 7919**, at 1.08 strokes. It passes, but the four tries put it at 1.10, 1.25, 0.97, and 1.08 on that seed, where Copper Mesa reads +4.6, so 7919 sits near the line whatever the lengths. On the twelve-seed panel the step now averages +2.61, and its lowest seed is +1.40; a normal spread that wide would still put about one seed in thirty under 1.0.
- **Thin margins on Stag Moor.** The bands leave little room: on every course an expert on Tour scores within a stroke or so of a casual player on Amateur, so Stag Moor's casual band, its Tour band, and the step above Copper Mesa leave a window about two strokes wide. The longer holes spent about seven tenths of a stroke of it. Tour expert there reads +5.8 on 7919, against a ceiling of +7. Calm air saves 6.85 strokes on 271828, where eight is the ceiling.
- **Stag Moor 18's back wall** still stands about 35 m behind the basket, off the hole map. The plan was to bring it to about 14 m once the caddie knows walls, if bots then stop ringing it. The caddie now knows walls, but this rerun did not count throws that ring that wall, so it is unchanged and still to be judged.
- **Stat leads.** June, Bo, and Ingrid lead nothing pooled, as at baseline. This needs roster data or a results-screen stat that rewards their traits, not tuning.
- **Forest fairways** sit at 45.0% on 60013, on the floor. Pooled over three seeds, Cedar Hollow 18 (23.3%), 9 (41.7%), 17 (44.2%), and 2 (45.0%) hold the rate down.
- **Analog novice.** Not rerun. An earlier pass found the analog novice played 5.8 strokes better than the 3-click novice, because the persona's path spread is far gentler than its timing spread and an analog putt carries no press error.
- **Novice pickups.** Copper Mesa 2, 3, and 6 take a first-timer on Amateur to the pickup in 11 rounds of 120 each, Copper Mesa 14 in 10, and Cedar Hollow 2 and 16 in 9.
- **The shortest arm** was rerun on Stag Moor only, on seed 7919, on Amateur, with Bo on the same rounds. Priya (power 64) needs no carry there she can't make or avoid: her costliest hole averages +0.90 (13), under the +1.0 line. But she now trails him by more than she did. As a casual player she shoots +8.28 against Bo's +5.65 (in the last record, +5.85 against +5.03), and she reaches the pickup on 1.11% of holes against his 0.83%. As a novice she shoots +19.25 against his +18.55. Her median tee shot runs from 91 m to 124 m by hole, against his 94 m to 136 m. The gap is not on the longer holes: on those six she scores within a third of a stroke of him, except 15, where her approaches find the water as before (+0.65 against +0.12). Most of it is spread over the other holes, and one 40-round cell carries about 0.6 of a stroke of noise, so this needs a second seed before it is called a trend. The three original courses and Foundry Park were not rerun for her.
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

Each prints the targets it can answer. The friends run pairs with the targets suite on the same seed: round r is the same round in both. The worker count does not change any round. `--golfer <id>` plays any golfer, friends included; `--golfer all` is the eight roster golfers. `--json <file>` keeps every cell, and `--throws` every throw. `--tune '{"throw":{...},"difficulty":{"pro":{...}}}'` tries numbers without editing a file; it merges onto the files as they stand. Use 40 rounds or more a cell, and two seeds for anything near an edge.
