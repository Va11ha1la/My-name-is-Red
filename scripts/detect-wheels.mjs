/**
 * 从 mecha-bike.glb 里认出哪几块是轮子，写成 mecha-bike.wheels.json 给运行时用。
 *
 * 为什么要认：摩托车是一整块 Tripo 网格被切成 14 份的，轮子没有单独的对象，
 * 也没法靠名字判断 —— 那 14 个 Bike* 的名字表示「由哪个机甲部件变来」，
 * 实测 BikeHead 是**车尾**。所以只能靠几何。
 *
 * 判据（三条同时成立）：
 *   1. 侧向（车宽方向）很薄 —— 轮子是片状的
 *   2. 另两个方向的尺寸接近 —— 轮子是圆的
 *   3. 顶点到中心的距离集中在一个半径附近 —— 圆盘/圆环，而不是方块
 *
 * 第 3 条是关键：光看包围盒的话，正方形挡板和轮子长得一样。
 *
 * 用法: node scripts/detect-wheels.mjs [--write]
 */

import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, readFloats } from "./lib/rig.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha-bike.glb");
const META = resolve(import.meta.dirname, "../public/models/mecha-bike.meta.json");
const OUT = resolve(import.meta.dirname, "../public/models/mecha-bike.wheels.json");
const WRITE = process.argv.includes("--write");

const { json, bin } = readGlb(GLB);
const meta = JSON.parse(readFileSync(META, "utf8"));
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const indexOf = new Map(json.nodes.map((n, i) => [n.name, i]));
const BIKE_FRAME = 112;   // 完整摩托车姿势

/* 采样第 112 帧的所有节点 TRS */
const sample = new Map();
for (const animation of json.animations) {
  for (const channel of animation.channels) {
    const sampler = animation.samplers[channel.sampler];
    const times = readFloats(json, bin, sampler.input);
    const values = readFloats(json, bin, sampler.output);
    let k = 0;
    const t = BIKE_FRAME / meta.fps;
    while (k + 1 < times.length && times[k + 1] <= t + 1e-6) k += 1;
    const name = nameOf(channel.target.node);
    const entry = sample.get(name) ?? {};
    if (channel.target.path === "translation") entry.t = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
    else if (channel.target.path === "rotation") entry.q = new THREE.Quaternion(values[k * 4], values[k * 4 + 1], values[k * 4 + 2], values[k * 4 + 3]);
    else if (channel.target.path === "scale") entry.s = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
    sample.set(name, entry);
  }
}

function worldMatrix(name) {
  const node = json.nodes[indexOf.get(name)];
  const trs = sample.get(name) ?? {};
  return new THREE.Matrix4().compose(
    trs.t ?? new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
    trs.q ?? new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
    trs.s ?? new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1])
  );
}

/** 一块网格在第 112 帧的顶点（模型空间） */
function verticesOf(name) {
  const node = json.nodes[indexOf.get(name)];
  if (node?.mesh === undefined) return [];
  const m = worldMatrix(name);
  const out = [];
  const v = new THREE.Vector3();
  for (const prim of json.meshes[node.mesh].primitives) {
    const pos = readFloats(json, bin, prim.attributes.POSITION);
    for (let i = 0; i < pos.length; i += 3) {
      out.push(v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(m).clone());
    }
  }
  return out;
}

const parts = [];
for (const name of meta.groups["Bike*"]) {
  const verts = verticesOf(name);
  if (!verts.length) continue;
  const box = new THREE.Box3().setFromPoints(verts);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  /* 圆度：车宽方向是 X（车身长轴沿 Z，verify-transform 实测过）。
   * 把顶点投到 YZ 平面，量到中心的距离分布。轮子的顶点集中在 r≈R 附近，
   * 方块的分布是从 0 铺到 R。用「距离的标准差 / 平均距离」当指标：
   * 圆环 ≈ 0.1 以下，实心方块 ≈ 0.3 以上。 */
  let sum = 0;
  const radii = [];
  for (const p of verts) {
    const r = Math.hypot(p.y - center.y, p.z - center.z);
    radii.push(r);
    sum += r;
  }
  const mean = sum / radii.length;
  let variance = 0;
  for (const r of radii) variance += (r - mean) ** 2;
  const spread = Math.sqrt(variance / radii.length) / (mean || 1);
  const radius = Math.max(size.y, size.z) / 2;
  const thin = size.x / Math.max(size.y, size.z);
  const round = Math.min(size.y, size.z) / Math.max(size.y, size.z);

  parts.push({ name, size, center, radius, thin, round, spread, count: verts.length });
}

