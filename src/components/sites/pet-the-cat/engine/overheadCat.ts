/**
 * 俯视猫体核心动力学模型：呼吸、抖耳、抬头偏移、胸肩弹簧、毛流梳理记忆、长毛护毛流与体格比例变形。
 */

import { BareSkin } from "./bareSkin";
import { CatTail } from "./catTail";
import { CoatOutline } from "./coatOutline";
import { CoatSurface, type PreparedSurfaceData } from "./coatSurface";
import type { LoadedPhoto } from "./photoLoader";
import { TailPhoto } from "./tailPhoto";
import { TailSocket } from "./tailSocket";
import type {
  CatStimulus,
  CatTipState,
  CatVertex,
  CoatEdgeProvider,
  ContactPad,
  EdgeSample,
  PointUV,
  ReachResult,
  ScreenPad,
  StrokeInput,
  TailPoint,
  ViewMetrics,
} from "./types";

const SPINE = 0.48;
const METRIC = 935 / 1517;
const NX = 76;
const NY = 48;
const LONG_COATS = new Set(["ragdoll", "siberian", "norwegian"]);

function clamp(n: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, n));
}

function smooth(a: number, b: number, x: number): number {
  const f = clamp((x - a) / (b - a));
  return f * f * (3 - 2 * f);
}

function follow(x: number, target: number, dt: number, tau: number): number {
  return x + (target - x) * -Math.expm1(-dt / tau);
}

function bell(x: number, y: number): number {
  return Math.exp(-x * x - y * y);
}

function skullAt(u: number): number {
  return 1 - smooth(0.238, 0.353, u);
}

function skinTravel(skull: number): number {
  return 1 - 0.34 * skull;
}

function widthWeight(u: number): number {
  const cheeks = 0.15 * smooth(0.11, 0.18, u);
  const neck = 0.4 * smooth(0.212, 0.3, u);
  const shoulders = 0.45 * smooth(0.27, 0.44, u);
  return (cheeks + neck + shoulders) * (1 - smooth(0.56, 0.744, u));
}

function napeTaper(u: number): number {
  return 0.12 * smooth(0.153, 0.212, u) * (1 - smooth(0.227, 0.348, u));
}

function guardHairFlow(surface: CoatSurface, vertices: CatVertex[]): Float32Array {
  const src = surface.src;
  const w = surface.sw;
  const h = surface.sh;
  const flow = new Float32Array(vertices.length * 2);
  if (!src) return flow;
  const step = Math.max(2, Math.round(w * 0.006));

  for (let i = 0; i < vertices.length; i++) {
    const { x: u, y: v, pile } = vertices[i];
    if (!pile) continue;
    const x = Math.round(u * (w - 1));
    const y = Math.round(v * (h - 1));
    if (src[4 * (y * w + x) + 3] < 64) continue;
    let xx = 0;
    let xy = 0;
    let yy = 0;
    for (let j = -2; j <= 2; j++) {
      for (let k = -2; k <= 2; k++) {
        const px = x + k * step;
        const py = y + j * step;
        if (px < 1 || py < 1 || px >= w - 1 || py >= h - 1) continue;
        const n = 4 * (py * w + px);
        if (src[n + 3] < 230) continue;
        const dx = src[n + 5] - src[n - 3];
        const dy = src[n + 4 * w + 1] - src[n - 4 * w + 1];
        const weight = 6 - Math.abs(j) - Math.abs(k);
        xx += dx * dx * weight;
        xy += dx * dy * weight;
        yy += dy * dy * weight;
      }
    }
    const side = clamp((v - 0.48) * 2.8, -1, 1);
    const angle = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
    let tx = Math.cos(angle);
    let ty = Math.sin(angle);
    if (tx + side * ty < 0) {
      tx = -tx;
      ty = -ty;
    }
    const coherence = (0.74 * Math.hypot(xx - yy, 2 * xy)) / (xx + yy + 90);
    tx = 1 + (tx - 1) * coherence;
    ty = side + (ty - side) * coherence;
    const len = Math.hypot(tx, ty);
    tx /= len;
    ty /= len;
    const sweep = Math.sin(11 * u + 28 * v + 1.4 * Math.sin(9 * u - 6 * v));
    const back = -0.011 + 0.0025 * sweep;
    const cross = 0.0045 * sweep;
    flow[2 * i] = back * tx - cross * ty;
    flow[2 * i + 1] = (back * ty + cross * tx) / METRIC;
  }
  return flow;
}

interface CatMotionState {
  x: number;
  y: number;
  load: number;
  loadV: number;
  bulk: number;
  bulkV: number;
  lift: number;
  liftV: number;
  head: number;
  shearX: number;
  shearY: number;
  shearVX: number;
  shearVY: number;
  shoulderX: number;
  shoulderY: number;
  axisX: number;
  axisY: number;
  length: number;
  width: number;
  dirX: number;
  dirY: number;
  glide: number;
  pads: ContactPad[];
  held: number;
  tail: number;
  active: boolean;
  breath: number;
  earTurn1: number;
  earTurn2: number;
  headAngle: number;
  headC: number;
  headS: number;
  nap: number;
}

type SpringKeys = "load" | "bulk" | "lift" | "shearX" | "shearY";
type SpringVelKeys = "loadV" | "bulkV" | "liftV" | "shearVX" | "shearVY";

function spring(
  s: CatMotionState,
  name: SpringKeys,
  vname: SpringVelKeys,
  target: number,
  dt: number,
  hz: number,
  damp: number
): void {
  const n = Math.max(1, Math.ceil(160 * dt));
  const h = dt / n;
  const w = 2 * Math.PI * hz;
  for (let i = 0; i < n; i++) {
    s[vname] += (w * w * (target - s[name]) - 2 * w * damp * s[vname]) * h;
    s[name] += h * s[vname];
  }
}

function createNeutralState(): CatMotionState {
  return {
    x: 0.35,
    y: 0.47,
    load: 0,
    loadV: 0,
    bulk: 0,
    bulkV: 0,
    lift: 0,
    liftV: 0,
    head: 0,
    shearX: 0,
    shearY: 0,
    shearVX: 0,
    shearVY: 0,
    shoulderX: 0,
    shoulderY: 0,
    axisX: 0.54,
    axisY: 0.84,
    length: 0.044,
    width: 0.06,
    dirX: 1,
    dirY: 0,
    glide: 0,
    pads: [],
    held: 0,
    tail: 0,
    active: false,
    breath: 0,
    earTurn1: 0,
    earTurn2: 0,
    headAngle: 0,
    headC: 0,
    headS: 0,
    nap: 0,
  };
}

