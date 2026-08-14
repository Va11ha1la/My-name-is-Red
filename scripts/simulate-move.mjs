/**
 * 在 Node 里按**运行时完全相同的算法**跑一遍位移招式，量两件我看不见的事：
 *
 *   1. 世界位移：方向和米数。方向必须是正前（sidestep 是正侧），否则就是玩家
 *      抱怨的「往左前方跑」。
 *   2. 脚底打滑：动画自己的步幅和根位移曲线不相等时，支撑脚会在地上滑。
 *      这是「动作丑」最常见也最容易被误判成「动作难看」的原因 —— 判据是
 *      接触帧里支撑脚的世界位置该不动。
 *
 * 复现的是 main.js/stepRootMotion + character.js/applyRootMotion 的算法：
 * 曲线取累计值的**差**、乘 modelScale、按 yaw 旋到世界系。
 *
 * 用法: node scripts/simulate-move.mjs            # 全部位移招式
 *       node scripts/simulate-move.mjs m_dash 0.8 # 指定 clip 与 timeScale
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics, makePose, UP } from "./lib/rig.mjs";
import { clipTimes, poseAt } from "./lib/clips.mjs";

// --old：拿修正前的备份跑同一套判据，用来 A/B 对比（判据相同才有意义）
const OLD = process.argv.includes("--old");
const GLB = resolve(import.meta.dirname, OLD ? "../backup/mecha.glb.bak-preFix" : "../public/models/mecha.glb");
const MOTION = resolve(import.meta.dirname, OLD ? "../backup/root-motion.json.bak-preFix" : "../public/models/root-motion.json");
const TARGET_HEIGHT = 1.8;
const MODEL_YAW_OFFSET = -Math.PI / 2;

// 和 src/main.js 的 COMBAT 保持一致；改了那边记得同步
const MOVES = [
  { clip: "m_dash", timeScale: 0.8, motionScale: 1.2 },
  { clip: "m_leap", timeScale: 1.7, air: true },
  { clip: "m_roll", timeScale: 1.25, motionScale: 1.25, smoothRoot: true },
  { clip: "m_back", timeScale: 1.5 },
  { clip: "m_triple", timeScale: 1.5 },
  { clip: "m_kick", timeScale: 1.4 },
  { clip: "m_lunge", timeScale: 1.9 },
  { clip: "m_sideflip", timeScale: 1.0, rootOverride: { lateral: 5.2 } },
  { clip: "m_flurry", timeScale: 1.8 },
];
// 修正前的参数（含 motionScale 打折），供 --old 复现当时的手感
const MOVES_OLD = [
  { clip: "m_dash", timeScale: 1.3, motionScale: 0.55 },
  { clip: "m_leap", timeScale: 1.2, motionScale: 0.5 },
  { clip: "m_roll", timeScale: 1.35, motionScale: 0.35 },
  { clip: "m_back", timeScale: 1.3, motionScale: 0.6 },
  { clip: "m_triple", timeScale: 1.3, motionScale: 0.5 },
  { clip: "m_kick", timeScale: 1.25 },
];

const { json, bin } = readGlb(GLB);
const rig = buildRig(json);
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const motion = JSON.parse(readFileSync(MOTION, "utf8"));

/* 模型缩放：和 Character#normalizeScale 一样，按网格包围盒高度算 */
const rawHeight = (() => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const mesh of json.meshes) {
    for (const prim of mesh.primitives) {
      const a = json.accessors[prim.attributes.POSITION];
      lo = Math.min(lo, a.min[1]);
      hi = Math.max(hi, a.max[1]);
    }
  }
  return hi - lo;
})();
const modelScale = TARGET_HEIGHT / rawHeight;

const restFk = forwardKinematics(rig, makePose());
const GROUND_Y = Math.min(restFk.get("L_ToeBase").position.y, restFk.get("R_ToeBase").position.y);
// 接触判定阈值：脚趾高于地面基准 3cm（模型单位）以内算踩着地
const CONTACT = 0.03;

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const presets = OLD ? MOVES_OLD : MOVES;
const list = args.length
  ? [{ ...(presets.find((move) => move.clip === args[0]) ?? {}),
      clip: args[0], timeScale: Number(args[1] ?? presets.find((move) => move.clip === args[0])?.timeScale ?? 1) }]
  : presets;
