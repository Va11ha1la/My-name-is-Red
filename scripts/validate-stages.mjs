/**
 * 全部场景的布局校验。
 *
 * 每个场景的角度和半径都是**人眼从一张有透视的概念图上读出来的**，
 * 占地尺寸却来自图生 3D 的实测包围盒 —— 两者没有任何机制保证兼容。
 * 场景一第一次跑就报出 4 处插模，最严重 1.84m，而且不是我读错了：
 * 概念图**在物件占地这个尺度上本来就不自洽**（透视让远件看着小，
 * 「两件之间有没有空隙」在斜视图里判不准）。
 *
 * ── 为什么用带朝向的矩形（OBB）而不是圆 ──
 * 第一版用圆形占地，报出的问题里有 3 个是假的：倒柱是 6.6m × 1.7m 的长条，
 * 红环是 26m × 11m 的薄片，用外接圆去算横向会高估三到四倍。
 * 判据宁可写复杂一点也不能报假问题 —— 假问题会诱着人去改本来正确的布局。
 *
 * 判据：
 *   1. 场地内的件必须整体落在场地上
 *   2. 件与件不许互相插模（OBB 分离轴，留容差）
 *   3. 出生点周围要有净空，否则角色一进场就被碰撞推出去
 *   4. 正面扇区必须空 —— 那是玩家和 Boss 的战斗面
 *   5. 场地外的背景件不许插进场地
 *
 * spec 直接 import 自 src/scenes/，不另抄一份。
 *
 * 用法: node scripts/validate-stages.mjs [场景id]
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { SCENES } from "../src/scenes/index.js";
import { orientYaw, instancePosition } from "../src/stage.js";
import { measureGlb, unitSizeFor } from "./lib/props.mjs";

const PROPS_DIR = resolve(import.meta.dirname, "../public/models/props");

const SPAWN_CLEAR = 2.0;
const FRONT_ARC = 55;
const OVERLAP_TOLERANCE = 0.05;
const EDGE_MARGIN = 0.3;
const BACKDROP_CLEAR = 1.0;

const only = process.argv[2];
const scenes = only ? SCENES.filter((s) => s.id === only) : SCENES;
if (!scenes.length) {
  console.error(`✗ 没有场景 ${only}。可选：${SCENES.map((s) => s.id).join(", ")}`);
  process.exit(1);
}

/* 同一个 glb 会被多个场景复用，量一次就够 */
const measureCache = new Map();
function unitSizeOf(propSpec) {
  const key = `${propSpec.file}|${propSpec.basis}|${propSpec.squashZ ?? 1}`;
  if (!measureCache.has(key)) {
    const path = resolve(PROPS_DIR, propSpec.file);
    if (!existsSync(path)) return null;
    measureCache.set(
      key,
      unitSizeFor(measureGlb(path).size, { basis: propSpec.basis, squashZ: propSpec.squashZ ?? 1 })
    );
  }
  return measureCache.get(key);
}

/* ------------------------------------------------------------ OBB 几何 */
function corners(p) {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const out = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * p.hx;
      const lz = sz * p.hz;
      out.push({ x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c });
    }
  }
  return out;
}

const axesOf = (p) => [
  { x: Math.cos(p.yaw), z: -Math.sin(p.yaw) },
  { x: Math.sin(p.yaw), z: Math.cos(p.yaw) },
];

/** 分离轴：返回最小重叠量；0 表示分离 */
function obbOverlap(a, b) {
  const ca = corners(a);
  const cb = corners(b);
  let min = Infinity;
  for (const axis of [...axesOf(a), ...axesOf(b)]) {
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (const p of ca) {
      const d = p.x * axis.x + p.z * axis.z;
      aMin = Math.min(aMin, d); aMax = Math.max(aMax, d);
    }
    for (const p of cb) {
      const d = p.x * axis.x + p.z * axis.z;
      bMin = Math.min(bMin, d); bMax = Math.max(bMax, d);
    }
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    if (overlap <= 0) return 0;
    min = Math.min(min, overlap);
  }
  return min;
}

const maxReach = (p) => Math.max(...corners(p).map((c) => Math.hypot(c.x, c.z)));
const minReach = (p) => Math.min(...corners(p).map((c) => Math.hypot(c.x, c.z)));

