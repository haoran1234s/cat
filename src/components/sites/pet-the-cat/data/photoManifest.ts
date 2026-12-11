/**
 * 原站真实 AVIF 图层资产清单与原画布定位元数据。
 * 由 scripts/extract-pet-the-cat-assets.mjs 生成，对应 public/sites/pet-the-cat/photos/*.avif。
 */

export interface PhotoAssetMeta {
  /** 本地静态资源路径 */
  src: string;
  /** 裁剪图在目标逻辑画布中的 X 偏移 */
  x: number;
  /** 裁剪图在目标逻辑画布中的 Y 偏移 */
  y: number;
  /** 裁剪图在目标逻辑画布中的绘制宽度 */
  w: number;
  /** 裁剪图在目标逻辑画布中的绘制高度 */
  h: number;
  /** 目标逻辑画布总宽度 */
  width: number;
  /** 目标逻辑画布总高度 */
  height: number;
  /** 原始 AVIF 文件字节大小 */
  bytes: number;
}

export const PHOTO_MANIFEST = {
  "grip-slim": {
    "src": "/sites/pet-the-cat/photos/grip-slim.avif",
    "x": 202,
    "y": 79,
    "w": 643,
    "h": 1457,
    "width": 1024,
    "height": 1536,
    "bytes": 7627
  },
  "hachi": {
    "src": "/sites/pet-the-cat/photos/hachi.avif",
    "x": 119,
    "y": 242,
    "w": 1113,
    "h": 461,
    "width": 1517,
    "height": 935,
    "bytes": 26104
  },
  "hachi-tail": {
    "src": "/sites/pet-the-cat/photos/hachi-tail.avif",
    "x": 0,
    "y": 26,
    "w": 665,
    "h": 174,
    "width": 684,
    "height": 200,
    "bytes": 3612
  },
  "hana": {
    "src": "/sites/pet-the-cat/photos/hana.avif",
    "x": 121,
    "y": 243,
    "w": 1110,
    "h": 457,
    "width": 1517,
    "height": 935,
    "bytes": 25130
  },
  "hana-tail": {
    "src": "/sites/pet-the-cat/photos/hana-tail.avif",
    "x": 0,
    "y": 26,
    "w": 664,
    "h": 174,
    "width": 684,
    "height": 200,
    "bytes": 4895
  },
  "hand-slim": {
    "src": "/sites/pet-the-cat/photos/hand-slim.avif",
    "x": 57,
    "y": 66,
    "w": 919,
    "h": 1470,
    "width": 1024,
    "height": 1536,
    "bytes": 9975
  },
  "kuro": {
    "src": "/sites/pet-the-cat/photos/kuro.avif",
    "x": 120,
    "y": 242,
    "w": 1112,
    "h": 461,
    "width": 1517,
    "height": 935,
    "bytes": 19638
  },
  "kuro-tail": {
    "src": "/sites/pet-the-cat/photos/kuro-tail.avif",
    "x": 0,
    "y": 25,
    "w": 666,
    "h": 175,
    "width": 684,
    "height": 200,
    "bytes": 3602
  },
  "mugi": {
    "src": "/sites/pet-the-cat/photos/mugi.avif",
    "x": 120,
    "y": 242,
    "w": 1111,
    "h": 459,
    "width": 1517,
    "height": 935,
    "bytes": 26599
  },
  "mugi-tail": {
    "src": "/sites/pet-the-cat/photos/mugi-tail.avif",
    "x": 0,
    "y": 27,
    "w": 664,
    "h": 173,
    "width": 684,
    "height": 200,
    "bytes": 4897
  },
  "room": {
    "src": "/sites/pet-the-cat/photos/room.avif",
    "x": 0,
    "y": 0,
    "w": 1517,
    "h": 935,
    "width": 1517,
    "height": 935,
    "bytes": 36639
  },
  "sabi": {
    "src": "/sites/pet-the-cat/photos/sabi.avif",
    "x": 120,
    "y": 242,
    "w": 1112,
    "h": 461,
    "width": 1517,
    "height": 935,
    "bytes": 38294
  },
  "sabi-tail": {
    "src": "/sites/pet-the-cat/photos/sabi-tail.avif",
    "x": 0,
    "y": 25,
    "w": 666,
    "h": 175,
    "width": 684,
    "height": 200,
    "bytes": 6716
  },
  "shiro": {
    "src": "/sites/pet-the-cat/photos/shiro.avif",
    "x": 120,
    "y": 244,
    "w": 1112,
    "h": 457,
    "width": 1517,
    "height": 935,
    "bytes": 22665
  },
  "shiro-tail": {
    "src": "/sites/pet-the-cat/photos/shiro-tail.avif",
    "x": 0,
    "y": 28,
    "w": 663,
    "h": 172,
    "width": 684,
    "height": 200,
    "bytes": 4554
  },
  "gray": {
    "src": "/sites/pet-the-cat/photos/gray.avif",
    "x": 120,
    "y": 242,
    "w": 1112,
    "h": 461,
    "width": 1517,
    "height": 935,
    "bytes": 29945
  },
  "gray-tail": {
    "src": "/sites/pet-the-cat/photos/gray-tail.avif",
    "x": 0,
    "y": 25,
    "w": 666,
    "h": 175,
    "width": 684,
    "height": 200,
    "bytes": 5336
  },
  "kiji": {
    "src": "/sites/pet-the-cat/photos/kiji.avif",
    "x": 120,
    "y": 244,
    "w": 1115,
    "h": 456,
    "width": 1517,
    "height": 935,
    "bytes": 56953
  },
  "kiji-tail": {
    "src": "/sites/pet-the-cat/photos/kiji-tail.avif",
    "x": 0,
    "y": 23,
    "w": 662,
    "h": 177,
    "width": 684,
    "height": 200,
    "bytes": 8164
  },
  "siam": {
    "src": "/sites/pet-the-cat/photos/siam.avif",
    "x": 123,
    "y": 244,
    "w": 1109,
    "h": 455,
    "width": 1517,
    "height": 935,
    "bytes": 31878
  },
  "siam-tail": {
    "src": "/sites/pet-the-cat/photos/siam-tail.avif",
    "x": 0,
    "y": 23,
    "w": 662,
    "h": 177,
    "width": 684,
    "height": 200,
    "bytes": 4460
  },
  "ragdoll": {
    "src": "/sites/pet-the-cat/photos/ragdoll.avif",
    "x": 107,
    "y": 222,
    "w": 1143,
    "h": 494,
    "width": 1517,
    "height": 935,
    "bytes": 27190
  },
  "ragdoll-tail": {
    "src": "/sites/pet-the-cat/photos/ragdoll-tail.avif",
    "x": 0,
    "y": 10,
    "w": 665,
    "h": 186,
    "width": 684,
    "height": 200,
    "bytes": 8964
  },
  "siberian": {
    "src": "/sites/pet-the-cat/photos/siberian.avif",
    "x": 112,
    "y": 227,
    "w": 1120,
    "h": 505,
    "width": 1517,
    "height": 935,
    "bytes": 45981
  },
  "siberian-tail": {
    "src": "/sites/pet-the-cat/photos/siberian-tail.avif",
    "x": 0,
    "y": 7,
    "w": 665,
    "h": 193,
    "width": 684,
    "height": 200,
    "bytes": 7212
  },
  "norwegian": {
    "src": "/sites/pet-the-cat/photos/norwegian.avif",
    "x": 116,
    "y": 238,
    "w": 1116,
    "h": 474,
    "width": 1517,
    "height": 935,
    "bytes": 38410
  },
  "norwegian-tail": {
    "src": "/sites/pet-the-cat/photos/norwegian-tail.avif",
    "x": 0,
    "y": 14,
    "w": 665,
    "h": 186,
    "width": 684,
    "height": 200,
    "bytes": 8147
  },
  "sphynx": {
    "src": "/sites/pet-the-cat/photos/sphynx.avif",
    "x": 113,
    "y": 232,
    "w": 1117,
    "h": 460,
    "width": 1517,
    "height": 935,
    "bytes": 56286
  },
  "sphynx-tail": {
    "src": "/sites/pet-the-cat/photos/sphynx-tail.avif",
    "x": 0,
    "y": 56,
    "w": 655,
    "h": 130,
    "width": 684,
    "height": 200,
    "bytes": 7020
  }
} as const satisfies Record<
  string,
  PhotoAssetMeta
>;

export type PhotoAssetName = keyof typeof PHOTO_MANIFEST;
