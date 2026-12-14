import type { Scene, VillageView } from '../model';
import { tileHash, type Tile } from '../../map';
import { BOARD, SNOW_SHADE, BEACH, CROP, DECAY_GROUND, FESTIVE, GLOW, GROUND, MEADOW, ROCK, seasonField, seasonGrass, snowBlend, SNOW, TREE, WHITE, withAlpha } from '../palette';
import { pineTiers, roundLobes } from '../style';
import { clamp, hash, luma, mix, shade } from '../utils';
import { decayLook, missingSlabs } from '../visual-state';
import { trails } from '../trails';
import { bridgeWaterClip } from '../stream';
import { Ocean } from './ocean';
import { IslandPaintBase } from './base';

/** 双线性插值的格点噪声，返回 0–1；scale 越大起伏越缓。 */
export function smoothNoise(i: number, j: number, scale: number, salt = 7): number {
  const u = i / scale;
  const w = j / scale;
  const i0 = Math.floor(u);
  const j0 = Math.floor(w);
  const fu = u - i0;
  const fw = w - j0;
  const su = fu * fu * (3 - 2 * fu);
  const sw = fw * fw * (3 - 2 * fw);
  const a = tileHash(i0, j0, salt);
  const b = tileHash(i0 + 1, j0, salt);
  const c = tileHash(i0, j0 + 1, salt);
  const d = tileHash(i0 + 1, j0 + 1, salt);
  return a + (b - a) * su + (c - a) * sw + (a - b - c + d) * su * sw;
}

/** 村落的项目身份也决定衰败褪色区的位置；换项目必须重建地面缓存。 */
export function groundVillageCacheKey(villages: readonly Pick<VillageView, 'slot' | 'projectId' | 'houses' | 'stage'>[]): string {
  return JSON.stringify(villages.map(({ slot, projectId, houses, stage }) => [slot, projectId, houses, stage]));
}

/** Ground cache, sea, vegetation, mountains, and water-bound scenery. */
export abstract class IslandTerrainPainter extends IslandPaintBase {
  protected palette() {
    const { season: se, progress: p } = this.amb;
    return { grass: seasonGrass(se, p), field: seasonField(se, p) };
  }

  protected tileTop(t: Tile, occupied: Set<number>): string {
    const { grass, field } = this.palette();
    const a = this.amb;
    let col: string;
    switch (t.type) {
      case 'grass':
        col = grass;
        break;
      case 'forest':
        col = shade(grass, -0.12);
        break;
      case 'field':
        col = field;
        break;
      case 'water':
        col = a.cover > 0.6 ? GROUND.waterFrozen : a.season === 3 ? GROUND.waterWinter : GROUND.water;
        break;
      case 'mountain':
        col = GROUND.mountain;
        break;
      case 'plaza':
        col = t.village >= 0 && !occupied.has(t.village) ? grass : GROUND.plaza;
        break;
      default:
        col = GROUND.sand;
    }
    if (col === grass || t.type === 'forest') {
      const warmth = smoothNoise(t.i, t.j, 3.4, 37) - 0.5;
      col = mix(col, warmth > 0 ? BOARD.wheat : BOARD.summerGreen, Math.abs(warmth) * 0.88);
    }
    // 低频的明暗起伏代替逐格随机：相邻地块颜色连成一片，不再像棋盘。
    col = shade(col, (smoothNoise(t.i, t.j, 4.5) - 0.5) * (t.type === 'water' ? 0.05 : 0.12));
    if (a.cover > 0 && t.type !== 'water') col = snowBlend(col, a.cover, smoothNoise(t.i, t.j, 3.5, 41));
    if (a.weather === 'rain') col = shade(col, -0.06);
    return col;
  }

  private grain?: HTMLCanvasElement;

  private paperGrain() {
    if (this.grain) return this.grain;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const c = canvas.getContext('2d')!;
    const pixels = c.createImageData(192, 192);
    for (let k = 0; k < pixels.data.length; k += 4) {
      const value = 255 * tileHash(k / 4, 0, 87);
      pixels.data[k] = pixels.data[k + 1] = pixels.data[k + 2] = value;
      pixels.data[k + 3] = 255;
    }
    c.putImageData(pixels, 0, 0);
    this.grain = canvas;
    return canvas;
  }

  protected drawGround(s: Scene) {
    const v = this.view;
    const m = this.map;
    const a = this.amb;
    const occupied = new Set(s.villages.map((x) => x.slot));
    const stageOf = new Map(s.villages.map((x) => [x.slot, x.stage]));
    // 衰败阶段也画进地面（广场缺砖、褪色区、小路长草），缓存键里要有它
    const key = [v.w, v.h, v.dpr, v.tw, v.ox, v.oy, m.rings, a.season, a.progress.toFixed(2), a.cover.toFixed(2), a.weather, groundVillageCacheKey(s.villages), this.theme.sea].join('|');
    if (key === this.groundKey) return;
    this.groundKey = key;
    const g = this.ground;
    g.width = this.canvas.width;
    g.height = this.canvas.height;
    const gc = g.getContext('2d')!;
    const main = this.ctx;
    this.ctx = gc;
    gc.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    gc.clearRect(0, 0, v.w, v.h);
    const { tw } = v;
    const hw = tw / 2;
    const hh = tw / 4;
    const D = tw * 0.32;
    const lw = Math.max(0.6, tw * 0.025);
    // 岛背后的礁石先画，会被崖壁挡住一部分
    this.drawShoreRocks(true);
    for (const t of m.all) {
      const [x, y] = this.iso(t.i, t.j);
      const col = this.tileTop(t, occupied);
      const wat = t.type === 'water';
      const beach = this.isBeach(t);
      // 崖壁：灰色岩石，几道横向岩层和竖向裂缝，顶上一圈草皮（沙滩处是沙，冬天是雪）
      const lip = a.cover > 0.3 ? SNOW : beach ? BEACH : shade(col, -0.08);
      const rock = shade(ROCK.cliff, (smoothNoise(t.i, t.j, 3, 21) - 0.5) * 0.16);
      const front = !m.at(t.i, t.j + 1);
      const right = !m.at(t.i + 1, t.j);
      if (front) {
        this.poly(wat ? GROUND.waterFaceLeft : rock, x - hw, y, x, y + hh, x, y + hh + D, x - hw, y + D);
        if (!wat) this.cliffDetail(t, x - hw, y, x, y + hh, D, rock, lip, 0);
      }
      if (right) {
        this.poly(wat ? GROUND.waterFaceRight : shade(rock, -0.16), x, y + hh, x + hw, y, x + hw, y + D, x, y + hh + D);
        if (!wat) this.cliffDetail(t, x, y + hh, x + hw, y, D, shade(rock, -0.16), shade(lip, -0.12), 1);
      }
      // 地块顶面：北角略亮、南角略暗
      const grd = gc.createLinearGradient(x, y - hh, x, y + hh);
      grd.addColorStop(0, shade(col, a.cover > 0.5 ? 0 : 0.015));
      grd.addColorStop(1, shade(col, a.cover > 0.5 ? 0 : -0.015));
      this.poly(col, x, y - hh - 0.4, x + hw + 0.5, y, x, y + hh + 0.4, x - hw - 0.5, y);
      gc.fillStyle = grd;
      gc.fill();
      this.tileDetail(t, t.type === 'plaza' && t.village >= 0 && !occupied.has(t.village) ? 'grass' : t.type, x, y, col, lw);
      if (t.type === 'plaza' && t.village >= 0 && occupied.has(t.village)) this.plazaDecay(t, x, y, stageOf.get(t.village) ?? 0, occupied);
      if (beach || (t.type === 'grass' && this.sandNeighbour(t))) this.drawBeach(t, x, y, beach);
    }
    const plots = new Set(Object.values(m.cultivation));
    for (const t of m.all) {
      const [x, y] = this.iso(t.i, t.j);
      if (t.type === 'water' && a.cover <= 0.6) this.brook(t, x, y, tw);
      if (t.type !== 'grass' && t.type !== 'forest') continue;
      if (plots.has(t) || t === m.granary || t.landmark >= 0 || occupied.has(t.village)) continue;
      if (t.v < (t.edge ? 0.48 : 0.19) || t.trees.length) this.hedges(t, x, y, tw);
    }
    // 岛前面的礁石压在崖脚的水线上
    this.drawShoreRocks(false);
    // 村里的小路：广场通向每座房子
    gc.lineCap = 'round';
    gc.lineJoin = 'round';
    const path = mix(this.palette().grass, GROUND.path, 0.7);
    for (const vv of s.villages) {
      const site = m.villages[vv.slot];
      const [cx, cy] = this.iso(site.center.i, site.center.j);
      // 冷清的村子没人走，小路慢慢被草吃掉
      const worn = mix(path, this.palette().grass, decayLook(vv.stage).pathGrass);
      gc.strokeStyle = a.cover > 0.3 ? mix(worn, SNOW, vv.stage < 2 ? 0.13 : 0.83) : worn;
      gc.lineWidth = tw * (a.cover > 0.3 && vv.stage < 2 ? 0.14 : 0.09);
      gc.beginPath();
      for (const sl of site.slots.slice(0, vv.houses)) {
        const [x, y] = this.iso(sl.i, sl.j);
        gc.moveTo(cx, cy);
        gc.quadraticCurveTo((cx + x) / 2 + (sl.v - 0.5) * tw * 0.3, (cy + y) / 2, x, y + hh * 0.35);
      }
      gc.stroke();
    }
    this.drawTrails(s);
    this.villageFade(s);
    // 纸纹只落在地面上，不填满透明的海域。
    gc.globalCompositeOperation = 'source-atop';
    gc.globalAlpha = luma(this.theme.label) < 150 ? 0.025 : 0.05;
    gc.fillStyle = gc.createPattern(this.paperGrain(), 'repeat')!;
    gc.fillRect(0, 0, v.w, v.h);
    this.ctx = main;
  }

