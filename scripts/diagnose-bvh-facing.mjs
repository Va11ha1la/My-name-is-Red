/**
 * 量出每段动捕素材里「身体朝向」和「行进方向」的真实夹角。
 *
 * 起因：游戏里位移招式全部斜着走（偏左 15~40°），而 root-motion.json 里
 * lateral ≈ 0，数据层面明明是纯前冲。矛盾说明位移曲线和 clip 旋转轨道
 * 不同源：曲线被 forwardize 归一化过，clip 的绝对朝向却是原样烘进去的。
 *
 * 要修就得先知道 —— 演员到底是「面朝行进方向跑」还是「面朝镜头横着跑」。
 * 前者说明是我的朝向估计错了（应该修 unyaw 的取轴），后者说明素材本身
 * 就是横移（那 clip 也得跟着转，不能只转曲线）。
 *
 * 两种朝向都算出来对比：
 *   quat  = hips 四元数的局部 +Z（extractRootMotion 现在用的）
 *   anat  = 髋连线/肩连线反推（纯几何，不依赖轴约定）
 *
 * 用法: node scripts/diagnose-bvh-facing.mjs <bvh...>
 */

import { resolve } from "node:path";
import * as THREE from "three";
import { UP } from "./lib/rig.mjs";
import { parseBvh, bvhForward, bvhFacing, BVH_TO_MODEL } from "./lib/bvh.mjs";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("用法: node scripts/diagnose-bvh-facing.mjs <bvh...>");
  process.exit(1);
}

const deg = (r) => (r * 180) / Math.PI;
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

console.log("名称          帧数  行进(cm)  travel角  quat朝向  anat朝向   β(quat)  β(anat)");
for (const file of files) {
  const bvh = parseBvh(resolve(process.cwd(), file));
  const frames = bvh.frames;
  const fkFirst = bvhForward(bvh, frames[0]);
  const fkLast = bvhForward(bvh, frames[frames.length - 1]);

  // 净水平位移（模型空间）
  const travel = fkLast.get("hips").position.clone().sub(fkFirst.get("hips").position)
    .applyQuaternion(BVH_TO_MODEL);
  travel.y = 0;
  const dist = travel.length();
  const travelAngle = deg(Math.atan2(-travel.z, travel.x)); // 正 = 朝模型左

  // quat 朝向：hips 局部 +Z，和 extractRootMotion 里的算法一致
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(fkFirst.get("hips").quaternion);
  const quatYawBvh = Math.atan2(f.x, f.z);
  // 该 yaw 在模型空间的等价朝向角（BVH_TO_MODEL 也是绕 Y 的 yaw，可直接相加）
  const quatAngle = deg(-quatYawBvh + Math.PI / 2 - Math.PI / 2) + 0; // 见下方说明
  // 说明：extractRootMotion 用 R(-yaw) 把位移转进「身体系」，等价于认为
  // 身体在模型空间朝向 quatAngle = -yaw（左正约定下）。
  const quatFacing = deg(-quatYawBvh);

  const anatFacing = deg(bvhFacing(fkFirst) ?? 0);

  // 取整段的平均朝向更稳（单帧可能正好在扭身瞬间）
  let sx = 0;
  let sz = 0;
  for (const row of frames) {
    const a = bvhFacing(bvhForward(bvh, row));
    if (a === null) continue;
    sx += Math.cos(a);
    sz += Math.sin(a);
  }
  const anatMean = deg(Math.atan2(sz, sx));

  const name = file.split(/[\\/]/).pop().replace(/\.bvh$/, "");
  console.log(
    name.padEnd(13),
    String(frames.length).padStart(4),
    dist.toFixed(0).padStart(8),
    `${travelAngle.toFixed(0)}°`.padStart(8),
    `${quatFacing.toFixed(0)}°`.padStart(8),
    `${anatMean.toFixed(0)}°`.padStart(8),
    `${wrap(travelAngle - quatFacing).toFixed(0)}°`.padStart(8),
    `${wrap(travelAngle - anatMean).toFixed(0)}°`.padStart(8)
  );
}
console.log("");
console.log("β = 行进方向相对身体朝向的偏角。|β| 小 = 面朝行进方向跑（正常前冲）；");
console.log("|β| 接近 90° = 面朝一侧横移。quat 与 anat 差得多说明 hips 四元数取轴不可信。");
void UP;
