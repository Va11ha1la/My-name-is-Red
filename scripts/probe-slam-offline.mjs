/**
 * 离线全帧率分析下砸动作，回答两个问题：
 *   1. 锤头该在两手连线的哪一端？
 *   2. 光靠两手连线，下砸够不够"垂直往下"？（决定要不要速度跟随）
 *
 * ── 为什么离线 ──
 * 无头浏览器实测只有 ~2fps，一次下砸（约 2.5s）只采到十来帧，
 * 而冲击是 0.34s 的瞬间 —— 关键帧经常整段漏掉。
 * 动画数据在 GLB 里，直接采样能拿到全帧率，没有这个问题。
 *
 * ── 判据：锤头是杠杆的远端，竖直行程最大 ──
 * 抡锤时锤头画的弧最大（它离支点最远），所以：
 *   · 举锤到顶时它最高
 *   · 砸到地面时它最低
 *   · 整段的**竖直行程**（max − min）比另一端大得多
 * 这三条是同一个物理事实的三种说法，互为佐证。
 * 单看某一帧谁高谁低是不够的（差值可能只有几十厘米，落在噪声里），
 * 看整段行程差别就大得多。
 *
 * 用法: node scripts/probe-slam-offline.mjs [clip名]
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, buildRig } from "./lib/rig.mjs";

const CLIP = process.argv[2] ?? "b_slam";
const GLB = resolve(import.meta.dirname, "../public/models/boss.glb");

/* 这两个必须和 src/bossweapon.js 保持一致 —— 判据要评价的就是那套摆放。
   改了那边记得改这里，否则这个脚本会在评价一个不存在的实现。 */
const GRIP_ANCHOR = 0.62;   // 右手钉在从柄尾数 (1-0.62)=38% 处
const HEAD_OUT = 1 - GRIP_ANCHOR;   // 锤头在左手外侧 0.38 个柄长

const { json, bin } = readGlb(GLB);
const rig = buildRig(json, bin);

/* 建一棵真的骨骼树，让 AnimationMixer 驱动 —— 和 probe-boss-hands.mjs 同一套。
   自己插值容易在四元数上出错，用 three 自己的求值器最稳。 */
function buildBoneTree() {
  const bones = new Map();
  for (const index of rig.order) {
    const e = rig.byIndex.get(index);
    const b = new THREE.Bone();
    b.name = e.name;
    b.position.copy(e.restT);
    b.quaternion.copy(e.restQ);
    b.scale.copy(e.restS);
    bones.set(e.name, b);
  }
  const roots = [];
  for (const index of rig.order) {
    const e = rig.byIndex.get(index);
    const self = bones.get(e.name);
    if (e.parent === null) roots.push(self);
    else bones.get(rig.byIndex.get(e.parent).name).add(self);
  }
  return { roots, bones };
}

const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function readAccessorFloats(index) {
  const a = json.accessors[index];
  const view = json.bufferViews[a.bufferView];
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const comps = TYPE_COUNT[a.type];
  const out = new Float32Array(a.count * comps);
  const stride = view.byteStride ?? 0;
  for (let i = 0; i < a.count; i += 1) {
    const base = stride ? start + i * stride : start + i * comps * 4;
    for (let c = 0; c < comps; c += 1) out[i * comps + c] = bin.readFloatLE(base + c * 4);
  }
  return out;
}

const { roots, bones } = buildBoneTree();
const holder = new THREE.Object3D();
for (const r of roots) holder.add(r);

const anim = (json.animations ?? []).find((a) => a.name === CLIP);
if (!anim) {
  console.error(`GLB 里没有 clip「${CLIP}」。有的是：${(json.animations ?? []).map((a) => a.name).join(", ")}`);
  process.exit(1);
}

const tracks = [];
for (const ch of anim.channels) {
  const node = json.nodes[ch.target.node];
  if (!node?.name || !bones.has(node.name)) continue;
  const sampler = anim.samplers[ch.sampler];
  const times = readAccessorFloats(sampler.input);
  const values = readAccessorFloats(sampler.output);
  const p = ch.target.path;
  const Type = p === "rotation" ? THREE.QuaternionKeyframeTrack
    : (p === "scale" || p === "translation") ? THREE.VectorKeyframeTrack : null;
  if (!Type) continue;
  const prop = p === "translation" ? "position" : p === "rotation" ? "quaternion" : "scale";
  tracks.push(new Type(`${node.name}.${prop}`, times, values));
}
const clip = new THREE.AnimationClip(CLIP, -1, tracks);

const mixer = new THREE.AnimationMixer(holder);
const action = mixer.clipAction(clip);
action.reset();
action.setEffectiveWeight(1).play();

const lh = bones.get("L_Hand");
const rh = bones.get("R_Hand");

/* modelScale：模型单位 → 世界米。boss.js 按包围盒缩放，这里没有网格，
   用祭主实测值（原始高 0.998 → 4.7m）。只影响绝对数值，不影响哪端更低的结论。 */
const MODEL_SCALE = 4.7 / 0.998;
const LENGTH = 5.40;   // 祭主的锤长（运行时实测值）

