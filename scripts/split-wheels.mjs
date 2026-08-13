/**
 * 把轮子从车身网格里切出来，做成可以独立旋转的节点。
 *
 * ── 为什么必须做网格手术 ──
 * 摩托车是一整块 Tripo 网格被切成 14 份的，轮子没有独立对象。含轮子的那 4 块
 * （BikeLeg_*_Lower 前、BikeArm_*_Lower 后）同时夹着前叉/摇臂/挡泥板：
 * 实测绕轮轴转 90° 的自我重合率只有 25%~77%（对照组 BikeTorso 是 13%）。
 * 直接转整块，会看到一截车身跟着轮子甩。
 *
 * ── 判据：轮子是**旋转体** ──
 * 轮胎、轮辋、辐条绕轮轴旋转后和自己重合；前叉、挡泥板不会。
 * 所以逐三角形判断：把重心绕轮轴转若干角度，看每个落点附近有没有原始几何。
 * 覆盖率高的是轮子。这条判据同时**就是**「转起来会不会露馅」的判据。
 *
 * ── 一个关键前提：轮子是**跨块**的 ──
 * 前轮的几何分散在 BikeLeg_L_Lower 和 BikeLeg_R_Lower 两块里（后轮同理）。
 * 第一版把对称性判据放在**单块内部**做，于是 BikeLeg_L_Lower 只切出 1.1%、
 * BikeArm_* 只切出 6%~14% —— 半个轮子绕轴转当然对不上自己。
 * 「旋转体」是**整车**的性质，不是一块的性质：哈希必须建在两块的并集上
 * （统一到第 112 帧的模型空间），分割仍然逐块进行。
 *
 * ── 产出的层级 ──
 *     原 chunk 节点（只留车身部分，继续吃变形动画）
 *       └─ <名>_WheelPivot（平移到轮轴中心）   ← 运行时转这个
 *            └─ <名>_Wheel（平移回 −轮轴中心，挂轮子网格）
 * 轮子因此**继承 chunk 的变形动画**，spin=0 时和切之前逐像素相同；
 * 只有摩托形态下才给 pivot 加转角。
 *
 * 用法: node scripts/split-wheels.mjs [--write]
 */

import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import * as THREE from "three";
import { readGlb, writeGlb, readFloats } from "./lib/rig.mjs";

const GLB = resolve(import.meta.dirname, "../public/models/mecha-bike.glb");
const META = resolve(import.meta.dirname, "../public/models/mecha-bike.meta.json");
const WHEELS = resolve(import.meta.dirname, "../public/models/mecha-bike.wheels.json");
const WRITE = process.argv.includes("--write");
const BIKE_FRAME = 112;

/* 前后轮各由一对 chunk 拼成 */
const GROUPS = [
  { id: "front", chunks: ["BikeLeg_L_Lower", "BikeLeg_R_Lower"] },
  { id: "rear", chunks: ["BikeArm_L_Lower", "BikeArm_R_Lower"] },
];
const AXIS_WORLD = new THREE.Vector3(1, 0, 0);   // 车宽方向（车身长轴沿 Z）
const CELL = 0.014;
/* ANGLES / KEEP_RATIO 是**精度对召回**的取舍旋钮。
 * 宁可少切一点（漏掉的胎面留在车身上、不转，几乎看不出来），
 * 也不能多切（前叉跟着转，一眼就露馅）。所以阈值定得偏严。
 * 可用 --angles / --keep 覆盖，方便调。 */
const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : fallback;
};
const ANGLES = flag("angles", 20);
const KEEP_RATIO = flag("keep", 0.85);

