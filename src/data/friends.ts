import type { GolferAttributes, GolferDef } from '../core/types';
import { publicUrl } from '../core/url';

/**
 * Real people, added from photos. First names only. Nickname and hometown stay blank and each bio
 * names only the trait its golfer plays to, so nothing here is made up about anyone.
 *
 * Each face was cut with tools/golfer-face.swift into public/golfers/<id>/ (face.jpg, face.json,
 * portrait.jpg). The landmarks and jaw contour below are copied from face.json. Points marked "set by
 * hand" were read off the source photo where Vision missed, and passed back in as overrides; the
 * tool's --overlay draws every point for checking.
 *
 * Colors are read off each photo and corrected for its light. The renderer tints the face photo to
 * skinTone, so skinTone is the one number that sets face, neck, and body alike.
 *
 * Each plays to one trait: the biggest arm, the least consistent, the best putter, a left-hander.
 * The left-hander's ratings stay even. Each still sums to 450. The other ratings are set so each
 * friend scores like a roster golfer in bot rounds, inside the roster's range (docs/BALANCE.md):
 * the trait is plain, and nobody is simply better. The bags follow the arms: stable, fast drivers
 * for the big arm, glide and turn for the slower one.
 *
 * Reactions (the last argument, ids from src/render/character/reactions.ts) go by what each one
 * wears, nothing more: the flat cap settles its brim, the fedora gets tipped, the raised hood keeps
 * hands away from the head, and the sun hat and running kit run it in. Swap any id to change how
 * someone moves; the first in each list is the most typical.
 */

const EVEN: GolferAttributes = { power: 75, accuracy: 75, control: 75, putting: 75, forehand: 75, scramble: 75 };

/** Two putters, two mids, three fairways (straight, flippy, and stout), and three drivers from glidey to overstable. */
const ALL_ROUND_BAG = ['anchor', 'bulwark', 'compass', 'keystone', 'ridgeline', 'switchback', 'talon', 'halcyon', 'tempest', 'javelin'];

const BIO = 'Added from a photo. Even ratings for now, until a real round says otherwise.';

/** How a friend plays. Anything left out takes the even default above. */
type Play = Partial<Pick<GolferDef, 'attributes' | 'bag' | 'putterId' | 'handedness' | 'preferredStyle' | 'bio'>>;

/**
 * Whether the photos ship. A build with VITE_FRIEND_PHOTOS=0 drops each friend's face crop and
 * portrait: heads get painted features, menus render a portrait, and the page never requests a
 * photo (vite.config.ts also leaves the files out of the build). Unset, or under Node with no
 * import.meta.env, keeps them.
 */
export const FRIEND_PHOTOS = import.meta.env?.VITE_FRIEND_PHOTOS !== '0';

export function friend(
  id: string,
  name: string,
  appearance: GolferDef['appearance'],
  reactions: GolferDef['reactions'],
  play: Play = {},
): GolferDef {
  const def: GolferDef = {
    id,
    name,
    nickname: '',
    hometown: '',
    bio: play.bio ?? BIO,
    handedness: play.handedness ?? 'right',
    preferredStyle: play.preferredStyle ?? 'backhand',
    attributes: { ...(play.attributes ?? EVEN) },
    appearance,
    bag: [...(play.bag ?? ALL_ROUND_BAG)],
    putterId: play.putterId ?? 'anchor',
    reactions,
    custom: true,
    portrait: publicUrl(`golfers/${id}/portrait.jpg`),
  };
  if (FRIEND_PHOTOS) return def;
  const { face: _face, ...painted } = appearance;
  const { portrait: _portrait, ...rest } = def;
  return { ...rest, appearance: painted };
}

