/**
 * 校验残影（src/vfx.js 的 Afterimage）的矩阵推导。
 *
 * ── 为什么必须单独验 ──
 * 残影的正确性全压在一条推导上：
 *
 *     world = matrixWorld · bindMatrixInverse · Σ wᵢ·boneMatricesᵢ · bindMatrix · v
 *
 * 而 AttachedBindMode 每帧令 bindMatrixInverse = matrixWorld⁻¹，两者相消 ——
 * 于是蒙皮结果**只由骨骼矩阵决定，和网格自身的变换无关**。残影就是靠这条
 * 才能挂在场景根上却和角色严丝合缝。
 *
 * 这条推导上次已经骗过我一次：「按 5 没反应，只震了一下屏」就是它
 * （裂变重组把网格搬走了，但 attached 模式把搬移整个抵消掉了）。当时 5 条
 * 编排判据全部通过，bug 藏在矩阵层谁也没看见。所以这次先验矩阵层。
 *
 * ── 用合成骨架而不是真资产 ──
 * 要验的是 three.js 的**API 契约**（三条），和资产无关：
 *   1. Skeleton(bones, boneInverses) 复用同一批 Bone 对象 → 会跟着活体动
 *   2. 把 update() 换成空函数 + 手动拷 boneMatrices → 姿势冻住
 *   3. 挂在场景根 + attached 模式 + 沿用源 bindMatrix → 和源逐点重合
 * 两根骨头四个顶点就能把这三条验干净，而且换 three.js 版本时跑得起来。
 *
 * 用法: node scripts/verify-afterimage.mjs
 */

import * as THREE from "three";

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

/* ---------------------------------------------------------------- 造一个骨架
 * 两根骨头串起来，四个顶点分别绑在两根骨头上。
 * 网格挂在一个被缩放+平移过的父节点下 —— 必须这样，否则 matrixWorld = I，
 * 「attached 模式抵消 matrixWorld」这条根本没被考验到。 */
function buildRig() {
  const root = new THREE.Group();
  root.position.set(3, 0, -2);
  root.scale.setScalar(1.804);          // 和游戏里的 modelScale 一致

  const b0 = new THREE.Bone();
  const b1 = new THREE.Bone();
  b1.position.y = 1;
  b0.add(b1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -0.2, 0, 0, 0.2, 0, 0, -0.2, 1, 0, 0.2, 1, 0,
  ], 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([
    0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ], 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ], 4));

  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  root.add(b0);
  root.add(mesh);
  const skeleton = new THREE.Skeleton([b0, b1]);
  return { root, mesh, skeleton, bones: [b0, b1] };
}

/* bind() 必须在 root 进了场景**并且**世界矩阵算过之后调。
 *
 * 不传 bindMatrix 时，bind() 内部只对网格自己调 updateMatrixWorld(true)，
 * 而 Object3D 的实现是 matrixWorld = parent.matrixWorld · matrix ——
 * 父节点的 matrixWorld 此刻还没算过（是单位矩阵），于是 bindMatrix 也成了单位矩阵。
 * 第一版就是这么写的，结果 bindMatrix = I 让「attached 与 detached 的差别」
 * 整个消失（差一个 bindMatrix⁻¹ = I 等于不差），反证测出 0.000 —— 判据退化成永真。
 * 真资产不会这样：GLTFLoader 是在整棵场景图建好之后才绑的。
 * 下面那条 bindMatrix ≠ I 的断言就是防这个退化再发生。 */

/**
 * 复刻 GPU 的蒙皮公式（three.js 的 skinning_vertex.glsl + project_vertex.glsl）。
 * 这里必须自己写，不能用 SkinnedMesh.applyBoneTransform —— 那个函数读的是
 * bones[i].matrixWorld（活体骨骼），会绕过 boneMatrices，也就绕过了"冻结"，
 * 于是无论冻没冻都算出同一个结果，判据变成永真。
 */
