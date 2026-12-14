import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, DISCS, FRIENDS, GOLFERS, PERSONAS, ROSTER, WIND_PRESETS, discById, golferById } from '../index';
import type { DiscClass, GolferDef } from '../../core/types';
import { friend } from '../friends';
import { golferMeta } from '../../ui/setupModel';

const HEX = /^#[0-9A-Fa-f]{6}$/;
const PUBLIC = fileURLToPath(new URL('../../../public/', import.meta.url));

/* Rules every golfer follows, roster or photo. */

function expectAttributes(g: GolferDef) {
  const a = Object.values(g.attributes);
  expect(a, g.id).toHaveLength(6);
  for (const v of a) { expect(v, g.id).toBeGreaterThanOrEqual(40); expect(v, g.id).toBeLessThanOrEqual(99); }
  expect(a.reduce((s, v) => s + v, 0), g.id).toBe(450);
}

function expectBag(g: GolferDef) {
  expect(g.bag, g.id).toHaveLength(10);
  expect(new Set(g.bag).size, g.id).toBe(10);
  const ids = new Set(DISCS.map((d) => d.id));
  for (const id of g.bag) expect(ids.has(id), `${g.id}: ${id}`).toBe(true);
  const n: Record<DiscClass, number> = { putter: 0, midrange: 0, fairway: 0, distance: 0 };
  for (const id of g.bag) n[discById(id).class]++;
  expect(n.putter, g.id).toBe(2);
  expect(n.midrange, g.id).toBeGreaterThanOrEqual(2);
  expect(n.midrange, g.id).toBeLessThanOrEqual(3);
  expect(n.fairway, g.id).toBeGreaterThanOrEqual(2);
  expect(n.fairway, g.id).toBeLessThanOrEqual(3);
  expect(n.distance, g.id).toBeGreaterThanOrEqual(3);
  expect(n.distance, g.id).toBeLessThanOrEqual(4);
  expect(g.bag, g.id).toContain(g.putterId);
  expect(discById(g.putterId).class, g.id).toBe('putter');
}

function expectAppearance(g: GolferDef) {
  const a = g.appearance;
  expect(a.heightM, g.id).toBeGreaterThanOrEqual(1.5);
  expect(a.heightM, g.id).toBeLessThanOrEqual(2.1);
  for (const v of [a.build, a.muscle, a.shoulders, a.hips, a.chest]) {
    expect(v, g.id).toBeGreaterThanOrEqual(0);
    expect(v, g.id).toBeLessThanOrEqual(1);
  }
  const colors = [
    a.skinTone, a.hair.color, a.facialHair.color, a.eyebrowColor, a.eyeColor, a.headwear.color, a.headwear.accent,
    a.eyewear.color, a.top.color, a.top.accent, a.bottom.color, a.shoes.color, a.shoes.accent,
  ];
  for (const c of colors) expect(c, g.id).toMatch(HEX);
  // Optional colors, when given, are hex too.
  for (const c of [a.headwear.under, a.top.patternColor, a.top.under, a.shoes.sole]) if (c !== undefined) expect(c, g.id).toMatch(HEX);
  if (a.facialHair.length !== undefined) {
    expect(a.facialHair.length, g.id).toBeGreaterThanOrEqual(0);
    expect(a.facialHair.length, g.id).toBeLessThanOrEqual(1);
  }
  // A pattern needs its second color; a shirt under an open collar needs a button-up; a raised hood needs a hoodie.
  if (a.top.pattern && a.top.pattern !== 'solid') expect(a.top.patternColor, g.id).toBeDefined();
  if (a.top.under !== undefined) expect(a.top.style, g.id).toBe('buttonUp');
  if (a.top.hoodUp) expect(a.top.style, g.id).toBe('hoodie');
}