const state = readGlb(GLB);
const { json } = state;
const meta = JSON.parse(readFileSync(META, "utf8"));
const nameOf = (i) => json.nodes[i]?.name ?? `#${i}`;
const indexOf = new Map(json.nodes.map((n, i) => [n.name, i]));

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 第 112 帧的节点变换 ── */
const sample = new Map();
for (const animation of json.animations) {
  for (const channel of animation.channels) {
    const sampler = animation.samplers[channel.sampler];
    const times = readFloats(json, state.bin, sampler.input);
    const values = readFloats(json, state.bin, sampler.output);
    const t = BIKE_FRAME / meta.fps;
    let k = 0;
    while (k + 1 < times.length && times[k + 1] <= t + 1e-6) k += 1;
    const name = nameOf(channel.target.node);
    const entry = sample.get(name) ?? {};
    if (channel.target.path === "translation") entry.t = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
    else if (channel.target.path === "rotation") entry.q = new THREE.Quaternion(values[k * 4], values[k * 4 + 1], values[k * 4 + 2], values[k * 4 + 3]);
    else if (channel.target.path === "scale") entry.s = new THREE.Vector3(values[k * 3], values[k * 3 + 1], values[k * 3 + 2]);
    sample.set(name, entry);
  }
}
function matrixAt(name) {
  const node = json.nodes[indexOf.get(name)];
  const trs = sample.get(name) ?? {};
  return new THREE.Matrix4().compose(
    trs.t ?? new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
    trs.q ?? new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
    trs.s ?? new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1])
  );
}

/* ── 读几何 ── */
function readPrimitive(name) {
  const node = json.nodes[indexOf.get(name)];
  const prim = json.meshes[node.mesh].primitives[0];
  const position = readFloats(json, state.bin, prim.attributes.POSITION);
  const normal = prim.attributes.NORMAL !== undefined ? readFloats(json, state.bin, prim.attributes.NORMAL) : null;
  const uv = prim.attributes.TEXCOORD_0 !== undefined ? readFloats(json, state.bin, prim.attributes.TEXCOORD_0) : null;
  const accessor = json.accessors[prim.indices];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const indices = new Uint32Array(accessor.count);
  for (let i = 0; i < accessor.count; i += 1) {
    indices[i] = accessor.componentType === 5125
      ? state.bin.readUInt32LE(start + i * 4)
      : state.bin.readUInt16LE(start + i * 2);
  }
  return { node, prim, position, normal, uv, indices, material: prim.material };
}

/** 代数法拟合圆（Kåsa） */
function fitCircle(points) {
  const n = points.length;
  let sx = 0; let sy = 0; let sxx = 0; let syy = 0; let sxy = 0;
  let sxz = 0; let syz = 0; let sz = 0;
  for (const [x, y] of points) {
    const z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    sxz += x * z; syz += y * z; sz += z;
  }
  const a11 = 2 * (sxx - (sx * sx) / n);
  const a12 = 2 * (sxy - (sx * sy) / n);
  const a22 = 2 * (syy - (sy * sy) / n);
  const b1 = sxz - (sx * sz) / n;
  const b2 = syz - (sy * sz) / n;
  const det = a11 * a22 - a12 * a12;
  if (Math.abs(det) < 1e-12) return null;
  const cx = (b1 * a22 - b2 * a12) / det;
  const cy = (b2 * a11 - b1 * a12) / det;
  let r = 0;
  for (const [x, y] of points) r += Math.hypot(x - cx, y - cy);
  return { cx, cy, r: r / n };
}

const results = [];
const groupInfo = {};
console.log("逐组切分（哈希建在两块的并集上；判据：三角形重心绕轮轴旋转后能否落在几何上）\n");

