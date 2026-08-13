/**
 * 空气球骑乘的校验。
 *
 * 三件必须钉死的事：
 *   1. 坐姿骨名真的匹配上了 —— 上游那张表是 Mixamo 骨名，机甲是 Tripo 骨名，
 *      不匹配的话姿态**静默失效**（不报错，人就是直挺挺地飘过去）；
 *   2. 状态机走得完 leap → ride → dismount，且末态回到地面（没有重力系统，
 *      收尾全靠算术保证，差一点��就永远浮着）；
 *   3. cancel() 能在任意阶段把人放回地面 —— 受击/变形/换房都要靠它。
 *
 * 用法: node scripts/verify-casting-ride.mjs
 */

import * as THREE from "three";
import { ImportedCasting } from "../src/casting/bridge/ImportedCasting.js";
import { CastingRide, SIT_POSE } from "../src/casting/bridge/ride.js";
import { readGlb, buildRig } from "./lib/rig.mjs";

const DT = 1 / 60;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 1. 坐姿骨名必须真的存在于正式 GLB 里 ──
 * 这条**不看运行时**，直接查资产。运行时查的话，一个拼错的骨名只会让
 * 姿态少动一根骨，肉眼根本看不出来。 */
{
  const rig = buildRig(readGlb("./public/models/mecha.glb").json);
  const missing = SIT_POSE.map(([name]) => name).filter((name) => !rig.byName.has(name));
  check(
    "坐姿表的骨名全部存在于 mecha.glb",
    missing.length === 0,
    missing.length ? `缺失 ${missing.join(", ")}` : `${SIT_POSE.length} 根全部匹配`
  );
}

/* ── 造一个够用的假角色 ──
 * CastingRide 碰 bones / model / root / position / yaw / setRoll / setRootLift。
 *
 * 骨骼**要带真实的父子关系和绑定朝向**：姿态计算要把模型空间的轴换算进父空间，
 * 拿一堆孤立的单位骨去测，等于把那段换算跳过了 —— 测试会通过，实际会拧。
 * 所以这里按机甲的实际结构搭一条腿链：Hip → Waist → Spine01，Hip → L_Thigh
 * → L_Calf，并让大腿朝 -Y（和实测的绑定姿态一致）。 */
function fakeCharacter() {
  const model = new THREE.Object3D();
  const root = new THREE.Object3D();
  root.add(model);

  const bones = new Map();
  const make = (name, parent, offset) => {
    const bone = new THREE.Bone();
    bone.name = name;
    if (offset) bone.position.copy(offset);
    (parent ?? model).add(bone);
    bones.set(name, bone);
    return bone;
  };

  const hip = make("Hip", null, new THREE.Vector3(0, 0.59, 0));
  const waist = make("Waist", hip, new THREE.Vector3(0, 0.12, 0));
  make("Spine01", waist, new THREE.Vector3(0, 0.14, 0));
  for (const side of ["L", "R"]) {
    const sign = side === "L" ? 1 : -1;
    // 大腿从髋往下：绑定姿态朝 -Y，和实测一致
    const thigh = make(`${side}_Thigh`, hip, new THREE.Vector3(0, -0.05, 0.09 * sign));
    make(`${side}_Calf`, thigh, new THREE.Vector3(0, -0.28, 0));
    const arm = make(`${side}_Upperarm`, waist, new THREE.Vector3(0, 0.18, 0.16 * sign));
    make(`${side}_Forearm`, arm, new THREE.Vector3(0, -0.22, 0));
  }
  model.updateMatrixWorld(true);

  return {
    model,
    root,
    bones,
    position: root.position,
    yaw: 0,
    roll: 0,
    lift: 0,
    setRoll(r) { this.roll = r; },
    setRootLift(v) { this.lift = v; },
  };
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 400);
const casting = new ImportedCasting({ scene, camera, depthTexture: new THREE.DepthTexture(64, 64) });

const curve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(3, 0, 4),
  new THREE.Vector3(1, 0, 8),
  new THREE.Vector3(-2, 0, 11),
]);
curve.arcLengthDivisions = 128;

/* ── 2. 太短的线不给骑 ── */
{
  const character = fakeCharacter();
  const ride = new CastingRide(character, casting);
  const shortCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.3, 0, 0.3), new THREE.Vector3(0.6, 0, 0.5),
  ]);
  check("太短的线拒绝骑乘", ride.begin(shortCurve) === false, `${shortCurve.getLength().toFixed(2)}m`);
  ride.dispose();
}

/* ── 太长的线也要拒绝 ──
 * 实拍抓到过一条 1090m 的"路径"：相机压低时射线几乎与地面平行，
 * intersectPlane 是解析求交、不受 raycaster.far 限制，交点解到了几百米外。
 * 骑上去要走三分多钟，期间玩家完全失控 —— 读起来就是卡死。 */
{
  const character = fakeCharacter();
  const ride = new CastingRide(character, casting);
  const huge = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(200, 0, 300),
    new THREE.Vector3(-150, 0, 700),
    new THREE.Vector3(400, 0, 1000),
  ]);
  check("过长的线拒绝骑乘", ride.begin(huge) === false, `${huge.getLength().toFixed(0)}m`);
  ride.dispose();
}

