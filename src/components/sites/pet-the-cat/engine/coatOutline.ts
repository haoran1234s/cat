/**
 * 猫体透明度轮廓提取（Marching Squares 等值线段 + 二维空间格栅加速索引）、
 * 颈部吸附边界与软掌覆盖度查询。
 */

import type { CoatSurface } from "./coatSurface";
import type { BareSkin } from "./bareSkin";
import type { EdgeSample, NeckEdge } from "./types";

const ASPECT = 935 / 1517;
const GRID_COLS = 24;
const GRID_ROWS = 16;

function clamp(x: number, a = 0, b = 1): number {
  return Math.max(a, Math.min(b, x));
}

interface OutlinePoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

interface OutlineSegment {
  p: OutlinePoint;
  q: OutlinePoint;
  dx: number;
  dy: number;
  length: number;
  den: number;
}

interface NeckColumn {
  u: number;
  top: number;
  bottom: number;
}

export interface OutlineCatAdapter {
  thickness: number;
  skin: BareSkin | null;
  hasMesh: boolean;
  surface: CoatSurface;
  xy: Float32Array;
  restY(u: number, v: number): number;
  widthScale(u: number): number;
  unmap(u: number, v: number): { u: number; v: number; zone: "head" | "back" | null };
}

/** 从猫体照片透明度提取光滑边界法线与颈部吸附范围，并使用二维空间桶将近邻查询由 O(N) 降至 O(1)。 */
export class CoatOutline {
  maskWidth: number;
  maskHeight: number;
  padMask: Uint8Array;
  neckColumns: NeckColumn[] = [];
  lines: OutlineSegment[] = [];
  topNeck: NeckEdge | null = null;
  bottomNeck: NeckEdge | null = null;
  private readonly buckets: OutlineSegment[][];

  constructor(surface: CoatSurface) {
    const w = 280;
    const h = Math.round((w * surface.sh) / surface.sw);
    const cn = document.createElement("canvas");
    cn.width = w;
    cn.height = h;
    const g = cn.getContext("2d", { willReadFrequently: true });
    if (!g || !surface.img) throw new Error("2D context or image unavailable for CoatOutline");

    const alpha = (radius: number): Uint8ClampedArray => {
      g.clearRect(0, 0, w, h);
      g.filter = `blur(${radius}px)`;
      g.drawImage(surface.img!, 0, 0, w, h);
      return g.getImageData(0, 0, w, h).data;
    };

    const edge = alpha(1);
    const wide = alpha(3.1);
    const A = (data: Uint8ClampedArray, x: number, y: number): number => data[(y * w + x) * 4 + 3];

    this.maskWidth = w;
    this.maskHeight = h;
    this.padMask = new Uint8Array(w * h);
    for (let i = 0; i < this.padMask.length; i++) {
      this.padMask[i] = wide[i * 4 + 3];
    }

    for (let x = Math.ceil(0.13 * w); x < 0.42 * w; x++) {
      let top = 0;
      let bottom = h - 1;
      while (top < bottom && A(edge, x, top) < 128) top++;
      while (bottom > top && A(edge, x, bottom) < 128) bottom--;
      if (bottom > top) {
        this.neckColumns.push({ u: (x + 0.5) / w, top: (top + 0.5) / h, bottom: (bottom + 0.5) / h });
      }
    }

    const point = (x: number, y: number): OutlinePoint => {
      const i = clamp(Math.round(x), 2, w - 3);
      const j = clamp(Math.round(y), 2, h - 3);
      const nx = A(wide, i + 2, j) - A(wide, i - 2, j);
      const ny = A(wide, i, j + 2) - A(wide, i, j - 2);
      const L = Math.hypot(nx, ny) || 1;
      return { x: (x + 0.5) / w, y: ((y + 0.5) / h) * ASPECT, nx: nx / L, ny: ny / L };
    };

    this.buckets = Array.from({ length: GRID_COLS * GRID_ROWS }, () => []);

    for (let y = 1; y < h - 2; y++) {
      for (let x = 1; x < w - 2; x++) {
        const a = A(edge, x, y);
        const b = A(edge, x + 1, y);
        const c = A(edge, x + 1, y + 1);
        const d = A(edge, x, y + 1);
        if (Math.min(a, b, c, d) >= 128 || Math.max(a, b, c, d) < 128) continue;
        const hits: OutlinePoint[] = [];
        if ((a >= 128) !== (b >= 128)) hits.push(point(x + (128 - a) / (b - a), y));
        if ((b >= 128) !== (c >= 128)) hits.push(point(x + 1, y + (128 - b) / (c - b)));
        if ((d >= 128) !== (c >= 128)) hits.push(point(x + (128 - d) / (c - d), y + 1));
        if ((a >= 128) !== (d >= 128)) hits.push(point(x, y + (128 - a) / (d - a)));
        for (let i = 0; i + 1 < hits.length; i += 2) {
          const p = hits[i];
          const q = hits[i + 1];
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const length = Math.hypot(dx, dy);
          if (length > 1e-8) {
            const seg: OutlineSegment = { p, q, dx, dy, length, den: length * length };
            this.lines.push(seg);
            const col = clamp(Math.floor(p.x * GRID_COLS), 0, GRID_COLS - 1);
            const row = clamp(Math.floor((p.y / ASPECT) * GRID_ROWS), 0, GRID_ROWS - 1);
            this.buckets[row * GRID_COLS + col].push(seg);
          }
        }
      }
    }
  }

