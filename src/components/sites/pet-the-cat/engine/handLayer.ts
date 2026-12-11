/**
 * 手臂袖口底边延展计算与离屏硬件双线性降采样投影合成器。
 * 彻底避免每帧调用 CanvasRenderingContext2D.filter="blur(...)" 造成的移动端 CPU 软模糊卡顿。
 */

import type { ProjectableHand, ViewMetrics } from "./types";

/** 计算袖口底部是否悬空，若未触及舞台底边则返回需要向下延展的像素高度。 */
export function sleeveReach(
  hand: ProjectableHand,
  view: ViewMetrics,
  left: number,
  right: number
): number {
  const a = new Float64Array(2);
  const b = new Float64Array(2);
  hand.point(left, 1535, a);
  hand.point(right, 1535, b);
  if (Math.max(a[0], b[0]) < 0 || Math.min(a[0], b[0]) > view.width) return 0;
  let minY = Infinity;
  if (a[0] >= 0 && a[0] <= view.width) minY = a[1];
  if (b[0] >= 0 && b[0] <= view.width) minY = Math.min(minY, b[1]);
  for (const side of [0, view.width]) {
    const t = (side - a[0]) / (b[0] - a[0]);
    if (t >= 0 && t <= 1) minY = Math.min(minY, a[1] + (b[1] - a[1]) * t);
  }
  return Math.max(0, view.height + 3 - minY);
}

/** 渲染变形后的手掌层并通过二次降采样叠加自然柔影与近触紧影（零 ctx.filter 开销）。 */
export class HandLayer {
  skin: HTMLCanvasElement;
  tint: HTMLCanvasElement;
  blurBuf: HTMLCanvasElement;
  ink: CanvasRenderingContext2D;
  small: CanvasRenderingContext2D;
  blurCtx: CanvasRenderingContext2D;

  constructor() {
    this.skin = document.createElement("canvas");
    this.tint = document.createElement("canvas");
    this.blurBuf = document.createElement("canvas");
    const ink = this.skin.getContext("2d");
    const small = this.tint.getContext("2d");
    const blurCtx = this.blurBuf.getContext("2d");
    if (!ink || !small || !blurCtx) throw new Error("2D context unavailable for HandLayer");
    this.ink = ink;
    this.small = small;
    this.blurCtx = blurCtx;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    view: ViewMetrics,
    paint: (g: CanvasRenderingContext2D) => void,
    altitude: number
  ): void {
    const w = view.width;
    const h = view.height;
    const d = view.dpr;
    const W = Math.round(w * d);
    const H = Math.round(h * d);
    if (this.skin.width !== W || this.skin.height !== H) {
      this.skin.width = W;
      this.skin.height = H;
      this.tint.width = Math.max(1, Math.round(w * 0.28));
      this.tint.height = Math.max(1, Math.round(h * 0.28));
      this.blurBuf.width = Math.max(1, Math.round(w * 0.14));
      this.blurBuf.height = Math.max(1, Math.round(h * 0.14));
    }
    const g = this.ink;
    const q = this.small;
    const b = this.blurCtx;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(d, 0, 0, d, 0, 0);
    g.save();
    paint(g);
    g.restore();

    // 两级低分辨率硬件双线性降采样实现自然柔和阴影，替代极慢的 ctx.filter
    const bw = this.blurBuf.width;
    const bh = this.blurBuf.height;
    b.clearRect(0, 0, bw, bh);
    b.imageSmoothingEnabled = true;
    b.drawImage(this.skin, 0, 0, bw, bh);

    const sw = this.tint.width;
    const sh = this.tint.height;
    q.clearRect(0, 0, sw, sh);
    q.imageSmoothingEnabled = true;
    q.drawImage(this.blurBuf, 0, 0, sw, sh);
    q.globalCompositeOperation = "source-in";
    q.fillStyle = "#37271d";
    q.fillRect(0, 0, sw, sh);
    q.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.globalAlpha = 0.21;
    ctx.drawImage(this.tint, w * (0.003 + 0.004 * altitude), w * (0.004 + 0.008 * altitude), w, h);
    ctx.globalAlpha = 0.28 * (1 - altitude);
    ctx.drawImage(this.tint, w * 0.0008, w * 0.00155, w, h);
    ctx.restore();
    ctx.drawImage(this.skin, 0, 0, w, h);
  }
}
