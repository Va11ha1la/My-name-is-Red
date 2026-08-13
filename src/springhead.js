import * as THREE from "three";

/**
 * 齿轮佝的**弹簧头**。
 *
 * ── 为什么这个东西必须是程序化的，不能动捕 ──
 * 概念图（tools/mocap/bosses/belfry-front.png）里，它的头挂在一截**分节
 * 弹簧颈**上，从胸腔正面横伸出来。真人没有这个部位，所以：
 *   · 动捕拍不到 —— 演员的脖子不会伸长 1.5 米
 *   · 重定向也补不出来 —— BVH 里 Neck 只有旋转，没有"伸长"这个通道
 * 但骨架里**有**这几根骨头（实测 boss-belfry.glb 含 NeckTwist01 /
 * NeckTwist02 / Head），而它们在三条攻击 clip 里只被写了 rotation。
 * 于是弹簧伸缩走**骨骼位移和缩放**这两个 clip 从不碰的通道，
 * 叠在动捕之上，两者永不打架。
 *
 * 这和 boss.js 的 scaleBones 是同一条路子（那个也是写 clip 不碰的 scale），
 * 区别只是那个是静态的、这个每帧在动。
 *
 * ── 为什么弹簧是这场战斗的核心 ──
 * 弹簧天生带**压缩 → 蓄力 → 弹出 → 回弹**四个阶段，那正好是一次攻击的
 * 起手、预警、命中、收招。别的 Boss 要靠动画节奏传达这四段，
 * 齿轮佝**在身体上直接画出来** —— 玩家看到脖子在压缩，就知道要弹了，
 * 压得越紧弹得越远。这是"预警长在敌人身上而不是屏幕上"的最好例子
 * （用户明确要的就是这个感觉）。
 *
 * ── 三个阶段的时间来自招式表，不是这里定的 ──
 * 弹簧只负责"现在该伸多长"，什么时候压、什么时候弹由 boss.js 的状态机
 * 驱动（windup → strike → recover）。这样换招式节奏时不用碰这个文件。
 *
 * ── 只伸长是不够的，必须**同时前倾** ──
 * 实测颈链的静止生长方向是 **100% 纯 +Y**（`node scripts/probe-neck-axis.mjs`），
 * 而在人形骨架里颈部的 +Y 就是**朝天**。第一版只写 Y 位移，实拍出来
 * 弹簧笔直朝天上伸 —— 一个朝天弹的头不是咬击，是天线。
 *
 * 所以伸长要配一个**前倾旋转**：颈根绕自身 X 轴前倾约 78°，把整条链
 * 从竖直扳到水平，头才朝着玩家飞出去。旋转写进 `bone.rotation`，
 * 而 clip 里颈骨确实有 rotation 轨道 —— 会打架。解法是**叠加而不是覆盖**：
 * 每帧在 mixer 采样出的四元数上再乘一个前倾量。
 * 这和 character.js 的 `setOverlay` 是同一条路子（在 mixer 之后叠骨骼旋转）。
 */

/* ── 弹簧的几何 ──
 * 分节数 8：概念图上数出来的圈数。少于 6 读不出"弹簧"（像伸缩杆），
 * 多于 10 在 3.3 米高的 Boss 上每节不到 2 厘米，NPR 描边会糊成一根实心管。 */
const COILS = 8;

/**
 * 伸长量（模型单位，× modelScale 才是米）。
 *
 * 骨架的 NeckTwist01→02→Head 三节原长加起来约 0.12 模型单位（≈0.4 米）。
 * 这里给的是**额外**伸出的量，所以 1.0 意味着伸到原来的九倍长 ——
 * 听着夸张，但 3.3 米的 Boss 上折算成 3.3 米的探出距离，
 * 正好够到 ATTACK_RANGE(3.8) 边缘的玩家。这是"弹簧咬击"这一招能成立的前提。
 */
const REACH = 1.0;

/** 压缩时缩到原长的多少。0.45 = 缩掉一半多，视觉上脖子几乎缩进胸腔。 */
const SQUASH = 0.45;

