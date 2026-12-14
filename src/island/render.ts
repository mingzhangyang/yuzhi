/**
 * Island Canvas orchestration.
 *
 * Viewport, interaction, simulation, and paint layers own their respective
 * state. This facade only owns the rAF lifecycle and frame composition.
 */
import { dayLight } from './ambience';
import { tileHash } from './map';
import type { Hit, LandmarkView, VillageView, Walker } from './render/model';
import { IslandEffectsPainter } from './render/paint/effects';
import { granaryHitOutline, granaryOcclusionOutlines } from './render/paint/structures';
import { islandProps, propOutline } from './render/props-layout';
import { isDeterioratingStageCue } from './render/simulation';
import { AGENDA, CUE, decayRoof, decayWall, GLOW, LAMP, PIER, PLASTER, SNOW, WHITE, withAlpha } from './render/palette';
import { HOUSE_SCALE, houseVariant, MARKER, personSize } from './render/style';
import { collapsedSlot, decayLook, houseBoarded, houseLit, houseSmokes, wallMaterial } from './render/visual-state';
import { hash, mix } from './render/utils';
import { cultivationOcclusionOutlines, cultivationOutline, drawCultivationArea } from './render/cultivation';
import { layoutLabels, placedLabelBounds, type LabelRequest } from './render/label-layout';

/** 以落地点为底边中点的矩形轮廓：半宽 w，向上高 h，向下延伸 below */
function rectOutline(x: number, y: number, w: number, h: number, below = 0): [number, number][] {
  return [
    [x - w, y + below],
    [x + w, y + below],
    [x + w, y - h],
    [x - w, y - h],
  ];
}

export type { AgendaView, ChoresView, Hit, LandmarkView, Light, Scene, SceneryInspection, Selection, VillageView, WalkerView } from './render/model';
export { mix, shade } from './render/utils';

export class IslandRenderer extends IslandEffectsPainter {
  private raf = 0;
  private last = 0;
  /** start() 之后为 true；stop() 是硬停，遮挡结束也不会自己恢复 */
  private running = false;
  /** 画面完全不可见（滚出视口等）的原因；部分遮挡时仍要重画可交互区域。 */
  private readonly hiddenBy = new Set<string>();

