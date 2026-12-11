import type { Metadata, Viewport } from "next";
import "./globals.css";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

export const metadata: Metadata = {
  title: "猫撫でシミュレーター",
  icons: {
    icon: `${basePath}/sites/pet-the-cat/favicon.svg`,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#fbf5ec",
};

const THEME_INIT_SCRIPT = `(()=>{
  const root=document.documentElement,requested=new URLSearchParams(location.search).get('theme');
  let stored;
  try{stored=localStorage.getItem('pet-the-cat-theme');}catch{}
  const theme=[requested,stored].find(value=>value==='light'||value==='dark')||'light';
  root.dataset.theme=theme;
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.content=theme==='dark'?'#101722':'#fbf5ec';
})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
