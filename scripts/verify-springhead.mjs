/**
 * 校验齿轮佝的弹簧头（src/springhead.js + boss.js 的接线）。
 *
 * ── 判什么 ──
 * 弹簧曲线的**形状就是这场战斗的手感**，所以它必须被钉死：压缩要够久
 * （那是预警）、弹出要够陡（那是爆发）、回弹要有过冲（那是弹性）。
 * 这三条任何一条走样，整场戏的读法就变了，而"走样"在画面上是渐进的，
 * 靠眼睛发现时已经改了好几轮。
 *
 * 骨骼那部分用真 three.js 建一个假骨架跑 —— 不开浏览器。
 *
 * 量六组：
 *   1. 曲线三段的形状（压缩 / 弹出 / 回弹）
 *   2. 曲线连续，不跳变
 *   3. 骨骼伸长相对**静止位置**算，不累加（连调 100 次不该越伸越长）
 *   4. 压缩不过头（不缩进胸腔）
 *   5. 弹簧圈跟着伸缩，圈数和疏密对得上
 *   6. 招式表：咬击的三个数各自成立
 *
 * 用法: node scripts/verify-springhead.mjs
 */

import * as THREE from "three";
import { SpringHead, springCurve } from "../src/springhead.js";
import { MOVES, BOSSES } from "../src/boss.js";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};

/** 造一个只有颈链的假骨架，骨骼名和真 GLB 一致（实测读出来的）。 */
function fakeRig() {
  const root = new THREE.Group();
  const spine = new THREE.Bone();
  spine.name = "Spine02";
  root.add(spine);
  let parent = spine;
  for (const name of ["NeckTwist01", "NeckTwist02", "Head"]) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(0, 0.04, 0);      // 静止时每节 0.04 模型单位
    parent.add(b);
    parent = b;
  }
  root.updateMatrixWorld(true);
  return root;
}

/* ══════════════ 一、曲线三段 ══════════════ */
console.log("\n[曲线形状]");
{
  const at = (p) => springCurve(p);

  check("起点为 0（静止）", Math.abs(at(0)) < 1e-9, `${at(0)}`);

  /* ── 压缩段：0 ~ 0.55，单调**下降**到 −1 ──
     这一段就是预警。占了全程 55% 不是随手给的：Boss 起手 1.25 秒，
     55% ≈ 0.69 秒 —— 长到玩家能看清"脖子在缩"，短到不至于无聊。 */
  const squash = [];
  for (let p = 0; p <= 0.55; p += 0.05) squash.push(at(p));
  check("压缩段单调下降",
    squash.every((v, i) => i === 0 || v <= squash[i - 1] + 1e-9),
    squash.map((v) => v.toFixed(2)).join(" "));
  check("压缩到接近 −1", at(0.55) <= -0.98, `${at(0.55).toFixed(3)}`);
  /* 缓入：前半段缩得慢、后半段快（力在积蓄）。
     线性压缩读起来像匀速拉伸的橡皮筋，不像蓄力。 */
  check("压缩是缓入（前半程缩不到一半）", Math.abs(at(0.275)) < 0.5,
    `半程 ${at(0.275).toFixed(3)}`);

  /* ── 弹出段：0.55 ~ 0.7，从 −1 冲到 +1 ──
     只占 15% 的进度却跨了整个值域 —— 陡峭度就是爆发力。 */
  check("弹出到 +1", at(0.7) >= 0.98, `${at(0.7).toFixed(3)}`);
  const burstRate = (at(0.7) - at(0.55)) / 0.15;
  const squashRate = Math.abs(at(0.55) - at(0)) / 0.55;
  check("弹出比压缩陡得多（≥5 倍）", burstRate >= squashRate * 5,
    `弹出 ${burstRate.toFixed(1)}/进度 vs 压缩 ${squashRate.toFixed(1)}`);

  /* ── 回弹段：0.7 ~ 1，阻尼振荡回 0，**必须有过冲** ──
     直接滑回 0 读起来像液压杆。过冲（穿过 0 到负值再回来）才是弹簧。 */
  const tail = [];
  for (let p = 0.7; p <= 1.0001; p += 0.02) tail.push(at(p));
  check("回弹有过冲（穿过 0 到负值）", tail.some((v) => v < -0.02),
    `最低 ${Math.min(...tail).toFixed(3)}`);
  check("回弹有二次反弹（过冲后再回正）",
    (() => {
      const lo = tail.indexOf(Math.min(...tail));
      return tail.slice(lo).some((v) => v > 0.02);
    })(), "没有二次反弹读起来像被按住了");
  check("末端收敛到近 0", Math.abs(at(1)) < 0.12, `${at(1).toFixed(3)}`);
}

