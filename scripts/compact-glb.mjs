/**
 * 回收 GLB 里没人引用的 bufferView。
 *
 * retarget-bvh.mjs 每次重烘都往 bin 尾部追加新的 accessor/bufferView，旧 clip
 * 的数据只是从 animations 里摘掉，字节还留在文件里。反复重烘十几次之后，
 * mecha.glb 从 5.57MB 长到 6.41MB —— 玩家白下载 800KB 的死数据，而且会一直涨。
 *
 * 做法：遍历所有引用点（accessor / image / skin 的 inverseBindMatrices 都是
 * 通过 accessor 走的，meshoptimizer 之类的扩展这里没用到），把被引用的
 * bufferView 按序重打包，重排索引。
 *
 * 用完必须跑 validate-glb.mjs —— 这是直接动二进制，唯一的安全网是校验。
 *
 * 用法: node scripts/compact-glb.mjs [--dry]
 */

import { resolve } from "node:path";
import { readGlb, writeGlb } from "./lib/rig.mjs";

/* 路径可传，默认角色。
   写死产物路径而输入可变，是静默污染的通用形状 —— retarget-bvh.mjs 就因为
   写死 mecha.glb，把一条 Boss 的 clip 追加进了**角色**的 GLB（41 → 42 条）。
   这里同样：`compact-glb.mjs ../public/models/boss.glb` 原本会忽略参数、
   转头去压角色文件，报出来的数字还是角色的，看起来"跑成功了"。 */
const TARGET = resolve(import.meta.dirname, process.argv.find((a) => !a.startsWith("--") && a.endsWith(".glb")) ?? "../public/models/mecha.glb");
const DRY = process.argv.includes("--dry");

const { json, bin } = readGlb(TARGET);

/* ── 先回收没人引用的 accessor ──
 * 重烘时旧 clip 只是从 animations 里摘掉，它的 sampler 和 accessor 都还挂在
 * json 里，于是 bufferView 也还「被引用」。第一版只查 bufferView，回收出 0KB，
 * 正是漏了这一层间接引用。
 */
const usedAccessor = new Set();
for (const mesh of json.meshes ?? []) {
  for (const prim of mesh.primitives ?? []) {
    for (const index of Object.values(prim.attributes ?? {})) usedAccessor.add(index);
    if (prim.indices !== undefined) usedAccessor.add(prim.indices);
    for (const target of prim.targets ?? []) {
      for (const index of Object.values(target)) usedAccessor.add(index);
    }
  }
}
for (const animation of json.animations ?? []) {
  for (const sampler of animation.samplers ?? []) {
    usedAccessor.add(sampler.input);
    usedAccessor.add(sampler.output);
  }
}
for (const skin of json.skins ?? []) {
  if (skin.inverseBindMatrices !== undefined) usedAccessor.add(skin.inverseBindMatrices);
}
const keepAccessor = [...usedAccessor].filter((i) => i !== undefined).sort((a, b) => a - b);
const accessorIndexOf = new Map(keepAccessor.map((index, position) => [index, position]));
const droppedAccessors = (json.accessors?.length ?? 0) - keepAccessor.length;
json.accessors = keepAccessor.map((index) => json.accessors[index]);
const remapAccessor = (index) => (index === undefined ? undefined : accessorIndexOf.get(index));
for (const mesh of json.meshes ?? []) {
  for (const prim of mesh.primitives ?? []) {
    for (const [key, index] of Object.entries(prim.attributes ?? {})) {
      prim.attributes[key] = remapAccessor(index);
    }
    if (prim.indices !== undefined) prim.indices = remapAccessor(prim.indices);
    for (const target of prim.targets ?? []) {
      for (const [key, index] of Object.entries(target)) target[key] = remapAccessor(index);
    }
  }
}
for (const animation of json.animations ?? []) {
  for (const sampler of animation.samplers ?? []) {
    sampler.input = remapAccessor(sampler.input);
    sampler.output = remapAccessor(sampler.output);
  }
}
for (const skin of json.skins ?? []) {
  if (skin.inverseBindMatrices !== undefined) {
    skin.inverseBindMatrices = remapAccessor(skin.inverseBindMatrices);
  }
}

const used = new Set();
for (const accessor of json.accessors ?? []) {
  if (accessor.bufferView !== undefined) used.add(accessor.bufferView);
  const sparse = accessor.sparse;
  if (sparse) {
    if (sparse.indices?.bufferView !== undefined) used.add(sparse.indices.bufferView);
    if (sparse.values?.bufferView !== undefined) used.add(sparse.values.bufferView);
  }
}
for (const image of json.images ?? []) {
  if (image.bufferView !== undefined) used.add(image.bufferView);
}

const before = bin.length;
const keep = [...used].sort((a, b) => a - b);
const chunks = [];
let offset = 0;
for (const index of keep) {
  const view = json.bufferViews[index];
  const start = view.byteOffset ?? 0;
  const slice = bin.subarray(start, start + view.byteLength);
  // 4 字节对齐：accessor 的 componentType 最大 4 字节，错位会让解析器读歪
  const pad = (4 - (offset % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
  chunks.push(slice);
  json.bufferViews[index] = { ...view, byteOffset: offset };
  offset += view.byteLength;
}

// 按 keep 的顺序重建 bufferViews 数组，并重排所有引用
const rebuilt = keep.map((index) => json.bufferViews[index]);
const newIndexOf = new Map(keep.map((index, position) => [index, position]));
json.bufferViews = rebuilt;
for (const accessor of json.accessors ?? []) {
  if (accessor.bufferView !== undefined) accessor.bufferView = newIndexOf.get(accessor.bufferView);
  if (accessor.sparse?.indices?.bufferView !== undefined) {
    accessor.sparse.indices.bufferView = newIndexOf.get(accessor.sparse.indices.bufferView);
  }
  if (accessor.sparse?.values?.bufferView !== undefined) {
    accessor.sparse.values.bufferView = newIndexOf.get(accessor.sparse.values.bufferView);
  }
}
for (const image of json.images ?? []) {
  if (image.bufferView !== undefined) image.bufferView = newIndexOf.get(image.bufferView);
}

const packed = Buffer.concat(chunks);
if (json.buffers?.[0]) json.buffers[0].byteLength = packed.length;

console.log(`accessor 丢弃 ${droppedAccessors} 条，bufferView 保留 ${keep.length} 条`);
console.log(`bin ${(before / 1048576).toFixed(2)}MB → ${(packed.length / 1048576).toFixed(2)}MB` +
  `（回收 ${((before - packed.length) / 1024).toFixed(0)}KB）`);
if (DRY) { console.log("--dry：没有写回"); process.exit(0); }

writeGlb(TARGET, json, packed);
console.log(`已写回 ${TARGET}\n务必接着跑: node scripts/validate-glb.mjs`);
