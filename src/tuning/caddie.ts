/**
 * Caddie and bot numbers (DESIGN §8, §19). Owned by caddie-bot; the balance pass may edit them.
 * Costs are in strokes: the caddie picks the shot with the fewest expected strokes to hole out.
 */
import type { BotPersona, SurfaceType } from '../core/types';

export interface CaddieTuning {
  /** Expected strokes to hole out from a resting spot, by distance to the basket (m). Piecewise linear. */
  strokes: [number, number][];
  /** Past the last row, strokes grow by this much per meter. */
  strokesPerMBeyond: number;
  /** A rest this close counts as one stroke: the gimme. */
  gimmeM: number;

  /** Stroke and distance: OB or water, then a throw from the edge. */
  obPenalty: number;
  hazardPenalty: number;
  mandoPenalty: number;
  /** The perfect flight meets a trunk: a real one scatters. */
  trunkHitPenalty: number;
  /** Share of the distance left at a crown that a branch strike costs. Perfect previews fly through canopies; real throws do not. */
  canopyLossShare: number;
  /** A crown within nearCrownM of the lie costs nearCrownLossShare instead. */
  nearCrownM: number;
  nearCrownLossShare: number;
  /** Trunks this far off the line (m) can be clipped by a real throw; a clipped throw costs this much more. */
  trunkRiskReachM: number;
  treeHitLoss: number;
  /** Extra effective distance for a spot with no clear look forward (m). */
  jailedM: number;
  /** Cost of the next lie, by surface. */
  lieCost: Record<SurfaceType, number>;

  /** A line needs this much room beside a trunk, away from its ends (m). */
  trunkClearanceM: number;
  /** A line whose branch-strike chance passes this is not clear. */
  canopyClear: number;
  /** Cell size of the per-hole cache of "clear next shot" distances (m). */
  lookCellM: number;

  /** Risk model: one sigma of heading (deg) and power for a typical player, before attributes and difficulty. */
  riskHeadingSdDeg: number;
  riskPowerSd: number;
  /** Extra sideways spread from shape misses, per meter of shot at riskShapeRefM; it grows with length. */
  riskShapeFrac: number;
  riskShapeRefM: number;
  /** Extra distance spread, as a fraction of the shot. */
  riskDistFrac: number;
  /** Rings of eight risk samples: radius in sigmas, and the share of the spread each stands for. */
  riskRings: { radius: number; weight: number }[];
  /** Weight of the planned rest itself; the rings share the rest. */
  riskCenterWeight: number;

