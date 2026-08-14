/**
 * 给跑酷关离线生成专用骨骼动画。
 *
 * 现有 m_wallrun 实际是一条低姿疾跑，m_slide 后半段则仰躺举手；加速播放
 * 只能把错误动作播得更快。这里直接在 mecha 的真实 41 骨骼上用 FK + 两骨 IK
 * 写独立 clip，避免影响战斗关仍在使用的 m_* 动作：
 *
 *   pk_wallrun_left / pk_wallrun_right  墙空间里的循环蹬踏，左右手脚镜像
 *   pk_slide / pk_climb / pk_vault      低姿滑铲、首段攀越、快速跨台跳
 *   pk_swing                            双手抓链摆荡
 *   pk_wall_dismount_left/right         单墙普通蹬离，不做贴脸横翻
 *   pk_wall_exit_left/right             连续换墙时收腿横翻并展开落地
 *
 * 用法: node scripts/author-parkour.mjs
 */

import { copyFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import {
  readGlb, writeGlb, appendFloats, buildRig, forwardKinematics, makePose,
  twoBoneIK, rotateBone, FORWARD, UP, RIGHT,
} from "./lib/rig.mjs";

const TARGET = resolve(import.meta.dirname, "../public/models/mecha.glb");
const BACKUP = `${TARGET}.bak-before-parkour-author`;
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
const HIP_REST_T = rig.byName.get("Hip").restT.clone();
const ARM_LEN = at("L_Forearm").distanceTo(at("L_Upperarm"))
  + at("L_Hand").distanceTo(at("L_Forearm"));
const LEG_LEN = at("L_Calf").distanceTo(at("L_Thigh"))
  + at("L_Foot").distanceTo(at("L_Calf"));
const FOOT_Y = (at("L_Foot").y + at("R_Foot").y) * 0.5;
const FOOT_Z = { L: at("L_Foot").z, R: at("R_Foot").z };
const HIP_UP_AXIS = (() => {
  const values = HIP_REST_T.toArray().map(Math.abs);
  return values.indexOf(Math.max(...values));
})();

const SPINE = ["Waist", "Spine01", "Spine02"];
const SPINE_WEIGHT = [0.24, 0.34, 0.42];
const TRACKED = [
  "Hip", "Waist", "Spine01", "Spine02", "NeckTwist01",
  "L_Clavicle", "L_Upperarm", "L_Forearm", "L_Hand",
  "R_Clavicle", "R_Upperarm", "R_Forearm", "R_Hand",
  "L_Thigh", "L_Calf", "L_Foot", "R_Thigh", "R_Calf", "R_Foot",
];

/* hand = [前, 上, 右]，以臂长为单位并跟随胸腔坐标系。
 * foot = [前, 上, 右]，以腿长为单位、落在模型世界空间。
 * crouch 是降髋占腿长的比例；lean/roll/twist 是弧度。 */
const SLIDE = {
  enter: {
    worldHands: true,
    handR: [0.38, -0.42, 0.14], handL: [0.10, -0.32, -0.14],
    footR: [0.36, 0.02, 0.02], footL: [-0.08, 0.08, -0.04],
    crouch: 0.34, lean: -0.34, roll: -0.02, twist: -0.04,
  },
  low: {
    worldHands: true,
    handR: [0.58, -0.58, 0.15], handL: [0.32, -0.50, -0.14],
    footR: [0.86, 0.00, 0.00], footL: [-0.12, 0.08, -0.03],
    crouch: 0.65, lean: -1.28, roll: -0.03, twist: -0.06,
  },
  scrape: {
    worldHands: true,
    handR: [0.20, -0.62, 0.18], handL: [0.52, -0.54, -0.12],
    footR: [0.92, 0.00, 0.00], footL: [-0.04, 0.12, -0.03],
    crouch: 0.68, lean: -1.42, roll: -0.04, twist: -0.08,
  },
  hold: {
    worldHands: true,
    handR: [-0.24, -0.58, 0.20], handL: [0.62, -0.60, -0.15],
    footR: [0.82, 0.00, 0.00], footL: [0.05, 0.17, -0.02],
    crouch: 0.67, lean: -1.38, roll: -0.02, twist: 0.06,
  },
  drag: {
    worldHands: true,
    handR: [0.58, -0.64, 0.18], handL: [-0.24, -0.54, -0.14],
    footR: [0.94, 0.00, 0.00], footL: [-0.16, 0.09, -0.03],
    crouch: 0.67, lean: -1.47, roll: -0.04, twist: -0.08,
  },
  exit: {
    worldHands: true,
    handR: [0.42, -0.40, 0.10], handL: [0.22, -0.34, -0.10],
    footR: [0.28, 0.02, 0.02], footL: [0.02, 0.04, -0.03],
    crouch: 0.26, lean: -0.28, roll: 0, twist: 0,
  },
};

/* Reference 13.7–15.0s is a knee-slide / burst, not a fully prone crawl. The
 * lead leg stays long, the rear knee carries the weight, and the torso holds
 * roughly 40–50 degrees while one hand skims the floor. Keep the older prone
 * slide above for the standalone low-beam interaction. */
const DASH = {
  dashEnter: {
    worldHands: true,
    handR: [0.40, -0.20, 0.26], handL: [-0.08, -0.54, -0.24],
    footR: [0.62, 0.04, -0.04], footL: [-0.08, 0.22, 0.05],
    crouch: 0.30, lean: -0.68, roll: -0.12, twist: -0.08,
  },
  dashLow: {
    worldHands: true,
    handR: [0.34, -0.10, 0.32], handL: [-0.34, -0.68, -0.27],
    footR: [0.84, 0.04, -0.04], footL: [0.00, 0.25, 0.06],
    crouch: 0.43, lean: -1.14, roll: -0.62, twist: -0.20,
  },
  dashHold: {
    worldHands: true,
    handR: [0.18, -0.08, 0.34], handL: [-0.48, -0.69, -0.28],
    footR: [0.86, 0.04, -0.04], footL: [0.08, 0.26, 0.06],
    crouch: 0.45, lean: -1.26, roll: -0.72, twist: -0.24,
  },
  dashSweep: {
    worldHands: true,
    handR: [-0.42, -0.16, 0.34], handL: [0.26, -0.66, -0.26],
    footR: [0.84, 0.05, -0.04], footL: [-0.02, 0.23, 0.05],
    crouch: 0.42, lean: -1.18, roll: -0.58, twist: -0.08,
  },
  dashExit: {
    worldHands: true,
    handR: [0.38, -0.22, 0.18], handL: [0.10, -0.40, -0.18],
    footR: [0.32, 0.04, -0.03], footL: [-0.12, 0.08, 0.03],
    crouch: 0.16, lean: -0.38, roll: -0.10, twist: 0,
  },
};

/* Dedicated parkour sprint. The combat run has the right cadence only after
 * 2.05x playback, but its upright hips and shallow contacts still read as a
 * jog at 14m/s. Keep a 0.60s full cycle (matching the reference cadence) and
 * put the extra energy into forward lean, knee drive and opposing arm swing. */
const RUN = {
  runContactR: {
    worldHands: true,
    handR: [-0.38, -0.24, 0.25], handL: [0.56, -0.04, -0.22],
    footR: [0.58, 0.01, -0.08], footL: [-0.44, 0.10, 0.08],
    crouch: 0.17, lean: -0.70, roll: -0.035, twist: -0.14,
  },
  runFlightR: {
    worldHands: true,
    handR: [0.02, -0.30, 0.25], handL: [0.18, -0.20, -0.22],
    footR: [0.28, 0.20, -0.08], footL: [0.02, 0.42, 0.08],
    crouch: 0.04, lean: -0.72, roll: 0.025, twist: 0.03,
  },
  runContactL: {
    worldHands: true,
    handR: [0.56, -0.04, 0.25], handL: [-0.38, -0.24, -0.22],
    footR: [-0.44, 0.10, -0.08], footL: [0.58, 0.01, 0.08],
    crouch: 0.17, lean: -0.70, roll: 0.035, twist: 0.14,
  },
  runFlightL: {
    worldHands: true,
    handR: [0.18, -0.20, 0.25], handL: [0.02, -0.30, -0.22],
    footR: [0.02, 0.42, -0.08], footL: [0.28, 0.20, 0.08],
    crouch: 0.04, lean: -0.72, roll: -0.025, twist: -0.03,
  },
};

/* 参考片 1.2~2.0 秒的第一处比后两处更长：角色先双腿收紧上台，
 * 滞空后才展开双臂，最后单脚接跑。单独烘一条较长的 climb，避免把后两处
 * 0.68 秒快速跨台动作硬套到这里。 */
const CLIMB = {
  climbLift: {
    worldHands: true,
    handR: [0.16, -0.28, 0.24], handL: [-0.10, -0.30, -0.20],
    footR: [0.26, 0.60, -0.26], footL: [-0.14, 0.26, 0.26],
    crouch: 0.10, lean: -0.38, roll: 0, twist: -0.03,
  },
  climbFloat: {
    worldHands: true,
    handR: [0.08, -0.38, 0.18], handL: [-0.04, -0.42, -0.16],
    footR: [0.20, 0.56, -0.26], footL: [-0.04, 0.32, 0.26],
    crouch: 0.14, lean: -0.42, roll: 0, twist: -0.02,
  },
  climbPlant: {
    worldHands: true,
    handR: [0.34, -0.18, 0.20], handL: [0.28, -0.22, -0.18],
    footR: [0.28, 0.46, -0.24], footL: [0.04, 0.50, 0.24],
    crouch: 0.18, lean: -0.54, roll: 0, twist: 0,
  },
  climbPress: {
    worldHands: true,
    handR: [0.40, -0.20, 0.20], handL: [0.38, -0.22, -0.18],
    footR: [0.18, 0.54, -0.20], footL: [0.02, 0.50, 0.20],
    crouch: 0.24, lean: -0.62, roll: 0, twist: 0,
  },
  climbOpen: {
    worldHands: true,
    handR: [0.08, -0.02, 0.80], handL: [-0.02, -0.06, -0.70],
    footR: [0.36, 0.16, -0.12], footL: [0.10, 0.40, 0.12],
    crouch: 0.14, lean: -0.22, roll: -0.03, twist: -0.04,
  },
  climbLand: {
    worldHands: true,
    handR: [0.06, -0.14, 0.42], handL: [-0.10, -0.18, -0.38],
    footR: [0.22, 0.03, -0.10], footL: [-0.12, 0.18, 0.10],
    crouch: 0.22, lean: -0.32, roll: 0, twist: 0,
  },
};

const VAULT = {
  /* 8.0~8.7 和 15.5~16.2 秒逐帧都不是单手侧翻：起跳脚蹬地、领膝抬高，
   * 越过台沿时双臂张开保持平衡，随后双膝压成紧凑团身落地。 */
  vaultDrive: {
    worldHands: true,
    handR: [0.02, -0.12, 0.36], handL: [-0.10, -0.16, -0.32],
    footR: [0.18, 0.22, -0.05], footL: [-0.14, 0.04, 0.05],
    crouch: 0.08, lean: -0.30, roll: 0, twist: -0.04,
  },
  vaultRise: {
    worldHands: true,
    handR: [0.00, -0.10, 0.32], handL: [-0.08, -0.14, -0.30],
    footR: [0.30, 0.58, -0.20], footL: [-0.12, 0.16, 0.20],
    crouch: 0.10, lean: -0.24, roll: 0, twist: -0.03,
  },
  vaultOpen: {
    worldHands: true,
    handR: [-0.02, 0.10, 0.52], handL: [0.02, -0.04, -0.80],
    footR: [0.34, 0.56, -0.22], footL: [-0.02, 0.30, 0.22],
    crouch: 0.14, lean: -0.18, roll: 0, twist: 0,
  },
  vaultTuck: {
    worldHands: true,
    handR: [-0.06, -0.46, 0.12], handL: [-0.06, -0.46, -0.12],
    footR: [0.18, 0.52, -0.26], footL: [0.06, 0.48, 0.26],
    crouch: 0.28, lean: -0.28, roll: 0, twist: 0,
  },
  vaultLand: {
    worldHands: true,
    handR: [-0.10, -0.42, 0.08], handL: [-0.10, -0.42, -0.08],
    footR: [0.10, 0.08, -0.26], footL: [-0.08, 0.06, 0.26],
    crouch: 0.30, lean: -0.34, roll: 0, twist: 0,
  },
};

/* 双手抓链、身体后摆、收腿过最低点、前送脱手。手目标使用世界方向，
 * 避免胸腔前后倾时双手从同一个链环上滑开。 */
const SWING = {
  swingGrab: {
    worldHands: true,
    handR: [0.14, 0.82, 0.055], handL: [0.14, 0.82, -0.055],
    footR: [-0.18, 0.12, 0.02], footL: [-0.34, 0.18, -0.02],
    crouch: 0.06, lean: 0.10, roll: 0, twist: 0,
  },
  swingTrail: {
    worldHands: true,
    handR: [0.08, 0.88, 0.05], handL: [0.08, 0.88, -0.05],
    footR: [-0.58, 0.28, 0.02], footL: [-0.42, 0.34, -0.02],
    crouch: 0.12, lean: 0.24, roll: -0.03, twist: -0.04,
  },
  swingTuck: {
    worldHands: true,
    handR: [0.10, 0.90, 0.05], handL: [0.10, 0.90, -0.05],
    footR: [0.04, 0.48, 0.02], footL: [-0.18, 0.46, -0.02],
    crouch: 0.24, lean: -0.08, roll: 0.02, twist: 0.04,
  },
  swingRelease: {
    worldHands: true,
    handR: [0.62, 0.34, 0.14], handL: [0.62, 0.34, -0.14],
    footR: [0.22, 0.22, 0.02], footL: [-0.10, 0.30, -0.02],
    crouch: 0.12, lean: -0.34, roll: 0, twist: 0,
  },
  swingLand: {
    worldHands: true,
    handR: [0.28, -0.18, 0.18], handL: [0.12, -0.20, -0.18],
    footR: [0.20, 0.02, 0.02], footL: [-0.12, 0.03, -0.02],
    crouch: 0.22, lean: -0.38, roll: 0, twist: 0,
  },
};

function wallPose(wallSign, phase) {
  /* wallSign: -1 左墙，+1 右墙（模型的 right = +Z）。
     A/B 两个相反接触相形成无缝循环；跑酷关运行时只侧压 22°，保持参考片里
     躯干接近竖直的疾跑轮廓，不再沿用战斗墙跑的 78° 横躺姿态。 */
  const a = phase === "a";
  return {
    chestHands: true,
    worldHands: true,
    /* Long opposing reaches stop the wall cycle reading as a compact squat:
       one foot drives high/forward while the other stretches low/back, and
       the arms counter-punch along the wall instead of meeting at the chest. */
    handR: [a ? -0.55 : 0.55, -0.05, 0.28 + wallSign * 0.03],
    handL: [a ? 0.55 : -0.55, -0.05, -0.28 + wallSign * 0.03],
    footR: [a ? -0.48 : 0.52, a ? 0.20 : 0.56, wallSign * 0.025],
    footL: [a ? 0.52 : -0.48, a ? 0.56 : 0.20, wallSign * 0.025],
    crouch: 0.04,
    lean: -0.42,
    roll: wallSign * 0.08,
    twist: a ? -0.18 : 0.18,
  };
}

function wallMid(wallSign, fromA) {
  return {
    chestHands: true,
    worldHands: true,
    handR: [fromA ? 0.10 : -0.04, 0.0, 0.32 + wallSign * 0.03],
    handL: [fromA ? -0.04 : 0.10, 0.0, -0.32 + wallSign * 0.03],
    footR: [fromA ? 0.08 : 0.18, fromA ? 0.40 : 0.27, wallSign * 0.025],
    footL: [fromA ? 0.18 : 0.08, fromA ? 0.27 : 0.40, wallSign * 0.025],
    crouch: 0.08,
    lean: -0.46,
    roll: wallSign * 0.10,
    twist: fromA ? -0.05 : 0.05,
  };
}

function wallExitPose(wallSign, phase) {
  /* 参考片的脱墙不是“收腿后直接落地”：约 0.2 秒处头脚明确倒置，随后才
     展开接地。WallRunner 的 22° 只是贴墙倾角，不能代替这一整圈横翻。
     flip 绕模型前向轴烘进 Hip；左右墙使用相反方向，最终都回到 2π。 */
  if (phase === "contact") return {
    handR: [0.30, -0.18, 0.20], handL: [0.08, -0.02, -0.20],
    footR: [0.34, 0.45, wallSign * 0.03], footL: [-0.10, 0.30, wallSign * 0.03],
    crouch: 0.10, lean: -0.36, roll: wallSign * 0.08, twist: wallSign * -0.10,
    flip: 0,
  };
  if (phase === "tuck") return {
    handR: [0.18, -0.14, 0.24], handL: [0.18, -0.14, -0.24],
    footR: [0.10, 0.45, wallSign * 0.02], footL: [-0.10, 0.43, wallSign * 0.02],
    crouch: 0.28, lean: -0.42, roll: wallSign * 0.12, twist: wallSign * -0.16,
    flip: wallSign * Math.PI * 0.40,
  };
  if (phase === "invert") return {
    handR: [0.14, -0.12, 0.22], handL: [0.14, -0.12, -0.22],
    footR: [0.08, 0.47, wallSign * 0.02], footL: [-0.08, 0.46, wallSign * 0.02],
    crouch: 0.31, lean: -0.38, roll: wallSign * 0.10, twist: wallSign * -0.10,
    flip: wallSign * Math.PI,
  };
  if (phase === "open") return {
    handR: [0.34, -0.14, 0.55], handL: [0.00, -0.22, -0.55],
    footR: [0.18, 0.10, 0.03], footL: [-0.12, 0.08, -0.03],
    crouch: 0.16, lean: -0.28, roll: wallSign * 0.03, twist: wallSign * 0.06,
    flip: wallSign * Math.PI * 1.65,
  };
  return {
    handR: [0.16, -0.22, 0.20], handL: [0.04, -0.18, -0.20],
    footR: [0.24, 0.02, 0.02], footL: [-0.10, 0.03, -0.02],
    crouch: 0.20, lean: -0.36, roll: 0, twist: 0,
    flip: wallSign * Math.PI * 2,
  };
}

function wallDismountPose(wallSign, phase) {
  /* 前两段教学墙在参考中只做一次短促蹬离：躯干始终朝上，外侧膝先领，
     双臂打开找平衡。不能复用完整横翻，否则每面墙结束都会无端贴脸倒置。 */
  if (phase === "contact") return {
    handR: [0.24, -0.14, 0.20], handL: [0.02, -0.04, -0.20],
    footR: [0.32, 0.40, wallSign * 0.03], footL: [-0.12, 0.28, wallSign * 0.03],
    crouch: 0.10, lean: -0.34, roll: wallSign * 0.08, twist: wallSign * -0.10,
    flip: 0,
  };
  if (phase === "push") return {
    handR: [0.20, -0.06, 0.42], handL: [0.10, -0.10, -0.34],
    footR: [0.24, 0.46, wallSign * 0.02], footL: [-0.04, 0.30, wallSign * 0.02],
    crouch: 0.16, lean: -0.30, roll: wallSign * 0.04, twist: wallSign * -0.08,
    flip: 0,
  };
  if (phase === "float") return {
    handR: [0.18, -0.12, 0.50], handL: [0.02, -0.16, -0.44],
    footR: [0.30, 0.22, 0.02], footL: [-0.12, 0.18, -0.02],
    crouch: 0.12, lean: -0.28, roll: wallSign * 0.02, twist: 0,
    flip: 0,
  };
  return {
    handR: [0.18, -0.20, 0.22], handL: [0.02, -0.18, -0.20],
    footR: [0.24, 0.02, 0.02], footL: [-0.12, 0.04, -0.02],
    crouch: 0.22, lean: -0.38, roll: 0, twist: 0,
    flip: 0,
  };
}

const POSES = {
  ...RUN,
  ...SLIDE,
  ...DASH,
  ...CLIMB,
  ...VAULT,
  ...SWING,
  wallLeftA: wallPose(-1, "a"), wallLeftMidA: wallMid(-1, true),
  wallLeftB: wallPose(-1, "b"), wallLeftMidB: wallMid(-1, false),
  wallRightA: wallPose(1, "a"), wallRightMidA: wallMid(1, true),
  wallRightB: wallPose(1, "b"), wallRightMidB: wallMid(1, false),
  exitLeftContact: wallExitPose(-1, "contact"), exitLeftTuck: wallExitPose(-1, "tuck"),
  exitLeftInvert: wallExitPose(-1, "invert"), exitLeftOpen: wallExitPose(-1, "open"),
  exitLeftLand: wallExitPose(-1, "land"),
  exitRightContact: wallExitPose(1, "contact"), exitRightTuck: wallExitPose(1, "tuck"),
  exitRightInvert: wallExitPose(1, "invert"), exitRightOpen: wallExitPose(1, "open"),
  exitRightLand: wallExitPose(1, "land"),
  dismountLeftContact: wallDismountPose(-1, "contact"),
  dismountLeftPush: wallDismountPose(-1, "push"),
  dismountLeftFloat: wallDismountPose(-1, "float"),
  dismountLeftLand: wallDismountPose(-1, "land"),
  dismountRightContact: wallDismountPose(1, "contact"),
  dismountRightPush: wallDismountPose(1, "push"),
  dismountRightFloat: wallDismountPose(1, "float"),
  dismountRightLand: wallDismountPose(1, "land"),
};

const CLIPS = [
  { name: "pk_run", keys: [
    /* Keep the 0.60s reference cadence but remove the soft quarter-beat
       pendulum: explode out of contact in 0.11s, hang for 0.19s, then
       accelerate into the next foot strike. */
    { t: 0.00, pose: "runContactR" }, { t: 0.11, pose: "runFlightR", ease: "out" },
    { t: 0.30, pose: "runContactL", ease: "in" },
    { t: 0.41, pose: "runFlightL", ease: "out" },
    { t: 0.60, pose: "runContactR", ease: "in" },
  ] },
  { name: "pk_wallrun_left", keys: [
    { t: 0.00, pose: "wallLeftA" }, { t: 0.16, pose: "wallLeftMidA" },
    { t: 0.32, pose: "wallLeftB" }, { t: 0.48, pose: "wallLeftMidB" },
    { t: 0.64, pose: "wallLeftA" },
  ] },
  { name: "pk_wallrun_right", keys: [
    { t: 0.00, pose: "wallRightA" }, { t: 0.16, pose: "wallRightMidA" },
    { t: 0.32, pose: "wallRightB" }, { t: 0.48, pose: "wallRightMidB" },
    { t: 0.64, pose: "wallRightA" },
  ] },
  { name: "pk_slide", keys: [
    { t: 0.00, pose: "enter" }, { t: 0.08, pose: "low", ease: "in" },
    { t: 0.20, pose: "scrape" }, { t: 0.38, pose: "hold" },
    { t: 0.52, pose: "drag" }, { t: 0.68, pose: "exit", ease: "out" },
  ] },
  { name: "pk_dash", keys: [
    { t: 0.00, pose: "dashEnter" }, { t: 0.14, pose: "dashLow", ease: "in" },
    { t: 0.34, pose: "dashHold" }, { t: 0.62, pose: "dashSweep" },
    { t: 0.90, pose: "dashExit", ease: "out" },
  ] },
  { name: "pk_climb", keys: [
    { t: 0.00, pose: "climbLift" }, { t: 0.16, pose: "climbFloat", ease: "in" },
    { t: 0.30, pose: "climbPlant" }, { t: 0.46, pose: "climbPress" },
    { t: 0.66, pose: "climbOpen" }, { t: 0.88, pose: "climbLand", ease: "out" },
  ] },
  { name: "pk_vault", keys: [
    { t: 0.00, pose: "vaultDrive" }, { t: 0.18, pose: "vaultRise", ease: "in" },
    { t: 0.36, pose: "vaultOpen" }, { t: 0.52, pose: "vaultTuck" },
    { t: 0.68, pose: "vaultLand", ease: "out" },
  ] },
  { name: "pk_swing", keys: [
    { t: 0.00, pose: "swingGrab" }, { t: 0.18, pose: "swingTrail", ease: "in" },
    { t: 0.48, pose: "swingTuck" }, { t: 0.78, pose: "swingRelease", ease: "out" },
    { t: 1.10, pose: "swingLand", ease: "out" },
  ] },
  { name: "pk_wall_exit_left", keys: [
    { t: 0.00, pose: "exitLeftContact" }, { t: 0.12, pose: "exitLeftTuck", ease: "in" },
    { t: 0.28, pose: "exitLeftInvert" }, { t: 0.50, pose: "exitLeftOpen" },
    { t: 0.68, pose: "exitLeftLand", ease: "out" }, { t: 0.76, pose: "exitLeftLand" },
  ] },
  { name: "pk_wall_exit_right", keys: [
    { t: 0.00, pose: "exitRightContact" }, { t: 0.12, pose: "exitRightTuck", ease: "in" },
    { t: 0.28, pose: "exitRightInvert" }, { t: 0.50, pose: "exitRightOpen" },
    { t: 0.68, pose: "exitRightLand", ease: "out" }, { t: 0.76, pose: "exitRightLand" },
  ] },
  { name: "pk_wall_dismount_left", keys: [
    { t: 0.00, pose: "dismountLeftContact" }, { t: 0.14, pose: "dismountLeftPush", ease: "in" },
    { t: 0.38, pose: "dismountLeftFloat" }, { t: 0.66, pose: "dismountLeftLand", ease: "out" },
    { t: 0.76, pose: "dismountLeftLand" },
  ] },
  { name: "pk_wall_dismount_right", keys: [
    { t: 0.00, pose: "dismountRightContact" }, { t: 0.14, pose: "dismountRightPush", ease: "in" },
    { t: 0.38, pose: "dismountRightFloat" }, { t: 0.66, pose: "dismountRightLand", ease: "out" },
    { t: 0.76, pose: "dismountRightLand" },
  ] },
];

const smooth = (t) => t * t * (3 - 2 * t);
const ease = (kind, t) => kind === "in" ? t * t
  : kind === "out" ? 1 - (1 - t) * (1 - t) : smooth(t);
const lerpArray = (a, b, k) => a.map((v, i) => THREE.MathUtils.lerp(v, b[i], k));

function blendPose(a, b, k) {
  return {
    handR: lerpArray(a.handR, b.handR, k), handL: lerpArray(a.handL, b.handL, k),
    footR: lerpArray(a.footR, b.footR, k), footL: lerpArray(a.footL, b.footL, k),
    crouch: THREE.MathUtils.lerp(a.crouch, b.crouch, k),
    lean: THREE.MathUtils.lerp(a.lean, b.lean, k),
    roll: THREE.MathUtils.lerp(a.roll, b.roll, k),
    twist: THREE.MathUtils.lerp(a.twist, b.twist, k),
    flip: THREE.MathUtils.lerp(a.flip ?? 0, b.flip ?? 0, k),
    worldHands: Boolean(a.worldHands || b.worldHands),
    chestHands: Boolean(a.chestHands || b.chestHands),
  };
}

function samplePose(keys, time) {
  if (time <= keys[0].t) return POSES[keys[0].pose];
  const last = keys[keys.length - 1];
  if (time >= last.t) return POSES[last.pose];
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i], b = keys[i + 1];
    if (time < a.t || time > b.t) continue;
    const t = (time - a.t) / Math.max(1e-6, b.t - a.t);
    return blendPose(POSES[a.pose], POSES[b.pose], ease(b.ease, t));
  }
  return POSES[last.pose];
}

