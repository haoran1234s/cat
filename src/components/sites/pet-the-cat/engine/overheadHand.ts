/**
 * 俯视开掌抚摸手（hand-slim）：
 * 将 5 根手指与掌臂拆分，实时计算手指弯曲、张合、滑动阻力、明暗渐变、独立投影与边缘贴合。
 */

import { sleeveReach } from "./handLayer";
import type { LoadedPhoto } from "./photoLoader";
import type {
  HandPose,
  ProjectableHand,
  ScreenPad,
  TransitionField,
  ViewMetrics,
} from "./types";

const PAD: readonly [number, number] = [169, 119];
const WRIST: readonly [number, number] = [429, 572];
const ART_WIDTH = 1024;
const ART_HEIGHT = 1536;
const SIZE_RATIO = 0.5166;

const XS = [0, 62, 101, 146, 193, 247, 317, 381, 453, 538, 638, 785, 916, 1024];
const YS = [0, 67, 91, 113, 137, 169, 213, 278, 351, 434, 522, 618, 729, 854, 1004, 1191, 1375, 1536];
const NX = XS.length;
const NY = YS.length;

function clamp(x: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, x));
}

function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

interface ShadowMaskLayer {
  soft: HTMLCanvasElement;
  tight: HTMLCanvasElement;
  upper: boolean;
  margin: number;
}

interface DigitShadowLayer {
  soft: HTMLCanvasElement;
  tight: HTMLCanvasElement;
  margin: number;
  w: number;
  h: number;
}

export interface FingerSpec {
  m: readonly [number, number];
  p: readonly [number, number];
  tip: readonly [number, number];
  splay: number;
  curl: number;
  ax: number;
  ay: number;
  prox: number;
}

export interface FingerPart {
  tones: HTMLCanvasElement[];
  left: number;
  top: number;
  grid: Array<[number, number]>;
  triangles: Array<[number, number, number]>;
  out: Float64Array;
  fastGrid: Array<[number, number]>;
  fastTriangles: Array<[number, number, number]>;
  fastOut: Float64Array;
  digit: number;
  shadow?: DigitShadowLayer;
}

interface FingerJointState {
  co: number;
  si: number;
  flex: number;
  first: number;
  second: number;
  wide: number;
  slipX: number;
  slipY: number;
}

interface HandProfile {
  size: number;
  anchor: readonly [number, number];
  tips: ReadonlyArray<readonly [number, number]>;
  thumb: ReadonlyArray<readonly [number, number]>;
  gaps: ReadonlyArray<readonly [number, number, number, number]>;
}

const BASE_DIGITS: ReadonlyArray<{
  m: readonly [number, number];
  p: readonly [number, number];
  tip: readonly [number, number];
  splay: number;
  curl: number;
}> = [
  { m: [250, 310], p: [166, 231], tip: [93, 162], splay: -0.225, curl: 0.98 },
  { m: [306, 294], p: [217, 179], tip: [145, 102], splay: -0.064, curl: 0.74 },
  { m: [359, 270], p: [297, 160], tip: [217, 90], splay: 0.071, curl: 1.02 },
  { m: [414, 267], p: [391, 185], tip: [338, 122], splay: 0.232, curl: 1.24 },
  { m: [207, 473], p: [140, 415], tip: [84, 350], splay: -0.24, curl: 0.81 },
];

const SMALL_HAND: HandProfile = {
  size: 0.87,
  anchor: [305, 323],
  tips: [
    [90, 157],
    [144, 97],
    [217, 84],
    [340, 120],
    [83, 350],
  ],
  thumb: [
    [0, 320],
    [148, 320],
    [181, 376],
    [214, 437],
    [232, 465],
    [246, 514],
    [0, 514],
  ],
  gaps: [
    [0, 50, 123, 284],
    [77, 66, 163, 292],
    [90, 75, 176, 293],
    [100, 83, 185, 293],
    [111, 90, 195, 303],
    [126, 100, 210, 308],
    [141, 113, 228, 318],
    [150, 122, 239, 328],
    [160, 136, 252, 340],
    [175, 155, 268, 352],
    [185, 164, 276, 356],
    [198, 178, 285, 363],
    [211, 196, 294, 372],
    [235, 214, 309, 381],
    [259, 231, 328, 394],
    [278, 245, 356, 406],
    [300, 275, 361, 424],
    [320, 292, 375, 431],
  ],
};

function poseDigits(tips?: ReadonlyArray<readonly [number, number]>): FingerSpec[] {
  return BASE_DIGITS.map((f, i) => {
    const tip = tips?.[i] ?? f.tip;
    const dx = tip[0] - f.m[0];
    const dy = tip[1] - f.m[1];
    const length = Math.hypot(dx, dy);
    return {
      ...f,
      tip,
      ax: dx / length,
      ay: dy / length,
      prox: Math.hypot(f.p[0] - f.m[0], f.p[1] - f.m[1]),
    };
  });
}

