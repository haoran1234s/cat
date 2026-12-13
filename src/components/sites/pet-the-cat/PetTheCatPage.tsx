"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CAT_BREEDS } from "./data/cats";
import { CatAnalyticsTracker, type VisitStats } from "./engine/analytics";
import { PetTheCatSimulator } from "./engine/simulatorController";
import type { ToyId } from "./engine/types";
import { PetTheCatIcons } from "./PetTheCatIcons";
import "./pet-the-cat.css";

interface ToyOption {
  id: ToyId;
  label: string;
  icon: string;
}

const TOY_OPTIONS: readonly ToyOption[] = [
  { id: "hand", label: "手で撫でる", icon: "#toy-hand" },
  { id: "laser", label: "レーザーポインター", icon: "#toy-laser" },
  { id: "feather", label: "猫じゃらし", icon: "#toy-feather" },
  { id: "brush", label: "グルーミングブラシ", icon: "#toy-brush" },
];

type SwatchCssVars = CSSProperties & Record<`--swatch-${string}`, string>;

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";

const SWATCH_VARS: SwatchCssVars = {
  "--swatch-strip": `url("${BASE_PATH}/sites/pet-the-cat/swatches/strip-six.webp")`,
  "--swatch-sabi": `url("${BASE_PATH}/sites/pet-the-cat/swatches/sabi.webp")`,
  "--swatch-gray": `url("${BASE_PATH}/sites/pet-the-cat/swatches/gray.webp")`,
  "--swatch-kiji": `url("${BASE_PATH}/sites/pet-the-cat/swatches/kiji.webp")`,
  "--swatch-siam": `url("${BASE_PATH}/sites/pet-the-cat/swatches/siam.webp")`,
  "--swatch-ragdoll": `url("${BASE_PATH}/sites/pet-the-cat/swatches/ragdoll.webp")`,
  "--swatch-siberian": `url("${BASE_PATH}/sites/pet-the-cat/swatches/siberian.webp")`,
  "--swatch-norwegian": `url("${BASE_PATH}/sites/pet-the-cat/swatches/norwegian.webp")`,
  "--swatch-sphynx": `url("${BASE_PATH}/sites/pet-the-cat/swatches/sphynx.webp")`,
};

