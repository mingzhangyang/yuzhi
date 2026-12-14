import { afterEach, expect, it, vi } from 'vitest';
import { buildIsland } from '../src/island/map';
import { bridgeWaterClip, drawStreamEffects } from '../src/island/render/stream';
import { trails } from '../src/island/render/trails';

afterEach(() => vi.unstubAllGlobals());

it.each([0, 1])('clips stream effects away from a real bridge at snow cover %s', (cover) => {
  const map = buildIsland(0);
  const span = trails(map, []).flatMap(route => route.slice(1).map((b, k) => [route[k], b] as const))
    .find(([a, b]) => Math.abs(a.i - b.i) + Math.abs(a.j - b.j) === 2)!;
  expect(span).toBeDefined();
  const [a, b] = span;
  const bridged = map.at((a.i + b.i) / 2, (a.j + b.j) / 2)!;
  expect(bridged.type).toBe('water');
  const open = map.water.find(t => t !== bridged)!;
  expect(open).toBeDefined();
  const tw = 40;
  const iso = (i: number, j: number): [number, number] => [800 + (i - j) * tw / 2, 100 + (i + j) * tw / 4];
  const di = (b.i - a.i) / 2;
  const dj = (b.j - a.j) / 2;
  const at = (u: number, w: number) => iso(a.i + di * u + dj * w, a.j + dj * u + di * w);
  const deck = [...at(0.35, -0.24), ...at(1.65, -0.24), ...at(1.65, 0.24), ...at(0.35, 0.24)];
  const path = { rect: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn() };
  vi.stubGlobal('Path2D', class { constructor() { return path; } });
  const clip = bridgeWaterClip(1600, 1000, deck);
  expect(path.rect).toHaveBeenCalledWith(0, 0, 1600, 1000);
  expect(path.moveTo).toHaveBeenCalledWith(...deck.slice(0, 2));
  expect(path.lineTo.mock.calls).toEqual([deck.slice(2, 4), deck.slice(4, 6), deck.slice(6, 8)]);
  expect(path.closePath).toHaveBeenCalledOnce();

  const c = { save: vi.fn(), clip: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), restore: vi.fn() };
  drawStreamEffects(c as unknown as CanvasRenderingContext2D, [bridged, open], iso, tw, 0.75, cover, [clip]);
  expect(c.clip).toHaveBeenCalledWith(clip, 'evenodd');
  expect(c.save.mock.invocationCallOrder[0]).toBeLessThan(c.clip.mock.invocationCallOrder[0]);
  expect(c.clip.mock.invocationCallOrder[0]).toBeLessThan(c.beginPath.mock.invocationCallOrder[0]);
  expect(c.moveTo).toHaveBeenCalledTimes(cover <= 0.6 ? 4 : 2);
  expect(c.lineTo).toHaveBeenCalledTimes(4);
  expect(c.stroke).toHaveBeenCalledOnce();
  expect(c.stroke.mock.invocationCallOrder[0]).toBeLessThan(c.restore.mock.invocationCallOrder[0]);
});