  /** Air-only probes per suggestion, and full previews. A count, not a clock, so the caddie stays deterministic. */
  maxProbes: number;
  maxFullProbes: number;
  /** Probes per shape while steering a shot onto its target. */
  refineProbes: number;
  /** Close enough to the target (m), and as a fraction of the shot. */
  refineTolM: number;
  refineTolFrac: number;
  /** Discs tried per target. */
  shortlist: number;
  /** Layup targets along the path: spacing (m) and how many to probe. */
  layupStepM: number;
  layupTargets: number;
  /** Also try the best layup no farther than this share of the best one's distance. */
  shortLayupFrac: number;
  /** Off the fairway, open spots are sought all around the lie at these distances (m). */
  fanDistancesM: number[];
  /**
   * Off the short grass every straight line out of the lie is priced (lines.ts): this many lines in
   * a fan, each with throws ending at these distances (m).
   */
  fanLines: number;
  lineStopsM: number[];
  /** A line less likely than this to pass untouched is a gap to thread: said so, and flown low. */
  gapClear: number;
  /** A priced line flies 1 m over the lie, rising at lineRiseDeg to lineCapM over it (m). */
  lineRiseDeg: number;
  lineCapM: number;
  /** Rising ground ends a line only where a lofted throw (lobRiseDeg, to lobCapM over the lie) would meet it too. */
  lobRiseDeg: number;
  lobCapM: number;
  /** Disc radius, so a gap is measured from the rim (m). */
  rimM: number;
  /**
   * A throw's first startM meters are open when they pass every shrub, trunk, rock, and low crown
   * with startRoomM to spare past the rim, plus startSpread per meter out (m).
   */
  startM: number;
  startRoomM: number;
  startSpread: number;
  /**
   * Off the short grass a throw never starts through trouble when an open line also makes
   * progress. When none does, a start that is not open is priced: this chance that a real throw
   * clips there and gets nowhere. Measured off the short grass: about half of casual and novice
   * throws whose start is not open clip in the first 8 m, against 2 to 4% of open ones.
   */
  startClipChance: number;
  /**
   * Walls (DESIGN §8). A look over or past a wall needs wallLookClearM over its top or under a
   * lintel, and a trunk's room beside an end. A priced line over a wall flies wallStartM over the
   * lie, rising at wallRiseDeg, no higher than wallApexFrac of the throw, and comes down to its stop
   * at wallDescentDeg. A poor throw misses high or low by wallSpreadV times its sideways spread:
   * measured for casual and skilled bots, 0.2 to 0.3 of the caddie's sideways spread.
   */
  wallLookClearM: number;
  wallStartM: number;
  wallRiseDeg: number;
  wallApexFrac: number;
  wallDescentDeg: number;
  wallSpreadV: number;
  /**
   * A wall the usual line does not clear may still go under a lofted one (the high launch): it
   * flies a meter over the lie rising at wallLoftRiseDeg, peaks at wallLoftApexFrac of the throw
   * (no higher than wallLoftCapM), and drops to its stop at wallLoftDescentDeg. Measured for a
   * 30° approach: 2.4 m up 3 m out, 3.8 m at 6 m, a peak a quarter of the throw, and a fall steeper
   * than 45°: the shape of a throw launched wallLaunchDeg over the usual. Its height misses by
   * wallLoftSpread times the usual line's.
   */
  wallLoftRiseDeg: number;
  /** Launch change for that lofted throw over a wall (deg). */
  wallLaunchDeg: number;
  wallLoftApexFrac: number;
  wallLoftCapM: number;
  wallLoftDescentDeg: number;
  wallLoftSpread: number;
  /**
   * Walls are priced with the caddie's spread times this, sideways and in length. Measured against
   * casual throws in gusty wind on both walled courses: at 1 the priced strike chance ran 1.7 times
   * the real one.
   */
  wallSpread: number;
  /** Sideways spread per meter of throw that gusts add for walls, per m/s of steady crosswind. */
  wallGustSpread: number;
  /** A line to the basket a real throw meets a wall on more often than this is not clear. */
  wallBlockChance: number;
  /** A wall this many long-spreads past a planned rest is in reach of a throw that runs long. */
  wallRunoutSd: number;
  /** Extra room past a wall, beside, over, or under it, for a throw's first startM meters to be open (m). */
  wallStartRoomM: number;
  /** A wall runs on where a trunk stops: one this far off a flight (m) can still be met by a wide miss. */
  wallRiskReachM: number;
  /** Strokes a wall strike costs past where it leaves the disc: a lie at the foot of a wall is a poor one. */
  wallHitLoss: number;
  /**
   * Strokes lost to resting within wallFootM (m) in front of a run of wall too close to throw over
   * it: measured from noisy hole-outs at the foot of a dyke against a few meters back.
   */
  wallFootLoss: number;
  wallFootM: number;
  /** A plan whose perfect throw meets a wall gives way to one that misses every wall and costs no more than this over it. */
  wallSwapCost: number;
  /** Wall-free air probes previewed at most when every finalist meets a wall. */
  wallSwapTries: number;
  /** A plan whose long throws meet a wall past the rest this often is tried shorter too. */
  wallShortChance: number;
  /**
   * A plan whose throws meet a wall beside its line this much more often on one side than the
   * other is tried with its line moved these distances away from it where it passes (m).
   */
  wallShiftChance: number;
  wallShiftM: number[];
  /** Openings in a wall toward the basket tried as targets, each played at least this far past the wall (m). */
  openingTargets: number;
  openingPastM: number;
  /** Off the short grass, rising ground this close in front of the lie (m) blocks the basket as a crown does. */
  frontM: number;
  /** A plan whose throws meet some wall this often is also tried on a higher launch. */
  wallLoftChance: number;
  /** A missed putt passes this far wide of the pole (m), on to whatever wall stands behind. */
  puttMissM: number;
  /** Angles tried on the best shapes (deg). */
  hyzerVariantsDeg: number[];
  /** Launch change for a low line under the crowns, and for a high one over a bank or a shrub (deg). */
  lowLaunchDeg: number;
  highLaunchDeg: number;
  /** Strokes added for the golfer's other style, so it wins only when clearly better. */
  otherStylePenalty: number;
  /** Strokes added for a tomahawk or thumber, the escape shots. */
  overhandPenalty: number;
  /**
   * When the best shot covers less than this share of the way to its target, or leaves no fewer
   * expected strokes than the lie (less stallMargin), try a high launch and overhands, with this
   * many extra probes.
   */
  escapeShare: number;
  stallMargin: number;
  /** Off the short grass, also try them when the best shot saves fewer strokes than this. */
  escapeCut: number;
  escapeProbes: number;
  /**
   * When the full preview of the chosen shot makes no progress after all, this many more probes
   * for a spot with a clear look and for escapes, and this many more full previews.
   */
  rescueProbes: number;
  rescueFull: number;
  /** New targets the rescue flies at most: a clear look, and the cheapest priced lines. */
  rescueLines: number;
  /**
   * An air probe resting this close (m) to one whose full preview was stopped well short, and
   * leaving within this heading of it (rad), is not previewed.
   */
  wrongRestM: number;
  wrongHeadingRad: number;
  /** Strokes per degree of hyzer or anhyzer: a flat throw is easier to repeat. */
  anglePenaltyPerDeg: number;
  /** Extra sideways spread per radian between the aim and where it rests: big curves are touchy. */
  riskCurveFrac: number;
  /** Strokes per unit of power below lowPowerFloor: a half-power drive is a poor approach. */
  lowPowerPenalty: number;
  lowPowerFloor: number;
  /** Slide after landing by surface (m), for air-only probes. */
  slideM: Record<SurfaceType, number>;
  /** Horizontal distance gained per meter the ground drops (or lost per meter it rises). */
  dropGainM: number;
  /** distance ∝ speed^speedExponent, for first guesses at power. */
  speedExponent: number;

