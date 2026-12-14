import type { IslandMap, Tile } from '../map';

/** 从目的地接入已有的小路。只在陆地上转弯，遇溪直走到对岸，方便铺木板。 */
export function trails(map: IslandMap, slots: number[]): Tile[][] {
  const network = new Set([map.granary]);
  const plots = new Set(Object.values(map.cultivation));
  const routes: Tile[][] = [];
  const targets = [map.dock, ...slots.map(slot => map.villages[slot].center), map.lighthouse];
  for (const start of targets) {
    const parent = new Map<Tile, Tile>();
    const queue = [start];
    const seen = new Set(queue);
    for (const tile of queue) {
      if (network.has(tile)) {
        const path = [tile];
        let last = tile;
        while (last !== start) {
          last = parent.get(last)!;
          path.push(last);
          network.add(last);
        }
        if (path.length > 1) routes.push(path);
        break;
      }
      for (const [di, dj] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        let next = map.at(tile.i + di, tile.j + dj);
        if (next?.type === 'water') next = map.at(tile.i + 2 * di, tile.j + 2 * dj);
        if (!next || seen.has(next) || plots.has(next) || next.type === 'water') continue;
        if (next.type === 'mountain' && start !== map.lighthouse) continue;
        seen.add(next);
        queue.push(next);
        parent.set(next, tile);
      }
    }
  }
  return routes;
}
