/**
 * 把多个 animate_rig 产物里的动画合并进一个 GLB，并把根骨位移规范化。
 *
 * 前置条件：所有源文件骨架一致（先跑 check-skeletons.mjs 确认）。
 *
 * 根骨位移要处理两件事，缺一个都会在运行时表现成「一动就滑走」：
 *
 *  1. 去漂移 —— Tripo 把前进位移烘在 Hip 上（walk 漂 1.51、run 漂 2.95）。
 *     位移由代码驱动时这会叠加成走一步滑两步。按时间比例减掉首尾连线，
 *     不清零整条轨道 —— 清零会连走路的上下起伏一起杀掉。
 *
 *  2. 水平归中 —— 各 clip 的 Hip 基准值互不相同（run 比 idle 水平偏 0.53
 *     模型单位 ≈ 0.96 米）。混合时基准差会被插值成一次滑行。把水平分量
 *     按均值归零，**竖直分量保留** —— hurt 的 Hip 低 0.45 是倒地动作本身。
 *
 * 只对根骨做这些。子骨的 translation 是骨长，动了就毁骨架。
 *
 * 用法:
 *   node scripts/merge-clips.mjs                      # 角色（默认）
 *   node scripts/merge-clips.mjs --preset enemy:stele # 敌人
 *
 * 产物: public/models/mecha.glb 或 public/models/enemies/<名字>.glb
 *
 * ── 敌人为什么也走这里 ──
 * Tripo 的 animate_rig 一次只能绑一条 preset 动作，四条动作就是四个 4.5MB
 * 的 GLB，而里面 99% 是同一份网格和贴图。合并之后每个敌人一个文件、
 * 三个敌人共 14MB，而不是 54MB。骨架同一（都是同一个模型绑的），
 * 所以这里的按名字对齐通道天然成立。
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ENEMY_DIR = resolve(import.meta.dirname, "../backup/enemy-clips");

/** 敌人：底模是已经带 idle 的那一个，再并进 walk / slash / hurt */
function enemyPreset(name) {
  return {
    dir: resolve(import.meta.dirname, "../public/models/enemies"),
    base: `${name}.glb`,
    output: resolve(import.meta.dirname, `../public/models/enemies/${name}.glb`),
    baseClipName: "idle",
    sources: [
      { file: resolve(ENEMY_DIR, `${name}-walk.glb`), name: "walk" },
      { file: resolve(ENEMY_DIR, `${name}-slash.glb`), name: "slash" },
      { file: resolve(ENEMY_DIR, `${name}-hurt.glb`), name: "hurt" },
    ],
  };
}

const CHARACTER = {
  dir: resolve(import.meta.dirname, "../../tools/mocap/models"),
  base: "v4-rigged.glb",
  output: resolve(import.meta.dirname, "../public/models/mecha.glb"),
  baseClipName: "idle",
  sources: [
    { file: "v4-walk.glb", name: "walk" },
    { file: "v4-run.glb", name: "run" },
  ],
};

/**
 * Boss：底模是已经带 idle 的绑骨产物，再并进 walk。
 *
 * 三条招式（b_slam / b_sweep / b_charge）**不从这里进** —— 它们走动捕，
 * 由 retarget-bvh.mjs 直接写进产物 GLB 的 animations。这里只负责把
 * Tripo 的 preset 循环动作合并好，给重定向准备一个干净的底模。
 */
const BOSS = {
  dir: resolve(import.meta.dirname, "../tools/mocap/boss"),
  base: "boss-rigged-idle.glb",
  output: resolve(import.meta.dirname, "../public/models/boss.glb"),
  baseClipName: "idle",
  sources: [{ file: "boss-anim-walk.glb", name: "walk" }],
};

const presetArg = process.argv.includes("--preset")
  ? process.argv[process.argv.indexOf("--preset") + 1]
  : null;
const preset = presetArg?.startsWith("enemy:")
  ? enemyPreset(presetArg.slice("enemy:".length))
  : presetArg === "boss"
    ? BOSS
    : CHARACTER;

const MODELS_DIR = preset.dir;
const OUTPUT = preset.output;
const BASE = preset.base;
const SOURCES = preset.sources;
const BASE_CLIP_NAME = preset.baseClipName;

/** 只有这些骨骼的 translation 代表「位置」，可以规范化 */
const ROOT_BONES = new Set(["Armature", "Root", "Hip"]);

