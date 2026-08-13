/**
 * 量**网格**相对骨架的朝向：正面朝前，还是转了 180°。
 *
 * ── 为什么需要它 ──
 * verify-boss.mjs 的朝向判据量的是**骨架**（L_Thigh→R_Thigh 定左右、
 * L_Foot→L_ToeBase 定前后），而七个新 Boss 的骨架是从祭主迁移来的，
 * 从来就没错过 —— 那条判据永远报「通过」。
 * 真正会错的是**网格相对骨架**的朝向：网格各自由 Rodin 生成，
 * 和骨架的相对角度没有任何保证。骨架对、网格转了 180°，
 * 结果就是「背对玩家」，而所有现有判据都看不出来。
 *
 * ── 判据：脚趾比脚跟长 ──
 * 这是解剖学事实，不依赖任何轴约定，和管线里「脚趾必在脚前方」同源。
 *
 *   1. 从骨架取 forward = L_Foot → L_ToeBase 的水平方向（骨架是可信的）
 *   2. 取 L_Foot 骨骼附近的网格顶点（半径 = 脚长的 2 倍）
 *   3. 把它们投影到 forward 轴上，看正方向能延伸多远、负方向多远
 *
 * 网格朝向正确时：正向延伸（脚趾）明显 > 负向延伸（脚跟）。
 * 网格转了 180° 时：反过来。
 *
 * ── 为什么不用「肉眼看截图」 ──
 * 实测不可靠：同一批模型我看 +90° 判成「背对」、看 −90° 判成「正面」，
 * 两次都错。Boss 戴着面甲、穿着对称的装甲，正背面在 NPR 三色化之后
 * 差别极小，人眼很容易反着读。
 *
 * 用法:
 *   node scripts/diagnose-mesh-facing.mjs                       # 全部 Boss
 *   node scripts/diagnose-mesh-facing.mjs ../public/models/x.glb
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { readGlb, buildRig, forwardKinematics, makePose } from "./lib/rig.mjs";

const TARGETS = process.argv.length > 2
  ? process.argv.slice(2)
  : [
      "../public/models/boss.glb",
      "../public/models/boss-arena.glb",
      "../public/models/boss-belfry.glb",
      "../public/models/boss-torii.glb",
      "../public/models/boss-bridge.glb",
      "../public/models/boss-garden.glb",
      "../public/models/boss-snowfield.glb",
      "../public/models/boss-bones.glb",
    ];

const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** 读一个 accessor 的浮点数据 */
function readFloats(json, bin, index) {
  const a = json.accessors[index];
  const view = json.bufferViews[a.bufferView];
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = view.byteStride ?? 0;
  const comps = TYPE_COUNT[a.type];
  const out = new Float32Array(a.count * comps);
  for (let i = 0; i < a.count; i += 1) {
    const base = stride ? start + i * stride : start + i * comps * 4;
    for (let c = 0; c < comps; c += 1) out[i * comps + c] = bin.readFloatLE(base + c * 4);
  }
  return out;
}

console.log("模型              脚趾向延伸  脚跟向延伸   比值   结论");

let flipped = 0;
for (const rel of TARGETS) {
  const path = resolve(import.meta.dirname, rel);
  const name = rel.split(/[\\/]/).pop().replace(".glb", "");
  let json;
  let bin;
  try {
    ({ json, bin } = readGlb(path));
  } catch (error) {
    console.log(`${name.padEnd(17)} 读取失败: ${error.message}`);
    continue;
  }

  const rig = buildRig(json, bin);
  const world = forwardKinematics(rig, makePose());
  const foot = world.get("L_Foot")?.position;
  const toe = world.get("L_ToeBase")?.position;
  if (!foot || !toe) {
    console.log(`${name.padEnd(17)} 缺 L_Foot / L_ToeBase，跳过`);
    continue;
  }

  /* forward 只取水平分量：脚趾比脚踝低，竖直分量是噪声。
     这和 enemy.js 的 forwardYawOffset、diagnose-rig.mjs 是同一套推导。 */
  const fwd = new THREE.Vector3(toe.x - foot.x, 0, toe.z - foot.z);
  const footLen = fwd.length();
  if (footLen < 1e-6) {
    console.log(`${name.padEnd(17)} 脚长为 0，跳过`);
    continue;
  }
  fwd.normalize();

  /* 取脚踝附近的网格顶点。
     半径**按需放大**：第一版写死脚长的 2.5 倍，结果 5/8 报「脚部附近没有顶点」——
     新 Boss 的脚被战靴装甲包着，顶点离骨骼中心比祭主远得多。
     从 2.5 倍起步逐步放宽，取到足够样本就停；上限 8 倍，
     再大会把小腿算进来（小腿是圆的，前后对称，会把判据稀释掉）。 */
  let radius = footLen * 2.5;
  let maxFwd = 0;
  let maxBack = 0;
  let sampled = 0;

  // 顶点只读一次，放宽半径时重新筛选即可
  const points = [];
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives) {
      const pos = readFloats(json, bin, prim.attributes.POSITION);
      for (let i = 0; i < pos.length; i += 3) {
        points.push(pos[i] - foot.x, pos[i + 1] - foot.y, pos[i + 2] - foot.z);
      }
    }
  }

  const MIN_SAMPLES = 60;   // 少于这个数说明只蹭到几个边角点，方向不可信
  while (radius <= footLen * 8) {
    maxFwd = 0;
    maxBack = 0;
    sampled = 0;
    for (let i = 0; i < points.length; i += 3) {
      const dx = points[i];
      const dy = points[i + 1];
      const dz = points[i + 2];
      if (Math.abs(dy) > radius) continue;
      if (Math.hypot(dx, dz) > radius) continue;
      sampled += 1;
      const along = dx * fwd.x + dz * fwd.z;
      if (along > maxFwd) maxFwd = along;
      if (-along > maxBack) maxBack = -along;
    }
    if (sampled >= MIN_SAMPLES) break;
    radius *= 1.5;
  }

  if (!sampled) {
    console.log(`${name.padEnd(17)} 脚部附近没有顶点（骨架和网格没对齐？）`);
    continue;
  }

  const ratio = maxBack > 1e-6 ? maxFwd / maxBack : Infinity;
  /* 脚趾方向的延伸必须明显长于脚跟方向。
     比值 > 1.15 才算「正」—— 留 15% 余量，因为不同 Boss 的战靴造型
     厚薄不一，脚跟也可能被装甲垫出一点。 */
  const ok = ratio > 1.15;
  if (!ok) flipped += 1;
  console.log(
    `${name.padEnd(17)} ${maxFwd.toFixed(4).padStart(9)} ${maxBack.toFixed(4).padStart(11)}` +
    ` ${ratio.toFixed(2).padStart(6)}   ${ok ? "✅ 网格朝前" : "❌ 网格转了 180°（背对）"}` +
    `   [半径 ${(radius / footLen).toFixed(1)}×脚长, ${sampled} 点]`
  );
}

console.log("");
console.log(flipped === 0 ? "✅ 全部网格朝向正确" : `❌ ${flipped} 个网格背对`);
process.exit(flipped === 0 ? 0 : 1);