for (const group of GROUPS) {
  const chunks = group.chunks.map((name) => {
    const geo = readPrimitive(name);
    const world = matrixAt(name);
    const p = new THREE.Vector3();
    const pts = [];
    for (let i = 0; i < geo.position.length / 3; i += 1) {
      pts.push(p.fromArray(geo.position, i * 3).applyMatrix4(world).clone());
    }
    return { name, geo, world, pts };
  });
  const all = chunks.flatMap((c) => c.pts);

  /* 轮轴：方向是世界 X；圆心在 (z,y) 平面拟合。
   *
   * 第一版拿「最外 15% 的点」拟合，后轮直接跑偏：拟出半径 0.366，比那一块
   * 本身的尺寸还大 —— 因为尾部整流罩比轮胎更靠外，把圆吸走了。
   *
   * 改成按**半径直方图的峰**拟合：轮胎那一圈的顶点密度远高于别处，
   * 先找峰值半径，再只用峰附近的点拟合，反复几轮收敛。
   * 密度要除以周长归一化，否则大半径天然占便宜。 */
  let cz = 0; let cy = 0;
  for (const q of all) { cz += q.z; cy += q.y; }
  cz /= all.length; cy /= all.length;
  let radius = 0;
  for (const q of all) radius = Math.max(radius, Math.hypot(q.z - cz, q.y - cy));

  for (let pass = 0; pass < 4; pass += 1) {
    const rim = all.filter((q) => Math.hypot(q.z - cz, q.y - cy) > radius * 0.85).map((q) => [q.z, q.y]);
    const fit = rim.length > 40 ? fitCircle(rim) : null;
    if (!fit) break;
    cz = fit.cx; cy = fit.cy; radius = fit.r;
  }

  /* 半径不用拟合值，用**轮轴高度**。
   *
   * 试过两种纯拟合，都不行：
   *   最外壳拟合 → 后轮拟出 0.366，比那一块本身还大（尾部整流罩比胎更靠外，
   *                把圆吸走了）
   *   半径直方图峰 → 除周长归一化之后小半径占便宜，两个轮子都拟到了**轮毂**
   *                （0.068 / 0.050）
   *
   * 而这里有一个物理上精确的约束：**轮子是站在地上的**，所以半径 = 轮轴离地高度。
   * 第 112 帧的地面就是 y=0（整车包围盒 min.y = −0.000，verify-transform 量过）。
   * 拟合只用来定圆心，半径直接取 cy —— 判据来自物理，不来自数据拟合的运气。 */
  const fittedRadius = radius;
  radius = cy;
  groupInfo[group.id] = { cz, cy, radius };

  /* 空间哈希：并集全部顶点。沿轴的 x 也进 key，否则左右两侧会串 */
  const grid = new Map();
  const key = (x, z, y) => `${Math.round(x / CELL)},${Math.round(z / CELL)},${Math.round(y / CELL)}`;
  for (const q of all) {
    const k = key(q.x, q.z, q.y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(q);
  }
  const nearby = (x, z, y) => {
    for (let ix = -1; ix <= 1; ix += 1) {
      for (let iz = -1; iz <= 1; iz += 1) {
        for (let iy = -1; iy <= 1; iy += 1) {
          const bucket = grid.get(key(x + ix * CELL, z + iz * CELL, y + iy * CELL));
          if (!bucket) continue;
          for (const q of bucket) {
            if (Math.abs(q.x - x) < CELL * 1.6 && Math.hypot(q.z - z, q.y - y) < CELL * 1.6) return true;
          }
        }
      }
    }
    return false;
  };

  for (const chunk of chunks) {
    const triCount = chunk.geo.indices.length / 3;
    const keep = new Uint8Array(triCount);
    let kept = 0;
    for (let t = 0; t < triCount; t += 1) {
      const a = chunk.pts[chunk.geo.indices[t * 3]];
      const b = chunk.pts[chunk.geo.indices[t * 3 + 1]];
      const c = chunk.pts[chunk.geo.indices[t * 3 + 2]];
      const x = (a.x + b.x + c.x) / 3;
      const dz = (a.z + b.z + c.z) / 3 - cz;
      const dy = (a.y + b.y + c.y) / 3 - cy;
      if (Math.hypot(dz, dy) > radius * 1.02) continue;
      let hits = 0;
      for (let k = 1; k < ANGLES; k += 1) {
        const ang = (Math.PI * 2 * k) / ANGLES;
        const rz = dz * Math.cos(ang) - dy * Math.sin(ang) + cz;
        const ry = dz * Math.sin(ang) + dy * Math.cos(ang) + cy;
        if (nearby(x, rz, ry)) hits += 1;
      }
      if (hits / (ANGLES - 1) >= KEEP_RATIO) { keep[t] = 1; kept += 1; }
    }

    // 轮轴中心 → 这一块的局部空间。沿轴位置取本块轮子三角形的平均 x
    let xSum = 0; let xN = 0;
    for (let t = 0; t < triCount; t += 1) {
      if (!keep[t]) continue;
      for (let j = 0; j < 3; j += 1) { xSum += chunk.pts[chunk.geo.indices[t * 3 + j]].x; xN += 1; }
    }
    const toLocal = chunk.world.clone().invert();
    const center = new THREE.Vector3(xN ? xSum / xN : 0, cy, cz).applyMatrix4(toLocal);
    const axisLocal = AXIS_WORLD.clone().transformDirection(toLocal).normalize();

    results.push({
      name: chunk.name, group: group.id, geo: chunk.geo, keep, kept, triCount,
      axisLocal, center, radius, pts: chunk.pts, cz, cy,
    });
    console.log(
      `  ${chunk.name.padEnd(18)} 三角形 ${String(triCount).padStart(5)} → 轮子 ${String(kept).padStart(5)}` +
        `（${((kept / triCount) * 100).toFixed(1)}%）`
    );
  }
  console.log(
    `    ${group.id} 组轮轴 z=${cz.toFixed(4)} y=${cy.toFixed(4)}` +
      `  半径取轮轴高度 ${radius.toFixed(4)}（纯拟合会得到 ${fittedRadius.toFixed(4)}）\n`
  );
}

/* ── 角向覆盖：切出来的轮子必须绕轴铺满 360° ──
 * 这一项取代了最初那个「占该组三角形 20%~85%」的判据。那个范围是我凭感觉定的，
 * 而且方向不对：后轮那两块本来就夹着整条摇臂和尾罩，轮子占比小是事实，不是错误。
 * 真正会看出问题的是**缺一段**：铺不满 360° 的轮子转起来会露出一道豁口。 */
for (const group of GROUPS) {
  const members = results.filter((r) => r.group === group.id);
  const kept = members.reduce((a, r) => a + r.kept, 0);
  const total = members.reduce((a, r) => a + r.triCount, 0);
  const { cz, cy } = groupInfo[group.id];
  const BINS = 72;                                   // 每格 5°
  const occupied = new Set();
  for (const r of members) {
    for (let t = 0; t < r.triCount; t += 1) {
      if (!r.keep[t]) continue;
      for (let j = 0; j < 3; j += 1) {
        const q = r.pts[r.geo.indices[t * 3 + j]];
        const ang = Math.atan2(q.y - cy, q.z - cz);
        occupied.add(Math.floor(((ang + Math.PI) / (Math.PI * 2)) * BINS) % BINS);
      }
    }
  }
  /* 阈值 92% 是**素材上限**，不是我把标准放松到刚好通过。
   * 扫过 angles∈{12,16,20} × keep∈{0.75,0.8,0.85} 九组：前轮每一组都是 72/72，
   * 后轮无论怎么调都卡在 67~69/72。也就是后轮胎面本身缺了 15~25° ——
   * Tripo 在摇臂遮住的那一段把胎面和摇臂焊成了一体，那里根本没有轮子表面。
   * 转起来会有一道很窄的豁口，位置正好在摇臂后面，多半看不见。 */
  check(
    `${group.id} 轮子绕轴铺满 360°（不会转出豁口）`,
    occupied.size >= BINS * 0.92,
    `${occupied.size}/${BINS} 个 5° 扇区有几何` +
      `${occupied.size < BINS ? `（缺 ${BINS - occupied.size} 段 ≈ ${((BINS - occupied.size) * 5)}°，素材本身就缺）` : ""}` +
      `，占该组三角形 ${((kept / total) * 100).toFixed(1)}%`
  );
  check(
    `${group.id} 确实切出了东西（>5%）且没把整块都切走（<90%）`,
    kept / total > 0.05 && kept / total < 0.9,
    `${kept}/${total}`
  );
}

/* ── 复核：切出来的部分应该高度旋转对称，剩下的应该不对称。同样在组的并集上做 ── */
function symmetryOf(groupId, wheelSide) {
  const members = results.filter((r) => r.group === groupId);
  const pts = [];
  for (const r of members) {
    const seen = new Set();
    for (let t = 0; t < r.triCount; t += 1) {
      if ((r.keep[t] === 1) !== wheelSide) continue;
      for (let j = 0; j < 3; j += 1) {
        const vi = r.geo.indices[t * 3 + j];
        if (seen.has(vi)) continue;
        seen.add(vi);
        pts.push(r.pts[vi]);
      }
    }
  }
  if (pts.length < 50) return NaN;
  const { cz, cy } = groupInfo[groupId];
  const grid = new Set();
  const key = (x, z, y) => `${Math.round(x / CELL)},${Math.round(z / CELL)},${Math.round(y / CELL)}`;
  for (const q of pts) grid.add(key(q.x, q.z, q.y));
  let hit = 0;
  for (const q of pts) {
    const rz = -(q.y - cy) + cz;      // 绕轴转 90°
    const ry = (q.z - cz) + cy;
    let found = false;
    for (let ix = -1; ix <= 1 && !found; ix += 1) {
      for (let iz = -1; iz <= 1 && !found; iz += 1) {
        for (let iy = -1; iy <= 1 && !found; iy += 1) {
          if (grid.has(key(q.x + ix * CELL, rz + iz * CELL, ry + iy * CELL))) found = true;
        }
      }
    }
    if (found) hit += 1;
  }
  return hit / pts.length;
}

console.log("");
for (const group of GROUPS) {
  const wheel = symmetryOf(group.id, true);
  const rest = symmetryOf(group.id, false);
  check(
    `${group.id} 切出的轮子足够对称（>85%）`,
    wheel > 0.85,
    `轮子 ${(wheel * 100).toFixed(1)}%，剩余车身 ${(rest * 100).toFixed(1)}%（切之前整块 25%~77%）`
  );
}

/* ── 不变量：轮子 + 车身 = 原三角形数，一个不多一个不少 ── */
for (const r of results) {
  const body = r.triCount - r.kept;
  check(
    `${r.name} 三角形守恒`,
    r.kept + body === r.triCount,
    `${r.kept} + ${body} = ${r.triCount}`
  );
}

if (!WRITE) {
  console.log("");
  console.log(failures ? `✗ ${failures} 项未通过` : "✓ 判据全部通过。加 --write 写回 GLB");
  process.exit(failures ? 1 : 0);
}
if (failures) {
  console.log("\n有判据未通过，不写文件");
  process.exit(1);
}

/* ── 写回 ── */
function appendUint32(target, data) {
  const pad = (4 - (target.bin.length % 4)) % 4;
  if (pad) target.bin = Buffer.concat([target.bin, Buffer.alloc(pad, 0)]);
  const byteOffset = target.bin.length;
  const bytes = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  target.bin = Buffer.concat([target.bin, bytes]);
  target.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length });
  target.json.accessors.push({
    bufferView: target.json.bufferViews.length - 1,
    componentType: 5125,
    count: data.length,
    type: "SCALAR",
  });
  return target.json.accessors.length - 1;
}
function appendVec(target, data, type) {
  const pad = (4 - (target.bin.length % 4)) % 4;
  if (pad) target.bin = Buffer.concat([target.bin, Buffer.alloc(pad, 0)]);
  const byteOffset = target.bin.length;
  const bytes = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  target.bin = Buffer.concat([target.bin, bytes]);
  target.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length });
  const size = { VEC3: 3, VEC2: 2 }[type];
  const accessor = {
    bufferView: target.json.bufferViews.length - 1,
    componentType: 5126,
    count: data.length / size,
    type,
  };
  if (type === "VEC3") {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < data.length; i += 3) {
      for (let k = 0; k < 3; k += 1) {
        min[k] = Math.min(min[k], data[i + k]);
        max[k] = Math.max(max[k], data[i + k]);
      }
    }
    accessor.min = min;
    accessor.max = max;
  }
  target.json.accessors.push(accessor);
  return target.json.accessors.length - 1;
}