describe('discs', () => {
  it('has 18 discs with unique ids', () => {
    expect(DISCS).toHaveLength(18);
    expect(new Set(DISCS.map((d) => d.id)).size).toBe(18);
  });
  it('matches the section 18 table, row for row', () => {
    const TABLE: [string, string, string, DiscClass, number, number, number, number, string][] = [
      ['anchor', 'Anchor', 'Tidewater', 'putter', 2, 3, 0, 1, '#F2F0E8'],
      ['wisp', 'Wisp', 'Tidewater', 'putter', 2, 4, -1, 0, '#F4C542'],
      ['bulwark', 'Bulwark', 'Ironwood', 'putter', 3, 2, 0, 3, '#3B5BA5'],
      ['compass', 'Compass', 'Ironwood', 'midrange', 5, 5, -1, 1, '#E4572E'],
      ['keystone', 'Keystone', 'Ironwood', 'midrange', 5, 4, 0, 3, '#6C4AB6'],
      ['drifter', 'Drifter', 'Tidewater', 'midrange', 4, 5, -2, 0, '#7BC8F6'],
      ['ridgeline', 'Ridgeline', 'Northfork', 'fairway', 7, 5, -1, 2, '#2E9E5B'],
      ['switchback', 'Switchback', 'Northfork', 'fairway', 7, 6, -3, 1, '#FF8FB1'],
      ['talon', 'Talon', 'Ironwood', 'fairway', 9, 3, 0, 4, '#B3202A'],
      ['kestrel', 'Kestrel', 'Northfork', 'fairway', 9, 5, -2, 2, '#F28C28'],
      ['feather', 'Feather', 'Tidewater', 'fairway', 6, 5, -4, 0, '#C9F0C1'],
      ['javelin', 'Javelin', 'Ironwood', 'distance', 10, 4, 0, 3, '#1F6F78'],
      ['halcyon', 'Halcyon', 'Tidewater', 'distance', 10, 6, -2, 1, '#9AD1D4'],
      ['mirage', 'Mirage', 'Northfork', 'distance', 11, 5, -3, 1, '#D96BFF'],
      ['tempest', 'Tempest', 'Northfork', 'distance', 12, 5, -1, 3, '#2D7DD2'],
      ['monolith', 'Monolith', 'Ironwood', 'distance', 12, 3, 0, 4, '#4A4A4A'],
      ['zephyr', 'Zephyr', 'Tidewater', 'distance', 13, 6, -2, 2, '#FFD23F'],
      ['gale', 'Gale', 'Northfork', 'distance', 13, 4, -1, 3, '#00A6A6'],
    ];
    expect(DISCS.map((d) => [d.id, d.name, d.maker, d.class, d.speed, d.glide, d.turn, d.fade, d.color.toUpperCase()])).toEqual(TABLE);
  });
  it('every disc is distinct at a glance by color', () => {
    expect(new Set(DISCS.map((d) => d.color.toUpperCase())).size).toBe(DISCS.length);
  });
  it('derives shape by class', () => {
    for (const d of DISCS) {
      expect(d.massKg).toBe(d.class === 'putter' ? 0.174 : 0.175);
      expect(d.diameterM).toBe({ putter: 0.212, midrange: 0.217, fairway: 0.211, distance: 0.211 }[d.class]);
      expect(d.rimWidthM).toBeGreaterThanOrEqual(0.01);
      expect(d.rimWidthM).toBeLessThanOrEqual(0.023);
      expect(d.heightM).toBeGreaterThan(0.01);
      for (const c of [d.color, d.rimColor, d.stampColor]) expect(c).toMatch(HEX);
      expect(d.blurb.length).toBeGreaterThan(10);
      expect(d.blurb).not.toContain('!');
    }
    expect(discById('anchor').rimWidthM).toBe(0.01);
    expect(discById('zephyr').rimWidthM).toBe(0.023);
  });
  it('throws on an unknown id', () => {
    expect(() => discById('nope')).toThrow();
  });
});

