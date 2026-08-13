/**
 * 量 Boss 动捕里两只手的关系 —— 给「双手抡锤」的武器挂载定参数。
 *
 * ── 为什么不能照抄 weapon.js 的单手方案 ──
 * 玩家的剑是**单手**握持：挂在 R_Hand 上、沿手骨 +Y 伸出去，左手在哪无所谓。
 * Boss 的三条动捕（下劈/横扫/冲锋）全是**真人双手抡大锤**拍的 —— 两只手
 * 一前一后都在柄上。按单手方案挂，锤柄只会经过��手，左手会悬空抓着空气，
 * 而这个破绽在「双手同时可见」的正面镜头里非常显眼。
 *
 * ── 所以柄的方向必须由两只手一起定 ──
 * 抡锤时柄就在两掌之间，那么「柄的方向」= R_Hand → L_Hand 这条线。
 * 这不是约定，是物理事实，和「脚趾在脚前方」同一类判据。
 * 本脚本量三件事：
 *   1. 两手间距（决定柄上两个握点的跨度，也是锤子该多长的下界）
 *   2. R_Hand → L_Hand 在 **R_Hand 局部空间**里的方向（挂载要用的常量）
 *   3. 这个方向在整段动画里稳不稳定 —— 不稳就说明双手不是同时握柄，
 *      那样「双手武器」这个前提本身不成立，得换单手方案
 *
 * 用法: node scripts/probe-boss-hands.mjs [glb路径]
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics, makePose } from "./lib/rig.mjs";

const rel = process.argv[2] ?? "../public/models/boss.glb";
const path = resolve(import.meta.dirname, rel);
const { json, bin } = readGlb(path);
const rig = buildRig(json, bin);

/* ── rest 姿态 ── */
const fk = forwardKinematics(rig, makePose());
console.log(`模型: ${rel}`);
for (const n of ["L_Hand", "R_Hand", "L_Forearm", "R_Forearm"]) {
  const w = fk.get(n);
  console.log(
    `  ${n.padEnd(10)} ${w ? `(${w.position.x.toFixed(4)}, ${w.position.y.toFixed(4)}, ${w.position.z.toFixed(4)})` : "缺失"}`
  );
}

const L = fk.get("L_Hand")?.position;
const R = fk.get("R_Hand")?.position;
if (!L || !R) {
  console.error("缺 L_Hand / R_Hand，无法量双手关系");
  process.exit(1);
}
console.log(`\nrest 双手间距: ${L.distanceTo(R).toFixed(4)} 模型单位`);

const restDir = new THREE.Vector3().subVectors(L, R).normalize();
const restLocal = restDir
  .clone()
  .applyQuaternion(fk.get("R_Hand").quaternion.clone().invert())
  .normalize();
console.log(
  `rest 时 R_Hand→L_Hand 在 R_Hand 局部: (${restLocal.toArray().map((v) => v.toFixed(3)).join(", ")})`
);

/* ── 动画期间 ──
   rest 只是绑定姿态，真正要用的是**抡锤时**的关系。逐 clip 采样。 */
const clips = json.animations ?? [];
if (!clips.length) {
  console.log("\n(GLB 里没有动画，只能给 rest 结论)");
  process.exit(0);
}

/* 采样要走 three.js 的 AnimationMixer 才准（要处理插值和各种 track 类型），
   而 node 里没 DOM —— 但 AnimationMixer 本身不依赖 DOM，可以直接用。
   需要一棵真的骨骼树：从 rig 重建。 */
function buildBoneTree() {
  const bones = new Map();
  for (const index of rig.order) {
    const entry = rig.byIndex.get(index);
    const b = new THREE.Bone();
    b.name = entry.name;
    b.position.copy(entry.restT);
    b.quaternion.copy(entry.restQ);
    b.scale.copy(entry.restS);
    bones.set(entry.name, b);
  }
  const roots = [];
  for (const index of rig.order) {
    const entry = rig.byIndex.get(index);
    const self = bones.get(entry.name);
    if (entry.parent === null) roots.push(self);
    else bones.get(rig.byIndex.get(entry.parent).name).add(self);
  }
  return { roots, bones };
}

const { roots, bones } = buildBoneTree();
const holder = new THREE.Object3D();
for (const r of roots) holder.add(r);

