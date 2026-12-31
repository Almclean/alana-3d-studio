import type { Vec2, Vec3 } from '@shared/types';

export const VOXEL_TEMPLATES: Array<{ id: 'heart' | 'robot' | 'castle' | 'crown'; label: string; prompt: string; voxels: Vec3[] }> = [
  {
    id: 'heart',
    label: 'Heart',
    prompt: 'heart',
    voxels: (() => {
      const out: Vec3[] = [];
      const rows = ['01100110', '11111111', '11111111', '11111111', '01111110', '00111100', '00011000'];
      rows.forEach((r, idx) => {
        const y = rows.length - 1 - idx;
        for (let c = 0; c < r.length; c++) {
          if (r[c] === '1') {
            out.push([c - 4, y, -1], [c - 4, y, 0], [c - 4, y, 1]);
          }
        }
      });
      return out;
    })(),
  },
  {
    id: 'robot',
    label: 'Robot',
    prompt: 'robot',
    voxels: (() => {
      const out: Vec3[] = [];
      const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
      };
      box(-2, -1, 0, 2, -1, 1); box(1, 2, 0, 2, -1, 1);
      box(-2, 2, 3, 6, -1, 1);
      box(-4, -3, 4, 6, 0, 0); box(3, 4, 4, 6, 0, 0);
      box(-2, 2, 7, 10, -2, 2);
      out.push([0, 11, 0], [0, 12, 0]);
      return out;
    })(),
  },
  {
    id: 'castle',
    label: 'Castle',
    prompt: 'castle',
    voxels: (() => {
      const out: Vec3[] = [];
      const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
      };
      box(-4, 4, 0, 0, -4, 4);
      box(-4, 4, 1, 3, -4, -4); box(-4, 4, 1, 3, 4, 4);
      box(-4, -4, 1, 3, -3, 3); box(4, 4, 1, 3, -3, 3);
      for (const [cx, cz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) box(cx - 1, cx + 1, 1, 6, cz - 1, cz + 1);
      box(-1, 1, 1, 8, -1, 1); out.push([0, 9, 0]);
      return out;
    })(),
  },
  {
    id: 'crown',
    label: 'Crown',
    prompt: 'crown',
    voxels: (() => {
      const out: Vec3[] = [];
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
        if (Math.abs(x) === 4 || Math.abs(z) === 4) {
          out.push([x, 0, z], [x, 1, z]);
          if ((Math.abs(x) + Math.abs(z)) % 2 === 0) out.push([x, 2, z]);
          if (Math.abs(x) === 4 && Math.abs(z) === 4) out.push([x, 3, z]);
        }
      }
      return out;
    })(),
  },
];

export type DoodleStampKind = 'heart' | 'star' | 'crown' | 'cat' | 'flower';

export function stampStrokes(kind: DoodleStampKind): Array<{ points: Vec2[]; width: number }> {
  if (kind === 'star') {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 10; i++) {
      const r = i % 2 === 0 ? 34 : 15;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      pts.push([50 + Math.cos(a) * r, 50 + Math.sin(a) * r]);
    }
    return [{ points: pts, width: 7 }];
  }
  if (kind === 'crown') {
    return [{ points: [[18, 70], [18, 34], [34, 54], [50, 26], [66, 54], [82, 34], [82, 70], [18, 70]], width: 7 }];
  }
  if (kind === 'cat') {
    const circle = (cx: number, cy: number, r: number): Vec2[] =>
      Array.from({ length: 29 }, (_, i) => [cx + Math.cos((i / 28) * Math.PI * 2) * r, cy + Math.sin((i / 28) * Math.PI * 2) * r]);
    return [
      { points: circle(50, 56, 25), width: 6 },
      { points: [[28, 42], [26, 20], [42, 34]], width: 6 },
      { points: [[72, 42], [74, 20], [58, 34]], width: 6 },
      { points: circle(40, 52, 3), width: 5 },
      { points: circle(60, 52, 3), width: 5 },
    ];
  }
  if (kind === 'flower') {
    const circle = (cx: number, cy: number, r: number): Vec2[] =>
      Array.from({ length: 21 }, (_, i) => [cx + Math.cos((i / 20) * Math.PI * 2) * r, cy + Math.sin((i / 20) * Math.PI * 2) * r]);
    return [
      { points: circle(50, 50, 10), width: 6 },
      ...Array.from({ length: 6 }, (_, k) => ({
        points: circle(50 + Math.cos((k / 6) * Math.PI * 2) * 22, 50 + Math.sin((k / 6) * Math.PI * 2) * 22, 11),
        width: 5,
      })),
    ];
  }
  const pts: Vec2[] = Array.from({ length: 37 }, (_, i) => {
    const t = (i / 36) * Math.PI * 2;
    return [50 + 2 * 16 * Math.pow(Math.sin(t), 3), 52 - 2 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))];
  });
  return [{ points: pts, width: 7 }];
}
