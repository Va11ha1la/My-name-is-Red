/**
 * 在一段 BVH 里找动作窗口：逐时刻打印髋高、最低脚高、水平速度。
 *
 * ── 为什么需要这个脚本 ──
 * 「动作在第几秒」不能凭想象定。这条管线上已经栽过一次：m_kick 当初取了
 * 0.00~1.53s，整段都是站桩，按下键什么都不会发生，真正的踢在 2.6~2.8s。
 * 连拍图能看出大概，但要精确到 0.1 秒、还要判断「脚什么时候真的离地」，
 * 只有直接读 BVH 的数值。
 *
 * ── 腾空判据 ──
 * 「离地」= 两只脚里**较低的那只**也高于站立基线。只看单脚会把迈步认成腾空
 * （抬起的那只脚随便一步就高出十几厘米）。基线取**开头静止段的中位数**，
 * 理由见下面 base 那段注释（用全片最小值是错的，试过）。
 *
 * ── 帧率 ──
 * 默认 30，**不读 BVH 头**。千面动捕写的是 1/24 但数据是 30fps，照头文件算
 * 会让所有时刻偏 1.25 倍。要改用 --fps。
 *
 * 用法: node scripts/scan-bvh-window.mjs nv3-jump.bvh [每行几帧] [--fps 30]
 *       node scripts/scan-bvh-window.mjs 任意/路径/x.bvh
 */

import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { parseBvh, bvhForward } from "./lib/bvh.mjs";

const MOCAP = resolve(import.meta.dirname, "../../tools/mocap/out");
const name = process.argv[2];
const step = Number(process.argv[3] ?? 3);
if (!name) {
  console.error("用法: node scripts/scan-bvh-window.mjs <文件名.bvh> [步长帧]");
  process.exit(1);
}

/* 参数既接受裸文件名（去 tools/mocap/out/ 下找），也接受任意路径 ——
 * 这个脚本会被复制到工作流文档的 tools/ 下，那里的相对目录和本工程不同。 */
const target = existsSync(name) ? name : resolve(MOCAP, name);
const bvh = parseBvh(target);
/* 帧率**不能**读 BVH 头。千面动捕写的 Frame Time 是 1/24，但数据实际是 30fps ——
 * retarget-bvh.mjs 的注释里早就记了这条，而这个脚本第一版照着头文件算，
 * 于是打印出来的时刻整体偏了 30/24 = 1.25 倍，窗口按它取会整段错位。
 * 两个脚本的帧率必须同源，所以这里也默认 30，并把头里的值一起打出来对照。 */
const fps = Number(process.argv.find((a, i) => process.argv[i - 1] === "--fps") ?? 30);
const headerFps = 1 / bvh.headerFrameTime;

// 千面动捕出的 BVH 用 hips / LeftAnkle / LeftToe 这套命名（不是 Mixamo 那套），
// 多写几个别名是为了换动捕服务时不用改脚本
const HIP = ["hips", "Hips", "hip", "mixamorig:Hips"];
const FEET = [
  ["LeftToe", "LeftAnkle", "LeftFoot", "L_Foot", "mixamorig:LeftFoot"],
  ["RightToe", "RightAnkle", "RightFoot", "R_Foot", "mixamorig:RightFoot"],
];
const HEAD = ["Head", "mixamorig:Head"];

function pick(fk, names) {
  for (const n of names) if (fk.has(n)) return fk.get(n).position;
  return null;
}

const rows = [];
for (let f = 0; f < bvh.frames.length; f += 1) {
  const fk = bvhForward(bvh, bvh.frames[f]);
  const hip = pick(fk, HIP);
  const head = pick(fk, HEAD);
  const l = pick(fk, FEET[0]);
  const r = pick(fk, FEET[1]);
  if (!hip) {
    console.error("找不到髋关节，BVH 关节名:", [...fk.keys()].slice(0, 8).join(", "));
    process.exit(1);
  }
  rows.push({
    t: f / fps,
    hip: hip.y,
    head: head ? head.y : NaN,
    lower: l && r ? Math.min(l.y, r.y) : NaN,
    x: hip.x,
    z: hip.z,
  });
}

/* 站立基线：**开头静止段**的较低脚高度中位数。
 *
 * 一开始用的是全片最小值，结果是错的：单目动捕的全局高度本身在漂
 * （这条管线上已知的老问题 —— 髋部绝对高度不可信），落地缓冲那几帧算出来
 * 比起跳前的站立还低 12cm，于是「离地量」被整体压低，站着不动也标成腾空。
 * 取开头静止段就没这个问题：那段确实是站着的，而且和起跳只隔一两秒，漂不了多少。 */
const settleEnd = Math.min(rows.length, Math.max(6, Math.round(fps * 0.7)));
const settle = rows.slice(0, settleEnd).map((r) => r.lower).filter(Number.isFinite).sort((a, b) => a - b);
const base = settle[Math.floor(settle.length / 2)];
const unit = rows[0].hip > 40 ? "cm" : "单位";

console.log(
  `${name}  ${rows.length} 帧 @ ${fps.toFixed(1)}fps  共 ${(rows.length / fps).toFixed(2)}s` +
    `（BVH 头里写的是 ${headerFps.toFixed(1)}fps，不可信，见文件头注释）`
);
console.log(`站立基线（开头静止段中位数）= ${base.toFixed(1)} ${unit}`);
console.log("  时刻    髋高    头高   低脚高  离地   水平速度");
for (let i = 0; i < rows.length; i += step) {
  const a = rows[i];
  const b = rows[Math.min(rows.length - 1, i + step)];
  const dt = (b.t - a.t) || 1;
  const speed = Math.hypot(b.x - a.x, b.z - a.z) / dt;
  const air = a.lower - base;
  const mark = air > (unit === "cm" ? 8 : 0.08) ? "★" : air > (unit === "cm" ? 3 : 0.03) ? "·" : " ";
  console.log(
    `${a.t.toFixed(2).padStart(6)}  ${a.hip.toFixed(1).padStart(6)}  ${a.head.toFixed(1).padStart(6)}` +
      `  ${a.lower.toFixed(1).padStart(6)}  ${air.toFixed(1).padStart(5)}${mark}  ${speed.toFixed(1).padStart(7)}`
  );
}

const airborne = rows.filter((r) => r.lower - base > (unit === "cm" ? 8 : 0.08));
if (airborne.length) {
  const first = airborne[0];
  const last = airborne[airborne.length - 1];
  const apex = airborne.reduce((m, r) => (r.lower > m.lower ? r : m), airborne[0]);
  console.log(
    `\n腾空区间 ${first.t.toFixed(2)}~${last.t.toFixed(2)}s` +
      `（${(last.t - first.t).toFixed(2)}s），最高点 ${apex.t.toFixed(2)}s` +
      ` 抬高 ${(apex.lower - base).toFixed(1)} ${unit}`
  );
} else {
  console.log("\n没测到腾空 —— 这段素材里脚没有同时离地");
}
