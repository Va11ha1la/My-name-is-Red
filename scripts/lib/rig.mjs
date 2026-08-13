/**
 * 骨架数学库：GLB 读写 + 正向运动学 + 两骨解析 IK。
 *
 * 为什么用 IK 而不是直接写 Euler 角：这套骨骼是 Blender 约定（骨骼沿自身 +Y、
 * 每根都带 rest 旋转），局部 Euler 角和「手抬到哪」之间没有直观关系，闭着眼
 * 调角度等于瞎猜。改成用世界空间的末端目标描述姿态（「右手在肩高、身前 0.25 米」），
 * 解完再跑一遍 FK 验证末端是否落在目标上 —— 误差可量化，对错不靠感觉。
 *
 * 坐标约定（scripts/diagnose-rig.mjs 实测）：模型空间 forward=+X、up=+Y、right=+Z。
 */

import { readFileSync, writeFileSync } from "node:fs";
import * as THREE from "three";

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

export const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
export const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/** 模型空间基向量 */
export const FORWARD = new THREE.Vector3(1, 0, 0);
export const UP = new THREE.Vector3(0, 1, 0);
export const RIGHT = new THREE.Vector3(0, 0, 1);

/* ------------------------------------------------------------ GLB IO */

export function readGlb(path) {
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

export function writeGlb(path, json, bin) {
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

export function readFloats(json, bin, accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * TYPE_COUNT[accessor.type];
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = bin.readFloatLE(start + i * 4);
  return out;
}

/** 追加 Float32 数据，返回新 accessor 索引。会就地增长 state.bin */
export function appendFloats(state, data, type) {
  const pad = (4 - (state.bin.length % 4)) % 4;
  if (pad) state.bin = Buffer.concat([state.bin, Buffer.alloc(pad, 0)]);
  const byteOffset = state.bin.length;
  const bytes = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  state.bin = Buffer.concat([state.bin, bytes]);

  state.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length });
  state.json.accessors.push({
    bufferView: state.json.bufferViews.length - 1,
    componentType: 5126,
    count: data.length / TYPE_COUNT[type],
    type,
  });
  return state.json.accessors.length - 1;
}

/* ---------------------------------------------------------------- 骨架 */

/**
 * 从 glTF 节点树建骨架。返回的每根骨保存 rest 局部 TRS 与父骨索引。
 * 包含非骨骼父节点（Armature），因为世界变换要从它开始累乘。
 */
export function buildRig(json) {
  const parentOf = new Map();
  json.nodes.forEach((node, index) => {
    for (const child of node.children ?? []) parentOf.set(child, index);
  });

  const byName = new Map();
  const byIndex = new Map();
  json.nodes.forEach((node, index) => {
    const entry = {
      index,
      name: node.name ?? `#${index}`,
      parent: parentOf.get(index) ?? null,
      restT: new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
      restQ: new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
      restS: new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]),
    };
    byIndex.set(index, entry);
    byName.set(entry.name, entry);
  });

  // 根到叶的拓扑序，FK 一遍到底
  const order = [];
  const visit = (index) => {
    order.push(index);
    for (const child of json.nodes[index].children ?? []) visit(child);
  };
  for (const index of byIndex.keys()) if (parentOf.get(index) === undefined) visit(index);

  return { byName, byIndex, order, parentOf };
}

/** 新建一个空姿态。q = 局部旋转覆盖，t = 局部平移覆盖 */
export function makePose() {
  return { q: new Map(), t: new Map() };
}

/**
 * 正向运动学。
 *
 * 平移覆盖必须和旋转一起进来 —— 第一版只吃旋转，于是降髋写进了导出数据
 * 却没进求解，IK 以为髋还在原高度、脚的目标超出腿长被夹掉，残差 7% 腿长，
 * 而误差报告还看不出来（它是拿未下蹲的 FK 自比）。
 *
 * 返回 name → { world, position, quaternion }。
 */
export function forwardKinematics(rig, pose = makePose()) {
  const out = new Map();
  const local = new THREE.Matrix4();
  for (const index of rig.order) {
    const bone = rig.byIndex.get(index);
    const q = pose.q.get(bone.name) ?? bone.restQ;
    const t = pose.t.get(bone.name) ?? bone.restT;
    local.compose(t, q, bone.restS);
    const world = new THREE.Matrix4();
    if (bone.parent === null) world.copy(local);
    else world.multiplyMatrices(out.get(rig.byIndex.get(bone.parent).name).world, local);
    out.set(bone.name, {
      world,
      position: new THREE.Vector3().setFromMatrixPosition(world),
      quaternion: new THREE.Quaternion().setFromRotationMatrix(world),
    });
  }
  return out;
}

