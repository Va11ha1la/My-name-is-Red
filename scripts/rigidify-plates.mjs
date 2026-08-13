/**
 * 把独立的刚性装甲板整块绑到单一骨头。
 *
 * 症状：大腿外侧的红色装甲板被拉成刀片。原因不是错绑到无关骨头（那一类已由
 * fix-skin-weights.mjs 处理），而是**平滑权重用在了刚体上**：一块硬板同时受
 * 大腿骨和小腿骨影响，膝盖一弯，板子上半跟着大腿、下半跟着小腿，整块被剪切。
 *
 * 自动绑骨对皮肤做平滑权重是对的，对装甲板是错的 —— 板子应该整块跟着一根骨走。
 *
 * 做法：按三角形连通性把网格切成独立块；对每个「小到不可能是躯干」的块，
 * 统计它的加权主导骨，然后整块 100% 绑到那根骨上。主体（最大的块）不动。
 *
 * 用法:
 *   node scripts/rigidify-plates.mjs [glb路径]         只诊断
 *   node scripts/rigidify-plates.mjs [glb路径] --fix   写回
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, writeGlb, buildRig, forwardKinematics, TYPE_COUNT, COMPONENT_BYTES } from "./lib/rig.mjs";

const argPath = process.argv.slice(2).find((a) => !a.startsWith("--"));
const GLB = argPath
  ? resolve(process.cwd(), argPath)
  : resolve(import.meta.dirname, "../../tools/mocap/models/mecha-rigged.glb");
const APPLY = process.argv.includes("--fix");

/**
 * 判「这块是不是一块板」用**尺寸**，不用顶点数占比。
 *
 * 焊接后最大的块是头+躯干+肩的整块（0.42×0.44×0.21，涉及 12 根骨）。按顶点占比
 * 判会把它也当板整块绑到 Head 上，整个躯干跟着头转 —— 灾难。
 * 一块装甲板的最长边不会超过身高的四分之一；身体分段（整条大腿 0.496 长）会超。
 */
const PLATE_MAX_EXTENT = 0.25;

const state = readGlb(GLB);
const { json } = state;
const bin = state.bin;

const rig = buildRig(json);
const restFk = forwardKinematics(rig);
const skin = json.skins[0];

function accessorView(accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const elementBytes = COMPONENT_BYTES[accessor.componentType] * TYPE_COUNT[accessor.type];
  const stride = view.byteStride || elementBytes;
  return {
    accessor,
    stride,
    base: (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
    components: TYPE_COUNT[accessor.type],
  };
}

function readAt(accessorIndex, index) {
  const { accessor, stride, base, components } = accessorView(accessorIndex);
  const offset = base + stride * index;
  const out = [];
  for (let c = 0; c < components; c += 1) {
    const at = offset + c * COMPONENT_BYTES[accessor.componentType];
    if (accessor.componentType === 5126) out.push(bin.readFloatLE(at));
    else if (accessor.componentType === 5123) out.push(bin.readUInt16LE(at));
    else if (accessor.componentType === 5121) out.push(bin.readUInt8(at));
    else if (accessor.componentType === 5125) out.push(bin.readUInt32LE(at));
    else out.push(0);
  }
  return out;
}

function writeAt(accessorIndex, index, values) {
  const { accessor, stride, base } = accessorView(accessorIndex);
  const offset = base + stride * index;
  for (let c = 0; c < values.length; c += 1) {
    const at = offset + c * COMPONENT_BYTES[accessor.componentType];
    if (accessor.componentType === 5126) bin.writeFloatLE(values[c], at);
    else if (accessor.componentType === 5123) bin.writeUInt16LE(values[c], at);
    else if (accessor.componentType === 5121) bin.writeUInt8(values[c], at);
    else if (accessor.componentType === 5125) bin.writeUInt32LE(values[c], at);
  }
}

const primitive = json.meshes[0].primitives[0];
const posAcc = primitive.attributes.POSITION;
const jointsAcc = primitive.attributes.JOINTS_0;
const weightsAcc = primitive.attributes.WEIGHTS_0;
const indexAcc = primitive.indices;
const vertexCount = json.accessors[posAcc].count;
const indexCount = json.accessors[indexAcc].count;

const weightIsFloat = json.accessors[weightsAcc].componentType === 5126;
const weightScale = json.accessors[weightsAcc].componentType === 5123 ? 65535 : 255;
const readWeights = (v) => {
  const raw = readAt(weightsAcc, v);
  return weightIsFloat ? raw : raw.map((w) => w / weightScale);
};

/* ------------------------------------------------ 连通块 */

const parent = new Int32Array(vertexCount);
for (let i = 0; i < vertexCount; i += 1) parent[i] = i;
const find = (x) => {
  let root = x;
  while (parent[root] !== root) root = parent[root];
  while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; }
  return root;
};
const union = (a, b) => {
  const ra = find(a);
  const rb = find(b);
  if (ra !== rb) parent[rb] = ra;
};

