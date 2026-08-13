import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 可装配武器：平时背在背上，出招时握在手里。
 *
 * ── 为什么要一个「校准层」而不是直接挂上去 ──
 * 图生 3D 出来的模型，朝向、尺度、原点全是随机的：剑可能沿 Z 轴躺着、
 * 原点在剑身中央、长度是 1.7 个单位。直接 `hand.add(weapon)` 的结果一定是
 * 剑从手腕横着穿出去 —— 这条管线上已经吃过一次同类的亏（刀光拖尾的刀刃轴
 * 猜错，按 \ 键循环六个轴慢慢试）。
 *
 * 所以中间垫两层：
 *   socket（挂在骨骼上）→ align（把武器摆正）→ 武器网格
 * align 的参数**全部由 scripts/measure-weapon.mjs 从网格量出来**：
 * 主轴是哪个方向、剑尖在主轴的哪一头、握点在哪、原始多长。
 * 量出来的东西写死在 CALIBRATION 里，运行时不再猜。
 *
 * ── 两个插槽的姿态是设计决定，不是测量决定 ──
 * 背上：剑斜挎在背后，柄在右肩上方（这样"出鞘"是自然的向上抽）。
 * 手上：柄对准手骨原点，剑身沿手骨的前向。
 * 这两个是美术姿态，可以调；测量决定的是"怎么把剑摆正"，姿态决定的是"摆正之后放哪"。
 */

/* 由 measure-weapon.mjs 量出、填进来的数。改模型就重跑那个脚本。 */
const CALIBRATION = {
  axis: "X",          // 主轴（剑身长轴在模型局部空间的哪个轴）
  toTip: 1,           // 剑尖在主轴的正向还是负向
  length: 1,          // 原始长度，用来算缩放
  grip: [0, 0, 0],    // 握点的局部坐标
};

const TARGET_LENGTH = 1.55;   // 目标剑长（米）。角色 1.8m，这个长度是"重型阔剑"的观感

/* 背上插槽的姿态**意图**，写在角色坐标系里（+X 前 / +Y 上 / +Z 右）。
 * 意图 = 「剑身朝下、偏左、略微向后」，柄自然就在右肩上方。
 * 这两个常量是可以随手调的美术参数；把它们从骨骼局部空间里拿出来的意义在于
 * 调的时候看得懂 —— 局部欧拉角调起来是盲调。 */
const BACK_BLADE_DIR = new THREE.Vector3(-0.15, -0.86, -0.49);   // 指向剑尖
const BACK_OFFSET = new THREE.Vector3(-0.12, 0.02, 0.10);        // 稍微往后、往右挪

const AXIS_VEC = {
  X: new THREE.Vector3(1, 0, 0),
  Y: new THREE.Vector3(0, 1, 0),
  Z: new THREE.Vector3(0, 0, 1),
};

export class Weapon {
  /**
   * @param calibration 覆盖 CALIBRATION 的测量值（由 weapon.meta.json 提供）
   */
  constructor(calibration = null) {
    this.calibration = { ...CALIBRATION, ...(calibration ?? {}) };
    this.loaded = false;
    this.loading = null;
    this.state = "back";        // 'back' | 'hand'
    this.blend = 0;             // 0 = 完全在背上，1 = 完全在手上
    this.model = null;
    this.socket = new THREE.Group();
    this.socket.name = "weapon-socket";
    this.align = new THREE.Group();
    this.align.name = "weapon-align";
    this.socket.add(this.align);
    this.backBone = null;
    this.handBone = null;
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
  }

  load(url = "/models/weapon.glb", metaUrl = "/models/weapon.meta.json") {
    if (this.loaded) return Promise.resolve(true);
    if (this.loading) return this.loading;
    this.loading = Promise.all([
      new Promise((res, rej) => new GLTFLoader().load(url, res, undefined, rej)),
      // 校准数据缺了不致命：退回内置的 CALIBRATION（多半会歪，但不会崩）
      fetch(metaUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
      .then(([gltf, meta]) => {
        if (meta) this.calibration = { ...this.calibration, ...meta };
        this.#build(gltf);
        this.loaded = true;
        return true;
      })
      .catch((error) => {
        console.warn("[weapon] 加载失败，武器不可用:", error);
        return false;
      });
    return this.loading;
  }

  #build(gltf) {
    this.model = gltf.scene;
    this.model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = false;
      }
    });

    /* 摆正：把量出来的主轴转到 +X（模型局部的"前"），握点移到原点，再缩放到目标长度。
     *
     * 顺序很要紧 —— 先缩放再旋转，还是先旋转再缩放，结果不一样。这里用
     * align.scale + 一个内层 group 承担"旋转 + 平移握点"，把两件事分开，
     * 免得把缩放揉进旋转矩阵里之后再也看不懂。 */
    const { axis, toTip, length, grip } = this.calibration;
    const inner = new THREE.Group();
    inner.name = "weapon-oriented";
    inner.add(this.model);

