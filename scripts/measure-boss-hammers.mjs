/**
 * 量八把 Boss 巨锤：主轴是哪个方向、锤头在哪一端、柄有多长。
 * 产出 public/models/bosses/boss-weapons.json，运行时（src/bossweapon.js）读它。
 *
 * ── 为什么不复用 measure-weapon.mjs ──
 * 那个脚本的判据是「**剑尖会收细到接近 0**，另一头是钝的」。
 * 锤子没有尖 —— 两头都是钝的，一头是巨大的锤头、一头是柄尾（有的还带配重球）。
 * 拿"半径小的那头是尖"去判锤子，等于问一个前提不成立的问题。
 * arsenal.js 的文件头记着上一把武器就是这么判错两次的，而且脚本还
 * 自信地打了"2 条判据一致 ✓" —— 判据实现没错，是前提不成立。
 *
 * ── 锤子的判据：质量堆在锤头那一端 ──
 * 这是"锤"的定义，不是启发式：一根细杆 + 一端的重块。所以：
 *
 *   判据 A（横截面）：沿主轴切片，锤头那一侧的**最大横截面半径**
 *                     远大于柄那一侧。
 *   判据 B（质心）：顶点质心沿主轴**偏向锤头**。细杆顶点少、
 *                   锤头顶点密，质心一定被拉过去。
 *
 * 两条独立（一条看极值、一条看分布）。**必须一致才输出结论** ——
 * 不一致就报"判不出"并让这把锤退出，而不是挑一个信。
 * 上一轮 Boss 朝向就是两条判据打架时我硬挑了一条，结果全反了。
 *
 * 用法:
 *   node scripts/measure-boss-hammers.mjs            # 量 tools/ 下的原始件并写 json
 *   node scripts/measure-boss-hammers.mjs --dry      # 只打印不写
 *   node scripts/measure-boss-hammers.mjs --deployed # 量 public/ 下实际发货的减面件
 *
 * ⚠️ **减面之后必须用 --deployed 再量一次。**
 * json 是给运行时用的，运行时加载的是 public/ 下减完面的那一份。
 * 拿原始件的测量结果去驱动减面件，等于假设「减面不改变质心和截面比」——
 * 那是个没验过的前提。DECIMATE 会按曲率取舍顶点，锤头（曲面多）掉的
 * 顶点比柄（直杆）多，质心完全可能被拉回去。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import * as THREE from "three";

const DEPLOYED = process.argv.includes("--deployed");
/* 量哪一份。默认量原始件（管线中途用），--deployed 量真正发货的减面件。
   两者的文件名规则不同：原始是 <scene>-raw.glb，发货是 hammer-<scene>.glb。 */
const SRC_DIR = resolve(
  import.meta.dirname,
  DEPLOYED ? "../public/models/bosses" : "../tools/mocap/bossweapons"
);
const nameOf = (scene) => (DEPLOYED ? `hammer-${scene}.glb` : `${scene}-raw.glb`);
const OUT = resolve(import.meta.dirname, "../public/models/bosses/boss-weapons.json");
const DRY = process.argv.includes("--dry");

const SCENES = ["altar", "arena", "belfry", "torii", "bridge", "garden", "snowfield", "bones"];

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`不是 GLB: ${path}`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const bin = buf.subarray(20 + jsonLen + 8);
  return { json, bin };
}

/** 把 GLB 里所有网格顶点变换到场景空间，返回一个扁平的 Float64Array */
function collectPoints(json, bin) {
  const parents = new Map();
  json.nodes?.forEach((node, i) => {
    for (const c of node.children ?? []) parents.set(c, i);
  });

  const worldOf = (index) => {
    const chain = [];
    let i = index;
    while (i !== undefined) {
      chain.unshift(i);
      i = parents.get(i);
    }
    const m = new THREE.Matrix4();
    for (const n of chain) {
      const node = json.nodes[n];
      const local = new THREE.Matrix4();
      if (node.matrix) local.fromArray(node.matrix);
      else {
        local.compose(
          new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
          new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
          new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1])
        );
      }
      m.multiply(local);
    }
    return m;
  };

  const readAcc = (index) => {
    const acc = json.accessors[index];
    const view = json.bufferViews[acc.bufferView];
    const Ctor = COMPONENT[acc.componentType];
    const per = PER[acc.type];
    const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    return new Ctor(bin.buffer, bin.byteOffset + offset, acc.count * per);
  };

  const out = [];
  const v = new THREE.Vector3();
  json.nodes?.forEach((node, index) => {
    if (node.mesh === undefined) return;
    const m = worldOf(index);
    for (const prim of json.meshes[node.mesh].primitives ?? []) {
      if (prim.attributes?.POSITION === undefined) continue;
      const pos = readAcc(prim.attributes.POSITION);
      for (let i = 0; i < pos.length; i += 3) {
        v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(m);
        out.push(v.x, v.y, v.z);
      }
    }
  });
  return Float64Array.from(out);
}

