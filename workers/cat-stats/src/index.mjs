/**
 * 猫抚摸模拟器访客统计 Worker（Cloudflare Workers + KV）：
 * - POST /api/visit：记录真实访问并返回全站 UV/PV、今日 UV/PV 与匿名访客 ID（本地开发预览只读不污染统计）
 * - POST /api/interact：会话结束或防抖后追加访客撸过的猫与玩过的玩具
 * - GET  /api/stats：只读公开 UV/PV 汇总（零 KV 写入）
 * - GET  /api/admin/visitors：需 ADMIN_TOKEN 常量时间校验的完整访客足迹明细 API
 * - GET  /dashboard 或 /：内置暖色系响应式私密访客看板（支持一键生成 ?from= 专属分享链接）
 */

const STORE_KEY = "stats:v1";
const MAX_BODY_BYTES = 4096;
const MAX_VISITORS = 200;
const MAX_SEEN_IDS = 5000;
const MAX_DAILY_DAYS = 30;

const ALLOWED_PROD_ORIGINS = new Set([
  "https://portfolio.horizondream.me",
  "https://haoran1234s.github.io",
]);

const VALID_CATS = new Set([
  "kuro",
  "mugi",
  "mike",
  "shiro",
  "saba",
  "hachiware",
  "sabi",
  "gray",
  "kiji",
  "siam",
  "ragdoll",
  "siberian",
  "norwegian",
  "sphynx",
]);

const VALID_TOYS = new Set(["hand", "laser", "feather", "brush"]);

const BOT_UA_RE =
  /Googlebot|Bingbot|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|Bytespider|facebookexternalhit|Twitterbot|LinkedInBot|WhatsApp|TelegramBot|Applebot|AhrefsBot|SemrushBot|MJ12bot|curl\/|Wget\/|python-requests|Go-http-client|UptimeRobot/i;

function isLocalOrigin(origin) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

function resolveCorsOrigin(origin) {
  if (!origin) return null;
  if (ALLOWED_PROD_ORIGINS.has(origin) || isLocalOrigin(origin)) return origin;
  return null;
}

function corsHeaders(origin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
  const allowed = resolveCorsOrigin(origin);
  if (allowed) {
    headers["Access-Control-Allow-Origin"] = allowed;
  }
  return headers;
}

function jsonResponse(data, status = 200, origin = null, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
      ...extraHeaders,
    },
  });
}