  constructor(canvas: HTMLCanvasElement, wrap: HTMLElement) {
    super(canvas, wrap);
    this.readTheme();
    this.bindInteraction();
    this.resize();
    // 地图滚出视口时不必每帧重画（手机上省电、不发热）；回到视口立刻恢复。
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (entry) this.setOccluded('offscreen', !entry.isIntersecting);
      }).observe(canvas);
    }
  }

  start() {
    this.running = true;
    this.schedule();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** 某个原因让画面看不见 / 重新看得见；所有原因都解除后才恢复动画 */
  setOccluded(reason: string, hidden: boolean) {
    if (hidden) this.hiddenBy.add(reason);
    else this.hiddenBy.delete(reason);
    if (this.hiddenBy.size) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else {
      this.schedule();
    }
  }

  private schedule() {
    if (!this.running || this.raf || this.hiddenBy.size) return;
    // 暂停期间的时间不补算：恢复后的第一帧 dt 为 0，小人不会瞬移。
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number) => {
    this.raf = 0;
    if (!this.running || this.hiddenBy.size) return;
    this.raf = requestAnimationFrame(this.frame);
    // 平时 30 帧（减少动效时 20 帧）；交互和过渡期间满帧。
    const gap = now < this.boostUntil ? 0 : 1000 / (this.calm ? 20 : 30);
    if (this.last && now - this.last < gap - 4) return;
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;
    this.t += dt;
    this.step(dt);
    this.draw();
  };

  private draw() {
    const s = this.scene;
    const v = this.view;
    const c = this.ctx;
    if (!v.w || !s) return;
    const a = this.amb;
    // 晚间结算时把画面拨到黄昏
    const shift = [0, 0.6, 0, -0.6][a.season];
    const hour = s.light === 'dusk' && s.hour >= 5.5 && s.hour < 17.5 ? 18.4 + shift : s.hour;
    this.day = dayLight(hour, a.season);
    c.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    c.clearRect(0, 0, v.w, v.h);
    const { tw } = v;
    const hw = tw / 2;
    const hh = tw / 4;
    const m = this.map;
    this.lights = [];

    if (a.fest.has('duanwu') && this.day.night < 0.6) this.drawDragonBoat(true);
    this.drawGround(s);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(this.ground, 0, 0);
    c.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);

    // 小溪的流水
    if (a.cover <= 0.6) {
      c.strokeStyle = withAlpha(WHITE, 0.45);
      c.lineWidth = Math.max(0.6, tw * 0.025);
      c.lineCap = 'round';
      c.beginPath();
      for (const t of m.water) {
        const [x, y] = this.iso(t.i, t.j);
        for (let k = 0; k < 2; k++) {
          const ph = (this.t * 0.35 + tileHash(t.i, t.j, 60 + k)) % 1;
          const px = x + (ph - 0.5) * hw * 0.9 * (k ? 1 : -1) * 0.5;
          const py = y + (ph - 0.5) * hh * 1.2;
          c.moveTo(px - hw * 0.12, py + hh * 0.04);
          c.lineTo(px + hw * 0.12, py - hh * 0.04);
        }
      }
      c.stroke();
    } else {
      // 结冰的溪面上几道裂纹
      c.strokeStyle = withAlpha(WHITE, 0.7);
      c.lineWidth = Math.max(0.5, tw * 0.015);
      c.beginPath();
      for (const t of m.water) {
        const [x, y] = this.iso(t.i, t.j);
        c.moveTo(x - hw * 0.3, y);
        c.lineTo(x, y - hh * 0.2);
        c.lineTo(x + hw * 0.2, y + hh * 0.1);
      }
      c.stroke();
    }

    // 码头栈桥与船
    const [di, dj] = m.pierDir;
    for (let k = 0; k <= m.pierLen; k++) {
      const pi = m.dock.i + di * (k + 0.2);
      const pj = m.dock.j + dj * (k + 0.2);
      const [x, y] = this.iso(pi, pj);
      const w = 0.28;
      const pa = this.iso(pi - w, pj - 0.5);
      const pb = this.iso(pi + w, pj - 0.5);
      const pc = this.iso(pi + w, pj + 0.5);
      const pd = this.iso(pi - w, pj + 0.5);
      // 桩子
      c.fillStyle = PIER.pile;
      c.fillRect(pd[0] - tw * 0.015, pd[1], tw * 0.03, tw * 0.16);
      c.fillRect(pc[0] - tw * 0.015, pc[1], tw * 0.03, tw * 0.16);
      this.poly(PIER.beam, pa[0], pa[1] + tw * 0.06, pb[0], pb[1] + tw * 0.06, pc[0], pc[1] + tw * 0.06, pd[0], pd[1] + tw * 0.06);
      this.poly(a.cover > 0.4 ? mix(MARKER.dock, SNOW, 0.6) : MARKER.dock, pa[0], pa[1], pb[0], pb[1], pc[0], pc[1], pd[0], pd[1]);
      // 木板缝
      c.strokeStyle = withAlpha(PIER.seam, 0.35);
      c.lineWidth = Math.max(0.5, tw * 0.012);
      c.beginPath();
      for (const f of [0.25, 0.5, 0.75]) {
        const l = this.iso(pi - w, pj - 0.5 + f);
        const r = this.iso(pi + w, pj - 0.5 + f);
        c.moveTo(l[0], l[1]);
        c.lineTo(r[0], r[1]);
      }
      c.stroke();
      if (k === m.pierLen) {
        // 栈桥尽头的灯
        c.fillStyle = LAMP.iron;
        c.fillRect(x - hw * 0.32, y - tw * 0.3, tw * 0.025, tw * 0.32);
        this.dot(x - hw * 0.32 + tw * 0.012, y - tw * 0.32, tw * 0.035, this.lit ? LAMP.on : LAMP.off);
        if (this.lit) this.lights.push([x - hw * 0.32 + tw * 0.012, y - tw * 0.32, tw * 0.6, GLOW.warm]);
      }
    }
    const ships = Math.min(8, s.dockShips);
    for (let k = 0; k < ships; k++) {
      const side = k % 2 === 0 ? 1 : -1;
      const along = Math.floor(k / 2);
      const [x, y] = this.iso(m.dock.i + side * 0.85, m.dock.j + 0.7 + along * 0.85);
      this.drawBoat(x, y, tw, k);
    }

    // 地块上的东西：建筑、树木与小人进同一个队列，按落地点的深度（i + j）排序后统一绘制，
    // 这样人走到房子或树后面时会被正确挡住。sort 是稳定的，同深度下保持地块原有顺序。
    const queue: { d: number; draw: () => void }[] = [];
    const occluders: typeof this.occluders = [];
    const put = (d: number, draw: () => void, ...polys: [number, number][][]) => {
      queue.push({ d, draw });
      for (const poly of polys) occluders.push({ d, poly });
    };
    const occupied = new Map<number, VillageView>();
    for (const vv of s.villages) occupied.set(vv.slot, vv);
    const lmAt = new Map<number, LandmarkView>();
    for (const l of s.landmarks) lmAt.set(l.index, l);
    const cultivationAt = new Map<string, (typeof s.cultivation)[number]>();
    for (const area of s.cultivation) {
      const site = m.cultivation[area.kind];
      cultivationAt.set(`${site.i},${site.j}`, area);
    }
    for (const t of m.all) {
      const [x, y] = this.iso(t.i, t.j);
      const d = t.i + t.j;
      if (t.type === 'mountain') put(d, () => this.drawMountain(x, y, t, tw), this.mountainOutline(x, y, t, tw));
      const cultivation = cultivationAt.get(`${t.i},${t.j}`);
      if (cultivation) {
        const depth = d + 0.08;
        queue.push({ d: depth, draw: () => drawCultivationArea(c, cultivation, x, y, tw, a.cover, this.t, this.calm) });
        // 不透明遮挡用实际画出来的地块和高物轮廓；宽松旧点击范围不能挡住可见小人。
        for (const poly of cultivationOcclusionOutlines(cultivation, x, y, tw, a.cover > 0.6)) {
          occluders.push({ d: depth, poly });
        }
        // 与遮挡轮廓同深度，放最后：点击/检查仍优先命中整个培育区目标。
        occluders.push({
          d: depth,
          poly: cultivationOutline(cultivation, x, y, tw),
          hit: { kind: 'cultivation', area: cultivation.kind },
          hitOnly: true,
        });
      }
      if (t === m.lighthouse) {
        put(d, () => {
          this.drawLighthouse(x, y, tw);
          for (const banner of this.lighthouseBannerLayout(s.lighthouseBanners)) {
            this.drawBanner(banner.x, banner.y, tw, banner.title, AGENDA.lighthouseBanner);
          }
        });
      }
      if (t === m.granary) {
        const ratio = this.shownGranaryRatio(s);
        queue.push({ d, draw: () => this.drawGranary(x, y, tw, ratio, s.granaryBusy) });
        // Opaque faces depend on the displayed door / sack state. The old larger
        // outline and rectangle remain click-only, never walker occluders.
        for (const poly of granaryOcclusionOutlines(x, y, tw, ratio, s.granaryBusy)) {
          occluders.push({ d, poly });
        }
        occluders.push({ d, poly: granaryHitOutline(x, y, tw), hit: { kind: 'granary' }, hitOnly: true });
      }
      if (t === m.chores) {
        put(d, () => {
          this.drawHouse(x + hw * 0.2, y - hh * 0.2, tw * 0.3, MARKER.chores, { wall: PLASTER.chores, deco: false, smoke: false, lamp: !!s.chores.live });
          this.drawWoodpile(x + hw * 0.55, y + hh * 0.22, tw, s.chores.woodpile);
          // 即将开始：扫帚靠在门口；进行中：扫帚动起来
          if (s.chores.live || s.chores.soon) this.drawBroom(x + hw * 0.72, y + hh * 0.12, tw, !!s.chores.live);
        }, ...this.houseOutline(x + hw * 0.2, y - hh * 0.2, tw * 0.3));
      }
      if (t.type === 'plaza' && t.village >= 0) {
        const vv = occupied.get(t.village);
        if (vv) {
          const agenda = vv.agenda;
          put(d, () => {
            this.drawWell(x, y, tw, vv, t);
            if (agenda?.ended) this.drawUnfiredBricks(x, y, tw, agenda.ended);
          }, ...this.wellOutline(x, y, tw));
          if (agenda) {
            // 告示牌和条幅立在井的左后方（villageAgendaAnchor：中心 −0.72, −0.72），按它们自己的落地点排深度；
            // 轮廓与 agendaHitAt 的范围一致，挡在小人前面时点击落到日程上。
            const [ax, ay] = this.villageAgendaAnchor(vv);
            const board = this.hasNoticeBoard(agenda);
            const banners = this.villageBannerLayout(vv);
            const outlines: [number, number][][] = banners.map((b) => rectOutline(b.x, b.y, b.w * 0.48, Math.max(tw * 0.2, 6), Math.max(tw * 0.15, 5)));
            if (board) outlines.push(rectOutline(ax, ay, tw * 0.16, tw * 0.15, tw * 0.15));
            put(d - 1.44, () => {
              if (board) this.drawNoticeBoard(ax, ay, tw, agenda);
              for (const b of banners) this.drawBanner(b.x, b.y, tw, b.title, vv.roof);
            }, ...outlines);
          }
        }
      }
      if (t.village >= 0 && t.slotIdx >= 0) {
        const vv = occupied.get(t.village);
        if (vv && t.slotIdx < vv.houses) {
          const g = this.grow.get(vv.projectId);
          const isNew = g && g.anim < 1 && t.slotIdx === vv.houses - 1;
          const k = isNew ? 0.3 + 0.7 * g!.anim : 1;
          // 衰败阶段的画法都在 visual-state.ts 的 DECAY_LOOK：屋顶褪色、炊烟减半、封窗、塌顶、杂草
          const roof = decayRoof(vv.roof, vv.stage, t.v);
          const collapsed = t.slotIdx === collapsedSlot(vv.projectId, vv.houses, vv.stage);
          const boarded = collapsed || houseBoarded(t.slotIdx, vv.stage);
          const material = wallMaterial(vv.projectId);
          const wall = decayWall(vv.stage, boarded, material);
          // 房屋样式：四坡顶居多，夹几座双坡顶、两层和带披屋的
          const variant = houseVariant(vv.projectId, t.slotIdx);
          const size = tw * HOUSE_SCALE * k;
          put(d, () => {
            this.drawHouse(x, y, size, roof, {
              wall,
              material,
              boarded,
              deco: vv.stage < 2,
              // 越冷清的村落，夜里亮灯、冒炊烟的人家越少
              lamp: houseLit(vv.projectId, t.slotIdx, vv.stage),
              smoke: houseSmokes(vv.projectId, t.slotIdx, vv.stage),
              variant,
              collapsed,
            });
            if (decayLook(vv.stage).weeds) this.drawWeeds(x - hw * 0.4, y + hh * 0.2, tw, t.i * 17 + t.j);
          }, ...this.houseOutline(x, y, size, variant, collapsed));
        }
      }
      const lm = t.landmark >= 0 ? lmAt.get(t.landmark) : undefined;
      if (lm) {
        const g = this.grow.get('lm:' + lm.projectId);
        const anim = g ? g.anim : 1;
        put(d, () => this.drawLandmark(x, y, tw, lm, anim, s.selected?.kind === 'project' && s.selected.id === lm.projectId));
        // 地标的轮廓既挡人，也是点击地标本身的范围：塔顶、风车帆、钟楼小旗都能点开项目
        for (const poly of this.landmarkOutline(x, y, tw, lm, anim)) occluders.push({ d, poly, hit: { kind: 'project', id: lm.projectId } });
        continue;
      }
      for (const tr of t.trees) {
        const tx = x + (tr.dx - tr.dy) * hw;
        const ty = y + (tr.dx + tr.dy) * hh;
        const ts = tw * 0.42 * tr.s;
        const seed = tileHash(t.i, t.j, 70 + Math.round(tr.dx * 100));
        put(d + tr.dx + tr.dy, () => this.drawTree(tx, ty, ts, tr.kind, seed), ...this.treeOutline(tx, ty, ts, tr.kind, seed));
      }
    }

    // 码头、村落广场和院落里的道具：按各自的落地点排深度，不透明，也登记遮挡轮廓
    // 贴图还没加载好（或加载失败）时既不画也不登记轮廓，免得一块看不见的道具挡住后面的小人；
    // ready() 第一次被问到时开始加载。
    for (const p of islandProps(m, s.villages, a.cover)) {
      // 过小的贴图会变成噪点，隐藏时也不注册遮挡。
      if (tw * p.w < 12 || !this.propArt.ready(p.id)) continue;
      const [x, y] = this.iso(p.i, p.j);
      put(p.i + p.j, () => this.drawProp(p, x, y, tw), propOutline(p.id, x, y, tw * p.w));
    }

    for (let k = 0; k < s.drifting.length; k++) {
      const [x, y] = this.driftBottleAnchor(k);
      this.drawDriftBottle(x, y, tw, s.drifting[k].title, k);
    }
    for (const bottle of this.pickedBottles) {
      c.save();
      c.globalAlpha = 1 - bottle.t / 0.4;
      this.drawDriftBottle(bottle.x, bottle.y - tw * 0.9 * (bottle.t / 0.4), tw, bottle.title, bottle.index);
      c.restore();
    }

    // 小人：和房子同一套比例。手机上保留一个能看清的下限，但不再比屋檐还高。
    const s0 = personSize(tw);
    let selW: [Walker, number, number] | null = null;
    for (const p of this.walkers.values()) {
      const [x, y] = this.iso(p.x, p.y);
      const selected = s.selected?.kind === 'task' && s.selected.id === p.id;
      if (selected) selW = [p, x, y];
      put(p.x + p.y, () => {
        if (selected) {
          c.strokeStyle = this.theme.accent;
          c.lineWidth = 2;
          c.beginPath();
          c.ellipse(x, y, s0 * 0.75, s0 * 0.32, 0, 0, Math.PI * 2);
          c.stroke();
        }
        this.drawPerson(x, y, s0, p, s.light === 'night' ? 0.88 : 1);
      });
    }
    queue.sort((a, b) => a.d - b.d);
    for (const item of queue) item.draw();
    this.occluders = occluders;
    if (a.fest.has('duanwu') && this.day.night < 0.6) this.drawDragonBoat(false);

    this.drawFocus();

    // 天空、天气与光线
    this.drawCloudShadows();
    this.drawBirds();
    this.drawAmbient();
    // 在透明的陆景背后铺海，海面和浪花保留自己的冷色。发光层最后画。
    c.save();
    c.globalCompositeOperation = 'destination-over';
    this.drawSea();
    c.restore();
    this.drawStars();
    this.drawMoon(s);
    this.drawFireflies();
    this.drawSkyLanterns();
    this.drawLights();
    this.drawSparks();
    this.drawDrifts();

    // 统一提示管线的非破坏性转场：阶段变差落灰，阶段变好散灰。
    for (const cue of this.stageCues) {
      const village = s.villages.find((v) => v.projectId === cue.projectId);
      if (!village) continue;
      const center = m.villages[village.slot].center;
      const [x, y] = this.iso(center.i, center.j);
      const k = Math.min(1, cue.t / 1.2);
      c.strokeStyle = isDeterioratingStageCue(cue) ? withAlpha(CUE.decline, (1 - k) * 0.5) : withAlpha(CUE.recover, (1 - k) * 0.65);
      c.lineWidth = Math.max(1, tw * 0.035);
      c.beginPath();
      c.ellipse(x, y - tw * 0.12, tw * (0.5 + k * 0.6), tw * (0.24 + k * 0.3), 0, 0, Math.PI * 2);
      c.stroke();
    }

    for (const ripple of this.bellRipples) {
      const [x, y] = this.iso(ripple.at.i, ripple.at.j);
      const k = Math.min(1, ripple.t / 1.2);
      c.strokeStyle = withAlpha(CUE.bell, (1 - k) * 0.82);
      c.lineWidth = Math.max(1, tw * 0.028);
      c.beginPath();
      c.ellipse(x, y - tw * 0.52, tw * (0.18 + k * 1.15), tw * (0.07 + k * 0.45), 0, 0, Math.PI * 2);
      c.stroke();
    }

    // 落砖时的光圈
    for (const pl of this.pulses) {
      const [x, y] = this.iso(pl.at.i, pl.at.j);
      const k = pl.t / 1.4;
      c.strokeStyle = withAlpha(CUE.pulse, (1 - k) * 0.9);
      c.lineWidth = 3;
      c.beginPath();
      c.ellipse(x, y, tw * (0.4 + k * 1.6), tw * (0.2 + k * 0.8), 0, 0, Math.PI * 2);
      c.stroke();
    }

    // 海雾：未结算的日子
    const fog = this.shownFog(s);
    if (fog > 0.01) {
      const [cx, cy] = this.iso(m.N / 2, m.N / 2);
      for (let k = 0; k < 9; k++) {
        const ang = hash('fog' + k) * Math.PI * 2 + this.t * 0.03 * (k % 2 ? 1 : -1);
        const rr = tw * (1.5 + hash('fr' + k) * 3.2);
        const x = cx + Math.cos(ang) * tw * 3.2 * hash('fd' + k) * 1.4 + Math.sin(this.t * 0.1 + k) * tw * 0.4;
        const y = cy + Math.sin(ang) * tw * 1.6 * hash('fe' + k) * 1.4;
        const g = c.createRadialGradient(x, y, 0, x, y, rr * 2);
        const al = 0.55 * fog;
        g.addColorStop(0, withAlpha(CUE.fog, al));
        g.addColorStop(1, withAlpha(CUE.fog, 0));
        c.fillStyle = g;
        c.fillRect(x - rr * 2, y - rr * 2, rr * 4, rr * 4);
      }
      c.fillStyle = withAlpha(CUE.fogVeil, 0.18 * fog);
      c.fillRect(0, 0, v.w, v.h);
    }

    // 标签：先收集，再按优先级避让，最后按优先级从低到高画（重要的压在上面）
    const sel = s.selected;
    // 手机上没放大时，标签收成小号胶囊（compactLabels），选中的那个照常显示
    const compact = this.compactLabels();
    const labels: (LabelRequest & { hit: NonNullable<Hit>; draw: (dy: number) => void })[] = [];
    const want = (
      id: string, hit: NonNullable<Hit>, x: number, y: number, text: string, dot: string | null,
      hl: boolean, muted: boolean, small: boolean, priority: number, optional = false, level?: number,
    ) => {
      const { bw, bh } = this.labelBox(text, !!dot, small, level);
      labels.push({
        id, hit, x, y, w: bw, h: bh,
        priority: hl ? 100 : priority,
        optional: optional && !hl,
        draw: (dy) => this.label(x, y + dy, text, dot, hl, muted, small, level),
      });
    };
    for (const vv of s.villages) {
      const [x, y] = this.villageLabelBase(vv);
      const shown = this.villageLabel(vv);
      want(`village:${vv.projectId}`,
        this.labelIsAgendaEntry(vv) ? { kind: 'agenda', target: vv.projectId } : { kind: 'project', id: vv.projectId },
        x, y, shown.text, vv.roof, sel?.kind === 'project' && sel.id === vv.projectId, vv.stage >= 2, shown.compact, 50);
    }
    for (const area of s.cultivation) {
      const site = m.cultivation[area.kind];
      const [x, y] = this.iso(site.i, site.j);
      want(`cultivation:${area.kind}`, { kind: 'cultivation', area: area.kind }, x, y - tw * 0.62, area.name, null, false, false, compact, 20, true, area.level);
    }
    {
      const [x, y] = this.iso(m.dock.i + 0.2, m.dock.j + m.pierLen + 0.6);
      want('dock', { kind: 'dock' }, x, y + tw * 0.2, s.dockLabel, null, sel?.kind === 'dock', false, compact && sel?.kind !== 'dock', 40);
      const [gx, gy] = this.iso(m.granary.i, m.granary.j);
      want('granary', { kind: 'granary' }, gx, gy + tw * 0.32, s.granaryLabel, MARKER.granary, sel?.kind === 'granary', false, compact && sel?.kind !== 'granary', 40);
      const ch = s.chores;
      if (ch.count || ch.live || ch.soon || ch.later || ch.ended) {
        const [cx2, cy2] = this.iso(m.chores.i, m.chores.j);
        want('chores', { kind: 'chores' }, cx2, cy2 + tw * 0.3, this.choresLabelText(ch), MARKER.chores, sel?.kind === 'chores', true, compact && sel?.kind !== 'chores', 30);
      }
    }
    for (const l of s.landmarks) {
      const site = m.landmarks[l.index];
      if (!site) continue;
      const hl = sel?.kind === 'project' && sel.id === l.projectId;
      if (!hl && v.zoom < 1.4) continue;
      const [x, y] = this.iso(site.i, site.j);
      want(`landmark:${l.projectId}`, { kind: 'project', id: l.projectId }, x, y - tw * 0.95, l.name, l.roof, hl, !hl, false, 10, true);
    }
    const bounds = placedLabelBounds(labels, layoutLabels(labels));
    this.placedLabels.clear();
    for (const q of labels.slice().sort((a, b) => a.priority - b.priority)) {
      const placed = bounds.get(q.id);
      if (!placed) continue;
      this.placedLabels.set(q.id, { bounds: placed, hit: q.hit });
      q.draw(placed.y - q.y);
    }
    if (selW) {
      const [p, x, y] = selW;
      c.font = this.font(600, tw < 30 ? 10.5 : 12);
      const txt = p.title.length > 16 ? p.title.slice(0, 15) + '…' : p.title;
      const w2 = this.textWidth(c.font, txt);
      const bw = w2 + 14;
      const bh = tw < 30 ? 18 : 20;
      const ly = y - s0 * 1.6 - bh / 2 - 2;
      c.fillStyle = this.theme.accent;
      this.rrect(x - bw / 2, ly - bh / 2, bw, bh, 6);
      c.fill();
      c.fillStyle = this.theme.accentInk;
      c.textAlign = 'center';
      c.fillText(txt, x, ly + 0.5);
    }
  }
}
