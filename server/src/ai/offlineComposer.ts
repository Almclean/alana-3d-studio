import { buildNameplateBlueprint } from '../../../shared/blueprintCompiler.js';
import type { Blueprint3D, BlueprintPart, DoodleModel, Vec2, Vec3, VoxelModel } from '../../../shared/types.js';

function pickQuotedName(prompt: string): string | null {
  const q = prompt.match(/["']([A-Za-z0-9 !_-]{1,12})["']/);
  if (q) return q[1].trim().toUpperCase();
  const says = prompt.match(/\b(?:says|named|for|text)\s+([A-Za-z0-9]{1,10})\b/i);
  if (says) return says[1].trim().toUpperCase();
  return null;
}

function makeKittyParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'cylinder', radiusBottom: 15, radiusTop: 11, height: 24, radialSegments: 24, position: [0, 12, 0] },
    { name: 'belly', type: 'sphere', radius: 10.5, scale: [1, 1.15, 0.72], position: [0, 11, 5.5] },
    { name: 'head', type: 'sphere', radius: 13.5, scale: [1.06, 0.96, 1.0], position: [0, 31, 0] },
    { name: 'earL', type: 'cone', radiusBottom: 5.5, height: 11, radialSegments: 12, rotation: [0, 0, 16], position: [-8.5, 43, 0] },
    { name: 'earR', type: 'cone', radiusBottom: 5.5, height: 11, radialSegments: 12, rotation: [0, 0, -16], position: [8.5, 43, 0] },
    { name: 'eyeL', type: 'sphere', radius: 2.0, position: [-4.8, 32, 11.8] },
    { name: 'eyeR', type: 'sphere', radius: 2.0, position: [4.8, 32, 11.8] },
    { name: 'nose', type: 'sphere', radius: 1.5, position: [0, 29.2, 13.0] },
    { name: 'pawL', type: 'sphere', radius: 4.5, scale: [1, 0.7, 1.25], position: [-7, 2.8, 10] },
    { name: 'pawR', type: 'sphere', radius: 4.5, scale: [1, 0.7, 1.25], position: [7, 2.8, 10] },
    { name: 'tail1', type: 'cylinder', radius: 3.0, height: 14, rotation: [-38, 0, 0], position: [0, 9, -14] },
    { name: 'tailTip', type: 'sphere', radius: 3.2, position: [0, 15.5, -18.5] },
  ];
}

function makeDogParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'roundedBox', size: [22, 18, 30], radius: 6, position: [0, 13, -2] },
    { name: 'legFL', type: 'cylinder', radius: 4, height: 12, position: [-7, 6, 8] },
    { name: 'legFR', type: 'cylinder', radius: 4, height: 12, position: [7, 6, 8] },
    { name: 'legBL', type: 'cylinder', radius: 4, height: 12, position: [-7, 6, -12] },
    { name: 'legBR', type: 'cylinder', radius: 4, height: 12, position: [7, 6, -12] },
    { name: 'head', type: 'sphere', radius: 12.5, position: [0, 29, 10] },
    { name: 'snout', type: 'roundedBox', size: [10, 7, 10], radius: 3, position: [0, 26, 20] },
    { name: 'nose', type: 'sphere', radius: 2.1, position: [0, 28, 24.5] },
    { name: 'earL', type: 'roundedBox', size: [4.5, 13, 8], radius: 2, rotation: [15, 0, 18], position: [-12, 27, 8] },
    { name: 'earR', type: 'roundedBox', size: [4.5, 13, 8], radius: 2, rotation: [15, 0, -18], position: [12, 27, 8] },
    { name: 'tail', type: 'cylinder', radius: 2.8, height: 14, rotation: [-32, 0, 0], position: [0, 24, -18] },
  ];
}

function makeBunnyParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'sphere', radius: 15, scale: [1, 1.15, 1], position: [0, 15, 0] },
    { name: 'head', type: 'sphere', radius: 12, position: [0, 34, 2] },
    { name: 'earL', type: 'cylinder', radiusTop: 3.4, radiusBottom: 4.2, height: 22, scale: [0.9, 1, 0.55], rotation: [0, 0, 8], position: [-5.5, 51, 0] },
    { name: 'earR', type: 'cylinder', radiusTop: 3.4, radiusBottom: 4.2, height: 22, scale: [0.9, 1, 0.55], rotation: [0, 0, -8], position: [5.5, 51, 0] },
    { name: 'footL', type: 'sphere', radius: 5.5, scale: [0.9, 0.65, 1.45], position: [-8, 3.2, 10] },
    { name: 'footR', type: 'sphere', radius: 5.5, scale: [0.9, 0.65, 1.45], position: [8, 3.2, 10] },
    { name: 'puffTail', type: 'sphere', radius: 5.5, position: [0, 8, -14] },
    { name: 'nose', type: 'sphere', radius: 1.6, position: [0, 33, 13.5] },
  ];
}

function makeBearParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'sphere', radius: 17, scale: [1, 1.1, 0.95], position: [0, 17, 0] },
    { name: 'head', type: 'sphere', radius: 14, position: [0, 38, 1] },
    { name: 'earL', type: 'sphere', radius: 5.2, position: [-10.5, 49, 0] },
    { name: 'earR', type: 'sphere', radius: 5.2, position: [10.5, 49, 0] },
    { name: 'muzzle', type: 'sphere', radius: 5.2, scale: [1.1, 0.85, 0.85], position: [0, 35, 12] },
    { name: 'armL', type: 'cylinder', radius: 5, height: 15, rotation: [15, 0, 28], position: [-15, 22, 4] },
    { name: 'armR', type: 'cylinder', radius: 5, height: 15, rotation: [15, 0, -28], position: [15, 22, 4] },
    { name: 'legL', type: 'cylinder', radius: 5.5, height: 10, position: [-9, 5, 6] },
    { name: 'legR', type: 'cylinder', radius: 5.5, height: 10, position: [9, 5, 6] },
  ];
}

function makeOwlParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'cylinder', radiusBottom: 15, radiusTop: 14, height: 34, radialSegments: 24, position: [0, 17, 0] },
    { name: 'dome', type: 'sphere', radius: 14, scale: [1, 0.8, 1], position: [0, 34, 0] },
    { name: 'tuftL', type: 'cone', radiusBottom: 4.5, height: 10, rotation: [0, 0, 24], position: [-9, 44, 0] },
    { name: 'tuftR', type: 'cone', radiusBottom: 4.5, height: 10, rotation: [0, 0, -24], position: [9, 44, 0] },
    { name: 'eyeL', type: 'torus', radius: 4.2, tube: 1.5, position: [-5.5, 31, 13.5] },
    { name: 'eyeR', type: 'torus', radius: 4.2, tube: 1.5, position: [5.5, 31, 13.5] },
    { name: 'beak', type: 'cone', radiusBottom: 2.8, height: 6, rotation: [105, 0, 0], position: [0, 27, 15.5] },
    { name: 'wingL', type: 'sphere', radius: 9, scale: [0.45, 1.35, 0.9], position: [-14.5, 20, 0] },
    { name: 'wingR', type: 'sphere', radius: 9, scale: [0.45, 1.35, 0.9], position: [14.5, 20, 0] },
  ];
}

function makeUnicornParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'roundedBox', size: [22, 18, 34], radius: 7, position: [0, 18, -2] },
    { name: 'legFL', type: 'cylinder', radius: 3.8, height: 15, position: [-7, 7.5, 9] },
    { name: 'legFR', type: 'cylinder', radius: 3.8, height: 15, position: [7, 7.5, 9] },
    { name: 'legBL', type: 'cylinder', radius: 3.8, height: 15, position: [-7, 7.5, -13] },
    { name: 'legBR', type: 'cylinder', radius: 3.8, height: 15, position: [7, 7.5, -13] },
    { name: 'neck', type: 'cylinder', radiusTop: 6.5, radiusBottom: 8.5, height: 18, rotation: [18, 0, 0], position: [0, 31, 12] },
    { name: 'head', type: 'sphere', radius: 9.5, scale: [0.95, 0.95, 1.3], position: [0, 40, 18] },
    { name: 'horn', type: 'cone', radiusBottom: 2.6, height: 16, rotation: [24, 0, 0], position: [0, 52, 22] },
    { name: 'earL', type: 'cone', radiusBottom: 2.8, height: 8, rotation: [0, 0, 14], position: [-5.5, 49, 13] },
    { name: 'earR', type: 'cone', radiusBottom: 2.8, height: 8, rotation: [0, 0, -14], position: [5.5, 49, 13] },
    { name: 'mane', type: 'roundedBox', size: [4.5, 18, 9], radius: 2, rotation: [18, 0, 0], position: [0, 37, 6] },
    { name: 'tail', type: 'sphere', radius: 6.5, scale: [0.8, 1.5, 0.9], position: [0, 18, -21] },
  ];
}

function makeDinoParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'sphere', radius: 16, scale: [0.9, 1.05, 1.25], position: [0, 19, -2] },
    { name: 'legL', type: 'cylinder', radiusTop: 5.5, radiusBottom: 6.5, height: 16, position: [-8.5, 8, -2] },
    { name: 'legR', type: 'cylinder', radiusTop: 5.5, radiusBottom: 6.5, height: 16, position: [8.5, 8, -2] },
    { name: 'tail', type: 'cone', radiusBottom: 9, height: 28, rotation: [-76, 0, 0], position: [0, 15, -24] },
    { name: 'neck', type: 'cylinder', radiusTop: 6.5, radiusBottom: 9, height: 22, rotation: [20, 0, 0], position: [0, 33, 12] },
    { name: 'head', type: 'roundedBox', size: [15, 12, 20], radius: 5, position: [0, 44, 18] },
    { name: 'armL', type: 'cylinder', radius: 2.5, height: 9, rotation: [48, 0, 0], position: [-11, 21, 13] },
    { name: 'armR', type: 'cylinder', radius: 2.5, height: 9, rotation: [48, 0, 0], position: [11, 21, 13] },
    { name: 'spine1', type: 'cone', radiusBottom: 3, height: 7, position: [0, 35, 0] },
    { name: 'spine2', type: 'cone', radiusBottom: 3, height: 7, position: [0, 31, -10] },
    { name: 'spine3', type: 'cone', radiusBottom: 2.6, height: 6, position: [0, 23, -18] },
  ];
}

function makeRobotParts(): BlueprintPart[] {
  return [
    { name: 'footL', type: 'roundedBox', size: [10, 5, 15], radius: 1.5, position: [-8, 2.5, 2] },
    { name: 'footR', type: 'roundedBox', size: [10, 5, 15], radius: 1.5, position: [8, 2.5, 2] },
    { name: 'legL', type: 'cylinder', radius: 4, height: 14, position: [-8, 11, 0] },
    { name: 'legR', type: 'cylinder', radius: 4, height: 14, position: [8, 11, 0] },
    { name: 'torso', type: 'roundedBox', size: [28, 26, 20], radius: 3, position: [0, 30, 0] },
    { name: 'chestBtn', type: 'heart', radius: 6, depth: 3.5, rotation: [90, 0, 0], position: [0, 31, 10.5] },
    { name: 'armL', type: 'roundedBox', size: [7, 20, 8], radius: 2, rotation: [0, 0, 12], position: [-18.5, 30, 0] },
    { name: 'armR', type: 'roundedBox', size: [7, 20, 8], radius: 2, rotation: [0, 0, -12], position: [18.5, 30, 0] },
    { name: 'neck', type: 'cylinder', radius: 5, height: 5, position: [0, 44.5, 0] },
    { name: 'head', type: 'roundedBox', size: [24, 18, 18], radius: 3, position: [0, 55, 0] },
    { name: 'eyeL', type: 'cylinder', radius: 3.2, height: 3, rotation: [90, 0, 0], position: [-5.5, 56, 9] },
    { name: 'eyeR', type: 'cylinder', radius: 3.2, height: 3, rotation: [90, 0, 0], position: [5.5, 56, 9] },
    { name: 'antenna', type: 'cylinder', radius: 1.4, height: 10, position: [0, 68, 0] },
    { name: 'antTip', type: 'sphere', radius: 3.0, position: [0, 74, 0] },
  ];
}

function makeRocketParts(): BlueprintPart[] {
  return [
    { name: 'nozzle', type: 'cylinder', radiusTop: 7, radiusBottom: 10, height: 7, position: [0, 3.5, 0] },
    { name: 'body', type: 'cylinder', radiusTop: 12, radiusBottom: 13.5, height: 42, radialSegments: 28, position: [0, 27, 0] },
    { name: 'nose', type: 'cone', radiusBottom: 12, height: 22, radialSegments: 28, position: [0, 59, 0] },
    { name: 'fin1', type: 'box', size: [3.2, 22, 16], position: [0, 11, 14], rotation: [12, 0, 0] },
    { name: 'fin2', type: 'box', size: [3.2, 22, 16], position: [12.1, 11, -7], rotation: [12, 120, 0] },
    { name: 'fin3', type: 'box', size: [3.2, 22, 16], position: [-12.1, 11, -7], rotation: [12, -120, 0] },
    { name: 'windowRim', type: 'torus', radius: 5.5, tube: 1.6, position: [0, 34, 12.2] },
    { name: 'window', type: 'sphere', radius: 4.5, scale: [1, 1, 0.5], position: [0, 34, 11.8] },
    { name: 'ring', type: 'torus', radius: 12.8, tube: 1.6, rotation: [90, 0, 0], position: [0, 16, 0] },
  ];
}

function makeCastleParts(): BlueprintPart[] {
  const parts: BlueprintPart[] = [
    { name: 'basePlate', type: 'roundedBox', size: [64, 4, 64], radius: 6, position: [0, 2, 0] },
    { name: 'keep', type: 'box', size: [42, 28, 42], position: [0, 18, 0] },
    { name: 'gateArch', type: 'cylinder', radius: 7, height: 8, rotation: [90, 0, 0], position: [0, 12, 20] },
    { name: 'centerTower', type: 'cylinder', radius: 11, height: 42, position: [0, 25, -2] },
    { name: 'centerRoof', type: 'cone', radiusBottom: 14, height: 22, position: [0, 56, -2] },
  ];
  const corners: Array<[number, number]> = [[-22, -22], [22, -22], [-22, 22], [22, 22]];
  corners.forEach(([x, z], idx) => {
    parts.push({ name: `tower${idx}`, type: 'cylinder', radius: 8.5, height: 34, position: [x, 21, z] });
    parts.push({ name: `roof${idx}`, type: 'cone', radiusBottom: 11, height: 16, position: [x, 46, z] });
  });
  return parts;
}