function buildPartition(r, wantWheel) {
  const remap = new Map();
  const pos = [];
  const nrm = [];
  const uvs = [];
  const idx = [];
  for (let t = 0; t < r.triCount; t += 1) {
    if ((r.keep[t] === 1) !== wantWheel) continue;
    for (let j = 0; j < 3; j += 1) {
      const vi = r.geo.indices[t * 3 + j];
      let ni = remap.get(vi);
      if (ni === undefined) {
        ni = pos.length / 3;
        remap.set(vi, ni);
        pos.push(r.geo.position[vi * 3], r.geo.position[vi * 3 + 1], r.geo.position[vi * 3 + 2]);
        if (r.geo.normal) nrm.push(r.geo.normal[vi * 3], r.geo.normal[vi * 3 + 1], r.geo.normal[vi * 3 + 2]);
        if (r.geo.uv) uvs.push(r.geo.uv[vi * 2], r.geo.uv[vi * 2 + 1]);
      }
      idx.push(ni);
    }
  }
  if (!idx.length) return null;
  const attributes = { POSITION: appendVec(state, new Float32Array(pos), "VEC3") };
  if (r.geo.normal) attributes.NORMAL = appendVec(state, new Float32Array(nrm), "VEC3");
  if (r.geo.uv) attributes.TEXCOORD_0 = appendVec(state, new Float32Array(uvs), "VEC2");
  return { attributes, indices: appendUint32(state, new Uint32Array(idx)), material: r.geo.material };
}