/** 返回东八区（北京时间）YYYY-MM-DD 日期字符串。 */
function todayBeijing(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/** 使用 SHA-256 + timingSafeEqual 做常量时间口令验证，避免长度/时序侧信道。 */
async function verifyAdminToken(provided, expected) {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** 基于 IP + UA + 客户端随机标识与服务端盐生成匿名访客哈希（前 12 位 hex）。 */
async function hashVisitor(ip, ua, clientId, salt) {
  const payload = `${ip}|${ua.slice(0, 160)}|${clientId}|${salt || "cat-stats-salt"}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 6; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** 脱敏展示 IP，仅保留网段前缀便于站长辨别来源且不留存完整个人 IP。 */
function maskIp(ip) {
  if (!ip) return "";
  if (ip.includes(":")) {
    const parts = ip.split(":").filter(Boolean);
    return parts.slice(0, 2).join(":") + ":*";
  }
  const parts = ip.split(".");
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  return ip.slice(0, 8) + "*";
}

function parseDevice(ua) {
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/HarmonyOS|OpenHarmony/i.test(ua)) return "鸿蒙手机";
  if (/Android/i.test(ua)) return "Android";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "其他设备";
}

function parseBrowser(ua) {
  if (/MicroMessenger/i.test(ua)) return "微信";
  if (/QQ\//i.test(ua)) return "QQ";
  if (/xhsdiscover|XiaoHongShu/i.test(ua)) return "小红书";
  if (/Weibo/i.test(ua)) return "微博";
  if (/aweme|BytedanceWebview|TikTok/i.test(ua)) return "抖音";
  if (/EdgA?|EdgiOS/i.test(ua)) return "Edge";
  if (/Firefox|FxiOS/i.test(ua)) return "Firefox";
  if (/CriOS|Chrome/i.test(ua)) return "Chrome";
  if (/Safari/i.test(ua)) return "Safari";
  return "浏览器";
}

function cleanShortText(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, maxLen);
}

function cleanReferrer(ref) {
  const raw = cleanShortText(ref, 240);
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.hostname === "portfolio.horizondream.me" && u.pathname.startsWith("/cat")) {
      return "";
    }
    return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 100);
  } catch {
    return raw.slice(0, 100);
  }
}

function filterAllowlist(arr, allowSet, limit) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    if (typeof item === "string" && allowSet.has(item) && !out.includes(item)) {
      out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function readBoundedJson(request) {
  const lenHeader = request.headers.get("content-length");
  if (lenHeader && Number(lenHeader) > MAX_BODY_BYTES) {
    return null;
  }
  const text = await request.text();
  if (!text || text.length > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function emptyStore(dateKey) {
  return {
    pv: 0,
    uv: 0,
    daily: {},
    seenIds: [],
    todayDate: dateKey,
    todayIds: [],
    visitors: [],
  };
}

async function loadStore(kv, dateKey) {
  const raw = await kv.get(STORE_KEY, "json");
  if (!raw || typeof raw !== "object") return emptyStore(dateKey);
  const store = {
    pv: Number(raw.pv) || 0,
    uv: Number(raw.uv) || 0,
    daily: raw.daily && typeof raw.daily === "object" ? raw.daily : {},
    seenIds: Array.isArray(raw.seenIds) ? raw.seenIds : [],
    todayDate: typeof raw.todayDate === "string" ? raw.todayDate : dateKey,
    todayIds: Array.isArray(raw.todayIds) ? raw.todayIds : [],
    visitors: Array.isArray(raw.visitors) ? raw.visitors : [],
  };
  if (store.todayDate !== dateKey) {
    store.todayDate = dateKey;
    store.todayIds = [];
  }
  return store;
}

function pruneDaily(daily) {
  const keys = Object.keys(daily).sort();
  if (keys.length <= MAX_DAILY_DAYS) return daily;
  const trimmed = {};
  for (const k of keys.slice(-MAX_DAILY_DAYS)) {
    trimmed[k] = daily[k];
  }
  return trimmed;
}

function summaryPayload(store, dateKey, extra = {}) {
  const today = store.daily[dateKey] || { pv: 0, uv: 0 };
  return {
    pv: store.pv,
    uv: store.uv,
    todayPv: today.pv || 0,
    todayUv: today.uv || 0,
    ...extra,
  };
}

function renderDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>猫抚摸模拟器 · 访客足迹看板</title>
<style>
  :root {
    --bg: #fbf5ec;
    --card: #fffdf9;
    --ink: #2c2118;
    --muted: #7c6957;
    --edge: #e5d8c6;
    --accent: #b8763e;
    --accent-soft: #f4e6d4;
    --tag-bg: #2c2118;
    --tag-ink: #fbf5ec;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.5;
  }
  .wrap { max-width: 1020px; margin: 0 auto; padding: 20px 16px 48px; }
  header {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; margin-bottom: 18px;
  }
  h1 { font-size: 20px; margin: 0; display: flex; align-items: center; gap: 8px; }
  .sub { font-size: 13px; color: var(--muted); }
  .btn {
    border: 1px solid var(--edge); background: var(--card); color: var(--ink);
    border-radius: 10px; padding: 7px 14px; font-size: 13px; cursor: pointer;
    transition: background .15s, border-color .15s;
  }
  .btn:hover { background: var(--accent-soft); border-color: var(--accent); }
  .btn.primary { background: var(--ink); color: var(--bg); border-color: var(--ink); }
  .btn.primary:hover { background: #443325; }
  .auth-box {
    max-width: 400px; margin: 72px auto; padding: 28px 24px;
    background: var(--card); border: 1px solid var(--edge); border-radius: 18px;
    box-shadow: 0 8px 30px rgba(44,33,24,.06);
  }
  .auth-box h2 { margin: 0 0 8px; font-size: 18px; }
  .auth-box p { margin: 0 0 16px; font-size: 13px; color: var(--muted); }
  .input-row { display: flex; gap: 8px; }
  input[type="password"], input[type="text"] {
    flex: 1; min-width: 0; padding: 9px 12px; border: 1px solid var(--edge);
    border-radius: 10px; background: var(--bg); color: var(--ink); font-size: 14px;
  }
  input:focus { outline: 2px solid var(--accent); border-color: transparent; }
  .err { color: #b83a2d; font-size: 13px; margin-top: 10px; min-height: 18px; }
  .kpis {
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px;
  }
  .kpi {
    background: var(--card); border: 1px solid var(--edge); border-radius: 14px; padding: 14px 16px;
  }
  .kpi .label { font-size: 12px; color: var(--muted); }
  .kpi .val { font-size: 28px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 2px; }
  .panel {
    background: var(--card); border: 1px solid var(--edge); border-radius: 16px;
    padding: 16px; margin-bottom: 16px;
  }
  .panel-title { font-size: 14px; font-weight: 600; margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
  .chart {
    display: grid; grid-template-columns: repeat(14, minmax(0, 1fr)); gap: 6px;
    align-items: end; height: 112px; padding-top: 10px;
  }
  .bar-col { display: flex; flex-direction: column; align-items: center; gap: 4px; height: 100%; justify-content: flex-end; }
  .bars { display: flex; align-items: flex-end; gap: 2px; width: 100%; justify-content: center; flex: 1; }
  .bar { width: 42%; max-width: 14px; border-radius: 4px 4px 1px 1px; min-height: 3px; }
  .bar.pv { background: #e1c7aa; }
  .bar.uv { background: var(--accent); }
  .bar-day { font-size: 10px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .share-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .share-out {
    flex: 1 1 260px; font-family: ui-monospace, monospace; font-size: 12px;
    padding: 9px 12px; border-radius: 10px; background: var(--bg); border: 1px solid var(--edge);
    overflow-x: auto; white-space: nowrap;
  }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .list { display: flex; flex-direction: column; gap: 10px; }
  .item {
    border: 1px solid var(--edge); border-radius: 12px; padding: 12px 14px;
    background: #fffefb; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px;
  }
  .item-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .badge {
    display: inline-flex; align-items: center; font-size: 12px; padding: 2px 8px;
    border-radius: 999px; background: var(--accent-soft); color: #6e4119; font-weight: 500;
  }
  .badge.from { background: var(--tag-bg); color: var(--tag-ink); }
  .badge.cat { background: #f2ece3; color: #544233; font-size: 11px; }
  .meta { font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px 12px; }
  .time { font-size: 12px; color: var(--muted); text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .empty { text-align: center; color: var(--muted); padding: 28px 0; font-size: 13px; }
  @media (max-width: 640px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .item { grid-template-columns: minmax(0, 1fr); }
    .time { text-align: left; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div id="auth" class="auth-box">
    <h2>访客足迹私密看板</h2>
    <p>输入管理员口令查看猫抚摸模拟器实时 UV/PV 与访客明细。</p>
    <form id="login-form" class="input-row">
      <input id="token-input" type="password" placeholder="请输入访问口令" autocomplete="current-password" required />
      <button class="btn primary" type="submit">进入</button>
    </form>
    <div id="auth-err" class="err"></div>
  </div>

  <div id="app" hidden>
    <header>
      <div>
        <h1>猫抚摸模拟器 · 访客足迹</h1>
        <div class="sub" id="updated-at">正在加载...</div>
      </div>
      <div style="display:flex;gap:8px;">
        <a class="btn" href="https://portfolio.horizondream.me/cat/" target="_blank" rel="noopener">打开撸猫站</a>
        <button id="refresh-btn" class="btn primary" type="button">刷新数据</button>
        <button id="logout-btn" class="btn" type="button">退出</button>
      </div>
    </header>

    <section class="kpis">
      <div class="kpi"><div class="label">总独立访客 (UV)</div><div class="val" id="k-uv">-</div></div>
      <div class="kpi"><div class="label">总浏览量 (PV)</div><div class="val" id="k-pv">-</div></div>
      <div class="kpi"><div class="label">今日访客 (UV)</div><div class="val" id="k-tuv">-</div></div>
      <div class="kpi"><div class="label">今日浏览 (PV)</div><div class="val" id="k-tpv">-</div></div>
    </section>

    <section class="panel">
      <div class="panel-title">
        <span>近 14 天趋势（深色 UV / 浅色 PV）</span>
      </div>
      <div id="chart" class="chart"></div>
    </section>

    <section class="panel">
      <div class="panel-title"><span>生成专属分享链接（一眼看出谁来看过）</span></div>
      <div class="share-row">
        <input id="from-name" type="text" maxlength="24" placeholder="输入对方昵称或渠道，如：小明 / 朋友圈" style="max-width:240px;" />
        <div id="share-url" class="share-out">https://portfolio.horizondream.me/cat/</div>
        <button id="copy-btn" class="btn primary" type="button">复制链接</button>
      </div>
    </section>

    <section class="panel">
      <div class="panel-title">
        <span>最近访客明细（<span id="v-count">0</span>）</span>
        <div class="filters">
          <input id="search-input" type="text" placeholder="按标记/城市/设备筛选..." style="width:190px;padding:6px 10px;font-size:12px;" />
          <label style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input id="only-from" type="checkbox" /> 仅看带标记
          </label>
        </div>
      </div>
      <div id="visitor-list" class="list"></div>
    </section>
  </div>
</div>
<script>
const CAT_CN = {
  kuro: "黑猫", mugi: "橘猫", mike: "三花", shiro: "白猫", saba: "银虎斑",
  hachiware: "奶牛猫", sabi: "玳瑁", gray: "蓝猫", kiji: "狸花", siam: "暹罗",
  ragdoll: "布偶", siberian: "西伯利亚", norwegian: "挪威森林", sphynx: "无毛猫"
};
const TOY_CN = { hand: "手掌", laser: "激光", feather: "逗猫棒", brush: "木梳" };
const COUNTRY_CN = {
  CN: "中国", HK: "中国香港", TW: "中国台湾", MO: "中国澳门",
  US: "美国", JP: "日本", SG: "新加坡", GB: "英国", DE: "德国", CA: "加拿大", AU: "澳大利亚", KR: "韩国"
};
const STORAGE_KEY = "cat_stats_admin_token";
let cachedData = null;

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}
function fmtTime(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
    }).format(new Date(iso));
  } catch { return iso; }
}
function locLabel(v) {
  const c = COUNTRY_CN[v.country] || v.country || "未知地区";
  const parts = [c];
  if (v.region && v.region !== v.city) parts.push(v.region);
  if (v.city) parts.push(v.city);
  return parts.join(" · ");
}

function updateShareUrl() {
  const raw = document.getElementById("from-name").value.trim();
  const base = "https://portfolio.horizondream.me/cat/";
  document.getElementById("share-url").textContent = raw ? base + "?from=" + encodeURIComponent(raw) : base;
}

function renderChart(daily) {
  const chart = document.getElementById("chart");
  const days = [];
  const now = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getTime() + 8 * 3600 * 1000 - i * 86400 * 1000);
    const key = d.toISOString().slice(0, 10);
    const row = (daily && daily[key]) || { pv: 0, uv: 0 };
    days.push({ label: key.slice(5), pv: row.pv || 0, uv: row.uv || 0 });
  }
  const maxVal = Math.max(1, ...days.map(d => Math.max(d.pv, d.uv)));
  chart.innerHTML = days.map(d => {
    const pvH = Math.max(3, Math.round((d.pv / maxVal) * 84));
    const uvH = Math.max(3, Math.round((d.uv / maxVal) * 84));
    return '<div class="bar-col" title="' + d.label + ' UV ' + d.uv + ' / PV ' + d.pv + '">' +
      '<div class="bars">' +
        '<div class="bar uv" style="height:' + uvH + 'px"></div>' +
        '<div class="bar pv" style="height:' + pvH + 'px"></div>' +
      '</div><div class="bar-day">' + d.label.slice(3) + '</div></div>';
  }).join("");
}

function renderVisitors() {
  if (!cachedData) return;
  const kw = document.getElementById("search-input").value.trim().toLowerCase();
  const onlyFrom = document.getElementById("only-from").checked;
  const rows = (cachedData.visitors || []).filter(v => {
    if (onlyFrom && !v.from) return false;
    if (!kw) return true;
    const text = [v.from, locLabel(v), v.device, v.browser, v.referrer, v.ipMask, ...(v.cats || []).map(c => CAT_CN[c] || c)].join(" ").toLowerCase();
    return text.includes(kw);
  });
  document.getElementById("v-count").textContent = String(rows.length);
  const el = document.getElementById("visitor-list");
  if (!rows.length) {
    el.innerHTML = '<div class="empty">暂无匹配的访客记录</div>';
    return;
  }
  el.innerHTML = rows.map(v => {
    const fromBadge = v.from ? '<span class="badge from">来自：' + esc(v.from) + '</span>' : '';
    const locBadge = '<span class="badge">' + esc(locLabel(v)) + '</span>';
    const devBadge = '<span class="badge cat">' + esc(v.device) + ' · ' + esc(v.browser) + '</span>';
    const visitsBadge = '<span class="badge cat">来访 ' + (v.visits || 1) + ' 次</span>';
    const catsHtml = (v.cats && v.cats.length)
      ? '<span>撸过：' + v.cats.map(c => esc(CAT_CN[c] || c)).join("、") + '</span>' : '';
    const toysHtml = (v.toys && v.toys.length)
      ? '<span>玩具：' + v.toys.map(t => esc(TOY_CN[t] || t)).join("、") + '</span>' : '';
    const refHtml = v.referrer ? '<span>来源：' + esc(v.referrer) + '</span>' : '<span>直接访问</span>';
    const ipHtml = v.ipMask ? '<span>IP ' + esc(v.ipMask) + '</span>' : '';
    return '<div class="item"><div>' +
      '<div class="item-top">' + fromBadge + locBadge + devBadge + visitsBadge + '</div>' +
      '<div class="meta" style="margin-top:6px;">' + catsHtml + toysHtml + refHtml + ipHtml + '</div>' +
      '</div><div class="time">最近 ' + esc(fmtTime(v.lastSeen)) + '<br/>首次 ' + esc(fmtTime(v.firstSeen)) + '</div></div>';
  }).join("");
}

async function loadDashboard(token) {
  const res = await fetch("/api/admin/visitors", {
    headers: { Authorization: "Bearer " + token }
  });
  if (res.status === 401) throw new Error("口令不正确");
  if (!res.ok) throw new Error("加载失败（" + res.status + "）");
  const data = await res.json();
  cachedData = data;
  sessionStorage.setItem(STORAGE_KEY, token);
  document.getElementById("auth").hidden = true;
  document.getElementById("app").hidden = false;
  document.getElementById("k-uv").textContent = String(data.uv);
  document.getElementById("k-pv").textContent = String(data.pv);
  document.getElementById("k-tuv").textContent = String(data.todayUv);
  document.getElementById("k-tpv").textContent = String(data.todayPv);
  document.getElementById("updated-at").textContent = "更新于 " + fmtTime(new Date().toISOString()) + "（北京时间）";
  renderChart(data.daily);
  renderVisitors();
}

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("auth-err");
  errEl.textContent = "";
  const token = document.getElementById("token-input").value.trim();
  try {
    await loadDashboard(token);
  } catch (err) {
    errEl.textContent = err.message || "登录失败";
  }
});

document.getElementById("refresh-btn").addEventListener("click", () => {
  const token = sessionStorage.getItem(STORAGE_KEY);
  if (token) loadDashboard(token).catch(() => {});
});
document.getElementById("logout-btn").addEventListener("click", () => {
  sessionStorage.removeItem(STORAGE_KEY);
  location.reload();
});
document.getElementById("from-name").addEventListener("input", updateShareUrl);
document.getElementById("search-input").addEventListener("input", renderVisitors);
document.getElementById("only-from").addEventListener("change", renderVisitors);
document.getElementById("copy-btn").addEventListener("click", async () => {
  const txt = document.getElementById("share-url").textContent;
  try {
    await navigator.clipboard.writeText(txt);
    const btn = document.getElementById("copy-btn");
    btn.textContent = "已复制";
    setTimeout(() => { btn.textContent = "复制链接"; }, 1400);
  } catch {}
});

(async () => {
  const params = new URLSearchParams(location.search);
  const urlKey = params.get("key");
  if (urlKey) {
    params.delete("key");
    const clean = location.pathname + (params.toString() ? "?" + params.toString() : "");
    history.replaceState(null, "", clean);
  }
  const saved = urlKey || sessionStorage.getItem(STORAGE_KEY);
  if (saved) {
    try { await loadDashboard(saved); } catch { sessionStorage.removeItem(STORAGE_KEY); }
  }
})();
</script>
</body>
</html>`;
}

const worker = {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    try {
      const dateKey = todayBeijing();

      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
        return new Response(renderDashboardHtml(), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        });
      }

      if (request.method === "GET" && url.pathname === "/api/stats") {
        const store = await loadStore(env.STATS_KV, dateKey);
        return jsonResponse(summaryPayload(store, dateKey), 200, origin, {
          "Cache-Control": "public, max-age=15",
        });
      }

      if (request.method === "POST" && url.pathname === "/api/visit") {
        const body = (await readBoundedJson(request)) || {};
        const ua = request.headers.get("User-Agent") || "";
        const store = await loadStore(env.STATS_KV, dateKey);

        // 本地开发预览或爬虫请求仅返回当前数值，不污染真实线上统计
        const isProdOrigin = origin ? ALLOWED_PROD_ORIGINS.has(origin) : false;
        const isBot = BOT_UA_RE.test(ua);
        if (!isProdOrigin || isBot) {
          return jsonResponse(
            summaryPayload(store, dateKey, { visitorId: "", preview: true }),
            200,
            origin,
            { "Cache-Control": "no-store" }
          );
        }

        const ip = request.headers.get("CF-Connecting-IP") || "";
        const clientId = cleanShortText(body.clientId, 48);
        const fromTag = cleanShortText(body.from, 32);
        const ref = cleanReferrer(body.referrer);
        const visitorId = await hashVisitor(ip, ua, clientId, env.ADMIN_TOKEN);

        const isNewEver = !store.seenIds.includes(visitorId);
        const isNewToday = !store.todayIds.includes(visitorId);

        store.pv += 1;
        if (isNewEver) {
          store.uv += 1;
          store.seenIds.push(visitorId);
          if (store.seenIds.length > MAX_SEEN_IDS) {
            store.seenIds = store.seenIds.slice(-MAX_SEEN_IDS);
          }
        }

        const dayRow = store.daily[dateKey] || { pv: 0, uv: 0 };
        dayRow.pv += 1;
        if (isNewToday) {
          dayRow.uv += 1;
          store.todayIds.push(visitorId);
        }
        store.daily[dateKey] = dayRow;
        store.daily = pruneDaily(store.daily);

        const cf = request.cf || {};
        const nowIso = new Date().toISOString();
        const existingIdx = store.visitors.findIndex((item) => item.id === visitorId);
        const prev = existingIdx >= 0 ? store.visitors[existingIdx] : null;

        const record = {
          id: visitorId,
          firstSeen: prev ? prev.firstSeen : nowIso,
          lastSeen: nowIso,
          visits: (prev ? prev.visits : 0) + 1,
          from: fromTag || (prev ? prev.from : ""),
          city: typeof cf.city === "string" ? cf.city : prev?.city || "",
          region: typeof cf.region === "string" ? cf.region : prev?.region || "",
          country: typeof cf.country === "string" ? cf.country : prev?.country || "",
          device: parseDevice(ua),
          browser: parseBrowser(ua),
          referrer: ref || prev?.referrer || "",
          cats: Array.isArray(prev?.cats) ? prev.cats : ["kuro"],
          toys: Array.isArray(prev?.toys) ? prev.toys : ["hand"],
          ipMask: maskIp(ip),
        };

        if (existingIdx >= 0) {
          store.visitors.splice(existingIdx, 1);
        }
        store.visitors.unshift(record);
        if (store.visitors.length > MAX_VISITORS) {
          store.visitors = store.visitors.slice(0, MAX_VISITORS);
        }

        await env.STATS_KV.put(STORE_KEY, JSON.stringify(store));
        console.log(
          JSON.stringify({
            event: "visit",
            visitorId,
            from: record.from || null,
            country: record.country,
            city: record.city,
            device: record.device,
            pv: store.pv,
            uv: store.uv,
          })
        );

        return jsonResponse(summaryPayload(store, dateKey, { visitorId }), 200, origin, {
          "Cache-Control": "no-store",
        });
      }

      if (request.method === "POST" && url.pathname === "/api/interact") {
        if (!origin || !ALLOWED_PROD_ORIGINS.has(origin)) {
          return jsonResponse({ ok: false }, 200, origin);
        }
        const body = await readBoundedJson(request);
        if (!body || typeof body.visitorId !== "string" || !/^[0-9a-f]{12}$/.test(body.visitorId)) {
          return jsonResponse({ ok: false }, 400, origin);
        }
        const cats = filterAllowlist(body.cats, VALID_CATS, 14);
        const toys = filterAllowlist(body.toys, VALID_TOYS, 4);
        if (!cats.length && !toys.length) {
          return jsonResponse({ ok: true }, 200, origin);
        }

        const store = await loadStore(env.STATS_KV, dateKey);
        const target = store.visitors.find((item) => item.id === body.visitorId);
        if (!target) {
          return jsonResponse({ ok: false }, 200, origin);
        }

        let changed = false;
        const mergedCats = Array.isArray(target.cats) ? [...target.cats] : [];
        for (const c of cats) {
          if (!mergedCats.includes(c)) {
            mergedCats.push(c);
            changed = true;
          }
        }
        const mergedToys = Array.isArray(target.toys) ? [...target.toys] : [];
        for (const t of toys) {
          if (!mergedToys.includes(t)) {
            mergedToys.push(t);
            changed = true;
          }
        }
        if (changed) {
          target.cats = mergedCats;
          target.toys = mergedToys;
          target.lastSeen = new Date().toISOString();
          await env.STATS_KV.put(STORE_KEY, JSON.stringify(store));
        }
        return jsonResponse({ ok: true, changed }, 200, origin, { "Cache-Control": "no-store" });
      }

      if (request.method === "GET" && url.pathname === "/api/admin/visitors") {
        const auth = request.headers.get("Authorization") || "";
        const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        const valid = await verifyAdminToken(provided, env.ADMIN_TOKEN);
        if (!valid) {
          return jsonResponse({ error: "Unauthorized" }, 401, origin, {
            "Cache-Control": "no-store",
          });
        }
        const store = await loadStore(env.STATS_KV, dateKey);
        return jsonResponse(
          {
            ...summaryPayload(store, dateKey),
            daily: store.daily,
            visitors: store.visitors,
          },
          200,
          origin,
          { "Cache-Control": "no-store" }
        );
      }

      return jsonResponse({ error: "Not found" }, 404, origin);
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "error",
          path: url.pathname,
          message: error instanceof Error ? error.message : String(error),
        })
      );
      return jsonResponse({ error: "Internal server error" }, 500, origin);
    }
  },
};

export default worker;
