/**
 * 猫抚摸模拟器主控制器：
 * - 统筹画布渲染循环、指针/触控/压感/键盘交互、14 种猫切换、体格比例浮层、
 *   呼噜音效、月光深色主题与全屏/移动端横屏旋转；
 * - 移动端专项优化：消除每帧 ctx.filter 软模糊、触控事件合帧、快速手掌路径、
 *   自适应 DPR 与贴手 touchLift 衰减；
 * - 集成四合一互动玩具箱（手掌 / 激光红点 / 物理羽毛逗猫棒 / 木柄顺毛梳毛刷）。
 */

import { CAT_LABEL_MAP, isCatId, type CatId } from "../data/cats";
import { FurContact } from "./furContact";
import { HandChange } from "./handChange";
import { HandLayer } from "./handLayer";
import { drawMoonlight } from "./moonlight";
import { OverheadCat } from "./overheadCat";
import { OverheadHand } from "./overheadHand";
import { readPhoto, type LoadedPhoto } from "./photoLoader";
import { PurrAudio } from "./purrAudio";
import { TailHand } from "./tailHand";
import { ToyboxEngine, type ToyPointerState } from "./toybox";
import type {
  HandPose,
  PointUV,
  ScreenPad,
  StrokeInput,
  TailPoint,
  ToyId,
  ViewMetrics,
  ZoneKind,
} from "./types";

const HELD_PRESSURE = 0.9;
const HOME: PointUV = { u: 0.4, v: 0.555 };
const PROPORTIONS_STORAGE_KEY = "pet-the-cat.proportions.shared";
const PROPORTIONS_LEGACY_KEY = "pet-the-cat.proportions.v1";
const SIZES = [65, 72, 79, 86, 93, 100, 103, 106, 108, 111, 114] as const;
const WIDTHS = [80, 84, 88, 92, 96, 100, 108, 116, 124, 132, 140] as const;

const TOY_LABELS: Record<ToyId, string> = {
  hand: "手で撫でる",
  laser: "レーザーポインター",
  feather: "猫じゃらし",
  brush: "グルーミングブラシ",
};

function isToyId(value: string | null | undefined): value is ToyId {
  return value === "hand" || value === "laser" || value === "feather" || value === "brush";
}

type InteractionMode = "rest" | "stroke" | "tail-open" | "withdraw" | "away";
type KeyboardMode = false | "back" | "tail";

interface StoredProportions {
  size?: number;
  width?: number;
}

interface LastPointerSnapshot {
  clientX: number;
  clientY: number;
  pointerType: string;
  pressure?: number;
}

interface LockableScreenOrientation extends ScreenOrientation {
  lock?: (orientation: string) => Promise<void>;
}

export interface SimulatorElements {
  viewer: HTMLElement;
  stage: HTMLDivElement;
  scene: HTMLCanvasElement;
  retry: HTMLButtonElement;
  themeButton: HTMLButtonElement;
  soundButton: HTMLButtonElement;
  expandButton: HTMLButtonElement;
  proportionsToggle: HTMLButtonElement;
  proportionsPanel: HTMLDivElement;
  catSizeInput: HTMLInputElement;
  catWidthInput: HTMLInputElement;
  notice: HTMLParagraphElement;
  choiceButtons: HTMLButtonElement[];
  toyButtons: HTMLButtonElement[];
  onCatChange?: (catId: CatId) => void;
  onToyChange?: (toy: ToyId) => void;
}

function clamp(n: number, a = 0, b = 1): number {
  return Math.max(a, Math.min(b, n));
}

function follow(a: number, b: number, dt: number, seconds: number): number {
  return a + (b - a) * -Math.expm1(-dt / seconds);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function tapHaptic(ms = 6): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(ms);
    }
  } catch {
    // 非支持设备静默跳过
  }
}

function readSettings(key: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
  } catch {
    // 无痕或禁用存储时静默兜底
  }
  return null;
}

function closestStep(value: unknown, stops: readonly number[]): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 5;
  return stops.reduce(
    (best, stop, i) => (Math.abs(stop - value) < Math.abs(stops[best] - value) ? i : best),
    0
  );
}

function isStoredProportions(value: unknown): value is StoredProportions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as StoredProportions;
  return (
    (typeof item.size === "number" && Number.isFinite(item.size)) ||
    (typeof item.width === "number" && Number.isFinite(item.width))
  );
}

/** 体型比例滑块浮层控制器（大小与胴体粗细持久化）。 */
class ProportionsController {
  private dirty = false;
  private readonly toggle: HTMLButtonElement;
  private readonly panel: HTMLDivElement;
  private readonly size: HTMLInputElement;
  private readonly width: HTMLInputElement;
  private readonly onChange: (size: number, width: number) => void;

  constructor(
    toggle: HTMLButtonElement,
    panel: HTMLDivElement,
    size: HTMLInputElement,
    width: HTMLInputElement,
    onChange: (size: number, width: number) => void,
    signal: AbortSignal
  ) {
    this.toggle = toggle;
    this.panel = panel;
    this.size = size;
    this.width = width;
    this.onChange = onChange;

    this.toggle.addEventListener(
      "click",
      (event) => {
        this.setOpen(this.panel.hidden);
        if (!this.panel.hidden && event.detail === 0) this.size.focus();
      },
      { signal }
    );

    const closeOutside = (event: Event): void => {
      const target = event.target as Node | null;
      if (
        !this.panel.hidden &&
        target &&
        !this.panel.contains(target) &&
        !this.toggle.contains(target)
      ) {
        this.setOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeOutside, { capture: true, signal });
    document.addEventListener("focusin", closeOutside, { signal });
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || this.panel.hidden) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.setOpen(false);
        this.toggle.focus({ preventScroll: true });
      },
      { capture: true, signal }
    );

    for (const input of [this.size, this.width]) {
      input.addEventListener("input", () => this.update(), { signal });
      input.addEventListener("change", () => this.persist(), { signal });
    }
    window.addEventListener("pagehide", () => this.persist(), { signal });
  }

  restore(initialCat: CatId): void {
    let saved: StoredProportions | null = null;
    const current = readSettings(PROPORTIONS_STORAGE_KEY);
    if (isStoredProportions(current)) {
      saved = current;
    } else {
      const previous = readSettings(PROPORTIONS_LEGACY_KEY);
      if (previous) {
        const candidates = [previous[initialCat], ...Object.values(previous)];
        const found = candidates.find(isStoredProportions);
        if (found) {
          saved = found;
          this.dirty = true;
        }
      }
    }
    const sizeIdx = closestStep(saved?.size, SIZES);
    const widthIdx = closestStep(saved?.width, WIDTHS);
    this.size.value = String(sizeIdx);
    this.width.value = String(widthIdx);
    if (saved && (saved.size !== SIZES[sizeIdx] || saved.width !== WIDTHS[widthIdx])) {
      this.dirty = true;
    }
    this.apply();
    this.persist();
  }

  setOpen(open: boolean): void {
    this.panel.hidden = !open;
    this.toggle.setAttribute("aria-expanded", String(open));
    if (!open) this.persist();
  }

  apply(): void {
    const size = SIZES[Number(this.size.value)] ?? 100;
    const width = WIDTHS[Number(this.width.value)] ?? 100;
    this.size.setAttribute("aria-valuetext", `${size}%`);
    this.width.setAttribute("aria-valuetext", `${width}%`);
    this.onChange(size / 100, width / 100);
  }

  update(): void {
    this.dirty = true;
    this.apply();
  }

  persist(): void {
    if (!this.dirty) return;
    try {
      localStorage.setItem(
        PROPORTIONS_STORAGE_KEY,
        JSON.stringify({
          size: SIZES[Number(this.size.value)] ?? 100,
          width: WIDTHS[Number(this.width.value)] ?? 100,
        })
      );
    } catch {
      // 忽略存储写入受限
    }
    this.dirty = false;
  }
}

