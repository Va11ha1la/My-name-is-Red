/**
 * 诊断并修复蒙皮权重错绑。
 *
 * 症状：某些装甲片顶点被绑到了解剖学上不相关的骨头（腿部装甲绑到手臂骨），
 * 姿态一偏离绑定姿态，这些顶点就被拖成巨大尖刺。Tripo 自动绑骨在离骨骼较远
 * 的悬空结构（肩甲、腿甲、裙甲）上很容易犯这个错。
 *
 * 判据：一个顶点的影响骨骼应当是离它最近的那几根。把骨骼当**线段**（骨到子骨）
 * 算最近距离 —— 用骨骼原点算会误判长骨，因为大腿中段离髋关节点很远。
 * 若某影响骨的距离远超最近骨 + 容差，判为错绑：清零该权重并重新归一化。
 *
 * 要修**源模型**（tools/mocap/models/mecha-rigged.glb），不是 public 下的产物 ——
 * merge-clips 每次从源模型重建，修产物会被下次合并覆盖掉。
 *
 * 用法:
 *   node scripts/fix-skin-weights.mjs [glb路径]         只诊断
 *   node scripts/fix-skin-weights.mjs [glb路径] --fix   写回修复
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, writeGlb, buildRig, forwardKinematics, TYPE_COUNT, COMPONENT_BYTES } from "./lib/rig.mjs";

const argPath = process.argv.slice(2).find((a) => !a.startsWith("--"));
const GLB = argPath
  ? resolve(process.cwd(), argPath)
  : resolve(import.meta.dirname, "../public/models/mecha.glb");
const APPLY = process.argv.includes("--fix");

// 容差：超过「最近骨距离 + TOLERANCE × 身高」就判错绑。
// 0.12 是留给肩甲/裙甲这类合法悬空结构的余量。
const TOLERANCE = 0.12;
const WEIGHT_FLOOR = 0.02; // 低于这个权重不值得追究

const state = readGlb(GLB);
const { json } = state;
let bin = state.bin;

const rig = buildRig(json);
const restFk = forwardKinematics(rig);
const skin = json.skins[0];
const joints = skin.joints;

/* 骨骼线段：骨 → 它在 skin 里的第一个子骨。末端骨退化成点 */
const jointSegments = joints.map((nodeIndex) => {
  const name = json.nodes[nodeIndex].name;
  const start = restFk.get(name).position.clone();
  const childIndex = (json.nodes[nodeIndex].children ?? []).find((c) => joints.includes(c));
  const end = childIndex === undefined
    ? start.clone()
    : restFk.get(json.nodes[childIndex].name).position.clone();
  return { name, start, end };
});

const bodyHeight = (() => {
  const ys = jointSegments.map((s) => s.start.y);
  return Math.max(...ys) - Math.min(...ys);
})();
const tolerance = TOLERANCE * bodyHeight;

/**
 * 骨骼的解剖部位。
 *
 * 纯距离判据不够用：同一条腿内部的 Twist 辅助骨（L_Calf → L_CalfTwist02 之类）
 * 距离上也会超差，但那是合法的形变辅助，清掉会毁掉腿部蒙皮。
 * 真正非法的只有「不同肢体之间」的绑定 —— 腿的顶点绑到手骨。
 * 所以按部位判，只修跨肢体的。
 */
function partOf(name) {
  const side = name.startsWith("L_") ? "L" : name.startsWith("R_") ? "R" : "";
  const bare = name.replace(/^[LR]_/, "");
  if (/^(Thigh|Calf|Foot|ToeBase)/.test(bare)) return `${side}leg`;
  if (/^(Clavicle|Upperarm|Forearm|Hand)/.test(bare)) return `${side}arm`;
  if (/^(Neck|Head)/.test(bare)) return "head";
  return "torso";
}
const isLimb = (part) => part.endsWith("leg") || part.endsWith("arm");

function distanceToSegment(p, a, b) {
  const ab = b.clone().sub(a);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-12) return p.distanceTo(a);
  let t = p.clone().sub(a).dot(ab) / lenSq;
  t = THREE.MathUtils.clamp(t, 0, 1);
  return p.distanceTo(a.clone().add(ab.multiplyScalar(t)));
}

/* ------------------------------------------------- 读顶点属性 */

function accessorView(accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const elementBytes = COMPONENT_BYTES[accessor.componentType] * TYPE_COUNT[accessor.type];
  const stride = view.byteStride || elementBytes;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  return { accessor, stride, base, components: TYPE_COUNT[accessor.type] };
}

