/**
 * 校验「裂变重组」的编排是否满足硬约束。
 *
 * 跑的是 src/vortex.js **导出的同一个** evaluatePart —— 不是抄一份逻辑。
 * 这条管线上已经吃过判据和实现不同源的苦（位移曲线和 clip 各转一次、
 * 诊断脚本自己复制一套 FK），所以校验必须直连生产代码。
 *
 * 检查的是交接说明里列出的硬约束：
 *   1. 148→165 帧只有直线平移，旋转必须锁死（否则出现穿体「麻花」）
 *   2. 朝向必须在**身体外**转正 —— 148 帧时旋转已等于最终姿态
 *   3. 首帧与末帧完全一致（原版要求第 1、240 帧逐像素相同）
 *   4. 全程零件不穿地
 *   5. 旋涡段确实在上升，且转满两整圈
 *   6. **刚体位移矩阵 D 全程无缩放，且首末帧为单位矩阵**
 *      —— 这一项是补上来的。前两个 bug 都在矩阵这一层：先是 attached 绑定模式把
 *      网格的世界矩阵整个抵消（表现「按键没反应」），再是 detached 模式每帧重写
 *      bindMatrixInverse，导致实际多乘了一整个变换（表现「零件特别大、朝右、位置不对」）。
 *      而当时的校验只覆盖编排数值，矩阵层没有任何判据 —— 判据覆盖不到的地方就是 bug 的藏身处。
 *
 * 用法: node scripts/verify-vortex.mjs
 */

import * as THREE from "three";
import { evaluatePart, preassemblyFor, composeDelta } from "../src/vortex.js";

const FPS = 24;
const DURATION = 165 / FPS;
const COUNT = 14;

/* 合成 14 个零件。base 位置按真实机甲的部位高度铺开（米），half 取各部件的量级。
 * 这里不需要真模型 —— 校验的是编排本身，几何只影响落地高度。 */
const LAYOUT = [
  ["RedArm_L_Lower", 0.28, 1.05, 0.10],
  ["RedArm_L_Upper", 0.22, 1.32, 0.12],
  ["RedArm_R_Lower", -0.28, 1.05, 0.10],
  ["RedArm_R_Upper", -0.22, 1.32, 0.12],
  ["RedFoot_L", 0.11, 0.06, 0.06],
  ["RedFoot_R", -0.11, 0.06, 0.06],
  ["RedHand_L", 0.30, 0.84, 0.09],
  ["RedHand_R", -0.30, 0.84, 0.09],
  ["RedHead", 0.0, 1.62, 0.13],
  ["RedLeg_L_Lower", 0.11, 0.32, 0.11],
  ["RedLeg_L_Upper", 0.11, 0.72, 0.13],
  ["RedLeg_R_Lower", -0.11, 0.32, 0.11],
  ["RedLeg_R_Upper", -0.11, 0.72, 0.13],
  ["RedTorso", 0.0, 1.18, 0.20],
];

function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (rng, lo, hi) => lo + rng() * (hi - lo);

/* 和 VortexRebuild.trigger 里同一套抽样规则 */
const rng = makeRandom(20260811);
const parts = LAYOUT.map(([name, x, y, half], index) => {
  const base = { pos: new THREE.Vector3(x, y, 0), quat: new THREE.Quaternion() };
  const angle = (Math.PI * 2 * index) / COUNT + between(rng, -0.18, 0.18);
  const radius = between(rng, 0.38, 0.92);
  const quat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(between(rng, -0.85, 0.85), angle + between(rng, -0.45, 0.45), between(rng, -0.85, 0.85), "XYZ")
  );
  const landY = half + 0.025;
  const land = {
    pos: new THREE.Vector3(radius * Math.cos(angle), landY, -radius * Math.sin(angle)),
    quat, radius, angle,
  };
  const orbit = {
    radius: 0.76 + 0.1 * ((index % 4) / 3),
    y: 1.42 + 0.2 * (index / (COUNT - 1)),
    lift: 0.11 + 0.02 * (index % 3),
  };
  // 待装位走生产代码的同一个函数，含地面保护
  const preassembly = preassemblyFor(base.pos, half, /Torso/i.test(name));
  return { name, half, base, land, orbit, preassembly };
});

/* 逐帧求值 */
const track = parts.map(() => []);
for (let frame = 1; frame <= 165; frame += 1) {
  const t = frame / FPS;
  parts.forEach((part, i) => {
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    evaluatePart(part, t, pos, quat);
    track[i].push({ frame, pos, quat });
  });
}

const deg = (r) => (r * 180) / Math.PI;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 1. 148→165 只有平移 ── */
let maxSnapSpin = 0;
let maxSnapMove = 0;
for (let i = 0; i < parts.length; i += 1) {
  const window = track[i].filter((k) => k.frame >= 148);
  const first = window[0];
  for (const k of window) {
    maxSnapSpin = Math.max(maxSnapSpin, first.quat.angleTo(k.quat));
    maxSnapMove = Math.max(maxSnapMove, first.pos.distanceTo(k.pos));
  }
}
check(
  "148→165 旋转锁死（只许直线吸附）",
  deg(maxSnapSpin) < 0.001,
  `最大旋转 ${deg(maxSnapSpin).toExponential(1)}°，同期平移 ${maxSnapMove.toFixed(3)}m`
);

/* ── 2. 朝向在身体外就已转正 ── */
let maxAtConverge = 0;
for (let i = 0; i < parts.length; i += 1) {
  const k = track[i].find((x) => x.frame === 148);
  maxAtConverge = Math.max(maxAtConverge, parts[i].base.quat.angleTo(k.quat));
}
check(
  "第 148 帧朝向已等于最终姿态（转正发生在身体外）",
  deg(maxAtConverge) < 0.01,
  `最大偏差 ${deg(maxAtConverge).toExponential(1)}°`
);