const N = 120;   // 全帧率采样
const rows = [];
const a = new THREE.Vector3();
const b = new THREE.Vector3();
for (let i = 0; i < N; i += 1) {
  const t = (i / (N - 1)) * clip.duration;
  action.time = t;
  mixer.update(0);
  holder.updateWorldMatrix(true, true);
  lh.getWorldPosition(a);
  rh.getWorldPosition(b);
  const L = a.clone().multiplyScalar(MODEL_SCALE);
  const R = b.clone().multiplyScalar(MODEL_SCALE);
  const dir = new THREE.Vector3().subVectors(R, L);
  if (dir.length() < 1e-6) continue;
  dir.normalize();

  /* 两个候选锤头位置。**用"左端/右端"命名，不用"当前/翻转"** ——
     后者会随实现变化而含义翻转，读脚本的人分不清哪个是哪个
     （我就是这么把自己绕进去的）。这两个名字永远指同一件事。 */
  rows.push({
    t,
    L, R, dirY: dir.y,
    headRight: R.clone().addScaledVector(dir, HEAD_OUT * LENGTH),
    headLeft: L.clone().addScaledVector(dir, -HEAD_OUT * LENGTH),
  });
}

const ys = (f) => rows.map(f);
const range = (xs) => Math.max(...xs) - Math.min(...xs);

const rightY = ys((r) => r.headRight.y);
const leftY = ys((r) => r.headLeft.y);
const handY = ys((r) => (r.L.y + r.R.y) / 2);

console.log(`clip「${CLIP}」 ${clip.duration.toFixed(2)}s · 采样 ${rows.length} 帧 · 锤长 ${LENGTH}m\n`);
console.log("                 最低      最高     竖直行程");
console.log(`两手中点     ${Math.min(...handY).toFixed(2).padStart(8)}  ${Math.max(...handY).toFixed(2).padStart(8)}  ${range(handY).toFixed(2).padStart(8)}`);
console.log(`锤头在右手端 ${Math.min(...rightY).toFixed(2).padStart(8)}  ${Math.max(...rightY).toFixed(2).padStart(8)}  ${range(rightY).toFixed(2).padStart(8)}`);
console.log(`锤头在左手端 ${Math.min(...leftY).toFixed(2).padStart(8)}  ${Math.max(...leftY).toFixed(2).padStart(8)}  ${range(leftY).toFixed(2).padStart(8)}`);

/* 判据一：锤头是杠杆远端，竖直行程必须比另一端大 */
const rRight = range(rightY);
const rLeft = range(leftY);
console.log("");
console.log(
  rLeft > rRight * 1.15
    ? `→ 锤头应在**左手**外侧 —— 左端竖直行程 ${rLeft.toFixed(2)}m 比右端 ${rRight.toFixed(2)}m 大 ${((rLeft / rRight - 1) * 100).toFixed(0)}%`
    : rRight > rLeft * 1.15
    ? `→ 锤头应在**右手**外侧 —— 右端行程 ${rRight.toFixed(2)}m 大 ${((rRight / rLeft - 1) * 100).toFixed(0)}%`
    : `⚠ 两端行程接近（${rRight.toFixed(2)} vs ${rLeft.toFixed(2)}），这条判不出`
);

/* 判据二：砸到最低点时，锤头应当明显低于两手（锤头砸地，手在上面） */
const lowest = rows.reduce((m, r) => ((r.L.y + r.R.y) < (m.L.y + m.R.y) ? r : m), rows[0]);
const handAtLow = (lowest.L.y + lowest.R.y) / 2;
console.log("");
console.log(`最低点那一帧（t=${lowest.t.toFixed(2)}s）：两手 ${handAtLow.toFixed(2)}m`);
console.log(`  锤头在右手端 ${lowest.headRight.y.toFixed(2)}m（比手${lowest.headRight.y < handAtLow ? "低" : "高"} ${Math.abs(lowest.headRight.y - handAtLow).toFixed(2)}m）`);
console.log(`  锤头在左手端 ${lowest.headLeft.y.toFixed(2)}m（比手${lowest.headLeft.y < handAtLow ? "低" : "高"} ${Math.abs(lowest.headLeft.y - handAtLow).toFixed(2)}m）`);

/* 判据三：光靠两手连线，下砸够不够垂直？
   这条决定要不要保留"速度跟随"那个补丁。 */
console.log("");
const dirYAtLow = lowest.dirY;
const steep = rows.filter((r) => Math.abs(r.dirY) > 0.5).length;
console.log(`两手连线在最低点的竖直分量 ${dirYAtLow.toFixed(2)}`);
console.log(`整段里连线竖直分量 |y|>0.5 的帧占 ${((steep / rows.length) * 100).toFixed(0)}%`);
console.log(
  Math.abs(dirYAtLow) > 0.5
    ? "→ 连线本身在冲击点就够陡，**不需要速度跟随**（那个补丁可以整个删掉）"
    : "→ 连线在冲击点接近水平，光靠连线做不出垂直下砸"
);
