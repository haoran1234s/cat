/**
 * 月光模式（dark 主题）程序化斜向窗格光束与冷色调叠层。
 */

import type { ViewMetrics } from "./types";

let cachedLightField: HTMLCanvasElement | null = null;

function makeLightField(): HTMLCanvasElement {
  const lamp = document.createElement("canvas");
  lamp.width = 320;
  lamp.height = 197;
  const ctx = lamp.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("2D context unavailable for moonlight field");
  const pixels = ctx.createImageData(lamp.width, lamp.height);
  const rgba = pixels.data;
  const soft = (v: number, a: number, b: number): number => {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  for (let row = 0; row < lamp.height; row++) {
    const y = row / (lamp.height - 1);
    const penumbra = 0.034 + 0.082 * y;
    for (let col = 0; col < lamp.width; col++) {
      const x = col / (lamp.width - 1);
      const across = x - 0.66 * y;
      const pane = (left: number, right: number): number =>
        soft(across, left - penumbra, left + penumbra) *
        (1 - soft(across, right - penumbra, right + penumbra));
      const windowLight = Math.exp(-3.7 * x * x - 5.5 * y * y);
      const beams = (0.78 * pane(-0.24, -0.076) + pane(-0.026, 0.22)) * Math.exp(-1.32 * y);
      const light = Math.min(1, 0.36 * windowLight + 0.83 * beams);
      const spill = 0.04 + 0.07 * (1 - y) * (1 - 0.65 * x);
      const i = (row * lamp.width + col) * 4;
      rgba[i] = 255 * (0.195 + 0.44 * light + spill);
      rgba[i + 1] = 255 * (0.276 + 0.49 * light + spill);
      rgba[i + 2] = 255 * (0.405 + 0.49 * light + spill);
      rgba[i + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return lamp;
}

/** 将冷蓝月光窗影以正片叠底 + 暗蓝滤色叠加到当前画面上。 */
export function drawMoonlight(ctx: CanvasRenderingContext2D, view: ViewMetrics): void {
  cachedLightField ??= makeLightField();
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(cachedLightField, view.roomX, view.roomY, view.roomW, view.roomH);
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = "#060a13";
  ctx.fillRect(0, 0, view.width, view.height);
  ctx.restore();
}