  padCoverage(u: number, v: number): number {
    const w = this.maskWidth;
    const h = this.maskHeight;
    const x = u * w - 0.5;
    const y = v * h - 0.5;
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 0;
    const col = Math.floor(x);
    const row = Math.floor(y);
    const i = row * w + col;
    const fx = x - col;
    const fy = y - row;
    const a = this.padMask;
    const top = a[i] + (a[i + 1] - a[i]) * fx;
    const bottom = a[i + w] + (a[i + w + 1] - a[i + w]) * fx;
    return (top + (bottom - top) * fy) / 255;
  }

  fitNeck(cat: OutlineCatAdapter): void {
    if (!this.neckColumns.length) return;
    let top = Infinity;
    let innerTop = -Infinity;
    let bottom = -Infinity;
    let innerBottom = Infinity;
    for (const p of this.neckColumns) {
      const a = cat.restY(p.u, p.top);
      const b = cat.restY(p.u, p.bottom);
      top = Math.min(top, a);
      innerTop = Math.max(innerTop, a);
      bottom = Math.max(bottom, b);
      innerBottom = Math.min(innerBottom, b);
    }
    this.topNeck = { side: 1, limit: top, seat: top + 0.6 * (innerTop - top) };
    this.bottomNeck = { side: -1, limit: bottom, seat: bottom + 0.45 * (innerBottom - bottom) };
  }

