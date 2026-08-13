import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 解体—旋涡—重组（裂变恢复）。
 *
 * 编排照搬 tools/vortex-handoff/build_mecha_vortex_action.py 的那套 Blender 版本
 * （24fps / 240 帧 / 10 秒闭环），包括每一段的半径、高度、圈数和缓动。
 * 那份实现里最重要的一条硬约束原样保留：
 *
 *   **零件必须先在身体外把朝向转正，然后保持旋转不变、只做直线吸附。**
 *   一边穿过身体一边旋转会出现扭曲的「麻花」中间态。
 *
 * 所以第 148 帧（本文件里的 CONVERGE_END）零件的旋转就已经等于最终姿态，
 * 148→165 只剩平移。这一点在代码里是硬编码的，不是插值出来的巧合。
 *
 * ── 为什么不用刚体近似 ──
 * 14 个部件在 mecha-split.glb 里是共用一套骨架的 SkinnedMesh。要让它们像碎块
 * 一样飞，最容易想到的是「取主导骨骼的世界矩阵，把部件当刚体摆过去」——
 * 但那在触发瞬间会和活体网格有可见错位（蒙皮是多骨加权的，单骨刚体化不等价）。
 *
 * 这里的做法是：**冻结骨架**（触发后不再更新骨骼），然后**直接改写每个部件网格的
 * 世界矩阵**，让它等于「想要的刚体位移 D」乘上它原本的 bindMatrix。
 *
 * ── three.js 蒙皮的世界矩阵到底怎么参与 ──
 * 着色器里实际算的是
 *
 *     world = matrixWorld × bindMatrixInverse × Σ w·boneWorld·boneInverse × bindMatrix × v
 *
 * 而 SkinnedMesh.updateMatrixWorld 每帧都会重写 bindMatrixInverse：
 *   attached → inverse(matrixWorld)   ⟹ 和左边的 matrixWorld 抵消，**网格自己的变换完全无效**
 *   detached → inverse(bindMatrix)    ⟹ 生效的是 matrixWorld × bindMatrix⁻¹
 *
 * 这两条我都踩了一遍，症状截然不同、原因是同一处：
 *   1. 先按默认 attached 套了三层容器 → 容器每帧照常更新，零件纹丝不动地画在原位。
 *      表现是「按键没反应，只有震屏」。
 *   2. 改 detached 并**捕获** bindMatrixInverse = inverse(静止 matrixWorld) → 那个值
 *      活不过一帧就被上面第二行覆盖，实际变成 matrixWorld × 正确结果，凭空多乘一整个
 *      变换。表现是「零件特别大（多乘了 1.804 缩放）、朝右（多乘了 −90° yaw）、
 *      位置不对（多乘了平移）」。
 *
 * 所以最终方案：detached + **bindMatrix / bindMatrixInverse 一律不碰**，改为
 *
 *     mesh.matrixWorld := D × bindMatrix          （D = 世界空间的刚体位移）
 *
 * 代入上式：world = D × bindMatrix × bindMatrix⁻¹ × 静止结果 = D × 静止结果。
 * D = 单位矩阵时逐像素等于活体网格，交接零跳变。
 *
 * D 由编排给出：X = T(pos)·R(q)·T(−pivot) 在**角色局部系**（米、yaw 对齐），
 * 再共轭到世界系 D = M_pose · X · M_pose⁻¹。q = I 且 pos = pivot 时 X = I ⟹ D = I。
 *
 * 层级：root(恒等) → pose(角色 root 变换) → model(角色 model 变换) → 骨骼
 *       root(恒等) → holder_i(matrix = D·bindMatrix, matrixAutoUpdate=false) → 网格_i
 * 骨骼那一支必须带上角色的完整变换，因为「静止结果」整个是骨骼驱动的。
 */