  /** 贴地灌木和草坡的明暗都进地面缓存。空村地块以后建房时自动让出院子。 */
  private hedges(t: Tile, x: number, y: number, tw: number) {
    const c = this.ctx;
    const { cover, season } = this.amb;
    const leaf = season === 2 ? TREE.autumn[Math.floor(t.v * 4)] : TREE.pine[season];
    const n = 4 + Math.floor(4 * tileHash(t.i, t.j, 211));
    for (let k = 0; k < n; k++) {
      const r = tw * (0.038 + 0.065 * tileHash(t.i, t.j, 212 + k));
      const u = k / (n - 1) - 0.5;
      const px = x + u * tw * 0.34;
      const py = y + (tileHash(t.i, t.j, 210) < 0.5 ? -1 : 1) * u * tw * 0.12 + (tileHash(t.i, t.j, 222 + k) - 0.5) * tw * 0.08;
      c.fillStyle = withAlpha(BOARD.summerGreen, 0.42);
      c.beginPath();
      c.ellipse(px + 0.55 * r, py, 1.6 * r, 0.55 * r, 0, 0, Math.PI * 2);
      c.fill();
      this.dot(px, py - r * 0.6, r, shade(leaf, -0.12));
      this.dot(px - r * 0.11, py - r * 0.83, r * 0.82, mix(leaf, BOARD.springGrass, k % 2 ? 0.5 : 0.28));
      const highlight = cover > 0.3 ? SNOW : mix(leaf, BOARD.wheat, 0.54);
      this.dot(px - r * 0.47, py - r * 1.12, r * 0.32, highlight);
      this.dot(px - r * 0.06, py - r * 1.38, r * 0.23, highlight);
    }
  }

  /** 溪岸的投影、浅滩和细碎的反光。 */
  private brook(t: Tile, x: number, y: number, tw: number) {
    const c = this.ctx;
    const hw = tw / 2;
    const hh = tw / 4;
    for (const [di, dj] of [[-1, 0], [0, -1], [1, 0], [0, 1]]) {
      const bank = this.map.at(t.i + di, t.j + dj);
      if (!bank || bank.type === 'water') continue;
      const sx = x + (di - dj) * hw;
      const tx = x;
      const ty = y + (di + dj) * hh;
      const shadow = di + dj < 0;
      const dy = tw * (shadow ? 0.065 : -0.029);
      this.poly(withAlpha(shadow ? BOARD.seaDeep : WHITE, 0.32), sx, y, tx, ty, tx, ty + dy, sx - (sx - x) * 0.13, y + dy);
      c.strokeStyle = withAlpha(WHITE, 0.48);
      c.lineWidth = tw * 0.009;
      c.beginPath();
      c.moveTo(sx * 0.72 + tx * 0.28, y * 0.72 + ty * 0.28 + dy);
      c.lineTo(sx * 0.24 + tx * 0.76, y * 0.24 + ty * 0.76 + dy);
      c.stroke();
    }
  }

  protected bridgeClips: Path2D[] = [];

  /** 土路用双层笔触勾边，溪上只画平贴水面的木板，不增加可点击物。 */
  private drawTrails(s: Scene) {
    this.bridgeClips = [];
    const c = this.ctx;
    const { tw } = this.view;
    const routes = trails(this.map, s.villages.map(v => v.slot));
    const dirt = mix(GROUND.path, SNOW_SHADE, this.amb.cover * 0.68);
    const road = new Path2D();
    const spans: [Tile, Tile][] = [];
    for (const route of routes) {
      road.moveTo(...this.iso(route[0].i, route[0].j));
      for (let k = 1; k < route.length; k++) {
        const prev = route[k - 1];
        const t = route[k];
        const next = route[k + 1];
        if (Math.abs(t.i - prev.i) + Math.abs(t.j - prev.j) === 2) spans.push([prev, t]);
        const [x, y] = this.iso(t.i, t.j);
        const bend = (t.v - 0.5) * tw * 0.29;
        if (next) road.quadraticCurveTo(x + bend, y - bend * 0.5, ...this.iso((t.i + next.i) / 2, (t.j + next.j) / 2));
        else road.lineTo(x, y);
      }
    }
    c.save();
    c.lineWidth = tw * 0.175;
    c.strokeStyle = withAlpha(BOARD.wood, 0.42);
    c.stroke(road);
    c.lineWidth = tw * 0.145;
    c.strokeStyle = dirt;
    c.stroke(road);
    c.setLineDash([tw * 0.025, tw * 0.26, tw * 0.014, tw * 0.08]);
    c.lineWidth = tw * 0.024;
    c.strokeStyle = withAlpha(BOARD.wood, 0.42);
    c.stroke(road);
    c.restore();
    for (const [a, b] of spans) {
      const di = (b.i - a.i) / 2;
      const dj = (b.j - a.j) / 2;
      const at = (u: number, w: number) => this.iso(a.i + di * u + dj * w, a.j + dj * u + di * w);
      const deck = [...at(0.35, -0.24), ...at(1.65, -0.24), ...at(1.65, 0.24), ...at(0.35, 0.24)];
      this.poly(BOARD.wood, ...deck);
      this.bridgeClips.push(bridgeWaterClip(this.view.w, this.view.h, deck));
      for (let n = 0; n < 9; n++) {
        const u = 0.37 + n * 0.14;
        this.poly(mix(BOARD.wood, dirt, 0.5 + (n % 3) * 0.1), ...at(u, -0.23), ...at(u + 0.12, -0.23), ...at(u + 0.12, 0.23), ...at(u, 0.23));
      }
    }
  }