describe('golfers', () => {
  it('has eight roster golfers with unique ids', () => {
    expect(ROSTER).toHaveLength(8);
    expect(new Set(ROSTER.map((g) => g.id)).size).toBe(8);
    expect(golferById('bo').name).toBe('Bo Whitaker');
  });
  it('GOLFERS is the roster, in order, then the photo golfers', () => {
    expect(GOLFERS).toEqual([...ROSTER, ...FRIENDS]);
    ROSTER.forEach((g, i) => expect(GOLFERS[i]).toBe(g));
  });
  it('matches the section 18 table, row for row', () => {
    const TABLE = [
      ['mara', 'Mara Okafor', 'The Surveyor', 'right', 'backhand', 68, 92, 84, 78, 62, 66],
      ['dane', 'Dane Halvorsen', 'Cannon', 'right', 'backhand', 95, 66, 64, 68, 80, 77],
      ['priya', 'Priya Raman', 'Deadbolt', 'right', 'backhand', 64, 76, 78, 95, 67, 70],
      ['tomas', 'Tomás Vega', 'Sidewinder', 'right', 'forehand', 82, 72, 70, 70, 95, 61],
      ['june', 'June Castellanos', 'Houdini', 'right', 'backhand', 74, 70, 76, 76, 70, 84],
      ['bo', 'Bo Whitaker', 'Steady', 'right', 'backhand', 75, 75, 75, 75, 75, 75],
      ['ingrid', 'Ingrid Solheim', 'The Sculptor', 'right', 'backhand', 70, 80, 95, 72, 68, 65],
      ['kofi', 'Kofi Mensah', 'Southpaw', 'left', 'backhand', 86, 78, 70, 66, 72, 78],
    ];
    expect(ROSTER.map((g) => {
      const a = g.attributes;
      return [g.id, g.name, g.nickname, g.handedness, g.preferredStyle, a.power, a.accuracy, a.control, a.putting, a.forehand, a.scramble];
    })).toEqual(TABLE);
  });
  it('attributes are 40..99 and sum to 450', () => {
    for (const g of ROSTER) expectAttributes(g);
  });
  it('bags have ten discs with the required class mix, and the putter is in the bag', () => {
    for (const g of ROSTER) expectBag(g);
  });
  it('looks differ and heights span the range', () => {
    const h = ROSTER.map((g) => g.appearance.heightM);
    expect(Math.min(...h)).toBeCloseTo(1.6);
    expect(Math.max(...h)).toBeCloseTo(1.96);
    const key = (g: GolferDef) => `${g.appearance.hair.style}|${g.appearance.top.color}|${g.appearance.skinTone}`;
    expect(new Set(ROSTER.map(key)).size).toBe(8);
    expect(new Set(ROSTER.map((g) => g.appearance.top.color)).size).toBe(8);
    expect(ROSTER.some((g) => g.handedness === 'left')).toBe(true);
  });
  it('every pair differs in several things you can see from behind', () => {
    const traits = (g: GolferDef) => {
      const a = g.appearance;
      return [a.hair.style, a.hair.color, a.headwear.style, a.top.style, a.top.color, a.bottom.style, a.bottom.color, Math.round(a.heightM * 20)];
    };
    for (let i = 0; i < ROSTER.length; i++) {
      for (let j = i + 1; j < ROSTER.length; j++) {
        const a = traits(ROSTER[i]);
        const b = traits(ROSTER[j]);
        const differ = a.filter((v, k) => v !== b[k]).length;
        expect(differ, `${ROSTER[i].id} vs ${ROSTER[j].id}`).toBeGreaterThanOrEqual(4);
      }
    }
  });
  it('appearance numbers are in range and colors are hex', () => {
    for (const g of ROSTER) expectAppearance(g);
  });
  it('has bios and hometowns in the house voice', () => {
    for (const g of ROSTER) {
      expect(g.bio.length).toBeGreaterThan(20);
      expect(g.hometown.length).toBeGreaterThan(2);
      expect(g.bio).not.toContain('!');
    }
  });
});