function shadowMasks(photo: LoadedPhoto): ShadowMaskLayer[] {
  const w = 300;
  const h = 450;
  const margin = 15;
  const shapes: ShadowMaskLayer[] = [];
  for (const upper of [false, true]) {
    const shape = createCanvas(w, h);
    const s = shape.getContext("2d")!;
    s.drawImage(photo, 0, 0, w, h);
    s.globalCompositeOperation = "source-in";
    const gradient = s.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, upper ? "#39291c" : "transparent");
    gradient.addColorStop(0.36, upper ? "#39291c" : "transparent");
    gradient.addColorStop(0.53, upper ? "transparent" : "#39291c");
    gradient.addColorStop(1, upper ? "transparent" : "#39291c");
    s.fillStyle = gradient;
    s.fillRect(0, 0, w, h);

    const soft = createCanvas(w + 2 * margin, h + 2 * margin);
    const ctx = soft.getContext("2d")!;
    ctx.filter = "blur(2.8px)";
    ctx.drawImage(shape, margin, margin);

    const tight = createCanvas(w + 2 * margin, h + 2 * margin);
    const tc = tight.getContext("2d")!;
    tc.filter = "blur(.85px)";
    tc.drawImage(shape, margin, margin);

    shapes.push({ soft, tight, upper, margin: (margin * ART_WIDTH) / w });
  }
  return shapes;
}

function separateFingers(
  photo: LoadedPhoto,
  fingers: FingerSpec[],
  gapRows: ReadonlyArray<readonly [number, number, number, number]>,
  thumb?: ReadonlyArray<readonly [number, number]>
): { palm: HTMLCanvasElement; parts: FingerPart[] } {
  const palm = createCanvas(ART_WIDTH, ART_HEIGHT);
  const p = palm.getContext("2d")!;
  p.drawImage(photo, 0, 0);
  p.clearRect(0, 0, ART_WIDTH, 270);
  p.globalCompositeOperation = "destination-out";
  const melt = p.createLinearGradient(0, 270, 0, 319);
  melt.addColorStop(0, "#000");
  melt.addColorStop(1, "transparent");
  p.fillStyle = melt;
  p.fillRect(0, 270, ART_WIDTH, 51);
  p.fillStyle = "#000";

  const polygons: Array<Array<readonly [number, number]>> = fingers.slice(0, 4).map((_, i) => {
    const left: Array<readonly [number, number]> = gapRows.map((row) => [i === 0 ? 0 : row[i], row[0]]);
    const right: Array<readonly [number, number]> = gapRows.map((row) => [i === 3 ? 535 : row[i + 1], row[0]]);
    return left.concat(right.reverse());
  });
  polygons.push(
    thumb
      ? [...thumb]
      : [
          [0, 320],
          [150, 320],
          [184, 376],
          [213, 437],
          [227, 464],
          [246, 514],
          [0, 514],
        ]
  );

  const tracePath = (ctx: CanvasRenderingContext2D, pts: ReadonlyArray<readonly [number, number]>): void => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  };

  p.globalCompositeOperation = "destination-out";
  tracePath(
    p,
    polygons[4].map(([x, y]) => [Math.max(0, x - 2), Math.min(509, y)])
  );
  p.fill();

  const parts: FingerPart[] = polygons.map((poly, i) => {
    const left = Math.floor(Math.min(...poly.map((v) => v[0])));
    const top = Math.floor(Math.min(...poly.map((v) => v[1])));
    const right = Math.ceil(Math.max(...poly.map((v) => v[0])));
    const bottom = Math.ceil(Math.max(...poly.map((v) => v[1])));
    const img = createCanvas(right - left, bottom - top);
    const ctx = img.getContext("2d", { willReadFrequently: true })!;
    ctx.translate(-left, -top);
    tracePath(ctx, poly);
    ctx.clip();
    ctx.drawImage(photo, 0, 0);

    const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
    const buildSubGrid = (
      gridCols: number,
      gridRows: number
    ): { g: Array<[number, number]>; tris: Array<[number, number, number]> } => {
      const g: Array<[number, number]> = [];
      const tris: Array<[number, number, number]> = [];
      for (let y = 0; y <= gridRows; y++) {
        for (let x = 0; x <= gridCols; x++) {
          g.push([left + (img.width * x) / gridCols, top + (img.height * y) / gridRows]);
        }
      }
      for (let y = 0; y < gridRows; y++) {
        for (let x = 0; x < gridCols; x++) {
          let opaque = false;
          const x1 = Math.min(img.width - 1, Math.ceil(((x + 1) * img.width) / gridCols));
          const y1 = Math.min(img.height - 1, Math.ceil(((y + 1) * img.height) / gridRows));
          for (let iy = Math.floor((y * img.height) / gridRows); iy <= y1 && !opaque; iy += 2) {
            for (let ix = Math.floor((x * img.width) / gridCols); ix <= x1; ix += 2) {
              if (pixels[(iy * img.width + ix) * 4 + 3] > 1) {
                opaque = true;
                break;
              }
            }
          }
          if (opaque) {
            const j = y * (gridCols + 1) + x;
            tris.push([j, j + 1, j + gridCols + 1], [j + gridCols + 1, j + 1, j + gridCols + 2]);
          }
        }
      }
      return { g, tris };
    };

    const fine = buildSubGrid(Math.ceil(img.width / 31), Math.ceil(img.height / 29));
    // 移动端快速网格：四指 2×2（在指节处自然折弯）、拇指 2×3（与掌缘无缝衔接），裁切数降低 70%+
    const fast = buildSubGrid(2, i === 4 ? 3 : 2);
    const grid = fine.g;
    const triangles = fine.tris;

    const f = fingers[i];
    const tones = [img];
    for (let n = 1; n <= 6; n++) {
      const tint = createCanvas(img.width, img.height);
      const tc = tint.getContext("2d")!;
      tc.drawImage(img, 0, 0);
      tc.globalCompositeOperation = "source-atop";
      const wash = tc.createLinearGradient(f.tip[0] - left, f.tip[1] - top, f.m[0] - left, f.m[1] - top);
      wash.addColorStop(0, `rgba(77,44,34,${(0.18 * n) / 6})`);
      wash.addColorStop(0.45, `rgba(91,51,39,${(0.08 * n) / 6})`);
      wash.addColorStop(0.67, `rgba(255,240,214,${(0.055 * n) / 6})`);
      wash.addColorStop(1, "rgba(255,240,214,0)");
      tc.fillStyle = wash;
      tc.fillRect(0, 0, img.width, img.height);
      tones.push(tint);
    }

    return {
      tones,
      left,
      top,
      grid,
      triangles,
      out: new Float64Array(2 * grid.length),
      fastGrid: fast.g,
      fastTriangles: fast.tris,
      fastOut: new Float64Array(2 * fast.g.length),
      digit: i,
    };
  });

  return { palm, parts };
}

