/**
 * 逐 clip 实测「身体朝向」和「最低关节高度」，位移招式跑偏 / 穿模的判据。
 *
 * 1. 朝向。root-motion.json 里 lateral ≈ 0，数据层面是纯前冲，但游戏里全部
 *    斜着走 —— 矛盾只能出在 clip 自己身上：位移曲线被 forwardize 归一化到了
 *    +forward，clip 的旋转轨道却把演员的绝对朝向原样烘了进去。两者不同源。
 *
 * 2. 离地。烘 clip 时的「落地」只看两只脚，把较低那只压回地面。前滚翻里
 *    脚是朝天的，于是脚被钉在地上、躯干被推到地板以下 —— 就是穿模。
 *
 * 判据和修正（fix-clips.mjs）共用 lib/clips.mjs，改完复测才有意义。
 *
 * 用法: node scripts/diagnose-clip-facing.mjs [clip名...]
 */

import { resolve } from "node:path";
import { readGlb, buildRig, makePose, forwardKinematics } from "./lib/rig.mjs";
import { clipTimes, poseAt, modelFacing, restFacing, lowestJoint, strikeDirection } from "./lib/clips.mjs";

const TARGET = resolve(import.meta.dirname, "../public/models/mecha.glb");
const only = process.argv.slice(2);

const { json, bin } = readGlb(TARGET);
const rig = buildRig(json);
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const jointNames = json.skins[0].joints.map(nameOf);

const zero = restFacing(rig);
const restLow = lowestJoint(forwardKinematics(rig, makePose()), jointNames);
const deg = (r) => (r * 180) / Math.PI;
const wrap = (r) => Math.atan2(Math.sin(r), Math.cos(r));

console.log(`rest 朝向零点 ${deg(zero).toFixed(1)}°（测量本身的系统偏差，下表已扣除）`);
console.log(`rest 最低关节 ${restLow.name} y=${restLow.y.toFixed(4)} ← 地面基准\n`);

console.log(
  "clip".padEnd(11), "时长".padStart(5), "出手方向".padStart(8), "伸展".padStart(6), "髋朝向".padStart(7),
  "入地".padStart(7), "  最低者"
);
const rows = [];
for (const animation of json.animations) {
  if (only.length && !only.includes(animation.name)) continue;
  const times = clipTimes(json, bin, animation);
  const facings = [];
  const hand = [];
  const hip = [];
  let low = { y: Infinity, name: "" };
  let lowTime = 0;
  for (const t of times) {
    const fk = forwardKinematics(rig, poseAt(json, bin, animation, t, nameOf));
    const f = modelFacing(fk);
    if (f !== null) facings.push(wrap(f - zero));
    hand.push(fk.get("R_Hand").position.clone());
    hip.push(fk.get("Hip").position.clone());
    const l = lowestJoint(fk, jointNames);
    if (l.y < low.y) { low = l; lowTime = t; }
  }
  const strike = strikeDirection(hand, hip);
  rows.push({
    name: animation.name,
    duration: times[times.length - 1],
    first: facings[0] ?? 0,
    last: facings[facings.length - 1] ?? 0,
    low, lowTime,
    strike: strike ? strike.angle : NaN,
    reach: strike ? strike.reach : 0,
    sink: restLow.y - low.y,
  });
}

rows.sort((a, b) => (Math.abs(b.strike) || 0) - (Math.abs(a.strike) || 0));
for (const r of rows) {
  const bad = Math.abs(deg(r.strike)) > 25 ? " ⚠偏" : "";
  const sink = r.sink > 0.02 ? " ⚠穿地" : "";
  console.log(
    r.name.padEnd(11),
    r.duration.toFixed(2).padStart(5),
    `${Number.isNaN(r.strike) ? "--" : deg(r.strike).toFixed(0) + "°"}`.padStart(8),
    r.reach.toFixed(3).padStart(6),
    `${deg(r.first).toFixed(0)}°`.padStart(7),
    r.sink.toFixed(4).padStart(7),
    `  ${r.low.name}@${r.lowTime.toFixed(2)}s${sink}${bad}`
  );
}
console.log("\n出手方向 = 右手在发力段的水平行进方向，0° 应为正前，正值偏左。");
console.log("髋朝向只反映 pelvis，重定向丢了它的自转，所以它接近 0 不代表攻击方向对。");
