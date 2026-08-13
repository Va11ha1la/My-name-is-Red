/**
 * 摩托车操控的数值校验。跑的是 src/vehicle.js **本体**，不是抄一份公式。
 *
 * 手感是主观的，但「像不像车」有几条客观底线，全都能算出来：
 *   1. 停着打把不能转 —— 这是车和人最本质的区别
 *   2. 转弯半径随速度增大（高速不能原地掉头）
 *   3. 极速可达、刹车距离有限
 *   4. 压弯角度符合 tanθ = v·ω / g，且不超过设定上限
 *   5. 倒车时打把方向相反
 *   6. 不打把时走直线（不能自己漂）
 *   7. D/+1 时车身和前轮都朝资产约定的右转方向
 *   8. Shift 抬头加速只在前进油门时生效，松开后平滑落地并回到普通极速
 *   9. 公路 900 km/h 以下只增压；超过后才抬头，且抬头时车身/车头视觉锁正
 *  10. 高速受击会显著掉速，并有一小段抓地力恢复时间
 *
 * 用法: node scripts/verify-vehicle.mjs
 */

import * as THREE from "three";
import { BikeVehicle } from "../src/vehicle.js";
import { BikeTransform } from "../src/transform.js";

const DT = 1 / 60;
const L = BikeVehicle.limits;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/** 跑 seconds 秒，返回车 */
function drive(bike, seconds, throttle, steer) {
  for (let t = 0; t < seconds; t += DT) bike.update(DT, throttle, steer);
  return bike;
}

/* ── 1. 停着打把不能转 ── */
{
  const bike = new BikeVehicle();
  bike.reset(new THREE.Vector3(), 0);
  drive(bike, 2, 0, 1);
  check(
    "停着打满把，车头不动",
    Math.abs(bike.yaw) < 1e-9 && bike.position.length() < 1e-9,
    `yaw ${bike.yaw.toExponential(1)}，位移 ${bike.position.length().toExponential(1)}m`
  );
}

/* ── 2. 转弯半径随速度增大 ── */
console.log("");
console.log("  目标速度   实测速度   转向率      转弯半径    压弯角");
const radii = [];
for (const target of [2, 4, 6, 9, 12, 15]) {
  const bike = new BikeVehicle();
  bike.reset(new THREE.Vector3(), 0);
  // 先加速到目标速度（用满油门跑够时间再靠滑行修正）
  while (bike.speed < target - 0.05) bike.update(DT, 1, 0);
  // 稳态转向：维持速度并满打把
  for (let i = 0; i < 90; i += 1) bike.update(DT, bike.speed < target ? 1 : 0, 1);
  radii.push({ target, speed: bike.speed, radius: bike.turnRadius, yawRate: bike.yawRate, lean: bike.lean });
  console.log(
    `  ${String(target).padStart(6)} m/s ${bike.speed.toFixed(2).padStart(9)} ` +
      `${bike.yawRate.toFixed(3).padStart(9)} rad/s ${bike.turnRadius.toFixed(2).padStart(9)} m ` +
      `${((bike.lean * 180) / Math.PI).toFixed(1).padStart(7)}°`
  );
}
let monotone = true;
for (let i = 1; i < radii.length; i += 1) if (radii[i].radius <= radii[i - 1].radius - 0.05) monotone = false;
check(
  "转弯半径随速度单调增大",
  monotone,
  `${radii[0].radius.toFixed(1)}m @${radii[0].target}m/s → ${radii[radii.length - 1].radius.toFixed(1)}m @${radii[radii.length - 1].target}m/s`
);
check(
  "低速转弯半径够小（<4m，掉头不费劲）",
  radii[1].radius < 4,
  `${radii[1].target} m/s 时 ${radii[1].radius.toFixed(2)}m`
);

/* ── 3. 极速与刹车 ── */
console.log("");
{
  const bike = new BikeVehicle();
  bike.reset(new THREE.Vector3(), 0);
  drive(bike, 12, 1, 0);
  check("满油门能达到极速", bike.speed > L.MAX_SPEED - 0.05, `${bike.speed.toFixed(2)} / ${L.MAX_SPEED} m/s`);

  const from = bike.speed;
  const startZ = bike.position.z;
  let t = 0;
  while (bike.speed > 0.05 && t < 10) { bike.update(DT, -1, 0); t += DT; }
  const distance = bike.position.z - startZ;
  check(
    "刹车距离合理（极速刹停 <20m）",
    distance < 20 && distance > 2,
    `${from.toFixed(1)} m/s → 0 用了 ${distance.toFixed(2)}m / ${t.toFixed(2)}s`
  );

  // 继续按住 = 倒车
  drive(bike, 3, -1, 0);
  check("刹停后继续按住会倒车", bike.speed < -0.5, `${bike.speed.toFixed(2)} m/s（上限 −${L.MAX_REVERSE}）`);
  check("倒车速度受限", bike.speed >= -L.MAX_REVERSE - 1e-6, `${bike.speed.toFixed(2)} m/s`);
}