function digitShadow(photo: HTMLCanvasElement): DigitShadowLayer {
  const ratio = 0.36;
  const margin = 40;
  const w = Math.ceil((photo.width + 2 * margin) * ratio);
  const h = Math.ceil((photo.height + 2 * margin) * ratio);
  const mask = createCanvas(w, h);
  const c = mask.getContext("2d")!;
  c.drawImage(photo, margin * ratio, margin * ratio, photo.width * ratio, photo.height * ratio);
  c.globalCompositeOperation = "source-in";
  c.fillStyle = "#39291c";
  c.fillRect(0, 0, w, h);

  const blurred = (radius: number): HTMLCanvasElement => {
    const img = createCanvas(w, h);
    const ctx = img.getContext("2d")!;
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(mask, 0, 0);
    return img;
  };

  return { soft: blurred(2.9), tight: blurred(0.72), margin, w: w / ratio, h: h / ratio };
}

/** 俯视开掌抚摸手渲染与关节变形类。 */
export class OverheadHand implements ProjectableHand {
  profile: HandProfile = SMALL_HAND;
  fingers: FingerSpec[];
  photo: LoadedPhoto | null = null;
  palm: HTMLCanvasElement | null = null;
  parts: FingerPart[] = [];
  shadows: ShadowMaskLayer[] = [];
  baseShadows: ShadowMaskLayer[] = [];
  cells: Array<[number, number]> = [];
  points = new Float64Array(2 * NX * NY);
  q = new Float64Array(2);

  transition: TransitionField | null = null;
  sleeveDrop = 0;
  scale = 1;
  px = 0;
  py = 0;
  load = 0;
  altitude = 0;
  lift = 0;
  dx = 0;
  dy = 0;
  cs = 1;
  sn = 0;
  ac = 1;
  as = 0;
  wx = 0;
  wy = 0;
  tuck = 0;
  articulated = false;
  joints: FingerJointState[] = [];
  seat: { x: number; y: number; px: number; py: number; kitten: boolean } | null = null;

  constructor() {
    this.fingers = poseDigits(this.profile.tips);
  }