const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path} 不是 GLB`);
  const total = buf.readUInt32LE(8);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < total) {
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    offset += 8;
    const slice = buf.subarray(offset, offset + length);
    if (type === JSON_CHUNK) json = JSON.parse(slice.toString("utf8"));
    else if (type === BIN_CHUNK) bin = Buffer.from(slice);
    offset += length;
  }
  if (!json) throw new Error(`${path} 缺少 JSON chunk`);
  return { json, bin: bin ?? Buffer.alloc(0) };
}

function writeGlb(path, json, bin) {
  const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]);

  const total = 12 + 8 + jsonChunk.length + (binChunk.length ? 8 + binChunk.length : 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);

  const parts = [header];
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(JSON_CHUNK, 4);
  parts.push(jsonHeader, jsonChunk);
  if (binChunk.length) {
    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(binChunk.length, 0);
    binHeader.writeUInt32LE(BIN_CHUNK, 4);
    parts.push(binHeader, binChunk);
  }

  writeFileSync(path, Buffer.concat(parts));
  return total;
}

const base = readGlb(resolve(MODELS_DIR, BASE));
const baseJson = base.json;
let baseBin = base.bin;

baseJson.animations ??= [];
baseJson.accessors ??= [];
baseJson.bufferViews ??= [];

const nodeIndexByName = new Map();
baseJson.nodes.forEach((node, index) => {
  if (node.name !== undefined) nodeIndexByName.set(node.name, index);
});

function readFloats(json, bin, accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * TYPE_COUNT[accessor.type];
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = bin.readFloatLE(start + i * 4);
  return out;
}

/** 把 Float32 数据追加进底模 BIN，建 bufferView + accessor，返回索引 */
function appendFloats(data, type) {
  const pad = (4 - (baseBin.length % 4)) % 4;
  if (pad) baseBin = Buffer.concat([baseBin, Buffer.alloc(pad, 0)]);
  const byteOffset = baseBin.length;
  const bytes = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  baseBin = Buffer.concat([baseBin, bytes]);
  baseJson.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length });
  baseJson.accessors.push({
    bufferView: baseJson.bufferViews.length - 1,
    componentType: 5126,
    count: data.length / TYPE_COUNT[type],
    type,
  });
  return baseJson.accessors.length - 1;
}

/**
 * 竖直轴 = 该骨骼 rest 平移里绝对值最大的分量。
 * Hip 的 rest 平移是 (0, 0, 0.586) 且实测世界高度 0.586，故其局部 Z 对应世界竖直。
 * 不硬编码，从数据推，换模型也不会错。
 */
function verticalAxisOf(node) {
  const t = node?.translation ?? [0, 0, 0];
  const abs = t.map(Math.abs);
  const max = Math.max(...abs);
  return max < 1e-6 ? 1 : abs.indexOf(max);
}

/** 去漂移 + 水平归中，返回新数组与日志 */
function normalizeRootTrack(times, values, verticalAxis) {
  const n = times.length;
  const out = Float32Array.from(values);
  const notes = [];
  if (n < 2) return { values: out, notes };

  // 1. 去漂移：按时间比例减掉首尾连线
  const delta = [0, 1, 2].map((k) => out[(n - 1) * 3 + k] - out[k]);
  const drift = Math.hypot(...delta);
  const span = times[n - 1] - times[0];
  if (drift > 0.01 && span > 1e-6) {
    for (let i = 0; i < n; i += 1) {
      const k = (times[i] - times[0]) / span;
      for (let c = 0; c < 3; c += 1) out[i * 3 + c] -= delta[c] * k;
    }
    notes.push(`去漂移 ${drift.toFixed(4)}`);
  }

  // 2. 水平归中：竖直轴不动
  const mean = [0, 0, 0];
  for (let i = 0; i < n; i += 1) for (let c = 0; c < 3; c += 1) mean[c] += out[i * 3 + c];
  for (let c = 0; c < 3; c += 1) mean[c] /= n;

  let shifted = 0;
  for (let c = 0; c < 3; c += 1) {
    if (c === verticalAxis) continue;
    if (Math.abs(mean[c]) < 1e-4) continue;
    for (let i = 0; i < n; i += 1) out[i * 3 + c] -= mean[c];
    shifted = Math.hypot(shifted, mean[c]);
  }
  if (shifted > 1e-4) notes.push(`水平归中 ${shifted.toFixed(4)}`);

  return { values: out, notes };
}

/**
 * 规范化一条动画里的根骨位移轨道。samplerOutput 会被重指向新 accessor。
 * srcJson/srcBin 用于读原始数据；写总是写进底模。
 */
function normalizeAnimation(animation, srcJson, srcBin, resolveNodeName) {
  const log = [];
  const done = new Set();
  for (const channel of animation.channels) {
    if (channel.target.path !== "translation") continue;
    const boneName = resolveNodeName(channel.target.node);
    if (!ROOT_BONES.has(boneName)) continue;
    if (done.has(channel.sampler)) continue;
    done.add(channel.sampler);

    const sampler = animation.samplers[channel.sampler];
    const times = readFloats(srcJson, srcBin, sampler.input);
    const raw = readFloats(srcJson, srcBin, sampler.output);
    const axis = verticalAxisOf(srcJson.nodes[channel.target.node]);
    const { values, notes } = normalizeRootTrack(times, raw, axis);
    if (!notes.length) continue;

    sampler.output = appendFloats(values, "VEC3");
    log.push(`${boneName}(竖轴${"XYZ"[axis]}) ${notes.join(" + ")}`);
  }
  return log;
}

/* ------------------------------------------------ 底模自带的 idle */
if (baseJson.animations[0]) {
  const animation = baseJson.animations[0];
  console.log(`底模自带 "${animation.name}" → 改名 "${BASE_CLIP_NAME}"`);
  animation.name = BASE_CLIP_NAME;
  // 底模的 idle 也必须一起规范化 —— 否则它与 walk/run 的基准仍然对不上
  const snapshot = baseBin;
  const log = normalizeAnimation(animation, baseJson, snapshot, (i) => baseJson.nodes[i]?.name);
  console.log(`+ ${BASE_CLIP_NAME.padEnd(6)} ← ${BASE}  ${animation.channels.length} 通道` +
    (log.length ? `  [${log.join(" / ")}]` : ""));
}

/* --------------------------------------------------- 逐个源文件 */
function importAccessor(srcJson, srcBin, accessorIndex, cache) {
  if (cache.has(accessorIndex)) return cache.get(accessorIndex);
  const accessor = srcJson.accessors[accessorIndex];
  const view = srcJson.bufferViews[accessor.bufferView];
  const elementBytes = COMPONENT_BYTES[accessor.componentType] * TYPE_COUNT[accessor.type];
  if (view.byteStride && view.byteStride !== elementBytes) {
    throw new Error(`accessor ${accessorIndex} 带非紧包 byteStride`);
  }
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const byteLength = elementBytes * accessor.count;
  const data = srcBin.subarray(start, start + byteLength);
  if (data.length !== byteLength) {
    throw new Error(`accessor ${accessorIndex} 数据越界：期望 ${byteLength} 实得 ${data.length}`);
  }

  const pad = (4 - (baseBin.length % 4)) % 4;
  if (pad) baseBin = Buffer.concat([baseBin, Buffer.alloc(pad, 0)]);
  const byteOffset = baseBin.length;
  baseBin = Buffer.concat([baseBin, Buffer.from(data)]);

  baseJson.bufferViews.push({ buffer: 0, byteOffset, byteLength });
  const newAccessor = {
    bufferView: baseJson.bufferViews.length - 1,
    componentType: accessor.componentType,
    count: accessor.count,
    type: accessor.type,
  };
  if (accessor.normalized) newAccessor.normalized = true;
  if (accessor.min) newAccessor.min = accessor.min.slice();
  if (accessor.max) newAccessor.max = accessor.max.slice();
  baseJson.accessors.push(newAccessor);
  const index = baseJson.accessors.length - 1;
  cache.set(accessorIndex, index);
  return index;
}

for (const { file, name } of SOURCES) {
  // 敌人预设给的是绝对路径，角色预设给的是相对 MODELS_DIR 的文件名
  const src = readGlb(resolve(MODELS_DIR, file));

  const animation = (src.json.animations || [])[0];
  if (!animation) {
    console.log(`✗ ${file}: 没有动画，跳过`);
    continue;
  }

  const cache = new Map();
  const samplers = animation.samplers.map((sampler) => ({
    input: importAccessor(src.json, src.bin, sampler.input, cache),
    output: importAccessor(src.json, src.bin, sampler.output, cache),
    interpolation: sampler.interpolation ?? "LINEAR",
  }));

  const channels = [];
  let dropped = 0;
  for (const channel of animation.channels) {
    const srcName = src.json.nodes[channel.target.node]?.name;
    const targetIndex = srcName === undefined ? undefined : nodeIndexByName.get(srcName);
    if (targetIndex === undefined) {
      dropped += 1;
      continue;
    }
    channels.push({ sampler: channel.sampler, target: { node: targetIndex, path: channel.target.path } });
  }

  const merged = { name, samplers, channels };
  baseJson.animations.push(merged);

  // 规范化：此时 sampler 已指向底模 accessor，所以读写都用底模
  const snapshot = baseBin;
  const log = normalizeAnimation(merged, baseJson, snapshot, (i) => baseJson.nodes[i]?.name);

  const note = dropped ? `（丢弃 ${dropped} 条目标缺失的通道）` : "";
  console.log(`+ ${name.padEnd(6)} ← ${file}  ${channels.length} 通道 ${note}` +
    (log.length ? `  [${log.join(" / ")}]` : ""));
}

baseJson.buffers = [{ byteLength: baseBin.length }];

const total = writeGlb(OUTPUT, baseJson, baseBin);
console.log("");
console.log(`合并完成 → ${OUTPUT}`);
console.log(`clip: ${baseJson.animations.map((a) => a.name).join(", ")}`);
console.log(`大小: ${(total / 1024 / 1024).toFixed(2)} MB`);