/* ── 3. 完整流程：leap → ride → dismount → 落地 ── */
{
  const character = fakeCharacter();
  let landed = 0;
  let dismounted = 0;
  const ride = new CastingRide(character, casting, {
    onLand: () => { landed += 1; },
    onDismount: () => { dismounted += 1; },
  });

  check("够长的线可以起跳", ride.begin(curve) === true, `${curve.getLength().toFixed(2)}m`);
  check("起跳后进入 leap", ride.phase === "leap");

  const seen = new Set();
  let t = 0;
  let maxPose = 0;
  let airborne = false;
  while (ride.active && t < 30) {
    ride.update(DT);
    seen.add(ride.phase);
    maxPose = Math.max(maxPose, ride.poseWeight);
    if (character.position.y > 0.5) airborne = true;
    t += DT;
  }

  check("经过 ride 阶段", seen.has("ride"));
  check("经过 dismount 阶段", seen.has("dismount"));
  check("骑乘中确实离地", airborne, `最高 y 超过 0.5m`);
  check("坐姿权重达到满值", maxPose > 0.99, `峰值 ${maxPose.toFixed(2)}`);
  check("流程结束回到 idle", ride.phase === "idle", `${t.toFixed(2)}s`);
  check("落地时 y 归零", Math.abs(character.position.y) < 1e-3, `y=${character.position.y.toFixed(4)}`);
  check("落地时压弯归零", Math.abs(character.roll) < 1e-3, `roll=${character.roll.toFixed(4)}`);
  check("坐姿权重归零", ride.poseWeight === 0);
  check("onLand / onDismount 各触发一次", landed === 1 && dismounted === 1, `${landed} / ${dismounted}`);

  // 终点应该落在曲线末端附近
  const end = curve.getPointAt(1);
  const drift = Math.hypot(character.position.x - end.x, character.position.z - end.z);
  check("终点落在曲线末端附近", drift < 1.2, `偏差 ${drift.toFixed(2)}m`);
  ride.dispose();
}

/* ── 4. 坐姿把腿摆到了**正确的方向** ──
 * 「权重到 1」不等于「姿势对」，「转了 70°」也不等于「转对了方向」——
 * 轴选错的话角度一样大，腿却拧到侧面或者背后去。所以判据必须是**朝向**：
 * 盘坐时大腿应该从朝下（-Y）抬到接近水平，并且往外分开。
 *
 * 这正是第一版翻车的地方：局部欧拉猜错了轴，测试只量角度所以全绿，
 * 实拍出来腿是直挺挺往前伸的。 */
{
  const character = fakeCharacter();
  const ride = new CastingRide(character, casting);
  const thigh = character.bones.get("L_Thigh");
  const calf = character.bones.get("L_Calf");

  /** 大腿在模型空间的指向（髋 → 膝） */
  const thighDir = () => {
    character.model.updateMatrixWorld(true);
    const a = thigh.getWorldPosition(new THREE.Vector3());
    const b = calf.getWorldPosition(new THREE.Vector3());
    return b.sub(a).normalize();
  };

  const before = thighDir();
  check("绑定姿态下大腿朝下", before.y < -0.9, `(${before.toArray().map(v => v.toFixed(2)).join(", ")})`);

  ride.begin(curve);
  for (let i = 0; i < 200 && ride.phase !== "ride"; i += 1) ride.update(DT);
  for (let i = 0; i < 40; i += 1) ride.update(DT);
  ride.applyPose();

  const after = thighDir();
  check(
    "盘坐后大腿抬到接近水平",
    after.y > -0.55,
    `y ${before.y.toFixed(2)} → ${after.y.toFixed(2)}`
  );
  check(
    "盘坐后大腿向前伸出",
    after.x > 0.35,
    `x ${before.x.toFixed(2)} → ${after.x.toFixed(2)}（模型 forward=+X）`
  );
  check(
    "左腿向左侧分开",
    after.z > 0.05,
    `z ${before.z.toFixed(2)} → ${after.z.toFixed(2)}（模型 right=+Z，左侧为正）`
  );
  ride.dispose();
}

/* ── 5. 任意阶段都能被 cancel，且人回到地面 ── */
{
  for (const stopAt of ["leap", "ride"]) {
    const character = fakeCharacter();
    const ride = new CastingRide(character, casting);
    ride.begin(curve);
    let guard = 0;
    while (ride.phase !== stopAt && guard < 2000) { ride.update(DT); guard += 1; }
    // 在这个阶段中途打断
    for (let i = 0; i < 10; i += 1) ride.update(DT);
    ride.cancel();
    check(`${stopAt} 阶段可被打断`, !ride.active);
    check(`${stopAt} 打断后清掉腾空`, character.lift === 0, `lift=${character.lift}`);
    check(`${stopAt} 打断后压弯归零`, character.roll === 0);
    ride.dispose();
  }
}

/* ── 6. canRide 钩子能拦住（摩托形态互斥靠它）── */
{
  const character = fakeCharacter();
  const ride = new CastingRide(character, casting, { canRide: () => false });
  check("canRide 返回 false 时拒绝骑乘", ride.begin(curve) === false);
  ride.dispose();
}

casting.dispose();

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 空气球骑乘：骨名 / 状态机 / 坐姿 / 打断 全部通过");
