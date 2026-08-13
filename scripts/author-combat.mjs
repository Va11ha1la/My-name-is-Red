/**
 * 生成战斗动作 clip 并烘进 GLB。
 *
 * 为什么不用动捕：战斗动作要的是帧级时序 —— 起手要慢到能读、命中要有定格、
 * 收招要快。这是设计出来的节奏。而且这个机甲持剑，GEAR-SONIC 只有拳击模式，
 * Tripo 的 slash 预设长 6.6 秒（巨长起手收势），两个都不能当轻攻击用。
 *
 * 姿态怎么表达（第一版踩过的坑）：
 *   手部目标必须相对**当前**肩位、并在**躯干旋转后的坐标系**里表达。
 *   第一版用 rest 肩位算绝对目标，躯干一扭肩就移位，目标立刻超出臂长，
 *   IK 只能解到够不着的地方 —— 末端误差高达 0.25 米。
 *   现在偏移量以臂长为单位、经胸腔朝向旋转，所以扭身自然带着手走，
 *   IK 恒在可达范围内，误差应当接近 0。
 *
 * 下蹲同理：只把手往下移不算蹲。真下蹲是降髋（写 Hip 位移轨道）+ 脚踩地不动，
 * 腿由 IK 自然弯曲。
 *
 * 每条 clip 打印 IK 末端误差 —— 那是「解对了没」的客观判据，不是感觉。
 *
 * 用法: node scripts/author-combat.mjs
 */

import { resolve } from "node:path";
import * as THREE from "three";
import {
  readGlb, writeGlb, appendFloats, buildRig, forwardKinematics, makePose,
  twoBoneIK, rotateBone, FORWARD, UP, RIGHT,
} from "./lib/rig.mjs";

const TARGET = resolve(import.meta.dirname, "../public/models/mecha.glb");
const FPS = 30;

const state = readGlb(TARGET);
const rig = buildRig(state.json);
const restFk = forwardKinematics(rig);

const at = (name) => {
  const entry = restFk.get(name);
  if (!entry) throw new Error(`模型缺少骨骼 ${name}`);
  return entry.position.clone();
};

const HIP_REST = at("Hip");
const ARM_LEN = at("L_Forearm").distanceTo(at("L_Upperarm")) + at("L_Hand").distanceTo(at("L_Forearm"));
const LEG_LEN = at("L_Calf").distanceTo(at("L_Thigh")) + at("L_Foot").distanceTo(at("L_Calf"));
const FOOT_Y = at("L_Foot").y;
const FOOT_Z = { L: at("L_Foot").z, R: at("R_Foot").z };

// Hip 位移的竖直分量下标：rest 平移里绝对值最大的那个（实测是局部 Z）
const HIP_REST_T = rig.byName.get("Hip").restT.clone();
const HIP_UP_AXIS = (() => {
  const abs = [Math.abs(HIP_REST_T.x), Math.abs(HIP_REST_T.y), Math.abs(HIP_REST_T.z)];
  return abs.indexOf(Math.max(...abs));
})();

console.log("骨骼地标（模型空间 forward=+X up=+Y right=+Z）:");
console.log(`  髋高 ${HIP_REST.y.toFixed(4)}  臂长 ${ARM_LEN.toFixed(4)}  腿长 ${LEG_LEN.toFixed(4)}  脚高 ${FOOT_Y.toFixed(4)}`);
console.log(`  Hip 位移竖轴 = 局部 ${"XYZ"[HIP_UP_AXIS]}（rest ${HIP_REST_T.toArray().map((v) => v.toFixed(3)).join(",")}）`);
console.log("");

/* --------------------------------------------------------- 姿态定义
 * hand: [前, 上, 右]，单位 = 臂长；相对肩关节，在胸腔朝向的坐标系里。
 *       模长必须 < 1 否则超出臂长（脚本会检查并报警）。
 * foot: [前, 右]，单位 = 腿长；世界空间、贴地，脚不跟着躯干转。
 * crouch: 降髋比例（腿长的倍数）。twist 绕 up、lean 前后倾（正 = 前倾）。
 */
