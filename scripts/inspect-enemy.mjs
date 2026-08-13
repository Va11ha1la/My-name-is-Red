/**
 * 敌人资产标定。
 *
 * 图生 3D + 自动绑定出来的东西有三个数必须实测，不能猜：
 *   1. 包围盒高度 —— 决定运行时的 scale（世界单位是米，敌人目标高 1.85m）
 *   2. 有没有骨骼和 clip、clip 叫什么 —— 决定能不能播 idle
 *   3. 材质数量与名字 —— 决定能不能分区上色（红灯笼/红刀要单独给红）
 *
 * 这三件事任何一件猜错，表现都是「模型进去了但看着不对」，而且很难反查。
 *
 * 用法：node scripts/inspect-enemy.mjs [glb...]（不传就扫 public/models/enemies）
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { parseGlbJson, measureGlb } from "./lib/props.mjs";

const DIR = "public/models/enemies";
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(DIR).filter((f) => f.endsWith(".glb")).map((f) => join(DIR, f));

for (const file of files) {
  const json = parseGlbJson(file);
  const { size, vertices, triangles } = measureGlb(file);

  console.log("");
  console.log(`━━ ${file} ━━`);
  console.log(
    `  包围盒  X ${size.x.toFixed(4)}  Y ${size.y.toFixed(4)}  Z ${size.z.toFixed(4)}` +
      `   顶点 ${vertices}  三角 ${triangles}`
  );
  // 目标高 1.85m（玩家 1.8m，敌人略高一点更有压迫感）
  console.log(`  → 高 1.85m 时 scale = ${(1.85 / size.y).toFixed(4)}`);
  if (size.y < Math.max(size.x, size.z)) {
    console.log("  ⚠ 最长轴不是 Y —— 确认这件是不是躺着导出的");
  }

  const anims = json.animations ?? [];
  console.log(`  骨架    skins ${(json.skins ?? []).length}  joints ${json.skins?.[0]?.joints?.length ?? 0}`);
  console.log(`  动画    ${anims.length} 条: ${anims.map((a, i) => a.name || `clip${i}`).join(", ") || "（无）"}`);
  if (!anims.length) console.log("  ⚠ 没有动画 —— 只能当刚体用，靠代码驱动");

  const mats = json.materials ?? [];
  console.log(`  材质    ${mats.length} 个: ${mats.map((m, i) => m.name || `mat${i}`).join(", ")}`);
  if (mats.length === 1) {
    console.log("  ℹ 只有一个材质 —— 无法按材质分区上色，红色部件得靠贴图或另建");
  }
  const tex = (json.images ?? []).length;
  console.log(`  贴图    ${tex} 张`);
}
console.log("");
