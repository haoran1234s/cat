/**
 * 原站提取的全部矢量符号与体型滑块猫咪剪影定义（隐藏 SVG sprite）。
 */

export function PetTheCatIcons() {
  return (
    <svg className="symbols" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <symbol id="moon" viewBox="0 0 24 24">
        <path d="M19.5 15.5A8.7 8.7 0 0 1 8.5 4.3a8.5 8.5 0 1 0 11 11.2Z" />
      </symbol>
      <symbol id="sun" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="3.8" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5" />
      </symbol>
      <symbol id="full" viewBox="0 0 24 24">
        <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" />
      </symbol>
      <symbol id="exit" viewBox="0 0 24 24">
        <path d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5" />
      </symbol>
      <symbol id="rotate" viewBox="0 0 24 24">
        <rect x="8.5" y="5.5" width="10" height="15" rx="2" transform="rotate(50 13.5 13)" />
        <path d="M3.5 10a8 8 0 0 1 7.2-7.2m-2.3-.9 2.5.9-1.3 2.5" />
      </symbol>
      <symbol id="speaker" viewBox="0 0 24 24">
        <path d="M3 9h4l5-4v14l-5-4H3z" />
      </symbol>
      <symbol id="muted" viewBox="0 0 24 24">
        <path d="m16 9 5 6m0-6-5 6" />
      </symbol>
      <symbol id="waves" viewBox="0 0 24 24">
        <path d="M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
      </symbol>
      <symbol id="adjust" viewBox="0 0 24 24">
        <path d="M4 7h5m4 0h7M4 17h10m4 0h2" />
        <circle cx="11" cy="7" r="2.4" />
        <circle cx="16" cy="17" r="2.4" />
      </symbol>
      <g id="shape-head">
        <path d="m10 9 .4-6 3.6 2a8 8 0 0 1 4 0l3.6-2 .4 6c0 3-2.7 5.2-6 5.2S10 12 10 9Z" />
      </g>
      <g id="shape-tail">
        <path
          d="M17.5 23c6 5.3 10.2.2 7-3.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </g>
      <g id="shape-cat">
        <use href="#shape-tail" />
        <ellipse cx="16" cy="18.2" rx="7.5" ry="9" />
        <use href="#shape-head" />
      </g>
      <symbol id="reload" viewBox="0 0 24 24">
        <path d="M20 10a8 8 0 1 0-1.5 7M20 4v6h-6" />
      </symbol>
    </svg>
  );
}
