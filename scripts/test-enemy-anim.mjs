/**
 * 敌人动画的**端到端**判据。
 *
 * 「模型里有 skin 和 clip」和「实机里骨头真的在动」是两件事，中间隔着
 * 克隆、mixer 绑定、名字解析三道关，每一道坏了都不报错，只是画面上站着不动。
 * 所以这里不看 GLB 的元数据（inspect-enemy.mjs 已经看过了），
 * 直接跑一遍运行时会走的路径，量骨头的世界坐标有没有变。
 *
 * 两个独立判据，缺一不可：
 *   A. clip 本身有没有动作 —— 看关键帧数值的极差。全是常数说明烘了个静止 idle
 *   B. mixer 驱不驱动得了克隆体 —— 采样两个时刻，比对骨头世界坐标
 *
 * 用法：node scripts/test-enemy-anim.mjs
 */

import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

const DIR = "public/models/enemies";
const files = readdirSync(DIR).filter((f) => f.endsWith(".glb"));

/* GLTFLoader 解贴图时要 self.URL 和 ImageBitmap，node 里都没有。
   贴图和这个判据无关（我们只关心骨骼），给一组最小桩件让它走到骨骼那步。 */
globalThis.self ??= globalThis;
globalThis.URL.createObjectURL ??= () => "blob:stub";
globalThis.URL.revokeObjectURL ??= () => {};
globalThis.createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });
globalThis.document ??= {
  createElementNS: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
  createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }),
};

THREE.Cache.enabled = false;
const loader = new GLTFLoader();

function parseAsync(buffer) {
  return new Promise((resolve, reject) =>
    loader.parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), "", resolve, reject)
  );
}

for (const file of files) {
  const path = join(DIR, file);
  const gltf = await parseAsync(readFileSync(path));

  console.log("");
  console.log(`━━ ${file} ━━`);

  const clip = gltf.animations?.[0];
  if (!clip) {
    console.log("  ✗ 没有 clip");
    continue;
  }
  console.log(`  clip "${clip.name}"  时长 ${clip.duration.toFixed(3)}s  轨道 ${clip.tracks.length}`);

  /* ── 判据 A：clip 里到底有没有动作 ──
     每条轨道量「极差」= max-min。全部接近 0 就是烘了一个静止姿势。 */
  let moving = 0;
  let maxSpread = 0;
  for (const track of clip.tracks) {
    const v = track.values;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < v.length; i += 1) {
      if (v[i] < lo) lo = v[i];
      if (v[i] > hi) hi = v[i];
    }
    const spread = hi - lo;
    if (spread > 1e-4) moving += 1;
    if (spread > maxSpread) maxSpread = spread;
  }
  console.log(`  有变化的轨道 ${moving}/${clip.tracks.length}   最大极差 ${maxSpread.toFixed(4)}`);
  if (moving === 0) console.log("  ✗ clip 是静止的 —— 骨骼绑了但没动作");

  /* ── 判据 B：运行时路径能不能驱动克隆体 ──
     完全照抄 enemy.js 的做法：套 holder → SkeletonUtils.clone → mixer。
     任何一步和产品代码不一致，这个判据就在说谎。 */
  const root = gltf.scene;
  const holder = new THREE.Group();
  holder.add(root);

  const inst = cloneSkinned(holder);
  const mixer = new THREE.AnimationMixer(inst);
  mixer.clipAction(clip).play();

  // 找一根远端骨头：手最能反映 idle 的呼吸/摆动
  let probe = null;
  inst.traverse((o) => {
    if (!probe && (o.name === "R_Hand" || o.name === "L_Hand")) probe = o;
  });
  if (!probe) inst.traverse((o) => { if (!probe && o.isBone) probe = o; });

  if (!probe) {
    console.log("  ✗ 克隆体里找不到任何骨骼 —— 克隆丢了骨架");
    continue;
  }

  const sample = (t) => {
    mixer.setTime(t);
    inst.updateWorldMatrix(true, true);
    return probe.getWorldPosition(new THREE.Vector3());
  };

  const a = sample(0);
  const b = sample(clip.duration * 0.5);
  const d = a.distanceTo(b);
  console.log(`  探针骨骼 "${probe.name}"  t=0 → t=${(clip.duration * 0.5).toFixed(2)}s 位移 ${d.toFixed(5)}`);

  // 顺带确认蒙皮网格真的重新绑定到了克隆出来的骨架上
  let skinned = 0;
  let rebound = 0;
  inst.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    skinned += 1;
    // 克隆正确时，蒙皮引用的骨头必须是克隆体内部的那些
    const bone = o.skeleton.bones[0];
    let inside = false;
    inst.traverse((n) => { if (n === bone) inside = true; });
    if (inside) rebound += 1;
  });
  console.log(`  蒙皮网格 ${skinned} 个，其中骨架指向克隆体的 ${rebound} 个`);

  if (d > 1e-4 && rebound === skinned && skinned > 0) console.log("  ✓ 动画链路成立");
  else if (rebound !== skinned) console.log("  ✗ 克隆后蒙皮仍指向原骨架（SkeletonUtils.clone 没生效）");
  else if (d <= 1e-4) console.log("  ✗ mixer 没驱动骨骼");
}
console.log("");
