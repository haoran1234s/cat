/**
 * 猫尾三角条带纹理映射渲染器（小分辨率走无接缝双线性软件光栅化，超大屏走 Canvas 仿射三角形）。
 */

import type { CatTail } from "./catTail";
import type { LoadedPhoto } from "./photoLoader";
import type { TailSocket } from "./tailSocket";
import type { TailNode, ViewMetrics } from "./types";

const PHOTO_WIDTH = 1517;
const STRIP_ORIGIN = 20;
const HALF_WIDTH = 100;
const BAND_HEIGHT = 50;

interface PremulTexture {
  texels: Uint8ClampedArray;
  stride: number;
  height: number;
}

interface StripVertex {
  s: number;
  t: number;
  x: number;
  y: number;
}

interface TailRegion {
  x: number;
  y: number;
  w: number;
}

interface CachedTailNodeShape {
  u: number;
  v: number;
  widthScale: number;
  furTravel: number;
}

function hasInk(
  pixels: ImageData,
  left: number,
  top: number,
  right: number,
  bottom: number
): boolean {
  const x0 = Math.max(0, Math.floor(left) - 3);
  const x1 = Math.min(pixels.width, Math.ceil(right) + 3);
  const y0 = Math.max(0, top - 3);
  const y1 = Math.min(pixels.height, bottom + 3);
  for (let y = y0; y < y1; y++) {
    let alpha = (y * pixels.width + x0) * 4 + 3;
    for (let x = x0; x < x1; x++, alpha += 4) {
      if (pixels.data[alpha]) return true;
    }
  }
  return false;
}

function buildTexture(pixels: ImageData): PremulTexture {
  const { width, height, data } = pixels;
  const stride = width + 2;
  const texels = new Uint8ClampedArray(4 * stride * (height + 2));
  for (let y = 0; y < height + 2; y++) {
    const row = width * Math.max(0, Math.min(height - 1, y - 1));
    for (let x = 0; x < stride; x++) {
      const s = 4 * (row + Math.max(0, Math.min(width - 1, x - 1)));
      const d = 4 * (y * stride + x);
      const a = data[s + 3];
      texels[d] = (data[s] * a) / 255;
      texels[d + 1] = (data[s + 1] * a) / 255;
      texels[d + 2] = (data[s + 2] * a) / 255;
      texels[d + 3] = a;
    }
  }
  return { texels, stride, height };
}

