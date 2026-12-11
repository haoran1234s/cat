# pet-the-cat.pages.dev 复刻调研简报

## 1. 路由映射与文件归属
- **原站 URL**：`https://pet-the-cat.pages.dev/`（支持 `?theme=light|dark` 与 `?cat=<CatId>` 查询参数）
- **本地路由**：`/` (`src/app/page.tsx` + `src/app/layout.tsx`)
- **站点组件与引擎**：`src/components/sites/pet-the-cat/`
- **静态真实资产**：`public/sites/pet-the-cat/`（29 张 AVIF 图层 + 9 张 WebP 花色缩略图 + `favicon.svg`）
- **资产提取脚本**：`scripts/extract-pet-the-cat-assets.mjs`

## 2. 视觉与排版规范
- **语言与标题**：`<html lang="ja">`，`<title>猫撫でシミュレーター</title>`
- **字体栈**：`"Hiragino Maru Gothic ProN", "Hiragino Sans", "Yu Gothic", Meiryo, system-ui, sans-serif`
- **浅色主题（默认）**：
  - `--paper: #fbf5ec`、`--ink: #413024`、`--edge: #d9cfc1`、`--focus: #925b36`、`--hover: #eee5d9`、`--muted: #756456`、`--mark: #413024`、`--cloth: #ddcbb2`、`--control: rgba(251,245,236,.81)`
- **深色主题（月明かり / `data-theme="dark"`）**：
  - `--paper: #101722`、`--ink: #dfebf3`、`--focus: #b4d9fa`、`--edge: #526276`、`--hover: #293546`、`--mark: #425c75`、`--muted: #a0afbf`、`--cloth: #303e50`、`--control: rgba(18,29,43,.82)`
- **关键几何**：
  - `main`：`max-width: 1920px`，`padding: var(--gap) var(--gap) max(var(--gap), env(safe-area-inset-bottom))`，`--gap: clamp(7px, .66vw, 13px)`
  - `#viewer`：`max-width: min(100%, calc((100svh - 102px) * 1.62246))`
  - `#stage`：`aspect-ratio: 1517 / 935`（`max-width: 620px` 时为 `1.56`；横屏模式为 `2 / 1`），`border-radius: clamp(12px, 1.32vw, 25px)`
  - 14 枚花色按钮：`--size: clamp(46px, 6.4vw, 60px)`，移动端竖屏 `max-width: 525px` 时折行（`max-width: 316px`，`5 + 5 + 4` 排列）
  - 工具按钮：44×44px 圆形按钮，SVG 23×23px（`#theme` 为 21×21px）
  - 体型浮层 `#proportions-panel`：宽 `264px`，含 `#cat-size`（65%–114%，11 档）与 `#cat-width`（80%–140%，11 档），底部居中刻度竖线，持久化至 `localStorage`

## 3. 核心引擎与交互矩阵
- **14 只猫种**：`kuro`、`mugi`、`hana`、`shiro`、`saba`（由 `mugi` 经 `silverTabby` LUT 实时生成）、`hachi`、`sabi`、`gray`、`kiji`、`siam`、`ragdoll`（长毛）、`siberian`（长毛）、`norwegian`（长毛 + 护毛流）、`sphynx`（无毛皮肤褶皱 `BareSkin`）
- **交互触发与反馈**：
  - 初始停靠态：手掌停留在猫背肩部（`home = { u: 0.40, v: 0.555 }`），移出舞台后平滑撤手
  - 指针/触控/压感抚摸：头部/耳朵/背部/臀部网格弹性凹陷、毛流梳理记忆与立毛高光、5 指独立弯曲张合与阴影、长毛品种指尖浸入毛发（`FurContact`）、无毛猫皮肤推挤褶皱（`BareSkin`）
  - 尾巴交互：从尾根向右拖曳自动由开掌平滑变形为握掌（`HandChange` RBF 形变）并拉伸 26 节尾巴；滑出尾尖或向左退回尾根后触发自然回卷或 2–3 拍甩尾
  - 键盘快捷键（舞台聚焦时）：`Space`/`Enter` 沿背部往复轻抚、`T` 抚摸拉伸尾巴、`Escape` 关闭体型面板或退出全屏/横屏
  - Web Audio 呼噜声：程序化 9 秒循环双声部谐波 + 双二阶喉音/气流噪声 + 590Hz 低通，随按压力度与页面可见性平滑调节增益
  - 全屏/移动端横屏旋转：桌面端调用 Fullscreen API（不可用时降级 `.is-full`）；触控端进入 `.landscape` 90° 横屏旋转视图并尝试锁定屏幕方向
  - 底部外链保留指向原站：`Cat`（当前页）、`Horse`（`https://pet-the-horse.pages.dev/`）、`@zubububu`（`https://x.com/zubububu`）
