/**
 * Boss 三条招式的根位移判据。**在 Node 里量，不靠肉眼看画面。**
 *
 * 量三件事：
 *
 *  1. **世界位移的米数和方向。** 曲线存的是模型单位，用到世界要 × modelScale
 *     （3.607）。漏掉这一步位移只有动画步幅的 1/3.6 —— 管线文档把这条列为
 *     「动作看起来很丑」最常见的真因，而且极易被误判成「动作本身难看」。
 *     方向必须≈正前（0°），因为三条都是 `--dir forward` 烘的。
 *
 *  2. **脚底打滑。** 动画自身的步幅和根位移曲线不相等时，支撑脚会在地上滑。
 *     判据：接触帧里支撑脚的**世界**位置该不动。
 *     ⚠️ 这个判据有噪声地板 —— 管线文档实测回旋踢的「打滑」读数是 3.52m，
 *     所以小于该量级的读数不可信。这里同时打印噪声参考值。
 *
 *  3. **招式时长 vs 收招时长。** boss.js 的 recover 会取
 *     `max(T_RECOVER, 曲线剩余)`，冲锋的曲线 2.8s 比 strike 的 0.34s 长得多，
 *     配错会把 2.9m 推进截断在半路。
 *
 * 用法: node scripts/verify-boss-motion.mjs
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics, makePose, UP } from "./lib/rig.mjs";
import { clipTimes, poseAt } from "./lib/clips.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/boss.glb");
const CURVES = resolve(import.meta.dirname, "../public/models/boss-root-motion.json");

/* boss.js 的常量。这里**照抄而不是 import** —— boss.js 是浏览器模块
   （import three、fetch），Node 里跑不起来。抄的代价是可能漂移，
   所以下面把关键数字也打印出来，人能一眼看出对不对。 */
const T_RECOVER = 1.15;
const T_STRIKE = 0.34;

const { json, bin } = readGlb(GLB);
const rig = buildRig(json, bin);
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const curves = JSON.parse(readFileSync(CURVES, "utf8"));

/* modelScale：boss.js 按实测包围盒算 HEIGHT/实际高。这里同样实测，
   **不写死 3.607** —— 重生资产就静默过期了。 */
const HEIGHT = 3.6;
let minY = Infinity, maxY = -Infinity;
for (const mesh of json.meshes ?? []) {
  for (const p of mesh.primitives) {
    const a = json.accessors[p.attributes.POSITION];
    if (a.min && a.max) { minY = Math.min(minY, a.min[1]); maxY = Math.max(maxY, a.max[1]); }
  }
}
const modelScale = HEIGHT / (maxY - minY);

console.log(`模型高 ${(maxY - minY).toFixed(4)} → modelScale ${modelScale.toFixed(4)}（目标 ${HEIGHT}m）\n`);

const deg = (r) => (r * 180) / Math.PI;
let fail = 0;