function rasterTriangle(
  dst: ImageData,
  tex: PremulTexture,
  a: StripVertex,
  b: StripVertex,
  c: StripVertex,
  dpr: number
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ex = c.x - a.x;
  const ey = c.y - a.y;
  const det = dx * ey - ex * dy;
  if (Math.abs(det) < 0.00001) return;

  const u = b.s - a.s;
  const v = b.t - a.t;
  const p = c.s - a.s;
  const q = c.t - a.t;
  const ux = (u * ey - p * dy) / det;
  const uy = (p * dx - u * ex) / det;
  const vx = (v * ey - q * dy) / det;
  const vy = (q * dx - v * ex) / det;

  const ab = Math.hypot(dx, dy);
  const ac = Math.hypot(ex, ey);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const per = ab + ac + bc;
  const radius = Math.abs(det) / per;
  const cx = (a.x * bc + b.x * ac + c.x * ab) / per;
  const cy = (a.y * bc + b.y * ac + c.y * ab) / per;
  const pad = Math.min(1.5 * radius, 0.72 * dpr);
  const expand = 1 + (pad + 0.65) / radius;
  const edgeFor = (x: number, y: number): { x: number; y: number } => ({
    x: cx + (x - cx) * expand,
    y: cy + (y - cy) * expand,
  });

  let lo = edgeFor(a.x, a.y);
  let mid = edgeFor(b.x, b.y);
  let hi = edgeFor(c.x, c.y);
  const top = Math.max(0, Math.ceil(Math.min(lo.y, mid.y, hi.y) - 0.5));
  const bottom = Math.min(dst.height, Math.ceil(Math.max(lo.y, mid.y, hi.y) - 0.5));
  const flip = Math.sign(det);
  const ax = (-dy / ab) * flip;
  const ay = (dx / ab) * flip;
  const bx = (-(c.y - b.y) / bc) * flip;
  const by = ((c.x - b.x) / bc) * flip;
  const kx = (ey / ac) * flip;
  const ky = (-ex / ac) * flip;

  const leftS = Math.max(0, Math.floor(Math.min(a.s, b.s, c.s)) - 2) + 0.5;
  const rightS = Math.min(tex.stride - 2, Math.ceil(Math.max(a.s, b.s, c.s)) + 2) + 0.5;
  const topT = Math.max(0, Math.floor(Math.min(a.t, b.t, c.t)) - 2) + 0.5;
  const bottomT = Math.min(tex.height, Math.ceil(Math.max(a.t, b.t, c.t)) + 2) + 0.5;

  if (lo.y > mid.y) [lo, mid] = [mid, lo];
  if (mid.y > hi.y) [mid, hi] = [hi, mid];
  if (lo.y > mid.y) [lo, mid] = [mid, lo];

  const long = (hi.x - lo.x) / (hi.y - lo.y);
  const first = mid.y === lo.y ? 0 : (mid.x - lo.x) / (mid.y - lo.y);
  const last = hi.y === mid.y ? 0 : (hi.x - mid.x) / (hi.y - mid.y);
  const { stride, texels } = tex;
  const srcStride = 4 * stride;
  const out = dst.data;

  for (let y = top; y < bottom; y++) {
    const cyRow = y + 0.5;
    const x1 = lo.x + (cyRow - lo.y) * long;
    const x2 = cyRow < mid.y ? lo.x + (cyRow - lo.y) * first : mid.x + (cyRow - mid.y) * last;
    const left = Math.max(0, Math.ceil(Math.min(x1, x2) - 0.5));
    const right = Math.min(dst.width, Math.ceil(Math.max(x1, x2) - 0.5));
    let sx = a.s + 0.5 + (left + 0.5 - a.x) * ux + (cyRow - a.y) * uy;
    let sy = a.t + 0.5 + (left + 0.5 - a.x) * vx + (cyRow - a.y) * vy;
    let f0 = (left + 0.5 - a.x) * ax + (cyRow - a.y) * ay + pad + 0.5;
    let f1 = (left + 0.5 - b.x) * bx + (cyRow - b.y) * by + pad + 0.5;
    let f2 = (left + 0.5 - c.x) * kx + (cyRow - c.y) * ky + pad + 0.5;

    for (
      let x = left, d = 4 * (y * dst.width + left);
      x < right;
      x++, d += 4, sx += ux, sy += vx, f0 += ax, f1 += bx, f2 += kx
    ) {
      if (sx < leftS || sx >= rightS || sy < topT || sy >= bottomT) continue;
      const cover = Math.min(1, f0, f1, f2);
      if (cover <= 0) continue;
      const ix = sx | 0;
      const iy = sy | 0;
      const s = 4 * (iy * stride + ix);
      const h = s + srcStride;
      const fx = sx - ix;
      const fy = sy - iy;
      const tl = (1 - fx) * (1 - fy);
      const tr = fx * (1 - fy);
      const bl = (1 - fx) * fy;
      const br = fx * fy;
      const alpha = cover * (texels[s + 3] * tl + texels[s + 7] * tr + texels[h + 3] * bl + texels[h + 7] * br);
      if (alpha < 0.5) continue;
      const r = texels[s] * tl + texels[s + 4] * tr + texels[h] * bl + texels[h + 4] * br;
      const g = texels[s + 1] * tl + texels[s + 5] * tr + texels[h + 1] * bl + texels[h + 5] * br;
      const blCh = texels[s + 2] * tl + texels[s + 6] * tr + texels[h + 2] * bl + texels[h + 6] * br;
      if (alpha >= 254.5) {
        out[d] = r;
        out[d + 1] = g;
        out[d + 2] = blCh;
        out[d + 3] = 255;
        continue;
      }
      const under = out[d + 3] * (1 - alpha / 255);
      const combined = alpha + under;
      out[d] = (255 * r * cover + under * out[d]) / combined;
      out[d + 1] = (255 * g * cover + under * out[d + 1]) / combined;
      out[d + 2] = (255 * blCh * cover + under * out[d + 2]) / combined;
      out[d + 3] = combined;
    }
  }
}

