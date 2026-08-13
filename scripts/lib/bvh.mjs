/**
 * BVH 解析与正向运动学。
 *
 * 从 retarget-bvh.mjs 里抽出来，为的是让诊断脚本和真正的重定向管线跑
 * **同一份代码**。诊断如果自己复制一套 FK，一旦两边漂移，诊断结论就会
 * 在毫无提示的情况下变成假的 —— 这条管线上已经栽过一次（validate-glb
 * 只看非 joint 节点，报出「没有根位移」的假阴性）。
 *
 * ── 坐标系 ──
 * BVH: 脚趾偏移 (0.135, -9.338, 13.883) → 前方 +Z；左臂沿 +X；上方 +Y。
 * 模型: 前方 +X，上方 +Y，右方 +Z。
 * 故 BVH→模型 = 绕 +Y 转 +90°（把 +Z 转到 +X，+X 转到 -Z）。
 */

import { readFileSync } from "node:fs";
import * as THREE from "three";
import { UP } from "./rig.mjs";

/** BVH → 模型空间：绕 +Y 转 +90° */
export const BVH_TO_MODEL = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2);

export function parseBvh(path) {
  const text = readFileSync(path, "utf8");
  const [hierarchyText, motionText] = text.split(/^\s*MOTION\s*$/m);
  const tokens = hierarchyText.split(/\s+/).filter(Boolean);

  const joints = [];
  const stack = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === "ROOT" || token === "JOINT") {
      const joint = {
        name: tokens[i + 1],
        parent: stack.length ? stack[stack.length - 1] : null,
        offset: new THREE.Vector3(),
        channels: [],
        index: joints.length,
      };
      joints.push(joint);
      stack.push(joint.index);
      i += 2;
    } else if (token === "End") {
      // End Site：只有 OFFSET，不产通道，跳过整个块
      stack.push(-1);
      i += 2;
    } else if (token === "OFFSET") {
      const target = stack[stack.length - 1];
      if (target >= 0) joints[target].offset.set(+tokens[i + 1], +tokens[i + 2], +tokens[i + 3]);
      i += 4;
    } else if (token === "CHANNELS") {
      const count = +tokens[i + 1];
      const target = stack[stack.length - 1];
      if (target >= 0) joints[target].channels = tokens.slice(i + 2, i + 2 + count);
      i += 2 + count;
    } else if (token === "}") {
      stack.pop();
      i += 1;
    } else {
      i += 1;
    }
  }

  const motionLines = motionText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let frameCount = 0;
  let headerFrameTime = 0;
  const rows = [];
  for (const line of motionLines) {
    if (/^Frames:/i.test(line)) { frameCount = +line.split(":")[1]; continue; }
    if (/^Frame\s*Time:/i.test(line)) { headerFrameTime = +line.split(":")[1]; continue; }
    rows.push(line.split(/\s+/).map(Number));
  }
  return { joints, frames: rows.slice(0, frameCount || rows.length), headerFrameTime };
}

/** BVH 局部旋转：通道顺序即施加顺序，Zrotation Yrotation Xrotation → qz*qy*qx */
function bvhLocalQuaternion(joint, row, cursor) {
  const q = new THREE.Quaternion();
  const axisOf = { Xrotation: [1, 0, 0], Yrotation: [0, 1, 0], Zrotation: [0, 0, 1] };
  let offset = cursor;
  const translation = new THREE.Vector3();
  for (const channel of joint.channels) {
    const value = row[offset];
    offset += 1;
    if (channel === "Xposition") translation.x = value;
    else if (channel === "Yposition") translation.y = value;
    else if (channel === "Zposition") translation.z = value;
    else {
      const a = axisOf[channel];
      if (!a) continue;
      q.multiply(new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(a[0], a[1], a[2]),
        THREE.MathUtils.degToRad(value)
      ));
    }
  }
  return { q: q.normalize(), translation, next: offset };
}

/** BVH 正向运动学，返回 name → { position, quaternion }（BVH 空间） */
export function bvhForward(bvh, row) {
  const out = new Map();
  let cursor = 0;
  for (const joint of bvh.joints) {
    const { q, translation, next } = bvhLocalQuaternion(joint, row, cursor);
    cursor = next;
    const localOffset = joint.offset.clone().add(translation);
    if (joint.parent === null) {
      out.set(joint.name, { position: localOffset, quaternion: q });
    } else {
      const parent = out.get(bvh.joints[joint.parent].name);
      out.set(joint.name, {
        position: parent.position.clone().add(localOffset.clone().applyQuaternion(parent.quaternion)),
        quaternion: parent.quaternion.clone().multiply(q).normalize(),
      });
    }
  }
  return out;
}

/**
 * 一帧的**解剖学水平朝向**（模型空间，弧度，绕 +Y）。
 *
 * 不用 hips 四元数 —— 那要假设 hips 的局部 +Z 就是人的前方，而这个假设
 * 无法验证；实测它和解剖学基准差了 40° 以上（见 diagnose-bvh-facing）。
 * 髋连线和肩连线是纯几何量，不依赖任何轴约定：
 *   right ≈ LeftHip → RightHip（髋更贴近下身行进方向，权重给高）
 *   right ≈ LeftShoulder → RightShoulder（挥剑时肩会转，权重给低）
 * 模型系 right=+Z forward=+X，故 forward = (right.z, 0, -right.x)。
 */
export function bvhFacing(fk, { hipWeight = 1, shoulderWeight = 0.35 } = {}) {
  const sum = new THREE.Vector3();
  const add = (from, to, weight) => {
    const a = fk.get(from);
    const b = fk.get(to);
    if (!a || !b || weight <= 0) return;
    const right = b.position.clone().sub(a.position).applyQuaternion(BVH_TO_MODEL);
    right.y = 0;
    if (right.lengthSq() < 1e-10) return;
    right.normalize();
    sum.add(new THREE.Vector3(right.z, 0, -right.x).multiplyScalar(weight));
  };
  add("LeftHip", "RightHip", hipWeight);
  add("LeftShoulder", "RightShoulder", shoulderWeight);
  if (sum.lengthSq() < 1e-10) return null;
  sum.normalize();
  return Math.atan2(-sum.z, sum.x); // 正 = 朝模型左（-Z）偏
}
