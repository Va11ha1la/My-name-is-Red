/**
 * 校验墙跑的表面几何（src/wallrun.js 的 colliderSurface）。
 *
 * ── 要防的是哪个 bug ──
 * colliderSurface 必须和 stage.js 的 resolve() 用**同一套旋转约定**
 * （世界→局部用 cos(−yaw)/sin(−yaw)，局部→世界用 (px·cos−pz·sin, px·sin+pz·cos)）。
 * 抄错一个符号的后果是：yaw=0 的墙一切正常，yaw≠0 的墙上角色会贴到墙**里面**去。
 * 这条管线上「同一个事实两处实现然后漂移」已经翻过好几次车，而这次两处
 * 一个在闭包里（resolve）一个在模块里（colliderSurface），没法直接共用。
 *
 * ── 判据不是「看起来对」，而是几何恒等式 ──
 * 1a. 重建的表面点 p − n·dist 必须**精确落在最近那一面的平面上**（盒子：某个
 *     |局部坐标| 等于对应半长；圆柱：到轴心距离等于 r）。旋转符号错了必然不成立。
 * 1b. 当采样点位于该面的**正对带**内（另一轴不超出半长）时，那个点还必须落在
 *     碰撞体的真实边界上，且 dist 等于到盒子的真实距离。
 *     ——「1a 而非 1b 对全场成立」不是 bug：斜对着盒子角时，最近点其实是**角**，
 *     而这个函数返回的是最近**面的平面**。resolve() 也是这么做的（角落外不推），
 *     墙跑那边靠 span 判断"跑过了这一面的尽头"来收口。判据必须描述函数真正的
 *     承诺，否则就会像第一版一样：函数是对的，判据把它判成错的。
 * 2. 法线是单位向量。
 * 3. 沿切线走一小步，dist 不变（盒子的同一面上）/ 重新吸附后 dist 不变（圆柱）。
 * 4. 反证：故意把 yaw 的符号取反，第 1 条必须失败 —— 否则判据本身没有分辨力。
 *
 * 用法: node scripts/verify-wallrun.mjs
 */

import * as THREE from "three";
import { colliderSurface, findWall, WallRunner } from "../src/wallrun.js";

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

/** 把世界点转进碰撞体局部（和 stage.js resolve 同一套约定） */
function toLocal(c, x, z) {
  const cos = Math.cos(-c.yaw);
  const sin = Math.sin(-c.yaw);
  const dx = x - c.x;
  const dz = z - c.z;
  return { lx: dx * cos - dz * sin, lz: dx * sin + dz * cos };
}

/* 取和真实场景同量级的碰撞体：arena 的墙是 collider:"box" 且带 yaw
 * （0.2 / −0.5 / 0.35 rad），柱子是圆柱。yaw=0 那一组是**对照** ——
 * 如果只测 yaw=0，符号错了也全过。 */
const BOXES = [
  { kind: "box", x: 0, z: 0, hx: 1.6, hz: 0.45, yaw: 0 },
  { kind: "box", x: -4.7, z: 8.1, hx: 2.25, hz: 0.5, yaw: 0.2 },
  { kind: "box", x: 1.4, z: 8.1, hx: 1.6, hz: 0.4, yaw: -0.5 },
  { kind: "box", x: -7.5, z: -5.3, hx: 1.8, hz: 0.55, yaw: 0.35 },
  { kind: "box", x: 3, z: -2, hx: 0.7, hz: 2.4, yaw: 2.618 },
];
const CYLS = [
  { kind: "cylinder", x: 0, z: 12, r: 0.9 },
  { kind: "cylinder", x: -9.5, z: 4.2, r: 1.55 },
];

/* 采样点：绕碰撞体一圈、多个距离。用固定序列而不是随机数 ——
 * 判据要可复现，随机通过一次说明不了下一次也通过。 */
function samplePoints(c) {
  const out = [];
  const reach = (c.kind === "cylinder" ? c.r : Math.max(c.hx, c.hz)) + 2.5;
  for (let a = 0; a < 24; a += 1) {
    const angle = (a / 24) * Math.PI * 2;
    for (const d of [0.15, 0.6, 1.4, 2.4]) {
      out.push({ x: c.x + Math.cos(angle) * (reach * 0.35 + d), z: c.z + Math.sin(angle) * (reach * 0.35 + d) });
    }
  }
  return out;
}

