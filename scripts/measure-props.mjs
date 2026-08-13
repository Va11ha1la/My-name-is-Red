/**
 * 场景件的实测标定表。
 *
 * 角色管线里「模型原始高度」只需要记一次（character.js 按包围盒缩到 1.8m）。
 * 场景是 N 个独立资产，每个都有自己的归一化包围盒和自己的朝向，
 * 所以标定从 1 次变成 N 次 —— 这个脚本就是那 N 次的判据。
 *
 * 三件事都必须实测，不能猜：
 *
 * 1. 包围盒 —— 图生 3D 的输出是归一化的，原始尺寸没有物理含义。
 * 2. 哪个轴是「高」 —— Tripo 名义上 Y-up，但输入图的取景会影响实际躺向。
 *    这里报三轴 extent 让人眼确认，而不是断言 Y 最大。
 *    （实测抓到过两次：圆环的盘面在 YZ 平面；断墙的深度被按对称补满了。）
 * 3. 顶点/三角数 —— NPR 链是多 pass，顶点开销会被放大。
 *
 * 归一化 spec（basis / squashZ）来自 src/scenes/*.js，不在这里另写一份。
 *
 * 用法: node scripts/measure-props.mjs
 */

import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { SCENES } from "../src/scenes/index.js";
import { measureGlb, unitSizeFor } from "./lib/props.mjs";

const PROPS_DIR = resolve(import.meta.dirname, "../public/models/props");
const axisName = ["X", "Y", "Z"];

/* 同一个 glb 可能被多个场景以不同 spec 复用（比如枯树在场景2是纸白、
   在场景4是朱红），所以按「文件 + 归一化参数」去重，而不是只按文件。 */
const entries = new Map();
for (const scene of SCENES) {
  for (const [name, spec] of Object.entries(scene.props ?? {})) {
    const key = `${spec.file}|${spec.basis}|${spec.squashZ ?? 1}`;
    if (!entries.has(key)) entries.set(key, { spec, users: [] });
    entries.get(key).users.push(`${scene.id}:${name}`);
  }
}

console.log("=== 场景件标定表 ===");
console.log("");

let totalVerts = 0;
const seenFiles = new Set();

for (const { spec, users } of entries.values()) {
  const path = resolve(PROPS_DIR, spec.file);
  if (!existsSync(path)) {
    console.log(`  ${spec.file} —— 缺失（用于 ${users.join(", ")}）`);
    console.log("");
    continue;
  }

  const { box, size, vertices, triangles } = measureGlb(path);
  const unit = unitSizeFor(size, { basis: spec.basis, squashZ: spec.squashZ ?? 1 });
  const dims = [size.x, size.y, size.z];
  const longest = dims.indexOf(Math.max(...dims));

  if (!seenFiles.has(spec.file)) {
    totalVerts += vertices;
    seenFiles.add(spec.file);
  }

  console.log(`  ${spec.file}   ← ${users.join(", ")}`);
  console.log(`    顶点 ${vertices}   三角 ${triangles}`);
  console.log(
    `    原始 extent  X ${size.x.toFixed(4)}  Y ${size.y.toFixed(4)}  Z ${size.z.toFixed(4)}` +
      `   最长轴 ${axisName[longest]}   min.y ${box.min.y.toFixed(4)}`
  );
  console.log(
    `    归一化（基准 ${spec.basis} = 1）  X ${unit.x.toFixed(4)}` +
      `  Y ${unit.y.toFixed(4)}  Z ${unit.z.toFixed(4)}` +
      (spec.squashZ && spec.squashZ !== 1 ? `   （Z 已压 ×${spec.squashZ}）` : "")
  );
  console.log(
    `    → scale.setScalar(S) 后：高 ${unit.y.toFixed(3)}·S m  占地 ${Math.max(unit.x, unit.z).toFixed(3)}·S m`
  );
  if (spec.basis === "height" && longest !== 1) {
    console.log(`    ⚠ 最长轴不是 Y，但按高度标定 —— 确认这件是不是躺着导出的`);
  }
  console.log("");
}

/* 目录里有、但没有任何场景引用的资产。生成了忘了用，或者改名之后成了孤儿。 */
if (existsSync(PROPS_DIR)) {
  const referenced = new Set([...entries.values()].map((e) => e.spec.file));
  const orphans = readdirSync(PROPS_DIR).filter((f) => f.endsWith(".glb") && !referenced.has(f));
  if (orphans.length) {
    console.log(`未被任何场景引用的资产：${orphans.join(", ")}`);
    console.log("");
  }
}

console.log(`资产文件 ${seenFiles.size} 个，顶点合计 ${totalVerts}（每个文件算一次）。`);
console.log("实例复用不增加顶点，但每个实例是一次 draw call。");
console.log("");
console.log("布局是否成立由 scripts/validate-stages.mjs 判定，这里只给尺寸。");
