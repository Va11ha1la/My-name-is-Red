/**
 * 量一把武器 GLB：主轴是哪个方向、剑柄在哪一头、握点在哪、多长。
 *
 * ── 为什么必须量 ──
 * 图生 3D 出来的模型，朝向、尺度、原点全是随机的。要把它装到手骨上，需要
 * 三个量：**主轴**（刀刃朝哪）、**握点**（手抓在哪）、**长度**（缩放多少）。
 * 这三个全靠肉眼在运行时试，就是当初刀光拖尾那个「刀刃轴猜错就横着飞出去」
 * 的循环 —— 那次是按 \ 键循环六个轴慢慢试出来的。有网格数据就不该这么干。
 *
 * ── 怎么分辨哪一头是柄 ──
 * 沿主轴切成若干片，量每片的**横截面半径**（到主轴的平均距离）：
 *   剑尖那头会收细到接近 0（尖）
 *   剑柄那头是钝的，半径保持在一个有限值
 * 所以两端各取 8% 的片比一比，半径小的那头是**尖**，另一头是柄。
 * 这不是启发式猜测，是"剑有尖"这个几何事实。
 *
 * 顺带报告护手（横截面最宽的那一片）的位置 —— 握点应该在护手和柄尾之间。
 *
 * 用法: node scripts/measure-weapon.mjs public/models/weapon.glb
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";

const path = process.argv[2] ?? "public/models/weapon.glb";
const file = resolve(process.cwd(), path);

/* 直接解 GLB，不用 GLTFLoader —— node 里没有 DOM，而这里只要顶点位置。
 * 和 lib/rig.mjs 的 readGlb 同一套解析（chunk 头 + JSON + BIN）。 */
const buf = readFileSync(file);
if (buf.readUInt32LE(0) !== 0x46546c67) {
  console.error("不是 GLB 文件");
  process.exit(1);
}
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
const binStart = 20 + jsonLen + 8;
const bin = buf.subarray(binStart);

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
function readAccessor(index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const Ctor = COMPONENT[acc.componentType];
  const per = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return new Ctor(bin.buffer, bin.byteOffset + offset, acc.count * per);
}

/** 节点的世界矩阵（图生 3D 的模型常带一层非单位变换，不能忽略） */
function worldMatrixOf(nodeIndex, parents) {
  const m = new THREE.Matrix4();
  const chain = [];
  let i = nodeIndex;
  while (i !== undefined) {
    chain.unshift(i);
    i = parents.get(i);
  }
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
}

const parents = new Map();
json.nodes.forEach((node, i) => {
  for (const child of node.children ?? []) parents.set(child, i);
});

// 收集所有顶点到统一的世界空间
const points = [];
json.nodes.forEach((node, i) => {
  if (node.mesh === undefined) return;
  const world = worldMatrixOf(i, parents);
  for (const prim of json.meshes[node.mesh].primitives) {
    if (prim.attributes?.POSITION === undefined) continue;
    const pos = readAccessor(prim.attributes.POSITION);
    for (let v = 0; v < pos.length; v += 3) {
      points.push(new THREE.Vector3(pos[v], pos[v + 1], pos[v + 2]).applyMatrix4(world));
    }
  }
});

if (!points.length) {
  console.error("没找到任何顶点");
  process.exit(1);
}

const box = new THREE.Box3().setFromPoints(points);
const size = new THREE.Vector3();
box.getSize(size);
const center = new THREE.Vector3();
box.getCenter(center);

console.log(`${path}`);
console.log(`顶点 ${points.length} · 网格节点 ${json.nodes.filter((n) => n.mesh !== undefined).length}`);
console.log(`包围盒 ${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)}`);

/* 主轴取包围盒最长的那一维。
 * 没做 PCA：图生 3D 出来的剑基本是轴对齐的，而 PCA 在有大护手时反而会被
 * 横向的质量拉偏。包围盒最长维对"细长物体"是更稳的判据。 */
const dims = [
  ["X", size.x, new THREE.Vector3(1, 0, 0)],
  ["Y", size.y, new THREE.Vector3(0, 1, 0)],
  ["Z", size.z, new THREE.Vector3(0, 0, 1)],
].sort((a, b) => b[1] - a[1]);
const [axisName, length, axis] = dims[0];
const aspect = length / Math.max(1e-6, dims[1][1]);
console.log(`主轴 ${axisName}  长度 ${length.toFixed(3)}  细长比 ${aspect.toFixed(2)}`);
if (aspect < 2) {
  console.log("⚠ 细长比 < 2，这不像一把剑 —— 主轴判断可能不可靠");
}