  /**
   * 衰败村落的褪色区（B1）：以村中心为圆心，整片地面蒙上一层灰褐（蒙灰）或枯黄（搬离），
   * 越往外越淡。只盖地块顶面（不盖崖壁和小溪），画进地面缓存，每帧不重画。积雪时淡一些。
   */
  protected villageFade(s: Scene) {
    const m = this.map;
    const c = this.ctx;
    const { tw } = this.view;
    const hw = tw / 2;
    const hh = tw / 4;
    const cover = clamp(this.amb.cover, 0, 1);
    for (const vv of s.villages) {
      const look = decayLook(vv.stage);
      const k = look.groundFade * (1 - 0.7 * cover);
      const site = m.villages[vv.slot];
      if (k <= 0.01 || !site) continue;
      const ci = site.center.i;
      const cj = site.center.j;
      const R = 2.9;
      c.save();
      c.beginPath();
      for (const t of m.all) {
        if (t.type === 'water' || Math.hypot(t.i - ci, t.j - cj) > R + 0.8) continue;
        const [x, y] = this.iso(t.i, t.j);
        c.moveTo(x, y - hh - 0.5);
        c.lineTo(x + hw + 0.5, y);
        c.lineTo(x, y + hh + 0.5);
        c.lineTo(x - hw - 0.5, y);
        c.closePath();
      }
      c.clip();
      const col = mix(DECAY_GROUND.dust, DECAY_GROUND.dry, look.groundDry);
      // 一大两小三团，边缘不是规整的椭圆
      const blobs: [number, number, number, number][] = [
        [0, 0, R, 1],
        [(hash(`fade:${vv.projectId}:a`) - 0.5) * 1.6, (hash(`fade:${vv.projectId}:b`) - 0.5) * 1.6, R * 0.6, 0.55],
        [(hash(`fade:${vv.projectId}:c`) - 0.5) * 1.6, (hash(`fade:${vv.projectId}:d`) - 0.5) * 1.6, R * 0.5, 0.5],
      ];
      for (const [di, dj, r, w] of blobs) {
        const [x, y] = this.iso(ci + di, cj + dj);
        const rx = r * tw * Math.SQRT1_2;
        c.save();
        c.translate(x, y);
        c.scale(1, 0.5);
        const g = c.createRadialGradient(0, 0, 0, 0, 0, rx);
        g.addColorStop(0, withAlpha(col, k * w));
        g.addColorStop(0.5, withAlpha(col, k * w * 0.8));
        g.addColorStop(1, withAlpha(col, 0));
        c.fillStyle = g;
        c.fillRect(-rx, -rx, rx * 2, rx * 2);
        c.restore();
      }
      c.restore();
    }
  }

  /**
   * 衰败村落的广场（B1）：安静起草从石板边缘长进来，蒙灰以后缺几块石板、露出土和草。
   * 正常的村子广场铺地完整，什么也不画。
   */
  protected plazaDecay(t: Tile, x: number, y: number, stage: number, occupied: Set<number>) {
    const look = decayLook(stage);
    if (!look.plazaGrass && !look.plazaMissing) return;
    const c = this.ctx;
    const { tw } = this.view;
    const hw = tw / 2;
    const hh = tw / 4;
    const grass = this.tileTop({ ...t, type: 'grass' }, occupied);
    const T: [number, number] = [x, y - hh];
    const R: [number, number] = [x + hw, y];
    const L: [number, number] = [x - hw, y];
    // 地块内 (u, w) ∈ [0, 1]²：u 沿上→右，w 沿上→左
    const at = (u: number, w: number): [number, number] => [T[0] + (R[0] - T[0]) * u + (L[0] - T[0]) * w, T[1] + (R[1] - T[1]) * u + (L[1] - T[1]) * w];
    for (const k of missingSlabs(t.i, t.j, stage)) {
      const a0 = (k % 3) / 3;
      const b0 = Math.floor(k / 3) / 3;
      const e = 0.03;
      const q = [at(a0 + e, b0 + e), at(a0 + 1 / 3 - e, b0 + e), at(a0 + 1 / 3 - e, b0 + 1 / 3 - e), at(a0 + e, b0 + 1 / 3 - e)];
      this.poly(mix(grass, GROUND.path, 0.35), ...q.flat());
      const [mx, my] = at(a0 + 1 / 6, b0 + 1 / 6);
      c.strokeStyle = shade(grass, -0.18);
      c.lineWidth = Math.max(0.5, tw * 0.018);
      c.beginPath();
      for (const d of [-1, 0, 1]) {
        c.moveTo(mx, my + hh * 0.08);
        c.lineTo(mx + d * tw * 0.03, my + hh * 0.08 - tw * 0.06 * (d ? 0.75 : 1));
      }
      c.stroke();
    }
    // 四条边上长进来的草：宽窄不一，内侧是波浪形
    const B: [number, number] = [x, y + hh];
    const edges: [[number, number], [number, number], [number, number], number][] = [
      [L, B, [hw, -hh], 0],
      [B, R, [-hw, -hh], 1],
      [L, T, [hw, hh], 2],
      [T, R, [-hw, hh], 3],
    ];
    c.fillStyle = grass;
    c.beginPath();
    for (const [p0, p1, [ix, iy], k] of edges) {
      const w0 = look.plazaGrass * (0.4 + tileHash(t.i, t.j, 160 + k) * 1.2);
      const w1 = look.plazaGrass * (0.4 + tileHash(t.i, t.j, 164 + k) * 1.2);
      const mid = (w0 + w1) / 2 + look.plazaGrass * 0.5;
      c.moveTo(p0[0], p0[1]);
      c.lineTo(p1[0], p1[1]);
      c.lineTo(p1[0] + ix * w1, p1[1] + iy * w1);
      c.quadraticCurveTo((p0[0] + p1[0]) / 2 + ix * mid, (p0[1] + p1[1]) / 2 + iy * mid, p0[0] + ix * w0, p0[1] + iy * w0);
      c.closePath();
    }
    c.fill();
  }

  /** 沙滩：外圈的草地里，低频噪声挑出几段连续的岸线铺沙，避开村落、地标和码头 */
  protected isBeach(t: Tile): boolean {
    if (!t.edge || t.type !== 'grass' || t.village >= 0 || t.landmark >= 0) return false;
    const m = this.map;
    if (t === m.dock || t === m.granary || t === m.chores || t === m.lighthouse) return false;
    // 紧挨码头沙地的岸边也铺沙，让沙滩连成一段
    return this.sandNeighbour(t) || smoothNoise(t.i, t.j, 4, 13) > 0.58;
  }

  protected sandNeighbour(t: Tile): boolean {
    const m = this.map;
    return [m.at(t.i + 1, t.j), m.at(t.i - 1, t.j), m.at(t.i, t.j + 1), m.at(t.i, t.j - 1)].some((n) => n?.type === 'sand');
  }