function skinnedWorldPositions(mesh) {
  const g = mesh.geometry;
  const pos = g.attributes.position;
  const si = g.attributes.skinIndex;
  const sw = g.attributes.skinWeight;
  const bm = mesh.skeleton.boneMatrices;
  const out = [];
  const m = new THREE.Matrix4();
  for (let v = 0; v < pos.count; v += 1) {
    const base = new THREE.Vector3().fromBufferAttribute(pos, v).applyMatrix4(mesh.bindMatrix);
    const acc = new THREE.Vector3();
    for (let k = 0; k < 4; k += 1) {
      const w = sw.getComponent(v, k);
      if (w === 0) continue;
      const bi = si.getComponent(v, k);
      m.fromArray(bm, bi * 16);
      acc.addScaledVector(base.clone().applyMatrix4(m), w);
    }
    out.push(acc.applyMatrix4(mesh.bindMatrixInverse).applyMatrix4(mesh.matrixWorld));
  }
  return out;
}

const maxDiff = (a, b) => Math.max(...a.map((p, i) => p.distanceTo(b[i])));

/** vfx.js 的 snap() 里那段截断拷贝，抽出来给下面几处共用（判据必须和产品代码同源） */
function copyPose(into, from) {
  const n = Math.min(from.length, into.length);
  into.set(n === from.length ? from : from.subarray(0, n));
}

/* ---------------------------------------------------------------- 开始 */
const { root, mesh, skeleton, bones } = buildRig();
const scene = new THREE.Scene();
scene.add(root);
scene.updateMatrixWorld(true);      // 先把父链的世界矩阵算出来，再绑（见上）
mesh.bind(skeleton);

ok(
  !mesh.bindMatrix.equals(new THREE.Matrix4()),
  "源网格的 bindMatrix 不是单位矩阵（防判据退化，见上方注释）",
  `平移 ${mesh.bindMatrix.elements.slice(12, 15).map((x) => x.toFixed(2)).join(",")}`
);

// 摆一个姿势（"第 T 帧"）
bones[0].rotation.z = 0.4;
bones[1].rotation.z = -0.7;
scene.updateMatrixWorld(true);
mesh.skeleton.update();
const poseT = skinnedWorldPositions(mesh);

/* ── 按 Afterimage 的做法造 ghost ── */
const frozen = new THREE.Skeleton(mesh.skeleton.bones, mesh.skeleton.boneInverses);
frozen.update = () => {};
const ghost = new THREE.SkinnedMesh(mesh.geometry, new THREE.MeshBasicMaterial());
ghost.bind(frozen, mesh.bindMatrix);
scene.add(ghost);                       // 挂在场景根上，自身不做任何变换
scene.updateMatrixWorld(true);
copyPose(frozen.boneMatrices, mesh.skeleton.boneMatrices);   // 拍快照

ok(
  ghost.bindMode === THREE.AttachedBindMode,
  "ghost 用的是 AttachedBindMode（默认值，推导的前提）",
  ghost.bindMode
);
ok(
  ghost.matrixWorld.equals(new THREE.Matrix4()),
  "ghost 的 matrixWorld 是单位矩阵（挂在场景根、不做变换）"
);
ok(
  !mesh.matrixWorld.equals(new THREE.Matrix4()),
  "源网格的 matrixWorld **不是**单位矩阵 —— 否则这条判据是永真的"
);

const ghostT = skinnedWorldPositions(ghost);
ok(maxDiff(poseT, ghostT) < 1e-6, "快照那一刻 ghost 与源逐点重合", `最大偏差 ${maxDiff(poseT, ghostT).toExponential(2)}`);

/* ── 把活体推进到"下一帧"，ghost 必须原地不动 ── */
bones[0].rotation.z = -0.9;
bones[1].rotation.z = 1.2;
root.position.x += 5;                   // 角色同时也走了一段
scene.updateMatrixWorld(true);
mesh.skeleton.update();
frozen.update();                        // 空函数；真实渲染里 three.js 会调它

const poseNext = skinnedWorldPositions(mesh);
const ghostAfter = skinnedWorldPositions(ghost);

ok(maxDiff(poseT, poseNext) > 0.3, "源网格确实动了（对照，否则冻结判据没意义）", `位移 ${maxDiff(poseT, poseNext).toFixed(3)}`);
ok(maxDiff(poseT, ghostAfter) < 1e-6, "ghost 冻在快照姿势不动", `漂移 ${maxDiff(poseT, ghostAfter).toExponential(2)}`);