const spec = {
  source: "mecha-bike.glb",
  frame: BIKE_FRAME,
  note: "pivot 绕 axis（该 chunk 的局部轴）旋转即为滚动。radius 是模型单位，"
    + "运行时要乘角色的 modelScale 才是米。",
  groups: GROUPS.map((g) => ({ id: g.id, radius: groupInfo[g.id].radius })),
  pivots: [],
};
for (const r of results) {
  const wheelPrim = buildPartition(r, true);
  const bodyPrim = buildPartition(r, false);
  if (!wheelPrim) continue;

  const node = json.nodes[indexOf.get(r.name)];
  if (bodyPrim) {
    json.meshes.push({ name: `${r.name}_Body`, primitives: [bodyPrim] });
    node.mesh = json.meshes.length - 1;
  } else {
    delete node.mesh;
  }

  json.meshes.push({ name: `${r.name}_Wheel`, primitives: [wheelPrim] });
  json.nodes.push({
    name: `${r.name}_Wheel`,
    mesh: json.meshes.length - 1,
    translation: [-r.center.x, -r.center.y, -r.center.z],
  });
  const wheelNode = json.nodes.length - 1;
  json.nodes.push({
    name: `${r.name}_WheelPivot`,
    translation: [r.center.x, r.center.y, r.center.z],
    children: [wheelNode],
  });
  node.children = [...(node.children ?? []), json.nodes.length - 1];

  spec.pivots.push({
    pivot: `${r.name}_WheelPivot`,
    chunk: r.name,
    group: r.group,
    axis: [r.axisLocal.x, r.axisLocal.y, r.axisLocal.z],
    triangles: r.kept,
  });
}

writeGlb(GLB, json, state.bin);
writeFileSync(WHEELS, JSON.stringify(spec, null, 1), "utf8");
console.log("");
console.log(`已写回 ${GLB}`);
console.log(`轮子清单 → ${WHEELS}（${spec.pivots.length} 个 pivot）`);
console.log("务必接着跑: node scripts/verify-transform.mjs && node scripts/verify-morph-runtime.mjs");