/** glTF 的动画数据 → three.js AnimationClip（只要 rotation/position，够用） */
function toThreeClip(anim) {
  const tracks = [];
  for (const ch of anim.channels) {
    const node = json.nodes[ch.target.node];
    if (!node?.name || !bones.has(node.name)) continue;
    const sampler = anim.samplers[ch.sampler];
    const times = readAccessorFloats(sampler.input);
    const values = readAccessorFloats(sampler.output);
    const p = ch.target.path;
    const Type =
      p === "rotation" ? THREE.QuaternionKeyframeTrack
      : p === "scale" || p === "translation" ? THREE.VectorKeyframeTrack
      : null;
    if (!Type) continue;
    const prop = p === "translation" ? "position" : p === "rotation" ? "quaternion" : "scale";
    tracks.push(new Type(`${node.name}.${prop}`, times, values));
  }
  return tracks.length ? new THREE.AnimationClip(anim.name ?? "clip", -1, tracks) : null;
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

console.log("\nclip            采样  两手间距(均/最小/最大)   R→L 在 R_Hand 局部(均)      方向抖动   锤头端");
const mixer = new THREE.AnimationMixer(holder);
const lh = bones.get("L_Hand");
const rh = bones.get("R_Hand");
const chest = bones.get("Spine02") ?? bones.get("Spine01");
const SAMPLES = 24;

for (const anim of clips) {
  const clip = toThreeClip(anim);
  if (!clip) continue;
  const action = mixer.clipAction(clip);
  mixer.stopAllAction();
  action.reset().play();

  const dists = [];
  const dirs = [];
  /* 锤头在柄的哪一端？**用「远离身体」判**。
     抡锤时双手握在柄的后段，锤头甩在外侧 —— 所以从胸口看过去，
     锤头那一端一定是**离胸口更远**的那一端。这是杠杆的物理事实，
     不依赖任何轴约定，和「脚趾在脚前方」同一类判据。
     两手连线的两个方向（R→L 和 L→R）各延伸一段，看哪边离胸口远。 */
  let outwardVotes = 0;   // 正 = L 那一侧朝外（锤头在左手外侧）
  for (let i = 0; i < SAMPLES; i += 1) {
    const t = (i / SAMPLES) * clip.duration;
    action.time = t;
    mixer.update(0);
    holder.updateWorldMatrix(true, true);
    const lp = lh.getWorldPosition(new THREE.Vector3());
    const rp = rh.getWorldPosition(new THREE.Vector3());
    dists.push(lp.distanceTo(rp));
    const d = new THREE.Vector3().subVectors(lp, rp).normalize();
    if (chest) {
      const cp = chest.getWorldPosition(new THREE.Vector3());
      const mid = lp.clone().add(rp).multiplyScalar(0.5);
      const probe = 0.5;    // 沿柄延伸半个模型单位再比距离
      const toL = mid.clone().addScaledVector(d, probe).distanceTo(cp);
      const toR = mid.clone().addScaledVector(d, -probe).distanceTo(cp);
      outwardVotes += toL > toR ? 1 : -1;
    }
    dirs.push(d.applyQuaternion(rh.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize());
  }

  const mean = dists.reduce((a, b) => a + b, 0) / dists.length;
  const avgDir = dirs
    .reduce((acc, d) => acc.add(d), new THREE.Vector3())
    .divideScalar(dirs.length);
  /* 抖动 = 各采样方向与平均方向的最大夹角。
     小 = 两手关系稳定（真的双手握同一根柄）；
     大 = 某些帧手分开了，双手武器的前提不成立。 */
  const unit = avgDir.clone().normalize();
  let maxAngle = 0;
  for (const d of dirs) {
    const ang = Math.acos(THREE.MathUtils.clamp(d.dot(unit), -1, 1));
    if (ang > maxAngle) maxAngle = ang;
  }

  /* 票数接近 0 = 两端离胸口差不多远 = 这条 clip 判不出锤头朝向
     （多半是双手贴在身前，柄近乎与视线垂直）。宁可报「不定」也不要
     给一个 51:49 的结论 —— 那正是之前几次"��信的错答案"的形状。 */
  const ratio = Math.abs(outwardVotes) / SAMPLES;
  const headEnd = !chest || ratio < 0.5 ? "不定" : outwardVotes > 0 ? "左手外侧" : "右手外侧";

  console.log(
    `${(anim.name ?? "?").padEnd(15)} ${String(SAMPLES).padStart(4)}` +
      `  ${mean.toFixed(4)} / ${Math.min(...dists).toFixed(4)} / ${Math.max(...dists).toFixed(4)}` +
      `   (${unit.toArray().map((v) => v.toFixed(3)).join(", ")})` +
      `   ${((maxAngle * 180) / Math.PI).toFixed(1)}°`.padStart(9) +
      `   ${headEnd}(${(ratio * 100).toFixed(0)}%)`
  );
}