function drawTriangle(
  g: CanvasRenderingContext2D,
  photo: LoadedPhoto,
  a: StripVertex,
  b: StripVertex,
  c: StripVertex
): void {
  const u = b.s - a.s;
  const v = b.t - a.t;
  const p = c.s - a.s;
  const q = c.t - a.t;
  const D = u * q - v * p;
  const X = b.x - a.x;
  const Y = b.y - a.y;
  const Z = c.x - a.x;
  const W = c.y - a.y;
  const m = (X * q - Z * v) / D;
  const n = (Y * q - W * v) / D;
  const h = (Z * u - X * p) / D;
  const k = (W * u - Y * p) / D;
  const ab = Math.hypot(X, Y);
  const ac = Math.hypot(Z, W);
  const bc = Math.hypot(X - Z, Y - W);
  const perimeter = ab + ac + bc;
  if (perimeter < 0.0001) return;

  const cx = (a.x * bc + b.x * ac + c.x * ab) / perimeter;
  const cy = (a.y * bc + b.y * ac + c.y * ab) / perimeter;
  const expand = Math.min(1.5, (0.72 * perimeter) / Math.max(0.01, Math.abs(X * W - Y * Z)));

  g.save();
  g.beginPath();
  for (const pt of [a, b, c]) {
    const dx = (pt.x - cx) * expand;
    const dy = (pt.y - cy) * expand;
    if (pt === a) g.moveTo(pt.x + dx, pt.y + dy);
    else g.lineTo(pt.x + dx, pt.y + dy);
  }
  g.closePath();
  g.clip();
  g.transform(m, n, h, k, a.x - m * a.s - h * a.t, a.y - n * a.s - k * a.t);
  const l = Math.max(0, Math.floor(Math.min(a.s, b.s, c.s)) - 2);
  const t = Math.max(0, Math.min(a.t, b.t, c.t) - 2);
  const w = Math.min(photo.width, Math.ceil(Math.max(a.s, b.s, c.s)) + 2) - l;
  const height = Math.min(photo.height, Math.max(a.t, b.t, c.t) + 2) - t;
  g.drawImage(photo, l, t, w, height, l, t, w, height);
  g.restore();
}

function drawSections(
  view: TailRegion,
  tail: CatTail,
  socket: TailSocket,
  visible: boolean[][],
  draw: (a: StripVertex, b: StripVertex, c: StripVertex) => void
): void {
  const nodes = tail.nodes;
  const photo = tail.image;
  if (!photo) return;
  let previous: StripVertex[] | null = null;
  for (let j = -1; j <= nodes.length; j++) {
    const i = Math.max(0, Math.min(nodes.length - 1, j));
    const n = nodes[i];
    const a = nodes[Math.max(0, i - 1)];
    const b = nodes[Math.min(nodes.length - 1, i + 1)];
    const dx = b.u - a.u;
    const dy = b.v - a.v;
    const length = Math.hypot(dx, dy) || 1;
    const tx = dx / length;
    const ty = dy / length;
    const S = STRIP_ORIGIN + n.arc * PHOTO_WIDTH;
    const s = j < 0 ? 0 : j === nodes.length ? photo.width : S;
    const ext = (s - S) / PHOTO_WIDTH;
    const x = n.u + ext * tx;
    const y = n.v + ext * ty;
    const row: StripVertex[] = [];
    for (let t = 0; t <= photo.height; t += BAND_HEIGHT) {
      const across = (t - HALF_WIDTH) / PHOTO_WIDTH;
      const d = across * n.widthScale;
      const nap = n.furTravel * Math.min(1, Math.abs(across) / n.r);
      const px = x - d * ty + nap * tx;
      const py = y + d * tx + nap * ty;
      const [u, v] = n.arc < 0.095 ? socket.seat(i, across, ext, px, py) : [px, py];
      row.push({ s, t, x: view.x + u * view.w, y: view.y + v * view.w });
    }
    if (previous) {
      for (let k = 0; k < row.length - 1; k++) {
        if (!visible[j][k]) continue;
        draw(previous[k], row[k], previous[k + 1]);
        draw(previous[k + 1], row[k], row[k + 1]);
      }
    }
    previous = row;
  }
}

/** 猫尾缓存离屏渲染器，仅在形态变化超过亚像素阈值时重绘。 */
export class TailPhoto {
  photo: HTMLCanvasElement;
  ink: CanvasRenderingContext2D;
  shape: CachedTailNodeShape[] = [];
  tex: PremulTexture | null = null;
  visible: boolean[][] = [];
  lastJoint: number[] | null = null;
  image: LoadedPhoto | null = null;
  w = 0;
  d = 0;
  left = 0;
  top = 0;
  usedW = 0;
  usedH = 0;
  buffer: ImageData | null = null;

  constructor() {
    this.photo = document.createElement("canvas");
    const ctx = this.photo.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for TailPhoto");
    this.ink = ctx;
  }

