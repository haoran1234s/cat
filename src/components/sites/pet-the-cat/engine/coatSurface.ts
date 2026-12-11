/**
 * 猫体毛皮可变形网格表面渲染器（WebGL 1 优先，自动降级为 2D 软件光栅化）。
 * 支持长毛（lockTexture）、短毛（shortCoatTexture）及无毛（仅光泽/位移）三种纤维法线/立毛纹理。
 */

import type { CatTail } from "./catTail";
import type { LoadedPhoto } from "./photoLoader";
import type { TailSocket } from "./tailSocket";
import type { ViewMetrics } from "./types";

const TAIL_PHOTO_WIDTH = 1517;
const TAIL_STRIP_ORIGIN = 20;
const TAIL_HALF_WIDTH = 100;
const TAIL_BAND_HEIGHT = 50;

/** 缓存单只猫的预解析表面数据，支持切回已访问猫种时瞬时恢复。 */
export interface PreparedSurfaceData {
  img: LoadedPhoto;
  sw: number;
  sh: number;
  src: Uint8ClampedArray;
  strand: Uint8Array;
  locks: Uint8Array | null;
  coverage: AlphaCoverageMap | null;
}

function clamp(n: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, n));
}

const napFactor = new Float64Array(512);
for (let i = 0; i < 256; i++) {
  const fibre = i / 127.5 - 1;
  napFactor[i] = -6.885 + 3.06 + 8.16 * fibre;
  napFactor[256 + i] = -6.885 - 3.06 - 8.16 * fibre - 3.825 * Math.max(fibre, 0);
}

const SURFACE_TILE = 12;

interface AlphaCoverageMap {
  visible: Uint32Array;
  translucent: Uint32Array;
  stride: number;
  cols: number;
  rows: number;
}

interface StillFrameCache {
  view: ViewMetrics | null;
  hasRaised: boolean;
  xy: Float32Array;
  light: Float32Array;
  lift: Float32Array;
}

function alphaCoverage(
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): AlphaCoverageMap {
  const cols = Math.ceil(width / SURFACE_TILE);
  const rows = Math.ceil(height / SURFACE_TILE);
  const stride = cols + 1;
  const visible = new Uint32Array(stride * (rows + 1));
  const translucent = new Uint32Array(visible.length);

  for (let row = 0; row < rows; row++) {
    let visibleCount = 0;
    let translucentCount = 0;
    for (let col = 0; col < cols; col++) {
      const left = col * SURFACE_TILE;
      const right = Math.min(left + SURFACE_TILE, width);
      const top = row * SURFACE_TILE;
      const bottom = Math.min(top + SURFACE_TILE, height);
      let min = 255;
      let max = 0;
      for (let y = top; y < bottom && (min === 255 || max <= 1); y++) {
        for (let n = 4 * (y * width + left) + 3, end = 4 * (y * width + right); n < end; n += 4) {
          min = Math.min(min, pixels[n]);
          max = Math.max(max, pixels[n]);
        }
      }
      const i = (row + 1) * stride + col + 1;
      if (max > 1) visibleCount++;
      if (min < 255) translucentCount++;
      visible[i] = visible[i - stride] + visibleCount;
      translucent[i] = translucent[i - stride] + translucentCount;
    }
  }
  return { visible, translucent, stride, cols, rows };
}

function coverageAt(
  map: AlphaCoverageMap,
  left: number,
  top: number,
  right: number,
  bottom: number
): number {
  const { visible, translucent, stride, cols, rows } = map;
  const x = clamp(Math.floor((left - 2) / SURFACE_TILE), 0, cols);
  const X = clamp(Math.ceil((right + 2) / SURFACE_TILE), 0, cols);
  const y = clamp(Math.floor((top - 2) / SURFACE_TILE), 0, rows) * stride;
  const Y = clamp(Math.ceil((bottom + 2) / SURFACE_TILE), 0, rows) * stride;
  if (visible[Y + X] - visible[y + X] - visible[Y + x] + visible[y + x] === 0) return 0;
  return translucent[Y + X] - translucent[y + X] - translucent[Y + x] + translucent[y + x] === 0
    ? 255
    : 1;
}

function sampleChannel(
  src: Uint8ClampedArray,
  top: number,
  bottom: number,
  fx: number,
  fy: number
): number {
  const a = src[top] + (src[top + 4] - src[top]) * fx;
  const b = src[bottom] + (src[bottom + 4] - src[bottom]) * fx;
  return a + (b - a) * fy;
}