describe('photo golfers', () => {
  it('are the four friends, marked custom, and golferById finds them', () => {
    expect(FRIENDS.map((g) => g.id)).toEqual(['marcus', 'nathan', 'caleb', 'daniel']);
    for (const g of FRIENDS) {
      expect(g.custom, g.id).toBe(true);
      expect(golferById(g.id)).toBe(g);
    }
  });
  it('ids are unique across every golfer', () => {
    expect(new Set(GOLFERS.map((g) => g.id)).size).toBe(GOLFERS.length);
    expect(GOLFERS).toHaveLength(ROSTER.length + FRIENDS.length);
  });
  it('use a first name only and invent nothing', () => {
    for (const g of FRIENDS) {
      expect(g.name, g.id).toMatch(/^[A-Z][a-z]+$/);
      expect(g.name.toLowerCase()).toBe(g.id);
      expect(g.nickname, g.id).toBe('');
      expect(g.hometown, g.id).toBe('');
      expect(g.bio.length, g.id).toBeGreaterThan(10);
      expect(g.bio, g.id).not.toContain('!');
    }
  });
  it('attributes are 40..99 and sum to 450', () => {
    for (const g of FRIENDS) expectAttributes(g);
  });
  it('bags have ten discs with the required class mix, and the putter is in the bag', () => {
    for (const g of FRIENDS) expectBag(g);
  });
  it('appearance numbers are in range and colors are hex', () => {
    for (const g of FRIENDS) expectAppearance(g);
  });
  it('each face image and portrait exists on disk under public/, and the portrait is the menu photo', () => {
    for (const g of FRIENDS) {
      const face = g.appearance.face;
      expect(face, g.id).toBeDefined();
      expect(face!.url).toBe(`/golfers/${g.id}/face.jpg`);
      expect(existsSync(PUBLIC + face!.url.slice(1)), face!.url).toBe(true);
      expect(g.portrait, g.id).toBe(`/golfers/${g.id}/portrait.jpg`);
      expect(existsSync(PUBLIC + g.portrait!.slice(1)), g.id).toBe(true);
    }
  });
  it('landmarks lie inside 0..1 with the eyes above the mouth and the mouth above the chin', () => {
    for (const g of FRIENDS) {
      const f = g.appearance.face!;
      for (const p of [f.leftEye, f.rightEye, f.mouth, f.chin]) {
        for (const v of p) { expect(v, g.id).toBeGreaterThan(0); expect(v, g.id).toBeLessThan(1); }
      }
      expect(f.leftEye[0], g.id).toBeLessThan(f.rightEye[0]);
      expect(Math.max(f.leftEye[1], f.rightEye[1]), g.id).toBeLessThan(f.mouth[1]);
      expect(f.mouth[1], g.id).toBeLessThan(f.chin[1]);
      // The mouth and chin sit between the eyes, give or take a turned head.
      const lo = Math.min(f.leftEye[0], f.rightEye[0]), hi = Math.max(f.leftEye[0], f.rightEye[0]);
      for (const p of [f.mouth, f.chin]) { expect(p[0], g.id).toBeGreaterThan(lo); expect(p[0], g.id).toBeLessThan(hi); }
    }
  });
  it('landmarks match the face.json the tool wrote', () => {
    for (const g of FRIENDS) {
      const f = g.appearance.face!;
      const json = JSON.parse(readFileSync(`${PUBLIC}golfers/${g.id}/face.json`, 'utf8'));
      for (const k of ['leftEye', 'rightEye', 'mouth', 'chin'] as const) {
        expect(f[k][0], `${g.id}.${k}`).toBeCloseTo(json[k][0], 4);
        expect(f[k][1], `${g.id}.${k}`).toBeCloseTo(json[k][1], 4);
      }
    }
  });
  it('jaw contours match face.json, run ear to ear under the chin, and stay inside the crop', () => {
    for (const g of FRIENDS) {
      const f = g.appearance.face!;
      const json = JSON.parse(readFileSync(`${PUBLIC}golfers/${g.id}/face.json`, 'utf8'));
      expect(f.contour, g.id).toBeDefined();
      expect(f.contour!.length, g.id).toBe(json.contour.length);
      expect(f.contour!.length, g.id).toBeGreaterThanOrEqual(5);
      f.contour!.forEach((p, i) => {
        expect(p[0], `${g.id}.contour[${i}]`).toBeCloseTo(json.contour[i][0], 4);
        expect(p[1], `${g.id}.contour[${i}]`).toBeCloseTo(json.contour[i][1], 4);
        for (const v of p) { expect(v).toBeGreaterThan(0); expect(v).toBeLessThan(1); }
      });
      // The lowest point sits under the mouth, between the ends; the ends sit either side of the eyes.
      const c = f.contour!;
      const low = c.reduce((a, p) => (p[1] > a[1] ? p : a));
      expect(low[1], g.id).toBeGreaterThan(f.mouth[1]);
      const xs = [c[0][0], c[c.length - 1][0]].sort((a, b) => a - b);
      expect(xs[0], g.id).toBeLessThan(f.leftEye[0]);
      expect(xs[1], g.id).toBeGreaterThan(f.rightEye[0]);
    }
  });
  it('each wears what the photo shows', () => {
    const a = (id: string) => golferById(id).appearance;
    expect(a('marcus')).toMatchObject({
      headwear: { style: 'flatCap' },
      eyewear: { style: 'glasses', frame: 'halfRim' },
      facialHair: { style: 'goatee' },
      top: { style: 'buttonUp', pattern: 'plaid' },
      bottom: { style: 'pants' },
      shoes: { style: 'runner' },
    });
    expect(a('marcus').top.under, 'navy tee').toBeDefined();
    expect(a('marcus').shoes.sole, 'red soles').toBeDefined();
    expect(a('nathan')).toMatchObject({
      headwear: { style: 'fedora' },
      eyewear: { style: 'none' },
      top: { style: 'buttonUp' },
      bottom: { style: 'pants' },
      shoes: { style: 'canvas' },
    });
    expect(a('nathan').top.under, 'white V-neck').toBeDefined();
    expect(a('caleb')).toMatchObject({ headwear: { style: 'beanie' }, top: { style: 'hoodie', hoodUp: true }, bottom: { style: 'pants' } });
    expect(a('daniel')).toMatchObject({
      headwear: { style: 'sunHat' },
      eyewear: { style: 'glasses', frame: 'thin' },
      facialHair: { style: 'beard' },
      top: { style: 'longSleeve' },
      bottom: { style: 'shorts' },
      shoes: { style: 'trail' },
    });
    expect(a('daniel').headwear.under, 'peach underside').toBeDefined();
    expect(a('daniel').facialHair.length!, 'a long beard').toBeGreaterThan(0.4);
    for (const g of FRIENDS) expect(g.appearance.frame, g.id).toBe('masc');
  });
  it('play as the owner described them', () => {
    const TABLE = [
      ['marcus', 'right', 'backhand', 88, 67, 67, 66, 81, 81],
      ['nathan', 'left', 'backhand', 75, 75, 75, 75, 75, 75],
      ['caleb', 'right', 'backhand', 80, 65, 65, 80, 80, 80],
      ['daniel', 'right', 'backhand', 70, 70, 70, 90, 75, 75],
    ];
    expect(FRIENDS.map((g) => {
      const a = g.attributes;
      return [g.id, g.handedness, g.preferredStyle, a.power, a.accuracy, a.control, a.putting, a.forehand, a.scramble];
    })).toEqual(TABLE);
  });
  it('keep the profiles the owner gave: the biggest arm, the least consistent, the best putter, the one lefty', () => {
    const top = (k: keyof GolferDef['attributes']) => Math.max(...FRIENDS.map((g) => g.attributes[k]));
    const low = (k: keyof GolferDef['attributes']) => Math.min(...FRIENDS.map((g) => g.attributes[k]));
    const others = (id: string) => FRIENDS.filter((g) => g.id !== id);
    const f = (id: string) => golferById(id).attributes;
    for (const g of others('marcus')) expect(g.attributes.power, g.id).toBeLessThan(f('marcus').power);
    expect(f('marcus').power).toBe(top('power'));
    expect(f('marcus').power).toBeGreaterThanOrEqual(88);
    expect(f('caleb').accuracy).toBeLessThanOrEqual(66);
    expect(f('caleb').control).toBeLessThanOrEqual(66);
    expect(f('daniel').putting).toBeGreaterThanOrEqual(90);
    for (const g of others('caleb')) {
      expect(g.attributes.accuracy, g.id).toBeGreaterThan(f('caleb').accuracy);
      expect(g.attributes.control, g.id).toBeGreaterThan(f('caleb').control);
    }
    expect(f('caleb').accuracy).toBe(low('accuracy'));
    for (const g of others('daniel')) expect(g.attributes.putting, g.id).toBeLessThan(f('daniel').putting);
    expect(FRIENDS.filter((g) => g.handedness === 'left').map((g) => g.id)).toEqual(['nathan']);
    // The lobby's line under the portrait is where a player reads the hand.
    expect(golferMeta(golferById('nathan'))).toBe('Left-handed, backhand');
    expect(golferMeta(golferById('marcus'))).toBe('Right-handed, backhand');
  });
  it('bios say what the owner said and nothing more', () => {
    expect(Object.fromEntries(FRIENDS.map((g) => [g.id, g.bio]))).toEqual({
      marcus: 'The biggest arm in the group.',
      nathan: "The group's left-hander.",
      caleb: 'Anything can happen, and often does.',
      daniel: 'The best putter in the group.',
    });
  });
  it('friend() still makes an even, right-handed backhand friend with the all-round bag', () => {
    const g = friend('sam', 'Sam', golferById('bo').appearance, {});
    expect(g).toMatchObject({ id: 'sam', name: 'Sam', nickname: '', hometown: '', handedness: 'right', preferredStyle: 'backhand', putterId: 'anchor', custom: true });
    expect(Object.values(g.attributes)).toEqual([75, 75, 75, 75, 75, 75]);
    expect(g.bag).toEqual(golferById('nathan').bag);
    expectAttributes(g);
    expectBag(g);
  });
});

