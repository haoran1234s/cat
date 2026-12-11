/**
 * 真实 AVIF 图层加载器与银虎斑（saba）像素色调 LUT 转换。
 * 所有图片直接从 public/sites/pet-the-cat/photos/*.avif 加载并还原至原画布坐标系。
 */

import { PHOTO_MANIFEST, type PhotoAssetName } from "../data/photoManifest";

export type LoadedPhoto = HTMLImageElement | HTMLCanvasElement;

/** 将茶トラ（mugi）转换为サバトラ（saba）银虎斑，同时保留内耳淡粉色。 */
function silverTabby(photo: LoadedPhoto, isTail: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const w = (canvas.width = photo.width);
  const h = (canvas.height = photo.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D context unavailable for silverTabby");
  ctx.drawImage(photo, 0, 0);
  const frame = ctx.getImageData(0, 0, w, h);
  const pixels = frame.data;

  const source = [0, 32, 52, 66, 80, 94, 108, 127, 150, 180, 220, 255];
  const silver = [8, 18, 31, 49, 77, 112, 145, 174, 200, 223, 238, 248];
  const tones = new Uint8ClampedArray(768);
  for (let v = 0, j = 1; v < 256; v++) {
    while (v > source[j]) j++;
    const l =
      silver[j - 1] +
      ((v - source[j - 1]) / (source[j] - source[j - 1])) * (silver[j] - silver[j - 1]);
    tones[3 * v] = l + 0.6 - (2.3 * l) / 255;
    tones[3 * v + 1] = l + 1;
    tones[3 * v + 2] = l + 0.9 - (0.3 * l) / 255;
  }

  const earA = new Float32Array(w);
  const earB = new Float32Array(w);
  if (!isTail) {
    for (let i = 0; i < w; i++) {
      const x = ((i + 0.5) * 1517) / w - 0.5;
      earA[i] = Math.exp(-(((x - 214) / 48) ** 2));
      earB[i] = Math.exp(-(((x - 192) / 51) ** 2));
    }
  }

  for (let j = 0, i = 0; j < h; j++) {
    const y = ((j + 0.5) * 935) / h - 0.5;
    const a = isTail ? 0 : Math.exp(-(((y - 309) / 46) ** 2));
    const b = isTail ? 0 : Math.exp(-(((y - 580) / 26) ** 2));
    for (let k = 0; k < w; k++, i += 4) {
      if (!pixels[i + 3]) continue;
      const t = 3 * ((54 * pixels[i] + 183 * pixels[i + 1] + 19 * pixels[i + 2] + 128) >> 8);
      const ear = Math.max(earA[k] * a, earB[k] * b);
      pixels[i] = tones[t] + 18 * ear;
      pixels[i + 1] = tones[t + 1] - 12 * ear;
      pixels[i + 2] = tones[t + 2] - 10 * ear;
    }
  }

  ctx.putImageData(frame, 0, 0);
  return canvas;
}

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";
const originalsCache = new Map<string, Promise<LoadedPhoto>>();

function isManifestAsset(name: string): name is PhotoAssetName {
  return Object.prototype.hasOwnProperty.call(PHOTO_MANIFEST, name);
}

async function decodePhoto(name: PhotoAssetName): Promise<LoadedPhoto> {
  const meta = PHOTO_MANIFEST[name];
  const img = new Image();
  img.decoding = "async";
  img.src = `${BASE_PATH}${meta.src}`;
  await img.decode();
  if (name === "room") return img;

  const isBody = !name.includes("-");
  const canvas = document.createElement("canvas");
  const scale = isBody ? Math.min(1, img.naturalWidth / meta.w) : 1;
  canvas.width = Math.round(meta.width * scale);
  canvas.height = Math.round(meta.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D context unavailable for decodePhoto");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    img,
    (meta.x * canvas.width) / meta.width,
    (meta.y * canvas.height) / meta.height,
    (meta.w * canvas.width) / meta.width,
    (meta.h * canvas.height) / meta.height
  );
  return canvas;
}

function loadOriginal(name: PhotoAssetName): Promise<LoadedPhoto> {
  const existing = originalsCache.get(name);
  if (existing) return existing;
  const promise = decodePhoto(name).catch((error) => {
    originalsCache.delete(name);
    throw error;
  });
  originalsCache.set(name, promise);
  return promise;
}

/** 读取指定名称的照片图层（支持 29 张原图及派生银虎斑 saba / saba-tail）。 */
export async function readPhoto(name: string): Promise<LoadedPhoto> {
  if (isManifestAsset(name)) {
    return loadOriginal(name);
  }
  if (name === "saba" || name === "saba-tail") {
    const isTail = name.endsWith("-tail");
    return silverTabby(await loadOriginal(isTail ? "mugi-tail" : "mugi"), isTail);
  }
  throw new Error(`Unknown coat ${name}`);
}
