/**
 * 校验 mecha-bike.glb（人形↔摩托双向变形）能不能直接接进游戏。
 *
 * 三个必须实测、猜错就是 90° 事故的量：
 *   1. 变形 GLB 里人形的**局部朝向**是否和 mecha.glb 一致 —— 一致才能直接把
 *      角色的 root.rotation 抄过去；不一致就要补一个偏移。
 *   2. 摩托车的**车身长轴**指向哪。它和人形朝向的夹角是**编排的一部分**
 *      （身体在折叠过程中会转），不是误差 —— 但必须知道是多少度，
 *      否则变完之后玩家会发现车头朝着侧面。
 *   3. 可见性区间是否覆盖每一帧。glTF 丢掉了 140 条 hide_* 曲线，运行时全靠帧表；
 *      表里只要有一帧没人可见，那一帧整个角色就凭空消失。
 *
 * 用法: node scripts/verify-transform.mjs
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, readFloats, buildRig, makePose, forwardKinematics } from "./lib/rig.mjs";
import { modelFacing } from "./lib/clips.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha-bike.glb");
const META = resolve(import.meta.dirname, "../public/models/mecha-bike.meta.json");
const REF = resolve(import.meta.dirname, "../public/models/mecha.glb");

const { json, bin } = readGlb(GLB);
const meta = JSON.parse(readFileSync(META, "utf8"));
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const indexOf = new Map(json.nodes.map((n, i) => [n.name, i]));
const deg = (r) => (r * 180) / Math.PI;
const fps = meta.fps;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 采样：57 条动画在时刻 t 的全部节点 TRS ── */
function sampleAll(t) {
  const out = new Map();
  for (const animation of json.animations) {
    for (const channel of animation.channels) {
      const path = channel.target.path;
      const sampler = animation.samplers[channel.sampler];
      const times = readFloats(json, bin, sampler.input);
      const values = readFloats(json, bin, sampler.output);
      let k = 0;
      while (k + 1 < times.length && times[k + 1] <= t + 1e-6) k += 1;
      const name = nameOf(channel.target.node);
      const entry = out.get(name) ?? {};
      if (path === "translation") entry.t = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
      else if (path === "rotation") entry.q = new THREE.Quaternion(values[k * 4], values[k * 4 + 1], values[k * 4 + 2], values[k * 4 + 3]);
      else if (path === "scale") entry.s = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
      out.set(name, entry);
    }
  }
  return out;
}

/* ── 1. 人形局部朝向 vs mecha.glb ── */
const rig = buildRig(json);
const sample24 = sampleAll(24 / fps);
const pose = makePose();
for (const [name, trs] of sample24) {
  if (!rig.byName.has(name)) continue;
  if (trs.q) pose.q.set(name, trs.q);
  if (trs.t) pose.t.set(name, trs.t);
}
const facing = modelFacing(forwardKinematics(rig, pose));

const refState = readGlb(REF);
const refRig = buildRig(refState.json);
const refFacing = modelFacing(forwardKinematics(refRig, makePose()));

console.log(`变形 GLB 第 24 帧 人形解剖学朝向 ${deg(facing).toFixed(1)}°`);
console.log(`mecha.glb rest 朝向          ${deg(refFacing).toFixed(1)}°`);
const drift = Math.atan2(Math.sin(facing - refFacing), Math.cos(facing - refFacing));
check(
  "人形局部朝向与 mecha.glb 一致（可直接沿用角色 yaw）",
  Math.abs(deg(drift)) < 12,
  `差 ${deg(drift).toFixed(1)}°`
);

/* ── 2. 摩托车长轴 ── */
// 世界矩阵：变形 GLB 的部件都是场景根下的独立节点，直接用采样的 TRS
function bboxOfGroup(sample, names) {
  const box = new THREE.Box3();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  for (const name of names) {
    const index = indexOf.get(name);
    const node = json.nodes[index];
    if (node?.mesh === undefined) continue;
    const trs = sample.get(name) ?? {};
    m.compose(
      trs.t ?? new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
      trs.q ?? new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
      trs.s ?? new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1])
    );
    for (const prim of json.meshes[node.mesh].primitives) {
      const a = json.accessors[prim.attributes.POSITION];
      // 8 个角点足够定长轴方向
      for (let c = 0; c < 8; c += 1) {
        v.set(c & 1 ? a.max[0] : a.min[0], c & 2 ? a.max[1] : a.min[1], c & 4 ? a.max[2] : a.min[2]);
        box.expandByPoint(v.applyMatrix4(m));
      }
    }
  }
  return box;
}