/** 场地外缘：圆形场地是半径，方形场地按该方向的边界算 */
function outsideGround(p, ground) {
  if (ground.kind === "rect") {
    const lx = ground.halfX - EDGE_MARGIN;
    const lz = ground.halfZ - EDGE_MARGIN;
    for (const c of corners(p)) {
      if (Math.abs(c.x) > lx || Math.abs(c.z) > lz) {
        return `伸出场地：角点 (${c.x.toFixed(2)}, ${c.z.toFixed(2)}) 超出 ±(${lx.toFixed(2)}, ${lz.toFixed(2)})`;
      }
    }
    return null;
  }
  const limit = ground.radius - EDGE_MARGIN;
  const reach = maxReach(p);
  return reach > limit
    ? `伸出场地：外缘 ${reach.toFixed(2)}m > 允许 ${limit.toFixed(2)}m`
    : null;
}

/* --------------------------------------------------------------- 逐场景 */
let anyFail = false;
const glyphOf = (item, index) => item.glyph ?? String.fromCharCode(65 + (index % 26));

for (const spec of scenes) {
  console.log("");
  console.log(`════════ ${spec.id} · ${spec.name} ════════`);
  console.log("");

  const instances = [];
  const missing = new Set();

  (spec.instances ?? []).forEach((item, index) => {
    if (item.shape) return;      // billboard / 贴地嵌入面，没有几何占地
    // 悬在头顶的件不参与水平布局判据：玩家从它下面走过，
    // 拿它和地面上的件比插模会报出一堆假问题。
    if (item.overhead) return;
    const propSpec = spec.props?.[item.prop];
    if (!propSpec) {
      missing.add(item.prop);
      return;
    }
    const unit = unitSizeOf(propSpec);
    if (!unit) {
      missing.add(propSpec.file);
      return;
    }

    const position = instancePosition(item);
    const size = item.size ?? 1;
    // lay：绕 X 转 90° 后长轴（局部 Y）变成局部 Z —— 和 stage.js 一致
    const hx = ((item.lay ? unit.x : unit.x) * size) / 2;
    const hz = ((item.lay ? unit.y : unit.z) * size) / 2;

    instances.push({
      label: `${item.prop}${index}`,
      prop: item.prop,
      x: position.x,
      z: position.z,
      hx,
      hz,
      yaw: item.lay ? item.yaw ?? 0 : orientYaw(item),
      onGround: !item.backdrop,
      glyph: glyphOf(item, index),
      // 从位置反算 bearing，直角坐标写法也能查战斗面
      bearing: (((Math.atan2(position.x, position.z) * 180) / Math.PI) + 360) % 360,
    });
  });

  if (missing.size) {
    console.log(`  ⧗ 缺资产，跳过校验：${[...missing].join(", ")}`);
    continue;
  }

  console.log("  件            位置(x, z)          占地(宽×深)     外缘   内缘  bearing");
  for (const p of instances) {
    console.log(
      `  ${p.label.padEnd(13)}(${p.x.toFixed(2).padStart(7)}, ${p.z.toFixed(2).padStart(7)})   ` +
        `${(p.hx * 2).toFixed(2).padStart(5)}×${(p.hz * 2).toFixed(2).padStart(5)}m   ` +
        `${maxReach(p).toFixed(2).padStart(6)}m ${minReach(p).toFixed(2).padStart(6)}m ` +
        `${p.bearing.toFixed(0).padStart(5)}°`
    );
  }
  console.log("");

  const failures = [];

  for (const p of instances) {
    if (!p.onGround) continue;
    const problem = outsideGround(p, spec.ground);
    if (problem) failures.push(`${p.label} ${problem}`);
  }

  for (let i = 0; i < instances.length; i += 1) {
    for (let j = i + 1; j < instances.length; j += 1) {
      const overlap = obbOverlap(instances[i], instances[j]);
      if (overlap > OVERLAP_TOLERANCE) {
        failures.push(`${instances[i].label} × ${instances[j].label} 插模 ${overlap.toFixed(2)}m`);
      }
    }
  }

  for (const p of instances) {
    if (!p.onGround) continue;
    const clear = minReach(p);
    if (clear < SPAWN_CLEAR) {
      failures.push(`${p.label} 压到出生点净空：内缘只到 ${clear.toFixed(2)}m < ${SPAWN_CLEAR}m`);
    }
  }

  for (const p of instances) {
    if (!p.onGround) continue;
    const off = Math.min(p.bearing, 360 - p.bearing);
    if (off < FRONT_ARC) {
      failures.push(`${p.label} 落在正面扇区（偏离正面 ${off.toFixed(0)}° < ${FRONT_ARC}°）`);
    }
  }

  /* 背景件不许插进场地。
     方形场地必须**逐轴**判断：拿对角线当半径会把 (−2, −17) 这种
     「明明在方庭外面」的点算成插进来了（17.1 < 对角 19.8）。 */
  for (const p of instances) {
    if (p.onGround) continue;
    if (spec.ground.kind === "rect") {
      const outside = corners(p).every(
        (c) =>
          Math.abs(c.x) > spec.ground.halfX + BACKDROP_CLEAR ||
          Math.abs(c.z) > spec.ground.halfZ + BACKDROP_CLEAR
      );
      if (!outside) {
        failures.push(
          `${p.label} 插进方庭：有角点落在 ±(${spec.ground.halfX}, ${spec.ground.halfZ}) + ${BACKDROP_CLEAR}m 之内`
        );
      }
      continue;
    }
    const near = minReach(p);
    if (near < spec.ground.radius + BACKDROP_CLEAR) {
      failures.push(
        `${p.label} 插进场地：近边 ${near.toFixed(2)}m < 场地半径 ${spec.ground.radius}m + ${BACKDROP_CLEAR}m`
      );
    }
  }

  /* 俯视示意。件按占地四角画而不是只画中心点 —— 中心点看不出断墙有多宽。 */
  const halfSpan = Math.ceil(
    (spec.ground.kind === "rect"
      ? Math.max(spec.ground.halfX, spec.ground.halfZ)
      : spec.ground.radius) * 1.3
  );
  const cols = 69;
  const rows = 33;
  const grid = Array.from({ length: rows }, () => new Array(cols).fill(" "));
  const toCol = (x) => Math.round(((x + halfSpan) / (halfSpan * 2)) * (cols - 1));
  const toRow = (z) => Math.round(((z + halfSpan) / (halfSpan * 2)) * (rows - 1));
  const put = (r, c, ch) => {
    if (r >= 0 && r < rows && c >= 0 && c < cols) grid[r][c] = ch;
  };

  if (spec.ground.kind === "rect") {
    for (let i = 0; i <= 200; i += 1) {
      const t = -1 + (i / 200) * 2;
      put(toRow(-spec.ground.halfZ), toCol(t * spec.ground.halfX), ".");
      put(toRow(spec.ground.halfZ), toCol(t * spec.ground.halfX), ".");
      put(toRow(t * spec.ground.halfZ), toCol(-spec.ground.halfX), ".");
      put(toRow(t * spec.ground.halfZ), toCol(spec.ground.halfX), ".");
    }
  } else {
    for (let a = 0; a < 720; a += 1) {
      const t = (a / 720) * Math.PI * 2;
      const c = toCol(Math.sin(t) * spec.ground.radius);
      const r = toRow(Math.cos(t) * spec.ground.radius);
      if (r >= 0 && r < rows && c >= 0 && c < cols && grid[r][c] === " ") grid[r][c] = ".";
    }
  }
  for (const p of instances) {
    for (const c of corners(p)) put(toRow(c.z), toCol(c.x), p.glyph);
    put(toRow(p.z), toCol(p.x), p.glyph);
  }
  put(toRow(0), toCol(0), "+");

  console.log(`  俯视（+X 右，+Z 下＝场地正面／镜头方向，跨度 ±${halfSpan}m）`);
  for (const row of grid) console.log("  " + row.join(""));
  console.log("  + 出生点   . 场地边界   其余字母见上表首字");
  console.log("");

  if (failures.length) {
    anyFail = true;
    console.log(`  ✗ ${failures.length} 项不成立：`);
    for (const f of failures) console.log(`    · ${f}`);
  } else {
    console.log("  ✓ 布局成立");
  }
}

console.log("");
process.exit(anyFail ? 1 : 0);