/* ── 时间轴（原版 24fps 的帧号 ÷ 24）── */
const F = (frame) => frame / 24;
const T_HOLD = F(12);          // 1–12    保持触发瞬间的精确姿势
const T_FALL_MID = F(32);      // 13–32   轻柔掉落散开
const T_FALL_PRE = F(44);      // 32–44   落地前
const T_LAND = F(52);          // 44–52   落地
const T_PAUSE = F(68);         // 52–68   零件躺在地上暂停
const T_VORTEX0 = F(72);       // 68–72   起旋前的静止
const T_VORTEX1 = F(116);      // 72–116  数学旋涡：同向旋转上升，转两整圈
const T_CONVERGE = F(148);     // 120–148 向内收束，**并在身体外把朝向转正**
const T_SNAP_MID = F(156);     // 148–156 只做直线吸附（旋转已锁定）
const T_ASSEMBLY = F(165);     // 165     静态零件与活体骨架无缝交接
const DURATION = T_ASSEMBLY;

/* ── 编排常数（Blender 版原值，单位是米；那边模型也是 ~1.8 高）── */
const BODY_CENTER_Y = 0.78;    // 旋涡与外扩方向的参考中心
const SCATTER_R = [0.38, 0.92];
const ORBIT_R = [0.76, 0.86];  // 0.76 + 0.10 × ((i%4)/3)
const ORBIT_Y = [1.42, 1.62];  // 1.42 + 0.20 × (i/(n-1))
const VORTEX_TURNS = 2.0;
const CONVERGE_TURNS = 1.25;
const STANDOFF_TORSO = 0.10;   // 躯干体积大，站位留得近一些
const STANDOFF_LIMB = 0.18;
const GROUND_CLEARANCE = 0.025;