    // 主轴 → +X。toTip 为 -1 时先反向，保证剑尖朝 +X
    const from = AXIS_VEC[axis].clone().multiplyScalar(toTip >= 0 ? 1 : -1);
    inner.quaternion.setFromUnitVectors(from, AXIS_VEC.X);
    // 握点移到原点（在旋转之后的空间里算，所以要把 grip 一起转过去）
    const g = new THREE.Vector3().fromArray(grip).applyQuaternion(inner.quaternion);
    this.model.position.sub(new THREE.Vector3().fromArray(grip));
    void g;

    /* 缩放**不能**在这里定。
     *
     * 插槽挂在骨骼上，而骨骼在 character.model 里面，那一层带着把模型归一化到
     * 1.8m 的缩放（实测 ×1.804）。如果这里直接写 TARGET/length，最终世界尺寸
     * 会再乘一遍父链的缩放 —— 第一版就是这样，剑长到了 2.8m，比角色还高一头。
     *
     * 所以缩放留到 #pose 里算：那时候父节点已经确定，可以把它的世界缩放除掉。
     * 而且左右手/脊椎的世界缩放不一定相同，按父节点算才是对的。 */
    this.align.add(inner);
    this.oriented = inner;
    this._parentScale = new Map();

    console.info(
      `[weapon] 就绪：主轴 ${axis}${toTip >= 0 ? "+" : "-"} · 原长 ${length.toFixed(3)}` +
        ` → 目标长 ${TARGET_LENGTH}m · 握点 (${grip.map((n) => n.toFixed(3)).join(", ")})`
    );
  }

  /** 绑定骨骼。背部插槽用脊椎/胸骨，手部用右手 */
  attach(character) {
    if (!this.loaded || !character) return false;
    /* 骨骼名照**实际清单**写，不猜。
     * 第一版写的是 Spine2 / Spine1 / Spine / Chest 四个猜测，全都不匹配 ——
     * 这套骨架用的是 Spine01 / Spine02（两位数字后缀）。
     * 实际清单：Root Hip Pelvis Waist Spine01 Spine02 NeckTwist01/02 Head
     *          L/R_Clavicle Upperarm Forearm Hand + 一堆 Twist 辅助骨。
     * 别名仍然留几个，是为了换模型时不至于直接崩；但第一个候选必须是真名。 */
    const bones = character.bones;
    this.backBone =
      bones.get("Spine02") ?? bones.get("Spine01") ?? bones.get("Waist") ?? bones.get("Chest") ?? null;
    this.handBone = bones.get("R_Hand") ?? null;
    // 模型层的世界旋转：角色系的意图向量要先经过它才是世界方向
    character.model.updateWorldMatrix(true, false);
    this.modelQuat = character.model.getWorldQuaternion(new THREE.Quaternion());
    if (!this.backBone || !this.handBone) {
      console.warn(
        `[weapon] 缺骨骼：back=${this.backBone?.name ?? "无"} hand=${this.handBone?.name ?? "无"}` +
          `（可用：${[...bones.keys()].slice(0, 12).join(", ")}…）`
      );
      return false;
    }
    /* **不要**在这里 add —— 挂父节点这件事只能由 #pose 做。
     * 第一版在这里先 add 了一次，于是 #pose 里 `socket.parent !== parent`
     * 判为假，整个分支被跳过，而缩放补偿就写在那个分支里 ——
     * 结果剑是原始尺寸 × 骨骼缩放 = 3.4 米，比角色还高一倍。
     * 「初始化时顺手做一半，剩下一半交给 update」是这种 bug 的标准配方。 */
    this.#pose(0);
    return true;
  }

  /**
   * 把「角色坐标系里的一个向量」换算到某根骨骼的局部空间。
   *
   * 角色坐标系 = character.model 的空间：+X 是模型前向、+Y 上、+Z 是模型右侧
   * （见 character.js 里 modelYawOffset 那段实测记录）。
   * asPosition = true 时还要把父链缩放除掉，否则位移会被放大 1.8 倍 ——
   * 和剑长那个坑同一个来源。
   */
  #toBoneSpace(bone, vecInModel, asPosition) {
    bone.updateWorldMatrix(true, false);
    const boneQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const modelQ = this.modelQuat ?? new THREE.Quaternion();
    const v = new THREE.Vector3()
      .copy(vecInModel)
      .applyQuaternion(modelQ)
      .applyQuaternion(boneQ.invert());
    if (asPosition) v.multiplyScalar(this._parentScale.get(bone) ?? 1);
    return v;
  }

  /**
   * 姿态。blend 0 = 背上，1 = 手上。
   *
   * 中间态是**插值出来的**，而不是"到一半就换父节点" —— 换父节点那一帧
   * 位置会跳，因为两个骨骼的世界变换完全不同。这里的做法是：始终把 socket
   * 挂在**当前父骨骼**上，切换发生在 blend 跨过 0.5 的那一帧，而两侧的
   * 局部姿态是各自骨骼空间里的常量，跳变幅度只有一帧的插值差。
   */
  #pose(blend) {
    const b = THREE.MathUtils.clamp(blend, 0, 1);
    const wantHand = b > 0.5;
    const parent = wantHand ? this.handBone : this.backBone;
    if (this.socket.parent !== parent) {
      parent.add(this.socket);
      /* 把父骨骼的世界缩放除掉，剑才是真的 1.55m（见 #build 里那段说明）。
       * 每个父节点只量一次并缓存 —— 骨骼的世界缩放在整段游戏里是常量，
       * 动画只改旋转和位移。 */
      let inv = this._parentScale.get(parent);
      if (inv === undefined) {
        parent.updateWorldMatrix(true, false);
        const s = parent.getWorldScale(new THREE.Vector3());
        // 取三轴平均：骨骼理论上是等比缩放，取平均能容忍一点数值噪声
        const mean = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
        inv = 1 / Math.max(1e-6, mean);
        this._parentScale.set(parent, inv);
        console.info(
          `[weapon] 插槽 ${parent.name}：父链缩放 ×${mean.toFixed(3)} → 补偿 ×${inv.toFixed(3)}`
        );
      }
      this.align.scale.setScalar((TARGET_LENGTH / Math.max(1e-6, this.calibration.length)) * inv);
    }

    if (wantHand) {
      /* 手上：剑身沿手骨的**局部 +Y**。Blender 约定骨骼沿自身 +Y 生长，
       * 手骨的 +Y 就是"顺着手指往外"，剑接着手往外伸正是这个方向。
       * 这一条不需要反解 —— 它本来就是骨骼自己的轴。 */
      this.socket.position.set(0, 0.02, 0);
      this.socket.quaternion.setFromUnitVectors(AXIS_VEC.X, AXIS_VEC.Y);
    } else {
      /* 背上：斜挎在背后，柄在右肩上方、剑尖指左下 —— 这样"抽剑"是往右上抽，
       * 和右手的动作方向一致。
       *
       * ── 这里**不写欧拉角** ──
       * 第一版写的是 Euler(0.35, 0, 2.35)，纯猜，结果剑横在头顶上方。
       * 脊椎骨的局部轴朝哪我并不知道，而且换个骨架就会变。
       * 所以改成给**角色坐标系里的意图方向**（往下、偏左、偏后），
       * 再用骨骼的实际朝向反解出局部四元数：
       *     socketQuat = 把 +X 转到 (骨骼世界旋转)⁻¹ · (角色世界旋转) · 意图
       * 这样无论骨架的轴怎么定、角色转向哪，剑都斜在背上。 */
      this.socket.position.copy(this.#toBoneSpace(this.backBone, BACK_OFFSET, true));
      const dir = this.#toBoneSpace(this.backBone, BACK_BLADE_DIR, false).normalize();
      this.socket.quaternion.setFromUnitVectors(AXIS_VEC.X, dir);
    }
    this.blend = b;
  }

  /**
   * 每帧推进。inHand = 玩法层判断"现在该不该握在手上"。
   * 用阻尼而不是硬切：连续攻击时不会在两个插槽之间抖。
   */
  update(dt, inHand) {
    if (!this.loaded || !this.socket.parent) return;
    const target = inHand ? 1 : 0;
    const k = 1 - Math.exp(-14 * dt);
    const next = this.blend + (target - this.blend) * k;
    // 只在跨过阈值或还没到位时重摆，省掉每帧写 quaternion
    const crossed = (this.blend > 0.5) !== (next > 0.5);
    if (crossed || Math.abs(next - target) > 1e-3) this.#pose(next);
    else this.blend = next;
    this.state = next > 0.5 ? "hand" : "back";
  }

  /**
   * 刀刃的世界位置（刀根、刀尖）。给刀光拖尾用。
   *
   * ── 这是接了真武器之后最大的一个副产品 ──
   * 原来的拖尾是从手骨局部轴**猜**一个虚拟刀刃方向，猜错就横着飞出去，
   * 只能按 \ 键循环六个轴试。现在有真网格了，刀尖就是"沿摆正后的 +X 走一个剑长"，
   * 不用猜。
   */
  bladeEnds(base = new THREE.Vector3(), tip = new THREE.Vector3()) {
    if (!this.loaded || !this.oriented) return null;
    this.oriented.getWorldPosition(base);
    // 摆正之后剑尖在局部 +X 方向、距离等于原长（缩放由父层承担）
    tip.set(this.calibration.length, 0, 0).applyMatrix4(this.oriented.matrixWorld);
    return { base, tip };
  }

  get visible() {
    return this.socket.visible;
  }

  set visible(on) {
    this.socket.visible = on;
  }
}