  /**
   * 沿露出海面的边铺一条宽窄不一的沙带，内侧边缘是波浪形的。
   * 挨着整块沙地的边也铺一窄条，让沙地和草地的交界不再是一道直角台阶。
   */
  protected drawBeach(t: Tile, x: number, y: number, shore: boolean) {
    const m = this.map;
    const { tw } = this.view;
    const hw = tw / 2;
    const hh = tw / 4;
    const c = this.ctx;
    const a = this.amb;
    const sand = a.cover > 0.3 ? mix(BEACH, SNOW, clamp(a.cover, 0, 0.85)) : BEACH;
    // 四条边：两端点 + 指向地块内部的单位位移（屏幕坐标）
    const L: [number, number] = [x - hw, y];
    const B: [number, number] = [x, y + hh];
    const R: [number, number] = [x + hw, y];
    const T: [number, number] = [x, y - hh];
    const edges: [Tile | null, [number, number], [number, number], [number, number], number][] = [
      [m.at(t.i, t.j + 1), L, B, [hw, -hh], 0],
      [m.at(t.i + 1, t.j), B, R, [-hw, -hh], 1],
      [m.at(t.i - 1, t.j), L, T, [hw, hh], 2],
      [m.at(t.i, t.j - 1), T, R, [-hw, hh], 3],
    ];
    for (const [n, p0, p1, [ix, iy], k] of edges) {
      const sea = !n;
      if (sea ? !shore : n.type !== 'sand') continue;
      const base = sea ? 0.22 : 0.1;
      const w0 = base + tileHash(t.i, t.j, 80 + k) * 0.22;
      const w1 = base + tileHash(t.i + (k % 2 ? 1 : 0), t.j + (k % 2 ? 0 : 1), 80 + k) * 0.22;
      const mid = (w0 + w1) / 2 + 0.08;
      c.fillStyle = sand;
      c.beginPath();
      c.moveTo(p0[0], p0[1]);
      c.lineTo(p1[0], p1[1]);
      c.lineTo(p1[0] + ix * w1, p1[1] + iy * w1);
      c.quadraticCurveTo((p0[0] + p1[0]) / 2 + ix * mid, (p0[1] + p1[1]) / 2 + iy * mid, p0[0] + ix * w0, p0[1] + iy * w0);
      c.closePath();
      c.fill();
      if (!sea) continue;
      // 湿沙：靠水的一窄条略深
      c.strokeStyle = shade(sand, -0.1);
      c.lineWidth = Math.max(0.6, tw * 0.03);
      c.beginPath();
      c.moveTo(p0[0] + ix * 0.04, p0[1] + iy * 0.04);
      c.lineTo(p1[0] + ix * 0.04, p1[1] + iy * 0.04);
      c.stroke();
      if (a.cover < 0.3 && tileHash(t.i, t.j, 90 + k) < 0.4) {
        const u = 0.3 + tileHash(t.i, t.j, 94 + k) * 0.4;
        this.dot(p0[0] + (p1[0] - p0[0]) * u + ix * 0.15, p0[1] + (p1[1] - p0[1]) * u + iy * 0.15, tw * 0.022, GROUND.foamDot);
      }
    }
  }

  /** 崖壁细节：两道岩层、几道竖向裂缝、顶上的草皮 / 沙 / 雪 */
  protected cliffDetail(t: Tile, x0: number, y0: number, x1: number, y1: number, D: number, rock: string, lip: string, side: number) {
    const c = this.ctx;
    const { tw } = this.view;
    const at = (u: number, d: number): [number, number] => [x0 + (x1 - x0) * u, y0 + (y1 - y0) * u + d];
    // 岩层：深浅两道，位置随地块略有起伏
    const b0 = 0.42 + tileHash(t.i, t.j, 100 + side) * 0.12;
    const b1 = b0 + 0.14;
    const [s0x, s0y] = at(0, D * b0);
    const [s1x, s1y] = at(1, D * (b0 + (tileHash(t.i, t.j, 102 + side) - 0.5) * 0.12));
    this.poly(shade(rock, -0.1), s0x, s0y, s1x, s1y, s1x, s1y + D * (b1 - b0), s0x, s0y + D * (b1 - b0));
    // 水蚀留下的切面，上缘受光，崖底湿润。
    const split = 0.25 + 0.48 * t.v;
    this.poly(shade(rock, -0.22), ...at(0, D), ...at(split, D * 0.35), ...at(split + 0.14, D));
    this.poly(shade(rock, 0.13), ...at(0, D * 0.15), ...at(split, D * 0.35), ...at(0, D * 0.82));
    this.poly(withAlpha(BOARD.seaDeep, 0.32), ...at(0, D * 0.76), ...at(1, D * 0.87), ...at(1, D), ...at(0, D));
    // 竖向裂缝：把崖壁分成不等宽的岩块
    c.strokeStyle = shade(rock, -0.24);
    c.lineWidth = Math.max(0.5, tw * 0.012);
    c.beginPath();
    const n = 1 + Math.floor(tileHash(t.i, t.j, 104 + side) * 2);
    for (let k = 0; k < n; k++) {
      const u = 0.2 + tileHash(t.i, t.j, 106 + side * 4 + k) * 0.6;
      const [cx, cy] = at(u, D * 0.22);
      c.moveTo(cx, cy);
      c.lineTo(cx + tw * 0.015, cy + D * 0.35);
      c.lineTo(cx - tw * 0.005, cy + D * 0.7);
    }
    c.stroke();
    // 顶边：草皮略微垂下崖口，厚度不一
    const d0 = D * (0.12 + tileHash(t.i, t.j, 110 + side) * 0.1);
    const d1 = D * (0.12 + tileHash(t.i, t.j, 111 + side) * 0.1);
    const [mx, my] = at(0.5, D * 0.26);
    c.fillStyle = lip;
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.lineTo(x1, y1 + d1);
    c.quadraticCurveTo(mx, my, x0, y0 + d0);
    c.closePath();
    c.fill();
  }

  /**
   * 水里的礁石：只在部分露出的海岸边放一两块，大小不一。
   * back = true 画岛背后（上方两条边）的，会被随后画的崖壁挡住。
   */
  protected drawShoreRocks(back: boolean) {
    const m = this.map;
    const { tw } = this.view;
    const hw = tw / 2;
    const hh = tw / 4;
    const D = tw * 0.32;
    const a = this.amb;
    for (const t of m.all) {
      if (!t.edge || t.type === 'water' || t === m.dock) continue;
      const [x, y] = this.iso(t.i, t.j);
      const sides: [boolean, number, number, number][] = back
        ? [
            [!m.at(t.i - 1, t.j), -1, 0, 2],
            [!m.at(t.i, t.j - 1), 0, -1, 3],
          ]
        : [
            [!m.at(t.i, t.j + 1), 0, 1, 0],
            [!m.at(t.i + 1, t.j), 1, 0, 1],
          ];
      for (const [open, di, dj, k] of sides) {
        if (!open || tileHash(t.i, t.j, 120 + k) > 0.3) continue;
        const u = tileHash(t.i, t.j, 124 + k) - 0.5;
        const out = 0.72 + tileHash(t.i, t.j, 128 + k) * 0.35;
        // 沿边偏移 u，向外 out；落在水线（崖脚）高度
        const ri = di ? di * out : u * 0.8;
        const rj = dj ? dj * out : u * 0.8;
        const rx = x + (ri - rj) * hw;
        // 岛前面的崖壁露在外面，水线在崖脚（+D）；岛背后看不到崖壁，水线就是顶面的边（浪花也这样画）
        const ry = y + (ri + rj) * hh + (back ? 0 : D);
        const r = tw * (0.12 + tileHash(t.i, t.j, 132 + k) * 0.13);
        this.drawRock(rx, ry, r, tileHash(t.i, t.j, 136 + k), a.cover);
        if (tileHash(t.i, t.j, 140 + k) < 0.5) this.drawRock(rx + r * 1.2, ry + r * 0.25, r * 0.55, tileHash(t.i, t.j, 144 + k), a.cover);
      }
    }
  }

