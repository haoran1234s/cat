/**
 * 前端轻量访客统计与交互足迹上报器：
 * - 零外部依赖、完全异步非阻塞、异常静默兜底，确保绝不影响 60fps 撸猫动画；
 * - 首屏挂载后上报访问并回填实时 UV / PV；
 * - 读取专属分享参数 `?from=` 后自动清理地址栏参数，保持链接简洁；
 * - 仅在访客实际切换猫咪或玩具后，通过防抖与 pagehide sendBeacon 低频同步互动足迹。
 */

import type { CatId } from "../data/cats";
import type { ToyId } from "./types";

const STATS_ENDPOINT = (
  process.env.NEXT_PUBLIC_STATS_ENDPOINT || "https://cat-stats.horizondream.me"
).replace(/\/+$/, "");

const CLIENT_ID_KEY = "pet-the-cat-cid";

export interface VisitStats {
  pv: number;
  uv: number;
  todayPv: number;
  todayUv: number;
}

interface VisitResponse extends VisitStats {
  visitorId?: string;
  preview?: boolean;
}

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,48}$/.test(existing)) return existing;
    let next = "";
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      next = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    } else if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(10);
      crypto.getRandomValues(bytes);
      next = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    if (next) {
      localStorage.setItem(CLIENT_ID_KEY, next);
      return next;
    }
  } catch {
    // 无痕模式或禁用存储时静默降级
  }
  return "";
}

function readAndCleanFromTag(): string {
  try {
    const url = new URL(location.href);
    const raw = url.searchParams.get("from") ?? url.searchParams.get("ref") ?? "";
    const cleaned = raw.trim().slice(0, 32);
    if (url.searchParams.has("from")) {
      url.searchParams.delete("from");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return cleaned;
  } catch {
    return "";
  }
}

/** 管理当前页面会话的 UV/PV 拉取与猫/玩具互动记录同步。 */
export class CatAnalyticsTracker {
  private readonly ac = new AbortController();
  private readonly onStats: (stats: VisitStats) => void;
  private readonly cats = new Set<CatId>();
  private readonly toys = new Set<ToyId>();
  private visitorId = "";
  private dirty = false;
  private flushTimer: number | null = null;
  private disposed = false;

  constructor(onStats: (stats: VisitStats) => void) {
    this.onStats = onStats;

    const signal = this.ac.signal;
    const onHide = (): void => {
      if (document.visibilityState === "hidden") this.flush(true);
    };
    document.addEventListener("visibilitychange", onHide, { signal });
    window.addEventListener("pagehide", () => this.flush(true), { signal });

    void this.reportVisit();
  }

  /** 记录访客切换/撸过的猫咪品种。 */
  recordCat(catId: CatId): void {
    if (this.disposed || this.cats.has(catId)) return;
    this.cats.add(catId);
    if (this.cats.size > 1 || catId !== "kuro") {
      this.scheduleFlush();
    }
  }

  /** 记录访客体验过的互动玩具。 */
  recordToy(toy: ToyId): void {
    if (this.disposed || this.toys.has(toy)) return;
    this.toys.add(toy);
    if (this.toys.size > 1 || toy !== "hand") {
      this.scheduleFlush();
    }
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (!this.visitorId) return;
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      this.flush(false);
    }, 5000);
  }

  private async reportVisit(): Promise<void> {
    const clientId = getOrCreateClientId();
    const from = readAndCleanFromTag();
    const referrer = typeof document !== "undefined" ? document.referrer || "" : "";

    const timeoutId = window.setTimeout(() => this.ac.abort(), 6500);
    try {
      const response = await fetch(`${STATS_ENDPOINT}/api/visit`, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, from, referrer }),
        signal: this.ac.signal,
      });
      if (!response.ok || this.disposed) return;
      const data = (await response.json()) as Partial<VisitResponse>;
      if (typeof data.uv === "number" && typeof data.pv === "number") {
        this.onStats({
          pv: data.pv,
          uv: data.uv,
          todayPv: typeof data.todayPv === "number" ? data.todayPv : 0,
          todayUv: typeof data.todayUv === "number" ? data.todayUv : 0,
        });
      }
      if (typeof data.visitorId === "string" && data.visitorId) {
        this.visitorId = data.visitorId;
        if (this.dirty) this.scheduleFlush();
      }
    } catch {
      // 网络受限或被屏蔽时静默降级，不打扰主交互体验
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  private flush(useBeacon: boolean): void {
    if (this.disposed || !this.dirty || !this.visitorId) return;
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.dirty = false;
    const payload = JSON.stringify({
      visitorId: this.visitorId,
      cats: Array.from(this.cats),
      toys: Array.from(this.toys),
    });
    const endpoint = `${STATS_ENDPOINT}/api/interact`;

    try {
      if (useBeacon && typeof navigator.sendBeacon === "function") {
        const blob = new Blob([payload], { type: "application/json" });
        navigator.sendBeacon(endpoint, blob);
        return;
      }
      void fetch(endpoint, {
        method: "POST",
        mode: "cors",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: payload,
      }).catch(() => {});
    } catch {
      // 静默忽略发送异常
    }
  }

  /** 卸载时清理定时器、事件监听与未完成请求。 */
  destroy(): void {
    this.flush(true);
    this.disposed = true;
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.ac.abort();
  }
}