/* ── 回归：源骨架已经补齐过 boneTexture、ghost 还没有 ──
 *
 * 这条是**线上抓到的真 bug**，第一版合成测试完全测不出来：
 * computeBoneTexture() 会把 boneMatrices 换成补齐到方形纹理的更大数组
 * （2 骨 → 32 float 补成 4×4×4 = 64；真资产 41 骨 → 656 补成 1024）。
 * 源网格每帧都渲染，早被补齐；ghost 拍第一张快照前一直 visible=false，
 * 从没进过渲染器，还是原始长度。整个数组 set 过去就是大往小拷 → RangeError。
 * 单测里两边都没进渲染器、都没补齐，所以一路绿灯，直到无头截图里炸出来。 */
mesh.skeleton.computeBoneTexture();          // 模拟「源被渲染过一帧」
mesh.skeleton.update();
ok(
  mesh.skeleton.boneMatrices.length > frozen.boneMatrices.length,
  "构造出源已补齐、ghost 未补齐的长度差（这条不成立则回归判据无效）",
  `源 ${mesh.skeleton.boneMatrices.length} vs ghost ${frozen.boneMatrices.length}`
);
let threw = null;
try {
  copyPose(frozen.boneMatrices, mesh.skeleton.boneMatrices);   // vfx.js 里的同一段
} catch (error) {
  threw = error;
}
ok(!threw, "长度不等时截断拷贝不抛异常", threw ? String(threw.message) : "");
ok(
  maxDiff(skinnedWorldPositions(mesh), skinnedWorldPositions(ghost)) < 1e-6,
  "截断拷贝之后 ghost 仍与源逐点重合（补齐部分是尾部填充，不影响语义）"
);

/* ── 反证：不覆盖 update() 会怎样 ── */
const naive = new THREE.Skeleton(mesh.skeleton.bones, mesh.skeleton.boneInverses);
const naiveGhost = new THREE.SkinnedMesh(mesh.geometry, new THREE.MeshBasicMaterial());
naiveGhost.bind(naive, mesh.bindMatrix);
scene.add(naiveGhost);
scene.updateMatrixWorld(true);
copyPose(naive.boneMatrices, mesh.skeleton.boneMatrices);
bones[0].rotation.z = 0.15;             // 再动一下
scene.updateMatrixWorld(true);
naive.update();                         // 没被覆盖，会重算
const naiveAfter = skinnedWorldPositions(naiveGhost);
const naiveBefore = skinnedWorldPositions(mesh);   // mesh 的 boneMatrices 还是上一帧的
ok(
  maxDiff(naiveBefore, naiveAfter) > 1e-4,
  "反证：不覆盖 update() 的克隆骨架**跟着活体动**（所以必须覆盖）",
  `漂移 ${maxDiff(naiveBefore, naiveAfter).toExponential(2)}`
);

/* ── 反证：改成 DetachedBindMode 就会飞掉 ── */
const det = new THREE.Skeleton(mesh.skeleton.bones, mesh.skeleton.boneInverses);
det.update = () => {};
const detGhost = new THREE.SkinnedMesh(mesh.geometry, new THREE.MeshBasicMaterial());
detGhost.bindMode = THREE.DetachedBindMode;
detGhost.bind(det, mesh.bindMatrix);
scene.add(detGhost);
scene.updateMatrixWorld(true);
mesh.skeleton.update();
copyPose(det.boneMatrices, mesh.skeleton.boneMatrices);
const live = skinnedWorldPositions(mesh);
const detOut = skinnedWorldPositions(detGhost);
ok(
  maxDiff(live, detOut) > 0.5,
  "反证：换成 DetachedBindMode 位置会明显偏掉（多出一个 bindMatrix⁻¹）",
  `偏差 ${maxDiff(live, detOut).toFixed(3)}`
);

console.log(
  FAIL.length
    ? `\n✗ ${FAIL.length} 条不通过：${FAIL.join(" / ")}`
    : "\n✓ 残影矩阵推导全部通过（含 3 条反证）"
);
process.exit(FAIL.length ? 1 : 0);