const sample112 = sampleAll(112 / fps);
const bikeBox = bboxOfGroup(sample112, meta.groups["Bike*"]);
const bikeSize = bikeBox.getSize(new THREE.Vector3());
const humanBox = bboxOfGroup(sample24, meta.groups["RedLive_*"]);
const humanSize = humanBox.getSize(new THREE.Vector3());

console.log("");
console.log(`人形 第 24 帧 包围盒 X=${humanSize.x.toFixed(3)} Y=${humanSize.y.toFixed(3)} Z=${humanSize.z.toFixed(3)}  底 ${humanBox.min.y.toFixed(3)}`);
console.log(`摩托 第 112 帧 包围盒 X=${bikeSize.x.toFixed(3)} Y=${bikeSize.y.toFixed(3)} Z=${bikeSize.z.toFixed(3)}  底 ${bikeBox.min.y.toFixed(3)}`);

// 长轴：水平面上更长的那个轴。人形 forward = +X（模型约定）
const bikeAlongX = bikeSize.x > bikeSize.z;
const bikeAxisDeg = bikeAlongX ? 0 : 90;
console.log(`摩托长轴沿 ${bikeAlongX ? "+X（= 人形正前方）" : "±Z（= 人形正侧方）"}` +
  `  长 ${Math.max(bikeSize.x, bikeSize.z).toFixed(3)}  宽 ${Math.min(bikeSize.x, bikeSize.z).toFixed(3)}`);
check(
  "摩托车长轴与人形朝向的关系已确定",
  true,
  `夹角 ${bikeAxisDeg}° —— 运行时要按这个值补偿，否则变完车头朝侧面`
);

/* ── 3. 可见性覆盖 ── */
const [start, end] = meta.frames;
const covered = new Array(end - start + 1).fill(false);
for (const intervals of Object.values(meta.visibility)) {
  for (const [a, b] of intervals) {
    for (let f = a; f <= b; f += 1) covered[f - start] = true;
  }
}
const blanks = [];
for (let i = 0; i < covered.length; i += 1) if (!covered[i]) blanks.push(start + i);
check(
  "每一帧至少有一组网格可见（没有空帧）",
  blanks.length === 0,
  blanks.length ? `空帧 ${blanks.slice(0, 8).join(",")}${blanks.length > 8 ? "…" : ""}` : `${covered.length} 帧全覆盖`
);

// 两个片段各自内部也要全覆盖
for (const [name, seg] of Object.entries(meta.segments)) {
  const [a, b] = seg.extract;
  let bad = 0;
  for (let f = a; f <= b; f += 1) if (!covered[f - start]) bad += 1;
  check(`片段 ${name}（${a}–${b}）内无空帧`, bad === 0, bad ? `${bad} 帧空白` : `${b - a + 1} 帧`);
}

/* ── 4. 拓扑交接帧两侧不能同时不可见 ── */
for (const [name, seg] of Object.entries(meta.segments)) {
  const [f0, f1] = seg.topologySwap;
  const visibleAt = (f) => Object.entries(meta.visibility)
    .filter(([, iv]) => iv.some(([a, b]) => f >= a && f <= b))
    .map(([g]) => g);
  const before = visibleAt(f0);
  const after = visibleAt(f1);
  check(
    `${name} 拓扑交接 ${f0}→${f1} 两侧都有网格`,
    before.length > 0 && after.length > 0,
    `${f0}: ${before.join("+") || "无"} → ${f1}: ${after.join("+") || "无"}`
  );
}

/* ── 5. 动画完整性 ── */
const animatedNodes = new Set();
for (const a of json.animations) for (const c of a.channels) animatedNodes.add(nameOf(c.target.node));
/* RedLive_* 是**蒙皮**网格，由 RedRig 骨架驱动，本来就不该有自己的 TRS 轨道。
 * 第一版判据把它们一起要求了，于是报出 14 个「缺轨道」的假阳性 ——
 * 判据写错比没判据更坏：它会让人去修一个不存在的问题。 */
const staticParts = Object.entries(meta.groups)
  .filter(([label]) => label !== "RedLive_*")
  .flatMap(([, names]) => names);
