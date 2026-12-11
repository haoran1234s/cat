/**
 * 开掌（OverheadHand）与握尾掌（TailHand）之间的 18 锚点反距离加权 RBF 变形过渡器。
 */

import { sleeveReach } from "./handLayer";
import type { OverheadHand } from "./overheadHand";
import type { TailHand } from "./tailHand";
import type { TransitionField, ViewMetrics } from "./types";

const OPEN_ARM: ReadonlyArray<readonly [number, number]> = [
  [305, 323],
  [429, 572],
  [506, 700],
  [659, 1050],
  [724, 1460],
  [207, 473],
  [410, 766],
  [609, 666],
];
const ANCHOR_COUNT = 10 + OPEN_ARM.length;

function clamp(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function createField(): TransitionField {
  return {
    xy: new Float64Array(ANCHOR_COUNT * 2),
    delta: new Float64Array(ANCHOR_COUNT * 2),
    soft: 1,
    project(out: Float64Array, k: number): void {
      const x = out[k];
      const y = out[k + 1];
      let total = 0;
      let dx = 0;
      let dy = 0;
      for (let i = 0; i < this.xy.length; i += 2) {
        const a = x - this.xy[i];
        const b = y - this.xy[i + 1];
        const d = a * a + b * b + this.soft;
        const weight = 1 / (d * d);
        total += weight;
        dx += this.delta[i] * weight;
        dy += this.delta[i + 1] * weight;
      }
      out[k] += dx / total;
      out[k + 1] += dy / total;
    },
  };
}

interface HandMoveState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  amount: number;
  rate: number;
  time: number;
  duration: number;
}

/** 控制开掌与握掌之间基于 Hermite 样条与锚点场变形的平滑切换。 */
export class HandChange {
  open: TransitionField;
  cupped: TransitionField;
  q = new Float64Array(2);
  held = false;
  amount = 0;
  rate = 0;
  move: HandMoveState | null = null;
  view: ViewMetrics | null = null;
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;

  constructor() {
    this.open = createField();
    this.cupped = createField();
    this.reset();
  }

  reset(): void {
    this.held = false;
    this.amount = 0;
    this.rate = 0;
    this.move = null;
    this.view = null;
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
  }

  place(
    hand: OverheadHand,
    grip: TailHand | null,
    held: boolean,
    dt: number,
    view: ViewMetrics
  ): number {
    const q = this.q;
    hand.point(OPEN_ARM[1][0], OPEN_ARM[1][1], q);
    const openX = q[0];
    const openY = q[1];
    let gripX = openX;
    let gripY = openY;
    if (grip) {
      grip.point(grip.layout.wrist[0], grip.layout.wrist[1], q);
      gripX = q[0];
      gripY = q[1];
    }
    let x = held ? gripX : openX;
    let y = held ? gripY : openY;
    const targetAmount = held ? 1 : 0;

    if (this.view !== view) {
      this.view = view;
      this.x = x;
      this.y = y;
      this.vx = 0;
      this.vy = 0;
      this.move = null;
      this.amount = targetAmount;
      this.rate = 0;
      this.held = held;
    }

    if (held !== this.held) {
      this.move = {
        x: this.x,
        y: this.y,
        vx: this.vx,
        vy: this.vy,
        amount: this.amount,
        rate: this.rate,
        time: 0,
        duration: held ? 0.29 : 0.26,
      };
      this.held = held;
    }

    const m = this.move;
    if (m) {
      const t = clamp((m.time += dt) / m.duration);
      const f = t * t * (3 - 2 * t);
      const carry = m.duration * t * (1 - t) * (1 - t);
      x = m.x + (x - m.x) * f + m.vx * carry;
      y = m.y + (y - m.y) * f + m.vy * carry;
      this.amount = clamp(m.amount + (targetAmount - m.amount) * f + m.rate * carry);
      this.rate = ((targetAmount - m.amount) * 6 * t * (1 - t)) / m.duration + m.rate * (1 - t) * (1 - 3 * t);
      if (t === 1) {
        this.move = null;
        this.amount = targetAmount;
        this.rate = 0;
      }
    }

    const limit = view.handWidth * 1.7;
    this.vx = Math.max(-limit, Math.min(limit, (x - this.x) / dt));
    this.vy = Math.max(-limit, Math.min(limit, (y - this.y) / dt));
    this.x = x;
    this.y = y;
    hand.px += x - openX;
    hand.py += y - openY;

    if (grip) {
      grip.x += x - gripX;
      grip.y += y - gripY;
      if (this.amount > 0 && this.amount < 1) this.fit(hand, grip, this.amount, view.baseW);
      if (this.move) {
        hand.sleeveDrop += sleeveReach(hand, view, 459, 922);
        grip.sleeveDrop += sleeveReach(grip, view, grip.layout.bottom[0], grip.layout.bottom[1]);
      }
    }
    const mix = clamp((this.amount - 0.28) / 0.48);
    return mix * mix * (3 - 2 * mix);
  }

  private fit(hand: OverheadHand, grip: TailHand, amount: number, width: number): void {
    const a = this.open;
    const b = this.cupped;
    const q = this.q;
    const { tips, knuckles, arm } = grip.layout;
    a.soft = b.soft = (width * 0.003) ** 2;

    for (let i = 0; i < tips.length; i++) {
      const f = hand.fingers[i];
      if (hand.articulated) hand.digitPoint(f.tip[0], f.tip[1], i, q);
      else q.set(f.tip);
      hand.point(q[0], q[1], a.xy, 2 * i);
      grip.point(tips[i][0], tips[i][1], b.xy, 2 * i);

      const k = 2 * (i + tips.length);
      const joint = i === 4 ? f.p : f.m;
      if (hand.articulated) hand.digitPoint(joint[0], joint[1], i, q);
      else q.set(joint);
      hand.point(q[0], q[1], a.xy, k);
      grip.point(knuckles[i][0], knuckles[i][1], b.xy, k);
    }

    for (let i = 0; i < OPEN_ARM.length; i++) {
      const k = 2 * (i + tips.length + knuckles.length);
      hand.point(OPEN_ARM[i][0], OPEN_ARM[i][1], a.xy, k);
      grip.point(arm[i][0], arm[i][1], b.xy, k);
    }

    for (let i = 0; i < a.xy.length; i++) {
      const distance = b.xy[i] - a.xy[i];
      a.delta[i] = distance * amount;
      b.delta[i] = distance * (amount - 1);
    }
    hand.transition = a;
    grip.transition = b;
  }
}