/**
 * 全伸时颈链前倾多少（弧度）。
 *
 * **符号和大小都是实测定的，不是推出来的。** rest pose 是纯 +Y
 * （`node scripts/probe-neck-axis.mjs` 报 100% 纯度），绕 X 正负转出来的
 * 两个方向对称，从数据上分不出哪个朝前 —— 只能拍出来量。
 *
 * 实测（shoot-spring.mjs 会打印「头相对颈根」的前/上分量，单位米）：
 * ```
 *   PITCH = +1.36  → 前 −0.804  上 −1.544   头朝**后下方**，扎进地里
 *   PITCH = −1.22  → 前 +2.212  上 +0.684   头朝**前上方**  ← 要的就是这个
 * ```
 * 2.2 米的前探正好够到 ATTACK_RANGE(3.8) 边缘的玩家 —— 这就是
 * MOVES.bite 的 reach 敢写 5.6（躯干半径 1.35 + 前探 2.2 + 余量）的依据。
 * −1.22 ≈ −70°：把整条链从竖直扳到接近水平。**不给满 90°** ——
 * 完全水平会让头和肩同高，读起来像一根横杆；留 20° 的上仰，
 * 头略高于肩，那是「俯视着咬下来」的姿态，压迫感更强。
 *
 * 前倾量随伸长走：压缩时反而**后仰**（−0.3 × PITCH），像蛇缩起来准备弹射。
 * 这一下后仰是预警的一半 —— 玩家看到头往后缩，就知道要弹了。
 */
const PITCH = -1.22;

/**
 * 前倾绕哪个轴。
 *
 * 骨骼的局部坐标系里，绕 **X** 转会让 +Y 朝 ±Z 倒下去 —— 那正是
 * "从朝天扳到朝前"。符号靠实拍定：正的转过去是朝前还是朝后，
 * 取决于绑定器给这根骨头的局部朝向，**这个没法从 rest translation 推出来**
 * （rest 是纯 +Y，绕 X 正负转出来的两个方向对称）。
 * 实拍确认后写在这里。
 */
const PITCH_AXIS = new THREE.Vector3(1, 0, 0);

/**
 * 弹簧的三个骨骼。**顺序就是从根到梢**，伸长量按这个顺序累加分配。
 * 名字来自实测（`node -e` 读 GLB 的 nodes），不是猜的。
 */
const CHAIN = ["NeckTwist01", "NeckTwist02", "Head"];

/**
 * 每节分到多少伸长。**梢部分得多**是有道理的：真实弹簧受力时，
 * 靠近固定端的圈受约束大、伸得少，自由端伸得多。
 * 均匀分配的话读起来像三根等长的杆子接在一起，不像弹簧。
 */
const SHARE = [0.22, 0.33, 0.45];

export class SpringHead {
  /**
   * @param root       Boss 的 group（骨骼在它下面）
   * @param modelScale 模型单位 → 世界米的倍率，给外部查询探出距离用
   */
  constructor(root, modelScale = 1) {
    this.modelScale = modelScale;
    this.bones = [];
    this.rest = [];

    const map = new Map();
    root.traverse((o) => {
      if (o.isBone) map.set(o.name, o);
    });
    for (const name of CHAIN) {
      const bone = map.get(name);
      if (!bone) {
        console.warn(`[spring] 找不到骨骼 ${name} —— 弹簧头停用`);
        this.bones.length = 0;
        return;
      }
      this.bones.push(bone);
      /* 记下**静止姿态**。伸长是相对它算的，不能相对上一帧 ——
         相对上一帧会累加，一次战斗下来脖子伸到场外去。
         和 boss.js 的根位���用同一条规矩：从起点重算，幂等。 */
      this.rest.push(bone.position.clone());
    }
    /* 前倾用的临时四元数。**不在 apply 里 new** —— 那是每帧调用的。 */
    this._pitchQ = new THREE.Quaternion();

    /** 当前伸长 0~1（0 = 静止，1 = 全伸）。负数表示压缩。 */
    this.extend = 0;
    /* 弹簧的**视觉**分节。骨骼只有三根，但要读出八圈弹簧，
       所以另外挂一串圆环 —— 它们是 Object3D 子节点，mixer 完全不管，
       和骨骼动画互不干扰。 */
    this.coils = null;
    this._parent = this.bones[0]?.parent ?? null;
  }

  get ok() {
    return this.bones.length === CHAIN.length;
  }