function makeMushroomHouseParts(): BlueprintPart[] {
  return [
    { name: 'stem', type: 'cylinder', radiusTop: 15, radiusBottom: 19, height: 32, radialSegments: 24, position: [0, 16, 0] },
    { name: 'cap', type: 'sphere', radius: 28, scale: [1, 0.56, 1], position: [0, 32, 0] },
    { name: 'capRim', type: 'cylinder', radiusTop: 28, radiusBottom: 26, height: 5, position: [0, 31, 0] },
    { name: 'door', type: 'roundedBox', size: [11, 15, 5], radius: 4, position: [0, 7.5, 17.5] },
    { name: 'chimney', type: 'cylinder', radius: 4, height: 14, position: [12, 46, -6] },
    { name: 'spot1', type: 'sphere', radius: 4.5, position: [-10, 44, 14] },
    { name: 'spot2', type: 'sphere', radius: 4.0, position: [12, 43, 12] },
    { name: 'spot3', type: 'sphere', radius: 4.2, position: [0, 47, -14] },
  ];
}

function makeSnowmanParts(): BlueprintPart[] {
  return [
    { name: 'baseBall', type: 'sphere', radius: 19, scale: [1, 0.88, 1], position: [0, 16, 0] },
    { name: 'midBall', type: 'sphere', radius: 14, position: [0, 36, 0] },
    { name: 'head', type: 'sphere', radius: 10.5, position: [0, 54, 0] },
    { name: 'nose', type: 'cone', radiusBottom: 2.2, height: 10, rotation: [90, 0, 0], position: [0, 53.5, 12.5] },
    { name: 'scarf', type: 'torus', radius: 10.5, tube: 2.8, rotation: [90, 0, 0], position: [0, 45.5, 0] },
    { name: 'hatBrim', type: 'cylinder', radius: 12, height: 2.4, position: [0, 63, 0] },
    { name: 'hatTop', type: 'cylinder', radius: 7.5, height: 12, position: [0, 69, 0] },
  ];
}

function makeTrophyParts(): BlueprintPart[] {
  return [
    { name: 'base', type: 'roundedBox', size: [34, 9, 28], radius: 3, position: [0, 4.5, 0] },
    { name: 'step', type: 'cylinder', radiusBottom: 12, radiusTop: 8, height: 10, position: [0, 14, 0] },
    { name: 'stem', type: 'cylinder', radius: 4.5, height: 14, position: [0, 24, 0] },
    { name: 'cup', type: 'twistedCup', radiusBottom: 11, radiusTop: 20, height: 30, wallThickness: 3, bottomThickness: 3.5, radialSegments: 14, twistDegrees: 0, position: [0, 43, 0] },
    { name: 'handleL', type: 'torus', radius: 10, tube: 2.5, position: [-19, 44, 0] },
    { name: 'handleR', type: 'torus', radius: 10, tube: 2.5, position: [19, 44, 0] },
    { name: 'star', type: 'star', outerRadius: 7.5, innerRadius: 3.5, depth: 3.5, rotation: [90, 0, 0], position: [0, 44, 17] },
  ];
}

function makeFlowerParts(): BlueprintPart[] {
  const parts: BlueprintPart[] = [
    { name: 'pot', type: 'cylinder', radiusBottom: 13, radiusTop: 18, height: 22, position: [0, 11, 0] },
    { name: 'potRim', type: 'cylinder', radius: 19.5, height: 4.5, position: [0, 22, 0] },
    { name: 'stem', type: 'cylinder', radius: 3, height: 28, position: [0, 35, 0] },
    { name: 'center', type: 'sphere', radius: 7, scale: [1, 0.7, 1], rotation: [65, 0, 0], position: [0, 52, 4] },
  ];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    parts.push({
      type: 'sphere',
      radius: 6.5,
      scale: [0.9, 1.25, 0.45],
      rotation: [-22, 0, (a * 180) / Math.PI],
      position: [Math.sin(a) * 11, 52 + Math.cos(a) * 10, 2],
    });
  }
  return parts;
}

