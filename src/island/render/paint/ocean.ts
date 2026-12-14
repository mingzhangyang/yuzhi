import { tileHash, type IslandMap } from '../../map';
import { BOARD, OCEAN, oceanColors, withAlpha } from '../palette';
import { mix, shade } from '../utils';
import type { RenderView } from '../viewport';

/** 水面用低分辨率的独立缓存。只在构图或天色变化时重绘，不随村庄建设或动画刷新。 */
export class Ocean {
  private surface = document.createElement('canvas');
  private key = '';

  draw(ctx: CanvasRenderingContext2D, v: RenderView, map: IslandMap, warm: number, night: number, dark: boolean, overcast: boolean) {
    const { w, h, tw, ox, oy } = v;
    const light = Math.round(warm * 32);
    const blue = Math.round(night * 32);
    const key = [w, h, tw, ox, oy, map.rings, light, blue, dark, overcast].join('|');
    if (this.key !== key) {
      this.surface.width = Math.ceil(w);
      this.surface.height = Math.ceil(h);
      this.paint(this.surface.getContext('2d')!, v, map, light / 32, blue / 32, dark, overcast);
      this.key = key;
    }
    ctx.drawImage(this.surface, 0, 0, w, h);
  }

  private paint(c: CanvasRenderingContext2D, v: RenderView, map: IslandMap, warm: number, night: number, dark: boolean, overcast: boolean) {
    const { w, h, tw } = v;
    const [haze, deep, sea, lagoon, foam] = oceanColors(warm, night, dark, overcast);
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, haze);
    g.addColorStop(0.29, deep);
    g.addColorStop(0.79, sea);
    g.addColorStop(1, mix(deep, sea, 0.38));
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    // 远岬与海雾。用较小的视差，放大后仍留在远景。
    for (const [cx, cy, width, seed] of [[0.12, 0.142, 0.16, 4], [0.8, 0.096, 0.115, 8], [0.925, 0.129, 0.06, 18]]) {
      const x = w * cx + v.panX * 0.09;
      const y = h * cy + v.panY * 0.09;
      const r = w * width;
      c.fillStyle = withAlpha(foam, 0.36);
      c.beginPath();
      c.ellipse(x, y, r * 0.58, r * 0.035, 0, 0, Math.PI * 2);
      c.fill();
      for (let k = 0; k < 18; k++) {
        const u = k / 17;
        const px = x + r * (u - 0.5);
        const height = r * Math.sin(u * Math.PI) * (0.06 + 0.13 * tileHash(k, seed, 1));
        const ink = mix(deep, OCEAN.reef, tileHash(k, seed, 2) * 0.65);
        c.fillStyle = mix(ink, haze, 0.32);
        c.beginPath();
        c.moveTo(px - 0.066 * r, y);
        c.lineTo(px - 0.024 * r, y - height);
        c.lineTo(px + 0.02 * r, y - height * 0.87);
        c.lineTo(px + 0.06 * r, y);
        c.fill();
        c.fillStyle = mix(ink, haze, 0.55);
        c.beginPath();
        c.moveTo(px - 0.066 * r, y);
        c.lineTo(px - 0.024 * r, y - height);
        c.lineTo(px, y);
        c.fill();
        c.fillStyle = withAlpha(ink, 0.18);
        c.fillRect(px, y + 1, r * 0.045, height * 0.4);
      }
    }

    // 礁盘：按海岸线叠出深浅，合并同层路径，避免菱形相交处反复着色。
    for (const [radius, color, alpha] of [[2.1, sea, 0.28], [1.55, lagoon, 0.29], [1.05, lagoon, 0.65], [0.76, foam, 0.53], [0.62, OCEAN.reef, 0.4]] as const) {
      c.beginPath();
      for (const t of map.all) {
        if (!t.edge) continue;
        const x = v.ox + (t.i - t.j) * tw / 2;
        const y = v.oy + (t.i + t.j) * tw / 4 + tw * 0.29;
        const r = tw * radius * (0.92 + 0.16 * t.v);
        c.moveTo(x + r, y);
        c.ellipse(x, y, r, r * 0.5, 0, 0, Math.PI * 2);
      }
      c.fillStyle = withAlpha(color, alpha);
      c.fill();
    }
    // 短笔触与落日金光。亮带的中心随远近略微偏移。
    const gold = mix(OCEAN.mist, OCEAN.reflection, warm);
    for (let k = 0; k < Math.floor(w * h / 360); k++) {
      const u = tileHash(k, 0, 42);
      const z = tileHash(k, 1, 42);
      const t = tileHash(k, 2, 42);
      const sun = Math.max(0, 1 - Math.abs(u - 0.29 + z * 0.18) * 6) * (1 - z) * (1 - night);
      const len = (3 + 19 * t) * (0.55 + z);
      c.fillStyle = sun > 0.1 && t > 0.3
        ? withAlpha(gold, sun * (overcast ? 0.1 : 0.33 + warm * 0.5))
        : withAlpha(t > 0.4 ? foam : BOARD.seaDeep, 0.08 + t * 0.14);
      c.beginPath();
      c.ellipse(u * w, z * h, len / 2, 0.35 + t * 0.65, 0, 0, Math.PI * 2);
      c.fill();
    }
    const edge = c.createRadialGradient(w / 2, h / 2, w * 0.28, w / 2, h / 2, Math.hypot(w, h) / 2);
    edge.addColorStop(0, withAlpha(deep, 0));
    edge.addColorStop(1, withAlpha(shade(deep, -0.25), 0.23));
    c.fillStyle = edge;
    c.fillRect(0, 0, w, h);
  }
}
