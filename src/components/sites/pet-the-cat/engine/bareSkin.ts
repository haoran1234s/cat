/**
 * 斯芬克斯无毛猫（sphynx）专属表皮滑动与褶皱光影变形模型。
 */

import type { CatVertex, StrokeInput } from "./types";

const ASPECT = 935 / 1517;

function limit(x: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, x));
}

function smooth(a: number, b: number, x: number): number {
  const t = limit((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 无毛表皮受手掌推动时产生的前推褶皱嵴与次级皱纹。 */
export class BareSkin {
  dx = 0;
  dy = 0;
  amount = 0;
  u = 0.4;
  v = 0.48;
  nx = 1;
  ny = 0;
  width = 0.05;
  seated = false;

  update(dt: number, input: StrokeInput | null): void {
    const contact = Boolean(input && input.zone !== "tail" && input.pressure > 0.025);
    const tau = contact ? 0.115 : 0.095;
    const decay = Math.exp(-dt / tau);
    this.dx *= decay;
    this.dy *= decay;
    if (contact && input) {
      const gain = tau * (1 - decay) * input.pressure;
      this.dx += gain * limit(input.dx, -0.8, 0.8);
      this.dy += gain * limit(input.dy * ASPECT, -0.8, 0.8);
    }
    const len = Math.hypot(this.dx, this.dy);
    if (len < 0.00018) {
      this.amount = 0;
      this.seated = false;
      return;
    }
    this.nx = this.dx / len;
    this.ny = this.dy / len;
    const capped = Math.min(len, 0.032);
    this.dx = this.nx * capped;
    this.dy = this.ny * capped;
    this.amount = capped / 0.032;
    if (!contact || !input) {
      this.seated = false;
      return;
    }
    let total = 0;
    let u = 0;
    let v = 0;
    for (const pad of input.pads) {
      const ahead = (pad.u - input.u) * this.nx + (pad.v - input.v) * ASPECT * this.ny;
      const w = pad.coverage * pad.weight * Math.exp(limit(ahead * 34, -4, 4));
      total += w;
      u += w * pad.u;
      v += w * pad.v;
    }
    if (!total) return;
    const blend = this.seated ? -Math.expm1(-dt / 0.028) : 1;
    this.u += (u / total - this.u) * blend;
    this.v += (v / total - this.v) * blend;
    this.width = limit(input.width + 0.01, 0.043, 0.076);
    this.seated = true;
  }

  deform(vertex: CatVertex, out: Float64Array): void {
    if (!this.amount) return;
    const x = vertex.x - this.u;
    const y = (vertex.y - this.v) * ASPECT;
    if (Math.abs(x) > 0.16 || Math.abs(y) > 0.16) return;
    const along = x * this.nx + y * this.ny;
    const cross = -x * this.ny + y * this.nx;
    const across = cross / this.width;
    if (Math.abs(across) > 2.4 || along < -0.135 || along > 0.14) return;

    const nape = Math.exp(-(((vertex.x - 0.287) / 0.128) ** 2));
    const mobility =
      (0.51 + 0.49 * nape) *
      (0.32 + 0.68 * smooth(0.145, 0.231, vertex.x)) *
      (1 - 0.84 * Math.max(vertex.ear1, vertex.ear2)) *
      (1 - smooth(0.702, 0.806, vertex.x));
    const amount = this.amount * mobility;
    const envelope = Math.exp(-across * across);
    const center = 0.038 - 0.014 * Math.min(across * across, 2) + 0.003 * across;
    const ridge = (along - center) / 0.015;
    const secondary = (along - center - 0.032) / 0.017;
    const main = Math.exp(-ridge * ridge);
    const small = Math.exp(-secondary * secondary);
    const drag = Math.exp(-(((along + 0.014) / (along < -0.014 ? 0.074 : 0.046)) ** 2));
    const slide = amount * envelope * (0.018 * drag - 0.003 * main);

    out[0] += this.nx * slide;
    out[1] += (this.ny * slide) / ASPECT;
    const incidence = -0.57 * this.nx - 0.82 * this.ny;
    out[2] +=
      amount *
      envelope *
      (incidence * (0.23 * ridge * main + 0.093 * secondary * small * nape) - 0.031 * main);
  }
}
