/**
 * 已烘进 GLB 的 clip：采样、朝向测量、离地测量。
 *
 * 诊断脚本和修正脚本共用这一份 —— 判据和改动必须出自同一段代码，
 * 否则「改完再测一遍」这个唯一可信的验证手段本身就会说谎。
 */

import * as THREE from "three";
import { readFloats, makePose, forwardKinematics } from "./rig.mjs";

/** clip 里出现过的所有关键帧时刻（并集，升序） */
export function clipTimes(json, bin, animation) {
  const set = new Set();
  for (const sampler of animation.samplers) {
    for (const t of readFloats(json, bin, sampler.input)) set.add(Math.round(t * 1e6) / 1e6);
  }
  return [...set].sort((a, b) => a - b);
}

/** 在时刻 t 采样一条 clip 的姿态（阶梯取最近的前一帧，够诊断与逐帧改写用） */
export function poseAt(json, bin, animation, t, nameOf) {
  const pose = makePose();
  for (const channel of animation.channels) {
    const path = channel.target.path;
    if (path !== "rotation" && path !== "translation") continue;
    const sampler = animation.samplers[channel.sampler];
    const times = readFloats(json, bin, sampler.input);
    const values = readFloats(json, bin, sampler.output);
    let k = 0;
    while (k + 1 < times.length && times[k + 1] <= t + 1e-6) k += 1;
    const name = nameOf(channel.target.node);
    if (path === "rotation") {
      pose.q.set(name, new THREE.Quaternion(
        values[k * 4], values[k * 4 + 1], values[k * 4 + 2], values[k * 4 + 3]
      ));
    } else {
      pose.t.set(name, new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]));
    }
  }
  return pose;
}

/**
 * 姿态的**解剖学水平朝向**（模型空间，弧度，正 = 朝左即 -Z）。
 *
 * 不用某根骨的局部轴 —— 那要假设它的轴约定，而假设无法验证。
 * 髋连线是纯几何量；上臂连线做交叉验证（挥剑时肩会转，权重压低）。
 * 模型系 forward=+X right=+Z，故 forward = (right.z, 0, -right.x)。
 *
 * 脚趾方向刻意不用：跨步中它摆动 ±60°，做参考会把噪声当成朝向。
 */
export function modelFacing(fk) {
  const sum = new THREE.Vector3();
  const add = (from, to, weight) => {
    const a = fk.get(from);
    const b = fk.get(to);
    if (!a || !b) return;
    const right = b.position.clone().sub(a.position);
    right.y = 0;
    if (right.lengthSq() < 1e-12) return;
    right.normalize();
    sum.add(new THREE.Vector3(right.z, 0, -right.x).multiplyScalar(weight));
  };
  add("L_Thigh", "R_Thigh", 1);
  add("L_Upperarm", "R_Upperarm", 0.4);
  if (sum.lengthSq() < 1e-12) return null;
  sum.normalize();
  return Math.atan2(-sum.z, sum.x);
}

/** rest 姿态的朝向。测量有系统偏差（尖脚内扣之类），一律拿它当零点。 */
export function restFacing(rig) {
  return modelFacing(forwardKinematics(rig, makePose())) ?? 0;
}

/** 一帧里最低的骨骼关节高度（模型空间 Y） */
export function lowestJoint(fk, jointNames) {
  let low = Infinity;
  let who = "";
  for (const name of jointNames) {
    const node = fk.get(name);
    if (!node) continue;
    if (node.position.y < low) {
      low = node.position.y;
      who = name;
    }
  }
  return { y: low, name: who };
}

/**
 * 出手方向：发力段里右手**相对髋部伸出**的水平方向（模型空间，正 = 朝左即 -Z）。
 *
 * 为什么需要另立判据：pelvis 的朝向反映不出攻击往哪打。重定向是「逐骨瞄准世界
 * 方向」，pelvis 的自转丢失、停在 rest，所以量 pelvis 永远接近 0°，而四肢却指着
 * 素材原来的世界方向 —— 玩家看到「刺向左前方」，判据却报告一切正常。
 * 上一轮就是这样把 8 条原地动捕 clip 判成没问题的。
 *
 * 为什么不用手的**速度**方向：试过，判不了。劈砍时手主要往下走，水平分量很小、
 * 方向全是噪声；横斩的速度方向本来就是横的。用速度量出来连我自己按「朝正前」
 * 写死的程序化 clip（atk1/atk2）都报 -11°/-177°，判据本身就是错的。
 * 改量「手伸到了身体的哪一侧」：突刺完全伸展时手在瞄准方向上，最稳。
 *
 * 权重取手速 ≥70% 峰值的帧 —— 起手和收招速度低，自动排除。
 */
export function strikeDirection(hand, hip) {
  const n = Math.min(hand.length, hip.length);
  if (n < 3) return null;
  const speed = [];
  for (let i = 1; i < n; i += 1) speed.push(hand[i].distanceTo(hand[i - 1]));
  const peak = Math.max(...speed);
  if (peak < 1e-6) return null;
  let x = 0;
  let z = 0;
  let reach = 0;
  let count = 0;
  for (let i = 1; i < n; i += 1) {
    if (speed[i - 1] < peak * 0.7) continue;
    const dx = hand[i].x - hip[i].x;
    const dz = hand[i].z - hip[i].z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) continue;
    x += dx / len;
    z += dz / len;
    reach += len;
    count += 1;
  }
  if (!count || Math.hypot(x, z) < 1e-9) return null;
  return { angle: Math.atan2(-z, x), reach: reach / count, frames: count };
}
