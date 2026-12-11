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
      <symbol id="toy-hand" viewBox="0 0 24 24">
        <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12M9 12.5 7.4 10.9a1.5 1.5 0 1 0-2.1 2.1l4.4 5.2A5.5 5.5 0 0 0 13.9 20h1.6a4.5 4.5 0 0 0 4.5-4.5V9.5a1.5 1.5 0 0 0-3 0" />
      </symbol>
      <symbol id="toy-laser" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="6.2" />
        <path d="M12 2.5v2.2m0 14.6v2.2M2.5 12h2.2m14.6 0h2.2" />
      </symbol>
      <symbol id="toy-feather" viewBox="0 0 24 24">
        <path d="M4 20 15.5 8.5M14.5 9.5c.8-3.3 3.4-5.4 6-5.7-.3 2.6-2.4 5.2-5.7 6" />
        <path d="M11 13c-.8-2.2-.3-4.6 1.6-6.2M14.5 13.8c2-.2 3.8-1.4 4.7-3.1" />
      </symbol>
      <symbol id="toy-brush" viewBox="0 0 24 24">
        <ellipse cx="14.2" cy="9.8" rx="4.4" ry="6.2" transform="rotate(42 14.2 9.8)" />
        <path d="m10 14-5.2 5.2M12.2 7.8l4 4M14.5 6.2l3.3 3.3" />
      </symbol>
    </svg>
  );
}