/** 把世界四元数换算成局部四元数（写回 pose 用） */
export function worldToLocal(rig, fk, boneName, worldQuaternion) {
  const bone = rig.byName.get(boneName);
  if (!bone) throw new Error(`没有骨骼 ${boneName}`);
  if (bone.parent === null) return worldQuaternion.clone();
  const parentName = rig.byIndex.get(bone.parent).name;
  const parentWorld = fk.get(parentName).quaternion;
  return parentWorld.clone().invert().multiply(worldQuaternion).normalize();
}

/**
 * 把一根骨的朝向从 from 转到 to（都是世界方向），写进 pose。
 * 用「方向对齐」而不是直接设角度 —— 这样与骨骼自身轴约定无关。
 */
function aimBone(rig, pose, boneName, fromDir, toDir) {
  const fk = forwardKinematics(rig, pose);
  const delta = new THREE.Quaternion().setFromUnitVectors(
    fromDir.clone().normalize(),
    toDir.clone().normalize()
  );
  const currentWorld = fk.get(boneName).quaternion;
  const desiredWorld = delta.multiply(currentWorld).normalize();
  pose.q.set(boneName, worldToLocal(rig, fk, boneName, desiredWorld));
}

/**
 * 两骨解析 IK。upper→mid→end 三节链，把 end 送到 target。
 *
 * pole 决定弯曲平面朝向（手肘往哪指、膝盖往哪弯）。返回末端误差，
 * 调用方应当断言它足够小 —— 这就是「IK 写对了没」的客观判据。
 */
export function twoBoneIK(rig, pose, upper, mid, end, target, pole) {
  let fk = forwardKinematics(rig, pose);
  const pUpper = fk.get(upper).position.clone();
  const lenUpper = fk.get(mid).position.distanceTo(pUpper);
  const lenLower = fk.get(end).position.distanceTo(fk.get(mid).position);

  const toTarget = target.clone().sub(pUpper);
  const reach = lenUpper + lenLower;
  const minReach = Math.abs(lenUpper - lenLower) + 1e-4;
  const dist = THREE.MathUtils.clamp(toTarget.length(), minReach, reach - 1e-4);
  const dir = toTarget.clone().normalize();

  // 余弦定理求 upper 与 (upper→target) 的夹角
  const cosAlpha = THREE.MathUtils.clamp(
    (lenUpper * lenUpper + dist * dist - lenLower * lenLower) / (2 * lenUpper * dist),
    -1,
    1
  );
  const alpha = Math.acos(cosAlpha);

  // 弯曲平面法线：dir 与 pole 张成的平面
  let normal = new THREE.Vector3().crossVectors(dir, pole.clone().normalize());
  if (normal.lengthSq() < 1e-8) {
    // pole 与 dir 平行时退化，换一个不共线的参考
    normal = new THREE.Vector3().crossVectors(dir, UP);
    if (normal.lengthSq() < 1e-8) normal = new THREE.Vector3().crossVectors(dir, RIGHT);
  }
  normal.normalize();

  const midDir = dir.clone().applyAxisAngle(normal, alpha).normalize();
  const pMid = pUpper.clone().add(midDir.multiplyScalar(lenUpper));

  // 先摆 upper，再摆 mid（mid 会跟着 upper 动，所以必须重算 FK）
  aimBone(rig, pose, upper, fk.get(mid).position.clone().sub(pUpper), pMid.clone().sub(pUpper));
  fk = forwardKinematics(rig, pose);
  const pMidActual = fk.get(mid).position.clone();
  aimBone(
    rig,
    pose,
    mid,
    fk.get(end).position.clone().sub(pMidActual),
    target.clone().sub(pMidActual)
  );

  fk = forwardKinematics(rig, pose);
  return fk.get(end).position.distanceTo(target);
}

/** 绕世界轴在 rest 基础上叠加旋转（躯干扭转、头部朝向这类用） */
export function rotateBone(rig, pose, boneName, axisVector, angle) {
  const fk = forwardKinematics(rig, pose);
  const delta = new THREE.Quaternion().setFromAxisAngle(axisVector.clone().normalize(), angle);
  const desired = delta.multiply(fk.get(boneName).quaternion).normalize();
  pose.q.set(boneName, worldToLocal(rig, fk, boneName, desired));
}
