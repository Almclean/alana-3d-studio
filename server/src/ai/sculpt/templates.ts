import type { SculptBlueprint, SculptPart, Vec3 } from '../../../../shared/types.js';
import { composeOfflineBlueprint } from '../offlineComposer.js';
import { sanitizeSculpt } from './schema.js';

// The same printable designs are serialized as complete few-shot examples.
const pair = { mirrorX: true };
const carve = { op: 'smoothSubtract' as const };
type Detail = Pick<SculptPart, 'mirrorX' | 'op'> & { rotation?: Vec3 };
function oval(name: string, position: Vec3, radii: Vec3, k: number, detail?: Detail): SculptPart {
  return { name, type: 'ellipsoid', position, radii, k, ...detail };
}
function bead(name: string, position: Vec3, radius: number, k: number, detail?: Detail): SculptPart {
  return { name, type: 'sphere', position, radius, k, ...detail };
}
function taper(name: string, a: Vec3, b: Vec3, r1: number, r2: number, k: number, detail?: Detail): SculptPart {
  return { name, type: 'roundedCone', a, b, r1, r2, k, ...detail };
}

function crown(y: number, z: number): SculptPart[] {
  return [
    { name: 'coronet', type: 'cylinder', position: [0, y, z], height: 4.8, radiusBottom: 7.2, radiusTop: 8.7, k: 1 },
    { name: 'rolled rim', type: 'torus', position: [0, y + 1.2, z], rotation: [90, 0, 0], radius: 7.6, tube: 1.8, k: 0.6 },
    taper('centre peak', [0, y + 1, z + 6], [0, y + 8.5, z + 7], 3.6, 0.9, 1),
    taper('side peaks', [6.7, y + 1, z + 2], [8.5, y + 7, z + 2.5], 3, 1, 1, pair),
    taper('back peaks', [4, y + 1, z - 5.4], [5, y + 6, z - 7], 3, 1, 1, pair),
    bead('pearl', [0, y + 8.7, z + 7], 1.7, 0.5),
    bead('side pearls', [8.5, y + 7, z + 2.5], 1.6, 0.5, pair),
    bead('back pearls', [5, y + 6, z - 7], 1.6, 0.5, pair),
    oval('jewel', [0, y + 2, z + 9.1], [1.9, 2.2, 1.1], 0.5),
  ];
}

function horn(): SculptPart[] {
  const parts = [taper('horn core', [0, 56, 24], [0, 72, 28], 3.6, 0.95, 1.4)];
  // A continuous raised helix follows the taper, embedded into the core.
  const ridge = (i: number): Vec3 => {
    const r = 3.5 - 0.18 * i, a = i * Math.PI / 3;
    return [Number((r * Math.cos(a)).toFixed(2)), 57 + i, Number((24.25 + i / 4 + r * Math.sin(a)).toFixed(2))];
  };
  for (let i = 0; i < 13; i++) parts.push(taper('spiral', ridge(i), ridge(i + 1), 1, 0.95, 0.55));
  return parts;
}