/** 挂载在舞台 DOM 上的完整交互与渲染控制器。 */
export class PetTheCatSimulator {
  private readonly el: SimulatorElements;
  private readonly ac = new AbortController();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer: HTMLCanvasElement;
  private readonly shadow: HTMLCanvasElement;
  private readonly shadowCtx: CanvasRenderingContext2D;
  private readonly blendLayer: HTMLCanvasElement;
  private readonly blendCtx: CanvasRenderingContext2D;
  private readonly handChange = new HandChange();
  private readonly posedHand = new HandLayer();
  private readonly cat: OverheadCat;
  private readonly purr = new PurrAudio();
  private readonly furContact = new FurContact();
  private readonly toybox = new ToyboxEngine();
  private readonly proportions: ProportionsController;
  private readonly resizeObserver: ResizeObserver;
  private readonly reduceQuery: MediaQueryList;
  private readonly touchDisplayQuery: MediaQueryList;
  private readonly portraitQuery: MediaQueryList;
  private readonly mobileRoot: HTMLElement;

  private hand: OverheadHand | null = null;
  private tailHand: TailHand | null = null;
  private room: LoadedPhoto | null = null;
  private view: ViewMetrics | null = null;
  private key: CatId | null = null;
  private ready = false;
  private request = 0;
  private last = 0;
  private keyboard: KeyboardMode = false;
  private keyTime = 0;
  private pointer: number | null = null;
  private down = false;
  private over = false;
  private force: number | null = null;
  private mode: InteractionMode = "rest";
  private age = 0;
  private origin: PointUV = { ...HOME };
  private startHeight = 0;
  private retreat = 0;
  private pad: PointUV = { ...HOME };
  private target: PointUV = { ...HOME };
  private altitude = 0;
  private pressure = HELD_PRESSURE;
  private vx = 0;
  private vy = 0;
  private tuck = 0;
  private lastPointer: LastPointerSnapshot | null = null;
  private pendingPointer: LastPointerSnapshot | null = null;
  private selected: CatId;
  private passedTip = false;
  private tailAnchor = false;
  private area: ZoneKind = "back";
  private keyTailStart: TailPoint | null = null;
  private edgePointer: PointUV | null = null;
  private edgeMoved = false;
  private operator: PointUV | null = null;
  private previousInput: PointUV | null = null;
  private returningToBody = false;
  private catScale = 1;
  private moonlit: boolean;
  private mobileNative = false;
  private rafId = 0;
  private disposed = false;

  // 移动端性能自适应与玩具箱交互状态
  private mobileMode = false;
  private mobileDprCap = 1.85;
  private avgFrameMs = 16.6;
  private frameCounter = 0;
  private shadowReady = false;
  private activeTool: ToyId = "hand";
  private toyPointer: ToyPointerState = { active: false, x: 0, y: 0, pointerType: "mouse" };
  private toyAnimating = false;

  constructor(elements: SimulatorElements) {
    this.el = elements;
    const ctx = elements.scene.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D context unavailable for scene canvas");
    this.ctx = ctx;

    this.layer = document.createElement("canvas");
    this.shadow = document.createElement("canvas");
    const shadowCtx = this.shadow.getContext("2d");
    this.blendLayer = document.createElement("canvas");
    const blendCtx = this.blendLayer.getContext("2d", { alpha: false });
    if (!shadowCtx || !blendCtx) throw new Error("Offscreen 2D context unavailable");
    this.shadowCtx = shadowCtx;
    this.blendCtx = blendCtx;

    this.cat = new OverheadCat(this.layer);
    this.reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
    this.touchDisplayQuery = matchMedia("(pointer: coarse), (hover: none) and (any-pointer: coarse)");
    this.portraitQuery = matchMedia("(orientation: portrait)");
    this.mobileRoot = elements.viewer.parentElement ?? document.body;

    const requestedCat = new URLSearchParams(location.search).get("cat");
    this.selected = isCatId(requestedCat) ? requestedCat : "kuro";

    const themeRoot = document.documentElement;
    this.moonlit = themeRoot.dataset.theme === "dark";
    elements.themeButton.setAttribute("aria-checked", String(this.moonlit));
    elements.stage.dataset.toy = this.activeTool;

    const signal = this.ac.signal;

    this.proportions = new ProportionsController(
      elements.proportionsToggle,
      elements.proportionsPanel,
      elements.catSizeInput,
      elements.catWidthInput,
      (size, width) => {
        this.catScale = size;
        this.cat.setThickness(width);
        this.shadowReady = false;
        this.layout();
      },
      signal
    );

    this.bindEvents(signal);

    this.proportions.restore(this.selected);
    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(elements.stage);

    this.syncFull();
    void this.init();
    this.rafId = requestAnimationFrame((ms) => this.frame(ms));
  }

  private reducedMotion(): boolean {
    return this.reduceQuery.matches && !this.touchDisplayQuery.matches;
  }

  private turned(): boolean {
    return this.el.viewer.classList.contains("landscape") && this.portraitQuery.matches;
  }