describe('tables', () => {
  it('difficulty matches section 18', () => {
    // errorScale and noiseScale are balance numbers (DESIGN §19), so only their shape is pinned here.
    expect(DIFFICULTIES.rookie).toMatchObject({ meterSpeed: 0.75, sweetSpot: 1.6, windScale: 0.6, preview: 'full', puttAssist: 'aimAndLine', caddieAuto: true });
    expect(DIFFICULTIES.amateur).toMatchObject({ meterSpeed: 1, sweetSpot: 1, errorScale: 1, noiseScale: 1, windScale: 1, preview: 'full', puttAssist: 'aimAndLine', caddieAuto: true });
    expect(DIFFICULTIES.pro).toMatchObject({ meterSpeed: 1.2, sweetSpot: 0.75, windScale: 1, preview: 'noWind', puttAssist: 'line', caddieAuto: true });
    expect(DIFFICULTIES.tour).toMatchObject({ meterSpeed: 1.4, sweetSpot: 0.55, windScale: 1, preview: 'landing', puttAssist: 'none', caddieAuto: false });
    const ladder = [DIFFICULTIES.rookie, DIFFICULTIES.amateur, DIFFICULTIES.pro, DIFFICULTIES.tour];
    for (let i = 1; i < ladder.length; i++) {
      expect(ladder[i].errorScale, ladder[i].id).toBeGreaterThan(ladder[i - 1].errorScale);
      expect(ladder[i].noiseScale, ladder[i].id).toBeGreaterThanOrEqual(ladder[i - 1].noiseScale);
    }
    for (const [k, d] of Object.entries(DIFFICULTIES)) expect(d.id).toBe(k);
  });
  it('personas match section 18', () => {
    expect(PERSONAS.novice).toMatchObject({ timingSdMs: 75, powerSd: 0.07, pathSd: 0.45, tempoSd: 0.5, aimSlipChance: 0.35, aimSlipDeg: 6 });
    expect(PERSONAS.casual).toMatchObject({ timingSdMs: 45, powerSd: 0.045, pathSd: 0.3, tempoSd: 0.35, aimSlipChance: 0.15, aimSlipDeg: 3 });
    expect(PERSONAS.skilled).toMatchObject({ timingSdMs: 28, powerSd: 0.025, pathSd: 0.18, tempoSd: 0.2, aimSlipChance: 0.05, aimSlipDeg: 2 });
    expect(PERSONAS.expert).toMatchObject({ timingSdMs: 16, powerSd: 0.015, pathSd: 0.1, tempoSd: 0.12, aimSlipChance: 0, aimSlipDeg: 0 });
  });
  it('wind presets match section 18', () => {
    expect(WIND_PRESETS.calm).toMatchObject({ speed: [0, 1.5], gust: 0.1 });
    expect(WIND_PRESETS.breezy).toMatchObject({ speed: [2, 4.5], gust: 0.3 });
    expect(WIND_PRESETS.windy).toMatchObject({ speed: [5, 8], gust: 0.4 });
    expect(WIND_PRESETS.gusty).toMatchObject({ speed: [4, 9], gust: 0.9 });
  });
});