function surfaceGrid(cols: number, rows: number): { uv: Float32Array; idx: Uint16Array } {
  const uv = new Float32Array((cols + 1) * (rows + 1) * 2);
  const idx = new Uint16Array(cols * rows * 6);
  let k = 0;
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const n = y * (cols + 1) + x;
      uv[n * 2] = x / cols;
      uv[n * 2 + 1] = y / rows;
      if (y < rows && x < cols) {
        idx.set([n, n + 1, n + cols + 1, n + 1, n + cols + 2, n + cols + 1], k);
        k += 6;
      }
    }
  }
  return { uv, idx };
}

function lockTexture(
  data: Uint8ClampedArray,
  luma: Uint8Array,
  strand: Uint8Array,
  w: number,
  h: number
): Uint8Array {
  const map = new Uint8Array(w * h * 4);
  const weight = new Uint16Array(w * h);
  const underfur = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    map[i * 4] = strand[i];
    map[i * 4 + 1] = map[i * 4 + 2] = map[i * 4 + 3] = 128;
  }
  let seed = 873713;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const scale = w / 970;
  const step = 12 * scale;
  for (let row = step; row < h - step; row += step * 0.63) {
    for (let col = step; col < w - step; col += step) {
      const x = Math.round(col + (random() - 0.5) * step);
      const y = Math.round(row + (random() - 0.5) * step * 0.7);
      if (data[4 * (y * w + x) + 3] < 160) continue;
      const side = clamp((y / h - 0.48) * 3.5, -1, 1);
      const angle = Math.atan2(side, 0.83);
      const gx = Math.cos(angle);
      const gy = Math.sin(angle);
      let xx = 0;
      let xy = 0;
      let yy = 0;
      for (let j = -6; j <= 6; j += 3) {
        for (let i = -6; i <= 6; i += 3) {
          const n = (y + j) * w + x + i;
          if (data[4 * n + 3] < 240) continue;
          const dx = luma[n + 1] - luma[n - 1];
          const dy = luma[n + w] - luma[n - w];
          xx += dx * dx;
          xy += dx * dy;
          yy += dy * dy;
        }
      }
      const grain = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
      const coherence = Math.min(0.85, Math.hypot(xx - yy, 2 * xy) / (xx + yy + 75));
      let tx = Math.cos(grain);
      let ty = Math.sin(grain);
      if (tx * gx + ty * gy < 0) {
        tx = -tx;
        ty = -ty;
      }
      tx = gx * (1 - coherence) + tx * coherence;
      ty = gy * (1 - coherence) + ty * coherence;
      const norm = Math.hypot(tx, ty);
      tx /= norm;
      ty /= norm;

      const deep = random() < 0.17;
      const length = (12 + 15 * random() + (deep ? 15 : 0)) * scale;
      const width = (2.1 + 4.2 * random() + (deep ? 3 : 0)) * scale;
      const lean = (random() - 0.5) * 1.4;
      const travel = 0.52 + 0.44 * random();
      const endX = x + length * tx;
      const endY = y + length * ty;
      const pad = Math.ceil(2 * width + 1);
      const top = Math.max(0, Math.floor(Math.min(y, endY)) - pad);
      const bottom = Math.min(h - 1, Math.ceil(Math.max(y, endY)) + pad);
      const left = Math.max(0, Math.floor(Math.min(x, endX)) - pad);
      const right = Math.min(w - 1, Math.ceil(Math.max(x, endX)) + pad);

      for (let py = top; py <= bottom; py++) {
        for (let px = left; px <= right; px++) {
          const dx = px - x;
          const dy = py - y;
          const t = (dx * tx + dy * ty) / length;
          if (t <= 0 || t >= 1) continue;
          const bow = t * (1 - t) * 4;
          const cross = (-dx * ty + dy * tx) / width - lean * bow;
          const envelope = clamp(1 - Math.abs(cross) / (0.45 + 0.69 * bow), 0, 1);
          const lift = t * (2 - t) * Math.min(1, (1 - t) * 5) * envelope * envelope * (3 - 2 * envelope);
          const n = py * w + px;
          const coverage = Math.round(255 * lift * lift);
          if (deep && envelope > 0) {
            const fold = t - 0.46 - 0.15 * cross * cross;
            const along = Math.max(0, 1 - (fold * fold) / 0.082);
            const edge = cross + (lean < 0 ? -0.26 : 0.26);
            const across = Math.max(0, 1 - (edge * edge) / 0.63);
            const shade = along * along * across * across;
            if (shade) underfur[n] = Math.max(underfur[n], Math.round(109 * shade * envelope));
          }
          if (!coverage) continue;
          weight[n] += coverage;
          const mix = coverage / weight[n];
          const k = 4 * n;
          const forward = lift * travel;
          const splay = forward * (lean * 1.36 + cross * 0.25);
          const ux = 128 + 124 * clamp(forward * tx - splay * ty, -1, 1);
          const uy = 128 + 124 * clamp(forward * ty + splay * tx, -1, 1);
          map[k + 1] = Math.round(map[k + 1] + (ux - map[k + 1]) * mix);
          map[k + 2] = Math.round(map[k + 2] + (uy - map[k + 2]) * mix);
          const ridge = 128 + 90 * lift * (0.22 - 1.42 * cross);
          map[k + 3] = Math.round(map[k + 3] + (ridge - map[k + 3]) * mix);
        }
      }
    }
  }
  for (let n = 0; n < underfur.length; n++) {
    if (underfur[n]) map[4 * n + 3] = Math.max(0, map[4 * n + 3] - underfur[n]);
  }
  return map;
}