  /** 一簇圆润的礁石：两三块高矮不一的石头，左上受光、右侧背光 */
  protected drawRock(x: number, y: number, r: number, seed: number, cover: number) {
    const c = this.ctx;
    // 水线上一圈白沫
    c.fillStyle = withAlpha(WHITE, 0.45);
    c.beginPath();
    c.ellipse(x + r * 0.2, y, r * 1.45, r * 0.42, 0, 0, Math.PI * 2);
    c.fill();
    const stones: [number, number, number][] = [
      [-0.45, -0.05, 0.6 + seed * 0.25],
      [0.35, 0.05, 0.8 + (1 - seed) * 0.35],
      [0.95, 0.12, 0.45],
    ];
    if (seed < 0.4) stones.pop();
    stones.sort((a, b) => a[1] - b[1]);
    for (const [ox, oy, k] of stones) {
      const sx = x + ox * r;
      const sy = y + oy * r;
      const w = r * 0.62 * k;
      const h = r * 0.95 * k;
      // 底宽顶窄的圆角块：受光面
      c.fillStyle = cover > 0.3 ? ROCK.stoneSnowy : ROCK.stone;
      c.beginPath();
      c.moveTo(sx - w, sy);
      c.quadraticCurveTo(sx - w * 1.05, sy - h * 0.7, sx - w * 0.35, sy - h);
      c.quadraticCurveTo(sx + w * 0.3, sy - h * 1.08, sx + w * 0.7, sy - h * 0.62);
      c.quadraticCurveTo(sx + w * 1.05, sy - h * 0.25, sx + w, sy);
      c.closePath();
      c.fill();
      // 背光面
      c.fillStyle = ROCK.stoneShade;
      c.beginPath();
      c.moveTo(sx + w * 0.05, sy);
      c.quadraticCurveTo(sx + w * 0.2, sy - h * 0.6, sx + w * 0.7, sy - h * 0.62);
      c.quadraticCurveTo(sx + w * 1.05, sy - h * 0.25, sx + w, sy);
      c.closePath();
      c.fill();
      // 顶上的高光或积雪
      c.fillStyle = cover > 0.3 ? SNOW : ROCK.stoneTop;
      c.beginPath();
      c.ellipse(sx - w * 0.3, sy - h * 0.82, w * 0.38, h * 0.14, -0.2, 0, Math.PI * 2);
      c.fill();
    }
  }

  /** 地块上的小细节：草丛、野花、落叶、田垄、石板、沙粒 */

  protected tileDetail(t: Tile, kind: Tile['type'], x: number, y: number, col: string, lw: number) {
    const c = this.ctx;
    const { tw } = this.view;
    const hw = tw / 2;
    const hh = tw / 4;
    const a = this.amb;
    const h = (k: number) => tileHash(t.i, t.j, 50 + k);
    // 菱形内的一个随机点
    const pt = (k: number): [number, number] => {
      const u = h(k * 2) - 0.5;
      const w = h(k * 2 + 1) - 0.5;
      return [x + (u - w) * hw * 0.85, y + (u + w) * hh * 0.85];
    };
    const snowy = a.cover > 0.5;
    if (kind === 'grass' || kind === 'forest') {
      // 草地的碎色随地势成片，短笔触沿等距面横向铺开。
      const lush = smoothNoise(t.i, t.j, 2.6, 9) + (kind === 'forest' ? 0.25 : 0);
      for (let k = 0; k < 7; k++) {
        const [px, py] = pt(k);
        const r = tw * (0.04 + 0.13 * h(20 + k));
        c.fillStyle = withAlpha(k % 2 ? SNOW : snowy ? SNOW_SHADE : BOARD.summerGreen, snowy ? 0.23 : 0.095);
        c.beginPath();
        c.ellipse(px, py, r, r * 0.27, (h(k) - 0.5) * 0.46, 0, Math.PI * 2);
        c.fill();
      }
      const n = Math.floor(lush * 4 + h(31) - 0.5);
      if (n > 0 && (!snowy || h(30) > a.cover)) {
        const base = mix(col, BOARD.summerGreen, 0.6);
        for (let k = 0; k < n; k++) {
          const [px, py] = pt(k);
          const ht = tw * (0.035 + h(32 + k) * 0.08);
          this.poly(base, px - ht, py - ht * 0.65, px - ht * 0.22, py - ht * 0.24,
            px - ht * 0.3, py - ht * 1.2, px + ht * 0.18, py - ht * 0.3,
            px + ht * 0.82, py - ht * 0.86, px + ht * 0.28, py, px - ht * 0.35, py);
          this.poly(shade(col, 0.32), px, py, px + ht * 0.12, py - ht, px + ht * 0.3, py);
        }
      }
      if (a.season < 2 && h(40) < (a.season === 0 ? 0.3 : 0.15)) {
        const cols = a.season === 0 ? MEADOW.spring : MEADOW.summer;
        const [px, py] = pt(5);
        for (let k = 0; k < 3; k++) {
          const dx = px + tw * (k - 1) * (0.04 + 0.055 * h(63 + k));
          const dy = py - tw * h(42 + k) * 0.08;
          this.dot(dx, dy + tw * 0.02, tw * 0.034, shade(col, -0.21));
          this.dot(dx, dy, tw * (0.015 + 0.011 * h(71 + k)), cols[Math.floor(h(45 + k) * cols.length)]);
        }
      } else if (a.season === 2 && (kind === 'forest' || h(40) < 0.4)) {
        const cols = MEADOW.fallen;
        const n = (kind === 'forest' ? 3 : 1) + Math.floor(a.progress * 3);
        for (let k = 0; k < n; k++) {
          const [px, py] = pt(5 + k);
          c.fillStyle = cols[Math.floor(h(44 + k) * cols.length)];
          c.beginPath();
          c.ellipse(px, py, tw * 0.035, tw * 0.018, h(46 + k) * 3, 0, Math.PI * 2);
          c.fill();
        }
      } else if (snowy && h(40) < 0.3) {
        const [px, py] = pt(5);
        this.dot(px, py, tw * 0.02, MEADOW.snowDot);
      }
    } else if (kind === 'field' && !snowy) {
      // 田垄：春天是一行行小苗，夏天是长高的庄稼，秋天是金黄的穗子或收割后的茬，冬天被雪盖住
      const rows = 4;
      for (let k = 1; k < rows; k++) {
        const f = k / rows;
        const x0 = x - hw * f;
        const y0 = y - hh + hh * f;
        const x1 = x + hw - hw * f;
        const y1 = y + hh * f;
        c.strokeStyle = shade(col, -0.16);
        c.lineWidth = lw;
        c.beginPath();
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
        c.stroke();

        const crop = a.season === 0 ? CROP.spring : a.season === 1 ? CROP.summer : a.season === 2 && a.progress < 0.5 ? CROP.ripe : CROP.stubble;
        const tall = a.season === 1 ? 0.12 : a.season === 2 && a.progress < 0.5 ? 0.1 : 0.05;
        c.strokeStyle = crop;
        c.lineWidth = Math.max(0.8, tw * (a.season === 1 ? 0.035 : 0.028));
        c.beginPath();
        for (let q = 1; q < 5; q++) {
          const px = x0 + ((x1 - x0) * q) / 5;
          const py = y0 + ((y1 - y0) * q) / 5;
          c.moveTo(px, py);
          c.lineTo(px, py - tw * tall);
        }
        c.stroke();
      }
      // 秋天收割后堆着草垛
      if (a.season === 2 && a.progress >= 0.5 && h(47) < 0.6) {
        const [px, py] = pt(6);
        this.shadow(px + tw * 0.02, py, tw * 0.08, tw * 0.03, 0.18);
        this.poly(CROP.hay, px - tw * 0.07, py, px, py - tw * 0.13, px + tw * 0.07, py);
        this.poly(CROP.hayShade, px, py - tw * 0.13, px + tw * 0.07, py, px, py + tw * 0.015);
      }
    } else if (kind === 'plaza' && !snowy) {
      // 石板
      c.strokeStyle = shade(col, -0.1);
      c.lineWidth = Math.max(0.5, tw * 0.015);
      c.beginPath();
      for (let k = 1; k < 3; k++) {
        const f = k / 3;
        c.moveTo(x - hw * f, y - hh + hh * f);
        c.lineTo(x + hw - hw * f, y + hh * f);
        c.moveTo(x + hw * f, y - hh + hh * f);
        c.lineTo(x - hw + hw * f, y + hh * f);
      }
      c.stroke();
    } else if (kind === 'sand') {
      for (let k = 0; k < 4; k++) {
        const [px, py] = pt(k);
        this.dot(px, py, tw * 0.015, shade(col, k % 2 ? -0.12 : 0.15));
      }
      if (h(48) < 0.35) {
        const [px, py] = pt(5);
        this.dot(px, py, tw * 0.03, GROUND.shell);
      }
    } else if (kind === 'mountain') {
      for (let k = 0; k < 3; k++) {
        const [px, py] = pt(k);
        this.dot(px, py, tw * 0.03, shade(col, -0.15));
      }
    }
  }

