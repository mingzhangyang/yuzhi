import type { AgendaView, Scene, VillageView } from '../model';
import type { Tile } from '../../map';
import { PROP_LAMPS, propBox, type PlacedProp } from '../props-layout';
import { BOARD, AGENDA, BOAT, BOTTLE, CHORES_YARD, CLOCK, decayFlag, FESTIVE, GLASS, GLOW, GRANARY, HOUSE, LAMP, LANDMARK, LIBRARY, LIGHTHOUSE, PLASTER, SNOW, SNOW_SHADE, STONE, WALL, WEEDS, WELL, WHITE, WINDMILL, withAlpha, WOOD } from '../palette';
import { HOUSE_SCALE, type HouseVariant } from '../style';
import { clamp, hash, mix, shade } from '../utils';
import { granaryEmpty, granarySacks, type WallMaterial } from '../visual-state';
import { IslandTerrainPainter } from './terrain';

/** 一户房子的样子：墙色与材质、封窗、节日装饰、夜里点灯、炊烟、样式、塌顶 */
export interface HouseLook {
  wall?: string;
  /** 墙面材质（B4）：白灰、木板、石砌；只影响放大后的纹理，墙色由 wall 给出 */
  material?: WallMaterial;
  boarded?: boolean;
  /** 节日装饰（对联、灯笼、花环） */
  deco?: boolean;
  /** 夜里这一户亮不亮灯 */
  lamp?: boolean;
  /** 冒不冒炊烟（还要看天冷、阴雨或傍晚） */
  smoke?: boolean;
  variant?: HouseVariant;
  /** 搬离的村子里塌了顶的那一户（B1）：没有屋顶，只剩断墙、一角残顶和几根椽子 */
  collapsed?: boolean;
}

/** 村旗的尺寸（地块宽的倍数）：杆高是它的一半 */
export const VILLAGE_FLAG = 0.72;

/**
 * 屏幕上小于这个尺寸（CSS 像素）的房子不画瓦垄、墙面纹理。默认缩放下（桌面房子约 22px、手机约 9px）
 * 这些细线只会变成噪点，却要给每户多光栅化几十段抗锯齿线；放大以后屏幕上房子少了，再画出来。
 */
export const FINE_DETAIL = 26;

/** 粮仓的尺寸（地块宽的倍数）：仓身半宽 wi × 半深 wj，墙高 H，屋脊再高 rh。绘制和轮廓共用 */
export const BARN = { wi: 0.2, wj: 0.27, H: 0.34, rh: 0.25, eave: 0.05 } as const;

/** 门口麻袋的摆法 [pi, 第几层]：先在长墙前摆三袋，再往上码两袋，由后往前画 */
const GRANARY_SACK_SLOTS: readonly [number, number][] = [
  [-0.11, 0],
  [0.03, 0],
  [0.17, 0],
  [-0.04, 1],
  [0.1, 1],
];

type BarnPoint = [number, number];

/** Broad historical click target; never use this envelope as walker occlusion. */
export function granaryHitOutline(x: number, y: number, tw: number): BarnPoint[] {
  const P = (pi: number, pj: number, z: number): BarnPoint =>
    [x + ((pi - pj) * tw) / 2, y + ((pi + pj) * tw) / 4 - z];
  const { wi, wj, eave: o } = BARN;
  const H = tw * BARN.H, rh = tw * BARN.rh;
  return [
    P(-wi - 0.02, wj + 0.2, 0),
    P(wi + 0.02, wj + 0.2, 0),
    P(wi + 0.17, 0.16, 0),
    P(wi + 0.17, -wj, 0),
    P(wi + o, -wj - o, H),
    P(wi + o, 0, H + rh),
    P(-wi - o, 0, H + rh),
    P(-wi - o, wj + o, H),
  ];
}

/**
 * Opaque barn silhouettes come from the faces actually drawn in drawGranary().
 * The historical click envelope remains separate: a stocked barn must not hide
 * a walker beside the CLOSED door where open-door leaves would have extended.
 */
export function granaryOcclusionOutlines(x: number, y: number, tw: number, ratio: number, busy = false): BarnPoint[][] {
  const P = (pi: number, pj: number, z: number): BarnPoint =>
    [x + ((pi - pj) * tw) / 2, y + ((pi + pj) * tw) / 4 - z];
  const { wi, wj, eave: o } = BARN;
  const H = tw * BARN.H, rh = tw * BARN.rh, fb = tw * 0.05;
  const roofLow = H - tw * 0.02;
  const e1 = P(-wi - o, wj + o, roofLow), e2 = P(wi + o, wj + o, roofLow);
  const b1 = P(-wi - o, -wj - o, roofLow), b2 = P(wi + o, -wj - o, roofLow);
  const k1 = P(-wi - o, 0, H + rh), k2 = P(wi + o, 0, H + rh);
  const outlines: BarnPoint[][] = [
    // The two painted stone/plank faces and the three roof/gable faces.
    [P(-wi, wj, 0), P(wi, wj, 0), P(wi, wj, H), P(-wi, wj, H)],
    [P(wi, wj, 0), P(wi, -wj, 0), P(wi, -wj, H), P(wi, wj, H)],
    [b1, b2, k2, k1],
    [e1, e2, k2, k1],
    [P(wi, wj, H), P(wi, -wj, H), P(wi, 0, H + rh * 0.94)],
    [e1, e2, [e2[0], e2[1] + tw * 0.03], [e1[0], e1[1] + tw * 0.03]],
  ];
  if (granaryEmpty(ratio)) {
    const dj = 0.12, zt = H * 0.84;
    // These two leaves are drawn only when the doors are open.
    outlines.push(
      [P(wi, -dj, fb), P(wi + 0.17, -dj - 0.04, fb), P(wi + 0.17, -dj - 0.04, zt), P(wi, -dj, zt)],
      [P(wi, dj, fb), P(wi + 0.17, dj + 0.04, fb), P(wi + 0.17, dj + 0.04, zt), P(wi, dj, zt)],
    );
  }
  // Sacks are only drawn when stocked. Use the same positions and sizes as drawGranary().
  const sack = (sx: number, sy: number, u: number): BarnPoint[] => [
    [sx - u * 0.95, sy], [sx + u * 0.95, sy],
    [sx + u * 1.15, sy - u * 0.6], [sx + u * 0.55, sy - u * 1.5],
    [sx - u * 0.55, sy - u * 1.5], [sx - u * 1.15, sy - u * 0.6],
  ];
  const u = tw * 0.06;
  for (const [pi, row] of GRANARY_SACK_SLOTS.slice(0, granarySacks(ratio))) {
    const [sx, sy] = P(pi, wj + 0.12, row * u * 1.1);
    outlines.push(sack(sx, sy, u));
  }
  if (busy) {
    const z = H + rh * 0.72;
    const [hx, hy] = P(wi, 0, z), [ex, ey] = P(wi + 0.17, 0, z);
    const width = Math.max(0.8, tw * 0.02);
    const dx = ex - hx, dy = ey - hy, len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * width / 2, ny = (dx / len) * width / 2;
    outlines.push([[hx + nx, hy + ny], [ex + nx, ey + ny],
      [ex - nx, ey - ny], [hx - nx, hy - ny]]);
    // Narrow hoist rope and hanging sack; 0.012 tw margin accommodates bobbing.
    const ropeX = ex - tw * 0.01, sy = ey + tw * 0.2;
    outlines.push([
      [ropeX - tw * 0.009, ey], [ropeX + tw * 0.009, ey],
      [ropeX + tw * 0.009, ey + tw * 0.15], [ropeX - tw * 0.009, ey + tw * 0.15],
    ]);
    outlines.push(sack(ropeX, sy + tw * 0.012, tw * 0.045));
    outlines.push(sack(ropeX, sy - tw * 0.012, tw * 0.045));
  }
  return outlines;
}


interface HouseAnchors {
  chimneyX: number;
  chimneyY: number;
  windowX: number;
  windowY: number;
  upperX: number;
  upperY: number;
  height: number;
  doorX: number;
  doorY: number;
  doorWidth: number;
  doorHeight: number;
}

/** Buildings and tangible island props. */
export abstract class IslandStructurePainter extends IslandTerrainPainter {
  protected facePoly(fill: string, x0: number, y0: number, w: number, h: number, slope: number) {
    this.poly(fill, x0, y0, x0 + w, y0 + w * slope, x0 + w, y0 + w * slope - h, x0, y0 - h);
  }

  // 只缓存屋身，每户仍在原来的深度入队。炊烟、灯笼、窗灯和阴影逐帧绘制。
  private houses = new Map<string, { canvas: HTMLCanvasElement; anchors: HouseAnchors }>();
  private houseScale = '';