function shortCoatTexture(
  data: Uint8ClampedArray,
  luma: Uint8Array,
  strand: Uint8Array,
  w: number,
  h: number
): Uint8Array {
  const map = new Uint8Array(4 * w * h);
  const radius = Math.max(1, Math.round(w * 0.003));
  const border = 2 * radius + 2;
  for (let y = 0; y < h; y++) {
    const side = clamp((y / h - 0.48) * 3.5, -1, 1);
    const length = Math.hypot(0.83, side);
    const tx = 0.83 / length;
    const ty = side / length;
    const along = Math.round(radius * tx) + w * Math.round(radius * ty);
    const cross = Math.round(-radius * ty) + w * Math.round(radius * tx);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const k = 4 * i;
      map[k] = strand[i];
      map[k + 1] = map[k + 2] = map[k + 3] = 128;
      if (x < border || x >= w - border || y < border || y >= h - border || data[k + 3] < 240) {
        continue;
      }
      if (
        data[(i + along) * 4 + 3] < 240 ||
        data[(i - along) * 4 + 3] < 240 ||
        data[(i + cross) * 4 + 3] < 240 ||
        data[(i - cross) * 4 + 3] < 240
      ) {
        continue;
      }
      const core = (2 * luma[i] + luma[i - along] + luma[i + along]) * 0.25;
      const left = (2 * luma[i - cross] + luma[i - cross - along] + luma[i - cross + along]) * 0.25;
      const right = (2 * luma[i + cross] + luma[i + cross - along] + luma[i + cross + along]) * 0.25;
      const range = 8 + 0.06 * core;
      const crest = clamp((core - 0.5 * (left + right)) / range, -1, 1);
      const slope = clamp((left - right) / (2 * range), -1, 1);
      const travel = 21 + 11 * crest;
      const splay = 8 * slope;
      map[k + 1] = Math.round(128 + travel * tx - splay * ty);
      map[k + 2] = Math.round(128 + travel * ty + splay * tx);
      const shade = 38 * crest + 12 * slope - 14;
      map[k + 3] = Math.round(128 + shade * (1 - 0.75 * clamp((core - 110) / 95, 0, 1)));
    }
  }
  return map;
}

function compileProgram(
  gl: WebGLRenderingContext,
  vertSrc: string,
  fragSrc: string,
  attribBindings: ReadonlyArray<readonly [number, string]>
): WebGLProgram {
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to create WebGL program");
  const shaders: Array<[number, string]> = [
    [gl.VERTEX_SHADER, vertSrc],
    [gl.FRAGMENT_SHADER, fragSrc],
  ];
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to create WebGL shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || "WebGL shader compile failed");
    }
    gl.attachShader(prog, shader);
    gl.deleteShader(shader);
  }
  for (const [index, name] of attribBindings) {
    gl.bindAttribLocation(prog, index, name);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) || "WebGL program link failed");
  }
  return prog;
}

function createShaderProgram(gl: WebGLRenderingContext): WebGLProgram {
  return compileProgram(
    gl,
    `attribute vec2 texel;attribute vec2 position;attribute vec2 lighting;attribute float lift;
varying vec2 uv;varying vec2 light;varying float raised;uniform vec4 rectangle;
void main(){uv=texel;light=lighting;raised=lift;gl_Position=vec4((rectangle.xy+position*rectangle.zw)*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}`,
    `precision mediump float;varying vec2 uv;varying vec2 light;varying float raised;
uniform sampler2D photo; uniform sampler2D fibres;
void main(){vec4 fur=texture2D(fibres,uv);
vec2 offset=(fur.gb-vec2(128./255.))*vec2(.030,.04868)*raised;
vec4 p=texture2D(photo,uv+offset);float nap=fur.r*2.-1.;
float ridge=(fur.a-128./255.)*.40*raised;
vec3 c=p.rgb*(1.+.92*light.x+ridge)+p.a*vec3(1.,.96,.90)*(.073*light.x-.027*light.y+abs(light.y)*(.012+.032*nap)+.015*max(-light.y,0.)*max(nap,0.));
gl_FragColor=vec4(clamp(c,vec3(0.),vec3(p.a)),p.a);}`,
    [
      [0, "texel"],
      [1, "position"],
      [2, "lighting"],
      [3, "lift"],
    ]
  );
}

