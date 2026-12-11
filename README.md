# 猫撫でシミュレーター（Pet The Cat 1:1 复刻）

基于 Next.js 16 + React 19 + TypeScript（严格模式）+ Tailwind CSS v4 打造的 [`pet-the-cat.pages.dev`](https://pet-the-cat.pages.dev/) 1:1 互动撸猫模拟器复刻工程。

## 在线预览

- **GitHub Pages**：`https://portfolio.horizondream.me/cat/`

## 核心特性

- **14 种真实毛色/品种**：黒猫、茶トラ、三毛猫、白猫、サバトラ（实时银虎斑 LUT）、ハチワレ、サビ猫、グレー単色、キジトラ、シャム猫、ラグドール、サイベリアン、ノルウェージャン・フォレスト・キャット、スフィンクス。
- **物理与曲面渲染引擎**：WebGL 1 76×48 可变形毛皮网格（自动降级 2D 软件光栅化）、长毛/短毛纤维法线高光与护毛流、斯芬克斯无毛表皮褶皱（`BareSkin`）、长毛指尖覆毛（`FurContact`）。
- **手部与尾巴交互**：5 指独立弯曲张合与双层阴影、26 节猫尾动力学链条、开掌↔握掌 18 锚点 RBF 平滑形变（`HandChange`）、滑出尾尖自动回卷/甩尾。
- **环境与辅助体验**：月光深色主题（`?theme=dark` + `localStorage`）、体型比例 11 档滑块（大小 65%–114% / 胴粗 80%–140%）、程序化 Web Audio 呼噜声合成器、键盘 `Space` / `Enter` / `T` 快捷键、全屏与移动端 90° 横屏旋转。

## 本地开发与静态构建

```bash
npm install
npm run dev
```

静态导出（GitHub Pages `/cat` 子路径）：

```bash
NEXT_PUBLIC_BASE_PATH=/cat npm run build
```

全量检查：

```bash
npm run check
```