function solve(target) {
  const pose = makePose();
  const hipT = HIP_REST_T.clone();
  hipT.setComponent(HIP_UP_AXIS,
    hipT.getComponent(HIP_UP_AXIS) - target.crouch * LEG_LEN);
  pose.t.set("Hip", hipT);

  rotateBone(rig, pose, "Hip", RIGHT, target.lean * 0.28);
  rotateBone(rig, pose, "Hip", FORWARD, target.roll * 0.22);
  rotateBone(rig, pose, "Hip", UP, target.twist * 0.22);
  SPINE.forEach((bone, i) => {
    rotateBone(rig, pose, bone, RIGHT, target.lean * SPINE_WEIGHT[i]);
    rotateBone(rig, pose, bone, FORWARD, target.roll * SPINE_WEIGHT[i]);
    rotateBone(rig, pose, bone, UP, target.twist * SPINE_WEIGHT[i]);
  });

  const fk = forwardKinematics(rig, pose);
  const chestQ = fk.get("Spine02").quaternion;
  const handTarget = (side, offset) => {
    const [f, u, r] = offset;
    const delta = FORWARD.clone().multiplyScalar(f)
      .add(UP.clone().multiplyScalar(u))
      .add(RIGHT.clone().multiplyScalar(r))
      .multiplyScalar(ARM_LEN);
    if (!target.worldHands) delta.applyQuaternion(chestQ);
    const origin = target.chestHands
      ? fk.get("Spine02").position
      : fk.get(`${side}_Upperarm`).position;
    return origin.clone().add(delta);
  };
  const footTarget = (side, offset) => {
    const [f, u, r] = offset;
    return new THREE.Vector3(
      HIP_REST.x + f * LEG_LEN,
      FOOT_Y + u * LEG_LEN,
      FOOT_Z[side] + r * LEG_LEN
    );
  };

  const errors = [
    twoBoneIK(rig, pose, "R_Upperarm", "R_Forearm", "R_Hand",
      handTarget("R", target.handR), FORWARD.clone().negate().add(RIGHT.clone().multiplyScalar(0.55))),
    twoBoneIK(rig, pose, "L_Upperarm", "L_Forearm", "L_Hand",
      handTarget("L", target.handL), FORWARD.clone().negate().add(RIGHT.clone().multiplyScalar(-0.55))),
    twoBoneIK(rig, pose, "R_Thigh", "R_Calf", "R_Foot",
      footTarget("R", target.footR), FORWARD),
    twoBoneIK(rig, pose, "L_Thigh", "L_Calf", "L_Foot",
      footTarget("L", target.footL), FORWARD),
  ];
  /* IK 先解局部收腿/展臂，再整体翻转；顺序反过来会让世界空间 IK 把倒置姿态
     又硬拽回直立，正是旧版“只有腿在动、身体没翻”的根因。 */
  if (Math.abs(target.flip ?? 0) > 1e-6) {
    rotateBone(rig, pose, "Hip", FORWARD, target.flip);
  }
  return { pose, hipT, maxError: Math.max(...errors) };
}

