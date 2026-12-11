/**
 * 尾根与臀部网格的无缝过渡楔形耦合（TailSocket）。
 */

import type { CatTail } from "./catTail";
import type { CoatSurface } from "./coatSurface";
import type { CatVertex, TailCenter, TailNode } from "./types";

const ASPECT = 935 / 1517;

interface Normal2D {
  x: number;
  y: number;
}

interface WedgeVertex {
  j: number;
  i: number;
  f: number;
  d: number;
  w: number;
  x: number;
  y: number;
}

function clamp(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function smooth(lo: number, hi: number, x: number): number {
  const k = clamp((x - lo) / (hi - lo));
  return k * k * (3 - 2 * k);
}

function frame(nodes: TailNode[], i: number, rest: boolean, out: Normal2D = { x: 0, y: 0 }): Normal2D {
  const a = nodes[Math.max(0, i - 1)];
  const b = nodes[Math.min(nodes.length - 1, i + 1)];
  const x = rest ? b.x - a.x : b.u - a.u;
  const y = rest ? b.y - a.y : b.v - a.v;
  const inv = 1 / (Math.hypot(x, y) || 1);
  out.x = -y * inv;
  out.y = x * inv;
  return out;
}

function influence(arc: number, d: number): number {
  const along = smooth(0.013, 0.092, arc);
  const edge = smooth(0.042, 0.103, Math.abs(d));
  return along * (1 - (1 - along) * edge);
}

/** 负责猫尾根部与猫体曲面之间的平滑形变融合。 */
export class TailSocket {
  tail: CatTail;
  rest: Normal2D[];
  normals: Normal2D[];
  raw: Float32Array;
  centers: TailCenter[];
  wedge: WedgeVertex[] = [];
  surface: CoatSurface | null = null;
  bound: Float32Array | null = null;

  constructor(tail: CatTail, vertices: CatVertex[]) {
    this.tail = tail;
    const nodes = tail.nodes;
    this.rest = nodes.map((_, i) => frame(nodes, i, true));
    this.normals = nodes.map(() => ({ x: 0, y: 0 }));
    this.raw = new Float32Array(vertices.length * 2);
    this.centers = nodes.map((n) => ({ u: n.u, v: n.v }));

    for (let j = 0; j < vertices.length; j++) {
      const { x, y } = vertices[j];
      const Y = y * ASPECT;
      if (x < 0.746 || x > 0.836 || y < 0.275 || y > 0.68) continue;
      let i = 0;
      let f = 0;
      let d = 0;
      let best = Infinity;
      for (let k = 0; k < 8; k++) {
        const a = nodes[k];
        const b = nodes[k + 1];
        const tx = (b.x - a.x) / a.length;
        const ty = (b.y - a.y) / a.length;
        const t = clamp(((x - a.x) * tx + (Y - a.y) * ty) / a.length);
        const rx = x - a.x - (b.x - a.x) * t;
        const ry = Y - a.y - (b.y - a.y) * t;
        const l = rx * rx + ry * ry;
        if (l < best) {
          best = l;
          i = k;
          f = t;
          d = -rx * ty + ry * tx;
        }
      }
      const a = nodes[i];
      const arc = a.arc + f * a.length;
      if (a.arc === 0 && f === 0) continue;
      const w = influence(arc, d);
      if (w < 0.00001) continue;
      this.wedge.push({ j: 2 * j, i, f, d, w, x, y: Y });
    }
  }

  update(surface: CoatSurface, xy: Float32Array, light: Float32Array): void {
    this.surface = surface;
    this.raw.set(xy);
    this.bound = xy;
    const nodes = this.tail.nodes;
    const R = this.rest;
    const N = this.normals;
    this.tail.centers = this.centers;
    for (let i = 0; i < 9; i++) frame(nodes, i, false, N[i]);
    for (const p of this.wedge) {
      const { j, i, f, d, w } = p;
      const g = 1 - f;
      const a = nodes[i];
      const b = nodes[i + 1];
      const dx = (a.u - a.x) * g + (b.u - b.x) * f + d * ((N[i].x - R[i].x) * g + (N[i + 1].x - R[i + 1].x) * f);
      const dy = (a.v - a.y) * g + (b.v - b.y) * f + d * ((N[i].y - R[i].y) * g + (N[i + 1].y - R[i + 1].y) * f);
      xy[j] += w * (p.x + dx - xy[j]);
      xy[j + 1] += w * ((p.y + dy) / ASPECT - xy[j + 1]);
      light[j] *= 1 - w;
      light[j + 1] *= 1 - w;
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const p = this.centers[i];
      if (n.arc < 0.095) {
        [p.u, p.v] = this.seat(i, 0, 0, n.u, n.v);
      } else {
        p.u = n.u;
        p.v = n.v;
      }
    }
  }

  seat(i: number, d: number, ext: number, x: number, y: number): [number, number] {
    const a = this.tail.nodes[i];
    const normal = this.rest[i];
    const arc = a.arc + ext;
    const w = influence(arc, d);
    if (w >= 1 || !this.surface || !this.bound) return [x, y];
    const u = a.x + ext * normal.y + d * normal.x;
    const v = (a.y - ext * normal.x + d * normal.y) / ASPECT;
    const bx = this.surface.sample(this.raw, u, v, 0);
    const by = this.surface.sample(this.raw, u, v, 1) * ASPECT;
    const tx = bx + (x - bx) * w;
    const ty = by + (y - by) * w;
    const away = smooth(0.06, 0.088, arc);
    if (away >= 1) return [tx, ty];
    const mx = this.surface.sample(this.bound, u, v, 0);
    const my = this.surface.sample(this.bound, u, v, 1) * ASPECT;
    return [mx + (tx - mx) * away, my + (ty - my) * away];
  }
}
