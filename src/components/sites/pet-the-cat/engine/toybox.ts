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
  private pounceCooldown = 0;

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
      ctx.globalAlpha = fade * 0.72;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 1.2;
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.angle);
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
    for (let i = 1; i < this.laserTrail.length; i++) {
      const a = this.laserTrail[i - 1];
      const b = this.laserTrail[i];
      const alpha = Math.max(0, 1 - b.age / 0.18) * (moonlit ? 0.55 : 0.36);
      ctx.strokeStyle = `rgba(255, 42, 58, ${alpha})`;
      ctx.lineWidth = baseR * 0.72 * (i / this.laserTrail.length);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    if (this.laserActive) {
      const haloR = baseR * (moonlit ? 4.4 : 3.2);
      const grad = ctx.createRadialGradient(
        this.laserX,
        this.laserY,
        0,
        this.laserX,
        this.laserY,
        haloR
      );
      grad.addColorStop(0, "rgba(255, 245, 246, 0.98)");
      grad.addColorStop(0.22, "rgba(255, 36, 56, 0.92)");
      grad.addColorStop(0.52, `rgba(255, 24, 48, ${moonlit ? 0.42 : 0.24})`);
      grad.addColorStop(1, "rgba(255, 18, 40, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(this.laserX, this.laserY, haloR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFeather(ctx: CanvasRenderingContext2D, view: ViewMetrics): void {
    if (this.rope.length < 2) return;
    const scale = clamp(view.w / 1000, 0.48, 1.35);
    const tip = this.rope[this.rope.length - 1];
    const head = this.rope[0];
    const wandBaseX = head.x + view.w * 0.24;
    const wandBaseY = Math.max(view.height + 24, head.y + view.h * 0.48);

    ctx.save();
    ctx.globalAlpha = this.featherAlpha;

    // 1. 柔和投影（无 filter，低透明偏移叠加）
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

    ctx.translate(tip.x, tip.y);
    ctx.rotate(this.featherAngle);
    ctx.fillStyle = "rgba(56, 35, 22, 0.18)";
    ctx.beginPath();
    ctx.ellipse(22 * scale, 0, 26 * scale, 11 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 2. 暖木逗猫棒杆
    const rodGrad = ctx.createLinearGradient(wandBaseX, wandBaseY, head.x, head.y);
    rodGrad.addColorStop(0, "#8f6542");
    rodGrad.addColorStop(0.55, "#c5976b");
    rodGrad.addColorStop(1, "#e2c19b");
    ctx.strokeStyle = rodGrad;
    ctx.lineWidth = 5.4 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(wandBaseX, wandBaseY);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();

    // 3. 细麻绳
    ctx.strokeStyle = "rgba(232, 220, 200, 0.88)";
    ctx.lineWidth = 1.5 * scale;
    ctx.beginPath();
    ctx.moveTo(head.x, head.y);
    for (let i = 1; i < this.rope.length; i++) {
      const prev = this.rope[i - 1];
      const curr = this.rope[i];
      ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
    }
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();

    // 4. 分层仿真羽毛束（5 片蓬松暖棕/奶白/焦糖羽毛）+ 小铜铃
    ctx.save();
    ctx.translate(tip.x, tip.y);
    ctx.rotate(this.featherAngle);
    const plumes: ReadonlyArray<{ angle: number; len: number; wid: number; fill: string; tipFill: string }> = [
      { angle: -0.38, len: 50, wid: 11.5, fill: "#cbb090", tipFill: "#5c402c" },
      { angle: 0.36, len: 48, wid: 11, fill: "#bd8b5c", tipFill: "#4a301e" },
      { angle: -0.18, len: 62, wid: 13.5, fill: "#e6d5be", tipFill: "#755138" },
      { angle: 0.16, len: 60, wid: 13, fill: "#d9a977", tipFill: "#5e3c26" },
      { angle: 0, len: 72, wid: 15.5, fill: "#f7efe2", tipFill: "#94623c" },
    ];
    for (const p of plumes) {
      ctx.save();
      ctx.rotate(p.angle);
      const len = p.len * scale;
      const wid = p.wid * scale;
      const g = ctx.createLinearGradient(0, 0, len, 0);
      g.addColorStop(0, p.fill);
      g.addColorStop(0.64, p.fill);
      g.addColorStop(1, p.tipFill);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(len * 0.28, -wid, len * 0.78, -wid * 0.75, len, 0);
      ctx.bezierCurveTo(len * 0.78, wid * 0.75, len * 0.28, wid, 0, 0);
      ctx.fill();
      // 羽轴与细羽丝高光
      ctx.strokeStyle = "rgba(255, 250, 240, 0.58)";
      ctx.lineWidth = 1.05 * scale;
      ctx.beginPath();
      ctx.moveTo(2 * scale, 0);
      ctx.lineTo(len * 0.9, 0);
      ctx.stroke();
      ctx.restore();
    }

    // 精致小铜铃
    const bellR = 6.2 * scale;
    const bellGrad = ctx.createRadialGradient(-bellR * 0.3, -bellR * 0.3, 0.5, 0, 0, bellR);
    bellGrad.addColorStop(0, "#fff2c6");
    bellGrad.addColorStop(0.45, "#d8a84e");
    bellGrad.addColorStop(1, "#876123");
    ctx.fillStyle = bellGrad;
    ctx.beginPath();
    ctx.arc(0, 0, bellR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(65, 42, 16, 0.65)";
    ctx.lineWidth = 1.1 * scale;
    ctx.beginPath();
    ctx.moveTo(-bellR * 0.55, bellR * 0.2);
    ctx.lineTo(bellR * 0.55, bellR * 0.2);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  private drawBrush(ctx: CanvasRenderingContext2D, view: ViewMetrics): void {
    const scale = clamp(view.w / 820, 0.62, 1.45);
    ctx.save();
    ctx.globalAlpha = this.brushAlpha;
    ctx.translate(this.brushX, this.brushY);
    ctx.rotate(this.brushAngle + Math.PI * 0.5);

    const headRx = 26 * scale;
    const headRy = 38 * scale;
    const handleLen = 78 * scale;

    // 1. 柔和双层接触投影
    ctx.save();
    ctx.translate(5 * scale, 8 * scale);
    ctx.fillStyle = "rgba(52, 33, 19, 0.22)";
    ctx.beginPath();
    ctx.ellipse(0, 0, headRx * 1.04, headRy * 1.03, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(-8.5 * scale, headRy * 0.78, 17 * scale, handleLen, 9 * scale);
    ctx.fill();
    ctx.restore();

    // 2. 暖色榉木椭圆刷背与手柄
    const woodGrad = ctx.createLinearGradient(-headRx, -headRy, headRx, headRy);
    woodGrad.addColorStop(0, "#d8b087");
    woodGrad.addColorStop(0.5, "#ba885d");
    woodGrad.addColorStop(1, "#8c5f3b");

    ctx.fillStyle = woodGrad;
    ctx.beginPath();
    ctx.roundRect(-8 * scale, headRy * 0.72, 16 * scale, handleLen, 8.5 * scale);
    ctx.fill();

    // 手柄挂绳孔细节
    ctx.fillStyle = "rgba(65, 44, 28, 0.45)";
    ctx.beginPath();
    ctx.arc(0, headRy * 0.72 + handleLen - 12 * scale, 2.8 * scale, 0, Math.PI * 2);
    ctx.fill();

    // 椭圆形刷背外框
    ctx.fillStyle = woodGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, headRx, headRy, 0, 0, Math.PI * 2);
    ctx.fill();

    // 刷背木纹柔光
    ctx.strokeStyle = "rgba(255, 240, 220, 0.34)";
    ctx.lineWidth = 1.6 * scale;
    ctx.beginPath();
    ctx.ellipse(-3 * scale, -4 * scale, headRx * 0.72, headRy * 0.76, 0, -Math.PI * 0.85, -Math.PI * 0.15);
    ctx.stroke();

    // 边缘一圈微露柔软梳齿（俯视质感）
    ctx.strokeStyle = "rgba(74, 54, 38, 0.55)";
    ctx.lineWidth = 1.3 * scale;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const sx = Math.cos(a) * headRx;
      const sy = Math.sin(a) * headRy;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx * 1.09, sy * 1.07);
      ctx.stroke();
    }

    ctx.restore();
  }
}