const smoothstep = (t) => {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/** 确定性 PRNG（mulberry32）。散开姿态每次触发都一样，便于复现和比对。 */
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (rng, lo, hi) => lo + rng() * (hi - lo);
const ONE = new THREE.Vector3(1, 1, 1);

/**
 * 身体外的「待装位」：零件在这里把朝向转正，然后只做直线吸附。
 *
 * 原版是 `base + outward × standOff`，outward 是「身体中心 → 零件」方向。
 * 但脚在最底下，它的 outward 几乎朝正下方 —— 实测让位之后脚底会跑到
 * −0.178m，**整只脚插进地面**。（Blender 版同样有这个问题，只是镜头没拍到。）
 *
 * 修法不是简单夹住 y —— 那样脚就完全没有让位量、失去「先在外面转正」的动作。
 * 而是把被地面挡住的让位量**转到水平方向**，距离不变，方向仍然朝外。
 */
export function preassemblyFor(basePos, half, isTorso, bodyCenterY = BODY_CENTER_Y, clearance = GROUND_CLEARANCE) {
  const standOff = isTorso ? STANDOFF_TORSO : STANDOFF_LIMB;
  const outward = basePos.clone().sub(new THREE.Vector3(0, bodyCenterY, 0));
  if (outward.lengthSq() < 1e-8) outward.set(0, 1, 0);
  outward.normalize();
  const target = basePos.clone().addScaledVector(outward, standOff);
  const floor = half + clearance;
  if (target.y >= floor) return target;
  const horizontal = new THREE.Vector3(outward.x, 0, outward.z);
  if (horizontal.lengthSq() < 1e-8) horizontal.set(1, 0, 0);
  horizontal.normalize();
  const shifted = basePos.clone().addScaledVector(horizontal, standOff);
  shifted.y = Math.max(shifted.y, floor);
  return shifted;
}

/**
 * 编排求值：给定零件描述与时间，写出该帧的位置与旋转。
 *
 * **纯函数，不碰任何 three.js 场景对象** —— 这样 scripts/verify-vortex.mjs 能拿
 * 合成的零件数据跑同一段代码去校验硬约束（148→165 只许平移、首末帧一致、不穿地）。
 * 校验脚本自己抄一份逻辑是绝对不行的：两边一漂移，校验就会在毫无提示的情况下变成假的。
 */
export function evaluatePart(part, t, pos, quat) {
  const { base, land, orbit } = part;

  if (t <= T_HOLD) {
    // 1–12：一动不动，保持触发瞬间
    pos.copy(base.pos);
    quat.identity();
    return;
  }

  if (t <= T_LAND) {
    // 13–52：轻柔掉落散开。原版在 32/44 两帧有中间键，这里照同样的形状分三段
    if (t <= T_FALL_MID) {
      const p = smoothstep((t - T_HOLD) / (T_FALL_MID - T_HOLD));
      const mid = base.pos.clone().lerp(land.pos, 0.42);
      mid.y += orbit.lift;
      pos.copy(base.pos).lerp(mid, p);
      quat.copy(base.quat).slerp(land.quat, 0.38 * p);
    } else if (t <= T_FALL_PRE) {
      const p = smoothstep((t - T_FALL_MID) / (T_FALL_PRE - T_FALL_MID));
      const mid = base.pos.clone().lerp(land.pos, 0.42);
      mid.y += orbit.lift;
      const pre = land.pos.clone();
      pre.y += 0.055;
      pos.copy(mid).lerp(pre, p);
      const a = base.quat.clone().slerp(land.quat, 0.38);
      const b = base.quat.clone().slerp(land.quat, 0.9);
      quat.copy(a).slerp(b, p);
    } else {
      const p = smoothstep((t - T_FALL_PRE) / (T_LAND - T_FALL_PRE));
      const pre = land.pos.clone();
      pre.y += 0.055;
      pos.copy(pre).lerp(land.pos, p);
      quat.copy(base.quat).slerp(land.quat, 0.9 + 0.1 * p);
    }
    return;
  }

  if (t <= T_VORTEX0) {
    // 52–72：零件躺在地上，这段静止是整套演出的呼吸点，别删
    pos.copy(land.pos);
    quat.copy(land.quat);
    return;
  }

  if (t <= T_VORTEX1) {
    // 72–116：数学旋涡。同向转两整圈，半径由散落半径过渡到轨道半径，同时上升
    const p = smoothstep((t - T_PAUSE) / (T_VORTEX1 - T_PAUSE));
    const theta = land.angle + Math.PI * 2 * VORTEX_TURNS * p;
    const radius = land.radius * (1 - p) + orbit.radius * p;
    const y = land.pos.y * (1 - p) + orbit.y * p;
    pos.set(radius * Math.cos(theta), y, -radius * Math.sin(theta));
    quat.copy(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 2 * VORTEX_TURNS * p))
      .multiply(land.quat);
    return;
  }

  const orbitTheta = land.angle + Math.PI * 2 * VORTEX_TURNS;
  const orbitQuat = new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 2 * VORTEX_TURNS)
    .multiply(land.quat);

  if (t <= T_CONVERGE) {
    /* 120–148：向内收束，**并把朝向转正**。
     * 这一段结束时 quat 必须精确等于 base.quat（= 单位四元数），
     * 因为下一段只允许平移。slerp 的终点就是它，别加任何额外旋转。 */
    const p = smoothstep((t - T_VORTEX1) / (T_CONVERGE - T_VORTEX1));
    const theta = orbitTheta + Math.PI * 2 * CONVERGE_TURNS * p;
    const radius = orbit.radius * (1 - p) + 0.045 * p;
    const y = orbit.y * (1 - p) + (base.pos.y + 0.08) * p;
    const spiral = new THREE.Vector3(radius * Math.cos(theta), y, -radius * Math.sin(theta));
    pos.copy(spiral).lerp(part.preassembly, p);
    const spinning = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 2 * CONVERGE_TURNS * p)
      .multiply(orbitQuat);
    quat.copy(spinning).slerp(base.quat, p);
    return;
  }

  /* 148–165：**只有直线吸附，旋转锁死**。
     * 这是整套演出唯一不能违反的约束：一边穿过身体一边旋转会出现「麻花」。 */
  quat.copy(base.quat);
  const p = t <= T_SNAP_MID
    ? 0.62 * smoothstep((t - T_CONVERGE) / (T_SNAP_MID - T_CONVERGE))
    : 0.62 + 0.38 * smoothstep((t - T_SNAP_MID) / (T_ASSEMBLY - T_SNAP_MID));
  pos.copy(part.preassembly).lerp(base.pos, p);
  }