/** 主轴 = 包围盒最长的那个轴。锤子是细长物，这一步不会有歧义 */
function mainAxis(pts) {
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3) {
    for (let c = 0; c < 3; c += 1) {
      const x = pts[i + c];
      if (x < lo[c]) lo[c] = x;
      if (x > hi[c]) hi[c] = x;
    }
  }
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const k = size.indexOf(Math.max(...size));
  return { axis: "XYZ"[k], k, lo, hi, size };
}

const results = {};
let bad = 0;

console.log("锤子        主轴  长度    截面比(头/尾)  质心偏移  判据A   判据B   结论");

for (const scene of SCENES) {
  const path = resolve(SRC_DIR, nameOf(scene));
  if (!existsSync(path)) {
    console.log(`${scene.padEnd(11)} 缺文件，跳过`);
    continue;
  }
  const { json, bin } = readGlb(path);
  const pts = collectPoints(json, bin);
  if (!pts.length) {
    console.log(`${scene.padEnd(11)} 没有顶点`);
    bad += 1;
    continue;
  }

  const { axis, k, lo, hi, size } = mainAxis(pts);
  const length = size[k];
  const a = lo[k];
  const b = hi[k];
  // 另外两个轴，用来算横截面半径
  const o1 = (k + 1) % 3;
  const o2 = (k + 2) % 3;
  // 横截面圆心用整体中位，避免柄不在几何中心时偏一边
  let c1 = 0;
  let c2 = 0;
  let n = 0;
  for (let i = 0; i < pts.length; i += 3) {
    c1 += pts[i + o1];
    c2 += pts[i + o2];
    n += 1;
  }
  c1 /= n;
  c2 /= n;

  /* ── 判据 A：两端各取 25% 的切片，比最大横截面半径 ──
     取 25% 而不是 8%（measure-weapon.mjs 用的值）：锤头通常占全长的
     1/4~1/3，取太薄会只切到锤头的顶面，读到的半径偏小。 */
  const BAND = 0.25;
  let rHi = 0;
  let rLo = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const t = (pts[i + k] - a) / Math.max(1e-9, length);
    const r = Math.hypot(pts[i + o1] - c1, pts[i + o2] - c2);
    if (t >= 1 - BAND && r > rHi) rHi = r;
    if (t <= BAND && r > rLo) rLo = r;
  }
  // headEnd = +1 表示锤头在主轴正端
  const aHead = rHi >= rLo ? 1 : -1;
  const rRatio = Math.max(rHi, rLo) / Math.max(1e-9, Math.min(rHi, rLo));

  /* ── 判据 B：顶点质心沿主轴的偏移 ──
     0.5 = 正中；> 0.5 说明顶点堆在正端。 */
  let sum = 0;
  for (let i = 0; i < pts.length; i += 3) sum += (pts[i + k] - a) / Math.max(1e-9, length);
  const centroid = sum / n;
  const bHead = centroid >= 0.5 ? 1 : -1;

  /* 两条都要有**足够的裕度**才算数：
       截面比 < 1.25 = 两头一样粗，这不像锤子（可能建模失败或主轴认错）
       质心偏移在 0.5 ± 0.03 内 = 分布对称，同样判不出 */
  const aStrong = rRatio >= 1.25;
  const bStrong = Math.abs(centroid - 0.5) >= 0.03;
  const agree = aHead === bHead;
  const ok = aStrong && bStrong && agree;

  const verdict = !agree
    ? "❌ 两条判据打架"
    : !aStrong
    ? "❌ 两头一样粗"
    : !bStrong
    ? "❌ 质心太居中"
    : `✅ 锤头在 ${axis}${aHead > 0 ? "+" : "-"}`;

  if (!ok) bad += 1;
  else results[scene] = { axis, headEnd: aHead, length: Number(length.toFixed(4)) };

  console.log(
    `${scene.padEnd(11)} ${axis}    ${length.toFixed(3).padStart(6)}` +
      `  ${rRatio.toFixed(2).padStart(6)}(${aHead > 0 ? "正" : "负"})` +
      `   ${centroid.toFixed(3)}` +
      `    ${aStrong ? "强" : "弱"}     ${bStrong ? "强" : "弱"}    ${verdict}`
  );
}

console.log("");
if (bad) {
  console.log(`❌ ${bad} 把判不出，它们不会写进 json（运行时会跳过挂载，不会挂歪）`);
} else {
  console.log("✅ 八把全部判定明确");
}

if (!DRY) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`写出 ${OUT}（${Object.keys(results).length} 把）`);
}
