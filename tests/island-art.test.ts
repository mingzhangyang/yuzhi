import { expect, it } from 'vitest';
import { dayLight } from '../src/island/ambience';
import { buildIsland, MAX_RINGS } from '../src/island/map';
import { oceanColors } from '../src/island/render/palette';
import { trails } from '../src/island/render/trails';
import { luma } from '../src/island/render/utils';

it('keeps the offshore water blue at dusk and dimmer at night across all seasons', () => {
  for (let season = 0; season < 4; season++) {
    const sea = (h: number) => {
      const light = dayLight(h, season);
      return oceanColors(light.warm, light.night, false, false);
    };
    expect(sea(0)).toEqual(sea(24));
    for (const hour of [12, 18, 19, 20, 22]) {
      const [, deep, coast, shallows] = sea(hour);
      expect(parseInt(deep.slice(5), 16)).toBeGreaterThan(parseInt(deep.slice(1, 3), 16));
      expect(luma(shallows)).toBeGreaterThan(luma(coast));
      expect(luma(coast)).toBeGreaterThan(luma(deep));
    }
    expect(luma(sea(22)[1])).toBeLessThan(luma(sea(18)[1]));
  }
});

it('connects every destination to the granary, reserving plots and bridging streams straight across', () => {
  for (let rings = 0; rings <= MAX_RINGS; rings++) {
    const map = buildIsland(rings);
    for (const slots of [[], [2, 0], map.villages.map(v => v.index)]) {
      const network = new Set([map.granary]);
      for (const route of trails(map, slots)) {
        expect(network.has(route[0])).toBe(true);
        for (const [k, t] of route.entries()) {
          expect(t.type).not.toBe('water');
          expect(Object.values(map.cultivation)).not.toContain(t);
          network.add(t);
          if (!k) continue;
          const prev = route[k - 1];
          const di = t.i - prev.i;
          const dj = t.j - prev.j;
          expect(di === 0 || dj === 0).toBe(true);
          const length = Math.abs(di) + Math.abs(dj);
          expect([1, 2]).toContain(length);
          if (length === 2) expect(map.at(t.i - di / 2, t.j - dj / 2)?.type).toBe('water');
        }
      }
      for (const t of [map.dock, map.lighthouse, ...slots.map(slot => map.villages[slot].center)]) {
        expect(network.has(t)).toBe(true);
      }
    }
  }
});
