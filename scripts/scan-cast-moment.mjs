/**
 * 从烘好的 clip 里量出「出手时刻」，给法术表的 spell.at 用。
 *
 * ── 为什么不能估 ──
 * spell.at 决定法术在动作的哪一刻结算。估错的后果很具体：估早了，符阵还没张开
 * 雷就劈下来了；估晚了，人已经收招了弹才飞出去 —— 两种都是"动作和特效脱节"，
 * 而这恰恰是最容易被看出来的瑕疵。
 *
 * 这条管线上已经有一个同类教训：m_kick 当初凭想象裁窗口，整段裁的是站桩。
 * 凡是"第几帧"的问题，都要从数据里量。
 *
 * ── 量什么 ──
 * 三种法术的"出手"在骨骼上是不同的量：
 *   推掌（push）→ 右手到躯干的**水平距离**最大的那一帧
 *   下压（slam）→ 双手平均高度从最高点开始**下落最快**的那一帧
 *   结印（seal）→ 两只手**距离最近**且稳定下来的那一帧
 * 所以不能只写一个通用判据。每种给出自己的曲线，再取极值。
 *
 * 用法: node scripts/scan-cast-moment.mjs m_cast_push push
 *       node scripts/scan-cast-moment.mjs m_cast_slam slam
 *       node scripts/scan-cast-moment.mjs m_cast_seal seal
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics } from "./lib/rig.mjs";
import { clipTimes, poseAt } from "./lib/clips.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha.glb");
const clipName = process.argv[2];
const mode = process.argv[3] ?? "push";
if (!clipName) {
  console.error("用法: node scripts/scan-cast-moment.mjs <clip 名> <push|slam|seal>");
  process.exit(1);
}

const { json, bin } = readGlb(GLB);
const rig = buildRig(json);
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const clip = json.animations.find((a) => a.name === clipName);
if (!clip) {
  console.error(`GLB 里没有 clip: ${clipName}`);
  console.error("有的是:", json.animations.map((a) => a.name).join(", "));
  process.exit(1);
}

// 逐帧取姿势。时间轴用 clip 自己的采样点，不另设步长 —— poseAt 是阶梯采样，
// 用更细的步长只会得到重复帧（simulate-move 里踩过这个）
const times = clipTimes(json, bin, clip);
const rows = [];
for (let f = 0; f < times.length; f += 1) {
  const fk = forwardKinematics(rig, poseAt(json, bin, clip, times[f], nameOf));
  const get = (n) => fk.get(n)?.position ?? null;
  const rh = get("R_Hand");
  const lh = get("L_Hand");
  const hip = get("Hips") ?? get("Root");
  if (!rh || !lh || !hip) {
    console.error("缺关节，rig 里有:", [...fk.keys()].slice(0, 10).join(", "));
    process.exit(1);
  }
  /* 伸展**方向**：模型系里前向是 +X、侧向是 +Z（见 character.js 的 modelYawOffset
   * 注释），所以 atan2(dz, dx) = 0 就是"掌正对前方"。
   *
   * 这个量和烘制报告里的「出手方向」**不是一回事** —— 那个量的是手的**速度**方向，
   * 这个量的是手最终**指向**哪。对推掌来说后者才是要紧的：弹是沿角色正前方飞的，
   * 如果掌指向偏 45°，看起来就是"机甲朝侧面推、弹朝前飞"。 */
  const dx = rh.x - hip.x;
  const dz = rh.z - hip.z;
  rows.push({
    t: times[f],
    p: times[f] / times[times.length - 1],
    reach: Math.hypot(dx, dz),                           // 右手水平伸展
    aim: (Math.atan2(dz, dx) * 180) / Math.PI,           // 掌指向（度，0 = 正前）
    handY: (rh.y + lh.y) / 2,                            // 双手平均高度
    gap: rh.distanceTo(lh),                              // 两手间距
  });
}

const at = (i) => rows[i].p;
let best = 0;
let label = "";

