/**
 * 反推每条位移 clip 当初的裁剪窗口，并测出窗口内「身体朝向 vs 行进方向」。
 *
 * 为什么需要：烘 clip 的命令行没留档，而现在要重烘（修穿模、修朝向）就必须
 * 知道当初取的是哪一段。好在 root-motion.json 里存着逐帧位移曲线，它到原点的
 * **距离**不受 forwardize 那次旋转影响 —— 拿这条距离曲线去 BVH 里滑动匹配，
 * 就能唯一定位起始帧。残差近零即证明找对了（这是判据，不是猜测）。
 *
 * 顺带回答一个关键问题：演员到底是面朝行进方向跑，还是横着跑。
 * 整段视频算出来的 β 有 60~110°，但视频画面里他明显是朝着行进方向的 ——
 * 所以那个 β 是「整段净位移」被前后多余动作污染的结果，必须按窗口重算。
 *
 * 用法: node scripts/recover-windows.mjs
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics } from "./lib/rig.mjs";
import { parseBvh, bvhForward, bvhFacing, BVH_TO_MODEL } from "./lib/bvh.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha.glb");
const MOTION = resolve(import.meta.dirname, "../public/models/root-motion.json");
const MOCAP = resolve(import.meta.dirname, "../../tools/mocap/out");

// clip → 源 BVH。位移 clip 都出自 mv2 那批（一动作一段 4~5s 视频）
const SOURCE = {
  m_dash: "mv2-dash.bvh",
  m_leap: "mv2-leap.bvh",
  m_roll: "mv2-roll.bvh",
  m_back: "mv2-back.bvh",
  m_triple: "mv2-triple.bvh",
  m_kick: "mv2-kick.bvh",
};

const { json } = readGlb(GLB);
const rig = buildRig(json);
const restFk = forwardKinematics(rig);
const modelLeg =
  restFk.get("L_Calf").position.distanceTo(restFk.get("L_Thigh").position) +
  restFk.get("L_Foot").position.distanceTo(restFk.get("L_Calf").position);

const motion = JSON.parse(readFileSync(MOTION, "utf8"));
const deg = (r) => (r * 180) / Math.PI;
const wrap = (r) => Math.atan2(Math.sin(r), Math.cos(r));

console.log("clip".padEnd(9), "起始帧".padStart(6), "窗口(s)".padStart(13), "残差".padStart(8),
  "行进角".padStart(7), "身体朝向".padStart(8), "β".padStart(6), "净移动".padStart(7));

const found = {};
for (const [clip, file] of Object.entries(SOURCE)) {
  const curve = motion[clip];
  if (!curve) continue;
  const bvh = parseBvh(resolve(MOCAP, file));
  const byName = new Map(bvh.joints.map((j) => [j.name, j]));
  const bvhLeg = byName.get("LeftKnee").offset.length() + byName.get("LeftAnkle").offset.length();
  const scale = modelLeg / bvhLeg;

  const hips = bvh.frames.map((row) => bvhForward(bvh, row).get("hips").position.clone());
  const n = curve.samples.length;
  // 记录的水平距离曲线（旋转不变量）
  const want = curve.samples.map((s) => Math.hypot(s.forward, s.lateral));

  let best = { start: -1, err: Infinity };
  for (let f0 = 0; f0 + n <= hips.length; f0 += 1) {
    let err = 0;
    for (let i = 0; i < n; i += 1) {
      const d = hips[f0 + i].clone().sub(hips[f0]);
      d.y = 0;
      err += (d.length() * scale - want[i]) ** 2;
    }
    if (err < best.err) best = { start: f0, err };
  }

  const f0 = best.start;
  const rms = Math.sqrt(best.err / n);

  // 窗口内的净水平位移方向（模型空间，正 = 朝左）
  const travel = hips[f0 + n - 1].clone().sub(hips[f0]).applyQuaternion(BVH_TO_MODEL);
  travel.y = 0;
  const travelAngle = Math.atan2(-travel.z, travel.x);
  // 窗口起始的解剖学身体朝向（取前 5 帧平均，单帧可能正好在扭身瞬间）
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < Math.min(5, n); i += 1) {
    const a = bvhFacing(bvhForward(bvh, bvh.frames[f0 + i]));
    if (a === null) continue;
    sx += Math.cos(a);
    sz += Math.sin(a);
  }
  const facing = Math.atan2(sz, sx);

  found[clip] = { file, from: f0 / curve.fps, to: (f0 + n) / curve.fps, fps: curve.fps };
  console.log(
    clip.padEnd(9),
    String(f0).padStart(6),
    `${(f0 / curve.fps).toFixed(2)}~${((f0 + n) / curve.fps).toFixed(2)}`.padStart(13),
    rms.toFixed(5).padStart(8),
    `${deg(travelAngle).toFixed(0)}°`.padStart(7),
    `${deg(facing).toFixed(0)}°`.padStart(8),
    `${deg(wrap(travelAngle - facing)).toFixed(0)}°`.padStart(6),
    (travel.length() * scale).toFixed(3).padStart(7)
  );
}

console.log("\n残差是「记录曲线」和「BVH 窗口」的逐帧距离差 RMS（模型单位）。");
console.log("<0.001 = 窗口找对了。β = 行进方向相对身体朝向；|β| 小说明演员面朝行进方向。");
console.log("\n重烘命令行:");
for (const [clip, w] of Object.entries(found)) {
  console.log(`  node scripts/retarget-bvh.mjs ../tools/mocap/out/${w.file} --clip ${clip}=${w.from.toFixed(2)},${w.to.toFixed(2)}`);
}
void THREE;