interface SwishBeat {
  start: number;
  length: number;
  attack: number;
  peak: number;
}

interface TailGestureState {
  age: number;
  duration: number;
  delay: number;
  turn: number;
  second: number;
  beats: SwishBeat[] | null;
  count: number;
}

function swishBeats(count: number): SwishBeat[] {
  const beats: SwishBeat[] = [];
  let end = 0;
  for (let i = 0; i < count; i++) {
    const length = (i === 0 ? 1.08 : 0.85) + 0.3 * Math.random();
    const peak = (i === 0 ? 0.9 : i === 1 ? 0.76 : 0.52) + 0.1 * Math.random();
    beats.push({ start: end, length, attack: 0.4 + 0.14 * Math.random(), peak });
    end += length;
  }
  return beats;
}

function swishAt(beats: SwishBeat[], time: number): number {
  for (const beat of beats) {
    if (time < beat.start) return 0;
    const f = (time - beat.start) / beat.length;
    if (f < 1) {
      return beat.peak * (f < beat.attack ? smooth(0, beat.attack, f) : 1 - smooth(beat.attack, 1, f));
    }
  }
  return 0;
}

interface PreparedCatCache {
  surface: PreparedSurfaceData;
  pile: Float32Array;
  pale: Float32Array;
  guardFlow: Float32Array | null;
  outline: CoatOutline;
  activeVerts: Uint16Array;
  tailMetrics: Array<{ r: number; upperFur: number }>;
  tailBase: TailPoint;
  tailPixels: ImageData | null;
}

/** 俯视猫咪完整实体：统筹猫体曲面、轮廓吸附、尾巴物理、毛发梳理和呼吸/抖耳动画。 */
export class OverheadCat implements CoatEdgeProvider {
  body: HTMLCanvasElement;
  surface: CoatSurface;
  canvas: HTMLCanvasElement;
  ink: CanvasRenderingContext2D;
  tail: CatTail;
  tailPhoto: TailPhoto;
  state: CatMotionState;
  time = 0;
  widthSetting = 1;
  thickness = 1;
  longCoat = false;
  skin: BareSkin | null = null;
  hasMesh = false;
  combTravel = 0.46;
  combRelax = 0.43;
  guardFlow: Float32Array | null = null;
  guardBase: Float32Array | null = null;
  outline: CoatOutline | null = null;
  tailBase: TailPoint;

  vertices: CatVertex[] = [];
  activeVerts: Uint16Array;
  xy: Float32Array;
  light: Float32Array;
  trail: Float32Array;
  combX: Float32Array;
  combY: Float32Array;
  raised: Float32Array;
  out = new Float64Array(4);
  tip: CatTipState = { u: 0.35, v: 0.47, load: 0, lift: 0, depth: 0 };
  socket: TailSocket;
  private readonly coatCache = new Map<string, PreparedCatCache>();
  gesture: TailGestureState = {
    age: 0,
    duration: 0,
    delay: 0,
    turn: 0,
    second: 0,
    beats: null,
    count: 0,
  };

  constructor(canvas: HTMLCanvasElement) {
    this.body = document.createElement("canvas");
    this.surface = new CoatSurface(this.body, NX, NY);
    this.canvas = canvas;
    const ink = canvas.getContext("2d");
    if (!ink) throw new Error("2D context unavailable for OverheadCat");
    this.ink = ink;
    this.tail = new CatTail();
    this.tailPhoto = new TailPhoto();
    this.state = createNeutralState();
    this.xy = new Float32Array(2 * (NX + 1) * (NY + 1));
    this.light = new Float32Array(this.xy.length);
    this.trail = new Float32Array(this.xy.length / 2);
    this.combX = new Float32Array(this.trail.length);
    this.combY = new Float32Array(this.trail.length);
    for (let j = 0; j <= NY; j++) {
      for (let i = 0; i <= NX; i++) {
        this.vertices.push(this.weights(i / NX, j / NY));
      }
    }
    this.activeVerts = new Uint16Array(this.vertices.length);
    for (let i = 0; i < this.vertices.length; i++) this.activeVerts[i] = i;
    this.raised = new Float32Array(this.vertices.length);
    this.socket = new TailSocket(this.tail, this.vertices);
    this.tailBase = this.tail.point(0);
    this.reset();
  }

  /** 返回最终合成了猫尾与猫身的画布（WebGL 启用时直接复用同通道 WebGL 画布，省去 2D 中转层）。 */
  get outputCanvas(): HTMLCanvasElement {
    return this.surface.gl ? this.body : this.canvas;
  }