/* ── 4. 压弯角符合向心加速度公式 ── */
{
  const worst = radii.reduce((acc, r) => {
    const expected = Math.atan2(-Math.abs(r.speed) * r.yawRate, 9.81);
    const clamped = THREE.MathUtils.clamp(expected, -L.LEAN_MAX, L.LEAN_MAX);
    return Math.max(acc, Math.abs(r.lean - clamped));
  }, 0);
  check(
    "压弯角大小符合 atan(|v·ω|/g)，方向跟随转弯",
    worst < 0.06,
    `最大偏差 ${((worst * 180) / Math.PI).toFixed(2)}°`
  );
  const frontLeft = new BikeVehicle();
  frontLeft.reset(new THREE.Vector3(), 0);
  drive(frontLeft, 2, 1, -1);
  const frontRight = new BikeVehicle();
  frontRight.reset(new THREE.Vector3(), 0);
  drive(frontRight, 2, 1, 1);
  const backLeft = new BikeVehicle();
  backLeft.reset(new THREE.Vector3(), 0);
  drive(backLeft, 3, -1, -1);
  const backRight = new BikeVehicle();
  backRight.reset(new THREE.Vector3(), 0);
  drive(backRight, 3, -1, 1);
  const maxLean = Math.max(...radii.map((r) => Math.abs(r.lean)));
  check("压弯角不超上限", maxLean <= L.LEAN_MAX + 1e-6, `最大 ${((maxLean * 180) / Math.PI).toFixed(1)}° / 上限 ${((L.LEAN_MAX * 180) / Math.PI).toFixed(0)}°`);
  check(
    "前进左转向左压、右转向右压",
    frontLeft.lean > 0 && frontRight.lean < 0,
    `左 ${((frontLeft.lean * 180) / Math.PI).toFixed(1)}°，右 ${((frontRight.lean * 180) / Math.PI).toFixed(1)}°`
  );
  check(
    "倒车保持原有压弯方向",
    backLeft.lean < 0 && backRight.lean > 0,
    `左把 ${((backLeft.lean * 180) / Math.PI).toFixed(1)}°，右把 ${((backRight.lean * 180) / Math.PI).toFixed(1)}°`
  );
}

/* ── 5. 倒车打把方向相反 ── */
{
  const fwd = new BikeVehicle();
  fwd.reset(new THREE.Vector3(), 0);
  drive(fwd, 2, 1, 1);
  const back = new BikeVehicle();
  back.reset(new THREE.Vector3(), 0);
  drive(back, 3, -1, 1);
  check(
    "倒车时同一个打把方向产生相反的偏航",
    Math.sign(fwd.yaw - 0) === -Math.sign(back.yaw - 0) && Math.abs(back.yaw) > 1e-3,
    `前进 yaw ${fwd.yaw.toFixed(3)}，倒车 yaw ${back.yaw.toFixed(3)}`
  );
}

/* ── 6. 不打把走直线 ── */
{
  const bike = new BikeVehicle();
  bike.reset(new THREE.Vector3(), 0.7);   // 任意初始朝向
  drive(bike, 6, 1, 0);
  const drift = Math.abs(bike.yaw - 0.7);
  const expectedDir = new THREE.Vector3(Math.sin(0.7), 0, Math.cos(0.7));
  const actual = bike.position.clone().normalize();
  check(
    "不打把时朝向不漂、轨迹是直线",
    drift < 1e-9 && actual.distanceTo(expectedDir) < 1e-6,
    `朝向漂 ${drift.toExponential(1)}，方向偏差 ${actual.distanceTo(expectedDir).toExponential(1)}`
  );
}