const missing = staticParts.filter((n) => !animatedNodes.has(n));
check(
  "静态部件（Morph/Bike/Detail）全部带 TRS 轨道",
  missing.length === 0,
  missing.length ? `缺 ${missing.length} 个：${missing.slice(0, 5).join(",")}` : `${staticParts.length} 个部件`
);
const skinnedDriven = meta.groups["RedLive_*"].filter((n) => {
  const node = json.nodes[indexOf.get(n)];
  return node && node.skin !== undefined;
});
check(
  "RedLive_* 由骨架驱动（不需要自己的轨道）",
  skinnedDriven.length === meta.groups["RedLive_*"].length,
  `${skinnedDriven.length}/${meta.groups["RedLive_*"].length} 个是蒙皮网格`
);

/* ── 6. 摩托车哪一头是车头 ──
 * 长轴只说明车身沿 Z，说不出车头朝 +Z 还是 −Z。
 *
 * 一开始拿 BikeHead 的位置当信号 —— 错的。那 14 个 Bike* 的名字表示
 * 「由哪个机甲部件变来」，不表示它变成了什么：实测 BikeHead 在 z=+0.42，
 * 而车把和整流罩都在 −Z 那头，说明机甲的头变成了**车尾**。
 * 靠名字猜功能是这次唯一一个把判据本身写错的地方。
 *
 * 可信的是几何：沿长轴切片，**最宽**的一片是车把、**最高**的一片是整流罩。
 * 这两个信号在 bike.glb 上验证过（都落在车头），这里要求它们互相一致。
 */
function sliceProfile(sample, names, count = 8) {
  const box = bboxOfGroup(sample, names);
  const center = box.getCenter(new THREE.Vector3());
  const wide = new Array(count).fill(0);
  const tall = new Array(count).fill(-Infinity);
  const step = (box.max.z - box.min.z) / count;
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  for (const name of names) {
    const node = json.nodes[indexOf.get(name)];
    if (node?.mesh === undefined) continue;
    const trs = sample.get(name) ?? {};
    m.compose(
      trs.t ?? new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
      trs.q ?? new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
      trs.s ?? new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1])
    );
    for (const prim of json.meshes[node.mesh].primitives) {
      const pos = readFloats(json, bin, prim.attributes.POSITION);
      for (let i = 0; i < pos.length; i += 3) {
        v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(m);
        const k = Math.min(count - 1, Math.max(0, Math.floor((v.z - box.min.z) / step)));
        wide[k] = Math.max(wide[k], Math.abs(v.x - center.x) * 2);
        tall[k] = Math.max(tall[k], v.y);
      }
    }
  }
  return { wide, tall, count };
}

const profile = sliceProfile(sample112, meta.groups["Bike*"]);
const widest = profile.wide.indexOf(Math.max(...profile.wide));
const tallest = profile.tall.indexOf(Math.max(...profile.tall));
const sideOf = (k) => (k >= profile.count / 2 ? 1 : -1);
console.log(`  最宽切片 #${widest}/${profile.count}（车把）→ ${sideOf(widest) > 0 ? "+Z" : "-Z"} 侧`);
console.log(`  最高切片 #${tallest}/${profile.count}（整流罩）→ ${sideOf(tallest) > 0 ? "+Z" : "-Z"} 侧`);
check(
  "车头方向两个几何信号一致",
  sideOf(widest) === sideOf(tallest),
  `都指向 ${sideOf(widest) > 0 ? "+Z" : "-Z"}`
);
const headZ = bboxOfGroup(sample112, ["BikeHead"]).getCenter(new THREE.Vector3()).z;
console.log(`  （BikeHead 中心 z=${headZ.toFixed(3)}，在 ${headZ * sideOf(widest) > 0 ? "车头" : "车尾"}侧 —— 名字不代表功能）`);
// 人形 forward = +X。R(UP,a)·车头向量 = +X ⟹ 车头在 −Z 时 a = −90°，在 +Z 时 a = +90°
const bikeYawFix = sideOf(widest) < 0 ? -90 : 90;
console.log(`  ⇒ 运行时补偿 ${bikeYawFix}°（src/transform.js 的 BIKE_YAW_OFFSET）`);
check(
  "补偿角与 transform.js 里写的一致",
  bikeYawFix === -90,
  `代码里是 -90°`
);

console.log("");
console.log(`动画 ${json.animations.length} 条（导出器按对象拆的，运行时需合并成一条 master）`);
console.log(`缩放建议：角色高 1.8m ÷ 人形高 ${humanSize.y.toFixed(3)} = ×${(1.8 / humanSize.y).toFixed(3)}` +
  `  → 摩托车长 ${(Math.max(bikeSize.x, bikeSize.z) * 1.8 / humanSize.y).toFixed(2)}m`);
console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 全部通过");