  private buildActiveVerts(src: Uint8ClampedArray, sw: number, sh: number): Uint16Array {
    const stride = NX + 1;
    const flags = new Uint8Array(this.vertices.length);
    const padX = Math.max(2, Math.ceil((2.5 * sw) / NX));
    const padY = Math.max(2, Math.ceil((2.5 * sh) / NY));

    for (let gy = 0; gy <= NY; gy++) {
      const cy = Math.round((gy * (sh - 1)) / NY);
      const y0 = Math.max(0, cy - padY);
      const y1 = Math.min(sh - 1, cy + padY);
      for (let gx = 0; gx <= NX; gx++) {
        const cx = Math.round((gx * (sw - 1)) / NX);
        const x0 = Math.max(0, cx - padX);
        const x1 = Math.min(sw - 1, cx + padX);
        let hit = false;
        for (let py = y0; py <= y1 && !hit; py += 2) {
          let idx = (py * sw + x0) * 4 + 3;
          for (let px = x0; px <= x1; px += 2, idx += 8) {
            if (src[idx] > 0) {
              hit = true;
              break;
            }
          }
        }
        if (hit) flags[gy * stride + gx] = 1;
      }
    }

    // 显式保留尾根耦合楔形顶点及一环邻域，确保臀尾衔接零误差
    for (const w of this.socket.wedge) {
      const vi = w.j >> 1;
      const gx = vi % stride;
      const gy = (vi / stride) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny > NY) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx > NX) continue;
          flags[ny * stride + nx] = 1;
        }
      }
    }

    let count = 0;
    for (let i = 0; i < flags.length; i++) {
      if (flags[i]) count++;
    }
    const list = new Uint16Array(count);
    let ptr = 0;
    for (let i = 0; i < flags.length; i++) {
      if (flags[i]) list[ptr++] = i;
    }
    return list;
  }

  private initRestVertices(): void {
    const o = this.out;
    for (let i = 0; i < this.vertices.length; i++) {
      this.move(this.vertices[i], 0, o);
      const j = i * 2;
      this.xy[j] = o[0];
      this.xy[j + 1] = o[1];
      this.light[j] = o[2];
      this.light[j + 1] = 0;
    }
  }

  reset(): void {
    this.state = createNeutralState();
    this.time = 0;
    this.tip.depth = 0;
    this.hasMesh = false;
    this.trail.fill(0);
    this.combX.fill(0);
    this.combY.fill(0);
    this.raised.fill(0);
    this.tail.reset();
    this.gesture = { age: 0, duration: 0, delay: 0, turn: 0, second: 0, beats: null, count: 0 };
    this.tick(1 / 60, null, false);
    this.tailPose(1 / 60);
    this.initRestVertices();
  }

  setCat(
    body: LoadedPhoto,
    tailPhoto: LoadedPhoto,
    key: string,
    rasterWidth: number,
    mobileMode = false
  ): void {
    const long = (this.longCoat = LONG_COATS.has(key));
    const guards = key === "norwegian";
    this.skin = key === "sphynx" ? new BareSkin() : null;
    this.combTravel = long ? 0.57 : 0.46;
    this.combRelax = long ? 0.59 : 0.43;

    // WebGL 始终上传 100% 原始高分辨率猫照片，仅移动端适当降低后台纤维法线计算尺寸以提速切猫
    const glAnalysisWidth = mobileMode ? 640 : 970;
    const cacheKey = `${key}:${this.surface.gl ? glAnalysisWidth : rasterWidth}`;
    const cached = this.coatCache.get(cacheKey);

    if (cached) {
      // LRU 刷新位置并直接恢复，切回已访问猫种耗时 < 15ms
      this.coatCache.delete(cacheKey);
      this.coatCache.set(cacheKey, cached);

      this.surface.applyPrepared(cached.surface);
      this.reset();
      for (let i = 0; i < this.vertices.length; i++) {
        const v = this.vertices[i];
        v.pile = cached.pile[i];
        v.pale = cached.pale[i];
        v.napeOffset = this.skin ? (SPINE - v.y) * napeTaper(v.x) : 0;
      }
      this.activeVerts = cached.activeVerts;
      this.guardFlow = cached.guardFlow;
      this.guardBase = guards ? new Float32Array(this.xy.length) : null;
      this.outline = cached.outline;
      this.setThickness(this.widthSetting, true);

      this.tail.applyCachedPhoto(tailPhoto, cached.tailMetrics, Boolean(this.skin));
      if (this.surface.gl) {
        this.surface.uploadTail(tailPhoto);
      } else if (cached.tailPixels) {
        this.tailPhoto.setSections(cached.tailPixels, this.tail.nodes);
      }
      this.tailBase = cached.tailBase;
      this.initRestVertices();
      return;
    }

    const preparedSurface = this.surface.setImage(
      body,
      rasterWidth,
      long && !guards,
      !long && !this.skin,
      glAnalysisWidth
    );
    this.reset();

    const pileArr = new Float32Array(this.vertices.length);
    const paleArr = new Float32Array(this.vertices.length);
    const src = this.surface.src;
    const sw = this.surface.sw;
    const sh = this.surface.sh;
    if (src) {
      for (let i = 0; i < this.vertices.length; i++) {
        const v = this.vertices[i];
        const x = Math.min(sw - 1, Math.floor(v.x * sw));
        const y = Math.min(sh - 1, Math.floor(v.y * sh));
        const bodyPile = 1 - smooth(0.735, 0.812, v.x);
        const pile = long
          ? smooth(0.15, 0.29, v.x) * bodyPile
          : (0.17 + 0.83 * smooth(0.17, 0.34, v.x)) * bodyPile * (1 - Math.max(v.ear1, v.ear2));
        v.pile = pile;
        pileArr[i] = pile;
        v.napeOffset = this.skin ? (SPINE - v.y) * napeTaper(v.x) : 0;
        const green = src[4 * (y * sw + x) + 1];
        const pale = long
          ? smooth(130, 205, green)
          : key === "siam"
            ? smooth(56, 172, green)
            : Number(key === "shiro");
        v.pale = pale;
        paleArr[i] = pale;
      }
      this.activeVerts = this.buildActiveVerts(src, sw, sh);
    }

    this.guardFlow = guards ? guardHairFlow(this.surface, this.vertices) : null;
    this.guardBase = guards ? new Float32Array(this.xy.length) : null;
    this.outline = new CoatOutline(this.surface);
    this.setThickness(this.widthSetting, true);

    const tailPixels = this.tail.setPhoto(tailPhoto, long ? 0.064 : 0.041, Boolean(this.skin));
    const tailMetrics = this.tail.nodes.map((n) => ({ r: n.r, upperFur: n.upperFur }));
    if (this.surface.gl) {
      this.surface.uploadTail(tailPhoto);
    } else {
      this.tailPhoto.setSections(tailPixels, this.tail.nodes);
    }

    let lo = 0;
    let hi = 0.5;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      const p = this.tail.point(mid);
      if (this.restZone(p.u, p.v)) lo = mid;
      else hi = mid;
    }
    this.tailBase = this.tail.point((lo + hi) / 2);
    this.initRestVertices();

    // 控制 LRU 容量上限，避免移动端常驻过多位图内存
    const maxCache = mobileMode ? 5 : 8;
    if (this.coatCache.size >= maxCache) {
      const oldestKey = this.coatCache.keys().next().value;
      if (oldestKey !== undefined) this.coatCache.delete(oldestKey);
    }
    this.coatCache.set(cacheKey, {
      surface: preparedSurface,
      pile: pileArr,
      pale: paleArr,
      guardFlow: this.guardFlow,
      outline: this.outline,
      activeVerts: this.activeVerts,
      tailMetrics,
      tailBase: this.tailBase,
      tailPixels: this.surface.gl ? null : tailPixels,
    });
  }

  tailBaseX(): number {
    const p = this.tailBase;
    return this.hasMesh ? this.surface.sample(this.xy, p.u, p.v, 0) : p.u;
  }

  setThickness(ratio: number, newOutline = false): void {
    if (!Number.isFinite(ratio)) return;
    this.widthSetting = clamp(ratio, 0.8, 1.4);
    let next = this.widthSetting;
    if (this.skin) {
      next = next <= 1 ? 0.8 * next : 0.8 * Math.pow(1.4 / 0.8, (next - 1) / (1.4 - 1));
    }
    const delta = next - this.thickness;
    if (!delta && !newOutline) return;
    this.thickness = next;
    this.outline?.fitNeck(this);
    this.surface.inverseIterations = next > 1.22 || next < 0.8 ? 7 : 3;
    if (this.hasMesh) {
      for (let i = 0; i < this.vertices.length; i++) {
        this.xy[2 * i + 1] += delta * this.vertices[i].spread;
      }
    }
  }

  widthScale(u: number): number {
    return 1 + (this.thickness - 1) * widthWeight(u) - (this.skin ? napeTaper(u) : 0);
  }

  neckWeight(u: number): number {
    return smooth(0.115, 0.165, u) * (1 - smooth(0.373, 0.455, u));
  }

  restY(u: number, v: number): number {
    return SPINE + (v - SPINE) * this.widthScale(u);
  }

  weights(x: number, y: number): CatVertex {
    const head = (1 - smooth(0.21, 0.365, x)) * (1 - smooth(0.15, 0.24, Math.abs(y - 0.49)));
    const chest = bell((x - 0.365) / 0.167, (y - 0.48) / 0.31);
    const ear1 = bell((x - 0.132) / 0.046, (y - 0.331) / 0.078);
    const ear2 = bell((x - 0.123) / 0.051, (y - 0.608) / 0.056);
    return {
      x,
      y,
      head,
      chest,
      ear1,
      ear2,
      napeOffset: this.skin ? (SPINE - y) * napeTaper(x) : 0,
      spread: (y - SPINE) * widthWeight(x),
      travel: skinTravel(skullAt(x)),
      pile: 0,
      pale: 0,
    };
  }

  alpha(u: number, v: number): number {
    if (u < 0 || u >= 1 || v < 0 || v >= 1 || !this.surface.src) return 0;
    const { sw, sh, src } = this.surface;
    return src[4 * ((u * sw | 0) + (v * sh | 0) * sw) + 3];
  }

  restZone(u: number, v: number): "head" | "back" | null {
    if (this.alpha(u, v) < 48) return null;
    return u < 0.282 ? "head" : "back";
  }

  unmap(u: number, v: number): { u: number; v: number; zone: "head" | "back" | null } {
    const scale = this.thickness === 1 && !this.skin ? 1 : this.widthScale(u);
    let x = u;
    let y = scale === 1 ? v : SPINE + (v - SPINE) / scale;
    if (!this.hasMesh || u < 0 || v < 0 || u > 1 || v > 1) {
      return { u: x, v: y, zone: this.restZone(x, y) };
    }
    for (let i = 0; i < 5; i++) {
      const dx = u - this.surface.sample(this.xy, x, y, 0);
      const dy = v - this.surface.sample(this.xy, x, y, 1);
      x += clamp(dx, -0.045, 0.045);
      y += clamp(dy / scale, -0.07, 0.07);
      if (Math.abs(dx) + Math.abs(dy) < 0.00015) break;
    }
    return { u: x, v: y, zone: this.restZone(x, y) };
  }

  reach(
    p: PointUV,
    margin: number,
    upperMargin = margin,
    bodyOnly = false,
    upperNeckExtra = 0
  ): ReachResult | null {
    if (!this.outline) return null;
    const body = this.unmap(p.u, p.v);
    const neck = this.neckWeight(p.u);
    if (body.zone && (!neck || Math.abs(body.v - SPINE) < 0.07)) {
      return { u: p.u, v: p.v, zone: body.zone };
    }
    const guide = neck ? this.neckContact(p, margin, upperMargin, upperNeckExtra) : null;
    if (guide && neck === 1) {
      return guide.gap > 0
        ? null
        : {
            u: p.u,
            v: guide.v,
            zone: body.zone ?? (body.u < 0.282 ? "head" : "back"),
            snapped: guide.snapped,
          };
    }
    if (body.zone) {
      return {
        u: p.u,
        v: guide ? p.v + neck * (guide.v - p.v) : p.v,
        zone: body.zone,
        snapped: guide?.snapped,
      };
    }
    const tail = bodyOnly ? null : this.tail.closest(p.u, p.v);
    const outside = tail ? tail.distance - tail.radius : Infinity;
    if (tail && outside <= 0 && tail.at > 0.08) return { u: p.u, v: p.v, zone: "tail" };
    const rim = this.outline.near(this, p.u, p.v);
    if (tail && tail.at > 0.08 && outside <= margin && (!rim || outside < rim.distance)) {
      const f = (tail.radius * 0.82) / Math.max(0.0001, tail.distance);
      return {
        u: tail.u + (p.u - tail.u) * f,
        v: tail.v + (p.v - tail.v) * f,
        zone: "tail",
        snapped: true,
      };
    }
    if (!rim || rim.u === undefined || rim.v === undefined || rim.restDistance === undefined || !rim.zone) {
      return null;
    }
    const above = ((rim.v - p.v) * METRIC) / Math.max(0.0001, rim.distance);
    const upper = smooth(0.12, 0.78, above) * smooth(0.02, 0.68, rim.ny);
    let gap = Math.min(rim.distance, rim.restDistance) - (margin + (upperMargin - margin) * upper);
    let u = rim.u + rim.nx * 0.0025;
    let v = rim.v + (rim.ny * 0.0025) / METRIC;
    if (guide) {
      gap += (guide.gap - gap) * neck;
      u += (p.u - u) * neck;
      v += (guide.v - v) * neck;
    }
    return gap > 0 ? null : { u, v, zone: rim.zone, snapped: true };
  }

  neckContact(
    p: PointUV,
    margin: number,
    upperMargin: number,
    upperNeckExtra = 0
  ): { v: number; gap: number; snapped: boolean } | null {
    if (!this.outline) return null;
    const upper = p.v < SPINE;
    const edge = upper ? this.outline.topNeck : this.outline.bottomNeck;
    if (!edge) return null;
    const { side, limit, seat } = edge;
    const extra = upper ? upperNeckExtra : 0;
    const reach = (upper ? upperMargin : margin) + 0.55 * margin + extra;
    const outside = (seat - p.v) * side * METRIC;
    const d = 0.0025 + outside;
    const band = 0.008;
    const push = d <= -band ? 0 : d >= band ? d : ((d + band) ** 2) / (4 * band);
    const glide = extra
      ? Math.min(extra * 0.16, 0.007, (seat - limit) * METRIC) * smooth(0, 0.045 + extra, outside)
      : 0;
    return {
      v: p.v + (side * (push - glide)) / METRIC,
      gap: (limit - p.v) * side * METRIC - reach,
      snapped: push > 0,
    };
  }

  handEdge(u: number, v: number, padU: number, padV: number): EdgeSample | null {
    if (!this.outline) return null;
    const edge = padV < SPINE ? this.outline.topNeck : this.outline.bottomNeck;
    const neck = this.neckWeight(padU);
    const blend = edge ? neck * (1 - smooth(0.025, 0.067, (padV - edge.seat) * edge.side * METRIC)) : 0;
    if (!blend || !edge) return this.outline.near(this, u, v);
    let distance = (v - edge.seat) * edge.side * METRIC;
    let angle = 0;
    if (blend < 1) {
      const rim = this.outline.near(this, u, v);
      if (rim) {
        angle = (1 - blend) * Math.atan2(rim.nx, rim.ny * edge.side);
        distance += (1 - blend) * ((rim.inside ? rim.distance : -rim.distance) - distance);
      }
    }
    return {
      nx: Math.sin(angle),
      ny: edge.side * Math.cos(angle),
      distance: Math.abs(distance),
      inside: distance >= 0,
    };
  }

  upperPadDrop(view: ViewMetrics, pad: PointUV, pads: ScreenPad[]): number {
    const top = this.outline?.topNeck;
    const src = this.surface.src;
    if (!top || !src) return 0;
    const neck = this.neckWeight(pad.u) * (1 - smooth(0, 0.045, (pad.v - top.seat) * METRIC));
    if (!neck) return 0;
    const { sw, sh } = this.surface;
    const stride = 4 * sw;
    const inset = Math.max(1, view.w * 0.003);
    let drop = view.w * 0.035;
    for (let i = 0; i < 4; i++) {
      const finger = pads[i];
      const hit = this.unmap((finger.x - view.x) / view.w, (finger.y - inset - view.y) / view.h);
      if (hit.u < 0 || hit.u >= 1) continue;
      const pxPerRow = (view.h * this.widthScale(hit.u)) / sh;
      const y = hit.v * sh;
      const first = Math.floor(y);
      const inside = Math.ceil(inset / pxPerRow);
      const end = Math.min(sh - 1 - inside, Math.ceil(y + drop / pxPerRow));
      const column = 4 * Math.floor(hit.u * sw) + 3;
      for (let row = Math.max(0, first); row <= end; row++) {
        const pixel = row * stride + column;
        if (src[pixel] < 112 || src[pixel + inside * stride] < 112) continue;
        if (row === first) return 0;
        drop = Math.min(drop, (row + 0.5 - y) * pxPerRow);
        break;
      }
    }
    return drop * neck;
  }

  contact(
    view: ViewMetrics,
    pads: ScreenPad[],
    pressure: number,
    dx: number,
    dy: number,
    strokeU = (pads[5].x - view.x) / view.w
  ): StrokeInput | null {
    if (!this.outline) return null;
    const soft = view.kitten ? 1 : this.neckWeight(strokeU);
    const points: ContactPad[] = pads.map((p) => {
      const hit = this.unmap((p.x - view.x) / view.w, (p.y - view.y) / view.h);
      const center = Number(Boolean(hit.zone));
      const coverage = soft
        ? center + soft * (this.outline!.padCoverage(hit.u, hit.v) - center)
        : center;
      return { ...hit, weight: p.weight, coverage };
    });
    let total = 0;
    let u = 0;
    let v = 0;
    let skull = 0;
    for (const p of points) {
      if (!p.coverage) continue;
      const load = p.weight * p.coverage;
      total += load;
      u += load * p.u;
      v += load * p.v;
      skull += load * skullAt(p.u);
    }
    if (total < 0.04) return null;
    const palm = points[5];
    const middle = points[1];
    const ring = points[2];
    const ax = palm.u - (middle.u + ring.u) * 0.5;
    const ay = (palm.v - (middle.v + ring.v) * 0.5) * METRIC;
    const dist = Math.max(0.01, Math.hypot(ax, ay));
    const span = Math.hypot(points[3].u - points[0].u, (points[3].v - points[0].v) * METRIC);
    const onFur = points.filter((p) => p.coverage > 0.001);
    const zone =
      palm.zone ?? (soft ? (u / total < 0.282 ? "head" : "back") : onFur[0].zone ?? "back");
    return {
      u: u / total,
      v: v / total,
      skull: skull / total,
      pressure: pressure * Math.sqrt(total),
      dx,
      dy,
      pads: onFur,
      zone,
      axisX: ax / dist,
      axisY: ay / dist,
      length: clamp(dist * 0.51, 0.03, 0.066),
      width: clamp(span * 0.43, 0.035, 0.079),
    };
  }

  /** 外部玩具刺激（激光红点/逗猫棒/梳毛刷的专注度、雷达耳、兴奋甩尾与梳毛加成） */
  stimulus: CatStimulus = {
    lookU: 0.2,
    lookV: 0.48,
    attention: 0,
    excitement: 0,
    earBias1: 0,
    earBias2: 0,
    pounce: 0,
    groomBoost: 1,
  };
  private smoothLookAngle = 0;
  private smoothPounce = 0;
  private smoothEar1 = 0;
  private smoothEar2 = 0;
  private excitedTailPhase = 0;

  /** 采样当前猫咪指定 UV 位置的真实毛色 RGB，供梳毛浮毛粒子使用。 */
  sampleCoatColor(u: number, v: number): string {
    const { src, sw, sh } = this.surface;
    if (!src || !sw || !sh) return "rgb(140, 125, 110)";
    const x = clamp(Math.floor(u * sw), 0, sw - 1);
    const y = clamp(Math.floor(v * sh), 0, sh - 1);
    const i = 4 * (y * sw + x);
    if (src[i + 3] < 40) return "rgb(140, 125, 110)";
    return `rgb(${src[i]}, ${src[i + 1]}, ${src[i + 2]})`;
  }

  tick(dt: number, input: StrokeInput | null, quiet?: boolean): void {
    const s = this.state;
    const p = input ? clamp(input.pressure || 0) : 0;
    const active = p > 0.025;
    const zone = active && input ? input.zone : null;
    const skull = active && input && zone !== "tail" ? (input.skull ?? skullAt(input.u)) : 0;
    const compliance = 1 - 0.34 * skull;
    const dragTransfer = zone === "tail" ? 0.16 : compliance * (this.skin ? 0.47 : 1);
    let pullX = 0;
    let pullY = 0;
    if (active && input) {
      s.held += dt;
      s.x = input.u;
      s.y = input.v;
      s.axisX = input.axisX;
      s.axisY = input.axisY;
      s.length = input.length;
      s.width = input.width;
      s.pads = input.pads;
      const vx = clamp(input.dx, -0.9, 0.9);
      const vy = clamp(input.dy * METRIC, -0.9, 0.9);
      const speed = Math.hypot(vx, vy);
      const moving = Math.tanh(6.6 * speed);
      if (speed > 0.006) {
        s.dirX = vx / speed;
        s.dirY = vy / speed;
      }
      s.glide = follow(s.glide, moving, dt, 0.071);
      pullX = 0.04 * moving * s.dirX * p * dragTransfer;
      pullY = (0.04 * moving * s.dirY * p * dragTransfer) / METRIC;
      s.tail = follow(s.tail, zone === "tail" ? p : 0, dt, 0.11);
    } else {
      s.held = 0;
      s.glide = follow(s.glide, 0, dt, 0.13);
      s.tail = follow(s.tail, 0, dt, 0.19);
    }

    spring(s, "shearX", "shearVX", pullX, dt, 4.9, 0.81);
    spring(s, "shearY", "shearVY", pullY, dt, 4.9, 0.81);
    const shoulder = zone === "tail" ? 0 : 1;
    s.shoulderX = follow(s.shoulderX, pullX * 0.42 * shoulder, dt, 0.19);
    s.shoulderY = follow(s.shoulderY, pullY * 0.38 * shoulder, dt, 0.21);
    s.active = active;
    s.head = follow(s.head, p * skull, dt, active ? 0.17 : 0.43);

    const catLoad = zone === "tail" ? 0.38 : compliance * (this.skin ? 0.77 : 1);
    spring(s, "load", "loadV", catLoad * (0.77 * Math.pow(p, 0.75) + 0.23 * smooth(0.56, 1, p)), dt, 4.35, 0.83);
    spring(s, "bulk", "bulkV", catLoad * p, dt, 2.65, 0.9);
    spring(s, "lift", "liftV", active ? catLoad * smooth(0.19, 0.78, s.held) * Math.sqrt(p) : 0, dt, 2.75, 0.87);

    this.time += dt * (quiet ? 0.45 : 1 + 0.32 * this.stimulus.excitement);
    const t = this.time;
    const stim = this.stimulus;
    const targetLook =
      stim.attention > 0.01
        ? clamp(((stim.lookV - 0.486) / 0.26) * 0.145 * stim.attention, -0.155, 0.155)
        : 0;
    this.smoothLookAngle = follow(this.smoothLookAngle, targetLook, dt, 0.11);
    this.smoothPounce = follow(this.smoothPounce, stim.pounce, dt, 0.12);
    this.smoothEar1 = follow(this.smoothEar1, stim.earBias1, dt, 0.09);
    this.smoothEar2 = follow(this.smoothEar2, stim.earBias2, dt, 0.09);

    s.breath = Math.sin(t * 1.66 - 0.22) + 0.115 * Math.sin(t * 3.32 - 0.51);
    const flick = Math.max(0, Math.sin(t * 1.018 - 0.71)) ** 36;
    s.earTurn1 =
      0.2 * flick +
      0.18 * s.head * bell((s.x - 0.132) / 0.067, (s.y - 0.33) / 0.11) +
      this.smoothEar1;
    s.earTurn2 =
      -0.15 * Math.max(0, Math.sin(t * 0.94 - 1.11)) ** 38 -
      0.15 * s.head * bell((s.x - 0.123) / 0.07, (s.y - 0.61) / 0.1) +
      this.smoothEar2;
    s.headAngle =
      0.044 * s.head * clamp((s.y - 0.486) / 0.104, -1, 1) +
      s.shoulderY * 0.67 +
      0.004 * s.breath +
      this.smoothLookAngle;
    s.headC = Math.cos(s.headAngle) - 1;
    s.headS = Math.sin(s.headAngle);
    const grainY = clamp((s.y - 0.47) * 2.1, -0.46, 0.46);
    const withGrain = s.dirX + s.dirY * grainY;
    s.nap = s.glide * clamp(withGrain + 0.67 * s.dirY * (1 - Math.abs(s.dirX)), -1, 1);
  }

  tailMoving(dt: number): boolean {
    const t = this.tail;
    const g = this.gesture;
    if (this.stimulus.excitement > 0.08) return true;
    if (t.releaseAngles) return t.curlDuration > 0 || t.readyToCurl(dt);
    return g.age < g.duration + g.delay;
  }

  tailPose(dt: number, quiet = false): void {
    const tail = this.tail;
    const g = this.gesture;
    const exc = this.stimulus.excitement;
    if (exc > 0.05) {
      this.excitedTailPhase += dt * (4.2 + 3.8 * exc);
    }
    if (tail.readyToCurl(dt)) {
      const immediate = tail.curlDelay === 0;
      g.count++;
      g.age = 0;
      g.beats = null;
      if (immediate) {
        const count = Math.random() < 0.24 ? 3 : 2;
        g.beats = swishBeats(count);
        const last = g.beats[g.beats.length - 1];
        g.duration = last.start + last.length;
        g.delay = 0.12 + 0.07 * Math.random();
      } else {
        const seed = Math.random();
        const sign = Math.random() < 0.32 ? -0.43 : 1;
        g.duration = 1.44 + 0.88 * seed;
        g.delay = 0.33;
        g.turn = sign * (0.19 + 0.1 * seed + 0.17 * this.state.load);
        g.second = -sign * (0.036 + 0.048 * seed);
      }
      tail.beginCurl(immediate ? 1.3 : g.duration, immediate ? tail.restsAbove : Math.random() < 0.5);
    }
    if (g.age < g.duration + g.delay) g.age += dt * (quiet && !g.beats ? 0.45 : 1);
    tail.update(dt, (k, base, rest) => {
      let angle = base;
      const age = g.age - k * g.delay;
      if (age > 0 && age < g.duration) {
        if (g.beats) {
          const lift = swishAt(g.beats, age) * smooth(0.025, 0.34, k);
          const opposite = (tail.restsAbove ? 1 : -1) * (0.24 + (0.61 + 0.15 * k) * rest);
          angle = base + (opposite - base) * lift;
        } else {
          const f = clamp(age / g.duration);
          const wave = Math.sin(f * Math.PI) ** 2;
          const turnVal = (g.turn + g.second * Math.sin(f * 2 * Math.PI) + 0.1 * this.state.tail) * wave;
          angle = base + (tail.restsAbove ? -turnVal : turnVal) * smooth(0.015, 0.945, k);
        }
      }
      // 逗猫棒或激光红点激发的兴奋甩尾波纹（从尾根向尾尖传递）
      if (exc > 0.05) {
        const wave = Math.sin(this.excitedTailPhase - k * 2.55);
        const tipAmp = 0.36 * exc * smooth(0.08, 0.88, k);
        angle += wave * tipAmp;
      }
      return angle;
    });
  }

  move(v: CatVertex, trail: number, out: Float64Array): void {
    const s = this.state;
    const rx = v.x - 0.269;
    const ry = (v.y - 0.484) * METRIC;
    const pounceShift = -0.0085 * this.smoothPounce;
    let dx = v.head * (rx * s.headC - ry * s.headS - 0.0015 * s.head + pounceShift);
    let dy = v.head * ((rx * s.headS + ry * s.headC) / METRIC - 0.0014 * s.head);
    dx += (v.ear1 * (0.406 - v.y) * s.earTurn1 + v.ear2 * (0.552 - v.y) * s.earTurn2) * METRIC;
    dy += (v.ear1 * (v.x - 0.171) * s.earTurn1 + v.ear2 * (v.x - 0.161) * s.earTurn2) / METRIC;
    dy += (v.y - 0.48) * v.chest * s.breath * 0.023;
    dx += (v.x - 0.44) * v.chest * s.breath * 0.007;
    const tissue = v.chest;
    dx += v.travel * tissue * s.shoulderX * (0.42 + 0.58 * v.head);
    dy += v.travel * tissue * s.shoulderY * (0.47 + 0.53 * v.head);

    let shade = 0.018 * v.chest * s.breath;
    let nap = trail;
    if ((s.load > 0.001 || s.lift > 0.001) && Math.abs(v.x - s.x) < 0.3 && Math.abs(v.y - s.y) < 0.47) {
      const x = v.x - s.x;
      const y = (v.y - s.y) * METRIC;
      const along = x * s.axisX + y * s.axisY;
      const across = -x * s.axisY + y * s.axisX;
      const a = along / (s.length + 0.045);
      const b = across / (s.width + 0.018);
      const patch = bell(a, b);
      const broad = bell(along / 0.162, across / 0.136);
      const front = x * s.dirX + y * s.dirY;
      const side = -x * s.dirY + y * s.dirX;
      const bank = s.glide * bell((front - 0.068) / 0.04, side / (s.width + 0.02));
      let fingers = 0;
      if (Math.abs(x) < 0.13 && Math.abs(y) < 0.12) {
        for (const p of s.pads) {
          const fx = v.x - p.u;
          const fy = (v.y - p.v) * METRIC;
          const r = p.weight > 0.3 ? 0.049 : 0.023;
          if (Math.abs(fx) > r * 2 || Math.abs(fy) > r * 2) continue;
          fingers = Math.max(fingers, p.coverage * bell(fx / r, fy / r));
        }
      }
      const compression = 0.65 * patch + 0.35 * fingers;
      const grip = 0.8 * patch + 0.24 * fingers + 0.47 * bank;
      const shoulder = broad * (1 - compression);
      const pressX =
        grip * s.shearX +
        compression * s.load * (-0.003 - 0.15 * x) +
        0.003 * broad * s.lift +
        shoulder * s.bulk * 0.11 * x;
      const pressY =
        grip * s.shearY +
        compression * s.load * (0.042 - (0.21 * y) / METRIC) +
        broad * (0.009 * s.bulk - 0.014 * s.lift) +
        (shoulder * s.bulk * 0.1 * y) / METRIC;
      dx += v.travel * pressX;
      dy += v.travel * pressY;
      const lightSide = clamp((-0.8 * x - 0.6 * y) / 0.078, -1.1, 1.1);
      shade +=
        s.load *
        (patch * (-0.15 - 0.29 * lightSide) -
          0.072 * fingers +
          shoulder * 0.105 * lightSide +
          bank * (0.23 + 0.16 * lightSide));
      nap += patch * s.nap * 0.34 + 0.15 * bank;
    }

    if (v.pale) {
      const limit = shade > 0 ? 0.26 / (1 + 4 * shade) : 0.47;
      shade *= 1 + v.pale * (limit - 1);
      nap *= 1 - 0.7 * v.pale;
    }
    out[0] = v.x + dx;
    out[1] = v.y + (this.thickness - 1) * v.spread + v.napeOffset + dy;
    out[2] = this.skin ? shade * 0.48 : shade;
    out[3] = this.skin ? 0 : nap;
    if (this.skin) this.skin.deform(v, out);
  }

  private furMesh(input: StrokeInput | null, dt: number): boolean {
    const s = this.state;
    const boost = this.stimulus.groomBoost;
    const fade = Math.exp(-dt / (0.84 * (boost > 1 ? 1.55 : 1)));
    const relax = Math.exp(-dt / (this.combRelax * (boost > 1 ? 1.6 : 1)));
    const o = this.out;
    const deposit = -Math.expm1(-dt * (13 + 15 * s.glide) * boost);
    const settling = Math.exp(-dt / (this.longCoat ? 1.95 : 0.92));
    const bodyStroke = Boolean(input && input.zone !== "tail");
    const grainY = clamp((s.y - 0.48) * 3.5, -1, 1);
    const grainLen = Math.hypot(0.83, grainY);
    const alongGrain = (0.83 * s.dirX + grainY * s.dirY) / grainLen;
    const crossGrain = (0.83 * s.dirY - grainY * s.dirX) / grainLen;
    const acrossWeight = this.longCoat ? 0.47 : 0.18;
    const upset = s.load * s.glide * clamp(-1.36 * alongGrain + acrossWeight * Math.abs(crossGrain), 0, 1);
    const grooming = -Math.expm1(-dt * (20 + 18 * Math.max(0, alongGrain)) * s.glide);
    let hasRaised = this.longCoat;

    const activeVerts = this.activeVerts;
    for (let k = 0; k < activeVerts.length; k++) {
      const i = activeVerts[k];
      const v = this.vertices[i];
      const x = v.x - s.x;
      const y = (v.y - s.y) * METRIC;
      let raised = this.raised[i] * settling;
      let nap = this.trail[i] * fade;
      let cx = this.combX[i] * relax;
      let cy = this.combY[i] * relax;
      if (s.active && s.glide > 0.035 && Math.abs(x) < 0.2 && Math.abs(y) < 0.18) {
        const a = (x * s.axisX + y * s.axisY) / (s.length + 0.02);
        const b = (-x * s.axisY + y * s.axisX) / (s.width + 0.014);
        const mark = bell(a, b);
        const set = deposit * mark;
        if (!this.longCoat && bodyStroke) {
          raised += (upset * v.pile - raised) * mark * grooming;
        } else if (v.pile && bodyStroke) {
          let fingers = 0;
          for (const pad of s.pads) {
            if (pad.weight > 0.3) continue;
            const px = (v.x - pad.u) / 0.026;
            const py = ((v.y - pad.v) * METRIC) / 0.026;
            if (Math.abs(px) < 2 && Math.abs(py) < 2) {
              fingers = Math.max(fingers, pad.coverage * bell(px, py));
            }
          }
          const contact = Math.max(0.48 * mark, fingers);
          raised += (upset * v.pile - raised) * contact * grooming;
        }
        nap += (s.nap * s.load * 1.65 - nap) * set;
        cx += (s.shearX * this.combTravel - cx) * set;
        cy += (s.shearY * this.combTravel - cy) * set;
      }
      this.raised[i] = raised;
      if (raised > 0.001) hasRaised = true;
      this.trail[i] = nap;
      this.combX[i] = cx;
      this.combY[i] = cy;
      this.move(v, nap, o);
      const j = i * 2;
      this.xy[j] = o[0] + v.travel * cx;
      this.xy[j + 1] = o[1] + v.travel * cy;
      this.light[j] = o[2];
      this.light[j + 1] = o[3];
    }

    if (this.guardFlow && this.guardBase) {
      this.guardBase.set(this.xy);
      for (let k = 0; k < activeVerts.length; k++) {
        const i = activeVerts[k];
        const amount = this.raised[i];
        if (amount < 0.001) continue;
        const j = 2 * i;
        const v = this.vertices[i];
        const x = v.x + amount * this.guardFlow[j];
        const y = v.y + amount * this.guardFlow[j + 1];
        this.xy[j] = this.surface.sample(this.guardBase, x, y, 0);
        this.xy[j + 1] = this.surface.sample(this.guardBase, x, y, 1);
      }
    }
    return hasRaised;
  }

  draw(view: ViewMetrics, input: StrokeInput | null, dt = 1 / 60): CatTipState {
    if (!this.surface.img) return this.tip;
    const step = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.0001, 0.075);
    this.tick(step, input, view.reduced);
    this.tailPose(step, view.reduced);
    const s = this.state;
    const o = this.out;
    let hasRaised = false;
    if (this.skin) {
      this.skin.update(step, input);
      const activeVerts = this.activeVerts;
      for (let k = 0; k < activeVerts.length; k++) {
        const i = activeVerts[k];
        this.move(this.vertices[i], 0, o);
        const j = 2 * i;
        this.xy[j] = o[0];
        this.xy[j + 1] = o[1];
        this.light[j] = o[2];
        this.light[j + 1] = 0;
      }
    } else {
      hasRaised = this.furMesh(input, step);
    }

    this.socket.update(this.surface, this.xy, this.light);
    this.hasMesh = true;

    if (this.surface.gl) {
      // WebGL 同通道一次绘制猫尾 + 猫身，彻底省去 CPU 尾光栅、putImageData 与 2D 中转复制
      this.surface.draw(
        view,
        this.xy,
        this.light,
        this.raised,
        hasRaised,
        false,
        this.tail,
        this.socket
      );
    } else {
      this.surface.draw(view, this.xy, this.light, this.raised, hasRaised, !input && this.tailMoving(0));
      if (this.canvas.width !== this.body.width || this.canvas.height !== this.body.height) {
        this.canvas.width = this.body.width;
        this.canvas.height = this.body.height;
      }
      const g = this.ink;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, this.canvas.width, this.canvas.height);
      g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      this.tailPhoto.draw(g, view, this.tail, this.socket);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(this.body, 0, 0);
    }

    this.move(this.weights(input?.u ?? s.x, input?.v ?? s.y), 0, o);
    const tip = this.tip;
    tip.u = o[0];
    tip.v = o[1];
    tip.load = clamp(s.load);
    tip.lift = clamp(s.lift);
    tip.depth =
      skinTravel(skullAt(s.x)) *
      Math.max(0, 0.042 * s.load + 0.009 * s.bulk - 0.014 * s.lift) *
      (view.h ?? view.height);
    return tip;
  }

  destroy(): void {
    this.surface.destroy();
  }
}