/* ── 7. 车身偏航与 v7 车头总成视觉方向一致 ──
 * BikeSteering 的局部 Z 和输入符号相反：D/+1 右转应写负 Z（v7 沿用这条实测约定，
 * 文档示例里的正号是错的）。用 BikeTransform.drive 本体跑，不在测试里抄映射公式。 */
{
  const scene = new THREE.Scene();
  const morph = new BikeTransform(scene);
  morph.loaded = true;
  morph.state = "bike";
  morph.steering = new THREE.Object3D();
  morph.frontWheel = new THREE.Object3D();
  morph.rearWheel = new THREE.Object3D();
  morph.tilt = new THREE.Object3D();
  morph.wheeliePivot = new THREE.Object3D();
  morph.frontRadius = 0.216714;
  morph.rearRadius = 0.219683;
  morph.root.scale.setScalar(1);

  const bike = new BikeVehicle();
  bike.reset(new THREE.Vector3(), 0);
  drive(bike, 1, 1, 1);
  for (let i = 0; i < 60; i += 1) {
    morph.drive(bike.position, bike.yaw, bike.lean, bike.speed, 1, 0, DT);
  }
  check(
    "D/+1：车身右转时 v7 车头总成写负 local Z",
    bike.yaw < 0 && morph.steering.rotation.z < 0,
    `车身 yaw ${bike.yaw.toFixed(3)} · 前轮 Z ${morph.steering.rotation.z.toFixed(3)}`
  );

  morph.steerAngle = 0;
  bike.reset(new THREE.Vector3(), 0);
  drive(bike, 1, 1, -1);
  for (let i = 0; i < 60; i += 1) {
    morph.drive(bike.position, bike.yaw, bike.lean, bike.speed, -1, 0, DT);
  }
  check(
    "A/−1：车身左转时 v7 车头总成写正 local Z",
    bike.yaw > 0 && morph.steering.rotation.z > 0,
    `车身 yaw ${bike.yaw.toFixed(3)} · 前轮 Z ${morph.steering.rotation.z.toFixed(3)}`
  );
  morph.drive(bike.position, bike.yaw, bike.lean, bike.speed, -1, 1, DT);
  check(
    "抬头比例 +1：绕局部 +Z 抬起车头",
    morph.wheelieAngle > 0 && morph.wheeliePivot.rotation.z > 0,
    `抬头 Z ${morph.wheeliePivot.rotation.z.toFixed(3)}`
  );
  morph.drive(bike.position, bike.yaw, bike.lean, bike.speed, -1, 0, DT);
  check(
    "抬头比例归零：车身恢复水平",
    Math.abs(morph.wheelieAngle) < 1e-9 && Math.abs(morph.wheeliePivot.rotation.z) < 1e-9,
    `抬头 Z ${morph.wheeliePivot.rotation.z.toExponential(1)}`
  );
}


/* ── 8. Shift 抬头加速 ── */
{
  const normal = new BikeVehicle();
  normal.reset(new THREE.Vector3(), 0);
  for (let i = 0; i < 12 / DT; i += 1) normal.update(DT, 1, 0, false);
  check(
    "普通油门仍受原极速限制",
    Math.abs(normal.speed - L.MAX_SPEED) < 0.05,
    `${normal.speed.toFixed(2)} / ${L.MAX_SPEED} m/s`
  );

  const boosted = new BikeVehicle();
  boosted.reset(new THREE.Vector3(), 0);
  for (let i = 0; i < 12 / DT; i += 1) boosted.update(DT, 1, 0, true);
  check(
    "W + Shift 能超过普通极速且不突破抬头极速",
    boosted.speed > L.MAX_SPEED + 2 && boosted.speed <= L.BOOST_MAX_SPEED + 1e-6,
    `${boosted.speed.toFixed(2)} m/s（普通 ${L.MAX_SPEED} / 抬头 ${L.BOOST_MAX_SPEED}）`
  );
  check(
    "持续抬头加速时前轮明显抬起",
    boosted.boosting && boosted.wheelie > 0.9,
    `boost ${boosted.boosting} · 抬头 ${(boosted.wheelie * 100).toFixed(0)}%`
  );

  const shiftOnly = new BikeVehicle();
  shiftOnly.reset(new THREE.Vector3(), 0);
  for (let i = 0; i < 2 / DT; i += 1) shiftOnly.update(DT, 0, 0, true);
  check(
    "只按 Shift 不会原地抬头或加速",
    !shiftOnly.boosting && shiftOnly.speed === 0 && shiftOnly.wheelie < 1e-6,
    `速度 ${shiftOnly.speed.toFixed(2)} · 抬头 ${shiftOnly.wheelie.toExponential(1)}`
  );

  const reversing = new BikeVehicle();
  reversing.reset(new THREE.Vector3(), 0);
  for (let i = 0; i < 3 / DT; i += 1) reversing.update(DT, -1, 0, true);
  check(
    "倒车时 Shift 不触发抬头加速",
    !reversing.boosting && reversing.speed < 0 && reversing.wheelie < 1e-6,
    `速度 ${reversing.speed.toFixed(2)} · 抬头 ${reversing.wheelie.toExponential(1)}`
  );

  const releaseSpeed = boosted.speed;
  boosted.update(DT, 1, 0, false);
  check(
    "松开 Shift 不会瞬间截回普通极速",
    boosted.speed > L.MAX_SPEED && boosted.speed < releaseSpeed,
    `${releaseSpeed.toFixed(2)} → ${boosted.speed.toFixed(2)} m/s`
  );
  for (let i = 0; i < 4 / DT; i += 1) boosted.update(DT, 1, 0, false);
  check(
    "松开后速度回到普通极速、前轮平滑落地",
    Math.abs(boosted.speed - L.MAX_SPEED) < 0.05 && boosted.wheelie < 1e-3,
    `${boosted.speed.toFixed(2)} m/s · 抬头 ${(boosted.wheelie * 100).toFixed(2)}%`
  );
}