/* ══════════════ 二、连续性 ══════════════ */
console.log("\n[连续性]");
{
  /* 三段拼接处不能跳变。跳变在画面上是"脖子闪了一下"，
     而那正好发生在最该看清楚的弹出瞬间。 */
  let maxJump = 0;
  let jumpAt = 0;
  let prev = springCurve(0);
  for (let p = 0.002; p <= 1; p += 0.002) {
    const v = springCurve(p);
    const d = Math.abs(v - prev);
    if (d > maxJump) { maxJump = d; jumpAt = p; }
    prev = v;
  }
  /* 0.002 的步长下，最陡的弹出段（15% 跨 2.0）单步应该是
     2.0 × 0.002/0.15 ≈ 0.027。给到 0.05 留余量。 */
  check("无跳变（单步 < 0.05）", maxJump < 0.05,
    `峰值 ${maxJump.toFixed(4)} @ p=${jumpAt.toFixed(3)}`);
  check("值域在 [−1.05, 1.05]",
    (() => {
      for (let p = 0; p <= 1; p += 0.005) {
        const v = springCurve(p);
        if (v < -1.05 || v > 1.05) return false;
      }
      return true;
    })());
}

/* ══════════════ 三、骨骼伸长 ══════════════ */
console.log("\n[骨骼]");
{
  const rig = fakeRig();
  const spring = new SpringHead(rig, 3.3);
  check("认出了三根颈骨", spring.ok === true);

  const head = rig.getObjectByName("Head");
  const rest = head.position.clone();

  spring.apply(0);
  check("伸长 0 时回到静止位", head.position.distanceTo(rest) < 1e-9,
    `偏移 ${head.position.distanceTo(rest).toExponential(1)}`);

  spring.apply(1);
  const full = head.position.clone();
  check("全伸时头骨往外移了", full.y > rest.y + 0.3,
    `${rest.y.toFixed(3)} → ${full.y.toFixed(3)}`);

  /* ── 最要紧的一条：**不累加** ──
   * 伸长是相对静止位算的，连调 100 次结果必须完全一样。
   * 相对上一帧算的话，一场战斗下来脖子会伸到场外去 ——
   * 而这个 bug 前几分钟看不出来，只在长时间战斗后暴露。 */
  for (let i = 0; i < 100; i += 1) spring.apply(1);
  check("连调 100 次不累加", head.position.distanceTo(full) < 1e-9,
    `漂移 ${head.position.distanceTo(full).toExponential(1)}`);

  spring.apply(0);
  check("回到 0 仍然精确", head.position.distanceTo(rest) < 1e-9);

  /* 压缩不过头：缩进胸腔会穿模。SQUASH 限制了最大压缩量。 */
  spring.apply(-1);
  const squashed = head.position.clone();
  check("压缩时往回缩", squashed.y < rest.y, `${squashed.y.toFixed(4)}`);
  check("压缩不穿过颈根（y 仍 > 0）", squashed.y > 0,
    `${squashed.y.toFixed(4)} —— 负数意味着头缩到了胸腔后面`);

  // 梢部伸得比根部多（真实弹簧的受力分布）
  spring.apply(1);
  rig.updateMatrixWorld(true);
  const n1 = rig.getObjectByName("NeckTwist01");
  const n2 = rig.getObjectByName("NeckTwist02");
  check("梢部伸得比根部多",
    (head.position.y - rest.y) > (n1.position.y - 0.04),
    "均匀分配会读成三根等长的杆子接在一起");

  check("越界输入被夹住", (() => {
    spring.apply(99);
    const a = head.position.y;
    spring.apply(1);
    return Math.abs(a - head.position.y) < 1e-9;
  })());

  check("reachMeters 随伸长变化", (() => {
    spring.apply(0);
    const zero = spring.reachMeters;
    spring.apply(1);
    return zero === 0 && spring.reachMeters > 3;
  })(), `全伸 ${spring.reachMeters.toFixed(2)}m`);
}