function makeButterflyParts(): BlueprintPart[] {
  return [
    { name: 'body', type: 'cylinder', radiusTop: 4.2, radiusBottom: 3.8, height: 34, rotation: [90, 0, 0], position: [0, 5, 0] },
    { name: 'head', type: 'sphere', radius: 5, position: [0, 5.5, -18] },
    { name: 'wingUL', type: 'sphere', radius: 18, scale: [1.15, 0.22, 0.9], rotation: [0, 15, 0], position: [-18, 4.5, -8] },
    { name: 'wingUR', type: 'sphere', radius: 18, scale: [1.15, 0.22, 0.9], rotation: [0, -15, 0], position: [18, 4.5, -8] },
    { name: 'wingLL', type: 'sphere', radius: 13, scale: [1.0, 0.22, 0.85], position: [-14, 4.5, 11] },
    { name: 'wingLR', type: 'sphere', radius: 13, scale: [1.0, 0.22, 0.85], position: [14, 4.5, 11] },
  ];
}

function makeSpinnerParts(): BlueprintPart[] {
  const parts: BlueprintPart[] = [
    { name: 'hub', type: 'cylinder', radius: 11, height: 8, position: [0, 4, 0] },
    { name: 'grip', type: 'cylinder', radius: 5.5, height: 15, position: [0, 7.5, 0] },
    { name: 'point', type: 'cone', radiusBottom: 8, height: 10, rotation: [180, 0, 0], position: [0, 5, 0] },
  ];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    parts.push({
      type: 'roundedBox',
      size: [28, 7, 14],
      radius: 6.5,
      rotation: [0, (a * 180) / Math.PI, 0],
      position: [Math.cos(a) * 16, 4, Math.sin(a) * 16],
    });
    parts.push({
      type: 'cylinder',
      radius: 6.5,
      height: 8.5,
      position: [Math.cos(a) * 26, 4.2, Math.sin(a) * 26],
    });
  }
  return parts;
}