/**
 * 世界空间的刚体位移 D。
 *
 *   X = T(pos)·R(q)·T(−pivot)   角色局部系里「绕自身中心转、再搬到 pos」
 *   D = M_pose · X · M_pose⁻¹   共轭到世界系
 *
 * q = I 且 pos = pivot 时 X = I ⟹ **D = I**，这是交接零跳变的充要条件。
 * D 里绝不能出现缩放：模型缩放全在骨骼那一支，混进 D 就是「零件特别大」那个 bug。
 *
 * 导出是为了让 scripts/verify-vortex.mjs 校验矩阵这一层 —— 两个已知 bug 都藏在这里，
 * 而当时的校验只覆盖了编排数值，矩阵层完全没判据。
 */
export function composeDelta(poseMatrix, poseInverse, pivot, pos, quat, out, scratch) {
  const t = scratch ?? new THREE.Matrix4();
  out.compose(pos, quat, ONE);
  out.multiply(t.makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  out.premultiply(poseMatrix).multiply(poseInverse);
  return out;
}

export class VortexRebuild {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = "vortex-root";
    this.root.visible = false;
    scene.add(this.root);

    this.parts = [];       // { mesh, holder, bindMatrix, pivot, half, base, land, orbit, preassembly }
    this.loaded = false;
    this.loading = null;
    this.active = false;
    this.time = 0;
    this.speed = 1.5;      // 原版 6.9 秒偏长，游戏里默认加速到约 4.6 秒
    this.onHandoff = null;

    // 每帧复用，避免 14 个部件 × 60fps 的临时对象
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._m = new THREE.Matrix4();
    this._t = new THREE.Matrix4();
  }

  /** 懒加载：5.5MB 的拆分模型不该拖慢开局，第一次用到再拉 */
  load(url = "/models/mecha-split.glb") {
    if (this.loaded) return Promise.resolve(true);
    if (this.loading) return this.loading;
    this.loading = new Promise((resolve) => {
      new GLTFLoader().load(
        url,
        (gltf) => {
          this.#build(gltf);
          this.loaded = true;
          resolve(true);
        },
        undefined,
        (error) => {
          console.warn("[vortex] 拆分模型加载失败，裂变重组不可用:", error);
          resolve(false);
        }
      );
    });
    return this.loading;
  }

  #build(gltf) {
    this.model = gltf.scene;
    // 骨骼分支：root(恒等) → pose(角色 root) → model(角色 model) → 骨骼
    this.pose = new THREE.Group();
    this.pose.name = "vortex-pose";
    this.root.add(this.pose);
    this.pose.add(this.model);
    this.model.updateWorldMatrix(true, true);

    const meshes = [];
    this.model.traverse((o) => {
      if (o.isSkinnedMesh) {
        o.castShadow = true;
        o.frustumCulled = false;   // 零件会飞到包围盒外，剔除会闪
        meshes.push(o);
      }
    });
    // 名字排序：让「第几个零件」稳定，编排里的 index 才可复现
    meshes.sort((a, b) => a.name.localeCompare(b.name));

    for (const mesh of meshes) {
      const holder = new THREE.Group();
      holder.name = `vx-${mesh.name}`;
      // 手写矩阵：holder.matrix 就是最终世界矩阵，所以 root 必须保持恒等
      holder.matrixAutoUpdate = false;
      this.root.add(holder);
      holder.add(mesh);
      // 网格自身局部变换清成恒等（它本来就被算进 bindMatrix 了），
      // 这样 mesh.matrixWorld === holder.matrix
      mesh.matrixAutoUpdate = false;
      mesh.matrix.identity();
      mesh.bindMode = THREE.DetachedBindMode;
      this.parts.push({
        mesh, holder,
        bindMatrix: mesh.bindMatrix.clone(),
        pivot: new THREE.Vector3(),
        half: this.#partHalfExtent(mesh),
      });
    }
    console.info(`[vortex] 拆分模型就绪：${this.parts.length} 个零件`);
  }

  /**
   * 部件中心（**世界坐标**）。取几何包围盒中心，按主导骨骼的绑定变换搬到当前位置。
   * 只用来当旋转枢轴，不需要精确 —— 只要落在部件内部就行。
   */
  #partCenter(mesh) {
    const geometry = mesh.geometry;
    geometry.computeBoundingBox();
    const center = geometry.boundingBox.getCenter(new THREE.Vector3());
    const joint = this.#dominantJoint(mesh);
    if (joint < 0) return center;
    const bone = mesh.skeleton.bones[joint];
    const bind = mesh.skeleton.boneInverses[joint];
    return center.applyMatrix4(bind).applyMatrix4(bone.matrixWorld);
  }

  #partHalfExtent(mesh) {
    mesh.geometry.computeBoundingBox();
    const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    return Math.max(size.x, size.y, size.z) * 0.5;
  }

  /** 权重总和最大的那根骨 */
  #dominantJoint(mesh) {
    const index = mesh.geometry.attributes.skinIndex;
    const weight = mesh.geometry.attributes.skinWeight;
    if (!index || !weight) return -1;
    const total = new Map();
    for (let v = 0; v < index.count; v += 1) {
      for (let k = 0; k < 4; k += 1) {
        const w = weight.getComponent(v, k);
        if (w <= 0) continue;
        const j = index.getComponent(v, k);
        total.set(j, (total.get(j) ?? 0) + w);
      }
    }
    let best = -1;
    let bestW = -1;
    for (const [j, w] of total) if (w > bestW) { bestW = w; best = j; }
    return best;
  }

  /**
   * 触发。把活体角色当前的骨骼姿态复制到拆分骨架上冻结，然后开始编排。
   * 返回 false = 模型还没加载好。
   */
  trigger(character) {
    if (!this.loaded || this.active || !this.parts.length) return false;

    /* 1. 姿态分支对齐到角色。root 必须保持恒等 —— 部件的 holder 是手写世界矩阵。 */
    this.root.position.set(0, 0, 0);
    this.root.quaternion.identity();
    this.root.scale.setScalar(1);
    this.pose.position.copy(character.root.position);
    this.pose.quaternion.copy(character.root.quaternion);
    this.model.position.copy(character.model.position);
    this.model.quaternion.copy(character.model.quaternion);
    this.model.scale.copy(character.model.scale);

    // 2. 复制骨骼姿态并冻结（之后不再更新骨骼，所以交接时姿势必然一致）
    const skeleton = this.parts[0].mesh.skeleton;
    for (const bone of skeleton.bones) {
      const live = character.bones.get(bone.name);
      if (!live) continue;
      bone.position.copy(live.position);
      bone.quaternion.copy(live.quaternion);
      bone.scale.copy(live.scale);
    }
    this.root.updateWorldMatrix(true, true);

    /* 3. 编排坐标系：**角色局部系**（原点在脚下、yaw 对齐、单位是米）。
     * pose 只有位置和 yaw、没有缩放，所以它的逆矩阵把世界坐标换算过来仍是米。 */
    this.poseMatrix = this.pose.matrixWorld.clone();
    this.poseInverse = this.poseMatrix.clone().invert();

    const rng = makeRandom(20260811);
    const count = this.parts.length;
    this.parts.forEach((part, index) => {
      part.pivot.copy(this.#partCenter(part.mesh)).applyMatrix4(this.poseInverse);
      part.base = { pos: part.pivot.clone(), quat: new THREE.Quaternion() };

      const angle = (Math.PI * 2 * index) / count + between(rng, -0.18, 0.18);
      const radius = between(rng, SCATTER_R[0], SCATTER_R[1]);
      const scatterQuat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(between(rng, -0.85, 0.85), angle + between(rng, -0.45, 0.45), between(rng, -0.85, 0.85), "XYZ")
      );
      // 落地高度：让部件的最低点大致贴地。半径按**世界米制**算 —— 几何包围盒是
      // 模型单位（模型原高约 1.0），忘乘缩放会让所有零件陷进地面一半
      const landY = part.half * character.modelScale + GROUND_CLEARANCE;
      part.land = {
        pos: new THREE.Vector3(radius * Math.cos(angle), landY, -radius * Math.sin(angle)),
        quat: scatterQuat,
        radius,
        angle,
      };
      part.orbit = {
        radius: ORBIT_R[0] + (ORBIT_R[1] - ORBIT_R[0]) * ((index % 4) / 3),
        y: ORBIT_Y[0] + (ORBIT_Y[1] - ORBIT_Y[0]) * (index / Math.max(1, count - 1)),
        lift: 0.11 + 0.02 * (index % 3),
      };
      // 身体外的待装位（含地面保护，见 preassemblyFor 的注释）
      part.preassembly = preassemblyFor(
        part.base.pos, part.half * character.modelScale, /Torso/i.test(part.mesh.name)
      );
      this.#place(part, 0);
    });

    this.time = 0;
    this.reported = false;
    this.active = true;
    this.root.visible = true;
    return true;
  }

  /** 推进编排。返回 false 表示已经结束（调用方应恢复角色控制）。 */
  update(dt) {
    if (!this.active) return false;
    this.time += dt * this.speed;
    const t = this.time;

    if (t >= DURATION) {
      this.active = false;
      this.root.visible = false;
      if (this.onHandoff) this.onHandoff();
      return false;
    }

    for (const part of this.parts) this.#place(part, t);

    /* 自证日志：我看不到画面，所以在散布最大的那一刻把三件事量出来。
     * 「缩放」必须是 1.000 —— 那正是上一版翻车的地方（多乘了一个 1.804）。 */
    if (!this.reported && t >= T_PAUSE) {
      this.reported = true;
      this.root.updateWorldMatrix(true, true);
      const p = new THREE.Vector3();
      const col = new THREE.Vector3();
      let minY = Infinity;
      let maxR = 0;
      let maxScale = 0;
      for (const part of this.parts) {
        part.mesh.getWorldPosition(p);
        minY = Math.min(minY, p.y);
        maxR = Math.max(maxR, Math.hypot(p.x - this.pose.position.x, p.z - this.pose.position.z));
        const e = part.holder.matrix.elements;
        for (let c = 0; c < 3; c += 1) {
          col.set(e[c * 4], e[c * 4 + 1], e[c * 4 + 2]);
          maxScale = Math.max(maxScale, col.length());
        }
      }
      console.info(
        `[vortex] 实测：水平散布 ${maxR.toFixed(2)}m，最低零件 ${minY.toFixed(2)}m，` +
          `刚体缩放 ${maxScale.toFixed(3)}（必须 1.000；散布 <0.4 说明没生效）`
      );
    }
    return true;
  }

  #place(part, t) {
    evaluatePart(part, t, this._pos, this._quat);
    composeDelta(this.poseMatrix, this.poseInverse, part.pivot, this._pos, this._quat, this._m, this._t);
    part.holder.matrix.multiplyMatrices(this._m, part.bindMatrix);
    part.holder.matrixWorldNeedsUpdate = true;
  }

  /** 演出阶段名，给调试面板用 */
  get phase() {
    if (!this.active) return "";
    const t = this.time;
    if (t <= T_HOLD) return "定格";
    if (t <= T_LAND) return "解体掉落";
    if (t <= T_VORTEX0) return "落地静止";
    if (t <= T_VORTEX1) return "旋涡上升";
    if (t <= T_CONVERGE) return "收束转正";
    return "直线吸附";
  }

  get progress() {
    return this.active ? THREE.MathUtils.clamp(this.time / DURATION, 0, 1) : 0;
  }
}