/* ── 判据 1a / 1b / 2 ── */
let worstPlane = 0;      // 1a：落在最近面的平面上
let worstBand = 0;       // 1b：正对带内落在真实边界上
let bandCount = 0;
let worstNormal = 0;
for (const c of [...BOXES, ...CYLS]) {
  for (const p of samplePoints(c)) {
    const s = colliderSurface(c, p.x, p.z);
    worstNormal = Math.max(worstNormal, Math.abs(Math.hypot(s.nx, s.nz) - 1));
    const sx = p.x - s.nx * s.dist;
    const sz = p.z - s.nz * s.dist;
    if (c.kind === "cylinder") {
      // 圆柱没有"面"的概念，最近点总是真实边界点，1a 和 1b 是同一条
      const e = Math.abs(Math.hypot(sx - c.x, sz - c.z) - c.r);
      worstPlane = Math.max(worstPlane, e);
      worstBand = Math.max(worstBand, e);
      bandCount += 1;
      continue;
    }
    const { lx, lz } = toLocal(c, sx, sz);
    const ex = Math.abs(Math.abs(lx) - c.hx);
    const ez = Math.abs(Math.abs(lz) - c.hz);
    worstPlane = Math.max(worstPlane, Math.min(ex, ez));
    // 正对带：重建点的另一个轴没有超出半长 → 它是真实边界点
    const overshoot = Math.max(Math.abs(lx) - c.hx, Math.abs(lz) - c.hz);
    if (overshoot <= 1e-9) {
      bandCount += 1;
      worstBand = Math.max(worstBand, Math.min(ex, ez));
    }
  }
}
ok(worstNormal < 1e-12, "法线是单位向量", `最大偏差 ${worstNormal.toExponential(2)}`);
ok(worstPlane < 1e-9, "1a · p − n·dist 落在最近面的平面上", `最大偏差 ${worstPlane.toExponential(2)}`);
ok(bandCount > 100, "1b 的正对带样本足够多（否则这条判据没覆盖）", `${bandCount} 个`);
ok(worstBand < 1e-9, "1b · 正对带内落在真实边界上", `最大偏差 ${worstBand.toExponential(2)}`);

/* ── 判据 3：沿切线走一小步，到表面的距离不变 ── */
const UP = new THREE.Vector3(0, 1, 0);
let worstDrift = 0;
for (const c of [...BOXES, ...CYLS]) {
  for (const p of samplePoints(c)) {
    const s = colliderSurface(c, p.x, p.z);
    const n = new THREE.Vector3(s.nx, 0, s.nz);
    const t = new THREE.Vector3().crossVectors(UP, n).normalize();
    const step = 0.02;
    const q = { x: p.x + t.x * step, z: p.z + t.z * step };
    const s2 = colliderSurface(c, q.x, q.z);
    // 只在「还在同一面」时比较：换面了距离本来就会跳
    if (Math.abs(s2.nx - s.nx) + Math.abs(s2.nz - s.nz) > 1e-6) continue;
    worstDrift = Math.max(worstDrift, Math.abs(s2.dist - s.dist));
  }
}
ok(worstDrift < 1e-9, "沿切线移动时到墙面的距离不变（同一面内）", `最大漂移 ${worstDrift.toExponential(2)}`);

/* ── 判据 4：反证。把 yaw 符号取反去算局部→世界，第 1 条必须失败 ── */
function brokenSurface(c, x, z) {
  const cos = Math.cos(-c.yaw);
  const sin = Math.sin(-c.yaw);
  const lx = (x - c.x) * cos - (z - c.z) * sin;
  const lz = (x - c.x) * sin + (z - c.z) * cos;
  const ox = Math.abs(lx) - c.hx;
  const oz = Math.abs(lz) - c.hz;
  let nlx = 0;
  let nlz = 0;
  let dist;
  if (ox >= oz) { nlx = Math.sign(lx) || 1; dist = ox; } else { nlz = Math.sign(lz) || 1; dist = oz; }
  // ↓ 这里故意用 −yaw 转回世界（错的）
  const bx = Math.cos(-c.yaw);
  const bz = Math.sin(-c.yaw);
  return { nx: nlx * bx - nlz * bz, nz: nlx * bz + nlz * bx, dist };
}
let brokenWorst = 0;
const tilted = BOXES.filter((c) => Math.abs(c.yaw) > 1e-6);
for (const c of tilted) {
  for (const p of samplePoints(c)) {
    const s = brokenSurface(c, p.x, p.z);
    const { lx, lz } = toLocal(c, p.x - s.nx * s.dist, p.z - s.nz * s.dist);
    const onFace = Math.min(Math.abs(Math.abs(lx) - c.hx), Math.abs(Math.abs(lz) - c.hz));
    brokenWorst = Math.max(brokenWorst, onFace);
  }
}
ok(tilted.length >= 3, "反证用的斜墙数量足够（yaw≠0）", `${tilted.length} 面`);
ok(brokenWorst > 0.1, "反证：yaw 符号写反时表面点会明显偏离边界", `最大偏离 ${brokenWorst.toFixed(3)}m`);

