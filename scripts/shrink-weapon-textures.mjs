/**
 * 压缩武器 GLB 的内嵌贴图。
 *
 * ── 为什么需要 ──
 * 五件武器共 36MB，而角色本体只有 6MB。体积几乎全在贴图上：Rodin 出的是
 * 4096² 的 PBR 套图（albedo + 法线 + 金属粗糙度），一件三张就 7MB 起。
 * 而武器在屏幕上通常只有一两百像素高 —— 4K 贴图的细节一个都看不见。
 *
 * ── 为什么不用 compact-glb.mjs ──
 * 那个脚本回收的是**没人引用的 bufferView**（重烘动画留下的死数据）。
 * 这里的字节全都被引用着，一个都回收不掉。两个脚本解决的是不同的问题，
 * 不该合并 —— 合并之后"为什么这次没压出来"会变得难以定位。
 *
 * 做法：把每张贴图解码 → 降采样到目标边长 → 重编码为 JPEG（法线图保留 PNG，
 * JPEG 的块效应在法线上会变成可见的表面波纹）→ 重打包 bin。
 *
 * 用法:
 *   node scripts/shrink-weapon-textures.mjs [--size=1024] [--quality=82] [--dry]
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* 目录和文件名可以覆盖 —— Boss 的资产是同一个来源（Rodin 的 4K PBR 套图）、
   同一个毛病，没道理复制一份脚本出来各自漂移。
     --dir=../tools/mocap/bosses  --files=arena-rigged.glb,belfry-rigged.glb
   都省略时保持原行为：压 public/models/weapons 下那五件武器。 */
const dirArg = process.argv.find((a) => a.startsWith("--dir="))?.slice(6);
const DIR = resolve(import.meta.dirname, dirArg ?? "../public/models/weapons");
const filesArg = process.argv.find((a) => a.startsWith("--files="))?.slice(8);
const FILES = filesArg
  ? filesArg.split(",").map((s) => s.trim()).filter(Boolean)
  : ["qianren.glb", "zhuque.glb", "guanri.glb", "fuyou.glb", "zhenyue.glb"];
const SIZE = Number(process.argv.find((a) => a.startsWith("--size="))?.slice(7) ?? 1024);
const QUALITY = Number(process.argv.find((a) => a.startsWith("--quality="))?.slice(10) ?? 82);
const DRY = process.argv.includes("--dry");

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`不是 GLB: ${path}`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const binLen = buf.readUInt32LE(20 + jsonLen);
  const bin = buf.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + binLen);
  return { json, bin };
}

function writeGlb(path, json, bin) {
  const jsonText = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonText.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonText, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(out, 20);
  const binStart = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binStart);
  out.writeUInt32LE(0x004e4942, binStart + 4);
  binChunk.copy(out, binStart + 8);
  writeFileSync(path, out);
}

/** 用 Python + Pillow 降采样。项目里已经在用 Pillow 拼联系表，不引入新依赖 */
function shrink(buffer, ext, keepPng) {
  const inPath = join(tmpdir(), `wtex-in.${ext}`);
  const outPath = join(tmpdir(), `wtex-out.${keepPng ? "png" : "jpg"}`);
  writeFileSync(inPath, buffer);
  const script = `
from PIL import Image
im = Image.open(r"${inPath}")
w, h = im.size
m = max(w, h)
if m > ${SIZE}:
    k = ${SIZE} / m
    im = im.resize((max(1, int(w * k)), max(1, int(h * k))), Image.LANCZOS)
if ${keepPng ? "True" : "False"}:
    im.save(r"${outPath}", "PNG", optimize=True)
else:
    im.convert("RGB").save(r"${outPath}", "JPEG", quality=${QUALITY}, optimize=True)
print(im.size[0], im.size[1])
`;
  const res = execFileSync("python", ["-c", script], { encoding: "utf8" });
  return { data: readFileSync(outPath), dims: res.trim(), mime: keepPng ? "image/png" : "image/jpeg" };
}

let totalBefore = 0;
let totalAfter = 0;

for (const name of FILES) {
  const path = resolve(DIR, name);
  if (!existsSync(path)) continue;
  const before = readFileSync(path).length;
  totalBefore += before;
  const { json, bin } = readGlb(path);
  const images = json.images ?? [];
  if (!images.length) {
    console.log(`${name}: 没有内嵌贴图，跳过`);
    totalAfter += before;
    continue;
  }

  /* 哪些贴图是法线图：从 materials 里找 normalTexture 指向的那些。
   * 法线不能转 JPEG —— 块效应在法线上会变成表面上可见的波纹，
   * 而 albedo 上同样的压缩几乎看不出来。 */
  const normalImages = new Set();
  for (const mat of json.materials ?? []) {
    const ti = mat.normalTexture?.index;
    if (ti === undefined) continue;
    const src = json.textures?.[ti]?.source;
    if (src !== undefined) normalImages.add(src);
  }

  const chunks = [];
  let offset = 0;
  const newViews = [];
  // 先原样搬运所有非图片的 bufferView，保持 accessor 索引不变
  const imageViews = new Map();
  images.forEach((img, i) => {
    if (img.bufferView !== undefined) imageViews.set(img.bufferView, i);
  });

  for (let vi = 0; vi < json.bufferViews.length; vi += 1) {
    const view = json.bufferViews[vi];
    const start = view.byteOffset ?? 0;
    let data = bin.subarray(start, start + view.byteLength);
    const imgIndex = imageViews.get(vi);
    if (imgIndex !== undefined) {
      const img = images[imgIndex];
      const ext = (img.mimeType ?? "image/png").includes("png") ? "png" : "jpg";
      const keepPng = normalImages.has(imgIndex);
      const shrunk = shrink(data, ext, keepPng);
      if (shrunk.data.length < data.length) {
        console.log(
          `  ${name} 贴图#${imgIndex} ${keepPng ? "法线" : "彩色"} ` +
            `${(data.length / 1024).toFixed(0)}KB → ${(shrunk.data.length / 1024).toFixed(0)}KB (${shrunk.dims})`
        );
        data = shrunk.data;
        img.mimeType = shrunk.mime;
      }
    }
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad, 0));
      offset += pad;
    }
    newViews.push({ ...view, byteOffset: offset, byteLength: data.length });
    chunks.push(Buffer.from(data));
    offset += data.length;
  }

  json.bufferViews = newViews;
  const newBin = Buffer.concat(chunks);
  json.buffers = [{ byteLength: newBin.length }];

  if (!DRY) writeGlb(path, json, newBin);
  const after = 12 + 8 + Buffer.from(JSON.stringify(json)).length + 8 + newBin.length;
  totalAfter += after;
  console.log(
    `${name}: ${(before / 1024 / 1024).toFixed(2)}MB → ${(after / 1024 / 1024).toFixed(2)}MB` +
      ` (−${(100 - (after / before) * 100).toFixed(0)}%)${DRY ? " [dry]" : ""}`
  );
}

console.log(
  `\n合计 ${(totalBefore / 1024 / 1024).toFixed(1)}MB → ${(totalAfter / 1024 / 1024).toFixed(1)}MB` +
    `（−${(100 - (totalAfter / totalBefore) * 100).toFixed(0)}%）`
);
console.log("压完必须重跑 node scripts/verify-weapons.mjs —— 这是直接动二进制");