export function composeOfflineBlueprint(rawPrompt: string): Blueprint3D {
  const prompt = (rawPrompt || '').trim();
  const low = prompt.toLowerCase();
  const quotedName = pickQuotedName(prompt);

  // Direct keychain/nameplate request
  if ((low.includes('keychain') || low.includes('nameplate') || low.includes('nametag') || low.includes('name tag')) && !low.match(/\b(cat|dog|dino|robot|rocket|castle|owl|bear|bunny|unicorn)\b/)) {
    const shape = low.includes('heart') ? 'heart' : low.includes('star') ? 'star' : low.includes('cloud') ? 'cloud' : low.includes('crown') ? 'crown' : 'pill';
    const charm = low.includes('heart') ? 'heart' : low.includes('crown') ? 'crown' : 'star';
    return buildNameplateBlueprint({
      text: quotedName || 'ALANA',
      shape,
      fontName: 'helvetiker_bold',
      width: 72,
      thickness: 3.6,
      textHeight: 2.6,
      keychainLoop: !low.includes('nameplate'),
      charm,
    });
  }

  let bp: Blueprint3D;
  if (/(cat|kitty|kitten)/.test(low)) {
    bp = { title: 'Cute Kitty Figurine', description: 'Chubby sitting kitty designed for easy support-free printing', category: 'figurine', autoBase: true, suggestedColor: '#FF5A5F', parts: makeKittyParts() };
  } else if (/(dog|puppy|pup|corgi)/.test(low)) {
    bp = { title: 'Friendly Puppy', description: 'Playful puppy sculpture ready for the Tina 2 Plus', category: 'figurine', autoBase: true, suggestedColor: '#F59E0B', parts: makeDogParts() };
  } else if (/(bunny|rabbit)/.test(low)) {
    bp = { title: 'Happy Bunny', description: 'Long-eared bunny figure with a sturdy base', category: 'figurine', autoBase: true, suggestedColor: '#EC4899', parts: makeBunnyParts() };
  } else if (/(bear|teddy)/.test(low)) {
    bp = { title: 'Teddy Bear', description: 'Chunky printable teddy bear buddy', category: 'figurine', autoBase: true, suggestedColor: '#D97706', parts: makeBearParts() };
  } else if (/(owl|bird)/.test(low)) {
    bp = { title: 'Cozy Owl', description: 'Round woodland owl desk friend', category: 'figurine', autoBase: true, suggestedColor: '#0EA5A4', parts: makeOwlParts() };
  } else if (/(unicorn|pony|horse)/.test(low)) {
    bp = { title: 'Magic Unicorn', description: 'Charming unicorn figurine with spiral horn', category: 'figurine', autoBase: true, suggestedColor: '#EC4899', parts: makeUnicornParts() };
  } else if (/(dino|dinosaur|t-rex|trex|dragon)/.test(low)) {
    bp = { title: 'Mini Dino Buddy', description: 'Chunky friendly dinosaur with back spikes', category: 'figurine', autoBase: true, suggestedColor: '#10B981', parts: makeDinoParts() };
  } else if (/(robot|bot|mech)/.test(low)) {
    bp = { title: 'Desk Robot', description: 'Cute boxy robot with a heart badge and antenna', category: 'toy', autoBase: true, suggestedColor: '#2563EB', parts: makeRobotParts() };
  } else if (/(rocket|spaceship|space ship|shuttle)/.test(low)) {
    bp = { title: 'Mini Rocket Ship', description: 'Classic 3-fin rocket ship with porthole window', category: 'toy', autoBase: false, suggestedColor: '#FF5A5F', parts: makeRocketParts() };
  } else if (/(castle|fort|palace|tower)/.test(low)) {
    bp = { title: 'Fairy-Tale Castle', description: 'Five-tower miniature castle built to fit the Tina 2 Plus', category: 'castle', autoBase: false, suggestedColor: '#F3F0EA', parts: makeCastleParts() };
  } else if (/(mushroom|toadstool)/.test(low)) {
    bp = { title: 'Mushroom House', description: 'Cozy spotted mushroom cottage with chimney', category: 'decor', autoBase: false, suggestedColor: '#FF5A5F', parts: makeMushroomHouseParts() };
  } else if (/(snowman|frosty)/.test(low)) {
    bp = { title: 'Tiny Snowman', description: 'Top-hatted snowman with scarf and carrot nose', category: 'decor', autoBase: true, suggestedColor: '#F3F0EA', parts: makeSnowmanParts() };
  } else if (/(trophy|award|medal)/.test(low)) {
    bp = { title: 'Star Trophy', description: 'Champion cup trophy with star emblem', category: 'decor', autoBase: false, suggestedColor: '#F59E0B', parts: makeTrophyParts() };
  } else if (/(crown|tiara|princess)/.test(low)) {
    bp = { title: 'Maker Crown', description: '6-peak wearable miniature crown ring', category: 'decor', autoBase: false, suggestedColor: '#F59E0B', parts: [{ name: 'crown', type: 'crownRing', outerRadius: 34, height: 26, points: 6, wallThickness: 4, position: [0, 13, 0] }] };
  } else if (/(cup|pencil|vase|holder|planter|bowl|dish)/.test(low)) {
    const isDish = /(dish|bowl|tray)/.test(low);
    if (/(heart)/.test(low) && isDish) {
      bp = {
        title: 'Heart Trinket Dish',
        description: 'Sweet heart-shaped tray for rings, clips, and treasures',
        category: 'holder',
        autoBase: false,
        suggestedColor: '#EC4899',
        parts: [
          { type: 'heart', radius: 36, depth: 3.2, position: [0, 1.6, 0] },
          { type: 'heart', radius: 36, depth: 11, position: [0, 6.5, 0], bevel: true },
        ],
      };
    } else {
      bp = {
        title: isDish ? 'Spiral Trinket Bowl' : 'Spiral Pencil Cup',
        description: 'Twisted fluted desk organizer — prints cleanly with no supports!',
        category: 'holder',
        autoBase: false,
        suggestedColor: '#0EA5A4',
        parts: [{
          name: 'cup',
          type: 'twistedCup',
          radiusBottom: isDish ? 28 : 24,
          radiusTop: isDish ? 38 : 30,
          height: isDish ? 24 : 64,
          wallThickness: 3.2,
          bottomThickness: 3.4,
          radialSegments: low.includes('smooth') ? 16 : 10,
          twistDegrees: low.includes('straight') ? 0 : 75,
          position: [0, isDish ? 12 : 32, 0],
        }],
      };
    }
  } else if (/(fidget|spinner|top|spin)/.test(low)) {
    bp = { title: 'Fidget Spinner Top', description: 'Chunky 3-lobe spinning toy for quick PLA prints', category: 'toy', autoBase: false, suggestedColor: '#10B981', parts: makeSpinnerParts() };
  } else if (/(flower|daisy|rose)/.test(low)) {
    bp = { title: 'Potted Flower', description: 'Cheerful potted daisy desk buddy', category: 'decor', autoBase: false, suggestedColor: '#EC4899', parts: makeFlowerParts() };
  } else if (/(butterfly|moth)/.test(low)) {
    bp = { title: 'Garden Butterfly', description: 'Flat-printing decorative butterfly charm', category: 'decor', autoBase: false, suggestedColor: '#0EA5A4', parts: makeButterflyParts() };
  } else if (/(heart)/.test(low)) {
    bp = { title: 'Chunky Heart Charm', description: 'Beveled puffy heart — prints fast and flat', category: 'decor', autoBase: false, suggestedColor: '#FF5A5F', parts: [{ type: 'heart', radius: 34, depth: 12, bevel: true, position: [0, 6, 0] }] };
  } else if (/(wand|star)/.test(low)) {
    bp = {
      title: low.includes('wand') ? 'Star Magic Wand' : 'Shooting Star Badge',
      description: 'Sparkly beveled star print',
      category: 'toy',
      autoBase: false,
      suggestedColor: '#F59E0B',
      parts: low.includes('wand')
        ? [
          { type: 'cylinder', radius: 3.5, height: 64, rotation: [90, 0, 0], position: [0, 3.5, 12] },
          { type: 'star', outerRadius: 20, innerRadius: 9, depth: 7, bevel: true, position: [0, 3.5, -24] },
        ]
        : [{ type: 'star', outerRadius: 34, innerRadius: 15, depth: 10, bevel: true, position: [0, 5, 0] }],
    };
  } else {
    // Graceful creative default honoring the user prompt title
    const shortTitle = prompt ? prompt.slice(0, 36) : 'Star Charm';
    bp = {
      title: `${shortTitle[0].toUpperCase()}${shortTitle.slice(1)}`,
      description: 'Creative star-crowned keepsake built from your idea',
      category: 'toy',
      autoBase: true,
      suggestedColor: '#0EA5A4',
      parts: [
        { type: 'cylinder', radiusBottom: 15, radiusTop: 12, height: 22, position: [0, 11, 0] },
        { type: 'star', outerRadius: 18, innerRadius: 8.5, depth: 9, rotation: [90, 0, 0], position: [0, 31, 0] },
      ],
    };
  }

  // Apply compositional modifiers!
  if (low.includes('crown') && !bp.title.toLowerCase().includes('crown')) {
    let maxY = 0;
    for (const p of bp.parts) {
      const py = (p.position?.[1] ?? 0) + ((p.height ?? (p.radius ?? 10) * 2) / 2);
      if (py > maxY) maxY = py;
    }
    bp.parts.push({ name: 'mini_crown', type: 'crownRing', outerRadius: 9.5, height: 10, points: 5, wallThickness: 2.2, position: [0, Math.min(72, maxY - 2), 0] });
    bp.title = `Crowned ${bp.title}`;
  }
  if (low.includes('heart') && !bp.title.toLowerCase().includes('heart')) {
    bp.parts.push({ name: 'heart_badge', type: 'heart', radius: 6, depth: 4, rotation: [90, 0, 0], position: [0, 16, 13] });
  }
  if (low.includes('star') && !bp.title.toLowerCase().includes('star')) {
    bp.parts.push({ name: 'star_badge', type: 'star', outerRadius: 6, innerRadius: 2.8, depth: 4, rotation: [90, 0, 0], position: [0, 16, 13] });
  }
  if (low.includes('keychain') || low.includes('loop')) {
    bp.parts.push({ name: 'keychain_loop', type: 'torus', radius: 5.5, tube: 2.0, rotation: [90, 0, 0], position: [0, 3, 22] });
  }
  if (quotedName && bp.category !== 'keychain') {
    bp.parts.push({ name: 'name_plaque', type: 'roundedBox', size: [48, 3.2, 16], radius: 4, position: [0, 1.6, 20] });
    bp.parts.push({ name: 'name_text', type: 'text3d', text: quotedName, fontSize: 8.5, depth: 3.0, position: [0, 4.0, 20] });
  }
  if (low.includes('tall')) {
    bp.parts = bp.parts.map((p) => ({ ...p, scale: [p.scale?.[0] ?? 1, (p.scale?.[1] ?? 1) * 1.25, p.scale?.[2] ?? 1] }));
  }
  if (low.includes('chunky') || low.includes('chubby')) {
    bp.parts = bp.parts.map((p) => ({ ...p, scale: [(p.scale?.[0] ?? 1) * 1.18, p.scale?.[1] ?? 1, (p.scale?.[2] ?? 1) * 1.18] }));
  }

  return bp;
}