/* ══════════════ 四、弹簧圈 ══════════════ */
console.log("\n[弹簧圈]");
{
  const rig = fakeRig();
  const spring = new SpringHead(rig, 3.3);
  const mat = new THREE.MeshStandardMaterial();
  spring.build(mat);
  check("建出了弹簧圈", Boolean(spring.coils));
  check("圈数 ≥ 6（少于 6 读不出弹簧）", spring.coils.children.length >= 6,
    `${spring.coils.children.length} 圈`);
  check("圈复用了 Boss 的材质（不新建）",
    spring.coils.children.every((c) => c.material === mat),
    "新建材质会在 NPR 三色化下和身体不同色");

  spring.apply(1);
  const spread = spring.coils.children.map((c) => c.position.clone());
  spring.apply(-1);
  const packed = spring.coils.children.map((c) => c.position.clone());
  /* 伸开时圈之间拉得更远，压缩时挤在一起。
     这是"弹簧受力"最直接的视觉读法。 */
  const spreadSpan = spread[0].distanceTo(spread[spread.length - 1]);
  const packedSpan = packed[0].distanceTo(packed[packed.length - 1]);
  check("伸开时圈拉得更开", spreadSpan > packedSpan * 1.5,
    `${packedSpan.toFixed(3)} → ${spreadSpan.toFixed(3)}`);
  check("压缩时圈更粗（挤压感）",
    spring.coils.children[0].scale.x > 1,
    `×${spring.coils.children[0].scale.x.toFixed(2)}`);

  spring.dispose();
  check("dispose 摘掉了圈", spring.coils === null);
}

/* ══════════════ 五、招式表 ══════════════ */
console.log("\n[咬击招式]");
{
  const bite = MOVES.bite;
  check("咬击存在", Boolean(bite));
  check("标了 spring", bite.spring === true);
  check("借用 b_sweep 动作", bite.clip === "b_sweep",
    "那是齿轮佝唯一烘了的攻击 clip");

  /* 三个数各自的理由，见 boss.js 的注释。这里钉住它们不被随手改坏。 */
  check("够得比横扫远（弹簧探出去了）", bite.reach > MOVES.sweep.reach,
    `咬 ${bite.reach} vs 扫 ${MOVES.sweep.reach}`);
  check("扇形极窄（一条直线，站侧面安全）", bite.half < 0.6,
    `${(bite.half * 180 / Math.PI).toFixed(0)}° 半角`);
  check("比横扫窄得多", bite.half < MOVES.sweep.half * 0.4,
    `咬 ${(bite.half * 180 / Math.PI).toFixed(0)}° vs 扫 ${(MOVES.sweep.half * 180 / Math.PI).toFixed(0)}°`);
  check("起手最长（压缩要看得见）",
    bite.windup >= Math.max(MOVES.slam.windup, MOVES.sweep.windup, MOVES.charge.windup),
    `${bite.windup}s`);
  /* 起手长度必须够玩家反应：窗口开在 62%，剩下 38% 是可按的时间。
     人的视觉反应约 0.25 秒。 */
  check("窗口够反应（≥0.35s）", bite.windup * 0.38 >= 0.35,
    `窗口 ${(bite.windup * 0.38).toFixed(2)}s`);

  check("只有齿轮佝开了弹簧", (() => {
    const on = Object.entries(BOSSES).filter(([, s]) => s.spring);
    return on.length === 1 && on[0][0] === "belfry";
  })(), Object.entries(BOSSES).filter(([, s]) => s.spring).map(([k]) => k).join(","));
  check("齿轮佝的头不缩小（弹出来要看得见）",
    BOSSES.belfry.reshape.Head >= 1.0, `×${BOSSES.belfry.reshape.Head}`);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);