/* ── findWall：正撞墙不给墙跑，侧向贴墙才给 ── */
const wall = { kind: "box", x: 0, z: 3, hx: 3, hz: 0.4, yaw: 0 };
const at = new THREE.Vector3(0, 0, 2.0);   // 墙面（z=2.6）外侧 0.6m
const alongWall = new THREE.Vector3(1, 0, 0);
const intoWall = new THREE.Vector3(0, 0, 1);
ok(findWall([wall], at, alongWall) !== null, "沿墙跑 → 找到墙");
ok(findWall([wall], at, intoWall) === null, "正对着墙冲 → 不给墙跑（那是撞墙）");
const far = new THREE.Vector3(0, 0, -5);
ok(findWall([wall], far, alongWall) === null, "离墙太远 → 找不到墙");

const found = findWall([wall], at, alongWall);
if (found) {
  ok(
    Math.abs(found.normal.z + 1) < 1e-9 || Math.abs(found.normal.z - (-1)) < 1e-9,
    "法线指向角色所在一侧（−Z）",
    `n = (${found.normal.x.toFixed(3)}, ${found.normal.z.toFixed(3)})`
  );
  ok(
    found.tangent.dot(alongWall) > 0.999,
    "切线取和前进方向同向的那一支",
    `t = (${found.tangent.x.toFixed(3)}, ${found.tangent.z.toFixed(3)})`
  );
  // 反向跑时切线必须翻过来
  const back = findWall([wall], at, new THREE.Vector3(-1, 0, 0));
  ok(back && back.tangent.x < -0.999, "反向跑时切线跟着翻转");
}

/* ══════════════════════════════════════════════════════════════════
 * 状态机整段模拟。
 *
 * 为什么不靠截图：墙跑要先跑到墙边才触发，抓帧时机、角色跑没跑到位、
 * 场景里有没有别的东西打断，全是不可控的 —— 抓到一张「没在墙上」的图，
 * 既不能证明它坏也不能证明它好。而状态机是纯计算：喂一个假角色逐帧推进，
 * 每一帧都能拿数值断言。
 * ══════════════════════════════════════════════════════════════════ */
function fakeCharacter(x, z, yaw) {
  return {
    position: new THREE.Vector3(x, 0, z),
    yaw,
    airLift: 0,
    modelScale: 1.8035,
    roll: 0,
    // 和 Character.setRootLift 同样的语义：入参是模型单位，内部乘 modelScale
    setRootLift(u) { this.airLift = Math.max(0, (u ?? 0) * this.modelScale); },
    setRoll(r) { this.roll = r; },
  };
}

function simulate(collider, start, yaw, { dt = 1 / 60, maxFrames = 600 } = {}) {
  const runner = new WallRunner();
  const ch = fakeCharacter(start.x, start.z, yaw);
  const info = runner.start(ch, [collider]);
  if (!info) return null;
  const log = { info, phases: [], standoff: [], lift: [], roll: [], path: [], exitAt: -1 };
  for (let f = 0; f < maxFrames; f += 1) {
    const phase = runner.update(dt, ch);
    log.phases.push(phase);
    if (phase === "exit") log.exitAt = f;
    if (phase === "run") {
      log.standoff.push(colliderSurface(collider, ch.position.x, ch.position.z).dist);
      log.path.push({ x: ch.position.x, z: ch.position.z });
    }
    log.lift.push(ch.airLift);
    log.roll.push(ch.roll);
    if (phase === "idle") break;
  }
  return log;
}

/** 站到某个碰撞体旁边、朝向沿墙 */
function beside(collider, x, z) {
  const s = colliderSurface(collider, x, z);
  const t = new THREE.Vector3().crossVectors(UP, new THREE.Vector3(s.nx, 0, s.nz));
  return Math.atan2(t.x, t.z);
}

console.log("\n── 状态机模拟 ──");