export function composeOfflineVoxel(rawPrompt: string): VoxelModel {
  const low = (rawPrompt || '').toLowerCase();
  const voxels: Vec3[] = [];
  const add = (x: number, y: number, z: number) => voxels.push([x, y, z]);
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) add(x, y, z);
  };

  if (/(castle|fort|tower)/.test(low)) {
    box(-4, 4, 0, 0, -4, 4);
    box(-4, 4, 1, 3, -4, -4); box(-4, 4, 1, 3, 4, 4);
    box(-4, -4, 1, 3, -3, 3); box(4, 4, 1, 3, -3, 3);
    for (const [cx, cz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) box(cx - 1, cx + 1, 1, 6, cz - 1, cz + 1);
    box(-1, 1, 1, 8, -1, 1); add(0, 9, 0);
    return { title: 'Voxel Castle', description: 'Blocky mini fortress', voxelSize: 5, voxels, suggestedColor: '#2563EB' };
  }
  if (/(robot|bot)/.test(low)) {
    box(-2, -1, 0, 2, -1, 1); box(1, 2, 0, 2, -1, 1);
    box(-2, 2, 3, 6, -1, 1);
    box(-4, -3, 4, 6, 0, 0); box(3, 4, 4, 6, 0, 0);
    box(-2, 2, 7, 10, -2, 2);
    add(0, 11, 0); add(0, 12, 0);
    return { title: 'Voxel Robot', description: 'Pixel robot pal', voxelSize: 5, voxels, suggestedColor: '#0EA5A4' };
  }
  if (/(cat|kitty|dog|puppy|unicorn|pet)/.test(low)) {
    box(-2, 2, 0, 1, -3, 2);
    box(-2, 2, 2, 5, -2, 2);
    box(-2, 2, 6, 9, -1, 3);
    add(-2, 10, 1); add(2, 10, 1);
    add(0, 3, -3); add(0, 4, -4); add(0, 5, -4);
    if (low.includes('unicorn')) { add(0, 10, 3); add(0, 11, 3); add(0, 12, 3); }
    return { title: low.includes('unicorn') ? 'Voxel Unicorn' : 'Voxel Pet', description: 'Blocky pet sculpture', voxelSize: 5, voxels, suggestedColor: '#EC4899' };
  }
  if (/(crown)/.test(low)) {
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
      if (Math.abs(x) === 4 || Math.abs(z) === 4) {
        add(x, 0, z); add(x, 1, z);
        if ((Math.abs(x) + Math.abs(z)) % 2 === 0) add(x, 2, z);
        if (Math.abs(x) === 4 && Math.abs(z) === 4) add(x, 3, z);
      }
    }
    return { title: 'Voxel Crown', description: 'Pixel royalty crown', voxelSize: 5, voxels, suggestedColor: '#F59E0B' };
  }
  // Heart voxel default
  const shape = [
    '01100110',
    '11111111',
    '11111111',
    '11111111',
    '01111110',
    '00111100',
    '00011000',
  ];
  shape.forEach((row, r) => {
    const y = shape.length - 1 - r;
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '1') box(c - 4, c - 4, y, y, -1, 1);
    }
  });
  return { title: 'Voxel Heart', description: 'Classic 3D pixel heart', voxelSize: 5, voxels, suggestedColor: '#FF5A5F' };
}