  near(cat: OutlineCatAdapter, u: number, v: number): EdgeSample | null {
    const mat = cat.unmap(u, v);
    const U = mat.u;
    const V = mat.v * ASPECT;
    let best = Infinity;
    let closest: OutlineSegment | null = null;

    // 优先在局部空间桶内由近及远搜索，大幅削减移动端高频触控查询耗时
    const centerCol = clamp(Math.floor(U * GRID_COLS), 0, GRID_COLS - 1);
    const centerRow = clamp(Math.floor((V / ASPECT) * GRID_ROWS), 0, GRID_ROWS - 1);
    const cellW = 1 / GRID_COLS;
    const cellH = ASPECT / GRID_ROWS;
    const minCellSpan = Math.min(cellW, cellH);

    for (let radius = 0; radius <= 6; radius++) {
      const r0 = Math.max(0, centerRow - radius);
      const r1 = Math.min(GRID_ROWS - 1, centerRow + radius);
      const c0 = Math.max(0, centerCol - radius);
      const c1 = Math.min(GRID_COLS - 1, centerCol + radius);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (radius > 0 && r > r0 && r < r1 && c > c0 && c < c1) continue;
          const bucket = this.buckets[r * GRID_COLS + c];
          for (let bi = 0; bi < bucket.length; bi++) {
            const line = bucket[bi];
            const { p, dx, dy, den } = line;
            const t = clamp(((U - p.x) * dx + (V - p.y) * dy) / den);
            const ex = p.x + t * dx - U;
            const ey = p.y + t * dy - V;
            const d = ex * ex + ey * ey;
            if (d < best) {
              best = d;
              closest = line;
            }
          }
        }
      }
      // 下一环的最小可能距离已大于当前最优距离时提前终止
      const ringBound = radius * minCellSpan;
      if (closest && best <= ringBound * ringBound) break;
    }

    if (!closest) {
      for (const line of this.lines) {
        const { p, dx, dy, den } = line;
        const t = clamp(((U - p.x) * dx + (V - p.y) * dy) / den);
        const ex = p.x + t * dx - U;
        const ey = p.y + t * dy - V;
        const d = ex * ex + ey * ey;
        if (d < best) {
          best = d;
          closest = line;
        }
      }
    }
    if (!closest) return null;

    let sum = 0;
    let x = 0;
    let y = 0;
    let nx = 0;
    let ny = 0;
    const sigma = 0.014;
    const limit = sigma * sigma * 8;

    const pCol = clamp(Math.floor(closest.p.x * GRID_COLS), 0, GRID_COLS - 1);
    const pRow = clamp(Math.floor((closest.p.y / ASPECT) * GRID_ROWS), 0, GRID_ROWS - 1);
    const colSpan = Math.ceil(0.065 * GRID_COLS) + 1;
    const rowSpan = Math.ceil((0.065 / ASPECT) * GRID_ROWS) + 1;
    const r0 = Math.max(0, pRow - rowSpan);
    const r1 = Math.min(GRID_ROWS - 1, pRow + rowSpan);
    const c0 = Math.max(0, pCol - colSpan);
    const c1 = Math.min(GRID_COLS - 1, pCol + colSpan);

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bucket = this.buckets[r * GRID_COLS + c];
        for (let bi = 0; bi < bucket.length; bi++) {
          const l = bucket[bi];
          const p = l.p;
          if (Math.abs(p.x - closest.p.x) > 0.065 || Math.abs(p.y - closest.p.y) > 0.065) continue;
          const k = clamp(((U - p.x) * l.dx + (V - p.y) * l.dy) / l.den);
          const ex = p.x + k * l.dx;
          const ey = p.y + k * l.dy;
          const delta = (ex - U) ** 2 + (ey - V) ** 2 - best;
          if (delta > limit) continue;
          const weight = Math.exp(-delta / (2 * sigma * sigma)) * l.length;
          sum += weight;
          x += ex * weight;
          y += ey * weight;
          nx += (p.nx + (l.q.nx - p.nx) * k) * weight;
          ny += (p.ny + (l.q.ny - p.ny) * k) * weight;
        }
      }
    }

    x /= sum;
    y /= sum * ASPECT;
    const shaped = cat.thickness !== 1 || Boolean(cat.skin);
    const restY = shaped ? cat.restY(x, y) : y;
    if (shaped) {
      const slope = ((cat.restY(x + 0.001, y) - cat.restY(x - 0.001, y)) * ASPECT) / 0.002;
      ny /= cat.widthScale(x);
      nx -= slope * ny;
    }
    const norm = Math.hypot(nx, ny) || 1;
    const X = cat.hasMesh ? cat.surface.sample(cat.xy, x, y, 0) : x;
    const Y = cat.hasMesh ? cat.surface.sample(cat.xy, x, y, 1) : restY;
    return {
      u: X,
      v: Y,
      nx: nx / norm,
      ny: ny / norm,
      distance: Math.hypot(u - X, (v - Y) * ASPECT),
      restDistance: Math.hypot(u - x, (v - restY) * ASPECT),
      inside: Boolean(mat.zone),
      zone: x < 0.282 ? "head" : "back",
    };
  }
}
