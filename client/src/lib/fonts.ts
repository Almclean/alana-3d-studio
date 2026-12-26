import { FontLoader, type Font } from 'three/examples/jsm/loaders/FontLoader.js';

const cache = new Map<string, Font>();
const loading = new Map<string, Promise<Font>>();

export async function loadStudioFont(name: 'helvetiker_bold' | 'gentilis_bold' | 'optimer_bold' = 'helvetiker_bold'): Promise<Font> {
  const cached = cache.get(name);
  if (cached) return cached;
  const inflight = loading.get(name);
  if (inflight) return inflight;

  const p = fetch(`/fonts/${name}.typeface.json`)
    .then((res) => {
      if (!res.ok) throw new Error(`Font ${name} unavailable`);
      return res.json();
    })
    .then((json) => {
      const font = new FontLoader().parse(json);
      cache.set(name, font);
      loading.delete(name);
      return font;
    });
  loading.set(name, p);
  return p;
}