const POSE = {
  guard:       { handR: [0.52, -0.30, 0.16], handL: [0.42, -0.42, 0.04], footR: [-0.12, 0.06], footL: [0.18, -0.02], crouch: 0.08, twist: -0.18, lean: 0.06 },
  windupA:     { handR: [-0.20, 0.34, 0.46], handL: [0.28, -0.32, 0.08], footR: [-0.16, 0.08], footL: [0.20, -0.02], crouch: 0.12, twist: -0.55, lean: -0.10 },
  strikeA:     { handR: [0.62, -0.08, -0.40], handL: [0.18, -0.46, 0.18], footR: [0.05, 0.04], footL: [0.30, -0.04], crouch: 0.14, twist: 0.45, lean: 0.20 },
  windupB:     { handR: [0.30, 0.10, -0.44], handL: [0.22, -0.38, 0.04], footR: [-0.10, 0.06], footL: [0.24, -0.02], crouch: 0.12, twist: 0.40, lean: 0.05 },
  strikeB:     { handR: [0.64, -0.04, 0.42], handL: [0.14, -0.50, -0.08], footR: [0.12, 0.08], footL: [0.22, -0.02], crouch: 0.16, twist: -0.40, lean: 0.22 },
  windupHeavy: { handR: [-0.08, 0.64, 0.26], handL: [-0.04, 0.60, -0.08], footR: [-0.20, 0.06], footL: [0.16, -0.02], crouch: 0.04, twist: -0.20, lean: -0.20 },
  strikeHeavy: { handR: [0.60, -0.46, 0.08], handL: [0.50, -0.50, -0.04], footR: [-0.05, 0.08], footL: [0.34, -0.04], crouch: 0.34, twist: 0.10, lean: 0.35 },
  parry:       { handR: [0.56, 0.10, 0.04], handL: [0.52, 0.05, -0.04], footR: [-0.18, 0.08], footL: [0.12, -0.02], crouch: 0.18, twist: -0.10, lean: -0.12 },
  recoil:      { handR: [0.14, -0.14, 0.42], handL: [0.10, -0.18, -0.32], footR: [-0.26, 0.10], footL: [0.04, -0.04], crouch: 0.20, twist: 0.12, lean: -0.32 },
  dodge:       { handR: [0.28, -0.44, 0.28], handL: [0.22, -0.40, -0.18], footR: [-0.05, 0.22], footL: [0.10, -0.24], crouch: 0.38, twist: 0.25, lean: 0.16 },
};

// 可达性自检：偏移模长必须留余量，否则 IK 只能解到够不着的位置
for (const [name, pose] of Object.entries(POSE)) {
  for (const key of ["handR", "handL"]) {
    const [f, u, r] = pose[key];
    const len = Math.hypot(f, u, r);
    if (len > 0.94) console.log(`⚠ ${name}.${key} 偏移模长 ${len.toFixed(3)} 接近/超出臂长`);
  }
}

/* ------------------------------------------------------- clip 时序 */

const CLIPS = [
  { name: "atk1", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.11, pose: "windupA", ease: "out" },
    { t: 0.19, pose: "strikeA", ease: "in" }, { t: 0.27, pose: "strikeA" },
    { t: 0.50, pose: "guard", ease: "out" }] },
  { name: "atk2", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.09, pose: "windupB", ease: "out" },
    { t: 0.17, pose: "strikeB", ease: "in" }, { t: 0.24, pose: "strikeB" },
    { t: 0.46, pose: "guard", ease: "out" }] },
  { name: "heavy", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.22, pose: "windupHeavy", ease: "out" },
    { t: 0.30, pose: "windupHeavy" }, { t: 0.38, pose: "strikeHeavy", ease: "in" },
    { t: 0.50, pose: "strikeHeavy" }, { t: 0.86, pose: "guard", ease: "out" }] },
  { name: "parry", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.07, pose: "parry", ease: "in" },
    { t: 0.22, pose: "parry" }, { t: 0.40, pose: "guard", ease: "out" }] },
  { name: "hit", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.06, pose: "recoil", ease: "in" },
    { t: 0.14, pose: "recoil" }, { t: 0.36, pose: "guard", ease: "out" }] },
  { name: "dodge", keys: [
    { t: 0.00, pose: "guard" }, { t: 0.10, pose: "dodge", ease: "out" },
    { t: 0.20, pose: "dodge" }, { t: 0.44, pose: "guard", ease: "out" }] },
];

