/**
 * 弹簧咬击镜头盲测：不加载 Boss 资产，只验证镜头语言的空间关系。
 *
 * 这里故意不检查某个“看起来差不多”的 FOV 数字，而检查参考视频里真正
 * 可复现的三件事：蓄力机位稳定、突刺沿纵深冲出、突刺读完立刻恢复
 * 普通跟随；严禁再追加敌我展示或横向脱离镜头。
 */

import * as THREE from "three";
import { FollowCamera } from "../src/camera.js";

const DT = 1 / 60;
const checks = [];
const check = (name, pass, detail = "") => {
  checks.push(pass);
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? `：${detail}` : ""}`);
};

const camera = new FollowCamera(16 / 9);
const player = new THREE.Vector3(0, 0, -7.2);
const boss = new THREE.Vector3(0, 0, 0);
const velocity = new THREE.Vector3(-5.4, 0, 0);
camera.setLock(boss, 4.1);

const update = (bossState, bossMove = "bite", colliders = null) => {
  camera.update(player, DT, { velocity, bossState, bossMove, colliders });
};
const screen = (point) => {
  camera.camera.updateMatrixWorld(true);
  const p = point.clone().add(new THREE.Vector3(0, 1.2, 0)).project(camera.camera);
  return { x: p.x, y: p.y, z: p.z };
};

// 先让普通锁定镜头稳定，再进入咬击，避免测试依赖构造器的初始零位姿。
for (let i = 0; i < 90; i += 1) update("chase", null);
for (let i = 0; i < 16; i += 1) {
  player.x -= 0.04;
  update("windup");
}
const portraitA = camera.camera.position.clone();
const portraitPlayerA = screen(player);
for (let i = 0; i < 46; i += 1) {
  player.x -= 0.04;
  update("windup");
}
const portraitB = camera.camera.position.clone();
const portraitPlayerB = screen(player);
check("蓄力使用正面定机位", camera.attackShot === "bite-portrait",
  camera.attackShot ?? "none");
check("玩家横跑时始终留在蓄力镜头内框",
  Math.max(Math.abs(portraitPlayerA.x), Math.abs(portraitPlayerB.x)) < 0.65
    && Math.max(Math.abs(portraitPlayerA.y), Math.abs(portraitPlayerB.y)) < 0.65,
  `x ${portraitPlayerA.x.toFixed(3)}→${portraitPlayerB.x.toFixed(3)} · y ${portraitPlayerA.y.toFixed(3)}→${portraitPlayerB.y.toFixed(3)}`);
camera.keepCombatantsInFrame(player, boss, { subjectHeight: 2.15, targetHeight: 4.1 });
check("即使蓄力特写也不能裁掉玩家", camera.frameGuard.playerRatio <= 1,
  `玩家画幅比 ${camera.frameGuard.playerRatio.toFixed(3)}`);

// 挥出第一帧仍是正面纵深镜头，但切镜本身不能触发整屏特效。
update("strike");
const depthPosition = camera.camera.position.clone();
const launchCue = camera.consumeAttackCue();
check("弹射先沿纵深冲向镜头", camera.attackShot === "bite-depth",
  camera.attackShot ?? "none");
check("弹射切镜不触发速度线", launchCue === null, launchCue ?? "none");

const seenAfterThrust = new Set([camera.attackShot]);
let previousDepth = depthPosition.clone();
let maxDepthStep = 0;
let maxDepthFrame = 0;
for (let i = 0; i < 9; i += 1) {
  update("strike");
  seenAfterThrust.add(camera.attackShot ?? "follow");
  camera.keepCombatantsInFrame(player, boss, {
    subjectHeight: 2.15, targetHeight: 4.1, dt: DT,
  });
  maxDepthStep = Math.max(
    maxDepthStep, previousDepth.distanceTo(camera.camera.position));
  maxDepthFrame = Math.max(
    maxDepthFrame, camera.frameGuard.playerRatio, camera.frameGuard.bossRatio);
  previousDepth.copy(camera.camera.position);
}
check("突刺镜头自身保持连续", maxDepthStep < 0.8,
  `最大单帧位移 ${maxDepthStep.toFixed(2)}m`);
check("突刺过程中人物不出框", maxDepthFrame <= 1,
  `最大画幅比 ${maxDepthFrame.toFixed(3)}`);

const beforeReturn = camera.camera.position.clone();
let returnStep = Infinity;
for (let i = 0; i < 5; i += 1) {
  update("strike");
  seenAfterThrust.add(camera.attackShot ?? "follow");
  camera.keepCombatantsInFrame(player, boss, {
    subjectHeight: 2.15, targetHeight: 4.1, dt: DT,
  });
  if (camera.attackShot === null) {
    returnStep = beforeReturn.distanceTo(camera.camera.position);
    break;
  }
}
check("突刺结束立即交还普通跟随", camera.attackShot === null,
  camera.attackShot ?? "follow");
check("交还普通视角没有位置跳变", returnStep < 1.0,
  `交还帧位移 ${returnStep.toFixed(2)}m`);
check("已取消敌我展示与脱离镜头",
  !seenAfterThrust.has("bite-profile") && !seenAfterThrust.has("bite-escape"),
  [...seenAfterThrust].join(" → "));
check("镜头切换不产生任何特效标记", camera.consumeAttackCue() === null,
  "none");

let recoverStayedFollow = true;
let previousRecoverPosition = camera.camera.position.clone();
let previousRecoverQuaternion = camera.camera.quaternion.clone();
let previousRecoverFov = camera.camera.fov;
let recoverMaxStep = 0;
let recoverMaxTurn = 0;
let recoverMaxFovStep = 0;
for (let i = 0; i < 30; i += 1) {
  player.x -= 0.04;
  update("recover");
  camera.keepCombatantsInFrame(player, boss, {
    subjectHeight: 2.15, targetHeight: 4.1, dt: DT,
  });
  recoverStayedFollow &&= camera.attackShot === null;
  recoverMaxStep = Math.max(
    recoverMaxStep, previousRecoverPosition.distanceTo(camera.camera.position));
  recoverMaxTurn = Math.max(
    recoverMaxTurn, previousRecoverQuaternion.angleTo(camera.camera.quaternion));
  recoverMaxFovStep = Math.max(
    recoverMaxFovStep, Math.abs(previousRecoverFov - camera.camera.fov));
  previousRecoverPosition.copy(camera.camera.position);
  previousRecoverQuaternion.copy(camera.camera.quaternion);
  previousRecoverFov = camera.camera.fov;
}
check("收招全过程保持普通跟随镜头", recoverStayedFollow, "follow");
/* 这里没有真实跑射骨架，拿直立长方体去卡近景画幅会系统性高估。真实逐骨骼
   安全区由 verify-boss-loop.mjs 验收；本脚本只测它真正能可靠判断的交接连续性。 */
check("恢复普通镜头后没有极端位姿跳变",
  recoverMaxStep < 0.35
    && recoverMaxTurn < THREE.MathUtils.degToRad(8)
    && recoverMaxFovStep < 3,
  `位移 ${recoverMaxStep.toFixed(2)}m · 转角 ${THREE.MathUtils.radToDeg(recoverMaxTurn).toFixed(1)}° · FOV ${recoverMaxFovStep.toFixed(1)}°`);
check("所有镜头参数保持有限值",
  camera.camera.position.toArray().every(Number.isFinite)
    && camera.camera.quaternion.toArray().every(Number.isFinite)
    && Number.isFinite(camera.camera.fov),
  `FOV ${camera.camera.fov.toFixed(1)}°`);

/* 战斗结束：直接解锁，不允许再插入任何敌我展示镜头；从当前画面连续
   恢复到标准 3.6m / 52° / 轻俯角越肩视角。 */
const endPosition = camera.camera.position.clone();
camera.setLock(null);
let previousEnd = endPosition;
let maxEndStep = 0;
for (let i = 0; i < 70; i += 1) {
  camera.update(player, DT);
  maxEndStep = Math.max(maxEndStep, previousEnd.distanceTo(camera.camera.position));
  previousEnd = camera.camera.position.clone();
}
check("战斗结束不再有事件展示镜头", !camera.locked && camera.attackShot === null,
  camera.attackShot ?? "follow");
check("战斗结束连续回到正常越肩机位",
  Math.abs(camera.distance - 3.6) < 0.03
    && Math.abs(camera.camera.fov - 52) < 0.05
    && Math.abs(camera.pitch - 0.12) < 0.01,
  `距离 ${camera.distance.toFixed(2)}m · FOV ${camera.camera.fov.toFixed(1)}° · pitch ${camera.pitch.toFixed(3)}`);
check("战后归位没有单帧硬切", maxEndStep < 0.35,
  `最大单帧位移 ${maxEndStep.toFixed(2)}m`);

if (checks.some((pass) => !pass)) process.exitCode = 1;