  /* ---------------- 海 ---------------- */

  private ocean = new Ocean();

  /** 浪线的切分只依赖海岸形状，逐帧只计算潮位。坐标以地块宽为单位。 */
  private surfRings = -1;
  private surf: number[][][] = [];

  private prepareSurf() {
    const m = this.map;
    if (this.surfRings === m.rings) return;
    this.surfRings = m.rings;
    this.surf = [[], [], []];
    for (const { i, j, edge } of m.all) {
      if (!edge) continue;
      const x = (i - j) / 2;
      const y = (i + j) / 4;
      const seg = (k: number, x0: number, y0: number, x1: number, y1: number, dx: number, dy: number) => {
        if (tileHash(i, j, 158 + k) < 0.15) return;
        const group = Math.floor(tileHash(i, j, 150 + k) * 3);
        const len = 0.35 + tileHash(i, j, 154 + k) * 0.55;
        const u = tileHash(i, j, 162 + k) * (1 - len);
        const sx = x + x0 + (x1 - x0) * u;
        const sy = y + y0 + (y1 - y0) * u;
        this.surf[group].push([sx, sy, sx + (x1 - x0) * len, sy + (y1 - y0) * len, dx, dy]);
      };
      if (!m.at(i, j + 1)) seg(0, -0.5, 0.32, 0, 0.57, -0.55, 0.7);
      if (!m.at(i + 1, j)) seg(1, 0, 0.57, 0.5, 0.32, 0.55, 0.7);
      if (!m.at(i - 1, j)) seg(2, -0.5, 0, 0, -0.25, -0.6, -0.65);
      if (!m.at(i, j - 1)) seg(3, 0, -0.25, 0.5, 0, 0.6, -0.65);
    }
  }

  protected drawSea() {
    const v = this.view;
    const c = this.ctx;
    const m = this.map;
    const { tw } = v;
    this.prepareSurf();
    const a = this.amb;
    const foam = 1 - 0.72 * this.day.night;
    // 远处的波纹
    c.strokeStyle = withAlpha(WHITE, foam * (a.weather === 'rain' ? 0.19 : 0.3));
    c.lineWidth = 1;
    c.beginPath();
    for (let k = 0; k < 40; k++) {
      const bx = tileHash(k, 0, 31) * v.w;
      const by = tileHash(k, 1, 31) * v.h;
      const len = 8 + hash('wl' + k) * 14;
      const off = Math.sin(this.t * 0.6 + k) * 6;
      c.moveTo(bx + off, by);
      c.quadraticCurveTo(bx + off + len / 2, by - 3, bx + off + len, by);
    }
    c.stroke();
    // 拍岸的浪花：沿着露出的海岸线，一涨一落。每条边只取其中一段，分三组错开节奏，
    // 浪线断断续续，不再是一圈整齐的白边。
    c.lineCap = 'round';
    c.lineWidth = Math.max(1, tw * 0.035);
    for (let group = 0; group < 3; group++) {
      for (const pass of [0, 1]) {
        const ph = this.t * 0.9 + pass * Math.PI + group * 2.1;
        const out = (0.5 + 0.5 * Math.sin(ph)) * tw * 0.09 + tw * 0.03;
        c.strokeStyle = withAlpha(WHITE, foam * (0.4 + 0.44 * (0.5 - 0.5 * Math.sin(ph))));
        c.beginPath();
        for (const [x0, y0, x1, y1, dx, dy] of this.surf[group]) {
          const ox = v.ox + out * dx;
          const oy = v.oy + out * dy;
          c.moveTo(ox + x0 * tw, oy + y0 * tw);
          c.lineTo(ox + x1 * tw, oy + y1 * tw);
        }
        c.stroke();
      }
    }
    // 晴天白日的波光
    if (a.weather === 'clear' && this.day.night < 0.3) {
      c.fillStyle = WHITE;
      for (let k = 0; k < 34; k++) {
        const x = tileHash(k, 0, 32) * v.w;
        const y = tileHash(k, 1, 32) * v.h;
        const tw2 = Math.sin(this.t * (1.5 + hash('gs' + k) * 2) + k * 2.1);
        if (tw2 < 0.55 || !this.onSea(x, y)) continue;
        const r = (tw2 - 0.55) * 5 * (1 - this.day.night);
        c.globalAlpha = 0.8;
        c.fillRect(x - r, y - 0.5, r * 2, 1);
        c.fillRect(x - 0.5, y - r * 0.6, 1, r * 1.2);
      }
      c.globalAlpha = 1;
    }
    this.ocean.draw(c, v, m, this.day.warm, this.day.night, luma(this.theme.label) < 150, a.weather !== 'clear');
  }

  /* ---------------- 物件 ---------------- */

  /** 树冠的屏幕轮廓：松树每层一个三角，阔叶树每团叶子一个八边形，与 drawTree 用同一份分层和叶团；落叶后只剩枝条，不算遮挡 */
  protected treeOutline(x: number, y: number, s: number, kind: 'pine' | 'round', seed: number): [number, number][][] {
    const a = this.amb;
    if (kind === 'pine') {
      return pineTiers(seed).map(([b, top, w]): [number, number][] => [
        [x - s * w, y - s * b],
        [x, y - s * top],
        [x + s * w, y - s * b],
      ]);
    }
    if (a.season === 3 || (a.season === 2 && a.progress > 0.85)) return [];
    const thin = a.season === 2 ? 1 - a.progress * 0.25 : 1;
    const ty = y - s * 0.66;
    return roundLobes(seed).map(([dx, dy, r]) => {
      const cx = x + dx * s;
      const cy = ty + dy * s;
      const rr = r * s * thin;
      return Array.from({ length: 8 }, (_, k): [number, number] => [cx + Math.cos((k / 8) * Math.PI * 2) * rr, cy + Math.sin((k / 8) * Math.PI * 2) * rr]);
    });
  }

