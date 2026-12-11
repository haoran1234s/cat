/**
 * 四合一互动玩具箱引擎（激光红点 / 物理羽毛逗猫棒 / 木柄顺毛梳毛刷）：
 * 全部采用高质感自然光影绘制（零 ctx.filter，移动端 60fps 流畅运行），
 * 并实时产出 CatStimulus（雷达转耳、转头注视、蓄力微伏、兴奋甩尾）与真实毛发触碰 StrokeInput。
 */

import type { OverheadCat } from "./overheadCat";
import type { CatStimulus, StrokeInput, ToyId, ViewMetrics } from "./types";

const ASPECT = 935 / 1517;

function clamp(x: number, a = 0, b = 1): number {
  return Math.max(a, Math.min(b, x));
}

function follow(a: number, b: number, dt: number, tau: number): number {
  return a + (b - a) * -Math.expm1(-dt / tau);
}

interface TrailPoint {
  x: number;
  y: number;
  age: number;
}

interface FluffHair {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  length: number;
  curve: number;
  color: string;
  age: number;
  life: number;
}

interface RippleRing {
  x: number;
  y: number;
  age: number;
  life: number;
  color: string;
  maxRadius: number;
}

interface RopeNode {
  x: number;
  y: number;
  ox: number;
  oy: number;
}

export interface ToyPointerState {
  /** 是否处于活动按下/悬停状态 */
  active: boolean;
  /** 舞台像素坐标 X */
  x: number;
  /** 舞台像素坐标 Y */
  y: number;
  /** 指针类型 */
  pointerType: string;
}

export interface ToyStepOutput {
  /** 传递给猫体物理的触碰输入（羽毛轻扫或梳毛刷梳理时非空） */
  strokeInput: StrokeInput | null;
  /** 传递给猫体的听觉/视觉注意力与兴奋刺激 */
  stimulus: CatStimulus;
  /** 传递给呼噜声合成器的附加压力值 */
  purrBoost: number;
  /** 若需触发摇铃轻音，返回 0..1 强度 */
  bellTrigger: number;
  /** 当前玩具是否有持续动态效果（用于控制主循环节能帧率） */
  animating: boolean;
}

interface SpriteAsset {
  canvas: HTMLCanvasElement;
  shadow?: HTMLCanvasElement;
  anchorX: number;
  anchorY: number;
  scaleDiv: number;
}

function makeOffscreen(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("2D context unavailable for ToyboxEngine sprite");
  return [c, ctx];
}

/** 将彩绘精灵降采样生成柔和暖棕轮廓投影（零运行期 filter）。 */
function bakeSoftShadow(src: HTMLCanvasElement, tint: string): HTMLCanvasElement {
  const [tiny, tctx] = makeOffscreen(
    Math.max(1, Math.round(src.width * 0.25)),
    Math.max(1, Math.round(src.height * 0.25))
  );
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(src, 0, 0, tiny.width, tiny.height);

  const [out, octx] = makeOffscreen(
    Math.max(1, Math.round(src.width * 0.5)),
    Math.max(1, Math.round(src.height * 0.5))
  );
  octx.imageSmoothingEnabled = true;
  octx.drawImage(tiny, 0, 0, out.width, out.height);
  octx.globalCompositeOperation = "source-in";
  octx.fillStyle = tint;
  octx.fillRect(0, 0, out.width, out.height);
  return out;
}

/** 烘焙激光红点多层光学晕染精灵（日间/月光双版本，零逐帧渐变开销）。 */
function bakeLaserSprite(moonlit: boolean): HTMLCanvasElement {
  const size = 128;
  const r = size * 0.5;
  const [c, ctx] = makeOffscreen(size, size);
  const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, "rgba(255, 250, 250, 1)");
  grad.addColorStop(0.11, "rgba(255, 195, 200, 0.96)");
  grad.addColorStop(0.24, "rgba(255, 38, 58, 0.92)");
  grad.addColorStop(0.48, `rgba(255, 24, 48, ${moonlit ? 0.44 : 0.26})`);
  grad.addColorStop(0.76, `rgba(255, 16, 40, ${moonlit ? 0.14 : 0.06})`);
  grad.addColorStop(1, "rgba(255, 12, 36, 0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.fill();
  return c;
}