function readVec(accessorIndex, index) {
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

function writeWeights(accessorIndex, index, values) {
  const { accessor, stride, base } = accessorView(accessorIndex);
  const offset = base + stride * index;
  for (let c = 0; c < values.length; c += 1) {
    const at = offset + c * COMPONENT_BYTES[accessor.componentType];
    if (accessor.componentType === 5126) bin.writeFloatLE(values[c], at);
    else if (accessor.componentType === 5123) bin.writeUInt16LE(Math.round(values[c] * 65535), at);
    else if (accessor.componentType === 5121) bin.writeUInt8(Math.round(values[c] * 255), at);
  }
}

const primitive = json.meshes[0].primitives[0];
const posAccessor = primitive.attributes.POSITION;
const jointsAccessor = primitive.attributes.JOINTS_0;
const weightsAccessor = primitive.attributes.WEIGHTS_0;
if (jointsAccessor === undefined || weightsAccessor === undefined) {
  console.error("这个 mesh 没有蒙皮属性");
  process.exit(1);
}
const vertexCount = json.accessors[posAccessor].count;
const weightNormalized = Boolean(json.accessors[weightsAccessor].normalized);

console.log(`顶点 ${vertexCount} · 骨骼 ${joints.length} · 身高 ${bodyHeight.toFixed(3)} · 容差 ${tolerance.toFixed(3)}`);
console.log(`权重存储 ${json.accessors[weightsAccessor].componentType === 5126 ? "float32" : "整型归一化"}`);
console.log("");

/* --------------------------------------------------- 扫描 */

const offenders = new Map(); // 跨肢体错绑，要修
const benign = new Map();    // 同肢体 / 与躯干，超距但合法，只记录
let suspectVertices = 0;
let fixedVertices = 0;
let maxDistance = 0;
const perVertexFix = [];

for (let v = 0; v < vertexCount; v += 1) {
  const p = new THREE.Vector3().fromArray(readVec(posAccessor, v));
  const boneIndices = readVec(jointsAccessor, v);
  const rawWeights = readVec(weightsAccessor, v);
  const weights = weightNormalized
    ? rawWeights.map((w) => w / (json.accessors[weightsAccessor].componentType === 5123 ? 65535 : 255))
    : rawWeights.slice();

  // 顶点到每根骨线段的距离
  const distances = boneIndices.map((j) => distanceToSegment(p, jointSegments[j].start, jointSegments[j].end));
  // 全局最近骨，作为「这个顶点应该属于谁」的参照
  let nearest = Infinity;
  let nearestName = "";
  for (const seg of jointSegments) {
    const d = distanceToSegment(p, seg.start, seg.end);
    if (d < nearest) { nearest = d; nearestName = seg.name; }
  }

  let changed = false;
  const next = weights.slice();
  const nearestPart = partOf(nearestName);
  for (let k = 0; k < boneIndices.length; k += 1) {
    if (weights[k] < WEIGHT_FLOOR) continue;
    const d = distances[k];
    if (d <= nearest + tolerance) continue;
    maxDistance = Math.max(maxDistance, d - nearest);

    const boneName = jointSegments[boneIndices[k]].name;
    const bonePart = partOf(boneName);
    const key = `${nearestName} → ${boneName}`;
    // 跨肢体 = 真错绑，清掉。同肢体内 / 与躯干之间 = 合法，只记录不动。
    const crossLimb = isLimb(nearestPart) && isLimb(bonePart) && nearestPart !== bonePart;
    if (crossLimb) {
      offenders.set(key, (offenders.get(key) ?? 0) + 1);
      next[k] = 0;
      changed = true;
    } else {
      benign.set(key, (benign.get(key) ?? 0) + 1);
    }
  }

  if (!changed) continue;
  suspectVertices += 1;

  const sum = next.reduce((a, b) => a + b, 0);
  if (sum < 1e-6) {
    // 全部权重都被判错绑：整点归给最近骨，至少不会飞
    const nearestSlot = distances.indexOf(Math.min(...distances));
    next.fill(0);
    next[nearestSlot] = 1;
  } else {
    for (let k = 0; k < next.length; k += 1) next[k] /= sum;
  }
  perVertexFix.push([v, next]);
  fixedVertices += 1;
}

console.log(`跨肢体错绑顶点 ${suspectVertices} / ${vertexCount}（${((suspectVertices / vertexCount) * 100).toFixed(2)}%）`);
console.log("");
console.log("【要修】跨肢体错绑 —— 姿态一偏离绑定姿态就把网格拖成尖刺:");
const sorted = [...offenders.entries()].sort((a, b) => b[1] - a[1]);
if (!sorted.length) console.log("  无");
for (const [key, count] of sorted) console.log(`  ${String(count).padStart(5)}  ${key}`);

console.log("");
console.log("【不动】同肢体内的 Twist 辅助骨 / 与躯干的过渡 —— 超距但合法:");
const benignSorted = [...benign.entries()].sort((a, b) => b[1] - a[1]);
for (const [key, count] of benignSorted.slice(0, 8)) console.log(`  ${String(count).padStart(5)}  ${key}`);
if (benignSorted.length > 8) console.log(`  …… 另有 ${benignSorted.length - 8} 组`);

if (!APPLY) {
  console.log("");
  console.log("这是诊断模式。加 --fix 写回修复。");
  process.exit(0);
}

for (const [v, values] of perVertexFix) writeWeights(weightsAccessor, v, values);
state.bin = bin;
const total = writeGlb(GLB, json, bin);
console.log("");
console.log(`已修复 ${fixedVertices} 个顶点的权重并重新归一化`);
console.log(`写回 ${GLB}  ${(total / 1024 / 1024).toFixed(2)} MB`);