export function composeOfflineDoodle(rawPrompt: string): DoodleModel {
  const low = (rawPrompt || '').toLowerCase();
  const strokes: DoodleModel['strokes'] = [];

  const arcPts = (cx: number, cy: number, r: number, a0 = 0, a1 = Math.PI * 2, steps = 28): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      out.push([Number((cx + Math.cos(a) * r).toFixed(1)), Number((cy + Math.sin(a) * r).toFixed(1))]);
    }
    return out;
  };

  if (/(star)/.test(low)) {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 10; i++) {
      const r = i % 2 === 0 ? 34 : 15;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      pts.push([50 + Math.cos(a) * r, 50 + Math.sin(a) * r]);
    }
    strokes.push({ points: pts, width: 7 });
    return { title: 'Star Doodle', description: 'Five-point star stamp', strokes, mode: 'charm', suggestedColor: '#F59E0B' };
  }
  if (/(cat|kitty)/.test(low)) {
    strokes.push({ points: arcPts(50, 56, 26), width: 6 });
    strokes.push({ points: [[28, 42], [26, 20], [42, 33]], width: 6 });
    strokes.push({ points: [[72, 42], [74, 20], [58, 33]], width: 6 });
    strokes.push({ points: arcPts(40, 52, 3), width: 5 });
    strokes.push({ points: arcPts(60, 52, 3), width: 5 });
    strokes.push({ points: [[46, 62], [50, 66], [54, 62]], width: 5 });
    return { title: 'Kitty Doodle', description: 'Cute cat face outline', strokes, mode: 'relief', suggestedColor: '#EC4899' };
  }
  if (/(crown)/.test(low)) {
    strokes.push({ points: [[18, 70], [18, 36], [34, 54], [50, 28], [66, 54], [82, 36], [82, 70], [18, 70]], width: 7 });
    return { title: 'Crown Doodle', description: 'Royal crown outline', strokes, mode: 'cutter', suggestedColor: '#F59E0B' };
  }
  if (/(flower)/.test(low)) {
    strokes.push({ points: arcPts(50, 50, 10), width: 6 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      strokes.push({ points: arcPts(50 + Math.cos(a) * 21, 50 + Math.sin(a) * 21, 11), width: 5 });
    }
    return { title: 'Flower Doodle', description: '6-petal flower outline', strokes, mode: 'relief', suggestedColor: '#10B981' };
  }
  // Heart doodle default
  const pts: Vec2[] = [];
  for (let i = 0; i <= 36; i++) {
    const t = (i / 36) * Math.PI * 2;
    const x = 50 + 2.0 * 16 * Math.pow(Math.sin(t), 3);
    const y = 52 - 2.0 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
    pts.push([Number(x.toFixed(1)), Number(y.toFixed(1))]);
  }
  strokes.push({ points: pts, width: 7 });
  return { title: 'Heart Doodle', description: 'Sweet heart outline ready to stamp', strokes, mode: 'relief', suggestedColor: '#FF5A5F' };
}
