/**
 * 最小 PNG 解码器 —— 只为验收脚本读回自己刚截的图。
 *
 * ── 为什么不装依赖 ──
 * 只有验收脚本需要它，而 Playwright 截出来的 PNG 格式是固定的
 * （8 位、RGBA 或 RGB、非隔行）。为这一个用途引入 sharp（带原生二进制）
 * 或 pngjs 不划算。这里只支持那一种情况，遇到别的直接抛错而不是猜。
 *
 * ── 为什么必须真的解码 ──
 * 上一版验收在页面里用 `drawImage(webglCanvas)` 读像素，而渲染器没开
 * `preserveDrawingBuffer`，读回来永远是空图 —— 空图被判成"全黑"，
 * 于是脚本给出了一个看起来很像样、实际上完全虚构的测量结果。
 * 从截图解码没有这个问题：那是合成器输出的真实画面。
 */

import { inflateSync } from "node:zlib";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Paeth 预测器，PNG 规范 9.4 —— 逐字节抄规范，不要手推。 */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * @param {Buffer} buffer PNG 字节
 * @returns {{width:number,height:number,data:Uint8Array}} data 恒为 RGBA
 */
export function decodePng(buffer) {
  for (let i = 0; i < SIGNATURE.length; i += 1) {
    if (buffer[i] !== SIGNATURE[i]) throw new Error("不是 PNG");
  }

  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idat = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;   // length + type + data + crc
  }

  if (depth !== 8) throw new Error(`只支持 8 位色深，收到 ${depth}`);
  if (interlace !== 0) throw new Error("不支持隔行 PNG");
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的 colorType ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  const line = new Uint8Array(stride);
  const prev = new Uint8Array(stride);

  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src]; src += 1;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[src + x];
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let restored;
      switch (filter) {
        case 0: restored = value; break;
        case 1: restored = value + a; break;
        case 2: restored = value + b; break;
        case 3: restored = value + ((a + b) >> 1); break;
        case 4: restored = value + paeth(a, b, c); break;
        default: throw new Error(`未知的行滤波器 ${filter}`);
      }
      line[x] = restored & 0xff;
    }
    src += stride;

    for (let x = 0; x < width; x += 1) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels >= 3) {
        out[d] = line[s]; out[d + 1] = line[s + 1]; out[d + 2] = line[s + 2];
        out[d + 3] = channels === 4 ? line[s + 3] : 255;
      } else {                       // 灰度 / 灰度+alpha
        out[d] = out[d + 1] = out[d + 2] = line[s];
        out[d + 3] = channels === 2 ? line[s + 1] : 255;
      }
    }
    prev.set(line);
  }

  return { width, height, data: out };
}