state.json.animations ??= [];
state.json.accessors ??= [];
state.json.bufferViews ??= [];
const authored = new Set(CLIPS.map((clip) => clip.name));
state.json.animations = state.json.animations.filter((clip) => !authored.has(clip.name));
const nodeIndexByName = new Map();
state.json.nodes.forEach((node, index) => {
  if (node.name !== undefined) nodeIndexByName.set(node.name, index);
});

let worstOverall = 0;
for (const clip of CLIPS) {
  const duration = clip.keys.at(-1).t;
  const frameCount = Math.round(duration * FPS) + 1;
  const times = new Float32Array(frameCount);
  const rotations = new Map(TRACKED.map((name) => [name, new Float32Array(frameCount * 4)]));
  const hipTranslation = new Float32Array(frameCount * 3);
  let worst = 0;

  for (let frame = 0; frame < frameCount; frame += 1) {
    const time = (frame / (frameCount - 1)) * duration;
    times[frame] = time;
    const { pose, hipT, maxError } = solve(samplePose(clip.keys, time));
    worst = Math.max(worst, maxError);
    hipTranslation.set(hipT.toArray(), frame * 3);
    for (const [name, data] of rotations) {
      const q = pose.q.get(name) ?? rig.byName.get(name).restQ;
      data.set(q.toArray(), frame * 4);
    }
  }
  worstOverall = Math.max(worstOverall, worst);

  const timeAccessor = appendFloats(state, times, "SCALAR");
  state.json.accessors[timeAccessor].min = [times[0]];
  state.json.accessors[timeAccessor].max = [times.at(-1)];
  const samplers = [], channels = [];
  const addTrack = (name, data, type, path) => {
    const node = nodeIndexByName.get(name);
    if (node === undefined) return;
    samplers.push({ input: timeAccessor, output: appendFloats(state, data, type), interpolation: "LINEAR" });
    channels.push({ sampler: samplers.length - 1, target: { node, path } });
  };
  for (const [name, data] of rotations) addTrack(name, data, "VEC4", "rotation");
  addTrack("Hip", hipTranslation, "VEC3", "translation");
  state.json.animations.push({ name: clip.name, samplers, channels });

  console.log(
    `+ ${clip.name.padEnd(20)} ${duration.toFixed(2)}s · ${frameCount} 帧 · `
    + `IK 误差 ${((worst / LEG_LEN) * 100).toFixed(3)}% 腿长`
  );
}

if (worstOverall / LEG_LEN > 0.012) {
  throw new Error(`IK 末端误差过大：${((worstOverall / LEG_LEN) * 100).toFixed(2)}% 腿长`);
}

if (!existsSync(BACKUP)) copyFileSync(TARGET, BACKUP);
state.json.buffers = [{ byteLength: state.bin.length }];
const bytes = writeGlb(TARGET, state.json, state.bin);
console.log(`✓ 写回 ${TARGET} · ${(bytes / 1024 / 1024).toFixed(2)} MB`);
console.log(`  首次备份 ${BACKUP}`);