function createTailProgram(gl: WebGLRenderingContext): WebGLProgram {
  return compileProgram(
    gl,
    `attribute vec2 aPos;attribute vec2 aUv;varying vec2 vUv;
void main(){vUv=aUv;gl_Position=vec4(aPos*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}`,
    `precision mediump float;varying vec2 vUv;uniform sampler2D tailPhoto;
void main(){gl_FragColor=texture2D(tailPhoto,vUv);}`,
    [
      [0, "aPos"],
      [1, "aUv"],
    ]
  );
}

/** 猫体曲面渲染器，封装 WebGL 纹理/缓冲和 CPU 2D 软件兜底。 */
export class CoatSurface {
  canvas: HTMLCanvasElement;
  cols: number;
  rows: number;
  inverseIterations = 3;
  uv: Float32Array;
  idx: Uint16Array;
  gl: WebGLRenderingContext | null;
  ctx: CanvasRenderingContext2D | null = null;
  output: HTMLCanvasElement | null = null;
  outCtx: CanvasRenderingContext2D | null = null;
  lost = false;
  img: LoadedPhoto | null = null;
  sw = 0;
  sh = 0;
  src: Uint8ClampedArray | null = null;
  strand: Uint8Array | null = null;
  locks: Uint8Array | null = null;
  coverage: AlphaCoverageMap | null = null;
  stillFrame: StillFrameCache | null = null;

  private bodyProg: WebGLProgram | null = null;
  private texelBuffer: WebGLBuffer | null = null;
  private xyBuffer: WebGLBuffer | null = null;
  private lightBuffer: WebGLBuffer | null = null;
  private liftBuffer: WebGLBuffer | null = null;
  private bodyIdxBuffer: WebGLBuffer | null = null;
  private rectLoc: WebGLUniformLocation | null = null;

  // WebGL 同通道猫尾条带管线（零 CPU 软光栅化、零 putImageData）
  private tailProg: WebGLProgram | null = null;
  private tailPosBuffer: WebGLBuffer | null = null;
  private tailUvBuffer: WebGLBuffer | null = null;
  private tailIdxBuffer: WebGLBuffer | null = null;
  private tailPosData: Float32Array | null = null;
  private tailUvData: Float32Array | null = null;
  private tailIdxCount = 0;
  private tailGridCols = 0;
  private tailGridRows = 0;
  private tailImage: LoadedPhoto | null = null;

  private frame: ImageData | null = null;
  private packed: Uint32Array | null = null;
  private outputStep = 4;
  private cs = 0;
  private rs = 0;
  private field: Float32Array | null = null;
  private readonly onContextLost: (event: Event) => void;
  private readonly onContextRestored: () => void;

  constructor(canvas: HTMLCanvasElement, cols: number, rows: number) {
    this.canvas = canvas;
    this.cols = cols;
    this.rows = rows;
    const grid = surfaceGrid(cols, rows);
    this.uv = grid.uv;
    this.idx = grid.idx;

    this.onContextLost = (e) => {
      e.preventDefault();
      this.lost = true;
    };
    this.onContextRestored = () => {
      this.lost = false;
      this.initGL();
      if (this.img) this.upload();
      if (this.tailImage) this.uploadTail(this.tailImage);
    };

    this.gl = canvas.getContext("webgl", {
      alpha: true,
      depth: false,
      stencil: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "low-power",
    });

    if (this.gl) {
      this.initGL();
      canvas.addEventListener("webglcontextlost", this.onContextLost);
      canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    } else {
      this.ctx = canvas.getContext("2d");
      this.output = document.createElement("canvas");
      this.outCtx = this.output.getContext("2d");
    }
  }