if (OLD) console.log("【修正前】用 .bak-preFix 备份 + 当时的 timeScale/motionScale");

console.log(`模型原始高 ${rawHeight.toFixed(3)} → modelScale ×${modelScale.toFixed(3)}  地面基准 ${GROUND_Y.toFixed(4)}\n`);
console.log("clip".padEnd(9), "时长".padStart(5), "世界位移".padStart(9), "位移向".padStart(6),
  "迈步向".padStart(8), "峰值速度".padStart(8), "腾空".padStart(6), "打滑".padStart(8),
  "拟合倍率".padStart(6), "最优残余".padStart(8), "接触帧");

for (const move of list) {
  const animation = json.animations.find((a) => a.name === move.clip);
  const curve = motion[move.clip];
  if (!animation || !curve) { console.log(`${move.clip}: 缺 clip 或曲线`); continue; }

  const times = clipTimes(json, bin, animation);
  const clipDuration = times[times.length - 1];
  const playDuration = clipDuration / move.timeScale;
  const total = curve.samples.length - 1;

  // 运行时状态
  const position = new THREE.Vector3();
  const yaw = 0;
  let motionIndex = 0;
  let lift = 0;
  let peakSpeed = 0;
  let slide = 0;
  let contactFrames = 0;
  let maxLift = 0;
  const prevContact = { L_ToeBase: null, R_ToeBase: null };
  const prevLocal = { L_ToeBase: null, R_ToeBase: null };
  // 最小二乘反求「不打滑」所需的位移倍率：脚在接触期的本地位移应当正好被
  // 根位移抵消。fit≈1 说明曲线的量级本来就对，残余打滑只是动捕噪声；
  // fit 明显偏离 1 才说明缩放系数搞错了。
  let fitNum = 0;
  let fitDen = 0;
  // 摆动脚的迈步方向（模型空间，按速度加权）—— 判「动画往哪走」的判据。
  // 旧版 bug 的本质就是这个方向和根位移方向不一致（腿往左前迈、人往正前飘）。
  const stride = new THREE.Vector2();
  let lastCurve = { forward: 0, lateral: 0 };
  // 每个接触帧记下 (脚的本地位移, 曲线增量)，用来算「倍率取最优时还剩多少打滑」。
  // 如果最优残余和现状差不多，说明打滑来自数据本身（假接触、动捕噪声），
  // 再怎么调倍率都没用 —— 那就该停手，别把一个不可约的量当成没修完的 bug。
  const pairs = [];

  /* 步长必须**正好等于一个 clip 帧**（30fps ÷ timeScale）。
   * 第一版按 60fps 步进：poseAt 是阶梯采样，姿态每两步才更新一次，而根位移
   * 每步都动，于是每帧凭空多出半步的相对位移 —— 打滑量被这个采样错位灌满，
   * 原地踢腿都能量出「滑了 3.5 米」。判据本身错了，比没有判据更危险。 */
  const STEP = 1 / (curve.fps * move.timeScale);
  for (let t = 0; t <= playDuration + 1e-9; t += STEP) {
    const clipTime = Math.min(clipDuration, t * move.timeScale);

    // ── stepRootMotion ──
    const target = Math.min(total, Math.floor((clipTime / clipDuration) * total));
    if (target > motionIndex) {
      const previousIndex = motionIndex;
      const a = curve.samples[previousIndex];
      const b = curve.samples[target];
      motionIndex = target;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      const k = move.motionScale ?? 1;
      let dF = (b.forward - a.forward) * k;
      let dL = (b.lateral - a.lateral) * k;
      if (move.rootOverride) {
        const fromP = previousIndex / total;
        const toP = target / total;
        const fromEase = fromP * fromP * (3 - 2 * fromP);
        const toEase = toP * toP * (3 - 2 * toP);
        dF = ((move.rootOverride.forward ?? 0) / modelScale) * (toEase - fromEase) * k;
        dL = ((move.rootOverride.lateral ?? 0) / modelScale) * (toEase - fromEase) * k;
      }
      const before = position.clone();
      position.x += (dF * sin - dL * cos) * modelScale;
      position.z += (dF * cos + dL * sin) * modelScale;
      lastCurve = { forward: dF, lateral: dL };
      if (move.air) lift = Math.max(0, b.up * modelScale * (move.motionScale ?? 1));
      peakSpeed = Math.max(peakSpeed, position.distanceTo(before) / STEP);
    }
    maxLift = Math.max(maxLift, lift);

    /* ── 逐脚的接触与打滑 ──
     * 必须**分脚**统计：两只脚里取较低那只，换脚的那一帧会记进一大段假位移，
     * 第一版就是这么量出「踢腿原地却滑了 5.8 米」的荒谬结果。
     * 一段接触内该脚的世界位置本该不动，动了多少就是滑了多少。
     */
    const fk = forwardKinematics(rig, poseAt(json, bin, animation, clipTime, nameOf));
    const rot = new THREE.Quaternion().setFromAxisAngle(UP, yaw + MODEL_YAW_OFFSET);
    /* 只统计「上一帧也踩着地」的脚。踩上去的那一帧本地位置是从摆动相跳过来的，
     * 算进去会凭空多一大段位移 —— 第一版就是这样把原地踢腿量成滑 3.6 米。 */
    let anyContact = false;
    for (const name of ["L_ToeBase", "R_ToeBase"]) {
      const local = fk.get(name).position;
      const down = local.y - GROUND_Y <= CONTACT;
      const world = local.clone().multiplyScalar(modelScale).applyQuaternion(rot).add(position);
      if (!down) {
        // 摆动相：这只脚在空中，它的本地水平位移就是「迈步方向」
        const before = prevLocal[name];
        if (before && !prevContact[name]) {
          stride.x += local.x - before.x;
          stride.y += local.z - before.z;
        }
        prevLocal[name] = local.clone();
        prevContact[name] = null;
        continue;
      }
      anyContact = true;
      const prev = prevContact[name];
      if (prev) {
        slide += Math.hypot(world.x - prev.x, world.z - prev.z);
        // 本地位移（模型系，前=+X 侧=+Z）应当 ≈ -曲线增量
        const dx = local.x - prevLocal[name].x;
        const dz = local.z - prevLocal[name].z;
        fitNum += -(dx * lastCurve.forward + dz * lastCurve.lateral);
        fitDen += lastCurve.forward ** 2 + lastCurve.lateral ** 2;
        pairs.push({ dx, dz, cf: lastCurve.forward, cl: lastCurve.lateral });
      }
      prevLocal[name] = local.clone();
      prevContact[name] = world;
    }
    if (anyContact) contactFrames += 1;
  }

  const net = position.clone();
  const dirDeg = (Math.atan2(net.x, net.z) * 180) / Math.PI;   // 0 = 正前(+Z)，正 = 右
  const strideDeg = stride.lengthSq() > 1e-9
    ? (Math.atan2(-stride.y, stride.x) * 180) / Math.PI : NaN;
  const fit = fitDen > 1e-12 ? fitNum / fitDen : NaN;
  const slideAt = (k) => pairs.reduce(
    (sum, q) => sum + Math.hypot(q.dx + q.cf * k, q.dz + q.cl * k) * modelScale, 0);
  const slideBest = Number.isNaN(fit) ? slideAt(0) : slideAt(fit);
  console.log(
    move.clip.padEnd(9),
    `${playDuration.toFixed(2)}s`.padStart(5),
    `${Math.hypot(net.x, net.z).toFixed(2)}m`.padStart(9),
    `${dirDeg.toFixed(0)}°`.padStart(6),
    `${Number.isNaN(strideDeg) ? "--" : strideDeg.toFixed(0) + "°"}`.padStart(8),
    `${peakSpeed.toFixed(1)}m/s`.padStart(8),
    `${maxLift.toFixed(2)}m`.padStart(6),
    `${slide.toFixed(2)}m`.padStart(8),
    `${Number.isNaN(fit) ? "--" : fit.toFixed(2)}`.padStart(6),
    `${slideBest.toFixed(2)}m`.padStart(8),
    String(contactFrames).padStart(4)
  );
}

console.log("\n方向 0° = 角色正前方（世界 +Z，yaw=0），±90° = 正侧，sidestep 应 ≈ -90°（自己的右侧）。");
console.log("迈步向 = 摆动脚在模型系里的加权方向，必须和位移向一致；不一致就是「腿往左走、人往前飘」。");
console.log("打滑 = 接触帧里支撑脚世界位移的累计值。拟合倍率 = 反求的「不打滑」倍率，≈1 说明量级对。");
