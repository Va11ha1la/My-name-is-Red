/**
 * 校验合并产物的结构合法性。
 *
 * merge-clips.mjs 自己算 bufferView 偏移，算错了不会当场报错 —— 只会在
 * 浏览器里表现成动画错乱或静默不动。这里把真实的失败模式全查一遍：
 * 越界、count 不匹配、时间轴非单调、通道目标不在 skin 里。
 *
 * 用法: node scripts/validate-glb.mjs [glb路径]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const TARGET = resolve(
  import.meta.dirname,
  process.argv[2] ?? "../public/models/mecha.glb"
);

const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const PATH_COMPONENTS = { translation: 3, rotation: 4, scale: 3 };

const buf = readFileSync(TARGET);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("不是 GLB");
const total = buf.readUInt32LE(8);
if (total !== buf.length) {
  console.log(`⚠ 头部声明长度 ${total} 与实际文件长度 ${buf.length} 不一致`);
}

let offset = 12;
let json = null;
let bin = Buffer.alloc(0);
while (offset < total) {
  const length = buf.readUInt32LE(offset);
  const type = buf.readUInt32LE(offset + 4);
  offset += 8;
  const slice = buf.subarray(offset, offset + length);
  if (type === 0x4e4f534a) json = JSON.parse(slice.toString("utf8"));
  else if (type === 0x004e4942) bin = slice;
  offset += length;
}

const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };

// ---- buffer / bufferView / accessor 边界 ----
const declared = json.buffers?.[0]?.byteLength ?? 0;
check(declared <= bin.length, `buffer[0].byteLength=${declared} 超过 BIN 实际 ${bin.length}`);

json.bufferViews.forEach((view, i) => {
  const end = (view.byteOffset ?? 0) + view.byteLength;
  check(end <= bin.length, `bufferView[${i}] 越界: 结束于 ${end}，BIN 只有 ${bin.length}`);
});

json.accessors.forEach((accessor, i) => {
  if (accessor.bufferView === undefined) return;
  const view = json.bufferViews[accessor.bufferView];
  check(Boolean(view), `accessor[${i}] 指向不存在的 bufferView ${accessor.bufferView}`);
  if (!view) return;
  const elementBytes = COMPONENT_BYTES[accessor.componentType] * TYPE_COUNT[accessor.type];
  const stride = view.byteStride || elementBytes;
  const need = (accessor.byteOffset ?? 0) + stride * (accessor.count - 1) + elementBytes;
  check(need <= view.byteLength, `accessor[${i}] 需要 ${need} 字节，bufferView 只有 ${view.byteLength}`);
});

// ---- skin ----
const skin = json.skins?.[0];
check(Boolean(skin), "没有 skin");
const joints = new Set(skin?.joints ?? []);

// ---- 逐条动画 ----
function readFloats(accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * TYPE_COUNT[accessor.type];
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = bin.readFloatLE(start + i * 4);
  return out;
}

console.log(`文件: ${TARGET}`);
console.log(`大小: ${(buf.length / 1024 / 1024).toFixed(2)} MB · 骨骼 ${joints.size} 根 · 动画 ${json.animations?.length ?? 0} 条`);
console.log("");

const nonJointTargets = new Map();

for (const [index, animation] of (json.animations ?? []).entries()) {
  let duration = 0;
  let frames = 0;
  let badTime = 0;
  const translationTracks = [];

  for (const channel of animation.channels) {
    const sampler = animation.samplers[channel.sampler];
    check(Boolean(sampler), `${animation.name}: channel 指向不存在的 sampler ${channel.sampler}`);
    if (!sampler) continue;

    const targetNode = json.nodes[channel.target.node];
    check(Boolean(targetNode), `${animation.name}: channel 指向不存在的节点 ${channel.target.node}`);

    // 非 joint 节点（典型是 Armature 骨架容器）被动画是合法的 glTF，
    // 不是错误 —— 但要报出来，真的指错了才能看见。
    if (targetNode && !joints.has(channel.target.node)) {
      nonJointTargets.set(targetNode.name ?? `#${channel.target.node}`, true);
    }

    // 位移轨道要查**全部**节点，不能只查非 joint 的容器 ——
    // Tripo 把根位移烘在 Hip 这根 joint 骨骼上，只查容器会漏掉，
    // 得出「无根位移」的假结论（这个坑踩过一次）。
    if (channel.target.path === "translation") {
      translationTracks.push({
        name: targetNode?.name ?? `#${channel.target.node}`,
        node: channel.target.node,
        sampler,
      });
    }

    const input = json.accessors[sampler.input];
    const output = json.accessors[sampler.output];
    check(input?.type === "SCALAR", `${animation.name}: sampler input 不是 SCALAR`);

    const expected = PATH_COMPONENTS[channel.target.path];
    if (expected) {
      const got = TYPE_COUNT[output.type];
      check(
        got === expected,
        `${animation.name}: ${channel.target.path} 需要 ${expected} 分量，accessor 是 ${output.type}`
      );
      check(
        output.count === input.count,
        `${animation.name}: output.count=${output.count} 与 input.count=${input.count} 不匹配`
      );
    }

    const times = readFloats(sampler.input);
    frames = Math.max(frames, times.length);
    duration = Math.max(duration, times[times.length - 1] ?? 0);
    for (let i = 1; i < times.length; i += 1) if (times[i] < times[i - 1]) badTime += 1;
  }

  check(badTime === 0, `${animation.name}: 时间轴有 ${badTime} 处非单调`);

  // 净漂移：任何位移轨道的首尾差。非零说明 clip 自带位移，
  // 会与代码驱动的移动叠加成「走一步滑两步」。
  // 水平漂移和竖直漂移必须分开看：水平漂移是真缺陷（会和代码驱动的移动
  // 叠加成滑行），竖直漂移往往是合法的（落地锁定让髋随屈膝起伏、倒地动作
  // 本来就低）。混在一起报会天天误警。
  const drifting = [];
  const vertical = [];
  for (const track of translationTracks) {
    const values = readFloats(track.sampler.output);
    const n = values.length / 3;
    const d = [0, 1, 2].map((k) => values[(n - 1) * 3 + k] - values[k]);
    // 竖直轴 = 该节点 rest 平移里绝对值最大的分量
    const rest = json.nodes[track.node]?.translation ?? [0, 0, 0];
    const abs = rest.map(Math.abs);
    const upAxis = Math.max(...abs) < 1e-6 ? 1 : abs.indexOf(Math.max(...abs));
    const horizontal = Math.hypot(...d.filter((_, k) => k !== upAxis));
    if (horizontal > 0.01) drifting.push(`${track.name} 水平 ${horizontal.toFixed(3)}`);
    else if (Math.abs(d[upAxis]) > 0.01) vertical.push(`${track.name} 竖直 ${d[upAxis].toFixed(3)}`);
  }
  const rootNote = drifting.length
    ? `  ⚠ 水平漂移: ${drifting.join(", ")}`
    : vertical.length
      ? `  水平漂移无 · 竖直 ${vertical.join(", ")}（落地锁定的正常结果）`
      : `  漂移无 (${translationTracks.length} 条位移轨道)`;

  const fps = frames > 1 && duration > 0 ? (frames - 1) / duration : 0;
  console.log(
    `${String(index).padStart(2)} ${animation.name.padEnd(8)} ` +
      `${animation.channels.length} 通道  ${frames} 帧  ${duration.toFixed(3)}s  ≈${fps.toFixed(1)}fps` +
      rootNote
  );
}

if (nonJointTargets.size) {
  console.log("");
  console.log(`非 joint 的动画目标（合法，仅提示）: ${[...nonJointTargets.keys()].join(", ")}`);
}

console.log("");
if (errors.length) {
  console.log(`✗ ${errors.length} 处问题:`);
  for (const message of errors.slice(0, 20)) console.log(`  - ${message}`);
  process.exitCode = 1;
} else {
  console.log("✓ 结构校验通过：偏移、count、时间轴、通道目标全部合法。");
}
