#!/usr/bin/env node
/**
 * 从 https://pet-the-cat.pages.dev/ 提取并校验全部真实静态资产：
 * - 29 张 AVIF 照片图层 -> public/sites/pet-the-cat/photos/<name>.avif
 * - 9 张 WebP 毛色缩略图 -> public/sites/pet-the-cat/swatches/<name>.webp
 * - 站点 SVG 图标 -> public/sites/pet-the-cat/favicon.svg
 * - 照片裁剪与画布映射表 -> src/components/sites/pet-the-cat/data/photoManifest.ts
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const publicSiteDir = path.join(projectRoot, "public", "sites", "pet-the-cat");
const photosDir = path.join(publicSiteDir, "photos");
const swatchesDir = path.join(publicSiteDir, "swatches");
const manifestPath = path.join(
  projectRoot,
  "src",
  "components",
  "sites",
  "pet-the-cat",
  "data",
  "photoManifest.ts"
);

const SOURCE_URL = "https://pet-the-cat.pages.dev/";

const SWATCH_NAMES = [
  "strip-six",
  "sabi",
  "gray",
  "kiji",
  "siam",
  "ragdoll",
  "siberian",
  "norwegian",
  "sphynx",
];

function decodeLzma(input, outSize, lc, pb) {
  let pos = 0;
  let range = 0xffffffff;
  let code = 0;
  for (let i = 0; i < 5; i++) code = code * 256 + input[pos++];

  function normalize() {
    if (range < 0x01000000) {
      range *= 256;
      code = code * 256 + input[pos++];
    }
  }

  const makeProbs = (size) => new Uint16Array(size).fill(1024);

  function decodeBit(probs, idx) {
    const prob = probs[idx];
    const bound = Math.floor(range / 2048) * prob;
    let bit;
    if (code < bound) {
      range = bound;
      probs[idx] = prob + ((2048 - prob) >> 5);
      bit = 0;
    } else {
      range -= bound;
      code -= bound;
      probs[idx] = prob - (prob >> 5);
      bit = 1;
    }
    normalize();
    return bit;
  }

  function decodeTree(probs, offset, bits, reverse = false) {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < bits; i++) {
      const bit = decodeBit(probs, offset + m);
      m = m * 2 + bit;
      symbol += bit << i;
    }
    return reverse ? symbol : m - (1 << bits);
  }

  const posMask = 1 << pb;
  const isMatch = makeProbs(12 * posMask);
  const isRep = makeProbs(48);
  const isRep0Long = makeProbs(12 * posMask);
  const posSlot = makeProbs(256);
  const posSpec = makeProbs(114);
  const alignProbs = makeProbs(16);
  const litProbs = makeProbs(768 << lc);
  const makeLenDecoder = () => makeProbs(2 + posMask * 16 + 256);
  const matchLenProbs = makeLenDecoder();
  const repLenProbs = makeLenDecoder();

  function decodeLength(probs, posState) {
    if (!decodeBit(probs, 0)) return 2 + decodeTree(probs, 2 + posState * 8, 3);
    if (!decodeBit(probs, 1)) return 10 + decodeTree(probs, 2 + (posMask + posState) * 8, 3);
    return 18 + decodeTree(probs, 2 + 16 * posMask, 8);
  }

  const out = new Uint8Array(outSize);
  let outPos = 0;
  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;

  while (outPos < outSize) {
    const posState = outPos & (posMask - 1);
    const stateIdx = state * posMask + posState;
    if (!decodeBit(isMatch, stateIdx)) {
      const litBase = ((out[outPos - 1] || 0) >> (8 - lc)) * 768;
      let symbol = 1;
      let matchMode = state >= 7;
      let matchByte = out[outPos - rep0 - 1];
      do {
        const matchBit = (matchByte >> 7) & 1;
        matchByte <<= 1;
        const bit = decodeBit(litProbs, litBase + (matchMode ? (1 + matchBit) * 256 : 0) + symbol);
        matchMode = matchMode && bit === matchBit;
        symbol = symbol * 2 + bit;
      } while (symbol < 256);
      out[outPos++] = symbol;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }

    let len;
    if (decodeBit(isRep, state)) {
      if (!decodeBit(isRep, 12 + state)) {
        if (!decodeBit(isRep0Long, stateIdx)) {
          out[outPos] = out[outPos - rep0 - 1];
          outPos++;
          state = state < 7 ? 9 : 11;
          continue;
        }
      } else {
        let dist;
        if (!decodeBit(isRep, 24 + state)) {
          dist = rep1;
        } else {
          if (!decodeBit(isRep, 36 + state)) {
            dist = rep2;
          } else {
            dist = rep3;
            rep3 = rep2;
          }
          rep2 = rep1;
        }
        rep1 = rep0;
        rep0 = dist;
      }
      len = decodeLength(repLenProbs, posState);
      state = state < 7 ? 8 : 11;
    } else {
      rep3 = rep2;
      rep2 = rep1;
      rep1 = rep0;
      len = decodeLength(matchLenProbs, posState);
      state = state < 7 ? 7 : 10;
      const slot = decodeTree(posSlot, Math.min(len - 2, 3) * 64, 6);
      if (slot < 4) {
        rep0 = slot;
      } else {
        const numDirectBits = (slot >> 1) - 1;
        rep0 = (2 + (slot & 1)) * 2 ** numDirectBits;
        if (slot < 14) {
          rep0 += decodeTree(posSpec, rep0 - slot - 1, numDirectBits, true);
        } else {
          let direct = 0;
          for (let i = numDirectBits - 4; i > 0; i--) {
            range = Math.floor(range / 2);
            const bit = code >= range ? 1 : 0;
            if (bit) code -= range;
            direct = direct * 2 + bit;
            normalize();
          }
          rep0 += direct * 16 + decodeTree(alignProbs, 0, 4, true);
        }
      }
    }

    if (rep0 >= outPos || outPos + len > outSize) {
      throw new Error("Corrupted LZMA stream");
    }
    while (len--) {
      out[outPos] = out[outPos - rep0 - 1];
      outPos++;
    }
  }
  return out;
}

async function main() {
  let html;
  const res = await fetch(SOURCE_URL, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${SOURCE_URL}`);
  const rawBuf = Buffer.from(await res.arrayBuffer());

  if ((rawBuf[0] === 0xff && rawBuf[1] === 0xfe) || rawBuf[1] === 0x00) {
    html = rawBuf.toString("utf16le").replace(/^\ufeff/, "");
  } else {
    html = rawBuf.toString("utf8");
  }

  const packMatch = html.match(/<script[^>]*id=["']?pack["']?[^>]*>([\s\S]*?)<\/script>/);
  if (!packMatch) throw new Error("Missing #pack payload");
  const pack = packMatch[1];

  // 解码自定义 UTF-16LE 容器字节流
  const packedBytes = new Uint8Array(631102);
  const radix = 62415;
  let bitAcc = 0;
  let bitCount = 0;
  let writeIdx = 0;
  const mapCode = (code) =>
    code - (code < 1564 ? 256 : code < 8192 ? 257 : code < 55296 ? 513 : 2561);

  for (let i = 1 + pack.charCodeAt(0) - 12288; i < pack.length; i += 2) {
    const val = mapCode(pack.charCodeAt(i)) + radix * mapCode(pack.charCodeAt(i + 1));
    bitAcc += val * 2 ** bitCount;
    bitCount += val % 2147483648 >= 1748148577 ? 31 : 32;
    while (bitCount >= 8) {
      packedBytes[writeIdx++] = bitAcc % 256;
      bitAcc = Math.floor(bitAcc / 256);
      bitCount -= 8;
    }
  }

  const decompressed = decodeLzma(packedBytes, 155982, 3, 0);
  const dictEnd = 5 + decompressed[0] + 256 * decompressed[1];
  const tokEnd =
    dictEnd + decompressed[2] + 256 * decompressed[3] + 65536 * decompressed[4];
  const dictWords = new TextDecoder().decode(decompressed.subarray(5, dictEnd)).split(" ");

  const expanded = new Uint8Array(188079);
  let outIdx = 0;
  for (let i = dictEnd; i < tokEnd; i++) {
    const b = decompressed[i];
    if (b === 255) {
      expanded[outIdx++] = decompressed[++i];
      continue;
    }
    if (b < 128) {
      expanded[outIdx++] = b;
      continue;
    }
    const word = dictWords[b - 128];
    for (let j = 0; j < word.length; j++) expanded[outIdx++] = word.charCodeAt(j);
  }
  expanded.set(decompressed.subarray(tokEnd), outIdx);

  const decoder = new TextDecoder();
  const z1 = expanded.indexOf(0);
  const z2 = expanded.indexOf(0, z1 + 1);
  const z3 = expanded.indexOf(0, z2 + 1);
  const viewMarkup = decoder.decode(expanded.subarray(0, z1));
  const directory = JSON.parse(decoder.decode(expanded.subarray(z2 + 1, z3)));

  fs.mkdirSync(photosDir, { recursive: true });
  fs.mkdirSync(swatchesDir, { recursive: true });
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });

  // 提取 29 张 AVIF 照片资产并写出裁剪与原始画布映射表
  let headerPos = z3 + 1;
  let payloadPos = 66524;
  const manifest = {};

  for (const [name, entry] of Object.entries(directory)) {
    const [headLen, bodyLen, x, y, w, h, W, H] = entry;
    const fileBuf = new Uint8Array(headLen + bodyLen);
    fileBuf.set(expanded.subarray(headerPos, headerPos + headLen), 0);
    headerPos += headLen;
    fileBuf.set(packedBytes.subarray(payloadPos, payloadPos + bodyLen), headLen);
    payloadPos += bodyLen;

    const magic = Buffer.from(fileBuf.subarray(4, 12)).toString("ascii");
    if (magic !== "ftypavif") {
      throw new Error(`Unexpected header for ${name}: ${magic}`);
    }

    const outPath = path.join(photosDir, `${name}.avif`);
    fs.writeFileSync(outPath, fileBuf);
    manifest[name] = {
      src: `/sites/pet-the-cat/photos/${name}.avif`,
      x,
      y,
      w,
      h,
      width: W,
      height: H,
      bytes: fileBuf.length,
    };
  }

  // 提取 9 张毛色按钮 WebP 缩略图
  const webpMatches = [...viewMarkup.matchAll(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/g)];
  if (webpMatches.length !== SWATCH_NAMES.length) {
    throw new Error(`Expected ${SWATCH_NAMES.length} WebP swatches, got ${webpMatches.length}`);
  }
  for (let i = 0; i < SWATCH_NAMES.length; i++) {
    const buf = Buffer.from(webpMatches[i][1], "base64");
    const riff = buf.subarray(0, 4).toString("ascii");
    const webp = buf.subarray(8, 12).toString("ascii");
    if (riff !== "RIFF" || webp !== "WEBP") {
      throw new Error(`Invalid WebP swatch at index ${i}`);
    }
    fs.writeFileSync(path.join(swatchesDir, `${SWATCH_NAMES[i]}.webp`), buf);
  }

  // 写出站点 SVG 图标
  const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="#fbf5ec"/><path d="M6 24 7 8 16 15Q20 13 24 15L34 8 33 25C31 37 8 37 6 24Z" fill="#453327"/></svg>\n`;
  fs.writeFileSync(path.join(publicSiteDir, "favicon.svg"), faviconSvg, "utf8");

  // 生成 TypeScript 严格类型照片清单
  const manifestTs = `/**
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

export const PHOTO_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const satisfies Record<
  string,
  PhotoAssetMeta
>;

export type PhotoAssetName = keyof typeof PHOTO_MANIFEST;
`;

  fs.writeFileSync(manifestPath, manifestTs, "utf8");
  console.log(
    `Extracted ${Object.keys(manifest).length} AVIF photos, ${SWATCH_NAMES.length} WebP swatches, and favicon.svg.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
