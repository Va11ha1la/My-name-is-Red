/**
 * 定出 BVH 通道顺序 ZXY 对应 three.js 的哪个 Euler order —— 用穷举，不用推导。
 *
 * ── 为什么不推导 ──
 * 我已经推错两次：先按名字对应写了 "ZXY"（偏差 41cm），又按"内旋约定顺序相反"
 * 改成 "YXZ"（偏差 121cm，更糟）。两套约定名字像、含义拧，而且 lib/bvh.mjs
 * 是按通道**依次右乘**（q.multiply 累积），和 three.js 的 Euler 展开不是
 * 一一对应关系。墙跑那次也是这样：两个相消的符号错，行为看着对、注释全错。
 *
 * 六种顺序穷举一遍只要几秒，而每次推错要重跑一轮导出加验证。
 * **可枚举的小空间就该枚举。**
 *
 * 判据：拿一个真实的四元数，按每种 order 拆成��拉角，再用 lib/bvh.mjs 的
 * 累乘方式装回去，看哪一种能还原原四元数。这不依赖任何整条管线的假设。
 */

import * as THREE from "three";

const ORDERS = ["XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX"];
/** BVH 里的通道书写顺序（export-clips.mjs 写的就是这个） */
const CHANNELS = ["Zrotation", "Xrotation", "Yrotation"];
const AXIS = {
  Xrotation: new THREE.Vector3(1, 0, 0),
  Yrotation: new THREE.Vector3(0, 1, 0),
  Zrotation: new THREE.Vector3(0, 0, 1),
};

/** 完全照抄 lib/bvh.mjs 的 bvhLocalQuaternion：按通道顺序依次右乘 */
function rebuildLikeParser(anglesDeg) {
  const q = new THREE.Quaternion();
  for (const ch of CHANNELS) {
    q.multiply(new THREE.Quaternion().setFromAxisAngle(
      AXIS[ch],
      THREE.MathUtils.degToRad(anglesDeg[ch])
    ));
  }
  return q.normalize();
}

// 一批随机但确定的测试旋转（固定种子，结果可复现）
let seed = 20260813;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const samples = [];
for (let i = 0; i < 200; i += 1) {
  samples.push(new THREE.Quaternion().setFromEuler(
    new THREE.Euler((rand() - 0.5) * 6, (rand() - 0.5) * 6, (rand() - 0.5) * 6, "XYZ")
  ).normalize());
}

console.log("BVH 通道 Zrotation Xrotation Yrotation（依次右乘）对应哪个 three.js Euler order\n");
const results = [];
for (const order of ORDERS) {
  let worst = 0;
  for (const q of samples) {
    const e = new THREE.Euler().setFromQuaternion(q, order);
    const angles = {
      Xrotation: THREE.MathUtils.radToDeg(e.x),
      Yrotation: THREE.MathUtils.radToDeg(e.y),
      Zrotation: THREE.MathUtils.radToDeg(e.z),
    };
    const back = rebuildLikeParser(angles);
    // 四元数 q 和 -q 表示同一旋转，取两者中较小的角差
    const angle = Math.min(
      2 * Math.acos(Math.min(1, Math.abs(q.dot(back)))),
      Math.PI
    );
    worst = Math.max(worst, THREE.MathUtils.radToDeg(angle));
  }
  results.push({ order, worst });
  console.log(`  ${order}  最大还原误差 ${worst.toFixed(6)}°`);
}

results.sort((a, b) => a.worst - b.worst);
const best = results[0];
console.log(
  best.worst < 1e-6
    ? `\n✓ 应该用 "${best.order}"（误差 ${best.worst.toExponential(2)}°，其余全部 > ${results[1].worst.toFixed(2)}°）`
    : `\n✗ 六种都不匹配，最好的是 ${best.order}（${best.worst.toFixed(4)}°）—— 解析器的约定可能不是纯欧拉`
);