function pony(unicorn: boolean): SculptPart[] {
  return [
    oval('barrel', [0, 23, -2], [11.4, 10.7, 18.5], 4),
    oval('rump', [0, 24, -13], [11.8, 11, 10.5], 5),
    oval('chest', [0, 24, 10], [10.7, 11.8, 9], 4),
    oval('shoulders', [6.3, 23, 10], [5.5, 9, 7], 3.6, pair),
    taper('forearm', [7, 20, 11], [7, 11, 12], 4.6, 3.2, 3, pair),
    taper('foreleg', [7, 11, 12], [7, 4, 12], 3.2, 2.9, 2.2, pair),
    oval('front fetlocks', [7, 5.6, 11.8], [3.6, 2.6, 3.7], 1.4, pair),
    oval('front hooves', [7, 1.9, 13], [4.4, 3.5, 5.3], 0.8, pair),
    oval('haunches', [7, 21, -12], [6.1, 9.6, 8.1], 4, pair),
    taper('gaskin', [7, 17, -11], [7, 10, -15.7], 5.2, 3.4, 3, pair),
    taper('hind shins', [7, 10, -15.7], [7, 4, -14], 3.3, 3.1, 2, pair),
    oval('back fetlocks', [7, 5.6, -14.4], [3.7, 2.5, 3.8], 1.4, pair),
    oval('back hooves', [7, 1.9, -13], [4.6, 3.5, 5.4], 0.8, pair),

    taper('withers', [0, 26, 7], [0, 35, 11], 10.2, 8.6, 5),
    taper('neck arch', [0, 35, 11], [0, 43, 14.5], 8.6, 7.3, 4),
    taper('poll', [0, 43, 14.5], [0, 46, 19], 7.3, 8, 3.2),
    oval('forehead', [0, 47, 19], [11.8, 11.5, 12.5], 4),
    oval('jaw', [6.5, 43, 22], [5, 6.2, 6.2], 3, pair),
    taper('nasal bridge', [0, 48, 23], [0, 42, 31], 8.1, 6.3, 3.6),
    oval('chin', [0, 38.6, 29.6], [6.7, 4.6, 6.8], 2.8),
    oval('velvet muzzle', [0, 41, 31.4], [8.8, 5.9, 6.5], 1.8),
    oval('nostrils', [4, 42.3, 36.9], [1.75, 1.45, 2.25], 0.7, { ...pair, ...carve, rotation: [12, 26, 16] }),
    taper('smile', [0, 38.6, 37.3], [4.8, 39.2, 36.4], 0.8, 0.85, 0.45, { ...pair, ...carve }),
    bead('eye sockets', [8.2, 49, 28.9], 3.6, 1, { ...pair, ...carve }),
    bead('bright eyes', [7.45, 48.7, 28], 3, 0.65, pair),
    bead('eye glints', [8.25, 50.1, 30.05], 0.85, 0.5, pair),
    taper('ears', [6.4, 54, 16], [8.6, 63.5, 16.6], 3.9, 1.2, 2, pair),
    taper('ear cups', [7.2, 57.6, 18.7], [8.45, 62.5, 18], 2.1, 0.85, 0.7, { ...pair, ...carve }),

    taper('mane crest', [0, 55, 14], [0, 48, 6], 5, 5.3, 2),
    taper('mane wave', [0, 48, 6], [0, 38, 1], 5.3, 5.8, 2),
    taper('mane tip', [0, 38, 1], [0, 32, -7], 5.8, 2, 1.5),
    taper('upper curl', [3, 53, 12], [6.8, 46, 7.8], 3, 3.8, 1.2, pair),
    taper('upper curl tip', [6.8, 46, 7.8], [8.8, 42, 11], 3.8, 1.3, 1, pair),
    taper('middle curl', [4.5, 46, 6], [7.2, 39, 5], 3.7, 3.8, 1.1, pair),
    taper('middle curl tip', [7.2, 39, 5], [9.5, 35.5, 9.5], 3.8, 1.4, 1.2, pair),
    taper('last lock', [4.5, 40, 3], [7.2, 35, 0], 3, 3.4, 1.2, pair),
    taper('last lock tip', [7.2, 35, 0], [8.6, 29, 3], 3.4, 1, 1.1, pair),
    taper('forelock', [-1, 57, 19], [unicorn ? 5 : 2, 56.6, 25], 3, 3.3, 1.2),
    taper('swept bangs', [unicorn ? 5 : 2, 56.6, 25], unicorn ? [9.3, 53, 24] : [-2.5, 52, 29], 3.3, 1.2, 0.9),

    taper('tail root', [0, 28, -19], [-1, 29, -25], 4.6, 4.4, 2.5),
    taper('tail arch', [-1, 29, -25], [-2, 24, -29], 4.4, 5.4, 2),
    taper('tail plume', [-2, 24, -29], [1, 14, -31], 5.4, 6, 2),
    taper('tail curl', [1, 14, -31], [4, 5, -29], 6, 5, 2),
    taper('tail sweep', [4, 5, -29], [7, 2.8, -25], 5, 3.9, 1.8),
    taper('tail flick', [7, 2.8, -25], [7.5, 8, -19], 3.9, 1.3, 1.1),
    taper('outer strand', [1, 27, -26], [4, 19, -29], 3, 3.7, 1.1),
    taper('outer flick', [4, 19, -29], [8.6, 13, -27], 3.7, 1.2, 1),
    taper('lower strand', [-5, 24, -29], [-4, 14, -32], 2.8, 3.4, 1.1),
    taper('lower flick', [-4, 14, -32], [1, 5, -30], 3.4, 1.2, 1.2),
    ...(unicorn ? horn() : []),
  ];
}