/* --------------------------------------------------------- 求解 */

const SPINE = ["Waist", "Spine01", "Spine02"];
const SPINE_WEIGHT = [0.25, 0.35, 0.4];
const TRACKED = [
  "Hip", "Waist", "Spine01", "Spine02", "NeckTwist01",
  "L_Clavicle", "L_Upperarm", "L_Forearm", "L_Hand",
  "R_Clavicle", "R_Upperarm", "R_Forearm", "R_Hand",
  "L_Thigh", "L_Calf", "L_Foot", "R_Thigh", "R_Calf", "R_Foot",
];

const ease = (kind, t) =>
  kind === "in" ? t * t : kind === "out" ? 1 - (1 - t) * (1 - t) : t * t * (3 - 2 * t);

const lerpArray = (a, b, k) => a.map((v, i) => THREE.MathUtils.lerp(v, b[i], k));

function blendPose(a, b, k) {
  return {
    handR: lerpArray(a.handR, b.handR, k),
    handL: lerpArray(a.handL, b.handL, k),
    footR: lerpArray(a.footR, b.footR, k),
    footL: lerpArray(a.footL, b.footL, k),
    crouch: THREE.MathUtils.lerp(a.crouch, b.crouch, k),
    twist: THREE.MathUtils.lerp(a.twist, b.twist, k),
    lean: THREE.MathUtils.lerp(a.lean, b.lean, k),
  };
}

function samplePose(keys, time) {
  if (time <= keys[0].t) return POSE[keys[0].pose];
  const last = keys[keys.length - 1];
  if (time >= last.t) return POSE[last.pose];
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i];
    const b = keys[i + 1];
    if (time < a.t || time > b.t) continue;
    const span = b.t - a.t;
    return blendPose(POSE[a.pose], POSE[b.pose], ease(b.ease, span > 1e-6 ? (time - a.t) / span : 1));
  }
  return POSE[last.pose];
}

/** 解一帧。顺序不能反：先降髋、再摆躯干、最后 IK 四肢（四肢挂在躯干上） */
function solve(target) {
  const pose = makePose();

  // 1. 降髋：写进 Hip 的局部平移，并且**立刻进姿态**，后面所有 FK 与 IK
  //    都要看到降过的髋，否则脚的目标会按原髋高算、超出腿长被夹掉
  const hipDrop = target.crouch * LEG_LEN;
  const hipT = HIP_REST_T.clone();
  hipT.setComponent(HIP_UP_AXIS, hipT.getComponent(HIP_UP_AXIS) - hipDrop);
  pose.t.set("Hip", hipT);

  // 2. 躯干：髋部承担一小部分，脊椎自下而上分摊，形成鞭状传导
  pose.q.set("Hip", rig.byName.get("Hip").restQ.clone());
  rotateBone(rig, pose, "Hip", RIGHT, target.lean * 0.25);
  rotateBone(rig, pose, "Hip", UP, target.twist * 0.3);
  SPINE.forEach((bone, i) => {
    rotateBone(rig, pose, bone, UP, target.twist * SPINE_WEIGHT[i]);
    rotateBone(rig, pose, bone, RIGHT, target.lean * SPINE_WEIGHT[i]);
  });

  // 3. 手部目标：相对**当前**肩位，在胸腔朝向的坐标系里
  const fk = forwardKinematics(rig, pose);
  const chestQ = fk.get("Spine02").quaternion;
  const handTarget = (side, offset) => {
    const [f, u, r] = offset;
    const local = FORWARD.clone().multiplyScalar(f)
      .add(UP.clone().multiplyScalar(u))
      .add(RIGHT.clone().multiplyScalar(r))
      .multiplyScalar(ARM_LEN)
      .applyQuaternion(chestQ);
    return fk.get(`${side}_Upperarm`).position.clone().add(local);
  };

  // 脚：世界空间贴地，不跟躯干转
  const footTarget = (side, offset) =>
    new THREE.Vector3(
      HIP_REST.x + offset[0] * LEG_LEN,
      FOOT_Y,
      FOOT_Z[side] + offset[1] * LEG_LEN
    );

  const armPoleR = FORWARD.clone().negate().add(RIGHT.clone().multiplyScalar(0.6));
  const armPoleL = FORWARD.clone().negate().add(RIGHT.clone().multiplyScalar(-0.6));
  const legPole = FORWARD.clone();

  const maxError = Math.max(
    twoBoneIK(rig, pose, "R_Upperarm", "R_Forearm", "R_Hand", handTarget("R", target.handR), armPoleR),
    twoBoneIK(rig, pose, "L_Upperarm", "L_Forearm", "L_Hand", handTarget("L", target.handL), armPoleL),
    twoBoneIK(rig, pose, "R_Thigh", "R_Calf", "R_Foot", footTarget("R", target.footR), legPole),
    twoBoneIK(rig, pose, "L_Thigh", "L_Calf", "L_Foot", footTarget("L", target.footL), legPole)
  );

  return { pose, hipT, maxError };
}