  protected drawHouse(x: number, y: number, s: number, roof: string, look: HouseLook = {}) {
    const { wall = PLASTER.wall, material = 'plaster', boarded = false, deco = true, lamp = true, smoke = deco, variant = 0, collapsed = false } = look;
    if (collapsed) {
      this.drawCollapsedHouse(x, y, s, roof, wall, material);
      return;
    }
    const c = this.ctx;
    const a = this.amb;
    const dpr = this.view.dpr;
    const lit = this.lit && !boarded && lamp;
    this.shadow(x + s * 0.12, y + s * 0.1125, s * 0.66, s * 0.27);
    const scale = [this.view.tw, dpr, a.cover, this.day.warm].join('|');
    if (this.houseScale !== scale) {
      this.houses.clear();
      this.houseScale = scale;
    }
    // 生长动画和超大近景直接画，避免不断分配大画布。
    const cacheable = s === this.view.tw * HOUSE_SCALE && s * dpr <= 100;
    const key = [roof, wall, material, variant, boarded, lit].join('|');
    let sprite = cacheable ? this.houses.get(key) : undefined;
    if (!sprite && cacheable) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(2 * s * dpr) + 4;
      canvas.height = Math.ceil(2.1 * s * dpr) + 4;
      this.ctx = canvas.getContext('2d')!;
      try {
        this.ctx.setTransform(dpr, 0, 0, dpr, s * dpr + 2, 1.6 * s * dpr + 2);
        const anchors = this.houseBody(0, 0, s, roof, wall, material, boarded, lit, variant);
        sprite = { canvas, anchors };
        if (this.houses.size >= 80) this.houses.delete(this.houses.keys().next().value!);
        this.houses.set(key, sprite);
      } finally {
        this.ctx = c;
      }
    }
    if (sprite) {
      const img = sprite.canvas;
      c.drawImage(img, x - s - 2 / dpr, y - 1.6 * s - 2 / dpr, img.width / dpr, img.height / dpr);
    }
    const anchor = sprite?.anchors ?? this.houseBody(x, y, s, roof, wall, material, boarded, lit, variant);
    const cx = x + anchor.chimneyX;
    const cy = y + anchor.chimneyY;
    const cw = s * 0.07;
    // 炊烟：冷天、阴雨天和傍晚
    if (!boarded && smoke && (a.season === 3 || a.weather !== 'clear' || this.day.warm > 0.4 || this.lit)) {
      for (let k = 0; k < 3; k++) {
        const ph = (this.t * 0.35 + k / 3 + (x * 0.013) % 1) % 1;
        const r = s * (0.05 + ph * 0.1);
        c.fillStyle = withAlpha(HOUSE.smoke, 0.55 * (1 - ph));
        c.beginPath();
        c.arc(cx + cw * 0.3 + Math.sin(ph * 5 + k) * s * 0.06 + ph * s * 0.12, cy - s * 0.24 - ph * s * 0.6, r, 0, Math.PI * 2);
        c.fill();
      }
    }
    if (deco && !boarded && a.fest.size) {
      this.houseFestival(x, y, s, s / 4, anchor.height, x + anchor.doorX, y + anchor.doorY, anchor.doorWidth, anchor.doorHeight);
    }
    if (lit) {
      this.lights.push([x + anchor.windowX, y + anchor.windowY, s * 0.55, GLOW.warm]);
      if (variant === 2) this.lights.push([x + anchor.upperX, y + anchor.upperY, s * 0.45, GLOW.warm]);
    }
  }

  private houseBody(x: number, y: number, s: number, roof: string, wall: string, material: WallMaterial,
    boarded: boolean, lit: boolean, variant: HouseVariant): HouseAnchors {
    const c = this.ctx;
    const a = this.amb;
    const hw = s / 2;
    const hh = s / 4;
    const fine = s >= FINE_DETAIL;
    // 门窗按一层的高度排布；两层的房子墙更高，楼上再开一扇窗
    const H0 = s * 0.5;
    const H = variant === 2 ? s * 0.8 : H0;
    // 房子局部的等距坐标：pi、pj ∈ [-0.5, 0.5] 是主屋的地面，z 向上
    const P = (pi: number, pj: number, z: number): [number, number] => [x + ((pi - pj) * s) / 2, y + ((pi + pj) * s) / 4 - z];
    if (variant === 3) this.drawLeanTo(P, s, H0, roof, wall);
    // 墙
    const sun = mix(wall, BOARD.lamp, 0.09 + 0.36 * this.day.warm);
    this.poly(sun, x - hw, y, x, y + hh, x, y + hh - H, x - hw, y - H);
    this.poly(mix(wall, BOARD.seaDeep, 0.27), x, y + hh, x + hw, y, x + hw, y - H, x, y + hh - H);
    // 檐下投影与屋角反光都在原墙面轮廓内。
    this.poly(withAlpha(WOOD.frame, 0.32), ...P(-0.5, 0.5, H), ...P(0.5, 0.5, H), ...P(0.5, 0.5, H - s * 0.13), ...P(-0.5, 0.5, H - s * 0.09));
    this.poly(withAlpha(BOARD.seaDeep, 0.35), ...P(0.5, 0.5, H), ...P(0.5, -0.5, H), ...P(0.5, -0.5, H - s * 0.1), ...P(0.5, 0.5, H - s * 0.13));
    // 石基
    const fb = H * 0.14;
    if (fine) this.wallTexture(x, y, s, fb, H, material);
    this.poly(STONE.footing, x - hw, y, x, y + hh, x, y + hh - fb, x - hw, y - fb);
    this.poly(STONE.footingShade, x, y + hh, x + hw, y, x + hw, y - fb, x, y + hh - fb);
    // 墙角的木柱
    c.strokeStyle = shade(wall, -0.32);
    c.lineWidth = Math.max(0.5, s * 0.025);
    c.beginPath();
    c.moveTo(x, y + hh - fb);
    c.lineTo(x, y + hh - H);
    c.stroke();
    // 窗（左墙）
    const ww = hw * 0.34;
    const wh = H0 * 0.32;
    const wx = x - hw * 0.7;
    const wy = y + hh * 0.3 - H0 * 0.36;
    this.facePoly(WOOD.frame, wx - s * 0.02, wy + s * 0.02, ww + s * 0.04, wh + s * 0.04, 0.5);
    this.facePoly(boarded ? GLASS.boarded : lit ? GLASS.lit : GLASS.day, wx, wy, ww, wh, 0.5);
    if (!boarded) {
      c.strokeStyle = WOOD.frame;
      c.lineWidth = Math.max(0.5, s * 0.02);
      c.beginPath();
      c.moveTo(wx + ww / 2, wy + (ww / 2) * 0.5);
      c.lineTo(wx + ww / 2, wy + (ww / 2) * 0.5 - wh);
      c.moveTo(wx, wy - wh / 2);
      c.lineTo(wx + ww, wy + ww * 0.5 - wh / 2);
      c.stroke();
    } else {
      c.strokeStyle = GLASS.boards;
      c.lineWidth = Math.max(0.6, s * 0.03);
      c.beginPath();
      c.moveTo(wx, wy - wh);
      c.lineTo(wx + ww, wy + ww * 0.5);
      c.moveTo(wx, wy);
      c.lineTo(wx + ww, wy + ww * 0.5 - wh);
      c.stroke();
    }
    // 门（右墙）
    const dx0 = x + hw * 0.3;
    const dy0 = y + hh - hh * 0.3;
    const dw = hw * 0.3;
    const dh = H0 * 0.6;
    this.facePoly(HOUSE.doorFrame, dx0, dy0, dw, dh, -0.5);
    this.facePoly(HOUSE.doorPanel, dx0 + dw * 0.12, dy0 - dw * 0.06, dw * 0.76, dh * 0.9, -0.5);
    this.dot(dx0 + dw * 0.7, dy0 - dw * 0.35 - dh * 0.45, Math.max(0.5, s * 0.018), HOUSE.knob);
    if (variant === 2) {
      // 楼上：左墙一扇窗、右墙一扇小窗，中间一道腰檐
      const uy = wy - H0 * 0.52;
      this.facePoly(WOOD.frame, wx + ww * 0.8 - s * 0.02, uy + ww * 0.4 + s * 0.02, ww + s * 0.04, wh + s * 0.04, 0.5);
      this.facePoly(boarded ? GLASS.boarded : lit ? GLASS.lit : GLASS.day, wx + ww * 0.8, uy + ww * 0.4, ww, wh, 0.5);
      this.facePoly(shade(wall, -0.3), x + hw * 0.4, y + hh * 0.6 - H0 * 1.0, ww * 0.8, wh * 0.9, -0.5);
      const [b0x, b0y] = P(-0.5, 0.5, H0 * 1.02);
      const [b1x, b1y] = P(0.5, 0.5, H0 * 1.02);
      const [b2x, b2y] = P(0.5, -0.5, H0 * 1.02);
      c.strokeStyle = shade(roof, -0.2);
      c.lineWidth = Math.max(0.8, s * 0.035);
      c.beginPath();
      c.moveTo(b0x, b0y);
      c.lineTo(b1x, b1y);
      c.lineTo(b2x, b2y);
      c.stroke();
    }
    let cx: number;
    let cy: number;
    const cw = s * 0.07;
    if (variant === 1) {
      [cx, cy] = this.drawGableRoof(P, s, H, roof, wall);
    } else {
    // 屋顶：四坡顶，出檐，瓦线，屋脊高光
    const ay = y - H - s * 0.42;
    const L: [number, number] = [x - hw * 1.14, y - H + hh * 0.04];
    const F: [number, number] = [x, y + hh - H + hh * 0.24];
    const R: [number, number] = [x + hw * 1.14, y - H + hh * 0.04];
    const dark = shade(roof, -0.22);
    this.poly(shade(roof, -0.35), L[0], L[1], F[0], F[1] + s * 0.035, R[0], R[1], F[0], F[1]);
    this.poly(mix(roof, BOARD.lamp, 0.1 + 0.24 * this.day.warm), L[0], L[1], F[0], F[1], x, ay);
    this.poly(dark, F[0], F[1], R[0], R[1], x, ay);
    c.lineWidth = Math.max(0.5, s * 0.02);
    c.strokeStyle = shade(roof, -0.12);
    c.beginPath();
    for (const f of [0.33, 0.66]) {
      c.moveTo(L[0] + (x - L[0]) * f, L[1] + (ay - L[1]) * f);
      c.lineTo(F[0], F[1] + (ay - F[1]) * f);
    }
    c.stroke();
    c.strokeStyle = shade(roof, -0.34);
    c.beginPath();
    for (const f of [0.33, 0.66]) {
      c.moveTo(F[0], F[1] + (ay - F[1]) * f);
      c.lineTo(R[0] + (x - R[0]) * f, R[1] + (ay - R[1]) * f);
    }
    c.stroke();
    if (fine) this.roofTiles([L, F], [x, ay], roof, s);
    if (fine) this.roofTiles([F, R], [x, ay], shade(roof, -0.22), s);
    c.strokeStyle = shade(roof, 0.25);
    c.beginPath();
    c.moveTo(F[0], F[1]);
    c.lineTo(x, ay);
    c.stroke();
    // 烟囱
    cx = x + hw * 0.42;
    cy = ay + (R[1] - ay) * 0.42 + s * 0.05;
    this.poly(HOUSE.chimney, cx - cw, cy, cx, cy + cw * 0.5, cx, cy + cw * 0.5 - s * 0.2, cx - cw, cy - s * 0.2);
    this.poly(HOUSE.chimneyShade, cx, cy + cw * 0.5, cx + cw, cy, cx + cw, cy - s * 0.2, cx, cy + cw * 0.5 - s * 0.2);
    // 积雪
    if (a.cover > 0.15) {
      const f = 0.35 + 0.45 * a.cover;
      const lerp = (p: [number, number], k: number): [number, number] => [x + (p[0] - x) * k, ay + (p[1] - ay) * k];
      const [l1, l2] = lerp(L, f);
      const [f1, f2] = lerp(F, f);
      const [r1, r2] = lerp(R, f);
      this.poly(SNOW, x, ay - s * 0.015, l1, l2, f1, f2 + s * 0.02);
      this.poly(SNOW_SHADE, x, ay - s * 0.015, f1, f2 + s * 0.02, r1, r2);
      this.poly(SNOW, cx - cw, cy - s * 0.2, cx, cy + cw * 0.5 - s * 0.2, cx + cw, cy - s * 0.2, cx, cy - cw * 0.5 - s * 0.2);
    }
    }
    return {
      chimneyX: cx - x, chimneyY: cy - y,
      windowX: wx + ww / 2 - x, windowY: wy + ww * 0.25 - wh / 2 - y,
      upperX: wx + ww * 1.3 - x, upperY: wy - H0 * 0.52 + ww * 0.65 - wh / 2 - y,
      height: H, doorX: dx0 - x, doorY: dy0 - y, doorWidth: dw, doorHeight: dh,
    };
  }

  /** 双坡顶：屋脊平行于左墙，右墙上露出三角形的山墙。返回烟囱落点。 */
  protected drawGableRoof(P: (pi: number, pj: number, z: number) => [number, number], s: number, H: number, roof: string, wall: string): [number, number] {
    const c = this.ctx;
    const a = this.amb;
    const o = 0.08;
    const rh = s * 0.36;
    const d = s * 0.04;
    const e1 = P(-0.5 - o, 0.5 + o, H - d);
    const e2 = P(0.5 + o, 0.5 + o, H - d);
    const k1 = P(-0.5 - o, 0, H + rh);
    const k2 = P(0.5 + o, 0, H + rh);
    const b1 = P(-0.5 - o, -0.5 - o, H - d);
    const b2 = P(0.5 + o, -0.5 - o, H - d);
    const pts = (...q: [number, number][]) => q.flat();
    // 后坡（大半被挡住）、右侧山墙、前坡
    this.poly(shade(roof, -0.3), ...pts(b1, b2, k2, k1));
    const g0 = P(0.5, 0.5, H);
    const g1 = P(0.5, -0.5, H);
    const g2 = P(0.5, 0, H + rh * 0.92);
    this.poly(shade(wall, -0.2), ...pts(g0, g1, g2));
    // 山墙上一个小圆窗
    const [gx, gy] = P(0.5, 0, H + rh * 0.38);
    this.dot(gx, gy, s * 0.045, shade(wall, -0.45));
    this.poly(mix(roof, BOARD.lamp, 0.08 + 0.22 * this.day.warm), ...pts(e1, e2, k2, k1));
    // 檐口的厚度与山墙边的封檐板
    this.poly(shade(roof, -0.35), ...pts(e1, e2, [e2[0], e2[1] + s * 0.035], [e1[0], e1[1] + s * 0.035]));
    c.strokeStyle = shade(roof, -0.3);
    c.lineWidth = Math.max(0.8, s * 0.035);
    c.beginPath();
    c.moveTo(e2[0], e2[1]);
    c.lineTo(k2[0], k2[1]);
    c.lineTo(b2[0], b2[1]);
    c.stroke();
    // 瓦线平行于屋脊
    c.strokeStyle = shade(roof, -0.12);
    c.lineWidth = Math.max(0.5, s * 0.02);
    c.beginPath();
    for (const f of [0.33, 0.66]) {
      const l = [e1[0] + (k1[0] - e1[0]) * f, e1[1] + (k1[1] - e1[1]) * f];
      const r = [e2[0] + (k2[0] - e2[0]) * f, e2[1] + (k2[1] - e2[1]) * f];
      c.moveTo(l[0], l[1]);
      c.lineTo(r[0], r[1]);
    }
    c.stroke();
    if (s >= FINE_DETAIL) {
      // 瓦垄：顺着坡往下的一道道
      c.strokeStyle = withAlpha(shade(roof, -0.3), 0.4);
      c.lineWidth = Math.max(0.4, s * 0.012);
      c.beginPath();
      for (let k = 1; k < 7; k++) {
        const u = k / 7;
        c.moveTo(e1[0] + (e2[0] - e1[0]) * u, e1[1] + (e2[1] - e1[1]) * u);
        c.lineTo(k1[0] + (k2[0] - k1[0]) * u, k1[1] + (k2[1] - k1[1]) * u);
      }
      c.stroke();
    }
    c.strokeStyle = shade(roof, 0.25);
    c.beginPath();
    c.moveTo(k1[0], k1[1]);
    c.lineTo(k2[0], k2[1]);
    c.stroke();
    // 烟囱
    const [cx, cy] = P(-0.22, 0.2, H + rh * 0.62);
    const cw = s * 0.07;
    this.poly(HOUSE.chimney, cx - cw, cy, cx, cy + cw * 0.5, cx, cy + cw * 0.5 - s * 0.2, cx - cw, cy - s * 0.2);
    this.poly(HOUSE.chimneyShade, cx, cy + cw * 0.5, cx + cw, cy, cx + cw, cy - s * 0.2, cx, cy + cw * 0.5 - s * 0.2);
    if (a.cover > 0.15) {
      const f = 0.35 + 0.45 * a.cover;
      const l = [k1[0] + (e1[0] - k1[0]) * f, k1[1] + (e1[1] - k1[1]) * f] as [number, number];
      const r = [k2[0] + (e2[0] - k2[0]) * f, k2[1] + (e2[1] - k2[1]) * f] as [number, number];
      this.poly(SNOW, ...pts([k1[0], k1[1] - s * 0.015], [k2[0], k2[1] - s * 0.015], r, l));
      this.poly(SNOW, cx - cw, cy - s * 0.2, cx, cy + cw * 0.5 - s * 0.2, cx + cw, cy - s * 0.2, cx, cy - cw * 0.5 - s * 0.2);
    }
    return [cx, cy];
  }

  /** 披屋：贴在主屋左后方的一间矮屋，单坡顶朝外斜下。先画，主屋会压住它的一角。 */
  protected drawLeanTo(P: (pi: number, pj: number, z: number) => [number, number], s: number, H0: number, roof: string, wall: string) {
    const c = this.ctx;
    const a = this.amb;
    const i0 = -1.08;
    const i1 = -0.5;
    const j0 = -0.25;
    const j1 = 0.42;
    const zl = H0 * 0.6;
    const zh = H0 * 0.95;
    const pts = (...q: [number, number][]) => q.flat();
    // 朝前的一面墙
    this.poly(shade(wall, -0.04), ...pts(P(i0, j1, 0), P(i1, j1, 0), P(i1, j1, zh), P(i0, j1, zl)));
    this.poly(STONE.footing, ...pts(P(i0, j1, 0), P(i1, j1, 0), P(i1, j1, H0 * 0.07), P(i0, j1, H0 * 0.07)));
    // 一扇小门
    const [dx, dy] = P(-0.78, j1, 0);
    this.facePoly(HOUSE.leanToDoor, dx, dy, s * 0.1, H0 * 0.48, 0.5);
    // 单坡顶
    const o = 0.06;
    const r = a.cover > 0.3 ? SNOW : shade(roof, 0.05);
    this.poly(r, ...pts(P(i0 - o, j0 - o, zl - s * 0.02), P(i1, j0 - o, zh), P(i1, j1 + o, zh), P(i0 - o, j1 + o, zl - s * 0.02)));
    this.poly(shade(roof, -0.3), ...pts(P(i0 - o, j1 + o, zl - s * 0.02), P(i1, j1 + o, zh), [P(i1, j1 + o, zh)[0], P(i1, j1 + o, zh)[1] + s * 0.03], [P(i0 - o, j1 + o, zl - s * 0.02)[0], P(i0 - o, j1 + o, zl - s * 0.02)[1] + s * 0.03]));
    c.strokeStyle = shade(roof, -0.15);
    c.lineWidth = Math.max(0.5, s * 0.018);
    c.beginPath();
    for (const f of [0.33, 0.66]) {
      const [ax, ay] = P(i0 - o, j0 + (j1 - j0) * f, zl - s * 0.02);
      const [bx, by] = P(i1, j0 + (j1 - j0) * f, zh);
      c.moveTo(ax, ay);
      c.lineTo(bx, by);
    }
    c.stroke();
  }

  /**
   * 四坡顶一面的瓦垄：从檐口往屋顶尖收拢的几道线（eave 是这一面的檐口两端，apex 是顶点）。
   * 只在放大以后画，全景下不加噪点。
   */
  protected roofTiles(eave: [[number, number], [number, number]], apex: [number, number], face: string, s: number) {
    const c = this.ctx;
    const [[ax, ay], [bx, by]] = eave;
    c.strokeStyle = withAlpha(shade(face, -0.3), 0.4);
    c.lineWidth = Math.max(0.4, s * 0.012);
    c.beginPath();
    for (let k = 1; k < 6; k++) {
      const u = k / 6;
      const ex = ax + (bx - ax) * u;
      const ey = ay + (by - ay) * u;
      c.moveTo(ex, ey);
      c.lineTo(ex + (apex[0] - ex) * 0.7, ey + (apex[1] - ey) * 0.7);
    }
    c.stroke();
  }

  /** 墙面材质的纹理（B4）：木板是一道道横缝，石砌是错缝的石块；白灰保持素面 */
  protected wallTexture(x: number, y: number, s: number, z0: number, z1: number, material: WallMaterial) {
    if (material === 'plaster') return;
    const c = this.ctx;
    const hw = s / 2;
    const hh = s / 4;
    c.strokeStyle = withAlpha(WALL[material].line, material === 'timber' ? 0.7 : 0.55);
    c.lineWidth = Math.max(0.4, s * (material === 'timber' ? 0.014 : 0.012));
    c.beginPath();
    const rows = material === 'timber' ? 6 : 4;
    for (let k = 1; k < rows; k++) {
      const z = z0 + ((z1 - z0) * k) / rows;
      c.moveTo(x - hw, y - z);
      c.lineTo(x, y + hh - z);
      c.lineTo(x + hw, y - z);
    }
    if (material === 'stone') {
      // 竖缝：相邻两层错开半块
      for (let k = 0; k < rows; k++) {
        const za = z0 + ((z1 - z0) * k) / rows;
        const zb = z0 + ((z1 - z0) * (k + 1)) / rows;
        for (let u = (k % 2 ? 0.25 : 0.5); u < 1; u += 0.5) {
          for (const side of [-1, 1]) {
            const px = x + side * hw * (1 - u);
            const py = y + hh * u - za;
            c.moveTo(px, py);
            c.lineTo(px, py - (zb - za));
          }
        }
      }
    }
    c.stroke();
  }

  /**
   * 塌了顶的房子（B1，搬离阶段的一户）：屋顶塌进屋里，只剩左后角一片残顶和几根椽子，
   * 前面两堵墙的墙头参差。剪影比完整的房子矮一截，手机不放大也看得出少了一个屋顶。
   */
  protected drawCollapsedHouse(x: number, y: number, s: number, roof: string, wall: string, material: WallMaterial): [number, number] {
    const c = this.ctx;
    const a = this.amb;
    const H = s * 0.5;
    const fine = s >= FINE_DETAIL;
    const P = (pi: number, pj: number, z: number): [number, number] => [x + ((pi - pj) * s) / 2, y + ((pi + pj) * s) / 4 - z];
    const pts = (...q: [number, number][]) => q.flat();
    this.shadow(x + s * 0.1, y + s * 0.1, s * 0.58, s * 0.23);
    // 屋里：两堵后墙的内侧
    this.poly(shade(wall, -0.42), ...pts(P(-0.5, -0.5, 0), P(-0.5, 0.5, 0), P(-0.5, 0.5, H * 0.92), P(-0.5, 0, H * 0.8), P(-0.5, -0.5, H)));
    this.poly(shade(wall, -0.28), ...pts(P(-0.5, -0.5, 0), P(0.5, -0.5, 0), P(0.5, -0.5, H * 0.9), P(0.1, -0.5, H * 0.72), P(-0.5, -0.5, H)));
    // 塌下来的屋面斜躺在屋里
    const fallen = shade(roof, -0.18);
    this.poly(fallen, ...pts(P(-0.45, -0.45, H * 0.95), P(0.45, -0.45, H * 0.7), P(0.4, 0.2, H * 0.3), P(-0.4, 0.25, H * 0.42)));
    // 左后角还挂着一片残顶
    this.poly(roof, ...pts(P(-0.57, 0.57, H - s * 0.04), P(-0.57, -0.57, H + s * 0.02), P(-0.15, -0.3, H + s * 0.24), P(-0.2, 0.05, H + s * 0.18), P(-0.32, 0.3, H + s * 0.06)));
    this.poly(shade(roof, -0.3), ...pts(P(-0.57, 0.57, H - s * 0.04), P(-0.32, 0.3, H + s * 0.06), P(-0.32, 0.3, H + s * 0.02), P(-0.57, 0.57, H - s * 0.075)));
    // 几根椽子斜支着
    c.strokeStyle = WOOD.dark;
    c.lineCap = 'round';
    c.lineWidth = Math.max(0.6, s * 0.03);
    c.beginPath();
    c.moveTo(...P(0.25, -0.5, H * 0.95));
    c.lineTo(...P(0.05, 0.05, H + s * 0.17));
    c.moveTo(...P(0.5, -0.1, H * 0.85));
    c.lineTo(...P(0.25, 0.2, H + s * 0.1));
    c.stroke();
    // 前面两堵墙：墙头参差
    const left = [P(-0.5, 0.5, H), P(-0.2, 0.5, H * 0.9), P(0, 0.5, H * 0.66), P(0.25, 0.5, H * 0.76), P(0.5, 0.5, H * 0.6)];
    const right = [P(0.5, 0.5, H * 0.6), P(0.5, 0.2, H * 0.8), P(0.5, -0.1, H * 0.64), P(0.5, -0.5, H * 0.92)];
    this.poly(wall, ...pts(P(-0.5, 0.5, 0), P(0.5, 0.5, 0), ...left.slice().reverse()));
    this.poly(shade(wall, -0.14), ...pts(P(0.5, 0.5, 0), P(0.5, -0.5, 0), ...right.slice().reverse()));
    const fb = H * 0.14;
    if (fine) {
      c.save();
      c.beginPath();
      c.moveTo(...P(-0.5, 0.5, 0));
      for (const p of [P(0.5, 0.5, 0), P(0.5, -0.5, 0), ...right.slice().reverse().slice(1), ...left.slice().reverse()]) c.lineTo(...p);
      c.closePath();
      c.clip();
      this.wallTexture(x, y, s, fb, H, material);
      c.restore();
    }
    this.poly(STONE.footing, ...pts(P(-0.5, 0.5, 0), P(0.5, 0.5, 0), P(0.5, 0.5, fb), P(-0.5, 0.5, fb)));
    this.poly(STONE.footingShade, ...pts(P(0.5, 0.5, 0), P(0.5, -0.5, 0), P(0.5, -0.5, fb), P(0.5, 0.5, fb)));
    // 墙头的雪
    if (a.cover > 0.15) {
      c.strokeStyle = SNOW;
      c.lineWidth = Math.max(0.6, s * 0.04);
      c.beginPath();
      c.moveTo(...left[0]);
      for (const p of [...left.slice(1), ...right.slice(1)]) c.lineTo(...p);
      c.stroke();
    }
    // 封死的窗和门
    const hw = s / 2;
    const hh = s / 4;
    const ww = hw * 0.34;
    const wh = H * 0.32;
    const wx = x - hw * 0.7;
    const wy = y + hh * 0.3 - H * 0.36;
    this.facePoly(WOOD.frame, wx - s * 0.02, wy + s * 0.02, ww + s * 0.04, wh + s * 0.04, 0.5);
    this.facePoly(GLASS.boarded, wx, wy, ww, wh, 0.5);
    const dx0 = x + hw * 0.3;
    const dy0 = y + hh - hh * 0.3;
    this.facePoly(HOUSE.doorFrame, dx0, dy0, hw * 0.3, H * 0.6 * 0.8, -0.5);
    c.strokeStyle = GLASS.boards;
    c.lineWidth = Math.max(0.6, s * 0.03);
    c.beginPath();
    c.moveTo(wx, wy - wh);
    c.lineTo(wx + ww, wy + ww * 0.5);
    c.moveTo(dx0, dy0 - H * 0.3);
    c.lineTo(dx0 + hw * 0.3, dy0 - hw * 0.15 - H * 0.1);
    c.stroke();
    return [wx + ww / 2, wy + ww * 0.25 - wh / 2];
  }

  protected houseFestival(x: number, y: number, s: number, hh: number, H: number, dx0: number, dy0: number, dw: number, dh: number) {
    const c = this.ctx;
    const f = this.amb.fest;
    if (f.has('chunjie') || f.has('yuanxiao')) {
      // 对联
      this.facePoly(FESTIVE.red, dx0 - dw * 0.3, dy0 + dw * 0.15, dw * 0.16, dh * 0.85, -0.5);
      this.facePoly(FESTIVE.red, dx0 + dw * 1.14, dy0 - dw * 0.57, dw * 0.16, dh * 0.85, -0.5);
    }
    if (f.has('chunjie') || f.has('yuanxiao') || f.has('zhongqiu')) {
      // 屋檐下的灯笼
      const lx = x;
      const ly = y + hh - H + hh * 0.24 + s * 0.12;
      const sw = Math.sin(this.t * 1.8 + x) * s * 0.01;
      c.strokeStyle = WOOD.string;
      c.lineWidth = Math.max(0.5, s * 0.015);
      c.beginPath();
      c.moveTo(lx, ly - s * 0.08);
      c.lineTo(lx + sw, ly - s * 0.04);
      c.stroke();
      const col = f.has('zhongqiu') ? FESTIVE.mooncake : FESTIVE.lantern;
      c.fillStyle = col;
      c.beginPath();
      c.ellipse(lx + sw, ly, s * 0.06, s * 0.05, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = FESTIVE.lanternBand;
      c.fillRect(lx + sw - s * 0.03, ly - s * 0.055, s * 0.06, s * 0.012);
      c.fillRect(lx + sw - s * 0.005, ly + s * 0.05, s * 0.01, s * 0.04);
      if (this.lit) this.lights.push([lx + sw, ly, s * 0.5, GLOW.lantern]);
    }
    if (f.has('christmas')) {
      // 门上的花环
      c.strokeStyle = FESTIVE.wreath;
      c.lineWidth = Math.max(0.8, s * 0.03);
      c.beginPath();
      c.arc(dx0 + dw / 2, dy0 - dw * 0.25 - dh * 0.68, s * 0.04, 0, Math.PI * 2);
      c.stroke();
      this.dot(dx0 + dw / 2, dy0 - dw * 0.25 - dh * 0.68 + s * 0.04, s * 0.015, FESTIVE.red);
    }
  }

  /** 地标局部的等距坐标：pi、pj 以地块宽为单位，z 为屏幕像素高度 */
  protected isoAt(x: number, y: number, tw: number) {
    return (pi: number, pj: number, z: number): [number, number] => [x + ((pi - pj) * tw) / 2, y + ((pi + pj) * tw) / 4 - z];
  }

  /** 一个等距方块：画朝左前（+j）和朝右前（+i）两面，可选顶面 */
  protected isoBox(P: (pi: number, pj: number, z: number) => [number, number], i0: number, i1: number, j0: number, j1: number, z0: number, z1: number, left: string, right: string, top?: string) {
    const f = (...q: [number, number][]) => q.flat();
    this.poly(left, ...f(P(i0, j1, z0), P(i1, j1, z0), P(i1, j1, z1), P(i0, j1, z1)));
    this.poly(right, ...f(P(i1, j1, z0), P(i1, j0, z0), P(i1, j0, z1), P(i1, j1, z1)));
    if (top) this.poly(top, ...f(P(i0, j0, z1), P(i1, j0, z1), P(i1, j1, z1), P(i0, j1, z1)));
  }

  /** 四坡攒尖顶：底边四角 + 顶点，画朝前的两面，冬天上半截压雪 */
  protected isoPyramid(P: (pi: number, pj: number, z: number) => [number, number], h: number, z0: number, z1: number, roof: string) {
    const f = (...q: [number, number][]) => q.flat();
    const L = P(-h, h, z0);
    const F = P(h, h, z0);
    const R = P(h, -h, z0);
    const A = P(0, 0, z1);
    this.poly(shade(roof, -0.35), ...f(L, F, [F[0], F[1] + (z1 - z0) * 0.08], R, F));
    this.poly(roof, ...f(L, F, A));
    this.poly(shade(roof, -0.22), ...f(F, R, A));
    if (this.amb.cover > 0.15) {
      const k = 0.4 + 0.4 * this.amb.cover;
      const at = (q: [number, number]): [number, number] => [A[0] + (q[0] - A[0]) * k, A[1] + (q[1] - A[1]) * k];
      this.poly(SNOW, ...f(A, at(L), at(F)));
      this.poly(SNOW_SHADE, ...f(A, at(F), at(R)));
    }
  }

  /** 钟楼：方形石塔，左墙上一面钟（指针随岛上的时间走），顶上钟亭、木围栏、攒尖顶和小旗 */
  protected drawClockTower(x: number, y: number, tw: number, roof: string, sc: number, seed: number): [number, number] {
    const c = this.ctx;
    const P = this.isoAt(x, y, tw);
    const w = 0.16;
    const H = tw * 0.82 * sc;
    const bell = tw * 0.17 * sc;
    this.shadow(x + tw * 0.08, y + tw * 0.06, tw * 0.3, tw * 0.12);
    // 塔身与石缝
    this.isoBox(P, -w, w, -w, w, 0, H, PLASTER.tower, PLASTER.towerShade);
    c.strokeStyle = withAlpha(STONE.seam, 0.28);
    c.lineWidth = Math.max(0.5, tw * 0.01);
    c.beginPath();
    for (let k = 1; k < 6; k++) {
      const z = (H * k) / 6;
      const [a0, a1] = P(-w, w, z);
      const [b0, b1] = P(w, w, z);
      const [d0, d1] = P(w, -w, z);
      c.moveTo(a0, a1);
      c.lineTo(b0, b1);
      c.lineTo(d0, d1);
    }
    c.stroke();
    // 拱门（右墙）与一道窄窗（左墙）
    const [dx, dy] = P(w, 0.04, 0);
    this.facePoly(LANDMARK.door, dx, dy, tw * 0.07, H * 0.2, -0.5);
    this.dot(dx + tw * 0.035, dy - tw * 0.02 - H * 0.2, tw * 0.035, LANDMARK.door);
    const [sx, sy] = P(-0.04, w, H * 0.38);
    this.facePoly(this.lit ? GLASS.lit : CLOCK.slitOff, sx, sy, tw * 0.04, H * 0.1, 0.5);
    // 钟面：画在左墙的斜面上
    const [cx, cy] = P(0, w, H * 0.74);
    const r = tw * 0.058 * sc;
    c.save();
    c.translate(cx, cy);
    c.transform(1, 0.5, 0, 1, 0, 0);
    c.fillStyle = CLOCK.faceRim;
    c.beginPath();
    c.arc(0, 0, r * 1.18, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = this.lit ? CLOCK.faceLit : CLOCK.face;
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.fill();
    const hour = this.scene?.hour ?? 12;
    c.strokeStyle = CLOCK.hands;
    c.lineCap = 'round';
    c.lineWidth = Math.max(0.8, r * 0.16);
    const ha = ((hour % 12) / 12) * Math.PI * 2 - Math.PI / 2;
    const ma = (hour % 1) * Math.PI * 2 - Math.PI / 2;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(Math.cos(ha) * r * 0.5, Math.sin(ha) * r * 0.5);
    c.moveTo(0, 0);
    c.lineTo(Math.cos(ma) * r * 0.8, Math.sin(ma) * r * 0.8);
    c.stroke();
    c.restore();
    // 钟亭：四角立柱，中间露出黑洞洞的钟室和一口铜钟
    const z0 = H;
    const z1 = H + bell;
    this.isoBox(P, -w * 0.92, w * 0.92, -w * 0.92, w * 0.92, z0, z1, CLOCK.belfry, CLOCK.belfryShade);
    const [bx, by] = P(0, w * 0.92, z0 + bell * 0.55);
    this.dot(bx, by, tw * 0.035 * sc, LANDMARK.brass);
    for (const [pi, pj] of [[-w, w], [w, w], [w, -w]] as const) {
      const [p0, p1] = P(pi, pj, z0);
      c.fillStyle = CLOCK.column;
      c.fillRect(p0 - tw * 0.015, p1 - bell, tw * 0.03, bell);
    }
    // 围栏
    this.isoBox(P, -w * 1.25, w * 1.25, -w * 1.25, w * 1.25, z0 - tw * 0.02, z0 + tw * 0.035, WOOD.rail, WOOD.beam, WOOD.railTop);
    this.isoPyramid(P, w * 1.45, z1, z1 + tw * 0.34 * sc, roof);
    const [ax, ay] = P(0, 0, z1 + tw * 0.34 * sc);
    this.drawFlag(ax, ay + tw * 0.02, tw * 0.5, roof, seed);
    if (this.lit) this.lights.push([cx, cy, tw * 0.45, GLOW.warm]);
    return [cx, cy];
  }

  /** 藏书阁：两层楼阁，底层宽、上层收窄，两重出檐，一排格子窗 */
  protected drawLibrary(x: number, y: number, tw: number, roof: string, sc: number): [number, number] {
    const c = this.ctx;
    const P = this.isoAt(x, y, tw);
    const f = (...q: [number, number][]) => q.flat();
    const wi = 0.3 * sc;
    const wj = 0.24 * sc;
    const h1 = tw * 0.2 * sc;
    const pillar = LIBRARY.pillar;
    this.shadow(x + tw * 0.08, y + tw * 0.08, tw * 0.42, tw * 0.17);
    // 台阶
    this.isoBox(P, -0.12, 0.12, wj, wj + 0.1, 0, tw * 0.03, STONE.step, STONE.stepShade, STONE.stepTop);
    // 底层
    this.isoBox(P, -wi, wi, -wj, wj, 0, h1, LIBRARY.wall, LIBRARY.wallShade);
    // 柱子与格子窗
    c.strokeStyle = pillar;
    c.lineWidth = Math.max(0.8, tw * 0.025);
    c.beginPath();
    for (const u of [-1, -0.33, 0.33, 1]) {
      const [a0, a1] = P(u * wi, wj, 0);
      c.moveTo(a0, a1);
      c.lineTo(a0, a1 - h1);
    }
    for (const u of [0.33, -0.33, -1]) {
      const [a0, a1] = P(wi, u * wj, 0);
      c.moveTo(a0, a1);
      c.lineTo(a0, a1 - h1);
    }
    c.stroke();
    const lightsAt: [number, number][] = [];
    for (const u of [-0.66, 0, 0.66]) {
      const [wx, wy] = P(u * wi - 0.06, wj, h1 * 0.3);
      this.facePoly(this.lit ? GLASS.lit : GLASS.day, wx, wy, tw * 0.1 * sc, h1 * 0.45, 0.5);
      lightsAt.push([wx + tw * 0.05, wy - h1 * 0.2]);
    }
    const [ddx, ddy] = P(wi, 0.06, 0);
    this.facePoly(LANDMARK.door, ddx, ddy, tw * 0.09, h1 * 0.7, -0.5);
    // 第一重檐：一圈斜坡裙檐，四角微微上翘
    const o = 0.12;
    const zE = h1 - tw * 0.01;
    const zI = h1 + tw * 0.1 * sc;
    const ii = wi * 0.7;
    const ij = wj * 0.7;
    const eL = P(-wi - o, wj + o, zE);
    const eF = P(wi + o, wj + o, zE);
    const eR = P(wi + o, -wj - o, zE);
    const nL = P(-ii, ij, zI);
    const nF = P(ii, ij, zI);
    const nR = P(ii, -ij, zI);
    this.poly(roof, ...f(eL, eF, nF, nL));
    this.poly(shade(roof, -0.22), ...f(eF, eR, nR, nF));
    this.poly(shade(roof, -0.38), ...f(eL, eF, [eF[0], eF[1] + tw * 0.025], [eL[0], eL[1] + tw * 0.025]));
    c.strokeStyle = shade(roof, -0.3);
    c.lineWidth = Math.max(0.8, tw * 0.03);
    c.lineCap = 'round';
    c.beginPath();
    for (const e of [eL, eF, eR]) {
      c.moveTo(e[0], e[1]);
      c.lineTo(e[0] + (e === eL ? -1 : e === eR ? 1 : 0) * tw * 0.03, e[1] - tw * 0.04);
    }
    c.stroke();
    // 上层
    const h2 = tw * 0.15 * sc;
    this.isoBox(P, -ii, ii, -ij, ij, zI, zI + h2, LIBRARY.wall, LIBRARY.wallShade);
    c.strokeStyle = pillar;
    c.lineWidth = Math.max(0.7, tw * 0.02);
    c.beginPath();
    for (const u of [-1, 0, 1]) {
      const [a0, a1] = P(u * ii, ij, zI);
      c.moveTo(a0, a1);
      c.lineTo(a0, a1 - h2);
    }
    c.stroke();
    for (const u of [-0.5, 0.5]) {
      const [wx, wy] = P(u * ii - 0.05, ij, zI + h2 * 0.25);
      this.facePoly(this.lit ? GLASS.lit : GLASS.day, wx, wy, tw * 0.08 * sc, h2 * 0.5, 0.5);
      lightsAt.push([wx + tw * 0.04, wy - h2 * 0.25]);
    }
    // 第二重檐：攒尖顶，顶上一颗宝珠
    const z2 = zI + h2;
    this.isoPyramid(P, ii + 0.1, z2 - tw * 0.01, z2 + tw * 0.26 * sc, roof);
    const [tx, ty] = P(0, 0, z2 + tw * 0.26 * sc);
    c.fillStyle = LANDMARK.brass;
    c.fillRect(tx - tw * 0.008, ty - tw * 0.06, tw * 0.016, tw * 0.06);
    this.dot(tx, ty - tw * 0.07, tw * 0.025, LANDMARK.finial);
    if (this.lit) for (const [lx, ly] of lightsAt) this.lights.push([lx, ly, tw * 0.3, GLOW.warm]);
    return lightsAt[0];
  }

  /** 风车：收分的圆石塔、尖顶，四片帆慢慢转 */
  protected drawWindmill(x: number, y: number, tw: number, roof: string, sc: number, seed: number): [number, number] {
    const c = this.ctx;
    const a = this.amb;
    const rb = tw * 0.22 * sc;
    const rt = tw * 0.15 * sc;
    const h = tw * 0.62 * sc;
    const by = y + tw * 0.04;
    this.shadow(x + tw * 0.1, by + tw * 0.02, rb * 1.4, rb * 0.5);
    // 塔身：左亮右暗的渐变
    const g = c.createLinearGradient(x - rb, 0, x + rb, 0);
    g.addColorStop(0, WINDMILL.body[0]);
    g.addColorStop(0.55, WINDMILL.body[1]);
    g.addColorStop(1, WINDMILL.body[2]);
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(x - rb, by);
    c.lineTo(x - rt, by - h);
    c.lineTo(x + rt, by - h);
    c.lineTo(x + rb, by);
    c.ellipse(x, by, rb, rb * 0.4, 0, 0, Math.PI);
    c.fill();
    // 石缝
    c.strokeStyle = withAlpha(STONE.seam, 0.25);
    c.lineWidth = Math.max(0.5, tw * 0.01);
    c.beginPath();
    for (let k = 1; k < 5; k++) {
      const f = k / 5;
      const r = rb + (rt - rb) * f;
      c.ellipse(x, by - h * f, r, r * 0.4, 0, 0.1, Math.PI - 0.1);
    }
    c.stroke();
    // 门和小窗
    c.fillStyle = LANDMARK.door;
    c.fillRect(x - tw * 0.05, by - h * 0.26 + rb * 0.35, tw * 0.07, h * 0.26);
    this.dot(x - tw * 0.015, by - h * 0.26 + rb * 0.35, tw * 0.035, LANDMARK.door);
    const winY = by - h * 0.6;
    c.fillStyle = this.lit ? GLASS.lit : GLASS.day;
    c.fillRect(x - tw * 0.1, winY, tw * 0.05, tw * 0.07);
    // 尖顶
    const top = by - h;
    c.fillStyle = shade(roof, -0.3);
    c.beginPath();
    c.ellipse(x, top, rt * 1.25, rt * 0.5, 0, 0, Math.PI * 2);
    c.fill();
    this.poly(roof, x - rt * 1.25, top, x, top - tw * 0.3 * sc, x, top + rt * 0.5);
    this.poly(shade(roof, -0.22), x, top - tw * 0.3 * sc, x + rt * 1.25, top, x, top + rt * 0.5);
    if (a.cover > 0.15) this.poly(SNOW, x - rt * 0.6, top - tw * 0.16 * sc, x, top - tw * 0.3 * sc, x + rt * 0.5, top - tw * 0.17 * sc);
    // 帆：轴心在塔顶左前方，四片帆架加帆布格子
    const hx = x - rt * 0.55;
    const hy = top + tw * 0.02;
    const len = tw * 0.52 * sc;
    const ang = this.t * 0.5 + seed;
    c.lineCap = 'round';
    for (let k = 0; k < 4; k++) {
      const th = ang + (k * Math.PI) / 2;
      // 帆面朝左前方：横向压扁一点
      const ux = Math.cos(th) * 0.82;
      const uy = Math.sin(th);
      const vx = -uy * 0.82;
      const vy = ux / 0.82;
      const p = (u: number, v: number): [number, number] => [hx + (ux * u + vx * v) * len, hy + (uy * u + vy * v * 0.82) * len];
      c.strokeStyle = WINDMILL.spar;
      c.lineWidth = Math.max(0.8, tw * 0.02);
      c.beginPath();
      c.moveTo(hx, hy);
      c.lineTo(...p(1, 0));
      c.stroke();
      const q = [p(0.22, 0), p(1, 0), p(1, 0.17), p(0.22, 0.17)];
      this.poly(a.cover > 0.4 ? WINDMILL.sailSnowy : WINDMILL.sail, ...q.flat());
      c.strokeStyle = withAlpha(WINDMILL.sailLine, 0.6);
      c.lineWidth = Math.max(0.5, tw * 0.008);
      c.beginPath();
      for (const u of [0.48, 0.74]) {
        c.moveTo(...p(u, 0));
        c.lineTo(...p(u, 0.17));
      }
      c.moveTo(...p(0.22, 0.085));
      c.lineTo(...p(1, 0.085));
      c.stroke();
    }
    this.dot(hx, hy, tw * 0.028, WINDMILL.hub);
    const lw: [number, number] = [x - tw * 0.075, winY + tw * 0.035];
    if (this.lit) this.lights.push([lw[0], lw[1], tw * 0.35, GLOW.warm]);
    return lw;
  }

  /** 旗：杆高 0.5s，旗面 0.26s × 0.16s 挂在杆顶右侧；still 时不飘（减弱动态效果） */
  protected drawFlag(x: number, y: number, s: number, color: string, seed: number, star = false, still = false) {
    const c = this.ctx;
    c.fillStyle = LANDMARK.flagPole;
    c.fillRect(x - Math.max(0.5, s * 0.012), y - s * 0.5, Math.max(1, s * 0.025), s * 0.5);
    const w = s * 0.26;
    const h = s * 0.16;
    const top = y - s * 0.5;
    const wave = (k: number) => (still ? Math.sin(seed + k * 2.2) * 0.5 : Math.sin(this.t * 3 + seed + k * 2.2)) * s * 0.018;
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(x, top);
    c.quadraticCurveTo(x + w * 0.5, top + wave(0), x + w, top + wave(1));
    c.lineTo(x + w, top + h + wave(1));
    c.quadraticCurveTo(x + w * 0.5, top + h + wave(0), x, top + h);
    c.fill();
    if (star) {
      this.dot(x + w * 0.22, top + h * 0.32 + wave(0) * 0.3, s * 0.03, FESTIVE.star);
      for (let k = 0; k < 4; k++) this.dot(x + w * (0.38 + (k % 2) * 0.06), top + h * (0.14 + k * 0.12) + wave(0) * 0.4, s * 0.011, FESTIVE.star);
    }
  }

  protected drawLighthouse(x: number, y: number, tw: number) {
    const c = this.ctx;
    const a = this.amb;
    const base = y - tw * 0.9;
    const w = tw * 0.16;
    const h = tw * 0.62;
    // 塔身：渐细，左亮右暗，两道红环
    this.poly(LIGHTHOUSE.tower, x - w, base, x - w * 0.7, base - h, x, base - h, x, base);
    this.poly(LIGHTHOUSE.towerShade, x, base, x, base - h, x + w * 0.7, base - h, x + w, base);
    for (const [b0, b1] of [
      [0.18, 0.36],
      [0.56, 0.74],
    ]) {
      const wl = (f: number) => w * (1 - 0.3 * f);
      this.poly(LIGHTHOUSE.band, x - wl(b0), base - h * b0, x - wl(b1), base - h * b1, x, base - h * b1, x, base - h * b0);
      this.poly(LIGHTHOUSE.bandShade, x, base - h * b0, x, base - h * b1, x + wl(b1), base - h * b1, x + wl(b0), base - h * b0);
    }
    // 小门
    c.fillStyle = LIGHTHOUSE.door;
    this.rrect(x - w * 0.28, base - h * 0.16, w * 0.4, h * 0.16, w * 0.15);
    c.fill();
    // 回廊
    c.fillStyle = LIGHTHOUSE.gallery;
    c.fillRect(x - w * 0.95, base - h - tw * 0.02, w * 1.9, tw * 0.03);
    // 灯室
    const lr = base - h - tw * 0.14;
    const lit = this.lit;
    c.fillStyle = lit ? LIGHTHOUSE.lampOn : LIGHTHOUSE.lampOff;
    c.fillRect(x - w * 0.6, lr, w * 1.2, tw * 0.12);
    c.fillStyle = LIGHTHOUSE.gallery;
    c.fillRect(x - Math.max(0.5, tw * 0.01), lr, Math.max(1, tw * 0.02), tw * 0.12);
    this.poly(LIGHTHOUSE.cap, x - w * 0.8, lr, x, lr - tw * 0.15, x + w * 0.8, lr);
    this.dot(x, lr - tw * 0.16, Math.max(0.8, tw * 0.02), LIGHTHOUSE.gallery);
    if (a.fest.has('guoqing')) this.drawFlag(x, lr - tw * 0.15, tw * 0.55, FESTIVE.flag, 3, true);
    if (a.cover > 0.3) this.poly(SNOW, x - w * 0.7, lr, x, lr - tw * 0.11, x, lr - tw * 0.06);
    if (lit) {
      const ang = this.t * 0.6;
      const ly = lr + tw * 0.06;
      const beam = clamp(this.day.night * 1.3, 0.25, 1);
      this.lights.push([x, ly, tw * 1.1, GLOW.beacon]);
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const off of [0, Math.PI]) {
        const g = c.createRadialGradient(x, ly, 0, x, ly, tw * 4.5);
        g.addColorStop(0, withAlpha(LIGHTHOUSE.beam, 0.34 * beam));
        g.addColorStop(1, withAlpha(LIGHTHOUSE.beam, 0));
        c.fillStyle = g;
        c.beginPath();
        c.moveTo(x, ly);
        c.arc(x, ly, tw * 4.5, ang + off - 0.16, ang + off + 0.16);
        c.closePath();
        c.fill();
      }
      c.restore();
    }
  }

  /**
   * 房子的屏幕轮廓（地面三角 + 墙 + 出檐屋顶），与 drawHouse 各样式的比例一致。
   * 带披屋的再加一块：披屋朝前的墙和单坡顶，取 drawLeanTo 的同一组局部坐标。
   */
  protected houseOutline(x: number, y: number, s: number, variant: HouseVariant = 0, collapsed = false): [number, number][][] {
    const hw = s / 2;
    const P = (pi: number, pj: number, z: number): [number, number] => [x + ((pi - pj) * s) / 2, y + ((pi + pj) * s) / 4 - z];
    if (collapsed) {
      // 塌顶：与 drawCollapsedHouse 同一组角点，比完整的房子矮一截
      const H = s * 0.5;
      return [[[x - hw * 1.14, y], [x, y + s / 4], [x + hw, y], P(0.5, -0.5, H * 0.92), P(-0.5, -0.5, H), P(-0.15, -0.3, H + s * 0.24), P(-0.57, 0.57, H - s * 0.04)]];
    }
    if (variant === 1) {
      // 双坡顶：与 drawGableRoof 同一组角点（出檐 0.08，屋脊高 0.36s，檐口下沉 0.04s）
      const H = s * 0.5;
      const o = 0.08;
      return [[[x - hw, y], [x, y + s / 4], [x + hw, y], P(0.5 + o, -0.5 - o, H - s * 0.04), P(0.5 + o, 0, H + s * 0.36), P(-0.5 - o, 0, H + s * 0.36), P(-0.5 - o, 0.5 + o, H - s * 0.04)]];
    }
    const wall = s * (variant === 2 ? 0.8 : 0.5);
    const top = wall + s * 0.42;
    const outlines: [number, number][][] = [
      [
        [x - hw, y],
        [x, y + s / 4],
        [x + hw, y],
        [x + hw * 1.14, y - wall],
        [x, y - top],
        [x - hw * 1.14, y - wall],
      ],
    ];
    if (variant === 3) {
      const H0 = s * 0.5;
      const [i0, i1, j0, j1, o] = [-1.08, -0.5, -0.25, 0.42, 0.06];
      const zl = H0 * 0.6 - s * 0.02;
      const zh = H0 * 0.95;
      outlines.push([P(i0, j1, 0), P(i1, j1, 0), P(i1, j1 + o, zh), P(i1, j0 - o, zh), P(i0 - o, j0 - o, zl), P(i0 - o, j1 + o, zl)]);
    }
    return outlines;
  }

  /** 村旗的落地点：井的左边 */
  protected villageFlagFoot(x: number, y: number, tw: number): [number, number] {
    return [x - tw * 0.27, y - tw * 0.03];
  }

  /**
   * 井：井身和井顶是实心的，两根立柱之间是空的；圣诞节井边那棵松树也算（drawWell 里画在 x + 0.24tw）。
   * 井左边的村旗：一根细杆加杆顶的旗面。
   */
  protected wellOutline(x: number, y: number, tw: number): [number, number][][] {
    const r = tw * 0.1;
    const [fx, fy] = this.villageFlagFoot(x, y, tw);
    const fs = tw * VILLAGE_FLAG;
    const outlines: [number, number][][] = [
      [
        [x - r, y + r * 0.5],
        [x + r, y + r * 0.5],
        [x + r, y - r],
        [x - r, y - r],
      ],
      [
        [x - r * 1.3, y - r * 1.9],
        [x, y - r * 2.7],
        [x + r * 1.3, y - r * 1.9],
      ],
      [
        [fx - fs * 0.02, fy],
        [fx + fs * 0.03, fy],
        [fx + fs * 0.03, fy - fs * 0.32],
        [fx + fs * 0.28, fy - fs * 0.32],
        [fx + fs * 0.28, fy - fs * 0.53],
        [fx - fs * 0.02, fy - fs * 0.53],
      ],
    ];
    if (this.amb.fest.has('christmas')) outlines.push(...this.treeOutline(x + tw * 0.24, y - tw * 0.02, tw * 0.4, 'pine', 0.1));
    return outlines;
  }

  protected shownGranaryRatio(scene: Scene): number {
    const a = this.granaryTransition;
    if (!a) return scene.granaryRatio;
    const k = a.t * a.t * (3 - 2 * a.t);
    return a.from + (a.to - a.from) * k;
  }

  protected shownFog(scene: Scene): number {
    const a = this.fogTransition;
    if (!a) return scene.fog;
    const k = a.t * a.t * (3 - 2 * a.t);
    return a.from + (a.to - a.from) * k;
  }

  /**
   * 粮仓（B3）：石基上的木板仓房，金黄的草顶，山墙朝右前方开一扇大门。
   * 余量看门口的麻袋（0–5 袋，granarySacks）；余量低于两成时仓门大开、里面空着（granaryEmpty），
   * 不再用警示色。「此刻正在用时间」画成山墙上的阁楼小门打开、吊杆上吊着一袋，和余量互不相干。
   */
  protected drawGranary(x: number, y: number, tw: number, ratio: number, busy = false) {
    const c = this.ctx;
    const a = this.amb;
    const P = this.isoAt(x, y, tw);
    const f = (...q: [number, number][]) => q.flat();
    const { wi, wj, eave: o } = BARN;
    const H = tw * BARN.H;
    const rh = tw * BARN.rh;
    const d = tw * 0.02;
    const fb = tw * 0.05;
    const fine = tw * 0.4 >= FINE_DETAIL;
    const empty = granaryEmpty(ratio);
    this.shadow(x + tw * 0.08, y + tw * 0.07, tw * 0.4, tw * 0.16);
    // 石基与木板墙
    this.isoBox(P, -wi, wi, -wj, wj, 0, fb, STONE.footing, STONE.footingShade);
    this.isoBox(P, -wi, wi, -wj, wj, fb, H, GRANARY.wall, GRANARY.wallShade);
    if (fine) {
      c.strokeStyle = withAlpha(GRANARY.plank, 0.35);
      c.lineWidth = Math.max(0.5, tw * 0.008);
      c.beginPath();
      for (let k = 1; k < 7; k++) {
        const pi = -wi + (2 * wi * k) / 7;
        c.moveTo(...P(pi, wj, fb));
        c.lineTo(...P(pi, wj, H));
      }
      for (let k = 1; k < 9; k++) {
        const pj = wj - (2 * wj * k) / 9;
        if (Math.abs(pj) < 0.14) continue;
        c.moveTo(...P(wi, pj, fb));
        c.lineTo(...P(wi, pj, H));
      }
      c.stroke();
    }
    // 山墙下的大门
    const dj = 0.12;
    const zt = H * 0.84;
    this.poly(GRANARY.trim, ...f(P(wi, dj + 0.02, fb), P(wi, -dj - 0.02, fb), P(wi, -dj - 0.02, zt + tw * 0.025), P(wi, dj + 0.02, zt + tw * 0.025)));
    if (empty) {
      // 仓门大开，里面黑洞洞、空空的
      this.poly(GRANARY.doorway, ...f(P(wi, dj, fb), P(wi, -dj, fb), P(wi, -dj, zt), P(wi, dj, zt)));
      this.poly(GRANARY.doorwayFloor, ...f(P(wi, dj, fb), P(wi, -dj, fb), P(wi - 0.12, -dj, fb), P(wi - 0.12, dj, fb)));
      this.poly(shade(GRANARY.door, -0.12), ...f(P(wi, -dj, fb), P(wi + 0.17, -dj - 0.04, fb), P(wi + 0.17, -dj - 0.04, zt), P(wi, -dj, zt)));
      this.poly(GRANARY.door, ...f(P(wi, dj, fb), P(wi + 0.17, dj + 0.04, fb), P(wi + 0.17, dj + 0.04, zt), P(wi, dj, zt)));
    } else {
      this.poly(GRANARY.door, ...f(P(wi, dj, fb), P(wi, -dj, fb), P(wi, -dj, zt), P(wi, dj, zt)));
      c.strokeStyle = GRANARY.doorBrace;
      c.lineWidth = Math.max(0.6, tw * 0.014);
      c.beginPath();
      c.moveTo(...P(wi, 0, fb));
      c.lineTo(...P(wi, 0, zt));
      if (fine) {
        // 两扇门上各一道斜撑
        c.moveTo(...P(wi, dj, fb));
        c.lineTo(...P(wi, 0.01, zt));
        c.moveTo(...P(wi, -0.01, fb));
        c.lineTo(...P(wi, -dj, zt));
      }
      c.stroke();
    }
    // 草顶：后坡（大半被挡住）、山墙、前坡
    const e1 = P(-wi - o, wj + o, H - d);
    const e2 = P(wi + o, wj + o, H - d);
    const k1 = P(-wi - o, 0, H + rh);
    const k2 = P(wi + o, 0, H + rh);
    const b1 = P(-wi - o, -wj - o, H - d);
    const b2 = P(wi + o, -wj - o, H - d);
    this.poly(GRANARY.thatchBack, ...f(b1, b2, k2, k1));
    this.poly(GRANARY.wallShade, ...f(P(wi, wj, H), P(wi, -wj, H), P(wi, 0, H + rh * 0.94)));
    // 阁楼小门：此刻正在用时间时打开，吊杆上吊着一袋
    const hz0 = H + rh * 0.12;
    const hz1 = H + rh * 0.5;
    this.poly(GRANARY.gable, ...f(P(wi, 0.075, hz0 - tw * 0.012), P(wi, -0.075, hz0 - tw * 0.012), P(wi, -0.075, hz1 + tw * 0.012), P(wi, 0.075, hz1 + tw * 0.012)));
    this.poly(busy ? GRANARY.doorway : GRANARY.door, ...f(P(wi, 0.06, hz0), P(wi, -0.06, hz0), P(wi, -0.06, hz1), P(wi, 0.06, hz1)));
    this.poly(GRANARY.thatch, ...f(e1, e2, k2, k1));
    this.poly(GRANARY.thatchShade, ...f(e1, e2, [e2[0], e2[1] + tw * 0.03], [e1[0], e1[1] + tw * 0.03]));
    c.strokeStyle = GRANARY.thatchShade;
    c.lineWidth = Math.max(0.8, tw * 0.03);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(...e2);
    c.lineTo(...k2);
    c.lineTo(...b2);
    c.stroke();
    if (fine) {
      // 草顶顺坡的纹路
      c.strokeStyle = withAlpha(GRANARY.thatchLine, 0.4);
      c.lineWidth = Math.max(0.5, tw * 0.008);
      c.beginPath();
      for (let k = 1; k < 10; k++) {
        const u = k / 10;
        const top: [number, number] = [k1[0] + (k2[0] - k1[0]) * u, k1[1] + (k2[1] - k1[1]) * u];
        const low: [number, number] = [e1[0] + (e2[0] - e1[0]) * u, e1[1] + (e2[1] - e1[1]) * u];
        c.moveTo(top[0] + (low[0] - top[0]) * 0.12, top[1] + (low[1] - top[1]) * 0.12);
        c.lineTo(low[0], low[1]);
      }
      c.stroke();
    }
    if (a.cover > 0.15) {
      const k = 0.35 + 0.45 * a.cover;
      const l: [number, number] = [k1[0] + (e1[0] - k1[0]) * k, k1[1] + (e1[1] - k1[1]) * k];
      const r: [number, number] = [k2[0] + (e2[0] - k2[0]) * k, k2[1] + (e2[1] - k2[1]) * k];
      this.poly(SNOW, ...f([k1[0], k1[1] - tw * 0.012], [k2[0], k2[1] - tw * 0.012], r, l));
    }
    if (busy) {
      const [hx, hy] = P(wi, 0, H + rh * 0.72);
      const [ex, ey] = P(wi + 0.17, 0, H + rh * 0.72);
      c.strokeStyle = GRANARY.beam;
      c.lineWidth = Math.max(0.8, tw * 0.02);
      c.beginPath();
      c.moveTo(hx, hy);
      c.lineTo(ex, ey);
      c.stroke();
      const bob = this.calm ? 0 : Math.sin(this.t * 1.4) * tw * 0.012;
      const sy = ey + tw * 0.2 + bob;
      c.strokeStyle = GRANARY.rope;
      c.lineWidth = Math.max(0.5, tw * 0.008);
      c.beginPath();
      c.moveTo(ex - tw * 0.01, ey);
      c.lineTo(ex - tw * 0.01, sy - tw * 0.07);
      c.stroke();
      this.drawSack(ex - tw * 0.01, sy, tw * 0.045);
      if (this.lit) {
        const [lx, ly] = P(wi, 0, (hz0 + hz1) / 2);
        this.lights.push([lx, ly, tw * 0.3, GLOW.warm]);
      }
    }
    // 门口的麻袋：沿长墙一字排开，再往上码两袋
    const n = granarySacks(ratio);
    const u = tw * 0.06;
    GRANARY_SACK_SLOTS.slice(0, n).forEach(([pi, row]) => {
      const [sx, sy] = P(pi, wj + 0.12, row * u * 1.1);
      this.drawSack(sx, sy, u);
    });
  }

  /** 一只麻袋：底宽顶收，袋口扎绳；落地点在底边中点 */
  protected drawSack(x: number, y: number, u: number) {
    const c = this.ctx;
    c.fillStyle = GRANARY.sack;
    c.beginPath();
    c.moveTo(x - u * 0.95, y);
    c.quadraticCurveTo(x - u * 1.15, y - u * 1.0, x - u * 0.45, y - u * 1.25);
    c.lineTo(x + u * 0.45, y - u * 1.25);
    c.quadraticCurveTo(x + u * 1.15, y - u * 1.0, x + u * 0.95, y);
    c.closePath();
    c.fill();
    c.fillStyle = GRANARY.sackShade;
    c.beginPath();
    c.moveTo(x + u * 0.2, y);
    c.quadraticCurveTo(x + u * 0.45, y - u * 0.8, x + u * 0.45, y - u * 1.25);
    c.quadraticCurveTo(x + u * 1.15, y - u * 1.0, x + u * 0.95, y);
    c.closePath();
    c.fill();
    this.poly(GRANARY.sackTie, x - u * 0.3, y - u * 1.22, x + u * 0.3, y - u * 1.22, x + u * 0.15, y - u * 1.5, x - u * 0.15, y - u * 1.5);
    if (this.amb.cover > 0.3) {
      c.fillStyle = SNOW;
      c.beginPath();
      c.ellipse(x - u * 0.1, y - u * 1.22, u * 0.55, u * 0.18, 0, 0, Math.PI * 2);
      c.fill();
    }
  }

  protected drawWeeds(x: number, y: number, tw: number, seed: number) {
    const c = this.ctx;
    c.strokeStyle = this.amb.season === 3 ? WEEDS.winter : WEEDS.grow;
    c.lineWidth = Math.max(0.7, tw * 0.025);
    c.beginPath();
    for (let k = 0; k < 3; k++) {
      const ox = x + (hash(seed + 'a' + k) - 0.5) * tw * 0.6;
      const oy = y + (hash(seed + 'b' + k) - 0.5) * tw * 0.25;
      for (const d of [-1, 0, 1]) {
        c.moveTo(ox, oy);
        c.lineTo(ox + d * tw * 0.04, oy - tw * 0.1);
      }
    }
    c.stroke();
  }

  /** 村中央的井；节日在旁边挂灯笼或插旗 */

  protected drawWell(x: number, y: number, tw: number, vv: VillageView, t: Tile) {
    const c = this.ctx;
    const a = this.amb;
    const r = tw * 0.1;
    // 村旗（B4）：插在井的左边，村色，和屋顶一起随阶段褪色
    const [fx, fy] = this.villageFlagFoot(x, y, tw);
    this.drawFlag(fx, fy, tw * VILLAGE_FLAG, decayFlag(vv.roof, vv.stage), hash(vv.projectId) * 6, false, this.calm);
    this.shadow(x + r * 0.2, y + r * 0.2, r * 1.3, r * 0.6);
    c.fillStyle = WELL.body;
    c.beginPath();
    c.ellipse(x, y, r, r * 0.5, 0, 0, Math.PI * 2);
    c.fill();
    c.fillRect(x - r, y - r * 0.5, r * 2, r * 0.5);
    c.fillStyle = WELL.rim;
    c.beginPath();
    c.ellipse(x, y - r * 0.5, r, r * 0.5, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = vv.stage >= 2 ? WELL.waterStale : a.cover > 0.6 ? WELL.waterFrozen : WELL.water;
    c.beginPath();
    c.ellipse(x, y - r * 0.5, r * 0.68, r * 0.32, 0, 0, Math.PI * 2);
    c.fill();
    // 井架
    c.strokeStyle = WELL.frame;
    c.lineWidth = Math.max(0.8, tw * 0.025);
    c.beginPath();
    c.moveTo(x - r * 0.9, y - r * 0.4);
    c.lineTo(x - r * 0.9, y - r * 2.1);
    c.moveTo(x + r * 0.9, y - r * 0.4);
    c.lineTo(x + r * 0.9, y - r * 2.1);
    c.stroke();
    this.poly(shade(vv.roof, -0.1), x - r * 1.3, y - r * 1.9, x, y - r * 2.7, x + r * 1.3, y - r * 1.9);
    if (a.cover > 0.2) this.poly(SNOW, x - r * 0.8, y - r * 2.2, x, y - r * 2.7, x + r * 0.8, y - r * 2.2);
    if (vv.stage >= 2) this.drawWeeds(x, y + tw * 0.08, tw, t.i * 31 + t.j);
    const f = a.fest;
    const px = x + tw * 0.24;
    const py = y - tw * 0.02;
    if (f.has('guoqing')) this.drawFlag(px, py, tw * 0.8, FESTIVE.flag, t.i + t.j, true);
    else if (f.has('chunjie') || f.has('yuanxiao') || f.has('zhongqiu')) {
      // 一串灯笼
      c.strokeStyle = WOOD.string;
      c.lineWidth = Math.max(0.6, tw * 0.015);
      c.beginPath();
      c.moveTo(px, py);
      c.lineTo(px, py - tw * 0.42);
      c.stroke();
      const col = f.has('zhongqiu') ? FESTIVE.mooncake : FESTIVE.lantern;
      for (let k = 0; k < 3; k++) {
        const ly = py - tw * (0.36 - k * 0.1);
        c.fillStyle = col;
        c.beginPath();
        c.ellipse(px + tw * 0.04, ly, tw * 0.035, tw * 0.03, 0, 0, Math.PI * 2);
        c.fill();
        if (this.lit) this.lights.push([px + tw * 0.04, ly, tw * 0.22, GLOW.lantern]);
      }
    } else if (f.has('christmas')) this.drawTree(px, py, tw * 0.4, 'pine', 0.1);
    if (vv.agenda?.phase === 'live') this.drawGathering(x, y, tw);
  }

  protected drawGathering(x: number, y: number, tw: number) {
    const c = this.ctx;
    const r = tw * 0.18;
    c.strokeStyle = `rgba(${this.lit ? GLOW.warm : GLOW.gathering},${this.lit ? 0.72 : 0.35})`;
    c.lineWidth = Math.max(0.8, tw * 0.018);
    c.beginPath();
    c.ellipse(x, y - tw * 0.05, r, r * 0.45, 0, 0, Math.PI * 2);
    c.stroke();
    this.dot(x, y - tw * 0.08, tw * 0.035, this.lit ? AGENDA.gatheringDotLit : AGENDA.gatheringDot);
    if (this.lit) this.lights.push([x, y - tw * 0.1, tw * 0.6, GLOW.warm]);
  }

  protected drawNoticeBoard(x: number, y: number, tw: number, agenda: AgendaView) {
    const c = this.ctx;
    const phaseColor = agenda.soon?.length ? AGENDA.boardSoon : AGENDA.board;
    const w = tw * 0.32;
    const h = tw * 0.3;
    c.strokeStyle = AGENDA.boardLegs;
    c.lineWidth = Math.max(0.7, tw * 0.02);
    c.beginPath();
    c.moveTo(x - w * 0.34, y + h * 0.55);
    c.lineTo(x - w * 0.34, y - h * 0.6);
    c.moveTo(x + w * 0.34, y + h * 0.55);
    c.lineTo(x + w * 0.34, y - h * 0.6);
    c.stroke();
    c.fillStyle = phaseColor;
    this.rrect(x - w / 2, y - h / 2, w, h, tw * 0.035);
    c.fill();
    c.fillStyle = AGENDA.boardPaper;
    c.fillRect(x - w * 0.3, y - h * 0.16, w * 0.6, Math.max(1, tw * 0.018));
    c.fillRect(x - w * 0.3, y + h * 0.12, w * 0.42, Math.max(1, tw * 0.018));
    const count = (agenda.soon?.length ?? 0) + agenda.later;
    c.fillStyle = AGENDA.boardCount;
    c.font = this.font(700, Math.max(8, tw * 0.16));
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (count > 0) c.fillText(String(count), x + w * 0.28, y - h * 0.04);
  }

  protected drawUnfiredBricks(x: number, y: number, tw: number, count: number) {
    const c = this.ctx;
    const n = Math.min(3, count);
    for (let k = 0; k < n; k++) {
      const bx = x + (k - (n - 1) / 2) * tw * 0.12;
      const by = y + tw * 0.22 - (k % 2) * tw * 0.035;
      c.fillStyle = AGENDA.brick;
      c.strokeStyle = AGENDA.brickEdge;
      c.lineWidth = Math.max(0.5, tw * 0.012);
      c.fillRect(bx - tw * 0.075, by - tw * 0.04, tw * 0.15, tw * 0.08);
      c.strokeRect(bx - tw * 0.075, by - tw * 0.04, tw * 0.15, tw * 0.08);
    }
  }

  /**
   * 灯塔条幅竖着叠放的间距：布面连竹竿约占 0.34 格高；格子很小时文字有 7.5px 的下限，
   * 所以间距也不小于 11px，保证上下两条的字不会叠在一起。
   */

  protected drawBanner(x: number, y: number, tw: number, title: string, color: string) {
    const c = this.ctx;
    const w = this.bannerWidth(title);
    const h = tw * 0.27;
    c.strokeStyle = AGENDA.bannerPole;
    c.lineWidth = Math.max(0.6, tw * 0.018);
    c.beginPath();
    c.moveTo(x - w * 0.48, y - h * 0.72);
    c.lineTo(x - w * 0.48, y + h * 0.54);
    c.moveTo(x + w * 0.48, y - h * 0.72);
    c.lineTo(x + w * 0.48, y + h * 0.54);
    c.stroke();
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(x - w * 0.48, y - h * 0.56);
    c.lineTo(x + w * 0.48, y - h * 0.56);
    c.lineTo(x + w * 0.4, y + h * 0.44);
    c.lineTo(x, y + h * 0.24);
    c.lineTo(x - w * 0.4, y + h * 0.44);
    c.closePath();
    c.fill();
    c.fillStyle = AGENDA.bannerText;
    c.font = this.font(600, Math.max(7.5, tw * 0.105));
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(title.length > 8 ? title.slice(0, 7) + '…' : title, x, y - h * 0.03);
  }

  protected drawWoodpile(x: number, y: number, tw: number, step: 0 | 1 | 2 | 3) {
    if (!step) return;
    const c = this.ctx;
    const n = [0, 2, 4, 7][step];
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / 2);
      const side = k % 2 ? 1 : -1;
      const bx = x + side * tw * (0.08 + row * 0.02);
      const by = y - tw * (0.04 + row * 0.065);
      c.save();
      c.translate(bx, by);
      c.rotate(side * 0.1);
      c.fillStyle = CHORES_YARD.logs[row % 2];
      c.fillRect(-tw * 0.12, -tw * 0.035, tw * 0.24, tw * 0.07);
      c.restore();
    }
  }

  protected drawBroom(x: number, y: number, tw: number, moving: boolean) {
    const c = this.ctx;
    const swing = moving && !this.calm ? Math.sin(this.t * 5) * tw * 0.05 : 0;
    c.strokeStyle = CHORES_YARD.broomHandle;
    c.lineWidth = Math.max(0.8, tw * 0.025);
    c.beginPath();
    c.moveTo(x - tw * 0.08, y - tw * 0.13);
    c.lineTo(x + tw * 0.1 + swing, y - tw * 0.38);
    c.stroke();
    c.fillStyle = CHORES_YARD.broomHead;
    c.beginPath();
    c.moveTo(x - tw * 0.2 + swing, y - tw * 0.08);
    c.lineTo(x + tw * 0.02 + swing, y - tw * 0.08);
    c.lineTo(x + tw * 0.08 + swing, y + tw * 0.02);
    c.lineTo(x - tw * 0.24 + swing, y + tw * 0.02);
    c.closePath();
    c.fill();
  }

  protected drawDriftBottle(x: number, y: number, tw: number, title: string, index: number) {
    const c = this.ctx;
    const sway = this.calm ? 0 : Math.sin(this.t * 0.8 + index) * tw * 0.035;
    c.save();
    c.translate(x + sway, y);
    c.rotate(Math.sin(index * 2.1) * 0.15);
    c.fillStyle = BOTTLE.glass;
    c.strokeStyle = BOTTLE.edge;
    c.lineWidth = Math.max(0.7, tw * 0.018);
    c.beginPath();
    c.ellipse(0, 0, tw * 0.11, tw * 0.055, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = BOTTLE.cork;
    c.fillRect(-tw * 0.025, -tw * 0.075, tw * 0.05, tw * 0.04);
    c.fillStyle = BOTTLE.number;
    c.font = `700 ${Math.max(7, tw * 0.12)}px sans-serif`;
    c.textAlign = 'center';
    c.fillText(String(index + 1), 0, tw * 0.02);
    c.restore();
    void title;
  }

  /** 环境道具：先画一圈落地阴影，再按锚点贴图；带灯笼的道具夜里点灯 */
  /** 调用方先确认 propArt.ready(p.id)：没加载好的道具不入绘制队列，也不登记遮挡轮廓 */
  protected drawProp(p: PlacedProp, x: number, y: number, tw: number) {
    const width = tw * p.w;
    const { hw, top } = propBox(p.id, width);
    this.shadow(x + hw * 0.12, y, hw * 0.95, hw * 0.3, 0.16);
    this.propArt.draw(this.ctx, p.id, x, y, width);
    const lamp = PROP_LAMPS[p.id];
    if (lamp && this.lit) {
      const lx = x - hw + lamp[0] * hw * 2;
      const ly = y - top + lamp[1] * top;
      this.dot(lx, ly, Math.max(0.8, width * 0.12), withAlpha(LAMP.propOn, 0.9));
      this.lights.push([lx, ly, tw * 0.45, GLOW.warm]);
    }
  }

  protected drawBoat(x: number, y: number, tw: number, k: number) {
    const c = this.ctx;
    const bob = Math.sin(this.t * 1.6 + k * 1.3) * tw * 0.025;
    const roll = Math.sin(this.t * 1.1 + k) * 0.04;
    const s = tw * 0.42;
    // 船边的水纹
    c.strokeStyle = withAlpha(WHITE, 0.45);
    c.lineWidth = 1;
    c.beginPath();
    const rr = s * (0.62 + 0.08 * Math.sin(this.t * 1.6 + k * 1.3));
    c.ellipse(x, y + s * 0.1, rr, rr * 0.3, 0, 0, Math.PI * 2);
    c.stroke();
    y += bob;
    this.shadow(x, y + s * 0.08, s * 0.55, s * 0.16, 0.18);
    c.save();
    c.translate(x, y);
    c.rotate(roll);
    // 船身：两层木板
    this.poly(BOAT.hull, -s * 0.58, -s * 0.12, s * 0.58, -s * 0.12, s * 0.38, s * 0.1, -s * 0.38, s * 0.1);
    this.poly(BOAT.hullTop, -s * 0.58, -s * 0.12, s * 0.58, -s * 0.12, s * 0.48, -s * 0.02, -s * 0.48, -s * 0.02);
    c.strokeStyle = withAlpha(BOAT.seam, 0.4);
    c.lineWidth = Math.max(0.5, s * 0.02);
    c.beginPath();
    c.moveTo(-s * 0.45, s * 0.04);
    c.lineTo(s * 0.45, s * 0.04);
    c.stroke();
    c.fillStyle = BOAT.mast;
    c.fillRect(-s * 0.02, -s * 0.95, s * 0.04, s * 0.85);
    const sail = BOAT.sails[k % 3];
    this.poly(sail, s * 0.03, -s * 0.92, s * 0.44, -s * 0.2, s * 0.03, -s * 0.2);
    this.poly(shade(sail, -0.12), s * 0.03, -s * 0.92, s * 0.18, -s * 0.2, s * 0.03, -s * 0.2);
    this.poly(BOAT.pennants[k % 2], 0, -s * 0.95, -s * 0.18, -s * 0.9, 0, -s * 0.85);
    c.restore();
    if (this.lit) {
      this.dot(x - s * 0.04, y - s * 0.6, Math.max(0.8, s * 0.04), LAMP.on);
      this.lights.push([x - s * 0.04, y - s * 0.6, s * 0.7, GLOW.warm]);
    }
  }

  /** 端午的龙舟：绕岛划行；back 为 true 时只画岛背后那一段，否则画前面那一段 */
}
