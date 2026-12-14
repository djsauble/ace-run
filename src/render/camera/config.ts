/**
 * When a wall hides a disc from every move a flight or a hold has, as for one at rest hard behind a
 * wall: round the far side or high over it.
 */
const WIDE = {
  yaw: [0, -20, 20, -40, 40, -60, 60, -80, 80, -100, 100, -120, 120, -140, 140, -160, 160, 180],
  elev: [0, 10, 20, 35, 50, 65],
  scale: [1, 0.75, 0.55, 0.4],
} as const;

/** Camera framing numbers (DESIGN §13). Lengths in meters, angles in degrees, times in seconds. */
export const CAM = {
  aim: {
    /**
     * Measured from the lie. A drive's x-step starts about stanceBack behind the release, so this
     * puts the lens about 5.8 m behind the golfer, with the whole run-up and the feet in frame.
     */
    back: 7.6,
    up: 2.5,
    /** How far behind the lie a drive's run-up starts; the golfer's head is this much nearer the lens. */
    stanceBack: 1.8,
    /** Shift to the side away from the golfer's body so the aim line is not hidden behind them. */
    side: 0.45,
    fov: 50,
    /** Where the view aims down the line when no landing is known. */
    lookDist: 55,
    lookMin: 25,
    lookMax: 120,
    /** View pitch on flat ground; the golfer sits in the lower third, feet and all. */
    pitch: -4,
    pitchMin: -14,
    pitchMax: 8,
    /** How much of the ground's rise toward the look point the pitch follows. */
    terrainFollow: 0.7,
    /** Top of a tall golfer's head above the lie, and how far below frame center it must stay. */
    headY: 1.95,
    headMarginDeg: 4,
    /**
     * On a slope the golfer's feet sit no lower in the frame than on level ground, and this much
     * more (deg); and the ground where the view aims stays within farKeep of the half height above
     * the middle.
     */
    bodySlackDeg: 0.5,
    farKeep: 0.65,
    /** Smoothing for a landing that jumps when the shot changes. */
    lookDistTau: 0.3,
    lookOffsetTau: 0.06,
    /** In the trees the aim camera moves in toward the release no closer than this fraction of its distance. */
    minPull: 0.6,
    /** Clear air it keeps from a crown before moving in (m). Other shots keep more. */
    crownMargin: 0.5,
  },
  putt: {
    /** Lower and closer than the aim, but far enough back that the putter shows head to feet. */
    back: 4.9,
    up: 1.5,
    /** Least and most offset to the side; a short putt needs more to keep the basket off the golfer. */
    side: 0.75,
    sideMax: 2.6,
    /**
     * The golfer's half width with a putter out (m), the cage's (m), and the clear gap between them
     * on screen (deg).
     */
    bodyHalf: 0.55,
    cageHalf: 0.32,
    gapDeg: 3.5,
    fov: 42,
    /** Where the feet sit below the middle of the frame, as a fraction of its half height: above the shot panel. */
    feetBelow: 0.3,
    /** The chains stay within this fraction of the half height of the middle. */
    chainsKeep: 0.7,
    /** Chains height above the basket's ground point. */
    chainsY: 0.95,
    minDist: 3,
    maxDist: 24,
  },
  target: {
    back: 16,
    up: 24,
    ahead: 6,
    fov: 45,
    /** Throws this long or more get the full height; shorter ones scale down to minScale of it (m). */
    fullAt: 80,
    minScale: 0.35,
    /**
     * Lower and nearer views, [up, back] in meters, tried in turn when leaves hide the landing from
     * above: the last ones sit under the crowns.
     */
    under: [[14, 12], [9, 10], [5.5, 8], [3.5, 7], [2.4, 6]] as readonly (readonly [number, number])[],
    /** Turns round the landing (deg) tried for the lower views, so the landing zone can show past the trees. */
    turns: [0, -30, 30, -60, 60] as readonly number[],
    /** Scoring the spots: per fraction of the frame in leaves, for leaves or a trunk on the landing, per step down the list, per 60° turned. */
    coverWeight: 2.5,
    hiddenWeight: 2,
    lowerCost: 0.08,
    turnCost: 0.25,
    /** The high view stays when it scores this or less. */
    clearEnough: 0.3,
  },
  map: { fov: 40, margin: 14, frame: 1.12 },
  hold: {
    fov: 40,
    /** The held spot sits this far below frame center, so the line beyond it, and the basket, show above. */
    subjectBelowDeg: 9,
  },
  orbit: { fov: 45 },
  flyover: {
    /** Start this far short of the basket along the path. */
    startBefore: 14,
    startUp: 6,
    /** Extra height mid-sweep, so the hole reads from above its trees' lower branches. */
    midUp: 14,
    fovStart: 52,
    fovMid: 60,
    lookStart: 14,
    lookEnd: 55,
  },
  flight: {
    /** Hold behind the release this long before the chase. */
    hold: 0.3,
    /** The chase eases in over this long. */
    chaseIn: 1.1,
    behind: 4.5,
    above: 1.5,
    /** Off to the aim side, so the trail reads as a curve rather than a line out of the lens. */
    side: 1.2,
    lookAheadMax: 14,
    lookAheadPerSpeed: 0.5,
    fovChase: 55,
    fovLand: 42,
    /** Start moving to the landing view this long before the disc first touches anything. */
    landLead: 1.4,
    landBlend: 2.0,
    /** Average speed of the swing to the landing view (m/s); far swings take longer. */
    landSwingSpeed: 12,
    landUp: 1.5,
    landAhead: -4,
    landDists: [11, 8, 14],
    /**
     * When walls hide the landing from every side-on spot: nearer spots (m), higher up (m), at this
     * cost per meter up.
     */
    wallDists: [3, 5, 7],
    wallUps: [3, 6, 9],
    wallUpCost: 0.15,
    /** Fraction of the disc's travel after landing the side camera follows. */
    landFollow: 0.6,
    headingTau: 0.45,
    anchorTauXZ: 0.12,
    anchorTauY: 0.3,
    vdirTau: 0.2,
    lookTau: 0.25,
    trackTau: 0.07,
    /** Below this horizontal speed the chase heading holds still. */
    headingMinSpeed: 2.5,
    /** After a trunk or rock hit with the landing this close to the chase camera, hold behind instead of swinging to the side (m). */
    hitHoldRange: 18,
    hitBackOff: 3,
    /** The flight view never turns faster than this (deg/s). */
    maxTurnDeg: 110,
    /** The disc stays inside this fraction of the vertical half field of view while it flies. */
    frameKeep: 0.65,
    /** Least ground distance from camera to disc once the chase is under way (m). */
    keepOut: 4,
    puttFovEnd: 36,
    puttPush: 1.5,
  },
  blend: {
    default: 0.9,
    toTarget: 0.8,
    fromTarget: 0.6,
    toMap: 0.8,
    fromMap: 0.7,
    toFlight: 0.45,
    toHold: 1.0,
    jump: 0.7,
  },
  /**
   * Shrubs and rocks (clutter.ts, dodge.ts). Costs are in the same units: a lens inside a shrub
   * costs lensWeight and up; a frame full of leaves coverWeight; every subject point hidden, hiddenWeight.
   */
  clutter: {
    /** Leaf cards reach this far past a shrub's physics volume (m). */
    shrubPad: 0.15,
    /** The lens keeps this much air from a shrub or rock (m). */
    lensMargin: 0.6,
    lensWeight: 3,
    coverWeight: 3,
    hiddenWeight: 2,
    /** A move may not take the lens nearer a crown than this (m), unless it started there. */
    crownMargin: 1.5,
    /** Per fraction of the golfer pushed out of the frame or behind the meter. */
    frameWeight: 20,
    /**
     * The aim view's safe area in normalized screen units: the golfer stays inside `edge`, and out of
     * the swing meter's corner (beyond meterX on the meter's side, below meterY), and the far end of the
     * line no higher than farY. The meter fills 37%
     * of the width in the bottom corner away from the golfer (styles/ui.css, .hud.is-swing).
     */
    frame: { edge: 0.94, meterX: 0.26, meterY: -0.3, farY: 0.4 },
    /** Per unit of screen height the far end of the aim line rises past frame.farY. */
    farWeight: 6,
    /** Ray grid across the frame. */
    raysX: 8,
    raysY: 5,
    /** Clutter counts out to this fraction of the distance to the subject, at most reachMax (m). */
    reachFrac: 0.75,
    reachMax: 8,
    /** What a move costs per 10° turned, per 10° lifted, per 10% moved in. */
    yawCost: 0.12,
    elevCost: 0.1,
    scaleCost: 0.15,
    /** A move under way is kept unless another beats it by this much. */
    keep: 0.12,
    /** A moving shot looks for a better move this often (s); a still one once. */
    recheckS: 0.1,
    /** Easing into a move and back out of it (s). */
    inTau: 0.25,
    outTau: 0.7,
    /** The blended camera never comes nearer a shrub or rock than this (m). */
    hardMargin: 0.2,
    /** Moves to try, per shot. Aim stays square to the line where it can: lifting keeps the line straight up the screen. */
    aim: { yaw: [0, -5, 5, -10, 10, -15, 15, -20, 20], elev: [0, 4, 8, 12, 16, 20], scale: [1] },
    target: { yaw: [0, -10, 10, -20, 20, -30, 30], elev: [0, 6, 12, 20], scale: [1, 0.85, 0.7] },
    flight: { yaw: [0, -8, 8, -16, 16, -24, 24, -32, 32], elev: [0, 6, 12, 18], scale: [1, 0.85, 0.7] },
    hold: { yaw: [0, -10, 10, -20, 20, -30, 30, -40, 40], elev: [0, 6, 12, 18], scale: [1, 0.85, 0.7] },
    /** An orbit already turns; turning it more would fight it, so it only lifts or comes in. */
    orbit: { yaw: [0], elev: [0, 6, 12, 18, 24], scale: [1, 0.85, 0.7, 0.55] },
  },
  /**
   * Walls, railings, and posts (walls.ts). Only holes with walls read these. Costs are in the
   * clutter's units: a wall that hides what a shot must show outweighs any move and any framing.
   */
  walls: {
    /** The lens never comes nearer a box than this (m): 0.3 and a little for shake. */
    hardMargin: 0.35,
    /** A move that brings the lens nearer a box than this pays lensWeight for it (m). */
    lensMargin: 0.8,
    /** A railing is see-through, but not within this of the lens (m). */
    railReach: 1.5,
    /** At the lie the camera looks over a wall this high or lower, and goes round a higher one (m). */
    lookOver: 1.6,
    /** Half a golfer's width: a sight line to them passing this near the side of a wall is cut by it (m). */
    bodyPad: 0.2,
    /** A disc's half width and a little: a sight line to it passing this near a post is cut by it (m). */
    discPad: 0.15,
    /** A shot with any point hidden pays this, and this again per fraction hidden. */
    hiddenWeight: 30,
    /** Walls this far past the camera's reach round its pivot are left out of the search (m). */
    reach: 8,
    /** The aim's first stretch of line that must show (m), its height over the lie, and the points along it. */
    line: { length: 6, height: 1, steps: 4 },
    /**
     * The aim line on past that, to this far out (m), in so many points: a wall may hide it, but a
     * view that keeps it, down the middle as the aim shot is made, pays this much less per fraction hidden.
     */
    far: { length: 24, steps: 3, weight: 2 },
    /**
     * A held view pays coverWeight per fraction of the middle third of its frame a wall fills within
     * coverReach of the lens (m), past the first coverFree.
     */
    coverReach: 3.5,
    coverFree: 0.1,
    coverWeight: 2,
    /** Steps from neighbor to neighbor a search with walls near may climb. */
    climb: 6,
    /** A new move this much round and up from the one applied now (deg), whose ease a wall would cut off, is cut to. */
    cutTurn: 40,
    /** As cutTurn, from a view a wall already cuts off. */
    cutTurnHidden: 12,
    /**
     * At the lie, a cut moving the lens further than this (m) never follows another within cutGapS
     * (s), unless the view has been cut off for waitHiddenS (s).
     */
    cutWideM: 3,
    /** A sweep keeps the view it has over the best while that costs no more than this over the best's cost. */
    holdWorse: 5,
    cutGapS: 0.5,
    waitHiddenS: 0.12,
    /** At the lie, the aim held still this long (s) has stopped: its view may cut to the one a search from still picks. */
    settleS: 0.3,
    /** A blend between shots whose path a wall would cut off for longer than this is cut instead (s); tried every blendStepS. */
    blendHiddenS: 0.12,
    blendStepS: 1 / 30,
    /** Moves a search with walls near scores in one frame; it carries on over the next (each takes a microsecond or so). */
    budget: 400,
    /** With walls near, a moving shot looks for a better move this often (s), and eases into a move and out of it (s). */
    recheckS: 0.05,
    inTau: 0.1,
    outTau: 0.7,
    /**
     * A shot with no subject, such as the flyover, keeps this much air over a wall (m), rising to it
     * by this much per meter, from walls within this reach (m): enough for the ramp to reach the
     * ground from the tallest wall a hole has, so it never starts with a step.
     */
    flyClear: 1.5,
    flySlope: 0.6,
    flyReach: 60,
    /**
     * A flight also wants the disc this far ahead (s) clear of walls, paying this much when a wall
     * hides it there: enough to move early, not enough to leave a clear view now.
     */
    lookAhead: 0.25,
    lookAheadWeight: 3,
    /** The swing to the landing view eases up over a wall it would see the disc through this quickly (s). */
    overTau: 0.12,
    /**
     * Round a wall at the lie the look turns back toward the line, keeping the golfer within
     * golferEdge of the frame's half width and the line within lineEdge. A view that still loses
     * the line pays lineWeight per fraction of its near points out of frame, softWeight for the far.
     */
    reaim: { golferEdge: 0.88, lineEdge: 0.7, lineWeight: 12, softWeight: 1 },
    /** The lens keeps this far from the golfer's run-up, below this much over the lie (m). */
    body: { clear: 1.2, up: 2.4 },
    /**
     * Wider moves than the clutter's, tried only when walls stand near: a high wall needs the camera
     * round it or in front of it, and from the side, back far enough to frame the golfer and the line.
     */
    aim: {
      yaw: [0, -5, 5, -10, 10, -20, 20, -30, 30, -45, 45, -60, 60, -75, 75, -90, 90, -105, 105, -120, 120, -150, 150],
      elev: [0, 4, 8, 12, 16, 20, 26, 32, 40, 48],
      scale: [2.2, 1.6, 1, 0.85, 0.7, 0.55, 0.4],
      // Square to the line where a lift will do: over a low wall before round it.
      yawCost: 0.25,
      full: true,
    },
    target: { yaw: [0, -10, 10, -20, 20, -30, 30, -45, 45, -60, 60], elev: [0, 6, 12, 20, 30], scale: [1, 0.85, 0.7, 0.55] },
    flight: { yaw: [0, -8, 8, -16, 16, -24, 24, -32, 32, -45, 45], elev: [0, 6, 12, 18, 26, 34, 44], scale: [1, 0.85, 0.7, 0.55, 0.4], wide: WIDE },
    hold: { yaw: [0, -10, 10, -20, 20, -30, 30, -40, 40, -60, 60, -80, 80], elev: [0, 6, 12, 18, 26], scale: [1, 0.85, 0.7, 0.55], wide: WIDE },
    orbit: { yaw: [0], elev: [0, 6, 12, 18, 24, 32, 40], scale: [1, 0.85, 0.7, 0.55, 0.4] },
  },
  /** Moving in past a trunk that hides the subject: time constants in and back out (s). */
  sight: { inTau: 0.2, outTau: 0.8 },
  /** A wanted shot of the same kind that moves more than this in one frame starts a blend. */
  jump: { pos: 2, lookDeg: 12, fov: 4 },
  limits: {
    groundClearance: 0.6,
    /** Footprint sampled around the camera so the near plane never clips a slope. */
    groundProbe: 0.7,
    trunkClearance: 0.6,
    maxSightRaise: 25,
  },
  shake: {
    decay: 7,
    yawDeg: 0.9,
    pitchDeg: 0.9,
    rollDeg: 0.6,
    pos: 0.04,
  },
} as const;