  /**
   * 建弹簧圈的可视网格。
   *
   * ── 为什么挂在**颈根骨的父节点**下，不挂在骨头上 ──
   * 挂在骨头上的话，弹簧圈会跟着那根骨头一起转和一起伸 —— 结果是
   * 八个圈全部叠在同一个位置。要读出"一串圈被拉开"，圈必须在
   * **不动的参照系**里，由这个类每帧摆到各自该在的位置上。
   *
   * @param material Boss 自己的材质（复用，不新建 —— 新建的话
   *                 NPR 三色化会把它归到别的档，弹簧和身体不同色）
   */
  build(material) {
    if (!this.ok || this.coils) return;
    const group = new THREE.Group();
    group.name = "spring-coils";
    /* 圈的半径按颈骨的静止间距推：太粗会盖住胸腔的齿轮，太细在
       五级量化下会整根消失。0.055 模型单位实测在 3.3m 的 Boss 上
       约等于 18 厘米，和概念图里的比例接近。 */
    const geo = new THREE.TorusGeometry(0.055, 0.014, 6, 14);
    for (let i = 0; i < COILS; i += 1) {
      const ring = new THREE.Mesh(geo, material);
      ring.frustumCulled = false;
      ring.castShadow = true;
      group.add(ring);
    }
    this.coils = group;
    this._parent?.add(group);
  }

  /**
   * 每帧摆位。**必须在 mixer.update 之后调** ——
   * mixer 每帧把骨骼的 position 采样回 clip 里的值，
   * 在它之前写的伸长会被立刻覆盖掉（boss.js 的 README 记过同款坑：
   * 手写的 bone.scale 被 preset 动作的恒等 scale 轨道吃掉，不报错、
   * 看起来就是"代码没效果"）。
   *
   * @param extend -1~1。正 = 伸出，负 = 压缩
   */
  apply(extend) {
    if (!this.ok) return;
    this.extend = THREE.MathUtils.clamp(extend, -1, 1);

    /* 伸长写进骨骼的**局部 Y 位移**（骨链沿自身 +Y 生长，
       这是 Tripo 绑定器的惯例，实测 NeckTwist01→02 的静止偏移
       主要分量就在 Y 上）。 */
    const t = this.extend >= 0 ? this.extend * REACH : this.extend;

    /* ── 前倾 ──
     * 伸长把链拉长，前倾把它从「朝天」扳到「朝前」。少了这一步，
     * 弹簧笔直朝天上伸（实拍见过），那不是咬击是天线。
     *
     * **叠加而不是覆盖**：clip 里颈骨有 rotation 轨道，直接写 rotation
     * 会让动捕的头部动作整个消失。乘上去则两者共存 ——
     * 和 character.js 的 setOverlay 同一条路子。
     *
     * 前倾量按伸长分配：全伸时 PITCH，压缩时反向后仰（缩起来蓄力的姿态）。
     * 只转**颈根**那一根 —— 转整条链会让头绕出一个圈，
     * 而弹簧应该是一条直线被扳弯，不是卷起来。 */
    const pitch = this.extend >= 0
      ? this.extend * PITCH
      : this.extend * PITCH * 0.3;
    this._pitchQ.setFromAxisAngle(PITCH_AXIS, pitch);
    this.bones[0].quaternion.multiply(this._pitchQ);

    for (let i = 0; i < this.bones.length; i += 1) {
      const bone = this.bones[i];
      const rest = this.rest[i];
      bone.position.copy(rest);
      if (t >= 0) {
        bone.position.y = rest.y + t * SHARE[i];
      } else {
        /* ── 压缩按**比例**缩，不是减去一个绝对量 ──
         * 第一版写 `rest.y + t * SHARE[i]`，压到 −1 时头骨的 y 变成
         * **−0.047**（实测）—— 那是缩到了颈根后面去，头会穿进胸腔里。
         * 绝对量减法的问题在于它不知道这根骨头原本多长：
         * 一节 0.04 的骨头减掉 0.45 当然会变成负数。
         *
         * 按比例缩就永远不会翻过去：最多缩到原长的 SQUASH（45%），
         * 视觉上脖子几乎缩进胸腔，但骨骼顺序还是对的。 */
        const shrink = 1 + t * (1 - SQUASH);   // t=−1 → SQUASH
        bone.position.y = rest.y * shrink;
      }
    }

    this.#layoutCoils();
  }

  /** 把八个圈均匀铺在颈根到头之间，并按伸长量调整间距和粗细。 */
  #layoutCoils() {
    if (!this.coils) return;
    const head = this.bones[this.bones.length - 1];
    const root = this.bones[0];
    head.updateWorldMatrix(true, false);
    root.updateWorldMatrix(true, false);