  /** 山的屏幕轮廓：与点击判定用的三角形外框一致 */
  protected mountainOutline(x: number, y: number, t: Tile, tw: number): [number, number][] {
    const s = tw * (0.75 + t.v * 0.55);
    return [
      [x - tw * 0.48, y + tw * 0.05],
      [x + tw * 0.08 * (t.v - 0.5), y - s],
      [x + tw * 0.48, y + tw * 0.05],
      [x, y + tw * 0.12],
    ];
  }

  protected drawTree(x: number, y: number, s: number, kind: 'pine' | 'round', seed: number) {
    const c = this.ctx;
    const a = this.amb;
    const se = a.season;
    const wind = (a.weather === 'rain' ? 1.6 : 1) * (0.6 + 0.4 * Math.sin(this.t * 0.4));
    const sway = Math.sin(this.t * 1.4 + seed * 9) * s * 0.025 * wind;
    this.shadow(x + s * 0.06, y, s * 0.34, s * 0.13, 0.16);
    c.fillStyle = TREE.trunk;
    c.beginPath();
    c.moveTo(x - s * 0.055, y);
    c.lineTo(x + s * 0.055, y);
    c.lineTo(x + s * 0.035 + sway * 0.4, y - s * 0.4);
    c.lineTo(x - s * 0.035 + sway * 0.4, y - s * 0.4);
    c.fill();
    if (kind === 'pine') {
      // 三层松枝：左侧受光、右侧背光，冬天每层顶上压着雪
      const col = mix(TREE.pine[se], BOARD.springGrass, Math.floor(seed % 1 * 5) * 0.07);
      const tiers = pineTiers(seed);
      for (let k = 0; k < tiers.length; k++) {
        const [b, top, w] = tiers[k];
        const ox = sway * (0.5 + k * 0.4);
        const bx = x + ox * 0.6;
        this.poly(shade(col, (k - 1) * 0.09), x + ox, y - s * top, bx - s * w, y - s * b, bx, y - s * (b - 0.06));
        this.poly(shade(col, -0.29), x + ox, y - s * top, bx + s * w, y - s * b, bx, y - s * (b - 0.06));
        if (a.cover > 0.2) {
          const f = 0.45;
          this.poly(SNOW, x + ox, y - s * top, bx - s * w * f, y - s * (top - (top - b) * f), bx + s * w * f * 0.6, y - s * (top - (top - b) * f * 0.8));
        }
      }
      // 圣诞：松树上挂彩灯
      if (a.fest.has('christmas') && seed % 1 < 0.6) {
        const cols = FESTIVE.bulbs;
        for (let k = 0; k < 6; k++) {
          const ly = y - s * (0.3 + k * 0.14);
          const lx = x + sway + (k % 2 ? 1 : -1) * s * (0.24 - k * 0.03);
          const on = Math.sin(this.t * 3 + k + seed * 7) > -0.3;
          this.dot(lx, ly, Math.max(0.8, s * 0.035), on ? cols[k % cols.length] : FESTIVE.bulbOff);
          if (on && this.lit) this.lights.push([lx, ly, s * 0.18, k % cols.length === 1 ? GLOW.warm : GLOW.festive]);
        }
      }
      return;
    }
    // 阔叶树
    const cherry = se === 0 && seed % 1 < 0.35;
    const tx = x + sway;
    const ty = y - s * 0.66;
    if (se === 3 || (se === 2 && a.progress > 0.85)) {
      // 光秃的枝条
      c.strokeStyle = TREE.trunk;
      c.lineWidth = Math.max(0.7, s * 0.04);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(x, y - s * 0.38);
      c.lineTo(tx, y - s * 0.95);
      for (const [dx, dy, ex, ey] of [
        [0, 0.5, -0.24, 0.82],
        [0, 0.55, 0.26, 0.86],
        [0, 0.72, -0.14, 0.98],
        [0, 0.75, 0.16, 1.02],
      ]) {
        c.moveTo(x + (tx - x) * ((dy - 0.38) / 0.57) + dx, y - s * dy);
        c.lineTo(tx + s * ex, y - s * ey);
      }
      c.stroke();
      if (a.cover > 0.3) {
        c.strokeStyle = SNOW;
        c.lineWidth = Math.max(0.6, s * 0.03);
        c.beginPath();
        c.moveTo(tx - s * 0.22, y - s * 0.84);
        c.lineTo(tx - s * 0.08, y - s * 0.78);
        c.moveTo(tx + s * 0.1, y - s * 0.82);
        c.lineTo(tx + s * 0.24, y - s * 0.88);
        c.stroke();
      }
      if (se === 2) {
        // 最后几片叶子
        this.dot(tx - s * 0.2, y - s * 0.84, s * 0.05, TREE.lastLeaves[0]);
        this.dot(tx + s * 0.14, y - s * 0.96, s * 0.045, TREE.lastLeaves[1]);
      }
      return;
    }
    let col: string;
    if (cherry) col = a.progress < 0.55 ? TREE.cherryBloom : TREE.cherryLeaf;
    else if (se === 0) col = TREE.round[0];
    else if (se === 1) col = TREE.round[1];
    else {
      const autumn = TREE.autumn;
      col = mix(TREE.autumnBase, autumn[Math.floor((seed * 7.3) % 1 * autumn.length)], clamp(a.progress * 1.6, 0.25, 1));
    }
    // 三四团叶子叠出树冠：暗底、中间、受光的高光
    if (!cherry && se !== 2) col = mix(col, BOARD.springGrass, Math.floor(seed % 1 * 5) * 0.09);
    const thin = se === 2 ? 1 - a.progress * 0.25 : 1;
    const lobes = roundLobes(seed);
    for (const [dx, dy, r] of lobes) this.dot(tx + dx * s, ty + dy * s, r * s * thin, shade(col, -0.31));
    for (const [dx, dy, r] of lobes) this.dot(tx + dx * s - s * 0.03, ty + dy * s - s * 0.04, r * s * 0.82 * thin, col);
    this.dot(tx - s * 0.1, ty - s * 0.16, s * 0.12 * thin, shade(col, 0.31));
    if (cherry && a.progress < 0.55) {
      for (let k = 0; k < 5; k++) this.dot(tx + (((seed * 13 + k * 0.37) % 1) - 0.5) * s * 0.5, ty + (((seed * 29 + k * 0.53) % 1) - 0.5) * s * 0.4, s * 0.035, TREE.petal);
    } else if (se === 1 && (seed * 11) % 1 < 0.3) {
      // 夏天的果子
      for (let k = 0; k < 3; k++) this.dot(tx + (k - 1) * s * 0.14, ty + s * (0.05 + (k % 2) * 0.08), s * 0.035, TREE.fruit);
    }
  }

  /** 在等距面上画平行四边形：左墙面沿 (+1,+0.5) 方向，右墙面沿 (+1,-0.5) */

