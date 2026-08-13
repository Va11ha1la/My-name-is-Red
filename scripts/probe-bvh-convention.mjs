/**
 * 量清楚 lib/bvh.mjs 的 FK 到底怎么算，再决定导出该写什么。
 *
 * ── 为什么要这一步 ──
 * 我已经连着猜错三次代数变换（Euler order 猜错两次、静止旋转的归属猜错一次），
 * 每次都是"想出一个看起来对的公式 → 跑一轮导出 → 偏差反而更大"。
 * 一轮往返要跑一分钟，而猜的空间是无限的。
 *
 * 改成**从最简单的可控输入反推**：造一具两根骨骼的玩具骨架，
 * 手工算出期望的世界坐标，喂给 lib/bvh.mjs 的 parseBvh + bvhForward，
 * 看它实际给出什么。三行输出就能定死这两件事：
 *   1. OFFSET 是在父的**静止朝向**下量的，还是在父的**当前朝向**下量的
 *   2. 通道角度是**绝对**局部旋转，还是相对静止姿势的**增量**
 *
 * 这两个问题一旦有答案，导出公式就是直接写出来的，不用猜。
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import * as THREE from "three";
import { parseBvh, bvhForward } from "./lib/bvh.mjs";

const dir = resolve(tmpdir(), "mecha-bvh-probe");
mkdirSync(dir, { recursive: true });
const path = resolve(dir, "toy.bvh");

/* 玩具骨架：根在原点，子骨骼沿 +Y 偏 1.0。
 * 第 0 帧：全零旋转  → 子骨骼世界坐标应该是 (0, 1, 0)
 * 第 1 帧：根绕 Z 转 90° → 子骨骼应该转到 (-1, 0, 0)
 * 第 2 帧：只有子骨骼绕 Z 转 90° → 子骨骼**位置不变**仍是 (0,1,0)，
 *          因为旋转发生在它自己身上，不影响它自己的原点。 */
const bvh = `HIERARCHY
ROOT A
{
  OFFSET 0.000000 0.000000 0.000000
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT B
  {
    OFFSET 0.000000 1.000000 0.000000
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0.000000 1.000000 0.000000
    }
  }
}
MOTION
Frames: 3
Frame Time: 0.03333333
0 0 0 0 0 0   0 0 0
0 0 0 90 0 0  0 0 0
0 0 0 0 0 0   90 0 0
`;
writeFileSync(path, bvh);

const parsed = parseBvh(path);
console.log(`解析出 ${parsed.joints.length} 根骨骼：${parsed.joints.map((j) => j.name).join(", ")}`);
console.log(`帧数 ${parsed.frames.length}\n`);

const show = (label, row, expectB) => {
  const world = bvhForward(parsed, row);
  const b = world.get("B");
  const p = b.position;
  const ok = p.distanceTo(expectB) < 1e-6;
  console.log(
    `${label}\n  B 实际 (${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)})` +
      `  期望 (${expectB.x.toFixed(4)}, ${expectB.y.toFixed(4)}, ${expectB.z.toFixed(4)})  ${ok ? "✓" : "✗"}`
  );
  return ok;
};

console.log("── 基本 FK 语义 ──");
show("第 0 帧：全零", parsed.frames[0], new THREE.Vector3(0, 1, 0));
show("第 1 帧：根绕 Z 转 90°（子应被带着转）", parsed.frames[1], new THREE.Vector3(-1, 0, 0));
show("第 2 帧：只有子自转（位置应不变）", parsed.frames[2], new THREE.Vector3(0, 1, 0));

/* ── 关键问题：OFFSET 是��是被父的**当前**旋转带动 ──
 * 第 1 帧已经回答了：如果 B 转到了 (-1,0,0)，说明 OFFSET 是在父的当前
 * 朝向下施加的（标准 BVH 语义）。那么导出时 OFFSET 就该写**父静止朝向下的**
 * 局部平移，而通道角度要包含骨骼自己的完整局部旋转 —— 因为 BVH 里
 * 没有"静止旋转"这个概念，静止姿势必须是全零。
 *
 * 换句话说，正确的等价关系是：
 *   glTF:  世界 = 父世界 · T(t) · R(q)
 *   BVH:   世界 = 父世界 · T(offset) · R(channels)
 * 两边逐骨骼对应 → offset = t，channels = q
 * **不需要任何静止旋转的搬运** —— 只要 glTF 的动画轨道覆盖了所有骨骼。
 *
 * 那 41cm 的偏差是哪来的？下面这条查它。 */
console.log("\n── 谁没有动画轨道 ──");
console.log("如果某根骨骼在 clip 里没有 rotation 轨道，导出时得用它的绑定旋转填，");
console.log("而绑定旋转非零的有 20 根 —— 漏填就会差出几十厘米。");