// 沿主轴切片，量每片的横截面半径
const BINS = 24;
const lo = box.min.dot(axis);
const bins = Array.from({ length: BINS }, () => ({ n: 0, sum: 0, max: 0 }));
for (const p of points) {
  const t = (p.dot(axis) - lo) / Math.max(1e-9, length);
  const b = Math.min(BINS - 1, Math.max(0, Math.floor(t * BINS)));
  // 到主轴的距离：减掉沿轴分量
  const radial = p.clone().sub(center);
  radial.addScaledVector(axis, -radial.dot(axis));
  const r = radial.length();
  bins[b].n += 1;
  bins[b].sum += r;
  bins[b].max = Math.max(bins[b].max, r);
}
const meanR = bins.map((b) => (b.n ? b.sum / b.n : 0));
const avgOf = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

console.log("\n沿主轴的横截面（0 = 轴负端，1 = 轴正端）");
for (let i = 0; i < BINS; i += 1) {
  const t = ((i + 0.5) / BINS).toFixed(2);
  const bar = "█".repeat(Math.round((meanR[i] / Math.max(...meanR)) * 34));
  console.log(`  ${t}  ${meanR[i].toFixed(4).padStart(8)} ${bar}`);
}

/* ── 判据二：横截面的**各向异性** ──
 *
 * 判据一（"剑有尖，尖那头细"）在这把武器上**失败了**：它是斩刀式的斜切尖，
 * 不收细，两端粗细只差 13%。这不是判据写错，是它的前提（剑收细成针尖）
 * 对这种形状不成立 —— 所以要换一个对扁平剑身成立的判据。
 *
 * 剑身是**平板**：一个方向宽、垂直方向薄，长宽比可以到 8~10。
 * 剑柄是**杆**：两个方向差不多粗，长宽比接近 1。
 * 这个区别和有没有尖无关，对任何"平板刃 + 圆杆柄"的武器都成立。
 *
 * 两条判据独立，互相印证才算定论（护手位置是第三条：护手在刃和柄之间，
 * 而柄比刃短，所以护手偏向柄那一端）。 */
const other = dims.slice(1).map((d) => d[2]);
const aniso = bins.map(() => 0);
{
  const spread = bins.map(() => [Infinity, -Infinity, Infinity, -Infinity]);
  for (const p of points) {
    const t = (p.dot(axis) - lo) / Math.max(1e-9, length);
    const b = Math.min(BINS - 1, Math.max(0, Math.floor(t * BINS)));
    const a = p.dot(other[0]);
    const c = p.dot(other[1]);
    const s = spread[b];
    s[0] = Math.min(s[0], a); s[1] = Math.max(s[1], a);
    s[2] = Math.min(s[2], c); s[3] = Math.max(s[3], c);
  }
  for (let i = 0; i < BINS; i += 1) {
    const w = spread[i][1] - spread[i][0];
    const h = spread[i][3] - spread[i][2];
    if (!Number.isFinite(w) || !Number.isFinite(h) || Math.min(w, h) < 1e-9) continue;
    aniso[i] = Math.max(w, h) / Math.min(w, h);
  }
}
console.log("\n横截面各向异性（1 = 圆杆 → 剑柄；越大越扁 → 剑身）");
for (let i = 0; i < BINS; i += 1) {
  const t = ((i + 0.5) / BINS).toFixed(2);
  const bar = "▓".repeat(Math.min(34, Math.round(aniso[i] * 3)));
  console.log(`  ${t}  ${aniso[i].toFixed(2).padStart(6)} ${bar}`);
}
const negAniso = avgOf(aniso.slice(0, Math.max(1, Math.round(BINS * 0.2))));
const posAniso = avgOf(aniso.slice(BINS - Math.max(1, Math.round(BINS * 0.2))));
const gripAtNegative = negAniso < posAniso;
console.log(
  `两端各向异性：轴负端 ${negAniso.toFixed(2)} · 轴正端 ${posAniso.toFixed(2)}` +
    ` → 剑柄在 **${axisName} ${gripAtNegative ? "负" : "正"}** 端`
);

/* 哪一头是尖：两端各取 ~8%（2 片）比平均半径，小的那头是尖。 */
const headSpan = Math.max(1, Math.round(BINS * 0.08));
const avg = avgOf;
const negEnd = avg(meanR.slice(0, headSpan));
const posEnd = avg(meanR.slice(BINS - headSpan));
const tipAtPositive = posEnd < negEnd;
const ratio = Math.max(negEnd, posEnd) / Math.max(1e-9, Math.min(negEnd, posEnd));
console.log(
  `\n两端横截面：轴负端 ${negEnd.toFixed(4)} · 轴正端 ${posEnd.toFixed(4)}（比 ${ratio.toFixed(2)}）`
);
console.log(`→ 剑尖在 **${axisName} ${tipAtPositive ? "正" : "负"}** 端，剑柄在另一头`);
if (ratio < 1.25) {
  console.log("⚠ 两端粗细差不到 25%，分不出尖和柄 —— 这条判据在这把武器上不成立，需要人工指定");
}