/* ── 9. 公路抬头门槛与视觉锁正 ── */
{
  const bike = new BikeVehicle().setRoadMode(true);
  bike.reset(new THREE.Vector3(), 0);
  bike.speed = 899 / 3.6;
  bike.update(1e-6, 1, 0, true);
  check(
    "公路 900 km/h 以下 Shift 只增压，不进入抬头",
    bike.boosting && bike.wheelie < 1e-6,
    `${(bike.speed * 3.6).toFixed(1)} km/h · 抬头 ${(bike.wheelie * 100).toFixed(3)}%`
  );

  bike.speed = 950 / 3.6;
  for (let i = 0; i < 0.8 / DT; i += 1) bike.update(DT, 1, 0, true);
  const beforeYaw = bike.yaw;
  for (let i = 0; i < 60; i += 1) bike.update(DT, 1, 1, true);
  check(
    "超过 900 km/h：保持抬头并可直接改变航向",
    bike.wheelie > 0.9 && Math.abs(bike.steerInput) > 0.5 && Math.abs(bike.yaw - beforeYaw) > 0.05,
    `抬头 ${(bike.wheelie * 100).toFixed(1)}% · 转向 ${bike.steerInput.toFixed(1)} · yaw ${bike.yaw.toFixed(3)}`
  );
  check(
    "抬头转向：物理车身侧倾锁为 0°",
    Math.abs(bike.lean) < 1e-9,
    `侧倾 ${Math.abs(bike.lean * 180 / Math.PI).toFixed(3)}°`
  );

  const scene = new THREE.Scene();
  const morph = new BikeTransform(scene);
  morph.loaded = true;
  morph.state = "bike";
  morph.steering = new THREE.Object3D();
  morph.frontWheel = new THREE.Object3D();
  morph.rearWheel = new THREE.Object3D();
  morph.tilt = new THREE.Object3D();
  morph.wheeliePivot = new THREE.Object3D();
  morph.frontRadius = 0.216714;
  morph.rearRadius = 0.219683;
  morph.root.scale.setScalar(1);
  morph.steerAngle = 0.4;
  morph.drive(bike.position, bike.yaw, 0.5, bike.speed, 1, bike.wheelie, DT);
  check(
    "抬头转向：车身侧斜和前轮/车头摆动都锁正",
    morph.tilt.rotation.x === 0 && morph.steering.rotation.z === 0 && morph.steerAngle === 0,
    `车身 ${morph.tilt.rotation.x.toFixed(3)} · 车头 ${morph.steering.rotation.z.toFixed(3)}`
  );
}

/* ── 10. 高速受击掉速与恢复 ── */
{
  const bike = new BikeVehicle().setRoadMode(true);
  bike.reset(new THREE.Vector3(), 0);
  bike.speed = L.ROAD_BOOST_MAX_SPEED;
  bike.wheelie = 1;
  const before = bike.speed;
  bike.applyImpact({ retain: 0.22, minLoss: 68, recovery: 0.68 });
  const after = bike.speed;
  const wheelieAfterHit = bike.wheelie;
  bike.update(DT, 1, 0, true);
  const firstFrameGain = bike.speed - after;
  check(
    "高速炮击后速度降到约两成，抬头被砸回地面",
    after <= before * 0.221 && wheelieAfterHit === 0,
    `${(before * 3.6).toFixed(0)} → ${(after * 3.6).toFixed(0)} km/h`
  );
  check(
    "受击后一帧油门不能立刻把速度抢回来",
    bike.impactRecovery > 0 && firstFrameGain < 0.1,
    `首帧回速 ${(firstFrameGain * 3.6).toFixed(2)} km/h · 恢复 ${bike.impactRecovery.toFixed(2)}s`
  );
}

console.log("");
console.log(`参数：极速 ${L.MAX_SPEED} m/s（${(L.MAX_SPEED * 3.6).toFixed(0)} km/h）· 抬头极速 ${L.BOOST_MAX_SPEED} m/s（${(L.BOOST_MAX_SPEED * 3.6).toFixed(0)} km/h）· 倒车 ${L.MAX_REVERSE}` +
  ` · 加速 ${L.ACCEL} m/s² · 刹车 ${L.BRAKE} · 滑行阻力 ${L.DRAG}`);
console.log(`     满转向率 ${L.GRIP_YAW} rad/s（${((L.GRIP_YAW * 180) / Math.PI).toFixed(0)}°/s）@ ${L.REF_SPEED} m/s，极速时收 ${(L.HIGH_SPEED_TAPER * 100).toFixed(0)}%`);
console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 全部通过");