/* ── 3. 首末帧一致 ── */
let maxLoopPos = 0;
let maxLoopSpin = 0;
for (let i = 0; i < parts.length; i += 1) {
  const a = track[i][0];
  const b = track[i][track[i].length - 1];
  maxLoopPos = Math.max(maxLoopPos, a.pos.distanceTo(b.pos));
  maxLoopSpin = Math.max(maxLoopSpin, a.quat.angleTo(b.quat));
  maxLoopPos = Math.max(maxLoopPos, parts[i].base.pos.distanceTo(b.pos));
}
check(
  "首帧与末帧完全一致（闭环，交接零跳变）",
  maxLoopPos < 1e-6 && deg(maxLoopSpin) < 1e-4,
  `位置差 ${maxLoopPos.toExponential(1)}m，旋转差 ${deg(maxLoopSpin).toExponential(1)}°`
);

/* ── 4. 不穿地 ── */
let worst = { y: Infinity, name: "", frame: 0 };
for (let i = 0; i < parts.length; i += 1) {
  for (const k of track[i]) {
    const bottom = k.pos.y - parts[i].half;
    if (bottom < worst.y) worst = { y: bottom, name: parts[i].name, frame: k.frame };
  }
}
check(
  "全程不穿地",
  worst.y > -0.02,
  `最低点 ${worst.y.toFixed(3)}m（${worst.name} @ 第 ${worst.frame} 帧）`
);

/* ── 5. 旋涡段上升且转满两圈 ── */
const spinPart = 0;
const atPause = track[spinPart].find((k) => k.frame === 68);
const atTop = track[spinPart].find((k) => k.frame === 116);
const rise = atTop.pos.y - atPause.pos.y;
let unwound = 0;
let prev = null;
for (const k of track[spinPart].filter((x) => x.frame >= 72 && x.frame <= 116)) {
  const a = Math.atan2(-k.pos.z, k.pos.x);
  if (prev !== null) {
    let d = a - prev;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    unwound += d;
  }
  prev = a;
}
check(
  "旋涡段上升并转满两整圈",
  rise > 0.8 && Math.abs(Math.abs(unwound) / (Math.PI * 2) - 2) < 0.15,
  `上升 ${rise.toFixed(2)}m，绕行 ${(Math.abs(unwound) / (Math.PI * 2)).toFixed(2)} 圈`
);

/* ── 6. 刚体位移矩阵 D ── */
// 故意给一个非平凡的角色变换：偏离原点 + 任意 yaw（真实运行时一定不是恒等）
const poseMatrix = new THREE.Matrix4().compose(
  new THREE.Vector3(3.7, 0, -2.1),
  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.9 - Math.PI / 2),
  new THREE.Vector3(1, 1, 1)
);
const poseInverse = poseMatrix.clone().invert();
let maxScaleErr = 0;
let maxEndErr = 0;
const col = new THREE.Vector3();
const D = new THREE.Matrix4();
const I = new THREE.Matrix4();
for (let i = 0; i < parts.length; i += 1) {
  const pivot = parts[i].base.pos;
  for (const k of track[i]) {
    composeDelta(poseMatrix, poseInverse, pivot, k.pos, k.quat, D);
    const e = D.elements;
    for (let c = 0; c < 3; c += 1) {
      col.set(e[c * 4], e[c * 4 + 1], e[c * 4 + 2]);
      maxScaleErr = Math.max(maxScaleErr, Math.abs(col.length() - 1));
    }
    if (k.frame === 1 || k.frame === 165) {
      for (let n = 0; n < 16; n += 1) maxEndErr = Math.max(maxEndErr, Math.abs(e[n] - I.elements[n]));
    }
  }
}
check(
  "D 全程是纯刚体变换（无缩放）",
  maxScaleErr < 1e-6,
  `列长偏离 1 最多 ${maxScaleErr.toExponential(1)}`
);
check(
  "首末帧 D = 单位矩阵（与活体网格逐像素重合）",
  maxEndErr < 1e-6,
  `元素最大偏差 ${maxEndErr.toExponential(1)}`
);

/* ── 参考信息 ── */
console.log("");
console.log("时间轴（speed=1 时的秒数）：");
const stages = [[12, "定格"], [52, "解体落地"], [68, "地面静止"], [116, "旋涡到顶"], [148, "收束转正完成"], [165, "吸附交接"]];
for (const [frame, label] of stages) {
  console.log(`  ${String(frame).padStart(3)} 帧  ${(frame / FPS).toFixed(2)}s  ${label}`);
}
console.log(`总长 ${DURATION.toFixed(2)}s（游戏里 speed=1.5 → ${(DURATION / 1.5).toFixed(2)}s）`);
console.log("");
const spread = parts.map((p) => Math.hypot(p.land.pos.x, p.land.pos.z));
console.log(`散落半径 ${Math.min(...spread).toFixed(2)} ~ ${Math.max(...spread).toFixed(2)}m`);
console.log(`轨道半径 ${parts[0].orbit.radius.toFixed(2)} ~ ${Math.max(...parts.map((p) => p.orbit.radius)).toFixed(2)}m` +
  `，轨道高度 ${Math.min(...parts.map((p) => p.orbit.y)).toFixed(2)} ~ ${Math.max(...parts.map((p) => p.orbit.y)).toFixed(2)}m`);

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项硬约束未通过`);
  process.exit(1);
}
console.log("✓ 全部硬约束通过");