/* 先按位置焊接重合顶点。
 * Tripo 的网格在每条 UV/法线接缝处都拆开了顶点，直接按三角连通性会得到
 * 4600 个平均 4 个三角的碎片，根本不是「一块装甲板」。必须先把同一位置的
 * 顶点并成一个，才能拿到真正的几何独立块。 */
const WELD = 1e-5;
const cellOf = (p) =>
  `${Math.round(p[0] / WELD)},${Math.round(p[1] / WELD)},${Math.round(p[2] / WELD)}`;
const firstAtCell = new Map();
for (let v = 0; v < vertexCount; v += 1) {
  const key = cellOf(readAt(posAcc, v));
  const seen = firstAtCell.get(key);
  if (seen === undefined) firstAtCell.set(key, v);
  else union(seen, v);
}

const indices = new Int32Array(indexCount);
for (let i = 0; i < indexCount; i += 1) indices[i] = readAt(indexAcc, i)[0];
for (let i = 0; i + 2 < indexCount; i += 3) {
  union(indices[i], indices[i + 1]);
  union(indices[i + 1], indices[i + 2]);
}

const groups = new Map();
for (let v = 0; v < vertexCount; v += 1) {
  const root = find(v);
  if (!groups.has(root)) groups.set(root, []);
  groups.get(root).push(v);
}

const boneName = (slot) => json.nodes[skin.joints[slot]].name;

console.log(`顶点 ${vertexCount} · 三角 ${indexCount / 3} · 连通块 ${groups.size}`);
console.log("");

const islands = [...groups.values()].sort((a, b) => b.length - a.length);
const bodyHeight = (() => {
  const ys = skin.joints.map((n) => restFk.get(json.nodes[n].name).position.y);
  return Math.max(...ys) - Math.min(...ys);
})();
const plateLimit = bodyHeight * PLATE_MAX_EXTENT;
console.log(`身高 ${bodyHeight.toFixed(3)} · 板件最长边上限 ${plateLimit.toFixed(3)}`);
console.log("");

const plans = [];
for (const island of islands) {
  // 统计这块的加权主导骨
  const totals = new Map();
  const box = new THREE.Box3();
  for (const v of island) {
    box.expandByPoint(new THREE.Vector3().fromArray(readAt(posAcc, v)));
    const slots = readAt(jointsAcc, v);
    const weights = readWeights(v);
    for (let k = 0; k < slots.length; k += 1) {
      if (weights[k] <= 0) continue;
      totals.set(slots[k], (totals.get(slots[k]) ?? 0) + weights[k]);
    }
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const dominantSlot = ranked[0]?.[0] ?? 0;
  const dominantShare = ranked.length ? ranked[0][1] / island.length : 0;
  const size = box.getSize(new THREE.Vector3());
  const extent = Math.max(size.x, size.y, size.z);
  const isBody = extent > plateLimit;

  plans.push({ island, dominantSlot, dominantShare, size, extent, isBody, spread: ranked.length });

  if (islands.indexOf(island) < 14) {
    console.log(
      `${isBody ? "身体" : "板件"} ${String(island.length).padStart(6)} 顶点  ` +
        `尺寸 ${size.toArray().map((v) => v.toFixed(3)).join("×")}  ` +
        `主导骨 ${boneName(dominantSlot).padEnd(14)} 占比 ${(dominantShare * 100).toFixed(0)}%  ` +
        `涉及 ${ranked.length} 根骨`
    );
  }
}
if (islands.length > 14) console.log(`…… 另有 ${islands.length - 14} 块`);

const targets = plans.filter((p) => !p.isBody && p.spread > 1);
console.log("");
console.log(`将刚性化 ${targets.length} 块（共 ${targets.reduce((a, p) => a + p.island.length, 0)} 顶点）`);
console.log("跳过：主体，以及本来就只受单骨影响的块");

if (!APPLY) {
  console.log("");
  console.log("这是诊断模式。加 --fix 写回。");
  process.exit(0);
}

let touched = 0;
for (const plan of targets) {
  for (const v of plan.island) {
    const slots = readAt(jointsAcc, v);
    const next = slots.map((s) => (s === plan.dominantSlot ? s : 0));
    // 主导骨放第 0 槽，权重全给它
    next[0] = plan.dominantSlot;
    writeAt(jointsAcc, v, next);
    const w = weightIsFloat ? [1, 0, 0, 0] : [weightScale, 0, 0, 0];
    writeAt(weightsAcc, v, w);
    touched += 1;
  }
}

state.bin = bin;
const total = writeGlb(GLB, json, bin);
console.log("");
console.log(`已把 ${touched} 个顶点刚性绑定到各自块的主导骨`);
console.log(`写回 ${GLB}  ${(total / 1024 / 1024).toFixed(2)} MB`);