  bot: {
    /** Sweet-spot forgiveness = 1 / lie.errorFactor ^ this. 1 on clean lies. */
    forgivenessPower: number;
    /** Chance of a badly held power press, and how much wider its spread is, per persona (DESIGN §18). */
    tailChance: Record<BotPersona['id'], number>;
    tailScale: number;
    /** Aim slip on putts, as a fraction of the persona's slip, when the game does not aim the putt. */
    puttSlipScale: number;
  };
}

export const caddieTuning: CaddieTuning = {
  strokes: [
    [0, 1.0], [3, 1.0], [5, 1.13], [7.5, 1.28], [10, 1.55], [15, 1.84], [20, 1.93],
    [30, 2.12], [50, 2.32], [80, 2.52], [110, 2.78], [140, 3.0], [200, 3.45], [260, 3.85],
  ],
  strokesPerMBeyond: 1 / 130,
  gimmeM: 3,

  obPenalty: 1.1,
  hazardPenalty: 1.0,
  mandoPenalty: 1.1,
  trunkHitPenalty: 0.15,
  canopyLossShare: 0.4,
  nearCrownM: 20,
  nearCrownLossShare: 0.75,
  trunkRiskReachM: 4,
  treeHitLoss: 0.15,
  jailedM: 35,
  // Measured in bot rounds against a fairway lie at the same distance: off-fairway lies cost a
  // casual player 0.2 to 0.8 strokes. Pricing them honestly keeps the caddie on the short grass.
  lieCost: {
    tee: 0, fairway: 0, green: 0, path: 0, water: 0,
    rough: 0.4, deepRough: 0.25, forestFloor: 0.7, dirt: 0.65, sand: 0.5, rock: 0.75,
  },

  trunkClearanceM: 1.1,
  canopyClear: 0.35,
  lookCellM: 3,

  riskHeadingSdDeg: 3.4,
  riskPowerSd: 0.045,
  riskShapeFrac: 0.03,
  riskShapeRefM: 100,
  riskDistFrac: 0.01,
  // Median radii of the 25–75% and outer 25% annuli of a 2D normal; the inner 25% is the center.
  riskRings: [{ radius: 1.18, weight: 0.5 }, { radius: 2.04, weight: 0.25 }],
  riskCenterWeight: 0.25,

  maxProbes: 32,
  maxFullProbes: 4,
  refineProbes: 3,
  refineTolM: 2.5,
  refineTolFrac: 0.03,
  shortlist: 3,
  layupStepM: 8,
  layupTargets: 2,
  fanDistancesM: [12, 25, 40, 60],
  fanLines: 36,
  lineStopsM: [12, 20, 30, 42, 56, 72, 90, 110, 135, 165, 200, 240],
  gapClear: 0.85,
  lineRiseDeg: 10,
  lineCapM: 4,
  lobRiseDeg: 20,
  lobCapM: 6,
  rimM: 0.11,
  startM: 8,
  startRoomM: 0.2,
  startSpread: 0.03,
  startClipChance: 0.45,
  wallLookClearM: 0.5,
  wallStartM: 1.5,
  wallRiseDeg: 6,
  wallApexFrac: 0.065,
  wallDescentDeg: 15,
  wallSpreadV: 0.3,
  wallLoftRiseDeg: 20,
  wallLaunchDeg: 20,
  wallLoftApexFrac: 0.22,
  wallLoftCapM: 16,
  wallLoftDescentDeg: 45,
  wallLoftSpread: 1.5,
  wallSpread: 0.8,
  wallGustSpread: 0.01,
  wallBlockChance: 0.2,
  wallRunoutSd: 2.5,
  wallStartRoomM: 0.4,
  wallRiskReachM: 16,
  wallHitLoss: 0.35,
  wallFootLoss: 0.45,
  wallFootM: 3,
  wallSwapCost: 0.7,
  wallSwapTries: 3,
  wallShortChance: 0.08,
  wallShiftChance: 0.05,
  wallShiftM: [1, 2.5],
  openingTargets: 2,
  openingPastM: 4,
  frontM: 5,
  wallLoftChance: 0.08,
  puttMissM: 0.5,
  shortLayupFrac: 0.75,
  hyzerVariantsDeg: [18, -15],
  lowLaunchDeg: -4,
  highLaunchDeg: 10,
  otherStylePenalty: 0.12,
  anglePenaltyPerDeg: 0.002,
  overhandPenalty: 0.15,
  escapeShare: 0.35,
  stallMargin: 0.02,
  escapeCut: 0.25,
  escapeProbes: 12,
  rescueProbes: 10,
  rescueFull: 2,
  rescueLines: 3,
  wrongRestM: 2,
  wrongHeadingRad: 0.2,
  riskCurveFrac: 0.25,
  lowPowerPenalty: 0.35,
  lowPowerFloor: 0.6,
  slideM: {
    tee: 4, fairway: 4, green: 4, path: 3, rough: 0.8, deepRough: 0.2, forestFloor: 1.2,
    dirt: 3, sand: 0, rock: 4.5, water: 0,
  },
  dropGainM: 1.5,
  speedExponent: 2,

  bot: {
    forgivenessPower: 1,
    tailChance: { novice: 0.2, casual: 0.06, skilled: 0.02, expert: 0 },
    tailScale: 2.2,
    puttSlipScale: 0.25,
  },
};
