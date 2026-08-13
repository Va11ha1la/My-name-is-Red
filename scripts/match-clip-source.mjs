/**
 * 反查每条动捕 clip 出自哪个 BVH 的哪一段。
 *
 * 为什么需要：烘 clip 的命令行没留档。位移 clip 还能拿 root-motion.json 的距离
 * 曲线去滑动匹配（recover-windows.mjs），但原地动作没有位移曲线，只能靠姿态。
 *
 * 判据是精确的，不是相似度猜测：重定向的做法是「让目标骨骼的世界朝向等于源骨骼
 * 的世界朝向」，实测残差 0.00°。所以对正确的 (BVH, 起始帧)，clip 里每根骨的方向
 * 和 BVH 对应骨的方向（过 BVH_TO_MODEL）必须逐一吻合到小数点后几位。
 * 于是遍历所有 BVH 的所有起始帧，取误差最小的那个 —— 误差近零即证明找对了。
 *
 * 用法: node scripts/match-clip-source.mjs [clip名...]
 */

import { resolve } from "node:path";
import { readdirSync } from "node:fs";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics } from "./lib/rig.mjs";
import { clipTimes, poseAt } from "./lib/clips.mjs";
import { parseBvh, bvhForward, bvhFacing, BVH_TO_MODEL } from "./lib/bvh.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha.glb");
const MOCAP = resolve(import.meta.dirname, "../../tools/mocap/out");

// [目标骨, 目标子骨, 源骨, 源子骨]，取 MAP 里方向最有辨识度的几根
const PROBE = [
  ["R_Upperarm", "R_Forearm", "RightShoulder", "RightElbow"],
  ["R_Forearm", "R_Hand", "RightElbow", "RightWrist"],
  ["L_Upperarm", "L_Forearm", "LeftShoulder", "LeftElbow"],
  ["L_Forearm", "L_Hand", "LeftElbow", "LeftWrist"],
  ["L_Thigh", "L_Calf", "LeftHip", "LeftKnee"],
  ["L_Calf", "L_Foot", "LeftKnee", "LeftAnkle"],
  ["R_Thigh", "R_Calf", "RightHip", "RightKnee"],
  ["R_Calf", "R_Foot", "RightKnee", "RightAnkle"],
  ["Waist", "Spine01", "Chest", "Chest2"],
  ["Spine02", "NeckTwist01", "Chest3", "Neck"],
];

const { json, bin } = readGlb(GLB);
const rig = buildRig(json);
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const FPS = 30;
const only = process.argv.slice(2);

/** clip 某一帧的探针方向（模型空间） */
function clipDirs(animation, t) {
  const fk = forwardKinematics(rig, poseAt(json, bin, animation, t, nameOf));
  return PROBE.map(([a, b]) => fk.get(b).position.clone().sub(fk.get(a).position).normalize());
}

/** BVH 某一帧的探针方向（模型空间） */
function bvhDirs(bvh, row) {
  const fk = bvhForward(bvh, row);
  return PROBE.map(([, , a, b]) => {
    const from = fk.get(a);
    const to = fk.get(b);
    if (!from || !to) return null;
    return to.position.clone().sub(from.position).normalize().applyQuaternion(BVH_TO_MODEL);
  });
}

const files = readdirSync(MOCAP).filter((f) => f.endsWith(".bvh"));
const cache = new Map();
const loadBvh = (file) => {
  if (!cache.has(file)) {
    const bvh = parseBvh(resolve(MOCAP, file));
    cache.set(file, { bvh, dirs: bvh.frames.map((row) => bvhDirs(bvh, row)) });
  }
  return cache.get(file);
};

const deg = (r) => (r * 180) / Math.PI;
const wrap = (r) => Math.atan2(Math.sin(r), Math.cos(r));

console.log("clip".padEnd(11), "源 BVH".padEnd(16), "窗口(s)".padStart(12),
  "残差".padStart(8), "髋朝向".padStart(7), "肩朝向".padStart(7), "→ 需旋转");

const plan = [];
for (const animation of json.animations) {
  if (only.length && !only.includes(animation.name)) continue;
  const times = clipTimes(json, bin, animation);
  const count = times.length;
  // 只有动捕 clip 才可能匹配上；程序化 clip（16 帧以下）和 locomotion 跳过
  if (count < 20) continue;

  // 取三帧做签名：首、中、末。单帧可能撞上多个相似姿态
  const probeAt = [0, Math.floor(count / 2), count - 1];
  const want = probeAt.map((i) => clipDirs(animation, times[i]));

  let best = { file: null, start: -1, err: Infinity };
  for (const file of files) {
    const { bvh, dirs } = loadBvh(file);
    const span = probeAt[probeAt.length - 1];
    for (let g = 0; g + span < bvh.frames.length; g += 1) {
      let err = 0;
      for (let k = 0; k < probeAt.length; k += 1) {
        const have = dirs[g + probeAt[k]];
        for (let p = 0; p < PROBE.length; p += 1) {
          if (!have[p]) continue;
          err += want[k][p].angleTo(have[p]) ** 2;
        }
        if (err > best.err) break;
      }
      if (err < best.err) best = { file, start: g, err };
    }
  }
  if (!best.file) continue;

  const rms = deg(Math.sqrt(best.err / (probeAt.length * PROBE.length)));
  const { bvh } = loadBvh(best.file);
  const hips = bvhFacing(bvhForward(bvh, bvh.frames[best.start]), { hipWeight: 1, shoulderWeight: 0 });
  const shoulders = bvhFacing(bvhForward(bvh, bvh.frames[best.start]), { hipWeight: 0, shoulderWeight: 1 });
  const from = best.start / FPS;
  const to = (best.start + count) / FPS;
  const align = -(bvhFacing(bvhForward(bvh, bvh.frames[best.start])) ?? 0);

  console.log(
    animation.name.padEnd(11),
    best.file.replace(/\.bvh$/, "").padEnd(16),
    `${from.toFixed(2)}~${to.toFixed(2)}`.padStart(12),
    `${rms.toFixed(3)}°`.padStart(8),
    `${deg(hips ?? 0).toFixed(0)}°`.padStart(7),
    `${deg(shoulders ?? 0).toFixed(0)}°`.padStart(7),
    `${deg(wrap(align)).toFixed(0)}°`.padStart(8),
    rms > 1 ? "  ⚠ 残差偏大，别当真" : ""
  );
  if (rms <= 1) plan.push({ clip: animation.name, file: best.file, from, to });
}

console.log("\n残差 = 探针骨骼方向的 RMS 夹角。<0.1° 说明就是这一段（重定向本身残差 0.00°）。");
console.log("髋朝向/肩朝向分开列是为了看这次朝向估计可不可信：两者差得多说明演员在扭身，");
console.log("这时「整体旋正多少度」本身就有歧义。\n");
console.log("重烘命令行（--dir forward 会把身体朝向旋到正前）:");
for (const p of plan) {
  console.log(`  node scripts/retarget-bvh.mjs ../tools/mocap/out/${p.file} --clip ${p.clip}=${p.from.toFixed(2)},${p.to.toFixed(2)} --dir forward`);
}
void THREE;
