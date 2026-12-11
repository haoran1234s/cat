/**
 * 猫抚摸模拟器核心数据结构与共享接口定义。
 */

export type ZoneKind = "head" | "back" | "tail";

export interface PointUV {
  u: number;
  v: number;
}

export interface ScreenPad {
  x: number;
  y: number;
  weight: number;
}

export interface ContactPad {
  u: number;
  v: number;
  zone: "head" | "back" | null;
  weight: number;
  coverage: number;
}

export interface StrokeInput {
  u: number;
  v: number;
  zone: ZoneKind;
  pressure: number;
  dx: number;
  dy: number;
  axisX: number;
  axisY: number;
  length: number;
  width: number;
  pads: ContactPad[];
  skull?: number;
}

export interface ViewMetrics {
  width: number;
  height: number;
  dpr: number;
  x: number;
  y: number;
  w: number;
  h: number;
  roomX: number;
  roomY: number;
  roomW: number;
  roomH: number;
  baseW: number;
  kitten: boolean;
  upperNeckExtra: number;
  handWidth: number;
  touchLift: number;
  reduced?: boolean;
}

export interface CatVertex {
  x: number;
  y: number;
  head: number;
  chest: number;
  ear1: number;
  ear2: number;
  napeOffset: number;
  spread: number;
  travel: number;
  pile: number;
  pale: number;
}

export interface NeckEdge {
  side: 1 | -1;
  limit: number;
  seat: number;
}

export interface EdgeSample {
  nx: number;
  ny: number;
  distance: number;
  inside: boolean;
  u?: number;
  v?: number;
  restDistance?: number;
  zone?: "head" | "back";
}

export interface ReachResult {
  u: number;
  v: number;
  zone: ZoneKind;
  snapped?: boolean;
}

export interface TailNode {
  x: number;
  y: number;
  u: number;
  v: number;
  length: number;
  arc: number;
  angle: number;
  rest: number;
  upperRest: number;
  r: number;
  upperFur: number;
  turnRate: number;
  widthScale: number;
  furTravel: number;
  goal: number;
  compliance: number;
}

export interface TailCenter {
  u: number;
  v: number;
}

export interface TailPoint {
  u: number;
  v: number;
  tx: number;
  ty: number;
  at: number;
  ru: number;
  rv: number;
  radius: number;
  upperFur: number;
  feltRadius: number;
  distance?: number;
  normal?: number;
}

export interface TransitionField {
  xy: Float64Array;
  delta: Float64Array;
  soft: number;
  project(out: Float64Array, offset: number): void;
}

export interface ProjectableHand {
  point(x: number, y: number, out: Float64Array, offset?: number): void;
}

export interface CatTipState {
  u: number;
  v: number;
  load: number;
  lift: number;
  depth: number;
}

export interface HandPose {
  x: number;
  y: number;
  pad: PointUV;
  coat: CoatEdgeProvider | null;
  dt: number;
  pressure: number;
  load: number;
  lift: number;
  depth: number;
  altitude: number;
  rest: boolean;
  tuck: number;
  angle: number;
  motionX: number;
  motionY: number;
}

export interface CoatEdgeProvider {
  handEdge(u: number, v: number, padU: number, padV: number): EdgeSample | null;
  neckWeight(u: number): number;
}
