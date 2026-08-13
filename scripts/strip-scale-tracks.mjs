/**
 * 剥掉 GLB 动画里的**恒等 scale 轨道**。
 *
 * ── 为什么需要这个 ──
 * 「不影响骨骼的重塑」的做法之一是写 `bone.scale`（放宽肩、缩小头），
 * 骨骼名和 rest TRS 都不动，所以重定向出来的 clip 照样能用。
 *
 * 但 Tripo 的 preset 动作（idle / walk）**每根骨骼都带一条 scale 轨道**，
 * 42 条，值全是 1。AnimationMixer 每帧把它们采样回骨骼上，于是
 * 手写的缩放在下一帧就被覆盖成 1 —— 表现是「重塑代码跑了但一点效果都没有」，
 * 而且不报任何错。实测就是这样：验证脚本报「缩放骨骼 0 根」，
 * 而外挂件（Object3D 子节点，mixer 不碰）好端端地生效了。
 *
 * 这些轨道全是恒等值（实测最大偏离 1 是 4e-6 的浮点噪声），删掉不损失任何动画。
 * 重定向产出的 clip 本来就不写 scale，所以只有 preset 动作需要处理。
 *
 * ── 为什么不在运行时每帧重写 ──
 * 那是在和 mixer 抢同一个属性，顺序敏感（必须在 mixer.update 之后），
 * 而且每帧多 42 次写入。从源头删掉是一次性的、无歧义的。
 *
 * 用法:
 *   node scripts/strip-scale-tracks.mjs ../public/models/boss.glb
 *
 * 删完记得跑 compact-glb.mjs 回收 accessor，再跑 validate-glb.mjs。
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const TARGET = resolve(import.meta.dirname, process.argv[2] ?? "../public/models/boss.glb");
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

const buf = readFileSync(TARGET);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("不是 GLB");
const total = buf.readUInt32LE(8);
let offset = 12;
let json = null;
let bin = Buffer.alloc(0);
while (offset < total) {
  const length = buf.readUInt32LE(offset);
  const type = buf.readUInt32LE(offset + 4);
  offset += 8;
  const slice = buf.subarray(offset, offset + length);
  if (type === JSON_CHUNK) json = JSON.parse(slice.toString("utf8"));
  else if (type === BIN_CHUNK) bin = Buffer.from(slice);
  offset += length;
}

function readFloats(accessorIndex) {
  const a = json.accessors[accessorIndex];
  const v = json.bufferViews[a.bufferView];
  const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const n = a.count * TYPE_COUNT[a.type];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = bin.readFloatLE(start + i * 4);
  return out;
}

console.log(`目标: ${TARGET}`);
let removed = 0;
let kept = 0;

for (const anim of json.animations ?? []) {
  const before = anim.channels.length;
  anim.channels = anim.channels.filter((c) => {
    if (c.target.path !== "scale") return true;
    /* **只删恒等的**。真带缩放动画的轨道必须留下 —— 直接按 path 全删
       会静默删掉真实动画，那种 bug 极难发现（模型只是"看起来不太对"）。 */
    const values = readFloats(anim.samplers[c.sampler].output);
    let maxDev = 0;
    for (const v of values) maxDev = Math.max(maxDev, Math.abs(v - 1));
    if (maxDev > 1e-3) {
      kept += 1;
      console.log(`  保留 ${anim.name} 的一条 scale 轨道（最大偏离 ${maxDev.toFixed(4)}，是真实动画）`);
      return true;
    }
    removed += 1;
    return false;
  });
  console.log(`  ${anim.name.padEnd(8)} 通道 ${before} → ${anim.channels.length}`);
}

console.log(`\n删除恒等 scale 轨道 ${removed} 条${kept ? `，保留真实缩放轨道 ${kept} 条` : ""}`);

/* sampler 和 accessor 留着不清 —— compact-glb.mjs 会回收，
   这里不做半吊子的手工 GC（手工 GC 要重排所有索引，最容易出错的一步）。 */
const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]);
const outTotal = 12 + 8 + jsonChunk.length + (binChunk.length ? 8 + binChunk.length : 0);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(outTotal, 8);
const jh = Buffer.alloc(8);
jh.writeUInt32LE(jsonChunk.length, 0);
jh.writeUInt32LE(JSON_CHUNK, 4);
const bh = Buffer.alloc(8);
bh.writeUInt32LE(binChunk.length, 0);
bh.writeUInt32LE(BIN_CHUNK, 4);
writeFileSync(TARGET, Buffer.concat([header, jh, jsonChunk, bh, binChunk]));

console.log(`已写回 ${TARGET}`);
console.log("务必接着跑: node scripts/compact-glb.mjs <同一路径> && node scripts/validate-glb.mjs <同一路径>");
