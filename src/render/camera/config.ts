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
    side: 0.75,
    fov: 42,
    /** The view aims at the chains: this far above the basket's ground point. */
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