/** 烘焙仿真五片蓬松羽丝束 + 麻线缠结 + 锤纹古铜小铃精灵（2× 超采样精绘）。 */
function bakeFeatherSprite(): SpriteAsset {
  const S = 2;
  const w = 220 * S;
  const h = 136 * S;
  const ax = 36 * S;
  const ay = 68 * S;
  const [c, ctx] = makeOffscreen(w, h);
  ctx.save();
  ctx.translate(ax, ay);
  ctx.scale(S, S);

  const plumes: ReadonlyArray<{
    angle: number;
    len: number;
    wid: number;
    base: string;
    mid: string;
    tip: string;
    notches: ReadonlyArray<readonly [number, number]>;
  }> = [
    {
      angle: -0.4,
      len: 54,
      wid: 12,
      base: "#e3cfb6",
      mid: "#c9a882",
      tip: "#573a25",
      notches: [
        [0.42, -1],
        [0.68, 1],
      ],
    },
    {
      angle: 0.37,
      len: 52,
      wid: 11.5,
      base: "#d8b48c",
      mid: "#b98454",
      tip: "#472c1a",
      notches: [
        [0.48, 1],
        [0.72, -1],
      ],
    },
    {
      angle: -0.19,
      len: 66,
      wid: 14,
      base: "#f2e7d6",
      mid: "#e2cdb2",
      tip: "#6d4a31",
      notches: [
        [0.36, -1],
        [0.62, -1],
        [0.74, 1],
      ],
    },
    {
      angle: 0.17,
      len: 64,
      wid: 13.5,
      base: "#edd4b4",
      mid: "#d59e68",
      tip: "#5b3922",
      notches: [
        [0.44, 1],
        [0.66, -1],
      ],
    },
    {
      angle: 0,
      len: 76,
      wid: 16,
      base: "#fcf6eb",
      mid: "#f3e5d0",
      tip: "#8a5a35",
      notches: [
        [0.38, -1],
        [0.58, 1],
        [0.77, -1],
      ],
    },
  ];

  // 逐片绘制羽片主体、细羽丝纹理与天然 V 形羽缺口
  for (const p of plumes) {
    const [pc, pctx] = makeOffscreen(Math.ceil((p.len + 18) * S), Math.ceil((p.wid * 2 + 16) * S));
    pctx.save();
    pctx.scale(S, S);
    pctx.translate(6, p.wid + 8);

    const g = pctx.createLinearGradient(0, 0, p.len, 0);
    g.addColorStop(0, p.base);
    g.addColorStop(0.58, p.mid);
    g.addColorStop(0.84, p.mid);
    g.addColorStop(1, p.tip);
    pctx.fillStyle = g;
    pctx.beginPath();
    pctx.moveTo(0, 0);
    pctx.bezierCurveTo(p.len * 0.26, -p.wid * 1.04, p.len * 0.76, -p.wid * 0.82, p.len, 0);
    pctx.bezierCurveTo(p.len * 0.76, p.wid * 0.82, p.len * 0.26, p.wid * 1.04, 0, 0);
    pctx.fill();

    // 细腻斜向羽丝纹路（裁剪在羽片内部）
    pctx.save();
    pctx.globalCompositeOperation = "source-atop";
    pctx.lineWidth = 0.75;
    for (let u = 8; u < p.len - 4; u += 3.2) {
      const env = Math.sin((u / p.len) * Math.PI);
      const span = p.wid * 0.92 * env;
      pctx.strokeStyle = u % 6.4 < 3.2 ? "rgba(255, 250, 240, 0.24)" : "rgba(78, 49, 28, 0.14)";
      pctx.beginPath();
      pctx.moveTo(u - 3, 0);
      pctx.lineTo(u + 4.5, -span);
      pctx.moveTo(u - 3, 0);
      pctx.lineTo(u + 4.5, span);
      pctx.stroke();
    }
    pctx.restore();

    // 天然羽毛小缺口，消除塑料叶片感
    pctx.save();
    pctx.globalCompositeOperation = "destination-out";
    for (const [t, side] of p.notches) {
      const nx = p.len * t;
      const env = Math.sin(t * Math.PI);
      const edgeY = side * p.wid * (0.72 + 0.3 * env);
      pctx.beginPath();
      pctx.moveTo(nx - 1.4, edgeY * 1.15);
      pctx.lineTo(nx + 1.8, edgeY * 1.15);
      pctx.lineTo(nx - 3.6, edgeY * 0.32);
      pctx.closePath();
      pctx.fill();
    }
    pctx.restore();

    // 柔和象牙羽轴
    pctx.strokeStyle = "rgba(255, 252, 244, 0.72)";
    pctx.lineWidth = 1.15;
    pctx.lineCap = "round";
    pctx.beginPath();
    pctx.moveTo(1, 0);
    pctx.lineTo(p.len * 0.92, 0);
    pctx.stroke();
    pctx.restore();

    ctx.save();
    ctx.rotate(p.angle);
    ctx.drawImage(pc, -6, -(p.wid + 8), pc.width / S, pc.height / S);
    ctx.restore();
  }

  // 根部蓬松绒羽与亚麻缠线
  ctx.fillStyle = "rgba(248, 240, 226, 0.85)";
  for (let i = 0; i < 7; i++) {
    const a = -0.75 + i * 0.25;
    ctx.beginPath();
    ctx.ellipse(9 * Math.cos(a), 7 * Math.sin(a), 7, 2.2, a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#b79972";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(5.5, -4.5);
  ctx.lineTo(5.5, 4.5);
  ctx.stroke();

  // 锤纹古铜小铃（带双孔与高光）
  const bellR = 6.8;
  const bellGrad = ctx.createRadialGradient(-bellR * 0.32, -bellR * 0.32, 0.4, 0, 0, bellR);
  bellGrad.addColorStop(0, "#fff7d6");
  bellGrad.addColorStop(0.35, "#e6b85c");
  bellGrad.addColorStop(0.75, "#b3802e");
  bellGrad.addColorStop(1, "#6c4a16");
  ctx.fillStyle = bellGrad;
  ctx.beginPath();
  ctx.arc(0, 0, bellR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(62, 38, 12, 0.72)";
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  ctx.moveTo(-bellR * 0.55, bellR * 0.22);
  ctx.lineTo(bellR * 0.55, bellR * 0.22);
  ctx.stroke();
  ctx.fillStyle = "rgba(52, 30, 10, 0.8)";
  ctx.beginPath();
  ctx.arc(-bellR * 0.52, bellR * 0.22, 1.15, 0, Math.PI * 2);
  ctx.arc(bellR * 0.52, bellR * 0.22, 1.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  return {
    canvas: c,
    shadow: bakeSoftShadow(c, "rgba(54, 34, 20, 0.22)"),
    anchorX: ax,
    anchorY: ay,
    scaleDiv: S,
  };
}

/** 烘焙温润实木榉木顺毛梳精灵（含天然木纹、气囊胶垫、32 根圆头细梳齿与挂绳孔倒角）。 */
function bakeBrushSprite(): SpriteAsset {
  const S = 2;
  const w = 136 * S;
  const h = 236 * S;
  const ax = 68 * S;
  const ay = 64 * S;
  const headRx = 28;
  const headRy = 41;
  const handleLen = 84;

  const [c, ctx] = makeOffscreen(w, h);
  ctx.save();
  ctx.translate(ax, ay);
  ctx.scale(S, S);

  // 1. 底部橡胶气囊垫与 32 根细腻圆头宠物梳齿（俯视四周柔和露齿）
  const pinCount = 32;
  for (let i = 0; i < pinCount; i++) {
    const a = (i / pinCount) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // 手柄连接处留出自然收口
    if (sa > 0.86 && Math.abs(ca) < 0.36) continue;
    const x0 = ca * (headRx - 1.5);
    const y0 = sa * (headRy - 1.5);
    const x1 = ca * (headRx + 3.4);
    const y1 = sa * (headRy + 3.1);
    ctx.strokeStyle = "rgba(86, 66, 48, 0.56)";
    ctx.lineWidth = 1.05;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    // 柔和温润珠头（与实拍光影自然融合，不显锯齿白点）
    ctx.fillStyle = "rgba(220, 194, 162, 0.76)";
    ctx.beginPath();
    ctx.arc(x1, y1, 1.02, 0, Math.PI * 2);
    ctx.fill();
  }

  // 气囊胶垫深棕内衬边
  ctx.fillStyle = "#4d392b";
  ctx.beginPath();
  ctx.ellipse(0.6, 1.4, headRx + 1.2, headRy + 1.2, 0, 0, Math.PI * 2);
  ctx.fill();

  // 2. 榉木主体（手柄 + 椭圆刷背融合轮廓）
  const traceWoodBody = (): void => {
    ctx.beginPath();
    ctx.moveTo(-7.2, headRy * 0.72);
    ctx.bezierCurveTo(-9.2, headRy * 0.96, -10.5, headRy + handleLen * 0.55, -8.8, headRy + handleLen - 10);
    ctx.quadraticCurveTo(-7.5, headRy + handleLen, 0, headRy + handleLen);
    ctx.quadraticCurveTo(7.5, headRy + handleLen, 8.8, headRy + handleLen - 10);
    ctx.bezierCurveTo(10.5, headRy + handleLen * 0.55, 9.2, headRy * 0.96, 7.2, headRy * 0.72);
    ctx.closePath();
  };

  const woodBase = ctx.createLinearGradient(-headRx, -headRy, headRx * 1.1, headRy + handleLen * 0.35);
  woodBase.addColorStop(0, "#e2be96");
  woodBase.addColorStop(0.32, "#cca074");
  woodBase.addColorStop(0.7, "#b38154");
  woodBase.addColorStop(1, "#875a36");

  // 绘制并裁剪木纹于实木轮廓内
  ctx.save();
  traceWoodBody();
  ctx.fillStyle = woodBase;
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(0, 0, headRx, headRy, 0, 0, Math.PI * 2);
  ctx.fillStyle = woodBase;
  ctx.fill();

  // 叠加柔和纵向榉木自然木纹
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 0, headRx - 0.5, headRy - 0.5, 0, 0, Math.PI * 2);
  ctx.rect(-10, headRy * 0.65, 20, handleLen + 4);
  ctx.clip();
  for (let i = -9; i <= 9; i++) {
    const gx = i * 3.1;
    ctx.strokeStyle = i % 2 === 0 ? "rgba(104, 65, 34, 0.14)" : "rgba(255, 238, 214, 0.12)";
    ctx.lineWidth = i % 3 === 0 ? 1.35 : 0.85;
    ctx.beginPath();
    ctx.moveTo(gx - 2, -headRy - 4);
    ctx.bezierCurveTo(
      gx + Math.sin(i * 1.1) * 3.2,
      -headRy * 0.2,
      gx - Math.cos(i * 0.9) * 2.8,
      headRy * 0.5,
      gx + Math.sin(i * 0.7) * 2.2,
      headRy + handleLen + 4
    );
    ctx.stroke();
  }
  ctx.restore();

  // 3. 3D 拱背柔光与右下环境暗边（匹配左上方窗光）
  const dome = ctx.createRadialGradient(-headRx * 0.36, -headRy * 0.34, 2, 0, 0, headRy * 1.08);
  dome.addColorStop(0, "rgba(255, 245, 230, 0.42)");
  dome.addColorStop(0.45, "rgba(255, 240, 220, 0.08)");
  dome.addColorStop(0.82, "rgba(72, 42, 20, 0.06)");
  dome.addColorStop(1, "rgba(62, 34, 14, 0.30)");
  ctx.fillStyle = dome;
  ctx.beginPath();
  ctx.ellipse(0, 0, headRx, headRy, 0, 0, Math.PI * 2);
  ctx.fill();

  // 刷背内倒角细线
  ctx.strokeStyle = "rgba(255, 242, 224, 0.38)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.ellipse(-1.2, -1.5, headRx * 0.84, headRy * 0.86, 0, -Math.PI * 0.92, -Math.PI * 0.08);
  ctx.stroke();

  // 手柄高光脊线
  ctx.strokeStyle = "rgba(255, 240, 218, 0.28)";
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-2.2, headRy * 0.94);
  ctx.lineTo(-2.2, headRy + handleLen - 18);
  ctx.stroke();

  // 挂绳孔与微暗孔壁倒角
  const holeY = headRy + handleLen - 12;
  ctx.fillStyle = "rgba(58, 36, 20, 0.58)";
  ctx.beginPath();
  ctx.arc(0, holeY, 3.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(246, 226, 200, 0.45)";
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.arc(0.3, holeY + 0.4, 3.2, 0.2, Math.PI * 0.95);
  ctx.stroke();

  ctx.restore();
  ctx.restore();

  return {
    canvas: c,
    shadow: bakeSoftShadow(c, "rgba(48, 30, 18, 0.24)"),
    anchorX: ax,
    anchorY: ay,
    scaleDiv: S,
  };
}

/** 负责激光红点、物理羽毛逗猫棒与顺毛梳毛刷的物理更新与 Canvas2D 绘制。 */
export class ToyboxEngine {
  private tool: ToyId = "hand";
  private laserTrail: TrailPoint[] = [];
  private laserActive = false;
  private laserX = 0;
  private laserY = 0;
  private laserPrevX = 0;
  private laserPrevY = 0;
  private laserSpeed = 0;
  private laserShimmer = 0;
  private pounceCooldown = 0;

  // 离屏预烘焙高质感玩具精灵（懒初始化一次，渲染期零渐变创建）
  private laserLightSprite: HTMLCanvasElement | null = null;
  private laserDarkSprite: HTMLCanvasElement | null = null;
  private featherSprite: SpriteAsset | null = null;
  private brushSprite: SpriteAsset | null = null;

  // 羽毛逗猫棒 6 节 Verlet 弹性软绳
  private rope: RopeNode[] = [];
  private featherInit = false;
  private featherPrevX = 0;
  private featherPrevY = 0;
  private bellCooldown = 0;
  private featherAngle = 0.4;
  private featherAlpha = 0;

  // 木柄顺毛梳毛刷状态与浮毛粒子
  private brushX = 0;
  private brushY = 0;
  private brushPrevX = 0;
  private brushPrevY = 0;
  private brushAngle = 0;
  private brushAlpha = 0;
  private brushVx = 0;
  private brushVy = 0;
  private fluffAccum = 0;
  private fluffs: FluffHair[] = [];
  private ripples: RippleRing[] = [];

  setTool(tool: ToyId): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.laserTrail = [];
    this.laserActive = false;
    this.featherInit = false;
    this.featherAlpha = 0;
    this.brushAlpha = 0;
    this.fluffAccum = 0;
  }

  getTool(): ToyId {
    return this.tool;
  }

  reset(): void {
    this.laserTrail = [];
    this.laserActive = false;
    this.featherInit = false;
    this.featherAlpha = 0;
    this.brushAlpha = 0;
    this.fluffs = [];
    this.ripples = [];
  }

  step(
    dt: number,
    view: ViewMetrics,
    cat: OverheadCat,
    pointer: ToyPointerState
  ): ToyStepOutput {
    const stimulus: CatStimulus = {
      lookU: 0.2,
      lookV: 0.48,
      attention: 0,
      excitement: 0,
      earBias1: 0,
      earBias2: 0,
      pounce: 0,
      groomBoost: 1,
    };

    // 更新浮毛与水波纹粒子（切换回手掌后已飘出的浮毛仍自然落完）
    this.stepParticles(dt);

    if (this.tool === "hand") {
      return {
        strokeInput: null,
        stimulus,
        purrBoost: 0,
        bellTrigger: 0,
        animating: this.fluffs.length > 0 || this.ripples.length > 0,
      };
    }

    if (this.tool === "laser") {
      return this.stepLaser(dt, view, pointer, stimulus);
    }
    if (this.tool === "feather") {
      return this.stepFeather(dt, view, cat, pointer, stimulus);
    }
    return this.stepBrush(dt, view, cat, pointer, stimulus);
  }

  private stepParticles(dt: number): void {
    for (let i = this.fluffs.length - 1; i >= 0; i--) {
      const f = this.fluffs[i];
      f.age += dt;
      if (f.age >= f.life) {
        this.fluffs.splice(i, 1);
        continue;
      }
      f.vx *= Math.exp(-dt * 1.9);
      f.vy = f.vy * Math.exp(-dt * 1.4) + 12 * dt;
      f.x += (f.vx + Math.sin(f.age * 5.2 + f.curve * 4) * 10) * dt;
      f.y += f.vy * dt;
      f.angle += f.spin * dt;
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += dt;
      if (r.age >= r.life) this.ripples.splice(i, 1);
    }
  }

  private computeRadarStimulus(
    targetX: number,
    targetY: number,
    speedNorm: number,
    view: ViewMetrics,
    stimulus: CatStimulus
  ): { nearHead: number; u: number; v: number } {
    const u = (targetX - view.x) / view.w;
    const v = (targetY - view.y) / view.h;
    const headU = 0.175;
    const headV = 0.485;
    const du = u - headU;
    const dv = (v - headV) * ASPECT;
    const dist = Math.hypot(du, dv);
    const nearHead = clamp(1 - dist / 0.38);

    stimulus.lookU = u;
    stimulus.lookV = v;
    stimulus.attention = clamp(0.45 + 0.55 * nearHead + 0.25 * speedNorm);
    stimulus.excitement = clamp(0.28 + 0.45 * speedNorm + 0.35 * nearHead);

    // 双耳独立朝向目标点转动（上方左耳 & 下方右耳）
    const bear = Math.atan2(dv, Math.max(0.04, Math.abs(du) + 0.08));
    const perk = 0.16 * (0.5 + 0.5 * speedNorm);
    stimulus.earBias1 = clamp(perk + bear * 0.22, -0.22, 0.32);
    stimulus.earBias2 = clamp(-perk + bear * 0.22, -0.32, 0.22);
    stimulus.pounce = nearHead * clamp(0.35 + 0.65 * speedNorm);
    return { nearHead, u, v };
  }

  private stepLaser(
    dt: number,
    view: ViewMetrics,
    pointer: ToyPointerState,
    stimulus: CatStimulus
  ): ToyStepOutput {
    this.pounceCooldown = Math.max(0, this.pounceCooldown - dt);
    this.laserShimmer += dt * 19;
    const lift = pointer.pointerType === "touch" ? 18 : 0;

    if (pointer.active) {
      const nx = clamp(pointer.x, 8, view.width - 8);
      const ny = clamp(pointer.y - lift, 8, view.height - 8);
      if (!this.laserActive) {
        this.laserX = nx;
        this.laserY = ny;
        this.laserPrevX = nx;
        this.laserPrevY = ny;
      } else {
        this.laserPrevX = this.laserX;
        this.laserPrevY = this.laserY;
        this.laserX = follow(this.laserX, nx, dt, 0.016);
        this.laserY = follow(this.laserY, ny, dt, 0.016);
      }
      this.laserActive = true;
      const distPx = Math.hypot(this.laserX - this.laserPrevX, this.laserY - this.laserPrevY);
      const rawSpeed = distPx / Math.max(dt, 0.008) / Math.max(240, view.w);
      this.laserSpeed = follow(this.laserSpeed, clamp(rawSpeed * 1.15), dt, 0.07);

      if (distPx > 1.2 || this.laserTrail.length === 0) {
        this.laserTrail.push({ x: this.laserX, y: this.laserY, age: 0 });
        if (this.laserTrail.length > 14) this.laserTrail.shift();
      }

      const { nearHead } = this.computeRadarStimulus(
        this.laserX,
        this.laserY,
        this.laserSpeed,
        view,
        stimulus
      );

      // 激光点在猫脸前急速掠过时触发俏皮光涟漪
      if (nearHead > 0.66 && this.laserSpeed > 0.32 && this.pounceCooldown <= 0) {
        this.pounceCooldown = 0.65;
        this.ripples.push({
          x: this.laserX,
          y: this.laserY,
          age: 0,
          life: 0.42,
          color: "rgba(255, 72, 88, 0.55)",
          maxRadius: Math.max(18, view.w * 0.032),
        });
      }
    } else {
      this.laserActive = false;
      this.laserSpeed = follow(this.laserSpeed, 0, dt, 0.14);
    }

    for (let i = this.laserTrail.length - 1; i >= 0; i--) {
      this.laserTrail[i].age += dt;
      if (this.laserTrail[i].age > 0.18) this.laserTrail.splice(i, 1);
    }

    return {
      strokeInput: null,
      stimulus,
      purrBoost: 0,
      bellTrigger: 0,
      animating: this.laserActive || this.laserTrail.length > 0 || this.ripples.length > 0,
    };
  }

  private stepFeather(
    dt: number,
    view: ViewMetrics,
    cat: OverheadCat,
    pointer: ToyPointerState,
    stimulus: CatStimulus
  ): ToyStepOutput {
    this.bellCooldown = Math.max(0, this.bellCooldown - dt);
    const targetAlpha = pointer.active ? 1 : 0;
    this.featherAlpha = follow(this.featherAlpha, targetAlpha, dt, pointer.active ? 0.06 : 0.12);

    const wandTipX = clamp(pointer.x - view.w * 0.05, 8, view.width - 8);
    const wandTipY = clamp(
      pointer.y - (pointer.pointerType === "touch" ? 26 : 12),
      8,
      view.height - 8
    );

    const segLen = Math.max(11, view.w * 0.022);
    if (!this.featherInit && pointer.active) {
      this.rope = Array.from({ length: 6 }, (_, i) => ({
        x: wandTipX + i * segLen * 0.35,
        y: wandTipY + i * segLen * 0.9,
        ox: wandTipX + i * segLen * 0.35,
        oy: wandTipY + i * segLen * 0.9,
      }));
      this.featherPrevX = this.rope[5].x;
      this.featherPrevY = this.rope[5].y;
      this.featherInit = true;
    }

    let strokeInput: StrokeInput | null = null;
    let bellTrigger = 0;

    if (this.featherInit && this.rope.length === 6) {
      // 绳顶锚定在逗猫棒尖端，Verlet 积分模拟柔性垂挂与甩动惯性
      const head = this.rope[0];
      head.x = wandTipX;
      head.y = wandTipY;
      head.ox = wandTipX;
      head.oy = wandTipY;

      const gravity = view.h * 0.95;
      const damp = Math.exp(-dt * 4.2);
      for (let i = 1; i < this.rope.length; i++) {
        const n = this.rope[i];
        const vx = (n.x - n.ox) * damp;
        const vy = (n.y - n.oy) * damp;
        n.ox = n.x;
        n.oy = n.y;
        n.x += vx;
        n.y += vy + gravity * dt * dt;
      }

      for (let iter = 0; iter < 5; iter++) {
        this.rope[0].x = wandTipX;
        this.rope[0].y = wandTipY;
        for (let i = 0; i < this.rope.length - 1; i++) {
          const a = this.rope[i];
          const b = this.rope[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.001;
          const diff = (dist - segLen) / dist;
          if (i === 0) {
            b.x -= dx * diff;
            b.y -= dy * diff;
          } else {
            a.x += dx * diff * 0.5;
            a.y += dy * diff * 0.5;
            b.x -= dx * diff * 0.5;
            b.y -= dy * diff * 0.5;
          }
        }
      }

      const tip = this.rope[this.rope.length - 1];
      const prevNode = this.rope[this.rope.length - 2];
      this.featherAngle = Math.atan2(tip.y - prevNode.y, tip.x - prevNode.x);

      const fvx = (tip.x - this.featherPrevX) / Math.max(dt, 0.008);
      const fvy = (tip.y - this.featherPrevY) / Math.max(dt, 0.008);
      this.featherPrevX = tip.x;
      this.featherPrevY = tip.y;

      const speedNorm = clamp(Math.hypot(fvx, fvy) / Math.max(260, view.w * 0.95));

      if (pointer.active) {
        const { u, v } = this.computeRadarStimulus(tip.x, tip.y, speedNorm, view, stimulus);

        // 羽毛拂过猫毛时产生细腻真实的轻拂变形
        const hit = cat.unmap(u, v);
        if (hit.zone) {
          const ux = clamp(fvx / view.w, -1.2, 1.2);
          const uy = clamp(fvy / view.h, -1.2, 1.2);
          strokeInput = {
            u: hit.u,
            v: hit.v,
            zone: hit.zone,
            pressure: clamp(0.16 + 0.24 * speedNorm),
            dx: ux * 0.6,
            dy: uy * 0.6,
            axisX: Math.cos(this.featherAngle),
            axisY: Math.sin(this.featherAngle),
            length: 0.036,
            width: 0.032,
            pads: [{ u: hit.u, v: hit.v, zone: hit.zone, weight: 0.55, coverage: 0.85 }],
          };
        }

        // 快速抖动触发铜铃轻响与柔和声波圈
        if (speedNorm > 0.58 && this.bellCooldown <= 0) {
          this.bellCooldown = 0.42;
          bellTrigger = speedNorm;
          this.ripples.push({
            x: prevNode.x,
            y: prevNode.y,
            age: 0,
            life: 0.45,
            color: "rgba(218, 174, 88, 0.55)",
            maxRadius: Math.max(16, view.w * 0.028),
          });
        }
      }
    }

    return {
      strokeInput,
      stimulus,
      purrBoost: strokeInput ? strokeInput.pressure * 0.45 : 0,
      bellTrigger,
      animating: this.featherAlpha > 0.01 || this.ripples.length > 0,
    };
  }

  private stepBrush(
    dt: number,
    view: ViewMetrics,
    cat: OverheadCat,
    pointer: ToyPointerState,
    stimulus: CatStimulus
  ): ToyStepOutput {
    const lift = pointer.pointerType === "touch" ? 22 : 0;
    const targetAlpha = pointer.active ? 1 : 0;
    this.brushAlpha = follow(this.brushAlpha, targetAlpha, dt, pointer.active ? 0.045 : 0.11);

    let strokeInput: StrokeInput | null = null;
    let purrBoost = 0;

    if (pointer.active) {
      const nx = clamp(pointer.x, 8, view.width - 8);
      const ny = clamp(pointer.y - lift, 8, view.height - 8);
      if (this.brushAlpha < 0.08) {
        this.brushX = nx;
        this.brushY = ny;
        this.brushPrevX = nx;
        this.brushPrevY = ny;
        this.brushVx = 0;
        this.brushVy = 0;
      } else {
        this.brushPrevX = this.brushX;
        this.brushPrevY = this.brushY;
        this.brushX = follow(this.brushX, nx, dt, 0.018);
        this.brushY = follow(this.brushY, ny, dt, 0.018);
      }

      const rawVx = (this.brushX - this.brushPrevX) / Math.max(dt, 0.008);
      const rawVy = (this.brushY - this.brushPrevY) / Math.max(dt, 0.008);
      this.brushVx = follow(this.brushVx, rawVx, dt, 0.06);
      this.brushVy = follow(this.brushVy, rawVy, dt, 0.06);
      const speedPx = Math.hypot(this.brushVx, this.brushVy);
      if (speedPx > 14) {
        const targetAngle = Math.atan2(this.brushVy, this.brushVx);
        let diff = targetAngle - this.brushAngle;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;
        this.brushAngle += diff * -Math.expm1(-dt / 0.09);
      }

      const u = (this.brushX - view.x) / view.w;
      const v = (this.brushY - view.y) / view.h;
      const hit = cat.unmap(u, v);

      if (hit.zone) {
        const dx = clamp(this.brushVx / view.w, -1.35, 1.35);
        const dy = clamp(this.brushVy / view.h, -1.35, 1.35);
        const cosA = Math.cos(this.brushAngle);
        const sinA = Math.sin(this.brushAngle);
        const span = 0.022;
        const pads = [-1, 0, 1].map((offset) => {
          const pu = hit.u - sinA * offset * span;
          const pv = hit.v + (cosA * offset * span) / ASPECT;
          return { u: pu, v: pv, zone: hit.zone, weight: offset === 0 ? 0.44 : 0.28, coverage: 1 };
        });

        strokeInput = {
          u: hit.u,
          v: hit.v,
          zone: hit.zone,
          pressure: 0.92,
          dx,
          dy,
          axisX: cosA,
          axisY: sinA,
          length: 0.056,
          width: 0.064,
          pads,
        };
        stimulus.groomBoost = 1.65;
        purrBoost = 0.96;

        // 顺毛梳出几缕当前猫真实毛色的细腻浮毛（无毛猫不产毛）
        if (!cat.skin && speedPx > 36 && this.fluffs.length < 22) {
          this.fluffAccum += (speedPx / Math.max(260, view.w)) * dt;
          if (this.fluffAccum > 0.068) {
            this.fluffAccum = 0;
            const color = cat.sampleCoatColor(hit.u, hit.v);
            this.fluffs.push({
              x: this.brushX + (Math.random() - 0.5) * 24,
              y: this.brushY + (Math.random() - 0.5) * 18,
              vx: this.brushVx * 0.14 + (Math.random() - 0.5) * 28,
              vy: this.brushVy * 0.12 - 16 - Math.random() * 14,
              angle: Math.random() * Math.PI * 2,
              spin: (Math.random() - 0.5) * 2.6,
              length: 9 + Math.random() * 8,
              curve: (Math.random() - 0.5) * 6,
              color,
              age: 0,
              life: 1.55 + Math.random() * 0.85,
            });
          }
        }
      }
    }

    return {
      strokeInput,
      stimulus,
      purrBoost,
      bellTrigger: 0,
      animating: this.brushAlpha > 0.01 || this.fluffs.length > 0,
    };
  }

  /** 在主画布最顶层渲染当前激活玩具、浮毛粒子与反馈微光。 */
  draw(ctx: CanvasRenderingContext2D, view: ViewMetrics, moonlit: boolean): void {
    this.drawFluffs(ctx);
    this.drawRipples(ctx);

    if (this.tool === "laser") {
      this.drawLaser(ctx, view, moonlit);
    } else if (this.tool === "feather" && this.featherAlpha > 0.01) {
      this.drawFeather(ctx, view);
    } else if (this.tool === "brush" && this.brushAlpha > 0.01) {
      this.drawBrush(ctx, view);
    }
  }

  private drawFluffs(ctx: CanvasRenderingContext2D): void {
    if (!this.fluffs.length) return;
    ctx.save();
    ctx.lineCap = "round";
    for (const f of this.fluffs) {
      const fade = 1 - Math.max(0, (f.age - f.life * 0.55) / (f.life * 0.45));
      // 柔和阳光底影，让飘落的真实猫毛具备悬浮空间感
      ctx.save();
      ctx.translate(f.x + 1.5, f.y + 2.6);
      ctx.rotate(f.angle);
      ctx.globalAlpha = fade * 0.16;
      ctx.strokeStyle = "#3c2617";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-f.length * 0.5, 0);
      ctx.quadraticCurveTo(0, f.curve, f.length * 0.5, 0);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.angle);
      ctx.globalAlpha = fade * 0.76;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-f.length * 0.5, 0);
      ctx.quadraticCurveTo(0, f.curve, f.length * 0.5, 0);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawRipples(ctx: CanvasRenderingContext2D): void {
    if (!this.ripples.length) return;
    ctx.save();
    for (const r of this.ripples) {
      const t = r.age / r.life;
      const radius = 4 + (r.maxRadius - 4) * (1 - (1 - t) * (1 - t));
      ctx.globalAlpha = (1 - t) * 0.8;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 1.6 * (1 - t * 0.5);
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawLaser(ctx: CanvasRenderingContext2D, view: ViewMetrics, moonlit: boolean): void {
    if (!this.laserActive && this.laserTrail.length === 0) return;
    const baseR = clamp(view.w * 0.0085, 5, 11);
    ctx.save();
    ctx.globalCompositeOperation = "screen";

    // 余晖拖尾
    ctx.lineCap = "round";
    for (let i = 1; i < this.laserTrail.length; i++) {
      const a = this.laserTrail[i - 1];
      const b = this.laserTrail[i];
      const alpha = Math.max(0, 1 - b.age / 0.18) * (moonlit ? 0.56 : 0.38);
      ctx.strokeStyle = `rgba(255, 42, 58, ${alpha})`;
      ctx.lineWidth = baseR * 0.72 * (i / this.laserTrail.length);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    if (this.laserActive) {
      const sprite = moonlit
        ? (this.laserDarkSprite ??= bakeLaserSprite(true))
        : (this.laserLightSprite ??= bakeLaserSprite(false));
      const pulse = 1 + 0.05 * Math.sin(this.laserShimmer);
      const haloR = baseR * (moonlit ? 4.5 : 3.3) * pulse;
      ctx.drawImage(sprite, this.laserX - haloR, this.laserY - haloR, haloR * 2, haloR * 2);
    }
    ctx.restore();
  }

  private drawFeather(ctx: CanvasRenderingContext2D, view: ViewMetrics): void {
    if (this.rope.length < 2) return;
    const sprite = (this.featherSprite ??= bakeFeatherSprite());
    const scale = clamp(view.w / 980, 0.52, 1.35);
    const tip = this.rope[this.rope.length - 1];
    const head = this.rope[0];
    const wandBaseX = head.x + view.w * 0.24;
    const wandBaseY = Math.max(view.height + 24, head.y + view.h * 0.48);

    ctx.save();
    ctx.globalAlpha = this.featherAlpha;

    // 1. 柔和接地投影（木杆 + 细麻绳 + 真实羽毛轮廓投影）
    ctx.save();
    ctx.translate(6 * scale, 10 * scale);
    ctx.strokeStyle = "rgba(56, 35, 22, 0.16)";
    ctx.lineCap = "round";
    ctx.lineWidth = 6 * scale;
    ctx.beginPath();
    ctx.moveTo(wandBaseX, wandBaseY);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();

    ctx.lineWidth = 1.6 * scale;
    ctx.beginPath();
    ctx.moveTo(head.x, head.y);
    for (let i = 1; i < this.rope.length; i++) ctx.lineTo(this.rope[i].x, this.rope[i].y);
    ctx.stroke();

    if (sprite.shadow) {
      ctx.translate(tip.x, tip.y);
      ctx.rotate(this.featherAngle);
      const dw = (sprite.canvas.width / sprite.scaleDiv) * scale;
      const dh = (sprite.canvas.height / sprite.scaleDiv) * scale;
      const ox = (sprite.anchorX / sprite.scaleDiv) * scale;
      const oy = (sprite.anchorY / sprite.scaleDiv) * scale;
      ctx.drawImage(sprite.shadow, -ox, -oy, dw, dh);
    }
    ctx.restore();

    // 2. 暖木圆柱逗猫棒杆（三层色阶笔触，零逐帧渐变创建）
    ctx.lineCap = "round";
    ctx.strokeStyle = "#9b6d46";
    ctx.lineWidth = 6 * scale;
    ctx.beginPath();
    ctx.moveTo(wandBaseX, wandBaseY);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();

    ctx.strokeStyle = "#cea072";
    ctx.lineWidth = 4.2 * scale;
    ctx.beginPath();
    ctx.moveTo(wandBaseX - 0.6 * scale, wandBaseY - 0.4 * scale);
    ctx.lineTo(head.x - 0.6 * scale, head.y - 0.4 * scale);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 240, 218, 0.55)";
    ctx.lineWidth = 1.3 * scale;
    ctx.beginPath();
    ctx.moveTo(wandBaseX - 1.5 * scale, wandBaseY - 0.9 * scale);
    ctx.lineTo(head.x - 1.5 * scale, head.y - 0.9 * scale);
    ctx.stroke();

    // 3. 细麻绳
    ctx.strokeStyle = "rgba(234, 222, 202, 0.9)";
    ctx.lineWidth = 1.55 * scale;
    ctx.beginPath();
    ctx.moveTo(head.x, head.y);
    for (let i = 1; i < this.rope.length; i++) {
      const prev = this.rope[i - 1];
      const curr = this.rope[i];
      ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
    }
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();

    // 4. 离屏预绘高细节仿真羽毛束 + 锤纹铜铃（单次 drawImage）
    ctx.save();
    ctx.translate(tip.x, tip.y);
    ctx.rotate(this.featherAngle);
    const dw = (sprite.canvas.width / sprite.scaleDiv) * scale;
    const dh = (sprite.canvas.height / sprite.scaleDiv) * scale;
    const ox = (sprite.anchorX / sprite.scaleDiv) * scale;
    const oy = (sprite.anchorY / sprite.scaleDiv) * scale;
    ctx.drawImage(sprite.canvas, -ox, -oy, dw, dh);
    ctx.restore();

    ctx.restore();
  }

  private drawBrush(ctx: CanvasRenderingContext2D, view: ViewMetrics): void {
    const sprite = (this.brushSprite ??= bakeBrushSprite());
    const scale = clamp(view.w / 800, 0.64, 1.45);
    const dw = (sprite.canvas.width / sprite.scaleDiv) * scale;
    const dh = (sprite.canvas.height / sprite.scaleDiv) * scale;
    const ox = (sprite.anchorX / sprite.scaleDiv) * scale;
    const oy = (sprite.anchorY / sprite.scaleDiv) * scale;

    ctx.save();
    ctx.globalAlpha = this.brushAlpha;

    // 1. 离屏柔和轮廓接触影
    if (sprite.shadow) {
      ctx.save();
      ctx.translate(this.brushX + 5.5 * scale, this.brushY + 8.5 * scale);
      ctx.rotate(this.brushAngle + Math.PI * 0.5);
      ctx.drawImage(sprite.shadow, -ox, -oy, dw, dh);
      ctx.restore();
    }

    // 2. 离屏预绘实木木纹 + 橡胶气囊垫 + 圆头护肤针梳（单次 drawImage，零渐变开销）
    ctx.translate(this.brushX, this.brushY);
    ctx.rotate(this.brushAngle + Math.PI * 0.5);
    ctx.drawImage(sprite.canvas, -ox, -oy, dw, dh);
    ctx.restore();
  }
}