if (mode === "push") {
  for (let i = 0; i < rows.length; i += 1) if (rows[i].reach > rows[best].reach) best = i;
  label = `右手水平伸展最大 ${rows[best].reach.toFixed(3)}`;
} else if (mode === "slam") {
  // 双手高度的最大**下降速率**：那一帧就是"压下去"的发力点
  let bestRate = -Infinity;
  for (let i = 1; i < rows.length; i += 1) {
    const rate = (rows[i - 1].handY - rows[i].handY) / Math.max(1e-6, rows[i].t - rows[i - 1].t);
    if (rate > bestRate) {
      bestRate = rate;
      best = i;
    }
  }
  label = `双手下落最快 ${bestRate.toFixed(2)}/s`;
} else {
  // 两手最近，且取**第一次**接近到阈值的时刻（后面一直握着，取最早的才是"结印完成"）
  let minGap = Infinity;
  for (const r of rows) minGap = Math.min(minGap, r.gap);
  const threshold = minGap * 1.12;
  best = rows.findIndex((r) => r.gap <= threshold);
  label = `两手首次合拢到 ${rows[best].gap.toFixed(3)}（最小 ${minGap.toFixed(3)}）`;
}

console.log(`${clipName}  ${rows.length} 帧  ${times[times.length - 1].toFixed(2)}s`);
console.log("  进度   时刻    右手伸展  掌指向°  双手高度   两手间距");
for (let i = 0; i < rows.length; i += Math.max(1, Math.floor(rows.length / 14))) {
  const r = rows[i];
  const mark = i === best ? "  ← 出手" : "";
  console.log(
    `  ${r.p.toFixed(2)}  ${r.t.toFixed(2)}s  ${r.reach.toFixed(3).padStart(8)}` +
      `  ${r.aim.toFixed(0).padStart(7)}  ${r.handY.toFixed(3).padStart(8)}  ${r.gap.toFixed(3).padStart(8)}${mark}`
  );
}
console.log(`\n出手时刻：进度 ${at(best).toFixed(3)}（第 ${best} 帧 / ${rows[best].t.toFixed(2)}s）—— ${label}`);
console.log(`→ 写进 COMBAT：spell: { at: ${at(best).toFixed(2)}, ... }`);
/* 「掌指向」只在**手确实往外伸**的时候有意义。
 *
 * 下压（双手从头顶砸下来）和结印（两手贴在胸前）的手几乎不往外伸，
 * 水平分量全是噪声 —— 这是 lib/clips.mjs 里记过的同一个失效模式
 * （上挑斩也是这样，所以它当初就没按出手方向对齐）。
 * 照着噪声去调 --yaw 只会把**身体**转歪，而身体朝向本来是对的。
 * 所以先看伸展量够不够，不够就明确说"这条判据在这里不适用"，而不是报警。 */
/* 而且这条判据只对**有方向的法术**（推掌）成立。
 * 下压是以身体为中心的动作，落雷点在角色正前方由 yaw 决定，和手往哪伸没关系；
 * 真按手的偏角去转 --yaw，反而会把**身体**转歪 54° —— 身体朝向本来是对的。
 * 这里不是把阈值调松来消警告（那是搬球门），而是这条判据在非定向法术上
 * 本来就不适用。 */
const AIM_MIN_REACH = 0.25;
const r = rows[best];
if (mode !== "push") {
  console.log(
    `掌指向 ${r.aim.toFixed(1)}°（伸展 ${r.reach.toFixed(3)}）—— ${mode} 是非定向法术，` +
      "结算点由角色朝向决定，这条判据不适用；身体朝向已由 --dir none 对齐"
  );
} else if (r.reach < AIM_MIN_REACH) {
  console.log(
    `掌指向 ${r.aim.toFixed(1)}° —— 但水平伸展只有 ${r.reach.toFixed(3)}` +
      `（< ${AIM_MIN_REACH}），这条判据在这种动作上是噪声，忽略即可`
  );
} else {
  console.log(
    `出手那一帧掌指向 ${r.aim.toFixed(1)}°（0 = 正前，伸展 ${r.reach.toFixed(3)}）` +
      (Math.abs(r.aim) > 20
        ? ` ⚠ 偏得明显 → 重烘时把 --yaw 改成「当前值 + ${r.aim.toFixed(0)}」`
        : " ✓")
  );
}
/* 提示里是**加**不是减：实测 aim 随 --yaw 反向变化（--yaw 60 时 aim 34°，
 * 改成 26 之后 aim 变成 67°）。第一版写的是减，照着调会越调越偏。
 * 符号这种东西不要推，跑两次读数就知道了。 */