  /**
   * 山：每块山地是一组高矮宽窄不同的岩块，主峰在后，矮岩在前。
   * 主峰高度沿用原来的 0.75–1.3 倍地块宽，山顶落在点击判定与遮挡轮廓的同一高度上。
   */
  protected drawMountain(x: number, y: number, t: Tile, tw: number) {
    const a = this.amb;
    const s = tw * (0.75 + t.v * 0.55);
    const h = (k: number) => tileHash(t.i, t.j, 170 + k);
    const snow = clamp([0.3, 0.16, 0.24, 0.42][a.season] + a.cover * 0.35, 0, 0.85);
    // [横向偏移（地块宽）, 底边下移（地块宽）, 半宽（地块宽）, 高（主峰高）]
    // 主峰的岩脊最高点在 drawRockMass 里是 0.94–1.0 倍块高，取 1，让画出来的山顶落在点击判定的 s 上
    const blocks: [number, number, number, number][] = [[(h(0) - 0.5) * 0.1, 0, 0.36 + h(1) * 0.1, 1]];
    if (h(5) < 0.45) blocks.push([h(2) < 0.5 ? -0.26 : 0.26, 0.07, 0.18 + h(3) * 0.08, 0.32 + h(4) * 0.2]);
    for (let k = 0; k < blocks.length; k++) {
      const [dx, dy, w, hk] = blocks[k];
      this.drawRockMass(x + dx * tw, y + dy * tw, w * tw, s * hk, h(10 + k), hk > 0.6 ? snow : snow * 0.4);
    }
  }

  /** 一块岩体：宽底、斜削的平顶、左侧受光右侧背光，山脚一圈草坡 */
  protected drawRockMass(bx: number, by: number, w: number, h: number, r: number, snow: number) {
    const c = this.ctx;
    const a = this.amb;
    const green = a.season === 1 ? 0.3 : a.season === 0 ? 0.2 : a.season === 2 ? 0.08 : 0;
    const BL: [number, number] = [bx - w, by];
    const BR: [number, number] = [bx + w, by];
    const BM: [number, number] = [bx + w * 0.1, by + w * 0.3];
    const SL: [number, number] = [bx - w * 0.86, by - h * (0.5 + r * 0.15)];
    const SR: [number, number] = [bx + w * 0.82, by - h * (0.4 + (1 - r) * 0.15)];
    // 顶部：一条斜削的岩脊，左高右低或反之
    const TL: [number, number] = [bx - w * (0.45 - r * 0.2), by - h * (0.9 + r * 0.1)];
    const TR: [number, number] = [bx + w * (0.25 + r * 0.15), by - h * (1 - r * 0.12)];
    const RM: [number, number] = [bx + w * 0.02, by - h * 0.78];
    this.shadow(bx + w * 0.2, by + w * 0.14, w * 1.15, w * 0.42, 0.14);
    const lit = ROCK.massLit;
    const dark = ROCK.massShade;
    this.poly(lit, BL[0], BL[1], SL[0], SL[1], TL[0], TL[1], RM[0], RM[1], BM[0], BM[1]);
    this.poly(dark, RM[0], RM[1], TR[0], TR[1], SR[0], SR[1], BR[0], BR[1], BM[0], BM[1]);
    // 顶面最亮
    this.poly(snow > 0.2 ? SNOW : shade(lit, 0.16), TL[0], TL[1], TR[0], TR[1], RM[0], RM[1]);
    // 受光面上一块略亮的岩面
    this.poly(shade(lit, 0.07), SL[0], SL[1], TL[0], TL[1], RM[0], RM[1], bx - w * 0.4, by - h * 0.35);
    // 山脚的草坡（冬天被雪盖住）
    const foot = a.cover > 0.3 ? SNOW : mix(ROCK.footBare, ROCK.footGreen, green);
    const fy = h * 0.18;
    this.poly(foot, BL[0], BL[1], BL[0] + w * 0.12, BL[1] - fy, BM[0], BM[1] - fy * 0.7, BM[0], BM[1]);
    this.poly(shade(foot, -0.14), BM[0], BM[1], BM[0], BM[1] - fy * 0.7, BR[0] - w * 0.12, BR[1] - fy * 0.6, BR[0], BR[1]);
    // 横向的岩层缝，几道短线
    c.strokeStyle = withAlpha(ROCK.seam, 0.28);
    c.lineWidth = Math.max(0.6, w * 0.035);
    c.beginPath();
    c.moveTo(bx - w * 0.7, by - h * 0.42);
    c.lineTo(bx - w * 0.25, by - h * 0.36);
    c.moveTo(bx + w * 0.25, by - h * 0.55);
    c.lineTo(bx + w * 0.6, by - h * 0.32);
    c.moveTo(bx - w * 0.35, by - h * 0.66);
    c.lineTo(bx - w * 0.05, by - h * 0.6);
    c.stroke();
    if (snow > 0.2) {
      // 雪从岩脊顺两面往下挂一截，锯齿收边
      const k = clamp(snow, 0, 0.8);
      const down = (q: [number, number], f: number): [number, number] => [q[0], q[1] + (by - q[1]) * f];
      const l = down(TL, k * 0.4);
      const m = down(RM, k * 0.3);
      const rr = down(TR, k * 0.35);
      this.poly(SNOW, TL[0], TL[1], RM[0], RM[1], m[0], m[1], (l[0] + m[0]) / 2, (l[1] + m[1]) / 2 - h * 0.05, l[0], l[1]);
      this.poly(ROCK.snowShade, RM[0], RM[1], TR[0], TR[1], rr[0], rr[1], (rr[0] + m[0]) / 2, (rr[1] + m[1]) / 2 - h * 0.05, m[0], m[1]);
    }
  }

  protected drawDragonBoat(back: boolean) {
    const m = this.map;
    const C = (m.N - 1) / 2;
    const R = m.radius + 2.6;
    const ang = this.t * 0.05;
    const i = C + Math.cos(ang) * R;
    const j = C + Math.sin(ang) * R;
    if (i + j < 2 * C !== back) return;
    const [x, y] = this.iso(i, j);
    const { tw } = this.view;
    const c = this.ctx;
    const s = tw * 0.9;
    const dir = Math.cos(ang) - Math.sin(ang) > 0 ? -1 : 1;
    c.strokeStyle = withAlpha(WHITE, 0.5);
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x - dir * s * 0.6, y + s * 0.08);
    c.lineTo(x - dir * s * 1.1, y + s * 0.02);
    c.stroke();
    this.poly(FESTIVE.boatHull, x - s * 0.55, y - s * 0.05, x + s * 0.55, y - s * 0.05, x + s * 0.45, y + s * 0.06, x - s * 0.45, y + s * 0.06);
    this.poly(FESTIVE.boatTrim, x - s * 0.55, y - s * 0.05, x + s * 0.55, y - s * 0.05, x + s * 0.5, y - s * 0.01, x - s * 0.5, y - s * 0.01);
    // 龙头与龙尾
    const hx0 = x + dir * s * 0.55;
    this.poly(FESTIVE.dragon, hx0, y - s * 0.05, hx0 + dir * s * 0.12, y - s * 0.2, hx0 + dir * s * 0.2, y - s * 0.16, hx0 + dir * s * 0.06, y - s * 0.02);
    this.dot(hx0 + dir * s * 0.13, y - s * 0.18, s * 0.015, FESTIVE.dragonEye);
    this.poly(FESTIVE.dragon, x - dir * s * 0.55, y - s * 0.05, x - dir * s * 0.66, y - s * 0.22, x - dir * s * 0.5, y - s * 0.06);
    // 划手
    for (let k = 0; k < 6; k++) {
      const px = x + (k - 2.5) * s * 0.15;
      const row = Math.sin(this.t * 6 + k * 0.3);
      this.dot(px, y - s * 0.1, s * 0.035, FESTIVE.rowers[k % 3]);
      this.dot(px, y - s * 0.16, s * 0.025, FESTIVE.rowerSkin);
      c.strokeStyle = FESTIVE.oar;
      c.beginPath();
      c.moveTo(px, y - s * 0.08);
      c.lineTo(px - dir * row * s * 0.06, y + s * 0.08);
      c.stroke();
    }
  }

  /** 被点中的景物：一圈呼吸的高亮 */
}