export const FRIENDS: GolferDef[] = [
  // Backlit: his whole front is in shade and lit by blue sky, so the raw photo reads dark and cool.
  // Mouth and chin set by hand.
  friend('marcus', 'Marcus', {
    heightM: 1.86, build: 0.18, muscle: 0.4, shoulders: 0.45, hips: 0.4, chest: 0.2, frame: 'masc',
    skinTone: '#E2B9A2',
    // Light brown: only the sideburns, nape, brows, and beard show.
    hair: { style: 'short', color: '#5C4430' },
    // A thin moustache joined around the mouth to a short chin beard.
    facialHair: { style: 'goatee', color: '#8A6A4C', length: 0.3 },
    eyebrowColor: '#5E4832',
    eyeColor: '#56685F',
    headwear: { style: 'flatCap', color: '#4B525E', accent: '#424852' },
    eyewear: { style: 'glasses', color: '#1E1E20', frame: 'halfRim' },
    // Teal plaid button-up, open at the collar over a navy tee.
    top: { style: 'buttonUp', color: '#167271', accent: '#C8D2CC', pattern: 'plaid', patternColor: '#0D4446', under: '#1D2A5C' },
    bottom: { style: 'pants', color: '#C6BEAA' },
    shoes: { style: 'runner', color: '#B9BBC1', accent: '#E2E3E6', sole: '#C3393F' },
    face: {
      url: publicUrl('golfers/marcus/face.jpg'),
      leftEye: [0.4074, 0.365],
      rightEye: [0.6108, 0.365],
      mouth: [0.5054, 0.6155],
      chin: [0.5041, 0.8282],
      contour: [
        [0.7587, 0.3751], [0.7597, 0.4448], [0.7561, 0.5154], [0.7468, 0.5857], [0.7259, 0.6534], [0.6877, 0.7120],
        [0.6354, 0.7591], [0.5731, 0.7917], [0.5036, 0.8022], [0.4386, 0.7871], [0.3838, 0.7500], [0.3383, 0.7006],
        [0.3065, 0.6407], [0.2901, 0.5751], [0.2827, 0.5081], [0.2798, 0.4412], [0.2828, 0.3753],
      ],
    },
  },
  // Flat cap: a double fist pump from the knees for the best, a settle of the cap for the routine.
  {
    ace: ['kneePump'],
    great: ['kneePump', 'doublePump', 'armsUpHop'],
    good: ['capAdjust', 'doublePump:small', 'fistPump'],
    ok: ['capAdjust:slow:small'],
    bad: ['headShake', 'throwHand'],
    awful: ['handsOnHead', 'slumpKnees'],
  },
  // The biggest arm, paid for on and around the green: stable, fast drivers that hold their line at his speed.
  {
    bio: 'The biggest arm in the group.',
    attributes: { power: 88, accuracy: 67, control: 67, putting: 66, forehand: 81, scramble: 81 },
    bag: ['anchor', 'bulwark', 'compass', 'keystone', 'ridgeline', 'talon', 'javelin', 'tempest', 'gale', 'zephyr'],
    putterId: 'anchor',
  }),
  // Dim, warm light. Head turned about 37 degrees. Far eye, mouth, and chin set by hand.
  friend('nathan', 'Nathan', {
    heightM: 1.83, build: 0.08, muscle: 0.4, shoulders: 0.42, hips: 0.35, chest: 0.2, frame: 'masc',
    skinTone: '#D2A585',
    hair: { style: 'short', color: '#2A1C14' },
    facialHair: { style: 'none', color: '#2C1D14' },
    eyebrowColor: '#2E1E14',
    eyeColor: '#3B2618',
    headwear: { style: 'fedora', color: '#161616', accent: '#262626' },
    eyewear: { style: 'none', color: '#000000' },
    // Black button-up with a faint pinstripe, open at the collar over a white V-neck.
    top: { style: 'buttonUp', color: '#19191B', accent: '#2C2C2E', pattern: 'stripe', patternColor: '#2C2C30', under: '#ECEAE4' },
    bottom: { style: 'pants', color: '#1C1D21' },
    shoes: { style: 'canvas', color: '#1C1C1E', accent: '#2C2C2E', sole: '#F0EEE8' },
    face: {
      url: publicUrl('golfers/nathan/face.jpg'),
      leftEye: [0.378, 0.3574],
      rightEye: [0.5884, 0.3574],
      mouth: [0.5339, 0.6431],
      chin: [0.5358, 0.814],
      contour: [
        [0.6929, 0.3466], [0.6886, 0.4108], [0.6764, 0.4753], [0.6571, 0.5371], [0.6363, 0.5972], [0.6123, 0.6551],
        [0.5870, 0.7135], [0.5571, 0.7686], [0.5038, 0.8004], [0.4198, 0.7971], [0.3436, 0.7631], [0.2757, 0.7137],
        [0.2181, 0.6529], [0.1760, 0.5806], [0.1524, 0.5001], [0.1385, 0.4176], [0.1299, 0.3378],
      ],
    },
  },
  // Fedora: a smooth spin into a hat tip; unhurried.
  {
    ace: ['spinTip'],
    great: ['spinTip', 'spinPoint:slow', 'bow:slow'],
    good: ['hatTip', 'pointChains:slow', 'nodClap:slow'],
    ok: ['hatTip:slow:small'],
    bad: ['headShake:slow', 'lookSky:slow'],
    awful: ['slumpKnees:slow', 'handsOnHead:slow'],
  },
  // Left-handed and otherwise even, with the all-round bag.
  {
    bio: "The group's left-hander.",
    handedness: 'left',
    attributes: { ...EVEN },
    bag: [...ALL_ROUND_BAG],
    putterId: 'anchor',
  }),
  // Overcast light. Small face, hood up over a beanie. Chin set by hand.
  friend('caleb', 'Caleb', {
    heightM: 1.76, build: 0.45, muscle: 0.45, shoulders: 0.55, hips: 0.5, chest: 0.2, frame: 'masc',
    skinTone: '#E0B49C',
    hair: { style: 'short', color: '#5E4230' },
    facialHair: { style: 'none', color: '#5E4230' },
    eyebrowColor: '#5A3B2B',
    eyeColor: '#4A3122',
    headwear: { style: 'beanie', color: '#141416', accent: '#1E1E22' },
    eyewear: { style: 'none', color: '#000000' },
    // Olive fleece with the hood up, lightened for the underexposed overcast shot.
    top: { style: 'hoodie', color: '#585541', accent: '#3A382C', hoodUp: true },
    bottom: { style: 'pants', color: '#1C1B21' },
    shoes: { color: '#2E2A27', accent: '#4F463E' },
    face: {
      url: publicUrl('golfers/caleb/face.jpg'),
      leftEye: [0.3786, 0.376],
      rightEye: [0.5981, 0.376],
      mouth: [0.5244, 0.6008],
      chin: [0.5326, 0.8243],
      contour: [
        [0.6721, 0.3849], [0.6837, 0.4422], [0.6870, 0.5012], [0.6834, 0.5611], [0.6774, 0.6210], [0.6616, 0.6790],
        [0.6334, 0.7305], [0.5937, 0.7714], [0.5384, 0.7906], [0.4614, 0.7893], [0.3865, 0.7711], [0.3170, 0.7381],
        [0.2582, 0.6894], [0.2183, 0.6248], [0.1970, 0.5514], [0.1834, 0.4757], [0.1762, 0.4006],
      ],
    },
  },
  // Hood up: a shoulder shimmy, and nothing that brings the hands to the head.
  {
    ace: ['shimmy'],
    great: ['shimmy', 'armsUpHop', 'pointSky'],
    good: ['doublePump', 'pointChains', 'fistPump'],
    ok: ['fistClench:small'],
    bad: ['throwHand', 'kickGrass'],
    awful: ['slumpKnees', 'kickGrass:big'],
  },
  // Inconsistent: low accuracy and control, made up for by recoveries and a forehand. Stable discs
  // forgive an off-angle release.
  {
    bio: 'Anything can happen, and often does.',
    attributes: { power: 80, accuracy: 65, control: 65, putting: 80, forehand: 80, scramble: 80 },
    bag: ['anchor', 'bulwark', 'compass', 'keystone', 'ridgeline', 'talon', 'kestrel', 'halcyon', 'tempest', 'javelin'],
    putterId: 'anchor',
  }),
  // Hat shade with a warm bounce off the underbrim. Eyes, mouth, and chin (under the beard) set by hand.
  friend('daniel', 'Daniel', {
    heightM: 1.74, build: 0.25, muscle: 0.55, shoulders: 0.5, hips: 0.45, chest: 0.2, frame: 'masc',
    skinTone: '#D6A889',
    hair: { style: 'short', color: '#3A2919' },
    // Full and dark, about 4 cm long.
    facialHair: { style: 'beard', color: '#4A3526', length: 0.55 },
    eyebrowColor: '#3A2716',
    eyeColor: '#4B3424',
    // Tan sun hat with a woven band, a peach underside, a neck flap, and a chin cord.
    headwear: { style: 'sunHat', color: '#A99F86', accent: '#857B66', under: '#E3AE82' },
    eyewear: { style: 'glasses', color: '#2A2420', frame: 'thin' },
    top: { style: 'longSleeve', color: '#8A8C86', accent: '#7A7C76' },
    bottom: { style: 'shorts', color: '#2550B8' },
    shoes: { style: 'trail', color: '#45484D', accent: '#3A4A8A', sole: '#C8924C' },
    face: {
      url: publicUrl('golfers/daniel/face.jpg'),
      leftEye: [0.3688, 0.3344],
      rightEye: [0.6131, 0.3344],
      mouth: [0.4983, 0.6064],
      chin: [0.5079, 0.8238],
      contour: [
        [0.7166, 0.3310], [0.7214, 0.3996], [0.7214, 0.4688], [0.7127, 0.5373], [0.6929, 0.6044], [0.6607, 0.6662],
        [0.6217, 0.7242], [0.5753, 0.7751], [0.5104, 0.7998], [0.4304, 0.7863], [0.3593, 0.7475], [0.2949, 0.6979],
        [0.2396, 0.6383], [0.2024, 0.5664], [0.1850, 0.4882], [0.1764, 0.4078], [0.1714, 0.3294],
      ],
    },
  },
  // Sun hat and running kit: runs it in and breaks the tape; arms stay clear of the brim and flap,
  // and the bad days end bent over or hands on hips, as after a race, not head back into the flap.
  {
    ace: ['finishLine'],
    great: ['finishLine', 'jogSpot', 'armsUpHop'],
    good: ['jogSpot:small', 'fistPump', 'pointChains'],
    ok: ['nodClap'],
    bad: ['headShake', 'throwHand'],
    awful: ['slumpKnees', 'hangHead'],
  },
  // The best putter, with a slower arm: glide and turn, and one stout driver for the wind.
  {
    bio: 'The best putter in the group.',
    attributes: { power: 70, accuracy: 70, control: 70, putting: 90, forehand: 75, scramble: 75 },
    bag: ['anchor', 'wisp', 'compass', 'drifter', 'keystone', 'ridgeline', 'switchback', 'halcyon', 'mirage', 'javelin'],
    putterId: 'anchor',
  }),
];