for (const [name, curve] of Object.entries(curves)) {
  const samples = curve.samples ?? [];
  const fps = curve.fps ?? 30;
  if (!samples.length) continue;

  const last = samples[samples.length - 1];
  const f = (last.forward ?? 0) * modelScale;
  const l = (last.lateral ?? 0) * modelScale;
  const net = Math.hypot(f, l);
  // 曲线的 forward 是模型本地 +前，所以方向角就是 atan2(lateral, forward)
  const dir = deg(Math.atan2(l, f));
  const duration = samples.length / fps;

  console.log(`${name}`);
  console.log(`  时长 ${duration.toFixed(2)}s (${samples.length} 帧 @ ${fps}fps)`);
  console.log(`  世界净位移 ${net.toFixed(2)}m   前 ${f.toFixed(2)} 侧 ${l.toFixed(2)}   方向 ${dir.toFixed(1)}°`);

  /* 方向判据：三条都是 --dir forward 烘的，净方向该≈0°。
     容差 20°：横扫这类原地招式净位移很小，方向本身就是噪声放大的结果
     （净位移 0.2m 时，2cm 的侧向噪声就是 6°）。 */
  if (net < 0.35) {
    console.log(`  · 原地招式（净位移 < 0.35m），方向无意义，跳过方向判据`);
  } else if (Math.abs(dir) < 20) {
    console.log(`  ✓ 方向正前（${dir.toFixed(1)}°）`);
  } else {
    console.log(`  ✗ 方向偏了 ${dir.toFixed(1)}° —— --dir forward 没生效？`);
    fail += 1;
  }

  /* 收招时长判据：boss.js 用 max(T_RECOVER, 曲线剩余 - strike 已走的)。
     曲线比 strike+recover 长时，位移会被截断。 */
  const afterStrike = duration - T_STRIKE;
  const recover = Math.max(T_RECOVER, afterStrike);
  const covered = T_STRIKE + recover;
  if (covered >= duration - 1e-3) {
    console.log(`  ✓ 收招 ${recover.toFixed(2)}s，strike+recover=${covered.toFixed(2)}s ≥ 曲线 ${duration.toFixed(2)}s（位移能走完）`);
  } else {
    console.log(`  ✗ strike+recover=${covered.toFixed(2)}s < 曲线 ${duration.toFixed(2)}s —— 位移会被截断`);
    fail += 1;
  }

  /* ── 打滑判据 ──
     支撑脚在接触帧里的世界位置该不动。世界位置 = 骨骼局部位置 + 根位移。
     取每帧较低的那只脚当支撑脚（站立时最低点本来就是脚）。 */
  const clip = (json.animations ?? []).find((a) => a.name === name);
  if (!clip) {
    console.log(`  ⚠ GLB 里没有 ${name} 这条 clip，跳过打滑判据\n`);
    continue;
  }
  const times = clipTimes(json, bin, clip);
  let slip = 0;
  let prev = null;
  for (let i = 0; i < Math.min(times.length, samples.length); i += 1) {
    const world = forwardKinematics(rig, poseAt(json, bin, clip, times[i], nameOf));
    /* forwardKinematics 返回的是 { position, quaternion }，**不是 Vector3**。
       第一版直接读 foot.y 拿到 undefined，打滑累计一路算成 NaN ——
       而 NaN > 3.52 是 false，判据于是安静地报「⚠ 高于噪声地板」，
       看起来像在工作。判据说谎比没有判据更糟。 */
    const lf = world.get("L_ToeBase")?.position;
    const rf = world.get("R_ToeBase")?.position;
    if (!lf || !rf) break;
    // 较低的那只是支撑脚
    const foot = lf.y <= rf.y ? lf : rf;
    const side = lf.y <= rf.y ? "L" : "R";
    const s = samples[i];
    // 骨骼局部 + 根位移，都换到世界米
    const wx = foot.x * modelScale + (s.lateral ?? 0) * modelScale;
    const wz = foot.z * modelScale + (s.forward ?? 0) * modelScale;
    if (prev && prev.side === side) {
      slip += Math.hypot(wx - prev.x, wz - prev.z);
    }
    prev = { x: wx, z: wz, side };
  }
  /* 噪声地板：管线文档实测「原地不动的回旋踢」打滑读数是 3.52m，
     那是这个判据在这套资产上的噪声量级。低于它的读数不可信。 */
  const FLOOR = 3.52;
  console.log(`  打滑累计 ${slip.toFixed(2)}m（噪声地板 ${FLOOR}m，低于它不可信）`);
  /* NaN 必须单独抓：`NaN > FLOOR` 和 `NaN <= FLOOR` **都是 false**，
     所以不判这一条的话，算崩的判据会安静地落进某个分支，看起来像在工作。 */
  if (!Number.isFinite(slip)) {
    console.log(`  ✗ 打滑读数不是有限数 —— 判据本身算崩了，不是动作有问题`);
    fail += 1;
  } else if (slip <= FLOOR) {
    console.log(`  ✓ 在噪声地板内`);
  } else {
    console.log(`  ⚠ 高于噪声地板 —— 可能真的在滑，但也可能是这条招式摆幅本来就大`);
  }
  console.log("");
}

console.log(fail === 0 ? "✅ 全部通过" : `❌ ${fail} 项不通过`);
process.exit(fail === 0 ? 0 : 1);
