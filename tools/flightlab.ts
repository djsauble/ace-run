/**
 * Flight lab: throws every catalog disc the same way and prints a table.
 *
 *   npx tsx tools/flightlab.ts
 *   npx tsx tools/flightlab.ts --power 95 --hyzer 15 --wind 5 --wind-dir head
 *
 * Flags:
 *   --power 75         golfer power attribute; release speed follows DESIGN §6 for a full drive
 *   --speed <m/s>      fixed release speed for every disc (overrides --power)
 *   --hyzer 0          degrees, positive toward the fade side
 *   --launch 9         degrees above level
 *   --nose -1          degrees, disc pitch relative to the velocity
 *   --spin 0.5         spin ratio, rim speed over forward speed
 *   --wind 0           m/s at 10 m
 *   --wind-dir head    head, tail, left, right (the way it blows toward), or degrees the wind blows
 *                      toward relative to the throw (0 tail, 90 toward the right, 180 head)
 *   --surface fairway  ground everywhere
 *   --hand right       right or left
 *   --style backhand   backhand or forehand
 *   --height 1         release height (m)
 *   --disc <id,...>    only these discs
 *   --seed 1
 *
 * "Right" and "left" are seen from the thrower. Drift is the largest offset toward the turn side
 * before landing; end is the rest offset toward the fade side. For a right-hand backhand that is
 * drift right and end left; other spins mirror.
 */
import { DISCS } from '../src/data/discs';
import { makeTestWorld } from '../src/testing/worlds';
import { TUNING } from '../src/tuning';
import { flightShape, releaseFromAngles, simulateThrowWith } from '../src/physics/sim';
import type { DiscDef, SurfaceType, Vec3, WindField, WindState } from '../src/core/types';

function parse(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
      out[a.slice(2)] = v;
      i++;
    }
  }
  return out;
}

const KNOWN = ['power', 'speed', 'hyzer', 'launch', 'nose', 'spin', 'wind', 'wind-dir', 'surface', 'hand', 'style', 'height', 'disc', 'seed'];

function num(f: Record<string, string>, k: string, d: number): number {
  if (f[k] === undefined) return d;
  const v = Number(f[k]);
  if (!Number.isFinite(v)) throw new Error(`--${k} must be a number, got ${f[k]}`);
  return v;
}

/** Full-drive release speed from DESIGN §6, as computeRelease would give at full swing. */
function driveSpeed(disc: DiscDef, power: number): number {
  const t = TUNING.throw;
  const vDrive = t.driveBase + t.drivePerPower * power;
  const discF = t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed);
  return vDrive * discF * t.shotFactor.drive;
}

function windDirDeg(s: string | undefined): number {
  switch (s ?? 'head') {
    case 'head': return 180;
    case 'tail': return 0;
    case 'right': return 90;
    case 'left': return -90;
    default: {
      const v = Number(s);
      if (!Number.isFinite(v)) throw new Error(`--wind-dir must be head, tail, left, right, or degrees; got ${s}`);
      return v;
    }
  }
}

function constantWind(heading: number, speed: number): WindField {
  const state: WindState = { heading, speed, gust: 0 };
  const wx = Math.sin(heading) * speed;
  const wz = -Math.cos(heading) * speed;
  return {
    state,
    sample(_x: number, _y: number, _z: number, _t: number, out: Vec3): Vec3 {
      out.x = wx; out.y = 0; out.z = wz;
      return out;
    },
  };
}