function sitting(cat: boolean, bunny: boolean, dog: boolean): SculptPart[] {
  return [
    oval('pear body', [0, 15, -2], [14, 16.8, 12.6], 4),
    oval('bib', [0, 18, 4], [11, 12, 9], 3.4),
    oval('haunches', [10, 9, -3], [7.6, 10.5, 10], 3.5, pair),
    oval('back paws', [12.7, 2.5, 4.7], [5, 4, 7.3], 2, pair),
    taper('forelegs', [6.4, 21, 7], [5, 5.5, 11.4], 5, 3.8, 2.5, pair),
    oval('mittens', [5, 2.6, 12.4], [4.8, 4.1, 5.8], 1.4, pair),
    taper('toe crease', [4, 2, 18], [4, 4.9, 17.3], 0.75, 0.7, 0.45, { ...pair, ...carve }),
    taper('toe crease', [6.5, 2, 18], [6.5, 4.9, 17.2], 0.75, 0.7, 0.45, { ...pair, ...carve }),
    oval('neck', [0, 27, 0], [11, 9, 10.7], 3.6),
    oval('head', [0, 39, 2], [17, 14, 13.5], 3.6),
    oval('cheek fluff', [9.2, 35.8, 6.8], [7.7, 7.3, 6.4], 3.1, pair),
    oval('whisker pads', [3.9, 35.3, 13.5], [5, 4, 3.7], 1.3, pair),
    oval('chin', [0, 32.4, 12], [5, 3.1, 3.6], 1.6),
    oval('nose', [0, 37.2, 16.5], [2.3, 1.5, 1.6], 0.75),
    taper('smile', [0, 34.9, 15.9], [2.4, 33.3, 16.6], 0.75, 0.7, 0.45, { ...pair, ...carve }),
    bead('dimples', [6, 35.9, 16.9], 0.8, 0.45, { ...pair, ...carve }),
    bead('dimples', [4.2, 34.4, 17.35], 0.8, 0.45, { ...pair, ...carve }),
    bead('eye sockets', [7.4, 41, 14.3], 4, 1.1, { ...pair, ...carve }),
    bead('button eyes', [7, 40.7, 13.2], 3.35, 0.7, pair),
    bead('glints', [6.2, 42.25, 15.55], 0.95, 0.5, pair),
    taper('brows', [5.6, 46, 12.4], [9, 45.4, 11.8], 1.1, 0.8, 0.65, pair),
    ...(cat ? [
      taper('ears', [11, 46.3, 1], [15.4, 58, 2], 6.5, 1.3, 2.1, pair),
      taper('inner ears', [12, 49, 5.8], [15, 56.7, 3.6], 3.7, 0.95, 0.8, { ...pair, ...carve }),
    ] : [
      oval('ears', [13, dog ? 38 : 51, 1], dog ? [7, 12, 6] : bunny ? [5.5, 16, 5] : [6.5, 7, 5], 2.3, { ...pair, rotation: [0, 0, -15] }),
      oval('ear cups', [13.4, dog ? 37 : 52, 5.6], [3.6, bunny ? 11 : 4.5, 2.3], 0.8, { ...pair, ...carve, rotation: [0, 0, -15] }),
    ]),
    { name: 'collar', type: 'torus', position: [0, 26, 0], rotation: [90, 0, 0], radius: 12, tube: 2.1, k: 0.9 },
    bead('bell', [0, 24.8, 13], 3.5, 0.8),
    { name: 'bell rim', type: 'torus', position: [0, 24.6, 13], rotation: [90, 0, 0], radius: 3, tube: 1.8, k: 0.5 },
    bead('bell opening', [0, 23.1, 16.1], 1, 0.5, carve),
    taper('tail root', [7, 9, -10], [15, 4, -13], 4.5, 4, 2.8),
    taper('tail bend', [15, 4, -13], [20, 2.7, -8], 4, 3.9, 2),
    taper('curled tail', [20, 2.7, -8], [21.5, 7, 2], 3.9, 4, 2),
    taper('tail sweep', [21.5, 7, 2], [21, 16, 6.5], 4, 3.7, 1.9),
    taper('tail tip', [21, 16, 6.5], [17, 20, 5], 3.7, 3.4, 2),
  ];
}

function heartDish(): SculptBlueprint {
  const layer = (cut: boolean): SculptPart[] => {
    const y = cut ? 11 : 6, height = cut ? 16 : 14, width = cut ? 26 : 32;
    const op = cut ? 'smoothSubtract' : 'smoothUnion';
    return [
      { type: 'cylinder', position: [11, y, -11], height, radiusTop: width / 2, radiusBottom: width / 2, mirrorX: true, k: 1.5, op },
      { type: 'roundedBox', size: [width, height, width], radius: 2.4, position: [0, y, 0], rotation: [0, 45, 0], k: 2, op },
    ];
  };
  return {
    title: 'Heart Trinket Dish', description: 'A heart-shaped tray with a rounded lip',
    flatBase: true, suggestedColor: '#FF5A5F', parts: [...layer(false), ...layer(true)],
  };
}