  setSections(pixels: ImageData, nodes: TailNode[]): void {
    this.tex = buildTexture(pixels);
    const edges = [0, ...nodes.map((n) => STRIP_ORIGIN + n.arc * PHOTO_WIDTH), pixels.width];
    this.visible = [];
    for (let i = 1; i < edges.length; i++) {
      const bands: boolean[] = [];
      for (let top = 0; top < pixels.height; top += BAND_HEIGHT) {
        bands.push(hasInk(pixels, edges[i - 1], top, edges[i], top + BAND_HEIGHT));
      }
      this.visible.push(bands);
    }
  }

  draw(g: CanvasRenderingContext2D, view: ViewMetrics, tail: CatTail, socket: TailSocket): void {
    if (!tail.image || !this.tex) return;
    const nodes = tail.nodes;
    const W = view.w;
    const d = view.dpr;
    const joint: number[] = [];
    for (const i of [2, 4]) {
      const n = nodes[i];
      const normal = socket.normals[i];
      for (const off of [-0.031, 0.031]) {
        joint.push(...socket.seat(i, off, 0, n.u + off * normal.x, n.v + off * normal.y));
      }
    }
    const moved =
      !this.lastJoint ||
      joint.some((v, i) => Math.abs(v - this.lastJoint![i]) * W * d > 0.26);
    const changed =
      moved ||
      this.image !== tail.image ||
      this.w !== W ||
      this.d !== d ||
      nodes.some(
        (n, i) =>
          !this.shape[i] ||
          Math.max(
            Math.abs(n.u - this.shape[i].u),
            Math.abs(n.v - this.shape[i].v),
            n.r * Math.abs(n.widthScale - this.shape[i].widthScale),
            Math.abs(n.furTravel - this.shape[i].furTravel)
          ) >
            0.36 / (W * d)
      );

    if (changed) {
      this.lastJoint = joint;
      this.image = tail.image;
      this.w = W;
      this.d = d;
      this.shape = nodes.map((n) => ({
        u: n.u,
        v: n.v,
        widthScale: n.widthScale,
        furTravel: n.furTravel,
      }));
      const margin = W * 0.084;
      this.left = Math.floor((Math.min(...nodes.map((n) => n.u)) * W - margin) * d) / d;
      this.top = Math.floor((Math.min(...nodes.map((n) => n.v)) * W - margin) * d) / d;
      const right = Math.max(...nodes.map((n) => n.u)) * W + margin;
      const bottom = Math.max(...nodes.map((n) => n.v)) * W + margin;
      const neededW = Math.ceil((right - this.left) * d);
      const neededH = Math.ceil((bottom - this.top) * d);
      if (neededW > this.photo.width || neededH > this.photo.height) {
        this.photo.width = Math.ceil(Math.max(neededW, this.photo.width) / 64) * 64;
        this.photo.height = Math.ceil(Math.max(neededH, this.photo.height) / 64) * 64;
      }
      this.usedW = neededW;
      this.usedH = neededH;
      const c = this.ink;
      const region: TailRegion = { x: -this.left * d, y: -this.top * d, w: W * d };
      if (region.w <= PHOTO_WIDTH) {
        let buffer = this.buffer;
        if (!buffer || neededW > buffer.width || neededH > buffer.height) {
          const bw = Math.ceil(Math.max(neededW, buffer?.width ?? 0) / 64) * 64;
          const bh = Math.ceil(Math.max(neededH, buffer?.height ?? 0) / 64) * 64;
          buffer = this.buffer = c.createImageData(bw, bh);
        }
        buffer.data.fill(0, 0, 4 * buffer.width * neededH);
        const tex = this.tex;
        drawSections(region, tail, socket, this.visible, (a, b, e) =>
          rasterTriangle(buffer!, tex, a, b, e, d)
        );
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, this.photo.width, this.photo.height);
        c.putImageData(buffer, 0, 0, 0, 0, neededW, neededH);
      } else {
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, this.photo.width, this.photo.height);
        c.setTransform(d, 0, 0, d, 0, 0);
        const tailImg = tail.image;
        drawSections({ x: -this.left, y: -this.top, w: W }, tail, socket, this.visible, (a, b, e) =>
          drawTriangle(c, tailImg, a, b, e)
        );
      }
    }
    g.drawImage(
      this.photo,
      0,
      0,
      this.usedW,
      this.usedH,
      view.x + this.left,
      view.y + this.top,
      this.usedW / d,
      this.usedH / d
    );
  }
}