/* --------------------------------------------------------- 烘焙 */

state.json.animations ??= [];
state.json.accessors ??= [];
state.json.bufferViews ??= [];

const nodeIndexByName = new Map();
state.json.nodes.forEach((node, index) => {
  if (node.name !== undefined) nodeIndexByName.set(node.name, index);
});

const authored = new Set(CLIPS.map((c) => c.name));
state.json.animations = state.json.animations.filter((a) => !authored.has(a.name));

let worstOverall = 0;
for (const clip of CLIPS) {
  const duration = clip.keys[clip.keys.length - 1].t;
  const frameCount = Math.max(2, Math.round(duration * FPS) + 1);
  const times = new Float32Array(frameCount);
  const rotations = new Map(TRACKED.map((n) => [n, new Float32Array(frameCount * 4)]));
  const hipTranslation = new Float32Array(frameCount * 3);

  let worst = 0;
  for (let f = 0; f < frameCount; f += 1) {
    const time = (f / (frameCount - 1)) * duration;
    times[f] = time;
    const { pose, hipT, maxError } = solve(samplePose(clip.keys, time));
    worst = Math.max(worst, maxError);

    hipTranslation[f * 3] = hipT.x;
    hipTranslation[f * 3 + 1] = hipT.y;
    hipTranslation[f * 3 + 2] = hipT.z;

    for (const name of TRACKED) {
      const q = pose.q.get(name) ?? rig.byName.get(name).restQ;
      const data = rotations.get(name);
      data[f * 4] = q.x;
      data[f * 4 + 1] = q.y;
      data[f * 4 + 2] = q.z;
      data[f * 4 + 3] = q.w;
    }
  }
  worstOverall = Math.max(worstOverall, worst);

  const timeAccessor = appendFloats(state, times, "SCALAR");
  state.json.accessors[timeAccessor].min = [times[0]];
  state.json.accessors[timeAccessor].max = [times[frameCount - 1]];

  const samplers = [];
  const channels = [];
  const addTrack = (name, data, type, path) => {
    const node = nodeIndexByName.get(name);
    if (node === undefined) return;
    samplers.push({ input: timeAccessor, output: appendFloats(state, data, type), interpolation: "LINEAR" });
    channels.push({ sampler: samplers.length - 1, target: { node, path } });
  };

  for (const [name, data] of rotations) addTrack(name, data, "VEC4", "rotation");
  addTrack("Hip", hipTranslation, "VEC3", "translation");

  state.json.animations.push({ name: clip.name, samplers, channels });

  const err = worst / LEG_LEN; // 用腿长归一，读起来有物理意义
  console.log(
    `+ ${clip.name.padEnd(6)} ${duration.toFixed(2)}s  ${frameCount} 帧  ${channels.length} 通道` +
      `  IK 误差 ${(err * 100).toFixed(3)}% 腿长${err > 0.01 ? "  ⚠" : ""}`
  );
}

state.json.buffers = [{ byteLength: state.bin.length }];
const total = writeGlb(TARGET, state.json, state.bin);

console.log("");
console.log(`最大 IK 末端误差 ${worstOverall.toFixed(6)} 模型单位（腿长 ${LEG_LEN.toFixed(4)}）`);
console.log(`写回 ${TARGET}`);
console.log(`clip: ${state.json.animations.map((a) => a.name).join(", ")}`);
console.log(`大小: ${(total / 1024 / 1024).toFixed(2)} MB`);