  loadPhoto(img: LoadedPhoto): this {
    this.photo = img;
    const sep = separateFingers(img, this.fingers, this.profile.gaps, this.profile.thumb);
    this.palm = sep.palm;
    this.parts = sep.parts;
    this.shadows = shadowMasks(img);
    this.baseShadows = shadowMasks(this.palm);
    for (const part of this.parts) part.shadow = digitShadow(part.tones[0]);

    const small = createCanvas(320, 480);
    const ctx = small.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, small.width, small.height);
    const data = ctx.getImageData(0, 0, small.width, small.height).data;
    const scale = small.width / ART_WIDTH;
    this.cells = [];
    for (let r = 0; r < NY - 1; r++) {
      for (let c = 0; c < NX - 1; c++) {
        const x0 = Math.max(0, Math.floor(XS[c] * scale) - 1);
        const x1 = Math.min(small.width - 1, Math.ceil(XS[c + 1] * scale) + 1);
        const y0 = Math.max(0, Math.floor(YS[r] * scale) - 1);
        const y1 = Math.min(small.height - 1, Math.ceil(YS[r + 1] * scale) + 1);
        let occupied = false;
        for (let y = y0; y <= y1 && !occupied; y++) {
          for (let x = x0; x <= x1; x++) {
            if (data[4 * (y * small.width + x) + 3] > 2) {
              occupied = true;
              break;
            }
          }
        }
        if (occupied) this.cells.push([r, c]);
      }
    }
    return this;
  }

  configure(view: ViewMetrics, p: HandPose): void {
    this.transition = null;
    this.sleeveDrop = 0;
    this.scale =
      ((view.handWidth * SIZE_RATIO * this.profile.size) / ART_WIDTH) *
      (1 + 0.034 * clamp(p.altitude ?? 0));
    this.px = p.x;
    this.py = p.y;
    this.load = clamp(p.load ?? p.pressure ?? 0);
    this.altitude = clamp(p.altitude ?? 0);
    this.lift = clamp(p.lift ?? 0);
    this.dx = clamp(p.motionX || 0, -1, 1);
    this.dy = clamp(p.motionY || 0, -1, 1);
    const yaw = 0.013 + clamp(p.angle || 0, -0.48, 0.48) + 0.033 * this.dx;
    this.cs = Math.cos(yaw);
    this.sn = Math.sin(yaw);
    const at = (p.x - (view.x ?? 0)) / (view.w ?? view.width);
    const counter = clamp((at - 0.346) * 0.87 + 0.16 * this.dx, -0.32, 0.46);
    const fore = 0.013 + 0.37 * (yaw - 0.013) + counter + 0.017 * this.lift;
    this.ac = Math.cos(fore);
    this.as = Math.sin(fore);
    const ux = WRIST[0] - PAD[0];
    const uy = WRIST[1] - PAD[1];
    this.wx = this.cs * ux - this.sn * uy;
    this.wy = this.sn * ux + this.cs * uy;
    this.tuck = clamp(p.tuck ?? 0, -1, 1);
    const pressure = clamp(p.pressure ?? 0);
    const firm = smooth(0.5, 0.98, pressure);
    this.articulated = !p.rest || pressure > 0.18;

    if (this.articulated) {
      const bearing = smooth(0.04, 0.54, pressure) * (1 - 0.89 * this.altitude);
      const open = bearing * (0.78 + 0.16 * firm - 0.5 * this.tuck) - 0.2 * this.altitude;
      const flex = clamp(
        0.15 + 0.53 * Math.max(0, this.tuck) - 0.15 * Math.max(0, -this.tuck) + 0.25 * firm + 0.48 * this.altitude,
        0,
        1
      );
      this.joints = this.fingers.map((f, i) => {
        const side = (i - 1.5) * 0.025 * this.dx * bearing;
        const angle = f.splay * open + side + 0.046 * (this.dx - 0.49 * this.dy) * bearing;
        return {
          co: Math.cos(angle),
          si: Math.sin(angle),
          flex,
          first: -0.16 * flex * f.curl + 0.023 * open,
          second: -0.6 * flex * f.curl + 0.052 * open,
          wide: 0.029 * bearing,
          slipX: -(19 + 3 * i) * this.dx * bearing,
          slipY: -(15 + 2 * i) * this.dy * bearing,
        };
      });
    }

    if (this.articulated) {
      this.point(this.profile.anchor[0], this.profile.anchor[1], this.q);
      const settling = Math.min(view.h * 0.013, (p.depth ?? 0) * 0.36) * (1 - this.altitude);
      this.px += p.x - this.q[0];
      this.py += p.y - this.q[1] + settling;
      if (p.coat) this.seatOnEdge(p, view);
      else this.seat = null;
    } else {
      this.seat = null;
    }
    this.sleeveDrop = sleeveReach(this, view, 459, 922);
  }

  private seatOnEdge(p: HandPose, view: ViewMetrics): void {
    if (!p.coat) return;
    const W = view.w;
    const reachWidth = view.kitten ? (view.baseW ?? W) : W;
    const pad = p.pad ?? { u: (p.x - view.x) / W, v: (p.y - view.y) / view.h };
    let { u, v } = pad;
    let offsetX = 0;
    let offsetY = 0;
    if (view.kitten) {
      const f = this.fingers[1];
      this.digitPoint(f.tip[0], f.tip[1], 1, this.q);
      this.point(this.q[0], this.q[1], this.q);
      const x = p.x + (this.q[0] - p.x) * 0.72;
      const y = p.y + (this.q[1] - p.y) * 0.72;
      u = (x - view.x) / W;
      v = (y - view.y) / view.h;
      offsetX = p.x - x;
      offsetY = p.y - y;
    }
    const edge = p.coat.handEdge(u, v, pad.u, pad.v);
    if (!edge) {
      this.seat = null;
      return;
    }
    const { nx, ny } = edge;
    const clearance = Math.max(0, (edge.inside ? edge.distance : -edge.distance) * W + offsetX * nx + offsetY * ny);
    let dx = 0;
    let dy = 0;
    if (clearance < 0.14 * reachWidth) {
      const anchor = this.profile.anchor;
      this.point(anchor[0], anchor[1], this.q);
      const x = this.q[0];
      const y = this.q[1];
      let lead = 0;
      let side = 0;
      let weight = 0;
      for (let i = 0; i < 4; i++) {
        const f = this.fingers[i];
        this.digitPoint(f.tip[0], f.tip[1], i, this.q);
        this.point(this.q[0], this.q[1], this.q);
        const ax = this.q[0] - x;
        const ay = this.q[1] - y;
        const out = -nx * ax - ny * ay;
        const k = Math.exp(out / (W * 0.016));
        lead = Math.max(lead, out);
        side += k * (-ny * ax + nx * ay);
        weight += k;
      }
      if (lead > W * 0.009) {
        const shift = Math.max(0, lead - clearance + this.scale * 4);
        const drift = (side / weight) * smooth(0, 1, shift / lead) * 0.78;
        const neck = p.coat.neckWeight(p.pad?.u ?? (p.x - view.x) / W);
        const bearing = 1 - neck * (1 - smooth(0.009, 0.072, lead / W));
        dx = (bearing * (nx * shift + ny * drift)) / W;
        dy = (bearing * (ny * shift - nx * drift)) / W;
      }
    }

    const last = this.seat?.kitten === view.kitten ? this.seat : null;
    const travel = last ? Math.hypot(p.x - last.px, p.y - last.py) : Infinity;
    const reposition = travel / reachWidth > 0.12;
    let f = reposition ? 1 : -Math.expm1(-p.dt / 0.063);
    if (!reposition && view.kitten && last) {
      const correction = W * Math.hypot(dx - last.x, dy - last.y);
      const allowance = 0.105 * reachWidth * p.dt + 0.25 * travel;
      if (correction * f > allowance) f = allowance / correction;
    }
    const seatX = (last?.x ?? dx) + (dx - (last?.x ?? dx)) * f;
    const seatY = (last?.y ?? dy) + (dy - (last?.y ?? dy)) * f;
    this.seat = { x: seatX, y: seatY, px: p.x, py: p.y, kitten: view.kitten };
    this.px += seatX * W;
    this.py += seatY * W;
  }

  contacts(): ScreenPad[] {
    const weights = [0.14, 0.19, 0.18, 0.1, 0.065];
    const pads: ScreenPad[] = this.fingers.map((f, i) => {
      const x = f.tip[0] + (f.p[0] - f.tip[0]) * 0.24;
      const y = f.tip[1] + (f.p[1] - f.tip[1]) * 0.24;
      if (this.articulated) {
        this.digitPoint(x, y, i, this.q);
        this.point(this.q[0], this.q[1], this.q);
      } else {
        this.point(x, y, this.q);
      }
      return { x: this.q[0], y: this.q[1], weight: weights[i] };
    });
    this.point(this.profile.anchor[0], this.profile.anchor[1], this.q);
    pads.push({ x: this.q[0], y: this.q[1], weight: 0.325 });
    return pads;
  }

  digitPoint(x: number, y: number, id: number, out: Float64Array): void {
    const f = this.fingers[id];
    const j = this.joints[id];
    const dx = x - f.m[0];
    const dy = y - f.m[1];
    const along = f.ax * dx + f.ay * dy;
    const gain = smooth(-8, 67, along);
    const boundary = id === 4 ? 1 - smooth(462, 512, y) : 1 - smooth(274, 319, y);
    const amt = gain * boundary;
    const flex = along * j.first + Math.max(0, along - f.prox) * (j.second - j.first);
    const cross = -f.ay * dx + f.ax * dy;
    const bx = dx + f.ax * flex - f.ay * cross * j.wide;
    const by = dy + f.ay * flex + f.ax * cross * j.wide;
    const friction = amt * clamp(along / (f.prox * 1.8));
    const bend = j.flex * Math.sin(Math.PI * clamp(along / (f.prox * 1.88))) * 7 * f.curl;
    out[0] = x + amt * (j.co * bx - j.si * by - dx + f.ay * bend) + friction * j.slipX;
    out[1] = y + amt * (j.si * bx + j.co * by - dy - f.ax * bend) + friction * j.slipY;
  }

  point(x: number, y: number, out: Float64Array, offset = 0): void {
    let u = x - PAD[0];
    let v = y - PAD[1];
    const distal = 1 - smooth(135, 495, y);
    const flex = this.load - 0.16;
    u += flex * distal * 0.042 * (x - PAD[0]);
    v += flex * distal * 0.048 * (y - PAD[1]);
    const knuckle = smooth(140, 350, y) * (1 - smooth(400, 580, y));
    u += knuckle * (this.dx * 11 - flex * 4.3);
    v += knuckle * (this.dy * 9 - flex * 8.3 + this.lift * 8);
    const hx = this.cs * u - this.sn * v;
    const hy = this.sn * u + this.cs * v;
    const wx = x - WRIST[0];
    const wy = y - WRIST[1];
    const sx = this.wx + this.ac * wx - this.as * wy;
    const sy = this.wy + this.as * wx + this.ac * wy;
    const blend = smooth(465, 785, y + 0.29 * (x - WRIST[0]));
    out[offset] = this.px + this.scale * (hx + (sx - hx) * blend);
    out[offset + 1] = this.py + this.scale * (hy + (sy - hy) * blend);
    if (this.sleeveDrop && y > 680) out[offset + 1] += this.sleeveDrop * smooth(680, 1535, y);
    if (this.transition) this.transition.project(out, offset);
  }

  private digitShadows(ctx: CanvasRenderingContext2D): void {
    const k = this.scale;
    const a = this.altitude;
    for (const part of this.parts) {
      if (!part.shadow) continue;
      const f = this.fingers[part.digit];
      const root = f.m;
      const tip = f.tip;
      const u = tip[0] - root[0];
      const v = tip[1] - root[1];
      const s = -f.ay * 40;
      const t = f.ax * 40;
      const det = u * t - v * s;
      this.digitPoint(root[0], root[1], part.digit, this.q);
      this.point(this.q[0], this.q[1], this.q);
      const x = this.q[0];
      const y = this.q[1];
      this.digitPoint(tip[0], tip[1], part.digit, this.q);
      this.point(this.q[0], this.q[1], this.q);
      const X = this.q[0] - x;
      const Y = this.q[1] - y;
      this.digitPoint(root[0] + s, root[1] + t, part.digit, this.q);
      this.point(this.q[0], this.q[1], this.q);
      const Z = this.q[0] - x;
      const W = this.q[1] - y;
      const m = (X * t - Z * v) / det;
      const n = (Y * t - W * v) / det;
      const o = (Z * u - X * s) / det;
      const d = (W * u - Y * s) / det;
      const { soft, tight, margin, w, h } = part.shadow;
      const left = part.left - margin;
      const top = part.top - margin;
      const tx = x - m * root[0] - o * root[1];
      const ty = y - n * root[0] - d * root[1];
      ctx.save();
      ctx.globalAlpha = 0.27 - 0.08 * a;
      ctx.transform(m, n, o, d, tx + k * (8 + 22 * a), ty + k * (13 + 32 * a));
      ctx.drawImage(soft, left, top, w, h);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = (0.31 + 0.18 * this.load) * (1 - a) * (1 - a);
      ctx.transform(m, n, o, d, tx + k * 2.6, ty + k * 4);
      ctx.drawImage(tight, left, top, w, h);
      ctx.restore();
    }
  }

  private shade(ctx: CanvasRenderingContext2D, visibility: number): void {
    const a = this.altitude;
    const k = this.scale;
    const level = this.load;
    ctx.save();
    if (this.articulated) this.digitShadows(ctx);
    for (const { soft, tight, upper, margin } of this.articulated ? this.baseShadows : this.shadows) {
      const co = upper ? this.cs : this.ac;
      const si = upper ? this.sn : this.as;
      const ax = upper ? PAD[0] : WRIST[0];
      const ay = upper ? PAD[1] : WRIST[1];
      const tx = upper ? this.px : this.px + k * this.wx;
      const ty = upper ? this.py : this.py + k * this.wy;
      const w = ART_WIDTH + 2 * margin;
      const h = ART_HEIGHT + 2 * margin;
      const left = -ax - margin;
      const top = -ay - margin;
      const far = upper ? 1 : 1.42;
      // 竖屏高舞台下袖口仅沿屏幕竖直方向向下延展，因此投影矩阵只叠加屏幕 Y 方向斜率，避免前臂斜摆时阴影横向偏移
      const dropSlope =
        !upper && this.sleeveDrop > 0 ? this.sleeveDrop / (ART_HEIGHT - WRIST[1]) : 0;

      ctx.save();
      ctx.translate(tx, ty);
      ctx.transform(k * co, k * si, -k * si, k * co + dropSlope, 0, 0);
      ctx.globalAlpha *= visibility * (upper ? 0.28 : 0.19) * (1 - 0.3 * a);
      ctx.drawImage(soft, left + (9 + 18 * a) * far, top + (13 + 29 * a) * far, w, h);
      ctx.restore();

      ctx.save();
      ctx.translate(tx, ty);
      ctx.transform(k * co, k * si, -k * si, k * co + dropSlope, 0, 0);
      ctx.globalAlpha *= visibility * (upper ? 0.32 + 0.15 * level : 0.09) * (1 - a) * (1 - a);
      ctx.drawImage(tight, left + 2.8, top + 4.1, w, h);
      ctx.restore();
    }
    ctx.restore();
  }

  private triangle(
    ctx: CanvasRenderingContext2D,
    ia: number,
    ib: number,
    ic: number,
    src: readonly [number, number, number, number],
    texture: LoadedPhoto
  ): void {
    const q = this.points;
    const i = ia * 2;
    const j = ib * 2;
    const k = ic * 2;
    const x = XS[ia % NX];
    const y = YS[Math.floor(ia / NX)];
    const u = XS[ib % NX] - x;
    const v = YS[Math.floor(ib / NX)] - y;
    const s = XS[ic % NX] - x;
    const t = YS[Math.floor(ic / NX)] - y;
    const det = u * t - v * s;
    const X = q[j] - q[i];
    const Y = q[j + 1] - q[i + 1];
    const Z = q[k] - q[i];
    const W = q[k + 1] - q[i + 1];
    const m = (X * t - Z * v) / det;
    const n = (Y * t - W * v) / det;
    const b = (Z * u - X * s) / det;
    const d = (W * u - Y * s) / det;
    const cx = (q[i] + q[j] + q[k]) / 3;
    const cy = (q[i + 1] + q[j + 1] + q[k + 1]) / 3;

    ctx.save();
    ctx.beginPath();
    for (const h of [i, j, k]) {
      const ex = q[h] - cx;
      const ey = q[h + 1] - cy;
      const over = 0.68 / Math.max(1, Math.hypot(ex, ey));
      const px = q[h] + ex * over;
      const py = q[h + 1] + ey * over;
      if (h === i) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.clip();
    ctx.transform(m, n, b, d, q[i] - m * x - b * y, q[i + 1] - n * x - d * y);
    ctx.drawImage(texture, src[0], src[1], src[2], src[3], src[0], src[1], src[2], src[3]);
    ctx.restore();
  }

  private drawDigitMesh(
    ctx: CanvasRenderingContext2D,
    part: FingerPart,
    grid: Array<[number, number]>,
    triangles: Array<[number, number, number]>,
    out: Float64Array
  ): void {
    const { left, top, tones, digit } = part;
    const img = tones[Math.round(6 * this.joints[digit].flex)];
    for (let i = 0; i < grid.length; i++) {
      this.digitPoint(grid[i][0], grid[i][1], digit, this.q);
      this.point(this.q[0], this.q[1], out, 2 * i);
    }
    for (const [ia, ib, ic] of triangles) {
      const a = ia * 2;
      const b = ib * 2;
      const c = ic * 2;
      const p = grid[ia];
      const u = grid[ib][0] - p[0];
      const v = grid[ib][1] - p[1];
      const h = grid[ic][0] - p[0];
      const s = grid[ic][1] - p[1];
      const det = u * s - v * h;
      const X = out[b] - out[a];
      const Y = out[b + 1] - out[a + 1];
      const Z = out[c] - out[a];
      const W = out[c + 1] - out[a + 1];
      const m = (X * s - Z * v) / det;
      const n = (Y * s - W * v) / det;
      const o = (Z * u - X * h) / det;
      const d = (W * u - Y * h) / det;
      const cx = (out[a] + out[b] + out[c]) / 3;
      const cy = (out[a + 1] + out[b + 1] + out[c + 1]) / 3;

      ctx.save();
      ctx.beginPath();
      for (const i of [a, b, c]) {
        const dx = out[i] - cx;
        const dy = out[i + 1] - cy;
        const add = 0.56 / Math.max(1, Math.hypot(dx, dy));
        if (i === a) ctx.moveTo(out[i] + dx * add, out[i + 1] + dy * add);
        else ctx.lineTo(out[i] + dx * add, out[i + 1] + dy * add);
      }
      ctx.closePath();
      ctx.clip();
      ctx.transform(m, n, o, d, out[a] - m * p[0] - o * p[1], out[a + 1] - n * p[0] - d * p[1]);
      const x0 = Math.min(p[0], grid[ib][0], grid[ic][0]);
      const y0 = Math.min(p[1], grid[ib][1], grid[ic][1]);
      const lx = Math.max(left, Math.floor(x0) - 2);
      const ly = Math.max(top, Math.floor(y0) - 2);
      const w = Math.min(left + img.width - lx, Math.ceil(Math.max(Math.abs(u), Math.abs(h))) + 5);
      const hh = Math.min(top + img.height - ly, Math.ceil(Math.max(Math.abs(v), Math.abs(s))) + 5);
      ctx.drawImage(img, lx - left, ly - top, w, hh, lx, ly, w, hh);
      ctx.restore();
    }
  }

  private drawDigits(ctx: CanvasRenderingContext2D): void {
    for (const part of this.parts) {
      this.drawDigitMesh(ctx, part, part.grid, part.triangles, part.out);
    }
  }

  /** 移动端快速模式开关：预分配低面数铰链手指网格 + 3×3 掌臂网格，兼顾自然指节弯曲与超低裁切数。 */
  fastMode = false;
  private readonly palmFastCols = [0, 320, 640, ART_WIDTH] as const;
  private readonly palmFastPts = new Float64Array(2 * 4 * 4);
  private readonly palmFastRowsArt = [270, 520, 840, ART_HEIGHT] as const;
  private readonly palmFastRowsRest = [0, 520, 840, ART_HEIGHT] as const;

  private drawDigitsFast(ctx: CanvasRenderingContext2D): void {
    for (const part of this.parts) {
      this.drawDigitMesh(ctx, part, part.fastGrid, part.fastTriangles, part.fastOut);
    }
  }

  private drawPalmFastTri(
    ctx: CanvasRenderingContext2D,
    texture: LoadedPhoto,
    cols: readonly number[],
    rows: readonly number[],
    nxF: number,
    ia: number,
    ib: number,
    ic: number,
    srcX: number,
    srcY: number,
    srcW: number,
    srcH: number
  ): void {
    const pts = this.palmFastPts;
    const i = ia * 2;
    const j = ib * 2;
    const k = ic * 2;
    const x = cols[ia % nxF];
    const y = rows[(ia / nxF) | 0];
    const u = cols[ib % nxF] - x;
    const v = rows[(ib / nxF) | 0] - y;
    const s = cols[ic % nxF] - x;
    const t = rows[(ic / nxF) | 0] - y;
    const det = u * t - v * s;
    if (Math.abs(det) < 1e-4) return;
    const X = pts[j] - pts[i];
    const Y = pts[j + 1] - pts[i + 1];
    const Z = pts[k] - pts[i];
    const W = pts[k + 1] - pts[i + 1];
    const m = (X * t - Z * v) / det;
    const n = (Y * t - W * v) / det;
    const b = (Z * u - X * s) / det;
    const d = (W * u - Y * s) / det;
    const cx = (pts[i] + pts[j] + pts[k]) / 3;
    const cy = (pts[i + 1] + pts[j + 1] + pts[k + 1]) / 3;
    ctx.save();
    ctx.beginPath();
    for (const h of [i, j, k]) {
      const ex = pts[h] - cx;
      const ey = pts[h + 1] - cy;
      const over = 0.72 / Math.max(1, Math.hypot(ex, ey));
      const px = pts[h] + ex * over;
      const py = pts[h + 1] + ey * over;
      if (h === i) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.clip();
    ctx.transform(m, n, b, d, pts[i] - m * x - b * y, pts[i + 1] - n * x - d * y);
    ctx.drawImage(texture, srcX, srcY, srcW, srcH, srcX, srcY, srcW, srcH);
    ctx.restore();
  }

  private drawPalmFast(ctx: CanvasRenderingContext2D, texture: LoadedPhoto): void {
    const cols = this.palmFastCols;
    const rows = this.articulated ? this.palmFastRowsArt : this.palmFastRowsRest;
    const nxF = cols.length;
    const nyF = rows.length;
    for (let r = 0; r < nyF; r++) {
      for (let c = 0; c < nxF; c++) {
        this.point(cols[c], rows[r], this.palmFastPts, 2 * (r * nxF + c));
      }
    }

    for (let r = 0; r < nyF - 1; r++) {
      for (let c = 0; c < nxF - 1; c++) {
        if (r === 0 && c === 2) continue;
        if (r === 2 && c === 0) continue;
        const left = Math.max(0, cols[c] - 4);
        const top = Math.max(0, rows[r] - 4);
        const right = Math.min(ART_WIDTH, cols[c + 1] + 4);
        const bottom = Math.min(ART_HEIGHT, rows[r + 1] + 4);
        const srcW = right - left;
        const srcH = bottom - top;
        const i = r * nxF + c;
        this.drawPalmFastTri(ctx, texture, cols, rows, nxF, i, i + 1, i + nxF, left, top, srcW, srcH);
        this.drawPalmFastTri(ctx, texture, cols, rows, nxF, i + nxF, i + 1, i + nxF + 1, left, top, srcW, srcH);
      }
    }
  }

  drawSkin(ctx: CanvasRenderingContext2D): void {
    if (!this.photo || !this.palm) return;
    if (this.fastMode && !this.transition) {
      ctx.save();
      if (this.articulated) this.drawDigitsFast(ctx);
      this.drawPalmFast(ctx, this.articulated ? this.palm : this.photo);
      ctx.restore();
      return;
    }
    for (let r = 0; r < NY; r++) {
      for (let c = 0; c < NX; c++) {
        this.point(XS[c], YS[r], this.points, 2 * (r * NX + c));
      }
    }
    ctx.save();
    if (this.articulated) this.drawDigits(ctx);
    this.drawPalm(ctx, this.articulated ? this.palm : this.photo);
    ctx.restore();
  }

  private drawPalm(ctx: CanvasRenderingContext2D, texture: LoadedPhoto): void {
    for (const [r, c] of this.cells) {
      if (this.articulated && YS[r + 1] < 318) continue;
      const left = Math.max(0, XS[c] - 4);
      const top = Math.max(0, YS[r] - 4);
      const right = Math.min(ART_WIDTH, XS[c + 1] + 4);
      const bottom = Math.min(ART_HEIGHT, YS[r + 1] + 4);
      const box: readonly [number, number, number, number] = [left, top, right - left, bottom - top];
      const i = r * NX + c;
      this.triangle(ctx, i, i + 1, i + NX, box, texture);
      this.triangle(ctx, i + NX, i + 1, i + NX + 1, box, texture);
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    if (!this.photo) return;
    if (!this.transition) this.shade(ctx, 1);
    this.drawSkin(ctx);
  }
}