  initGL(): void {
    const gl = this.gl;
    if (!gl) return;
    const p = createShaderProgram(gl);
    this.bodyProg = p;
    gl.useProgram(p);
    const makeBuf = (data: Float32Array, mode: number): WebGLBuffer | null => {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, mode);
      return buf;
    };
    this.texelBuffer = makeBuf(this.uv, gl.STATIC_DRAW);
    this.xyBuffer = makeBuf(this.uv, gl.DYNAMIC_DRAW);
    this.lightBuffer = makeBuf(this.uv, gl.DYNAMIC_DRAW);
    this.liftBuffer = makeBuf(new Float32Array(this.uv.length / 2), gl.DYNAMIC_DRAW);
    this.bodyIdxBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIdxBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.idx, gl.STATIC_DRAW);
    this.rectLoc = gl.getUniformLocation(p, "rectangle");
    for (const [i, name] of (["photo", "fibres"] as const).entries()) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.uniform1i(gl.getUniformLocation(p, name), i);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
        gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
      }
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
        gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      }
    }

    // 初始化同上下文猫尾渲染管线（使用 TEXTURE2）
    const tp = createTailProgram(gl);
    this.tailProg = tp;
    gl.useProgram(tp);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.uniform1i(gl.getUniformLocation(tp, "tailPhoto"), 2);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
      gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    }
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    }
    this.tailPosBuffer = gl.createBuffer();
    this.tailUvBuffer = gl.createBuffer();
    this.tailIdxBuffer = gl.createBuffer();
    this.tailGridCols = 0;
    this.tailGridRows = 0;

    gl.useProgram(p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.clearColor(0, 0, 0, 0);
  }

  /** 将已缓存的猫皮表面数据直接恢复到渲染器并上传纹理（避免切回已浏览猫种时重复像素扫描）。 */
  applyPrepared(data: PreparedSurfaceData): void {
    this.img = data.img;
    this.stillFrame = null;
    this.sw = data.sw;
    this.sh = data.sh;
    this.src = data.src;
    this.strand = data.strand;
    this.locks = data.locks;
    this.coverage = data.coverage;
    if (this.gl) {
      if (!this.lost) this.upload();
    } else {
      this.frame = null;
    }
  }

  /** 上传猫尾纹理到 TEXTURE2，供同通道 WebGL 渲染使用。 */
  uploadTail(img: LoadedPhoto): void {
    this.tailImage = img;
    const gl = this.gl;
    if (!gl || this.lost) return;
    gl.activeTexture(gl.TEXTURE2);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  }

  setImage(
    img: LoadedPhoto,
    rasterWidth: number,
    longCoat: boolean,
    shortCoat = false,
    glAnalysisWidth = 970
  ): PreparedSurfaceData {
    this.img = img;
    this.stillFrame = null;
    const imgW = img instanceof HTMLImageElement ? img.naturalWidth || img.width : img.width;
    const imgH = img instanceof HTMLImageElement ? img.naturalHeight || img.height : img.height;
    const w = (this.sw = Math.min(imgW, this.gl ? glAnalysisWidth : rasterWidth));
    const h = (this.sh = Math.round((w * imgH) / imgW));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const cx = canvas.getContext("2d", { willReadFrequently: true });
    if (!cx) throw new Error("2D context unavailable for CoatSurface.setImage");
    cx.drawImage(img, 0, 0, w, h);
    const data = (this.src = cx.getImageData(0, 0, w, h).data);
    const strand = (this.strand = new Uint8Array(w * h));
    const luma = new Uint8Array(w * h);
    for (let i = 0; i < luma.length; i++) {
      const byte = i * 4;
      luma[i] = (2 * data[byte] + 5 * data[byte + 1] + data[byte + 2]) * 0.125;
    }
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const a = luma[i - w - 1];
        const b = luma[i + w + 1];
        const c = luma[i];
        strand[i] = 128 + 127 * clamp((2.1 * (c - 0.5 * (a + b)) + 0.65 * (b - a)) / (13 + 0.095 * c), -1, 1);
      }
    }
    if (shortCoat) {
      this.locks = shortCoatTexture(data, luma, strand, w, h);
    } else {
      this.locks = longCoat ? lockTexture(data, luma, strand, w, h) : null;
    }
    if (this.gl) {
      this.coverage = null;
      if (!this.lost) this.upload();
    } else {
      this.coverage = alphaCoverage(data, w, h);
      this.frame = null;
    }
    return {
      img,
      sw: this.sw,
      sh: this.sh,
      src: this.src,
      strand: this.strand,
      locks: this.locks,
      coverage: this.coverage,
    };
  }

  resizeOutput(displayWidth: number): void {
    if (!this.output || !this.outCtx) return;
    const width = Math.max(1, Math.min(this.sw, Math.ceil(displayWidth)));
    const height = Math.max(1, Math.round((width * this.sh) / this.sw));
    if (this.frame && this.frame.width === width && this.frame.height === height) return;
    this.output.width = width;
    this.output.height = height;
    this.frame = this.outCtx.createImageData(width, height);
    this.packed = new Uint32Array(this.frame.data.buffer);
    this.outputStep = Math.max(4, Math.round((SURFACE_TILE * width) / this.sw));
    this.cs = Math.ceil(width / this.outputStep) + 1;
    this.rs = Math.ceil(height / this.outputStep) + 1;
    this.field = new Float32Array(this.cs * this.rs * 5);
  }

  upload(): void {
    const gl = this.gl;
    if (!gl || !this.img) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.img);
    gl.activeTexture(gl.TEXTURE1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const format = this.locks ? gl.RGBA : gl.LUMINANCE;
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      format,
      this.sw,
      this.sh,
      0,
      format,
      gl.UNSIGNED_BYTE,
      this.locks || this.strand
    );
  }

  bodyMatches(
    view: ViewMetrics,
    xy: Float32Array,
    light: Float32Array,
    lift: Float32Array,
    hasRaised: boolean
  ): boolean {
    const frame = (this.stillFrame ??= {
      view: null,
      hasRaised: false,
      xy: new Float32Array(xy.length),
      light: new Float32Array(light.length),
      lift: new Float32Array(lift.length),
    });
    if (frame.view === view && frame.hasRaised === hasRaised) {
      const dx = 0.3 / (view.w * view.dpr);
      const dy = 0.3 / (view.h * view.dpr);
      let i = 0;
      for (; i < lift.length; i++) {
        const j = 2 * i;
        if (
          Math.abs(xy[j] - frame.xy[j]) > dx ||
          Math.abs(xy[j + 1] - frame.xy[j + 1]) > dy ||
          Math.abs(light[j] - frame.light[j]) > 0.0015 ||
          Math.abs(light[j + 1] - frame.light[j + 1]) > 0.003 ||
          (hasRaised && Math.abs(lift[i] - frame.lift[i]) > 0.0015)
        ) {
          break;
        }
      }
      if (i === lift.length) return true;
    }
    frame.view = view;
    frame.hasRaised = hasRaised;
    frame.xy.set(xy);
    frame.light.set(light);
    frame.lift.set(lift);
    return false;
  }

  private drawTailGL(
    gl: WebGLRenderingContext,
    view: ViewMetrics,
    tail: CatTail,
    socket: TailSocket
  ): void {
    const photo = tail.image;
    if (!photo || !this.tailProg || !this.tailPosBuffer || !this.tailUvBuffer || !this.tailIdxBuffer) {
      return;
    }
    const nodes = tail.nodes;
    const cols = nodes.length + 2;
    const photoW = photo instanceof HTMLImageElement ? photo.naturalWidth || photo.width : photo.width;
    const photoH = photo instanceof HTMLImageElement ? photo.naturalHeight || photo.height : photo.height;
    const rows = Math.floor(photoH / TAIL_BAND_HEIGHT) + 1;

    if (cols !== this.tailGridCols || rows !== this.tailGridRows || !this.tailPosData || !this.tailUvData) {
      this.tailGridCols = cols;
      this.tailGridRows = rows;
      const vertCount = cols * rows;
      this.tailPosData = new Float32Array(vertCount * 2);
      this.tailUvData = new Float32Array(vertCount * 2);
      const quadCount = (cols - 1) * (rows - 1);
      const indices = new Uint16Array(quadCount * 6);
      let k = 0;
      for (let j = 0; j < cols - 1; j++) {
        const baseA = j * rows;
        const baseB = (j + 1) * rows;
        for (let r = 0; r < rows - 1; r++) {
          const a0 = baseA + r;
          const a1 = baseA + r + 1;
          const b0 = baseB + r;
          const b1 = baseB + r + 1;
          indices[k++] = a0;
          indices[k++] = b0;
          indices[k++] = a1;
          indices[k++] = a1;
          indices[k++] = b0;
          indices[k++] = b1;
        }
      }
      this.tailIdxCount = indices.length;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.tailIdxBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tailPosBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.tailPosData, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tailUvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.tailUvData, gl.DYNAMIC_DRAW);
    }

    const pos = this.tailPosData;
    const uv = this.tailUvData;
    const invW = 1 / view.width;
    const invH = 1 / view.height;
    const invPhotoW = 1 / photoW;
    const invPhotoH = 1 / photoH;
    const vx = view.x;
    const vy = view.y;
    const vw = view.w;

    let ptr = 0;
    for (let j = -1; j <= nodes.length; j++) {
      const i = Math.max(0, Math.min(nodes.length - 1, j));
      const n = nodes[i];
      const a = nodes[Math.max(0, i - 1)];
      const b = nodes[Math.min(nodes.length - 1, i + 1)];
      const dx = b.u - a.u;
      const dy = b.v - a.v;
      const length = Math.hypot(dx, dy) || 1;
      const tx = dx / length;
      const ty = dy / length;
      const S = TAIL_STRIP_ORIGIN + n.arc * TAIL_PHOTO_WIDTH;
      const s = j < 0 ? 0 : j === nodes.length ? photoW : S;
      const ext = (s - S) / TAIL_PHOTO_WIDTH;
      const x = n.u + ext * tx;
      const y = n.v + ext * ty;
      const texU = s * invPhotoW;
      const seated = n.arc < 0.095;

      for (let r = 0; r < rows; r++) {
        const t = r * TAIL_BAND_HEIGHT;
        const across = (t - TAIL_HALF_WIDTH) / TAIL_PHOTO_WIDTH;
        const d = across * n.widthScale;
        const nap = n.furTravel * Math.min(1, Math.abs(across) / n.r);
        const px = x - d * ty + nap * tx;
        const py = y + d * tx + nap * ty;
        let u = px;
        let v = py;
        if (seated) {
          const out = socket.seat(i, across, ext, px, py);
          u = out[0];
          v = out[1];
        }
        pos[ptr] = (vx + u * vw) * invW;
        pos[ptr + 1] = (vy + v * vw) * invH;
        uv[ptr] = texU;
        uv[ptr + 1] = t * invPhotoH;
        ptr += 2;
      }
    }

    gl.useProgram(this.tailProg);
    gl.disableVertexAttribArray(2);
    gl.disableVertexAttribArray(3);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tailPosBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tailUvBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, uv);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.tailIdxBuffer);
    gl.drawElements(gl.TRIANGLES, this.tailIdxCount, gl.UNSIGNED_SHORT, 0);
  }

  draw(
    view: ViewMetrics,
    xy: Float32Array,
    light: Float32Array,
    lift: Float32Array,
    hasRaised = true,
    tailOnly = false,
    tail?: CatTail,
    socket?: TailSocket
  ): void {
    if (!this.img || this.lost || !view.width || !view.height) return;
    const { width, height, x = 0, y = 0, w = width, h = height } = view;
    const dpr = view.dpr || 1;
    const canvas = this.canvas;
    const tw = Math.max(1, Math.round(width * dpr));
    const th = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const gl = this.gl;
    if (gl && this.bodyProg) {
      gl.viewport(0, 0, tw, th);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // 先在同一 WebGL 帧缓冲绘制猫尾条带，再叠加猫身网格（彻底消除 2D 软光栅与中转层拷贝）
      if (tail && socket) {
        this.drawTailGL(gl, view, tail, socket);
      }

      gl.useProgram(this.bodyProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.texelBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.xyBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, xy);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.lightBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, light);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

      if (this.locks) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.liftBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, lift);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
      } else {
        gl.disableVertexAttribArray(3);
        gl.vertexAttrib1f(3, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bodyIdxBuffer);
      gl.uniform4f(this.rectLoc, x / width, y / height, w / width, h / height);
      gl.drawElements(gl.TRIANGLES, this.idx.length, gl.UNSIGNED_SHORT, 0);
    } else if (this.ctx && this.output) {
      if (tailOnly) {
        if (this.bodyMatches(view, xy, light, lift, hasRaised)) return;
      } else if (this.stillFrame) {
        this.stillFrame.view = null;
      }
      this.resizeOutput(w * dpr);
      this.warp(xy, light, hasRaised ? lift : null);
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, tw, th);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.drawImage(this.output, x, y, w, h);
    }
  }

  sample(data: Float32Array, u: number, v: number, k: number, stride = 2): number {
    const gx = clamp(u * this.cols, 0, this.cols - 0.00001);
    const gy = clamp(v * this.rows, 0, this.rows - 0.00001);
    const x = gx | 0;
    const y = gy | 0;
    const fx = gx - x;
    const fy = gy - y;
    const a = stride * (y * (this.cols + 1) + x) + k;
    const b = a + stride * (this.cols + 1);
    const t = data[a] + (data[a + stride] - data[a]) * fx;
    const bot = data[b] + (data[b + stride] - data[b]) * fx;
    return t + (bot - t) * fy;
  }

  private warp(xy: Float32Array, light: Float32Array, lift: Float32Array | null): void {
    if (!this.frame || !this.packed || !this.field || !this.src || !this.strand || !this.coverage || !this.outCtx) {
      return;
    }
    const w = this.sw;
    const h = this.sh;
    const step = this.outputStep;
    const cs = this.cs;
    const rs = this.rs;
    const f = this.field;
    const width = this.frame.width;
    const height = this.frame.height;
    const locks = lift && this.locks ? this.locks : null;

    for (let row = 0; row < rs; row++) {
      for (let col = 0; col < cs; col++) {
        const index = (row * cs + col) * 5;
        const U = (col * step + 0.5) / width;
        const V = (row * step + 0.5) / height;
        let u = U;
        let v = V;
        for (let n = 0; n < this.inverseIterations; n++) {
          const px = this.sample(xy, u, v, 0);
          const py = this.sample(xy, u, v, 1);
          u += U - px;
          v += V - py;
          if (Math.abs(U - px) + Math.abs(V - py) < 0.0001) break;
        }
        f[index] = u * w - 0.5;
        f[index + 1] = v * h - 0.5;
        f[index + 2] = this.sample(light, u, v, 0);
        f[index + 3] = this.sample(light, u, v, 1);
        f[index + 4] = locks && lift ? this.sample(lift, u, v, 0, 1) : 0;
      }
    }

    const data = this.frame.data;
    const src = this.src;
    const strand = this.strand;
    this.packed.fill(0);

    for (let j = 0; j < rs - 1; j++) {
      for (let i = 0; i < cs - 1; i++) {
        const a = 5 * (j * cs + i);
        const b = a + 5;
        const c = a + 5 * cs;
        const d = c + 5;
        const peakLift = locks ? Math.max(f[a + 4], f[b + 4], f[c + 4], f[d + 4]) : 0;
        const margin = peakLift * w * 0.016;
        const minX = Math.min(f[a], f[b], f[c], f[d]) - margin;
        const minY = Math.min(f[a + 1], f[b + 1], f[c + 1], f[d + 1]) - margin;
        const maxX = Math.max(f[a], f[b], f[c], f[d]) + margin;
        const maxY = Math.max(f[a + 1], f[b + 1], f[c + 1], f[d + 1]) + margin;
        const coverage = coverageAt(this.coverage, minX, minY, maxX, maxY);
        if (!coverage) continue;

        const interior = coverage === 255 && minX > 0 && minY > 0 && maxX < w - 1 && maxY < h - 1;
        const shifted = peakLift > 0.001;
        const hasNap = Boolean(f[a + 3] || f[b + 3] || f[c + 3] || f[d + 3]);
        const left = i * step;
        const endX = Math.min(left + step, width);
        const top = j * step;
        const endY = Math.min(top + step, height);

        for (let y = top; y < endY; y++) {
          const q = (y - top) / step;
          let sx = f[a] + (f[c] - f[a]) * q;
          let sy = f[a + 1] + (f[c + 1] - f[a + 1]) * q;
          let lit = f[a + 2] + (f[c + 2] - f[a + 2]) * q;
          let nap = f[a + 3] + (f[c + 3] - f[a + 3]) * q;
          const dx = (f[b] + (f[d] - f[b]) * q - sx) / step;
          const dy = (f[b + 1] + (f[d + 1] - f[b + 1]) * q - sy) / step;
          const dl = (f[b + 2] + (f[d + 2] - f[b + 2]) * q - lit) / step;
          const dn = (f[b + 3] + (f[d + 3] - f[b + 3]) * q - nap) / step;
          let raised = f[a + 4] + (f[c + 4] - f[a + 4]) * q;
          const dr = (f[b + 4] + (f[d + 4] - f[b + 4]) * q - raised) / step;
          let dest = 4 * (y * width + left);

          for (
            let x = left;
            x < endX;
            x++, dest += 4, sx += dx, sy += dy, lit += dl, nap += dn, raised += dr
          ) {
            if (!interior && (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1)) continue;
            let u = sx;
            let v = sy;
            let ridge = 0;
            const p = (sy | 0) * w + (sx | 0);
            if (locks && shifted && raised > 0.001) {
              const n = 4 * p;
              const m = n + w * 4;
              const fx = sx - (sx | 0);
              const fy = sy - (sy | 0);
              const gain = (raised * w * 0.03) / 255;
              const ca = (1 - fx) * (1 - fy);
              const cb = fx * (1 - fy);
              const cc = (1 - fx) * fy;
              const cd = fx * fy;
              u += (locks[n + 1] * ca + locks[n + 5] * cb + locks[m + 1] * cc + locks[m + 5] * cd - 128) * gain;
              v += (locks[n + 2] * ca + locks[n + 6] * cb + locks[m + 2] * cc + locks[m + 6] * cd - 128) * gain;
              ridge =
                (locks[n + 3] * ca + locks[n + 7] * cb + locks[m + 3] * cc + locks[m + 7] * cd - 128) *
                (0.4 / 255) *
                raised;
              if (!interior && (u < 0 || v < 0 || u >= w - 1 || v >= h - 1)) continue;
            }
            const X = u | 0;
            const Y = v | 0;
            const n = 4 * (Y * w + X);
            const m = n + 4 * w;
            const fx = u - X;
            const fy = v - Y;
            if (!interior && !(src[n + 3] | src[n + 7] | src[m + 3] | src[m + 7])) continue;
            const gain = 1 + 0.92 * lit + ridge;
            const add = 18.62 * lit + (hasNap ? nap * napFactor[strand[p] + (nap < 0 ? 256 : 0)] : 0);
            data[dest] = sampleChannel(src, n, m, fx, fy) * gain + add;
            data[dest + 1] = sampleChannel(src, n + 1, m + 1, fx, fy) * gain + add;
            data[dest + 2] = sampleChannel(src, n + 2, m + 2, fx, fy) * gain + add;
            data[dest + 3] = interior ? 255 : sampleChannel(src, n + 3, m + 3, fx, fy);
          }
        }
      }
    }
    this.outCtx.putImageData(this.frame, 0, 0);
  }

  /** 移除 WebGL 上下文事件监听。 */
  destroy(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
  }
}
