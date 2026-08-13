/**
 * 实测齿轮佝颈链的**生长方向**。
 *
 * ── 为什么必须测 ──
 * springhead.js 第一版假设"骨链沿自身 +Y 生长"（Tripo 绑定器的常见惯例），
 * 实拍出来弹簧是**朝天上伸**的 —— 一个朝天弹的头不是咬击。
 *
 * 这条管线的铁律（见 00-AI-START-HERE.md）：**每个新模型都要实测坐标系，
 * 不能假设**。角色、三个敌人、Boss 的 modelYawOffset 实测是
 * −90.5 / −93.2 / −99.4 / −99.2，四个都不同。骨链轴向同理。
 *
 * 判据用**父子骨骼的静止偏移**，那是绑定器写死在 rest pose 里的事实：
 * NeckTwist01 → NeckTwist02 的局部偏移向量，就是这根骨头的生长方向。
 *
 * 用法: node scripts/probe-neck-axis.mjs
 */

import { readFileSync } from "node:fs";

const FILE = "public/models/boss-belfry.glb";

/** 读 GLB 的 JSON chunk。 */
function readGlb(path) {
  const buf = readFileSync(path);
  const jsonLen = buf.readUInt32LE(12);
  return JSON.parse(buf.slice(20, 20 + jsonLen).toString("utf8"));
}

const gltf = readGlb(FILE);
const nodes = gltf.nodes ?? [];

/** name → index */
const byName = new Map();
nodes.forEach((n, i) => { if (n.name) byName.set(n.name, i); });

/** index → parent index */
const parentOf = new Map();
nodes.forEach((n, i) => {
  for (const c of n.children ?? []) parentOf.set(c, i);
});

const CHAIN = ["NeckTwist01", "NeckTwist02", "Head"];
console.log(`\n${FILE}\n`);

/* ── 每根骨头的静止局部偏移 ──
 * glTF 的 node.translation 就是**相对父节点**的偏移，也就是
 * 父骨骼的"生长方向 × 长度"。这是绑定器写死的事实，不是推导。 */
console.log("颈链的静止局部偏移（相对各自的父骨骼）：");
let missing = false;
for (const name of CHAIN) {
  const i = byName.get(name);
  if (i == null) {
    console.log(`  ✗ ${name} —— 骨架里没有这根骨头`);
    missing = true;
    continue;
  }
  const t = nodes[i].translation ?? [0, 0, 0];
  const len = Math.hypot(...t);
  const parent = parentOf.get(i);
  const pname = parent != null ? nodes[parent].name : "(无父)";
  /* 主轴 = 绝对值最大的那个分量。它就是这根骨头的生长方向。 */
  const abs = t.map(Math.abs);
  const axis = abs.indexOf(Math.max(...abs));
  const axisName = ["X", "Y", "Z"][axis];
  const sign = t[axis] >= 0 ? "+" : "−";
  console.log(
    `  ${name.padEnd(13)} ← ${pname.padEnd(13)} ` +
    `t = [${t.map((v) => v.toFixed(4).padStart(8)).join(", ")}]  ` +
    `长 ${len.toFixed(4)}  主轴 ${sign}${axisName} (${(abs[axis] / (len || 1) * 100).toFixed(0)}%)`
  );
}

if (missing) process.exit(1);

/* ── 结论 ──
 * 取 NeckTwist02 和 Head 的偏移（NeckTwist01 挂在 Spine 上，
 * 它的偏移含"从胸腔到颈根"这一段，不纯是颈链方向）。 */
const dirs = ["NeckTwist02", "Head"].map((n) => nodes[byName.get(n)].translation ?? [0, 0, 0]);
const sum = [0, 1, 2].map((k) => dirs.reduce((a, d) => a + d[k], 0));
const sumLen = Math.hypot(...sum) || 1;
const unit = sum.map((v) => v / sumLen);
const abs = unit.map(Math.abs);
const axis = abs.indexOf(Math.max(...abs));

console.log(`\n颈链整体生长方向（单位向量）：[${unit.map((v) => v.toFixed(3)).join(", ")}]`);
console.log(`主轴：${unit[axis] >= 0 ? "+" : "−"}${["X", "Y", "Z"][axis]}  ` +
  `纯度 ${(abs[axis] * 100).toFixed(0)}%`);

console.log(`\n→ springhead.js 应当把伸长写进 **${["x", "y", "z"][axis]}** 分量，` +
  `符号 ${unit[axis] >= 0 ? "正" : "负"}`);
if (abs[axis] < 0.8) {
  console.log(`⚠ 纯度只有 ${(abs[axis] * 100).toFixed(0)}% —— 颈链是斜的，`);
  console.log(`  单轴写伸长会让头歪着飞出去。应当沿**整个单位向量**伸长。`);
}
