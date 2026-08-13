/**
 * 两个问题的实测诊断，不靠猜：
 *
 * 1. 哪些「骨骼」带位移动画 —— validate-glb.mjs 只查了非 joint 的 Armature
 *    容器，漏掉了 Root 这类本身是 joint 的骨骼。骨骼位移会让网格在
 *    character.root 内部漂走，表现就是「一动就脱离摄像头」。
 *
 * 2. 模型的 forward 轴 —— 用解剖学基准反推：脚趾必在脚的前方，
 *    所以 L_Foot → L_ToeBase 就是 forward；L_Thigh → R_Thigh 是右向。
 *
 * 用法:
 *   node scripts/diagnose-rig.mjs                              # 角色（默认）
 *   node scripts/diagnose-rig.mjs public/models/enemies/x.glb  # 任意 GLB
 *
 * 敌人也必须单独量：它们是另一批 Tripo 资产、另一次自动绑定，
 * forward 轴没有任何理由和角色一致。「照抄角色的 modelYawOffset」
 * 正是「敌人斜着走、右边朝前」这个 bug 的由来。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";

const TARGET = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, "../public/models/mecha.glb");
console.log(`目标: ${TARGET}`);

const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

const buf = readFileSync(TARGET);
const total = buf.readUInt32LE(8);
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

const nodes = json.nodes;
const nameOf = (i) => nodes[i]?.name ?? `#${i}`;
const indexByName = new Map(nodes.map((n, i) => [n.name, i]));

function readFloats(accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * TYPE_COUNT[accessor.type];
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = bin.readFloatLE(start + i * 4);
  return out;
}

/* ---------------------------------------- 1. 带位移动画的骨骼 */
const joints = new Set(json.skins[0].joints);

console.log("=== 1. 位移动画轨道（含 joint 骨骼）===");
for (const animation of json.animations) {
  const moving = [];
  for (const channel of animation.channels) {
    if (channel.target.path !== "translation") continue;
    const sampler = animation.samplers[channel.sampler];
    const values = readFloats(sampler.output);
    const n = values.length / 3;
    let maxDist = 0;
    for (let i = 0; i < n; i += 1) {
      maxDist = Math.max(
        maxDist,
        Math.hypot(values[i * 3] - values[0], values[i * 3 + 1] - values[1], values[i * 3 + 2] - values[2])
      );
    }
    const dx = values[(n - 1) * 3] - values[0];
    const dy = values[(n - 1) * 3 + 1] - values[1];
    const dz = values[(n - 1) * 3 + 2] - values[2];
    if (maxDist > 1e-4) {
      moving.push({
        name: nameOf(channel.target.node),
        isJoint: joints.has(channel.target.node),
        maxDist,
        end: Math.hypot(dx, dy, dz),
        delta: [dx, dy, dz],
      });
    }
  }
  if (!moving.length) {
    console.log(`  ${animation.name.padEnd(7)} 无任何位移轨道`);
    continue;
  }
  console.log(`  ${animation.name.padEnd(7)}`);
  for (const m of moving.sort((a, b) => b.maxDist - a.maxDist)) {
    console.log(
      `    ${m.isJoint ? "[骨骼]" : "[容器]"} ${m.name.padEnd(14)}` +
        ` 峰值位移 ${m.maxDist.toFixed(4)}  首尾 ${m.end.toFixed(4)}` +
        `  Δ=(${m.delta.map((v) => v.toFixed(3)).join(", ")})`
    );
  }
}

/* ---------------------------------------- 2. 模型朝向 */
const parentOf = new Map();
nodes.forEach((node, index) => {
  for (const child of node.children ?? []) parentOf.set(child, index);
});

const localMatrix = (index) => {
  const node = nodes[index];
  const m = new THREE.Matrix4();
  if (node.matrix) return m.fromArray(node.matrix);
  const t = new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]);
  const q = new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]);
  const s = new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]);
  return m.compose(t, q, s);
};

const worldMatrix = (index) => {
  const chain = [];
  let cursor = index;
  while (cursor !== undefined) {
    chain.unshift(cursor);
    cursor = parentOf.get(cursor);
  }
  const out = new THREE.Matrix4();
  for (const i of chain) out.multiply(localMatrix(i));
  return out;
};

const worldPos = (name) => {
  const index = indexByName.get(name);
  if (index === undefined) return null;
  return new THREE.Vector3().setFromMatrixPosition(worldMatrix(index));
};

console.log("");
console.log("=== 2. 模型朝向（rest 姿态，解剖学基准）===");

const axisLabel = (v) => {
  const abs = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];
  const i = abs.indexOf(Math.max(...abs));
  const sign = [v.x, v.y, v.z][i] >= 0 ? "+" : "-";
  return `${sign}${"XYZ"[i]}`;
};

const foot = worldPos("L_Foot");
const toe = worldPos("L_ToeBase");
const lThigh = worldPos("L_Thigh");
const rThigh = worldPos("R_Thigh");
const hip = worldPos("Hip");
const head = worldPos("Head");

if (foot && toe) {
  const forward = toe.clone().sub(foot).normalize();
  console.log(`  L_Foot → L_ToeBase : (${forward.x.toFixed(3)}, ${forward.y.toFixed(3)}, ${forward.z.toFixed(3)})  主轴 ${axisLabel(forward)}  ← forward`);
}
if (lThigh && rThigh) {
  const right = rThigh.clone().sub(lThigh).normalize();
  console.log(`  L_Thigh → R_Thigh  : (${right.x.toFixed(3)}, ${right.y.toFixed(3)}, ${right.z.toFixed(3)})  主轴 ${axisLabel(right)}  ← 右向`);
}
if (hip && head) {
  const up = head.clone().sub(hip).normalize();
  console.log(`  Hip → Head         : (${up.x.toFixed(3)}, ${up.y.toFixed(3)}, ${up.z.toFixed(3)})  主轴 ${axisLabel(up)}  ← up`);
  console.log(`  Hip 世界高度 ${hip.y.toFixed(4)}   Head 世界高度 ${head.y.toFixed(4)}`);
}

/* 网格包围盒：A-pose 手臂张开的轴 extent 最大，可交叉验证左右轴 */
const mesh = json.meshes[0];
const posAccessor = json.accessors[mesh.primitives[0].attributes.POSITION];
if (posAccessor?.min && posAccessor?.max) {
  const size = posAccessor.max.map((v, i) => v - posAccessor.min[i]);
  console.log(
    `  网格 extent        : X ${size[0].toFixed(3)}  Y ${size[1].toFixed(3)}  Z ${size[2].toFixed(3)}` +
      `   （A-pose 下最宽的水平轴 = 左右轴）`
  );
}

/* 结论 */
if (foot && toe) {
  const forward = toe.clone().sub(foot).normalize();
  // 求把模型 forward 转到 +Z（三人称镜头看背影）所需的绕 Y 旋转
  const angle = Math.atan2(forward.x, forward.z); // forward 相对 +Z 的偏角
  const need = -angle;
  console.log("");
  console.log(`  → modelYawOffset 应为 ${need.toFixed(4)} rad = ${((need * 180) / Math.PI).toFixed(1)}°`);
  console.log(`    （把模型 forward ${axisLabel(forward)} 旋到 +Z，使角色朝向与移动方向一致）`);
}