/* ① 直墙（带 yaw）：沿面跑，应当因为跑过面的尽头而结束 */
const straight = { kind: "box", x: 0, z: 6, hx: 6, hz: 0.5, yaw: 0.35 };
const boxRun = simulate(straight, { x: 0, z: 4.9 }, beside(straight, 0, 4.9));
ok(boxRun !== null, "① 直墙：起跑成功", boxRun ? `${boxRun.info.kind} · 墙在${boxRun.info.side}侧` : "");
if (boxRun) {
  const sMin = Math.min(...boxRun.standoff);
  const sMax = Math.max(...boxRun.standoff);
  ok(sMax - sMin < 1e-6, "① 贴墙距离全程恒定", `${sMin.toFixed(4)} ~ ${sMax.toFixed(4)}m`);
  ok(Math.abs(sMin - 0.28) < 1e-6, "① 贴墙距离 = STANDOFF 0.28m", `${sMin.toFixed(4)}m`);
  const liftMax = Math.max(...boxRun.lift);
  ok(Math.abs(liftMax - 1.35) < 0.02, "① 抬升到 RISE 1.35m", `${liftMax.toFixed(3)}m`);
  ok(boxRun.lift.at(-1) < 1e-9, "① 结束时腾空归零（不会浮在空中）", `${boxRun.lift.at(-1).toFixed(6)}m`);
  ok(Math.abs(boxRun.roll.at(-1)) < 1e-9, "① 结束时滚转归零（不会歪着站）");
  const rollMax = Math.max(...boxRun.roll.map(Math.abs));
  ok(rollMax > 1.3, "① 滚转到位（脚朝墙）", `${((rollMax * 180) / Math.PI).toFixed(1)}°`);
  const exits = boxRun.phases.filter((q) => q === "exit").length;
  ok(exits === 1, "① exit 只发生一次（调用方只会接一次翻滚）", `${exits} 次 · 第 ${boxRun.exitAt} 帧`);
  const runTime = boxRun.standoff.length / 60;
  ok(runTime < 1.15 - 1e-6, "① 直墙是「跑过尽头」结束，不是超时", `贴墙 ${runTime.toFixed(3)}s < 1.15s`);
  /* 期望位移要用 **采样点数 − 1** 段间隔，不是 runTime。
   * 第一版直接乘 runTime（= 点数/60），结果差了 0.13m ——
   * 41 个采样点之间只有 40 段间隔，栅栏桩错误。代码没问题，是判据算错了。 */
  const d = Math.hypot(boxRun.path.at(-1).x - boxRun.path[0].x, boxRun.path.at(-1).z - boxRun.path[0].z);
  const expect = (8.2 * (boxRun.path.length - 1)) / 60;
  ok(Math.abs(d - expect) < 1e-6, "① 沿墙位移 = 8.2m/s × 间隔数", `${d.toFixed(3)}m（期望 ${expect.toFixed(3)}）`);
}

/* ② 圆柱：绕柱子跑，超时结束，半径恒定 */
const pillar = { kind: "cylinder", x: 0, z: 6, r: 1.4 };
const cylRun = simulate(pillar, { x: 0, z: 4.3 }, beside(pillar, 0, 4.3));
ok(cylRun !== null, "② 圆柱：起跑成功", cylRun ? cylRun.info.kind : "");
if (cylRun) {
  const radii = cylRun.path.map((q) => Math.hypot(q.x - pillar.x, q.z - pillar.z));
  const rMin = Math.min(...radii);
  const rMax = Math.max(...radii);
  ok(rMax - rMin < 1e-6, "② 绕柱跑：到轴心距离恒定（是圆弧不是直线）", `${rMin.toFixed(4)} ~ ${rMax.toFixed(4)}m`);
  ok(Math.abs(rMin - (pillar.r + 0.28)) < 1e-6, "② 半径 = 柱半径 + STANDOFF", `${rMin.toFixed(4)}m`);
  const runTime = cylRun.standoff.length / 60;
  ok(Math.abs(runTime - 1.15) < 0.03, "② 圆柱是超时结束（span 无限）", `贴墙 ${runTime.toFixed(3)}s`);
  const arc = (8.2 * runTime) / rMin;
  ok(arc > 3.0, "② 一次墙跑能绕柱子转大半圈以上", `${((arc * 180) / Math.PI).toFixed(0)}°`);
}