parts.sort((a, b) => a.center.z - b.center.z);
console.log("14 块 Bike* 在第 112 帧的几何（车身长轴沿 Z，车头在 −Z）：");
console.log("  名称                 z中心    尺寸(X宽×Y高×Z长)        薄度   圆度   半径散布");
for (const p of parts) {
  console.log(
    `  ${p.name.padEnd(19)} ${p.center.z.toFixed(3).padStart(7)}  ` +
      `${p.size.x.toFixed(3)}×${p.size.y.toFixed(3)}×${p.size.z.toFixed(3)}  ` +
      `${p.thin.toFixed(3).padStart(6)} ${p.round.toFixed(3).padStart(6)} ${p.spread.toFixed(3).padStart(8)}`
  );
}

/* 判据：薄（<0.5）+ 圆（>0.8）+ 半径集中（<0.22） */
const wheels = parts.filter((p) => p.thin < 0.5 && p.round > 0.8 && p.spread < 0.22);
console.log(`\n判为轮子的 ${wheels.length} 块：${wheels.map((w) => w.name).join(", ") || "（无）"}`);

/* 按 z 分成前后两组。车头在 −Z，所以 z 小的是前轮 */
const front = wheels.filter((w) => w.center.z < 0);
const rear = wheels.filter((w) => w.center.z >= 0);
console.log(`  前轮 ${front.length} 块：${front.map((w) => w.name).join(", ")}`);
console.log(`  后轮 ${rear.length} 块：${rear.map((w) => w.name).join(", ")}`);

function axle(group) {
  if (!group.length) return null;
  const c = new THREE.Vector3();
  let radius = 0;
  for (const w of group) {
    c.add(w.center);
    radius = Math.max(radius, w.radius);
  }
  c.multiplyScalar(1 / group.length);
  return { center: [c.x, c.y, c.z], radius, parts: group.map((w) => w.name) };
}

const spec = {
  source: "mecha-bike.glb",
  frame: BIKE_FRAME,
  note: "轮轴中心与半径是第 112 帧模型空间的量；轮子绕**局部 X 轴**（车宽方向）转。",
  axis: [1, 0, 0],
  front: axle(front),
  rear: axle(rear),
};

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};
console.log("");
check("认出了前轮", front.length > 0, front.length ? `${front.length} 块，半径 ${spec.front.radius.toFixed(3)}` : "");
check("认出了后轮", rear.length > 0, rear.length ? `${rear.length} 块，半径 ${spec.rear.radius.toFixed(3)}` : "");
if (spec.front && spec.rear) {
  const wheelbase = Math.abs(spec.rear.center[2] - spec.front.center[2]);
  const bikeLength = Math.max(...parts.map((p) => p.center.z)) - Math.min(...parts.map((p) => p.center.z));
  check(
    "轴距合理（占车长 50%~95%）",
    wheelbase > 0.5 * bikeLength && wheelbase < 0.95 * (bikeLength + spec.front.radius * 2),
    `轴距 ${wheelbase.toFixed(3)}`
  );
  check(
    "两轮半径接近（差 <25%）",
    Math.abs(spec.front.radius - spec.rear.radius) / Math.max(spec.front.radius, spec.rear.radius) < 0.25,
    `前 ${spec.front.radius.toFixed(3)} 后 ${spec.rear.radius.toFixed(3)}`
  );
  check(
    "轮轴高度接近地面一个半径（轮子是站在地上的）",
    Math.abs(spec.front.center[1] - spec.front.radius) < spec.front.radius * 0.35,
    `前轴高 ${spec.front.center[1].toFixed(3)}，半径 ${spec.front.radius.toFixed(3)}`
  );
}

if (WRITE && !failures) {
  writeFileSync(OUT, JSON.stringify(spec, null, 1), "utf8");
  console.log(`\n已写入 ${OUT}`);
} else if (WRITE) {
  console.log("\n有判据未通过，不写文件");
}
if (failures) process.exit(1);