/** 猫抚摸模拟器主界面组件（1:1 复刻原站结构、无障碍语义与全部交互控件）。 */
export function PetTheCatPage() {
  const viewerRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const themeRef = useRef<HTMLButtonElement>(null);
  const soundRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const proportionsToggleRef = useRef<HTMLButtonElement>(null);
  const proportionsPanelRef = useRef<HTMLDivElement>(null);
  const catSizeRef = useRef<HTMLInputElement>(null);
  const catWidthRef = useRef<HTMLInputElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const choicesGroupRef = useRef<HTMLDivElement>(null);
  const toyboxRef = useRef<HTMLDivElement>(null);
  const [visitStats, setVisitStats] = useState<VisitStats | null>(null);

  useEffect(() => {
    const viewer = viewerRef.current;
    const stage = stageRef.current;
    const scene = sceneRef.current;
    const retry = retryRef.current;
    const themeButton = themeRef.current;
    const soundButton = soundRef.current;
    const expandButton = expandRef.current;
    const proportionsToggle = proportionsToggleRef.current;
    const proportionsPanel = proportionsPanelRef.current;
    const catSizeInput = catSizeRef.current;
    const catWidthInput = catWidthRef.current;
    const notice = noticeRef.current;
    const choicesGroup = choicesGroupRef.current;
    const toybox = toyboxRef.current;

    if (
      !viewer ||
      !stage ||
      !scene ||
      !retry ||
      !themeButton ||
      !soundButton ||
      !expandButton ||
      !proportionsToggle ||
      !proportionsPanel ||
      !catSizeInput ||
      !catWidthInput ||
      !notice ||
      !choicesGroup ||
      !toybox
    ) {
      return;
    }

    const choiceButtons = Array.from(
      choicesGroup.querySelectorAll<HTMLButtonElement>("button[data-cat]")
    );
    const toyButtons = Array.from(
      toybox.querySelectorAll<HTMLButtonElement>("button[data-toy]")
    );

    const tracker = new CatAnalyticsTracker((stats) => {
      setVisitStats(stats);
    });

    const simulator = new PetTheCatSimulator({
      viewer,
      stage,
      scene,
      retry,
      themeButton,
      soundButton,
      expandButton,
      proportionsToggle,
      proportionsPanel,
      catSizeInput,
      catWidthInput,
      notice,
      choiceButtons,
      toyButtons,
      onCatChange: (catId) => tracker.recordCat(catId),
      onToyChange: (toy) => tracker.recordToy(toy),
    });

    return () => {
      tracker.destroy();
      simulator.destroy();
    };
  }, []);

  return (
    <>
      <PetTheCatIcons />
      <main style={SWATCH_VARS}>
        <section id="viewer" ref={viewerRef} aria-label="猫を撫でる">
          <button
            id="theme"
            ref={themeRef}
            type="button"
            className="icon-button"
            role="switch"
            aria-label="月明かり"
            aria-checked="false"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <use className="moon" href="#moon" />
              <use className="sun" href="#sun" />
            </svg>
          </button>

          <div className="playfield">
            <div
              id="stage"
              ref={stageRef}
              tabIndex={0}
              aria-keyshortcuts="Space Enter T"
              role="group"
              aria-label="黒猫を撫でる"
              aria-describedby="gesture"
            >
              <canvas id="scene" ref={sceneRef} aria-hidden="true" />
              <button
                id="retry"
                ref={retryRef}
                type="button"
                className="icon-button"
                aria-label="読み込み直す"
                hidden
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#reload" />
                </svg>
              </button>
            </div>
          </div>

          <div className="toolbar">
            <div className="choices" ref={choicesGroupRef} role="group" aria-label="猫を選ぶ">
              {CAT_BREEDS.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  data-cat={cat.id}
                  aria-label={cat.label}
                  aria-pressed={cat.id === "kuro"}
                >
                  <span className="coat" aria-hidden="true" />
                </button>
              ))}
            </div>

            <div className="controls-row">
              <div className="toybox" ref={toyboxRef} role="group" aria-label="おもちゃを選ぶ">
                {TOY_OPTIONS.map((toy) => (
                  <button
                    key={toy.id}
                    type="button"
                    className="icon-button toy-button"
                    data-toy={toy.id}
                    aria-label={toy.label}
                    aria-pressed={toy.id === "hand"}
                    title={toy.label}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <use href={toy.icon} />
                    </svg>
                  </button>
                ))}
              </div>

              <div className="tools">
              <button
                id="proportions-toggle"
                ref={proportionsToggleRef}
                type="button"
                className="icon-button"
                aria-label="猫の体格を調整"
                aria-expanded="false"
                aria-controls="proportions-panel"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#adjust" />
                </svg>
              </button>

              <div
                id="proportions-panel"
                ref={proportionsPanelRef}
                role="group"
                aria-label="猫の体格"
                hidden
              >
                <div className="proportion-row">
                  <svg aria-hidden="true" viewBox="0 0 32 32">
                    <use
                      href="#shape-cat"
                      transform="translate(16 16) scale(.65) translate(-16 -16)"
                    />
                  </svg>
                  <input
                    id="cat-size"
                    ref={catSizeRef}
                    type="range"
                    aria-label="猫の大きさ"
                    min={0}
                    max={10}
                    step={1}
                    defaultValue={5}
                  />
                  <svg aria-hidden="true" viewBox="0 0 32 32">
                    <use
                      href="#shape-cat"
                      transform="translate(16 16) scale(1.05) translate(-16 -16)"
                    />
                  </svg>
                </div>

                <div className="proportion-row">
                  <svg aria-hidden="true" viewBox="0 0 32 32">
                    <use href="#shape-tail" />
                    <ellipse cx="16" cy="18.2" rx="4.9" ry="9" />
                    <use href="#shape-head" />
                  </svg>
                  <input
                    id="cat-width"
                    ref={catWidthRef}
                    type="range"
                    aria-label="胴の太さ"
                    min={0}
                    max={10}
                    step={1}
                    defaultValue={5}
                  />
                  <svg aria-hidden="true" viewBox="0 0 32 32">
                    <use href="#shape-tail" />
                    <ellipse cx="16" cy="18.2" rx="10.5" ry="9" />
                    <use href="#shape-head" />
                  </svg>
                </div>
              </div>

              <button
                id="sound"
                ref={soundRef}
                type="button"
                className="icon-button"
                role="switch"
                aria-label="ゴロゴロ音"
                aria-checked="false"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#speaker" />
                  <use className="muted" href="#muted" />
                  <use className="waves" href="#waves" />
                </svg>
              </button>

              <button
                id="expand"
                ref={expandRef}
                type="button"
                className="icon-button"
                aria-label="全画面にする"
                aria-pressed="false"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#full" />
                </svg>
              </button>
              </div>
            </div>
          </div>
        </section>

        <footer className="profile">
          <nav aria-label="関連リンク">
            <span aria-current="page">Cat</span>
            <span aria-hidden="true"> | </span>
            <a
              href="https://pet-the-horse.pages.dev/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Horse
            </a>
            <span aria-hidden="true"> | </span>
            <a
              href="https://x.com/zubububu"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="X @zubububu"
            >
              @zubububu
            </a>
            {visitStats ? (
              <span
                className="visit-stats"
                aria-label={`独立访客 ${visitStats.uv} 人，总浏览 ${visitStats.pv} 次`}
                title={`今日 UV ${visitStats.todayUv} · 今日 PV ${visitStats.todayPv}`}
              >
                <span aria-hidden="true"> | </span>
                UV {visitStats.uv.toLocaleString("en-US")} · PV {visitStats.pv.toLocaleString("en-US")}
              </span>
            ) : null}
          </nav>
        </footer>

        <p id="gesture" className="sr">
          頭や背中をなぞると撫でる。尻尾から外へなぞると尻尾が伸び、付け根より左に戻すと背中を撫でる。キーボードではスペースキーで背中、Tキーで尻尾を撫でる。
        </p>
        <p id="notice" ref={noticeRef} className="sr" aria-live="polite" role="status" />
      </main>
    </>
  );
}