function pencilCup(): SculptBlueprint {
  const parts: SculptPart[] = [
    { type: 'cylinder', position: [0, 26, 0], height: 54, radiusBottom: 20, radiusTop: 25 },
  ];
  for (let i = 0; i < 12; i++) {
    const point = (t: number): Vec3 => {
      const angle = i * Math.PI / 6 + t, r = 20 + t * 4;
      return [r * Math.cos(angle), 2 + 49 * t, r * Math.sin(angle)];
    };
    for (let j = 0; j < 4; j++) {
      parts.push({ type: 'capsule', a: point(j / 4), b: point((j + 1) / 4), radius: 2.6, k: 2 });
    }
  }
  parts.push({ type: 'cylinder', position: [0, 30, 0], height: 54, radiusBottom: 17, radiusTop: 22, ...carve, k: 1.2 });
  return {
    title: 'Spiral Pencil Cup', description: 'A hollow pencil pot with twelve curling ridges',
    flatBase: true, suggestedColor: '#0EA5A4', parts,
  };
}

export function composeOfflineSculpt(prompt: string): SculptBlueprint {
  const unicorn = /unicorn/i.test(prompt);
  const horse = unicorn || /horse|pony|stallion|foal|mare\b/i.test(prompt);
  const cat = /\b(cat|kitty|kitten|kittens|cats)\b/i.test(prompt);
  const bunny = /bunny|rabbit/i.test(prompt), dog = /puppy|dog|corgi/i.test(prompt);
  const ring = /\bkey[ -]?(chain|ring)|\bloop\b/i.test(prompt);
  const crowned = /crown|tiara/i.test(prompt);
  const animal = horse || cat || bunny || dog;
  if (!animal && /heart/i.test(prompt) && /dish|tray|bowl/i.test(prompt)) return heartDish();
  if (!animal && /pencil|cup|vase|planter/i.test(prompt)) return pencilCup();
  if (!animal && /castle|fortress|palace|rocket|spaceship|dino|dragon|robot|mushroom|snowman|owl/i.test(prompt)) {
    // Preserve familiar idea chips using the compatible shapes from Smart Composer.
    const classic = composeOfflineBlueprint(prompt);
    const converted = sanitizeSculpt({ parts: classic.parts.map(p => {
      if (p.type === 'sphere' && p.scale) return { ...p, type: 'ellipsoid', radii: p.scale.map(s => s * (p.radius ?? 1)) };
      return p.type === 'box' ? { ...p, type: 'roundedBox', radius: 1.5 } : p;
    }) });
    if (converted) return { ...converted, title: classic.title, description: classic.description, suggestedColor: classic.suggestedColor ?? '#0EA5A4' };
  }
  let title = horse ? unicorn ? 'Starlight Unicorn' : 'Meadow Horse' : cat ? 'Sitting Kitty' : bunny ? 'Velvet Bunny' : dog ? 'Puppy Pal' : 'Little Bear';
  const parts = horse ? pony(unicorn) : sitting(cat, bunny, dog);
  let description = horse ? 'Arched neck, flowing mane and a curling plume of a tail' : 'A round little friend with a bell collar and curled tail';
  if (crowned) {
    parts.push(...crown(horse ? 59 : 53, horse ? 18 : 1));
    title += ' with a Crown';
  }
  if (/heart/i.test(prompt)) {
    parts.push(taper('heart badge', [2.5, horse ? 26 : 18, horse ? 19 : 13], [0, horse ? 21 : 13, horse ? 18 : 12], 2.9, 1.2, 0.7, pair));
  }
  if (ring) {
    const position: Vec3 = horse ? [0, 63, 17] : [0, 57, 0];
    if (crowned) { position[1] += 3; position[2] -= 4; }
    parts.push({ name: 'keyring loop', type: 'torus', position, radius: 5.8, tube: 2.2, k: 1 });
    title += ' Keyring';
    description += ' and an integrated loop';
  }
  return { title, description, suggestedColor: unicorn ? '#EC4899' : horse ? '#D97706' : cat ? '#F59E0B' : '#0EA5A4', flatBase: true, parts };
}