/* ══════════════════════════════════════════════════════════════════
 * 最要紧的一条：**脚必须朝着墙**。
 *
 * 滚转的正负号靠脑内推导极易搞错（我第一次就把「角色右向」和「模型 +Z 轴」
 * 弄混了，两处符号各错一次刚好互相抵消 —— 那种"能跑但推导是错的"最危险，
 * 谁哪天修对了其中一个，另一个就暴露了）。所以这里不推导，直接算：
 *
 *   脚的世界方向 = R_y(yaw + modelYawOffset) · R_x(roll) · (0, −1, 0)
 *
 * 这两层就是 Character 的真实结构（root 承担朝向、model 承担滚转），
 * 算出来的向量必须指向墙，也就是和 −法线 同向。
 * 左右两侧各验一次 —— 只验一侧的话，符号反了照样能过。
 * ══════════════════════════════════════════════════════════════════ */
function feetDirection(yaw, roll) {
  const root = new THREE.Group();
  const model = new THREE.Group();
  root.add(model);
  root.rotation.y = yaw + -Math.PI / 2;    // character.js 的 modelYawOffset
  model.rotation.x = roll;
  root.updateMatrixWorld(true);
  return new THREE.Vector3(0, -1, 0)
    .applyQuaternion(model.getWorldQuaternion(new THREE.Quaternion()))
    .setY(0)
    .normalize();
}

for (const [label, flip] of [["顺着墙", 0], ["逆着墙", Math.PI]]) {
  const yaw0 = beside(straight, 0, 4.9) + flip;
  const log = simulate(straight, { x: 0, z: 4.9 }, yaw0);
  if (!log) {
    ok(false, `脚朝墙（${label}）：起跑失败`);
    continue;
  }
  // 取贴墙中段的一帧：那时滚转已经到位
  const runner = new WallRunner();
  const ch = fakeCharacter(0, 4.9, yaw0);
  runner.start(ch, [straight]);
  for (let f = 0; f < 25; f += 1) runner.update(1 / 60, ch);
  const s = colliderSurface(straight, ch.position.x, ch.position.z);
  const toWall = new THREE.Vector3(-s.nx, 0, -s.nz);   // 法线由墙指向角色，取反即"朝墙"
  const feet = feetDirection(ch.yaw, ch.roll);
  const dot = feet.dot(toWall);
  ok(
    dot > 0.9,
    `脚朝墙（${label}，墙在${log.info.side}侧）`,
    `脚·朝墙 = ${dot.toFixed(3)}（roll ${((ch.roll * 180) / Math.PI).toFixed(1)}°）`
  );
}

/* ③ 蹬墙跃出：中途打断也要正常收尾 */
const kick = new WallRunner();
const kch = fakeCharacter(0, 4.3, beside(pillar, 0, 4.3));
kick.start(kch, [pillar]);
for (let f = 0; f < 20; f += 1) kick.update(1 / 60, kch);
const kicked = kick.kickOff(kch);
let kickFrames = 0;
while (kick.active && kickFrames < 200) { kick.update(1 / 60, kch); kickFrames += 1; }
ok(kicked, "③ 蹬墙跃出：中途 kickOff 返回 true");
ok(!kick.active && kickFrames > 0, "③ 蹬墙跃出后能正常收尾", `又走了 ${kickFrames} 帧`);
ok(kch.airLift < 1e-9 && Math.abs(kch.roll) < 1e-9, "③ 收尾后腾空和滚转都归零");

/* ④ 反证：如果不每帧重新吸附（只沿初始切线直线跑），绕柱子时距离必然变大。
 *    没有这条，「贴墙距离恒定」在直墙上是白给的 —— 直墙上直线跑距离本来就不变。 */
let naiveMax = 0;
{
  let x = 0;
  let z = pillar.z - pillar.r - 0.28;
  const t = new THREE.Vector3().crossVectors(UP, new THREE.Vector3(0, 0, -1)).normalize();
  for (let f = 0; f < 69; f += 1) {
    x += (t.x * 8.2) / 60;
    z += (t.z * 8.2) / 60;
    naiveMax = Math.max(naiveMax, colliderSurface(pillar, x, z).dist);
  }
}
ok(naiveMax > 1.0, "④ 反证：不重新吸附（直线跑）时到墙面距离会明显变大", `最大 ${naiveMax.toFixed(2)}m`);

console.log(
  FAIL.length ? `\n✗ ${FAIL.length} 条不通过：${FAIL.join(" / ")}` : "\n✓ 墙跑全部通过（几何 + 状态机 + 2 组反证）"
);
process.exit(FAIL.length ? 1 : 0);