    const a = _a.setFromMatrixPosition(root.matrixWorld);
    const b = _b.setFromMatrixPosition(head.matrixWorld);
    /* 转进父节点的局部空间：圈挂在父节点下，直接用世界坐标会
       在 Boss 移动/转身时整串飞出去。 */
    this._parent.updateWorldMatrix(true, false);
    _inv.copy(this._parent.matrixWorld).invert();
    a.applyMatrix4(_inv);
    b.applyMatrix4(_inv);

    _dir.subVectors(b, a);
    const span = _dir.length();
    if (span < 1e-5) return;
    _dir.divideScalar(span);
    /* 圈的朝向：TorusGeometry 的盘面在 XY，法线沿 +Z，
       所以要把 +Z 转到弹簧轴向上。 */
    _q.setFromUnitVectors(_axisZ, _dir);

    /* 压缩时圈更密更粗（挤在一起），伸开时更疏更细 ——
       这是"弹簧受力"最直接的视觉读法，比单纯拉长有说服力得多。 */
    const squeeze = THREE.MathUtils.mapLinear(this.extend, -1, 1, 1.35, 0.78);

    for (let i = 0; i < this.coils.children.length; i += 1) {
      const ring = this.coils.children[i];
      // 均匀铺开，两端各留一点（不顶到骨头上）
      const u = (i + 0.5) / this.coils.children.length;
      ring.position.copy(a).addScaledVector(_dir, span * u);
      ring.quaternion.copy(_q);
      ring.scale.setScalar(squeeze);
    }
  }

  /** 头目前探出多少**世界米**（给判定用：弹簧咬击的够到距离是变的）。 */
  get reachMeters() {
    return Math.max(0, this.extend) * REACH * this.modelScale;
  }

  /** 头的世界坐标。分镜要对准它 —— 这场戏的主角是那颗头，不是躯干。 */
  headPosition(out = new THREE.Vector3()) {
    if (!this.ok) return out.set(0, 0, 0);
    const head = this.bones[this.bones.length - 1];
    head.updateWorldMatrix(true, false);
    return out.setFromMatrixPosition(head.matrixWorld);
  }

  dispose() {
    if (this.coils) {
      this._parent?.remove(this.coils);
      this.coils.children[0]?.geometry?.dispose();
      this.coils = null;
    }
  }
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _inv = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _axisZ = new THREE.Vector3(0, 0, 1);

/**
 * 弹簧曲线：把招式进度（0~1）映射成伸长量（-1~1）。
 *
 * ── 形状就是这场战斗的手感 ──
 * ```
 *  伸长 +1 ┤            ╭─╮
 *          │           ╱   ╲
 *        0 ┼──╮      ╱      ╰────
 *          │   ╲    ╱
 *       -1 ┤    ╰──╯
 *          └─────────────────────
 *            压缩  弹出  回弹
 * ```
 * 三段：
 *   压缩（0 ~ 0.55）  慢慢缩到 −1。**这一段就是预警** —— 缩得越紧，
 *                     玩家越知道要来了，而这个信息完全长在敌人身上
 *   弹出（0.55 ~ 0.7）0.15 的进度里从 −1 冲到 +1，是全程最快的一段。
 *                     快是必须的：弹簧的爆发力就体现在这个陡峭度上
 *   回弹（0.7 ~ 1）   带一次过冲的阻尼振荡回到 0。**必须有过冲** ——
 *                     直接滑回 0 读起来像液压杆，不像弹簧
 */
export function springCurve(p) {
  if (p < 0.55) {
    // 压缩：缓入，越到后面缩得越快（力在积蓄）
    const k = p / 0.55;
    return -(k * k);
  }
  if (p < 0.7) {
    // 弹出：从 −1 到 +1，用 smootherstep 让首尾不抽
    const k = (p - 0.55) / 0.15;
    return THREE.MathUtils.lerp(-1, 1, THREE.MathUtils.smootherstep(k, 0, 1));
  }
  /* 回弹：阻尼振荡。频率 3.2 让 0.3 的进度里刚好振一个半周期 ——
     再多就变成"抖"，再少读不出弹性。 */
  const k = (p - 0.7) / 0.3;
  return Math.cos(k * Math.PI * 3.2) * Math.exp(-k * 4.2);
}