  private selectTool(tool: ToyId): void {
    if (this.activeTool === tool) return;
    this.activeTool = tool;
    this.toybox.setTool(tool);
    this.el.stage.dataset.toy = tool;
    for (const btn of this.el.toyButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.toy === tool));
    }
    this.el.notice.textContent = TOY_LABELS[tool];
    this.el.onToyChange?.(tool);
    tapHaptic(6);

    this.pendingPointer = null;
    this.toyPointer.active = false;

    if (tool === "hand") {
      this.resetInteraction();
    } else {
      this.cat.tail.release();
      this.passedTip = false;
      this.pointer = null;
      this.down = false;
      this.keyboard = false;
      this.lastPointer = null;
      this.edgePointer = null;
      this.mode = "away";
      this.altitude = 1;
      this.pressure = 0;
      this.setOver(false);
    }
    if (this.ready) this.paint(0.001);
  }

  private bindEvents(signal: AbortSignal): void {
    const {
      stage,
      themeButton,
      retry,
      choiceButtons,
      toyButtons,
      soundButton,
      expandButton,
      viewer,
      notice,
    } = this.el;

    themeButton.addEventListener(
      "click",
      () => {
        this.moonlit = !this.moonlit;
        const theme = this.moonlit ? "dark" : "light";
        document.documentElement.dataset.theme = theme;
        themeButton.setAttribute("aria-checked", String(this.moonlit));
        const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        if (themeMeta) themeMeta.content = this.moonlit ? "#101722" : "#fbf5ec";
        try {
          localStorage.setItem("pet-the-cat-theme", theme);
        } catch {
          // 忽略存储写入受限
        }
        const url = new URL(location.href);
        if (url.searchParams.has("theme")) {
          url.searchParams.set("theme", theme);
          try {
            history.replaceState(null, "", url);
          } catch {
            // 忽略 history 写入异常
          }
        }
        if (this.ready) this.paint(0.001);
      },
      { signal }
    );

    retry.addEventListener(
      "click",
      () => {
        if (this.ready) void this.choose(this.selected);
        else void this.init();
      },
      { signal }
    );

    for (const button of choiceButtons) {
      button.addEventListener(
        "click",
        () => {
          const catId = button.dataset.cat ?? null;
          if (!isCatId(catId)) return;
          tapHaptic(5);
          if (this.mobileMode && this.portraitQuery.matches) {
            button.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
          }
          if (this.ready) void this.choose(catId);
          else this.selected = catId;
        },
        { signal }
      );
    }

    for (const button of toyButtons) {
      button.addEventListener(
        "click",
        () => {
          const toy = button.dataset.toy;
          if (isToyId(toy)) this.selectTool(toy);
        },
        { signal }
      );
    }

    window.addEventListener("scroll", () => this.reprojectPointer(), { passive: true, signal });

    stage.addEventListener(
      "pointerenter",
      (e) => {
        const targetEl = e.target as Element | null;
        if (
          !this.ready ||
          this.keyboard ||
          targetEl?.closest("button") ||
          (this.pointer !== null && this.pointer !== e.pointerId)
        ) {
          return;
        }
        if (e.pointerType !== "touch" || this.pointer === e.pointerId) {
          this.handlePointerImmediate(e);
        }
      },
      { signal }
    );

    // 高频 pointermove 合并至 rAF 帧内执行，避免 120Hz 触控屏阻塞主线程
    stage.addEventListener(
      "pointermove",
      (e) => {
        const targetEl = e.target as Element | null;
        if (
          !this.ready ||
          this.keyboard ||
          targetEl?.closest("button") ||
          (this.pointer !== null && this.pointer !== e.pointerId)
        ) {
          return;
        }
        if (e.pointerType !== "touch" || this.pointer === e.pointerId) {
          this.pendingPointer = {
            clientX: e.clientX,
            clientY: e.clientY,
            pointerType: e.pointerType,
            pressure: e.pressure,
          };
        }
      },
      { signal }
    );

    stage.addEventListener(
      "pointerdown",
      (e) => {
        const targetEl = e.target as Element | null;
        if (!this.ready || this.pointer !== null || targetEl?.closest("button") || e.button !== 0) {
          return;
        }
        this.keyboard = false;
        if (e.pointerType !== "mouse") {
          this.pointer = e.pointerId;
          try {
            stage.setPointerCapture(this.pointer);
          } catch {
            // 忽略捕获失败
          }
        }
        this.handlePointerImmediate(e);
        e.preventDefault();
      },
      { signal }
    );

    stage.addEventListener(
      "pointerup",
      (e) => {
        if (!this.ready) return;
        if (e.pointerType === "mouse") {
          if (!this.keyboard && this.pointer === null) this.handlePointerImmediate(e);
        } else if (e.pointerId === this.pointer) {
          this.endInteraction();
        }
      },
      { signal }
    );

    for (const type of ["pointercancel", "lostpointercapture"] as const) {
      stage.addEventListener(
        type,
        (e) => {
          if (
            e.pointerId === this.pointer ||
            (!this.keyboard && e.pointerType === "mouse" && this.pointer === null)
          ) {
            this.endInteraction();
          }
        },
        { signal }
      );
    }

    stage.addEventListener(
      "pointerleave",
      (e) => {
        if (!this.keyboard && this.pointer === null && e.pointerType !== "touch") {
          this.endInteraction();
        }
      },
      { signal }
    );

    stage.addEventListener(
      "keydown",
      (e) => {
        if (!this.ready || e.target !== stage || !["Enter", " ", "t", "T"].includes(e.key)) return;
        e.preventDefault();
        if (e.repeat || this.keyboard || this.pointer !== null) return;
        if (this.activeTool !== "hand") this.selectTool("hand");
        if (this.down) this.endInteraction();
        this.lastPointer = null;
        this.pendingPointer = null;
        this.keyboard = e.key.toLowerCase() === "t" ? "tail" : "back";
        this.down = true;
        this.keyTime = 0;
        this.force = null;
        this.passedTip = false;
        if (this.keyboard === "tail") {
          this.keyTailStart = this.cat.tail.point(0.185);
          this.route(this.keyTailStart);
        } else {
          this.setOver(true);
          this.operator = { u: 0.235, v: 0.55 };
          this.track(this.operator);
        }
      },
      { signal }
    );

    stage.addEventListener(
      "keyup",
      (e) => {
        if (
          (this.keyboard === "back" && ["Enter", " "].includes(e.key)) ||
          (this.keyboard === "tail" && e.key.toLowerCase() === "t")
        ) {
          this.endInteraction();
          e.preventDefault();
        }
      },
      { signal }
    );

    stage.addEventListener(
      "blur",
      () => {
        if (this.keyboard) this.endInteraction();
      },
      { signal }
    );
    window.addEventListener("blur", () => this.endInteraction(), { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) {
          this.endInteraction();
          this.last = 0;
          this.purr.update(0, true);
        }
      },
      { signal }
    );

    soundButton.addEventListener(
      "click",
      async () => {
        if (soundButton.disabled) return;
        soundButton.disabled = true;
        try {
          const on = await this.purr.toggle();
          if (!this.disposed) soundButton.setAttribute("aria-checked", String(on));
        } catch {
          if (!this.disposed) notice.textContent = "音を再生できなかった。";
        } finally {
          if (!this.disposed) soundButton.disabled = false;
        }
      },
      { signal }
    );

    expandButton.addEventListener(
      "click",
      async () => {
        const orientation = screen.orientation as LockableScreenOrientation | undefined;
        if (viewer.classList.contains("landscape")) {
          this.leaveLandscape();
          if (document.fullscreenElement === this.mobileRoot) {
            await document.exitFullscreen().catch(() => {});
          }
        } else if (document.fullscreenElement === viewer) {
          await document.exitFullscreen();
        } else if (viewer.classList.contains("is-full")) {
          viewer.classList.remove("is-full");
        } else if (this.touchDisplayQuery.matches) {
          viewer.classList.add("landscape");
          this.syncFull();
          if (document.fullscreenEnabled && typeof orientation?.lock === "function") {
            try {
              await this.mobileRoot.requestFullscreen();
              if (!viewer.classList.contains("landscape")) {
                if (document.fullscreenElement === this.mobileRoot) await document.exitFullscreen();
                return;
              }
              if (document.fullscreenElement === this.mobileRoot) {
                this.mobileNative = true;
                await orientation.lock("landscape");
              }
            } catch {
              // 响应式横屏旋转在不支持原生方向锁定时仍可正常运作
            }
          }
        } else {
          try {
            await viewer.requestFullscreen();
          } catch {
            viewer.classList.add("is-full");
          }
        }
        this.syncFull();
      },
      { signal }
    );

    document.addEventListener(
      "fullscreenchange",
      () => {
        if (this.mobileNative && document.fullscreenElement !== this.mobileRoot) {
          this.leaveLandscape();
        } else {
          this.syncFull();
        }
      },
      { signal }
    );

    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        if (viewer.classList.contains("landscape")) {
          expandButton.click();
          return;
        }
        if (viewer.classList.contains("is-full")) {
          viewer.classList.remove("is-full");
          this.syncFull();
        }
      },
      { signal }
    );

    this.portraitQuery.addEventListener("change", () => this.syncFull(), { signal });
    this.touchDisplayQuery.addEventListener("change", () => this.syncFull(), { signal });
  }

  private layout(): void {
    if (this.disposed) return;
    const { stage, scene } = this.el;
    const rect = stage.getBoundingClientRect();
    const r = this.turned() ? { width: rect.height, height: rect.width } : rect;
    if (r.width < 1 || r.height < 1) return;

    this.mobileMode = this.touchDisplayQuery.matches || r.width <= 680;
    if (this.hand) this.hand.fastMode = this.mobileMode;
    if (this.tailHand) this.tailHand.fastMode = this.mobileMode;

    const dpr = this.mobileMode
      ? Math.min(devicePixelRatio || 1, this.mobileDprCap, 2048 / Math.max(r.width, r.height))
      : Math.min(devicePixelRatio || 1, 1.7, 2350 / Math.max(r.width, r.height));

    const topCrop = Number(getComputedStyle(stage).getPropertyValue("--top-crop")) || 0;
    const framedHeight = r.height / (1 - topCrop);
    const zoom = Math.max(r.width / 1517, framedHeight / 935);
    const roomW = 1517 * zoom;
    const roomH = 935 * zoom;
    const roomX = (r.width - roomW) / 2;
    const roomY = (framedHeight - roomH) / 2 - (framedHeight - r.height);

    // 竖屏沉浸高舞台下限制猫体最大宽度不超过舞台宽度的 96%，避免裁剪猫耳与尾尖，同时保持桌面端 100% 原始构图
    const rawBaseW = roomW * 0.831;
    const fittedPortrait = rawBaseW > r.width * 0.96;
    const baseW = fittedPortrait ? r.width * 0.96 : rawBaseW;
    const baseH = baseW * (935 / 1517);
    const scale = this.catScale * (this.key === "sphynx" ? 0.95 : 1);
    const w = baseW * scale;
    const h = baseH * scale;
    const x = fittedPortrait
      ? (r.width - baseW) * 0.5 + (baseW - w) * 0.46
      : roomX + roomW * 0.006 + (baseW - w) * 0.46;
    const y = roomY + (roomH - baseH) * 0.49 + (baseH - h) * 0.51;

    const kittenAmount = clamp((0.86 - scale) / (0.86 - 0.65));
    const upperNeckExtra = (kittenAmount * clamp(baseW * 0.062, 24, 44)) / w;

    // 贴手移动端 touchLift：大幅收敛至 ~28–34px（不再偏移 92px 飞出猫头）
    const touchLift = Math.min(34, framedHeight * 0.11);

    this.view = {
      width: r.width,
      height: r.height,
      dpr,
      x,
      y,
      w,
      h,
      roomX,
      roomY,
      roomW,
      roomH,
      baseW,
      kitten: scale <= 0.79,
      upperNeckExtra,
      handWidth: baseW * 0.895,
      touchLift,
    };

    const sw = Math.round(r.width * dpr);
    const sh = Math.round(r.height * dpr);
    if (scene.width !== sw || scene.height !== sh) {
      scene.width = sw;
      scene.height = sh;
      // 0.18× 低分辨率阴影缓冲，通过硬件双线性缩放实现细腻柔影（零 ctx.filter，同时边缘更柔和自然）
      this.shadow.width = Math.max(1, Math.round(r.width * 0.18));
      this.shadow.height = Math.max(1, Math.round(r.height * 0.18));
      this.shadowReady = false;
    }
    if (this.ready) {
      this.reprojectPointer();
      this.paint(0.001);
    }
  }

  private resetInteraction(): void {
    this.handChange.reset();
    this.passedTip = false;
    this.tailAnchor = false;
    this.returningToBody = false;
    this.area = "back";
    this.keyTailStart = null;
    this.edgePointer = null;
    this.edgeMoved = false;
    this.operator = null;
    this.previousInput = null;
    this.pointer = null;
    this.pendingPointer = null;
    this.toyPointer.active = false;
    this.keyboard = false;

    if (this.activeTool === "hand") {
      this.down = true;
      this.mode = "rest";
      this.pad = { ...HOME };
      this.target = { ...HOME };
      this.tuck = 0;
      this.lastPointer = null;
      this.force = null;
      this.pressure = HELD_PRESSURE;
      this.altitude = 0;
      this.vx = 0;
      this.vy = 0;
      this.setOver(true);
    } else {
      this.down = false;
      this.mode = "away";
      this.altitude = 1;
      this.pressure = 0;
      this.setOver(false);
    }
  }

  private async choose(id: CatId): Promise<void> {
    this.selected = id;
    const ticket = ++this.request;
    try {
      const [photo, tailPhoto] = await Promise.all([readPhoto(id), readPhoto(`${id}-tail`)]);
      if (this.disposed || ticket !== this.request) return;
      const baseW = this.view?.baseW ?? 1000;
      const dpr = this.view?.dpr ?? 1;
      const maxRaster = this.mobileMode ? 768 : 1152;
      this.cat.setCat(
        photo,
        tailPhoto,
        id,
        Math.max(640, Math.min(maxRaster, Math.round(baseW * dpr))),
        this.mobileMode
      );
      this.key = id;
      this.shadowReady = false;
      this.resetInteraction();
      if (this.ready) this.layout();
      this.el.stage.dataset.selected = id;
      this.el.stage.setAttribute("aria-label", `${CAT_LABEL_MAP[id]}を撫でる`);
      for (const b of this.el.choiceButtons) {
        b.setAttribute("aria-pressed", String(b.dataset.cat === id));
      }
      this.el.notice.textContent = `${CAT_LABEL_MAP[id]}を選択`;
      this.el.onCatChange?.(id);
      this.el.retry.hidden = true;
    } catch {
      if (!this.disposed && ticket === this.request) {
        this.el.retry.hidden = false;
        this.el.notice.textContent = "猫を読み込めなかった。";
      }
    }
  }

  private async init(): Promise<void> {
    this.el.retry.hidden = true;
    try {
      const [background, open, grip] = await Promise.all([
        readPhoto("room"),
        readPhoto("hand-slim"),
        readPhoto("grip-slim"),
      ]);
      if (this.disposed) return;
      this.room = background;
      this.hand = new OverheadHand().loadPhoto(open);
      this.tailHand = new TailHand().load(grip);
      this.hand.fastMode = this.mobileMode;
      this.tailHand.fastMode = this.mobileMode;
      let wanted: CatId;
      do {
        wanted = this.selected;
        await this.choose(wanted);
        if (this.disposed) return;
      } while (wanted !== this.selected);
      if (this.key !== this.selected) throw new Error("Cat selection incomplete");
      this.ready = true;
      this.el.stage.dataset.ready = "true";
      this.layout();
    } catch {
      if (!this.disposed) {
        this.el.retry.hidden = false;
        this.el.notice.textContent = "読み込み直すボタンで再試行できる。";
      }
    }
  }

  private setOver(value: boolean): void {
    this.over = value;
    this.el.stage.dataset.over = String(value);
    this.el.stage.dataset.pressed = String(this.down && value);
  }

  private pointerToStageXY(e: LastPointerSnapshot): { x: number; y: number; height: number } {
    const r = this.el.stage.getBoundingClientRect();
    const rotated = this.turned();
    const x = rotated ? e.clientY - r.top : e.clientX - r.left;
    const y = rotated ? r.right - e.clientX : e.clientY - r.top;
    return { x, y, height: rotated ? r.width : r.height };
  }

  private pointerToUV(e: LastPointerSnapshot): PointUV {
    const view = this.view!;
    const { x, y, height } = this.pointerToStageXY(e);
    // 靠近舞台上缘时平滑衰减 touchLift，让手指点猫耳/头顶时指哪摸哪不再飞出
    const edgeFade = smooth(clamp(y / Math.max(1, height * 0.44)));
    const lift = e.pointerType === "touch" ? view.touchLift * edgeFade : 0;
    return { u: (x - view.x) / view.w, v: (y - view.y - lift) / view.h };
  }

  private track(p: PointUV): void {
    const previous = this.mode;
    if (previous !== "stroke") {
      this.pad = { ...p };
      this.previousInput = this.operator;
      this.vx = 0;
      this.vy = 0;
      this.tuck = 0;
      if (previous !== "rest") {
        this.altitude = 0.77;
        this.pressure = 0;
      }
    }
    this.target = p;
    this.mode = "stroke";
  }

  private withdraw(): void {
    if (this.mode === "away" || this.mode === "withdraw" || !this.view) return;
    this.mode = "withdraw";
    this.age = 0;
    this.origin = { ...this.pad };
    this.startHeight = this.altitude;
    this.retreat = (this.view.height - this.view.y) / this.view.h + 0.36;
  }

  private reachBody(p: PointUV, holding: boolean) {
    const view = this.view!;
    const w = view.w;
    const margin = holding ? clamp(w * 0.087, 34, 72) : clamp(w * 0.05, 21, 44);
    const upper = holding ? clamp(w * 0.17, 58, 149) : clamp(w * 0.125, 43, 112);
    return this.cat.reach(p, margin / w, upper / w, true, view.upperNeckExtra);
  }

  private tailPickup(p: PointUV, fromBody: boolean): (TailPoint & { distance: number; normal: number }) | null {
    const tail = this.cat.tail;
    const w = this.view!.w;
    const margin = (fromBody ? clamp(w * 0.087, 34, 72) : clamp(w * 0.05, 21, 44)) / w;
    if (fromBody && p.u <= tail.point(0.54, true).u + 0.018) {
      const near = tail.closest(p.u, p.v, this.cat.tailBase.at, 0.54);
      const above = clamp(((near.v - p.v) * (935 / 1517)) / Math.max(0.001, near.distance));
      const upper = Math.min(0.17, clamp(w * 0.17, 58, 149) / w);
      const lower = Math.min(0.103, margin * 1.2);
      if (near.distance <= near.radius + lower + (upper - lower) * smooth(above)) return near;
    }
    const near = tail.closest(p.u, p.v);
    const directReach = fromBody ? Math.min(0.087, margin) : Math.min(0.05, margin * 0.7);
    if (near.at <= 0.075 || near.distance > near.radius + directReach) return null;
    if (!this.cat.unmap(p.u, p.v).zone) return near;
    const outlineNear = this.cat.outline?.near(this.cat, p.u, p.v);
    if (near.at < 0.27 && near.distance < near.radius + 0.002 && outlineNear && outlineNear.distance < 0.018) {
      return near;
    }
    return null;
  }

  private route(p: PointUV): void {
    const fromBody = this.over && this.mode === "stroke" && this.area !== "tail";
    this.edgePointer = null;
    this.edgeMoved = true;
    this.operator = { u: p.u, v: p.v };
    const tail = this.cat.tail;
    const baseX = this.cat.tailBaseX();
    const leftOfBase = p.u < baseX;

    if (leftOfBase && (tail.stroke || this.tailAnchor || this.passedTip)) {
      if (tail.stroke) this.previousInput = this.operator;
      tail.release();
      this.returningToBody = true;
      this.passedTip = false;
    }

    if (this.passedTip) {
      const hit = tail.closest(p.u, p.v);
      if (
        !this.cat.unmap(p.u, p.v).zone &&
        !(tail.releaseAge > 0.18 && hit.at > 0.08 && hit.distance < hit.radius)
      ) {
        this.setOver(false);
        if (this.mode !== "tail-open") this.withdraw();
        return;
      }
      this.passedTip = false;
    }

    if (!tail.stroke && p.u >= baseX + (this.returningToBody ? 0.014 : 0)) {
      const near = this.tailPickup(p, fromBody);
      if (near) {
        tail.grab(p, near, fromBody);
        this.tailAnchor = true;
        this.returningToBody = false;
        if (fromBody) this.previousInput = tail.gripPoint();
      }
    }

    if (tail.stroke) {
      tail.drag(p, this.force ?? 0.6);
      this.area = "tail";
      this.setOver(true);
      this.track(tail.gripPoint());
      return;
    }

    const contact = this.reachBody(p, this.over);
    if (!contact) {
      this.setOver(false);
      this.withdraw();
      return;
    }
    this.area = contact.zone;
    this.edgePointer = contact.snapped ? p : null;
    this.setOver(true);
    this.track(contact);
  }

  private reprojectPointer(): void {
    if (!this.lastPointer || this.keyboard || (!this.down && !this.over) || !this.view) return;
    if (this.activeTool !== "hand") {
      const pos = this.pointerToStageXY(this.lastPointer);
      this.toyPointer = {
        active: true,
        x: pos.x,
        y: pos.y,
        pointerType: this.lastPointer.pointerType,
      };
      return;
    }
    this.route(this.pointerToUV(this.lastPointer));
    if (this.mode === "stroke") this.pad = { ...this.target };
  }

  private applyPointerSnapshot(snap: LastPointerSnapshot): void {
    if (!this.view) return;
    this.down = true;
    this.lastPointer = snap;

    if (this.activeTool !== "hand") {
      const pos = this.pointerToStageXY(snap);
      this.toyPointer = { active: true, x: pos.x, y: pos.y, pointerType: snap.pointerType };
      this.setOver(true);
      return;
    }

    const pVal = snap.pressure ?? 0;
    const sensed =
      pVal > 0 &&
      (snap.pointerType === "pen" || (snap.pointerType === "touch" && Math.abs(pVal - 0.5) > 0.018));
    this.force = sensed ? clamp(pVal) : null;
    this.route(this.pointerToUV(snap));
  }

  private handlePointerImmediate(e: PointerEvent): void {
    this.pendingPointer = null;
    this.applyPointerSnapshot({
      clientX: e.clientX,
      clientY: e.clientY,
      pointerType: e.pointerType,
      pressure: e.pressure,
    });
  }

  private endInteraction(): void {
    this.cat.tail.release();
    this.passedTip = false;
    this.pointer = null;
    this.pendingPointer = null;
    this.toyPointer.active = false;
    this.down = false;
    this.keyboard = false;
    this.lastPointer = null;
    this.edgePointer = null;
    this.setOver(false);
    if (this.activeTool === "hand") this.withdraw();
  }

  private stepMotion(dt: number): void {
    this.age += dt;
    if (this.activeTool !== "hand") {
      this.pressure = follow(this.pressure, 0, dt, 0.06);
      this.altitude = follow(this.altitude, 1, dt, 0.076);
      this.vx = follow(this.vx, 0, dt, 0.057);
      this.vy = follow(this.vy, 0, dt, 0.057);
      this.tuck = follow(this.tuck, 0, dt, 0.089);
      return;
    }

    if (this.edgePointer && !this.edgeMoved && this.over && this.mode === "stroke") {
      const contact = this.reachBody(this.edgePointer, true);
      if (contact) {
        this.target = contact;
        this.area = contact.zone;
        if (!contact.snapped) this.edgePointer = null;
      } else {
        this.edgePointer = null;
        this.setOver(false);
        this.withdraw();
      }
    }
    this.edgeMoved = false;

    if (this.keyboard) {
      this.keyTime += dt;
      if (this.keyboard === "tail" && this.keyTailStart) {
        const f = smooth(clamp(this.keyTime / 2.55));
        const root = this.cat.tail.root;
        const length = this.cat.tail.length + 0.034;
        const tipU = root.x + length * 0.923;
        const tipV = (root.y + length * 0.385) / (935 / 1517);
        this.route({
          u: this.keyTailStart.u + (tipU - this.keyTailStart.u) * f,
          v: this.keyTailStart.v + (tipV - this.keyTailStart.v) * f,
        });
        if (this.keyTime >= 2.68) this.endInteraction();
      } else {
        this.target = {
          u: 0.235 + 0.4 * (0.5 - 0.5 * Math.cos(this.keyTime * 1.7)),
          v: 0.55 + 0.046 * Math.sin(this.keyTime * 1.7),
        };
      }
    }

    if (this.cat.tail.slipped()) {
      this.passedTip = true;
      this.cat.tail.release();
      this.setOver(false);
      if (this.cat.tail.releasePoint) {
        this.pad = { ...this.cat.tail.releasePoint };
        this.target = { ...this.pad };
      }
      this.mode = "tail-open";
      this.age = 0;
    }

    const constrained = this.cat.tail.stroke ? this.cat.tail.gripPoint() : null;
    const inputPoint = constrained ?? (this.keyboard === "back" ? this.target : this.operator);
    let desired = 0;
    let height = 0;
    if (this.mode === "rest") {
      desired = HELD_PRESSURE;
    } else if (this.mode === "stroke") {
      this.pad = constrained ?? { ...this.target };
      desired = this.force === null ? HELD_PRESSURE : 0.86 + 0.13 * this.force;
    } else if (this.mode === "tail-open") {
      height = 0.46;
      if (this.age > 0.155) this.withdraw();
    } else if (this.mode === "withdraw") {
      const t = clamp(this.age / (this.reducedMotion() ? 0.18 : 0.34));
      const f = smooth(t);
      this.pad.u = this.origin.u + 0.026 * f;
      this.pad.v = this.origin.v + (this.retreat - this.origin.v) * f;
      height = this.startHeight + (1 - this.startHeight) * f;
      if (t === 1) this.mode = "away";
    } else {
      height = 1;
    }

    this.pressure = follow(this.pressure, desired, dt, desired > this.pressure ? 0.037 : 0.06);
    this.altitude = follow(this.altitude, height, dt, height > this.altitude ? 0.076 : 0.055);
    const tracking = this.mode === "stroke";
    const moving = Boolean(tracking && this.previousInput && inputPoint);
    const dx =
      moving && inputPoint && this.previousInput
        ? clamp((inputPoint.u - this.previousInput.u) / dt, -1.5, 1.5)
        : 0;
    const dy =
      moving && inputPoint && this.previousInput
        ? clamp((inputPoint.v - this.previousInput.v) / dt, -1.6, 1.6)
        : 0;
    this.previousInput = tracking ? inputPoint : null;
    this.vx = follow(this.vx, dx, dt, 0.057);
    this.vy = follow(this.vy, dy, dt, 0.057);
    const pull = Math.tanh(8.3 * (this.vx * 0.63 + this.vy * 0.616 * 0.86));
    this.tuck = follow(this.tuck, this.mode === "stroke" ? pull : 0, dt, 0.089);
  }

  private poseHands(dt: number): number {
    const view = this.view!;
    const hand = this.hand!;
    const tailHand = this.tailHand!;
    const tail = this.cat.tail;
    const held = Boolean(tail.stroke);
    let grip: TailHand | null = null;
    if (held || this.handChange.held || this.handChange.move) {
      const t = tail.gripPoint();
      grip = tailHand;
      grip.configure(
        view,
        t,
        view.x + t.u * view.w,
        view.y + t.v * view.h,
        tail.amount,
        this.pressure,
        tail.slide,
        dt
      );
    }
    return this.handChange.place(hand, grip, held, dt, view);
  }

  private tailContact(t: TailPoint, load: number): StrokeInput {
    return {
      u: t.ru,
      v: t.rv,
      zone: "tail",
      pressure: load * 0.74,
      dx: this.vx,
      dy: this.vy,
      axisX: t.tx,
      axisY: t.ty,
      length: 0.029,
      width: t.radius * 0.76,
      pads: [],
    };
  }

  private paint(dt: number): boolean {
    const view = this.view;
    const room = this.room;
    const hand = this.hand;
    const tailHand = this.tailHand;
    if (!view || !room || !hand || !tailHand) return false;

    const { width: w, height: h, dpr } = view;
    view.reduced = this.reducedMotion();

    // 1. 更新互动玩具箱（非手掌模式或已有残留浮毛/涟漪粒子）
    const toyOut = this.toybox.step(dt, view, this.cat, this.toyPointer);
    this.cat.stimulus = toyOut.stimulus;
    if (toyOut.bellTrigger > 0) this.purr.playBellChime(toyOut.bellTrigger);

    const isHandTool = this.activeTool === "hand";
    const rest = isHandTool && this.mode === "rest";
    const visible = isHandTool && this.mode !== "away";
    const touching = rest || (isHandTool && this.mode === "stroke");
    const x = view.x + view.w * this.pad.u;
    const y = view.y + view.h * this.pad.v;
    const edgeYaw = 0.45 * smooth(clamp((x / w - 0.75) / 0.19));
    const motionX = Math.tanh(4.6 * this.vx);
    const motionY = Math.tanh(3.9 * this.vy);
    const tail = this.cat.tail;
    const onBody = touching && this.area !== "tail" && !tail.stroke;

    const pose: HandPose = {
      x,
      y,
      pad: this.pad,
      coat: onBody ? this.cat : null,
      dt,
      pressure: this.pressure,
      load: this.cat.state.load,
      lift: this.cat.state.lift,
      depth: onBody ? this.cat.tip.depth : 0,
      altitude: this.altitude,
      rest,
      tuck: this.tuck,
      angle: edgeYaw + 0.17 * motionX - 0.058 * motionY,
      motionX,
      motionY,
    };

    let input: StrokeInput | null = toyOut.strokeInput;
    let blend = 0;

    if (visible) {
      hand.configure(view, pose);
      if (tail.stroke) {
        input = this.tailContact(tail.point(tail.at), this.pressure);
      } else {
        let pads: ScreenPad[] | null = null;
        if (onBody) {
          pads = hand.contacts();
          if (view.upperNeckExtra) {
            const drop = this.cat.upperPadDrop(view, this.pad, pads);
            if (drop > 0) {
              hand.py += drop;
              for (const finger of pads) finger.y += drop;
            }
          }
        }
        const opening = this.handChange.held || Boolean(this.handChange.move);
        blend = this.poseHands(dt);
        if (pads) {
          input = this.cat.contact(
            view,
            opening ? hand.contacts() : pads,
            this.pressure * (1 - this.altitude),
            this.vx,
            this.vy,
            this.pad.u
          );
        }
        if (!input && onBody && opening && this.returningToBody && tail.releasePoint) {
          const q = tailHand.q;
          tailHand.point(tailHand.layout.cx, tailHand.layout.cy, q);
          const tuft = tail.closest((q[0] - view.x) / view.w, (q[1] - view.y) / view.h);
          const support =
            1 - smooth(clamp(((tuft.distance - tuft.feltRadius) * view.w) / (0.035 * view.handWidth)));
          if (support > 0) input = this.tailContact(tuft, this.pressure * support);
        }
      }
    } else if (this.handChange.view) {
      this.handChange.reset();
    }

    this.cat.draw(view, input, dt);
    if (visible && tail.stroke) blend = this.poseHands(dt);
    if (tail.amount < 0.002 && !tail.stroke) {
      this.tailAnchor = false;
      this.returningToBody = false;
    }

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.drawImage(room, view.roomX, view.roomY, view.roomW, view.roomH);

    const catCanvas = this.cat.outputCanvas;
    // 移动端隔帧刷新低分辨率猫影（彻底零 ctx.filter，省去 50% GPU→2D 阴影合成开销）
    this.frameCounter++;
    const needShadowRefresh =
      !this.shadowReady ||
      !this.mobileMode ||
      this.frameCounter % 2 === 0 ||
      Boolean(tail.stroke);
    if (needShadowRefresh) {
      const sw = this.shadow.width;
      const sh = this.shadow.height;
      this.shadowCtx.clearRect(0, 0, sw, sh);
      this.shadowCtx.imageSmoothingEnabled = true;
      this.shadowCtx.drawImage(catCanvas, 0, 0, sw, sh);
      this.shadowCtx.globalCompositeOperation = "source-in";
      this.shadowCtx.fillStyle = "#382316";
      this.shadowCtx.fillRect(0, 0, sw, sh);
      this.shadowCtx.globalCompositeOperation = "source-over";
      this.shadowReady = true;
    }

    this.ctx.globalAlpha = 0.29;
    this.ctx.drawImage(this.shadow, view.w * 0.0018, view.h * 0.007, w, h);
    this.ctx.globalAlpha = 1;
    this.ctx.drawImage(catCanvas, 0, 0, w, h);

    if (visible) {
      const drawGrip = (context: CanvasRenderingContext2D): void => {
        this.posedHand.draw(context, view, (g) => tailHand.drawSkin(g), 0);
      };
      if (blend > 0 && blend < 1) {
        if (
          this.blendLayer.width !== this.el.scene.width ||
          this.blendLayer.height !== this.el.scene.height
        ) {
          this.blendLayer.width = this.el.scene.width;
          this.blendLayer.height = this.el.scene.height;
        }
        this.blendCtx.setTransform(1, 0, 0, 1, 0, 0);
        this.blendCtx.drawImage(this.el.scene, 0, 0);
        this.blendCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawGrip(this.blendCtx);
      }
      if (blend < 1) {
        // 仅在抓尾切换变形阶段使用 HandLayer；竖屏常规撸猫直接走 hand.draw 保留单指接触紧影并省去整屏离屏拷贝
        if (hand.transition) {
          this.posedHand.draw(this.ctx, view, (g) => hand.drawSkin(g), this.altitude);
        } else {
          hand.draw(this.ctx);
        }
      }
      if (blend === 1) {
        drawGrip(this.ctx);
      } else if (blend > 0) {
        this.ctx.save();
        this.ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.ctx.globalAlpha = blend;
        this.ctx.drawImage(this.blendLayer, 0, 0);
        this.ctx.restore();
      }
    }

    if (onBody && input && input.zone !== "tail" && blend === 0 && catHasLongFur(this.cat)) {
      this.furContact.draw(this.ctx, view, catCanvas, this.cat, hand, input, this.altitude);
    }

    // 羽毛棒与梳毛刷受月光环境光影响；激光红点自发光则在月光之后叠加更通透
    if (this.activeTool !== "laser") {
      this.toybox.draw(this.ctx, view, this.moonlit);
    }
    if (this.moonlit) drawMoonlight(this.ctx, view);
    if (this.activeTool === "laser") {
      this.toybox.draw(this.ctx, view, this.moonlit);
    }

    this.purr.update(Math.max(input?.pressure ?? 0, toyOut.purrBoost));
    return toyOut.animating;
  }

  private frame(ms: number): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame((nextMs) => this.frame(nextMs));
    if (!this.ready || !this.view || document.hidden) {
      this.last = 0;
      return;
    }

    // 在每帧渲染前统一结算合并后的最新 pointermove，杜绝 120Hz 触摸堆积
    const hadPending = Boolean(this.pendingPointer);
    if (this.pendingPointer) {
      const snap = this.pendingPointer;
      this.pendingPointer = null;
      this.applyPointerSnapshot(snap);
    }

    const elapsed = ms - this.last;
    const isIdle =
      !hadPending &&
      !this.toyPointer.active &&
      !this.toyAnimating &&
      (this.mode === "rest" || this.mode === "away") &&
      !this.cat.tailMoving(elapsed / 1000) &&
      this.cat.stimulus.attention < 0.02;

    if (this.last && elapsed < 32 && isIdle) return;

    const dt = this.last ? clamp(elapsed / 1000, 0.001, 0.075) : 1 / 60;
    this.last = ms;

    // 移动端渐进帧率守护：优先维持 1.85× Retina 锐度，仅在持续掉帧时平滑回落 1.85 → 1.5 → 1.25
    if (this.mobileMode && !isIdle && elapsed > 0 && elapsed < 120) {
      this.avgFrameMs = this.avgFrameMs * 0.92 + elapsed * 0.08;
      if (this.avgFrameMs > 25 && this.mobileDprCap > 1.52) {
        this.mobileDprCap = 1.5;
        this.avgFrameMs = 18;
        this.layout();
      } else if (this.avgFrameMs > 28 && this.mobileDprCap > 1.27) {
        this.mobileDprCap = 1.25;
        this.avgFrameMs = 18;
        this.layout();
      }
    }

    this.stepMotion(dt);
    this.toyAnimating = this.paint(dt);
  }

  private syncFull(): void {
    const { viewer, expandButton } = this.el;
    const landscape = viewer.classList.contains("landscape");
    const on =
      landscape ||
      document.fullscreenElement === viewer ||
      viewer.classList.contains("is-full");
    const mobile = landscape || (!on && this.touchDisplayQuery.matches);
    const label = mobile
      ? on
        ? "横画面を終了"
        : "横画面にする"
      : on
        ? "全画面を終了"
        : "全画面にする";
    expandButton.setAttribute("aria-pressed", String(on));
    expandButton.setAttribute("aria-label", label);
    const useEl = expandButton.querySelector("use");
    if (useEl) useEl.setAttribute("href", on ? "#exit" : mobile ? "#rotate" : "#full");
    document.documentElement.classList.toggle("is-full-page", on);
    this.layout();
  }

  private leaveLandscape(): void {
    this.el.viewer.classList.remove("landscape");
    if (this.mobileNative) {
      this.mobileNative = false;
      try {
        screen.orientation?.unlock();
      } catch {
        // 忽略方向解锁异常
      }
    }
    this.syncFull();
  }

  /** 完整回收动画帧、Observer、DOM 事件监听、WebGL 上下文监听与 AudioContext。 */
  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.ac.abort();
    this.proportions.persist();
    this.cat.destroy();
    this.purr.destroy();
    document.documentElement.classList.remove("is-full-page");
  }
}

function catHasLongFur(cat: OverheadCat): boolean {
  return cat.longCoat;
}