function main(): void {
  const f = parse(process.argv.slice(2));
  for (const k of Object.keys(f)) if (!KNOWN.includes(k)) throw new Error(`Unknown flag --${k}. Known: ${KNOWN.join(', ')}`);
  const power = num(f, 'power', 75);
  const fixedSpeed = f.speed !== undefined ? num(f, 'speed', 0) : null;
  const hyzer = num(f, 'hyzer', 0);
  const launch = num(f, 'launch', 9);
  const nose = num(f, 'nose', -1);
  const spinRatio = num(f, 'spin', 0.5);
  const windSpeed = num(f, 'wind', 0);
  const windRel = (windDirDeg(f['wind-dir']) * Math.PI) / 180;
  const surface = (f.surface ?? 'fairway') as SurfaceType;
  const hand = f.hand ?? 'right';
  const style = f.style ?? 'backhand';
  const height = num(f, 'height', 1);
  const seed = num(f, 'seed', 1);
  if (hand !== 'right' && hand !== 'left') throw new Error('--hand must be right or left');
  if (style !== 'backhand' && style !== 'forehand') throw new Error('--style must be backhand or forehand');
  const spinSign: 1 | -1 = (hand === 'right') === (style === 'backhand') ? -1 : 1;
  // Turn side is right for spin −1.
  const turnSide = spinSign === -1 ? 'R' : 'L';
  const fadeSide = spinSign === -1 ? 'L' : 'R';

  const ids = f.disc ? f.disc.split(',') : null;
  const discs = ids ? DISCS.filter((d) => ids.includes(d.id)) : DISCS;
  if (discs.length === 0) throw new Error(`No discs match --disc ${f.disc}`);

  const world = makeTestWorld({
    size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 },
    basket: { x: 0, z: -310 },
    surface,
    cell: 4,
  });
  const heading = 0;
  const wind = constantWind(heading + windRel, windSpeed);

  const head = ['disc', 'S/G/T/F', 'v m/s', 'total', 'carry', `drift ${turnSide}`, `end ${fadeSide}`, 'apex', 'air s', 'rest s', 'events'];
  const rows: string[][] = [];
  let ms = 0;
  for (const disc of discs) {
    const speed = fixedSpeed ?? driveSpeed(disc, power);
    const release = releaseFromAngles(disc, {
      position: { x: 0, y: height, z: 0 },
      speed,
      heading,
      hyzerDeg: hyzer,
      launchDeg: launch,
      noseDeg: nose,
      spinRatio,
      spinSign,
    });
    const t0 = performance.now();
    const r = simulateThrowWith(world, wind, disc, release, { seed }, []);
    ms += performance.now() - t0;
    const sh = flightShape(r, heading);
    // Mirror so the columns read toward the turn and fade sides.
    const drift = spinSign === -1 ? sh.peakRight : peakLeft(r);
    const end = spinSign === -1 ? sh.finalLeft : -sh.finalLeft;
    const evs = r.events.filter((e) => e.type === 'skip' || e.type === 'roll').map((e) => e.type);
    rows.push([
      disc.name,
      `${disc.speed}/${disc.glide}/${disc.turn}/${disc.fade}`,
      speed.toFixed(1),
      sh.total.toFixed(1),
      sh.carry.toFixed(1),
      drift.toFixed(1),
      end.toFixed(1),
      sh.apex.toFixed(1),
      sh.airTime.toFixed(2),
      sh.totalTime.toFixed(2),
      evs.join(' '),
    ]);
  }
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => (i < 2 || i === r.length - 1 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  console.log(
    `power ${fixedSpeed === null ? power : '-'}  hyzer ${hyzer}  launch ${launch}  nose ${nose}  spin ${spinRatio}  ` +
      `wind ${windSpeed} m/s toward ${(windRel * 180) / Math.PI}°  ${surface}  ${hand} ${style}`,
  );
  console.log(fmt(head));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(fmt(r));
  console.log(`\n${(ms / discs.length).toFixed(2)} ms per throw (mean of ${discs.length}).`);
}

function peakLeft(r: ReturnType<typeof simulateThrowWith>): number {
  const s = r.samples;
  const end = r.firstGround >= 0 ? r.firstGround : r.count - 1;
  let peak = -Infinity;
  for (let i = 0; i <= end; i++) peak = Math.max(peak, -(s[i * 7] - s[0]));
  return peak;
}

main();