// 护手：横截面最宽的一片
let guard = 0;
for (let i = 1; i < BINS; i += 1) if (meanR[i] > meanR[guard]) guard = i;
const guardT = (guard + 0.5) / BINS;
console.log(`护手（最宽片）在主轴 ${(guardT * 100).toFixed(0)}% 处，半径 ${meanR[guard].toFixed(4)}`);

/* ══════════════════════════════════════════════════════════════════
 * 剑柄在哪一端：**几何判据在这类武器上不成立，别用它下结论**
 *
 * 上面三条判据（尖端收细 / 柄是圆杆 / 护手偏柄）我都实现了，也都拿真资产
 * 验过两次 —— **两次都指错了方向**，而第二次脚本还打了"2 条可信判据一致 ✓"，
 * 一个自信的错答案比没答案坏得多。原因不是实现有 bug，是前提不成立：
 *
 *   「尖更细」——  这是斩刀，刃在尖端最宽、柄是细杆，粗细关系整个反的
 *   「刃是薄板」— 重建出来的剑身 0.30×0.18，比值 1.68，根本不算薄板；
 *                 反倒是柄那头的护弓向侧面张开，各向异性更高
 *   「护手最宽」— 平均半径最宽的那片落在剑身中段，不是护手
 *
 * 所以这三条只当**提示**打印，不给结论。真正可靠的是一条**管线事实**：
 *
 *   图生 3D 的输入是正侧平视图时，图里朝上的一端就是模型的 +Y。
 *
 * 这条不靠武器长什么样，只靠"我们怎么拍那张输入图"，而输入图是我们自己
 * 生成的、朝向由提示词规定（剑尖朝下、剑柄朝上）。渲一眼确认一次即可。
 * ══════════════════════════════════════════════════════════════════ */
console.log("\n── 剑柄在哪一端 ──");
console.log("  几何提示（**不可作为结论**，实测两次都反）：");
console.log(`    尖端收细 → 柄在 ${axisName} ${tipAtPositive ? "负" : "正"} 端（两端比 ${ratio.toFixed(2)}）`);
console.log(`    柄是圆杆 → 柄在 ${axisName} ${gripAtNegative ? "负" : "正"} 端（${negAniso.toFixed(2)} vs ${posAniso.toFixed(2)}）`);
console.log(`    护手偏柄 → 柄在 ${axisName} ${guardT < 0.5 ? "负" : "正"} 端（最宽片在 ${(guardT * 100).toFixed(0)}%）`);

const gripArg = process.argv.find((a) => a.startsWith("--grip="));
const gripSign = gripArg ? (gripArg.endsWith("-") ? -1 : 1) : null;
if (gripSign === null) {
  console.log(
    "\n没有指定 --grip=+ / --grip=- ：请先渲一眼\n" +
      `  http://127.0.0.1:8173/weapon-preview.html?src=/models/${path.split("/").pop()}&yaw=1.5708&axes=1\n` +
      `  看剑柄在 ${axisName}（绿轴）的哪一端，再加 --grip=+ 或 --grip=- 重跑，脚本会写出 meta。`
  );
  process.exit(0);
}

/* 握点：从柄尾往剑尖方向进 10% 长度。
 * gripSign=+1 表示柄在轴正端，那么握点在主轴的 90% 处。 */
const gripT = gripSign > 0 ? 0.9 : 0.1;
const gripAlong = lo + gripT * length;
const grip = center.clone();
grip.addScaledVector(axis, gripAlong - center.dot(axis));
const meta = {
  axis: axisName,
  // 剑尖在柄的对面
  toTip: gripSign > 0 ? -1 : 1,
  length: Number(length.toFixed(4)),
  grip: [Number(grip.x.toFixed(4)), Number(grip.y.toFixed(4)), Number(grip.z.toFixed(4))],
  note: `柄在 ${axisName} ${gripSign > 0 ? "正" : "负"} 端（人工确认，几何判据在这把武器上不可靠）`,
};
const out = resolve(process.cwd(), "public/models/weapon.meta.json");
writeFileSync(out, `${JSON.stringify(meta, null, 2)}
`);
console.log(`
柄在 ${axisName} ${gripSign > 0 ? "正" : "负"} 端（人工指定）`);
console.log(`握点 = 主轴 ${(gripT * 100).toFixed(0)}% → (${meta.grip.join(", ")})`);
console.log(`✓ 已写出 ${out}`);
console.log(JSON.stringify(meta, null, 2));
