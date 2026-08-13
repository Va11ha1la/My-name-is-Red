import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Boss 手里的巨锤。
 *
 * ── 为什么 Boss 必须有武器，而不是"加个装饰" ──
 * 三条攻击动捕（b_slam / b_sweep / b_charge）是**真人抡着一把大锤**拍的
 * （见 tools/mocap/strip/*.jpg 的逐帧条）。手里没东西的时候，那些动作
 * 读起来不是"挥空"，是**姿势莫名其妙** —— 双手保持着握柄的间距和角度，
 * 中间却是空气。锤子不是给 Boss 加的道具，是把已有动作还原成它本来的样子。
 *
 * ── 和玩家武器（weapon.js / arsenal.js）不是同一个问题 ──
 * 那两个是**单手**：挂在 R_Hand、沿手骨 +Y 伸出去，左手在哪无所谓。
 * Boss 是**双手抡锤**，两只手都在柄上。按单手方案挂，柄只经过右手，
 * 左手会悬空抓着空气 —— 而 Boss 占半个屏幕，这个破绽躲不掉。
 *
 * ── 所以柄的朝向每帧从两只手算，不是常量 ──
 * scripts/probe-boss-hands.mjs 量过（数字都在那儿）：
 *   `R_Hand → L_Hand` 在 R_Hand **局部空间**里的方向，
 *   在一条 clip 内部就能抖 51.2°（b_slam），跨 clip 更是完全不同。
 * 原因是重定向后两手不再刚性同轴。写死一个局部朝向，等于赌所有帧都一样，
 * 而实测证明它们不一样。
 *
 * 但**世界空间**里那条线始终是可信的：两只手当下在哪，柄就在哪。
 * 所以每帧取两手世界坐标，用它们定位置和朝向。这和 weapon.js 里
 * 「不写欧拉角、由骨骼实际朝向反解」是同一条规矩 —— 能测就不要猜。
 *
 * ── 锤头在哪一端也是量出来的 ──
 * 判据是杠杆的物理事实：**抡锤时锤头甩在外侧，离胸口更远**。
 * 探针里两条 clip 给出 100% 一致的票（b_sweep / b_charge：锤头在
 * 右手外侧），b_slam 报"不定"是因为那一段双手举过头顶、柄近乎与
 * 视线垂直，两端离胸口差不多远 —— 判不出就报判不出，不给 51:49 的结论。
 */

/**
 * 右手钉在柄的哪个位置（0 = 柄尾，1 = 锤头）。**右手是锚点。**
 *
 * ── 为什么必须选一只手当锚，不能两只手一起迁就 ──
 * 重定向把真人的旋转套到**加长过的**手臂上（reshape 里 Forearm 最多 ×1.6），
 * 于是两手的世界间距被放大了：祭主实测 min 0.67 / 中位 1.93 / max 2.79m，
 * 而真人抡锤时两手只差半米左右。动画数据里两只手**并不总在一根直线的
 * 固定两点上** —— 这是重定向的既有事实，不是可以调参数修掉的。
 *
 * 那么"一把刚性的锤同时穿过两只手"就是**无解的**：
 * 柄长要容纳 2.79m 的极限跨度，就得做到 4.9m，比 Boss 本人还高；
 * 按中位数 1.93m 做成 3.5m，极限帧右手就滑到 t=0.88（锤头外面）。
 * 两个都试过，都难看。
 *
 * 所以选一只手钉死、另一只尽量贴。选右手是因为三条动捕都是右手在前
 * （probe-boss-hands.mjs 实测锤头在右手外侧）。
 * 失败模式也因此变得体面：极限帧里左手会滑到柄尾**后面**一点，
 * 读起来像"握在杆子末端"；而如果钉左手，右手就会穿到锤头外面，
 * 那个读起来是穿模。
 */
const GRIP_ANCHOR = 0.62;

/** 左手在柄上的目标位置。锤长由「中位握距要正好落在这两点之间」反推。 */
const GRIP_LEFT = 0.10;

/* 锤长的下限，按身高算。防止某个 Boss 的动作里双手一直贴在一起
   （比如僵直组的 idle_stiff 只有 0.28 模型单位）导致锤子缩成一根棒棒糖。 */
const MIN_LENGTH_RATIO = 0.5;

/**
 * 锤长的上限，同样按身高算。
 *
 * 握距反推出来的长度**不能无条件采信**：祭主的 idle_hunch 是佝偻撑开的
 * 姿势，双手拉得很开，加上它是唯一有三条攻击 clip 的 Boss，采样里高握距
 * 的帧占比更大，中位数被抬到 1.9m，反推出 4.73m 的锤（1.31 倍身高）。
 * 一把比人还高的锤在越肩镜头下是**横贯整个画面**的一根杆子，
 * 而且锤头会扫进地面。
 *
 * 1.15 倍是能接受的极限（巨型武器的常见上限，比人略高一点）。
 * 超了就截断，代价是左手在极限帧滑出去一点 —— 那个失败模式是体面的
 * （读成"握在杆子末端"），比一根横贯画面的杆子好得多。
 */
const MAX_LENGTH_RATIO = 1.15;

/* 采样多少帧来找最大握距。24 帧够了 —— probe-boss-hands.mjs 用的也是
   这个数，那边看到的握距范围（同一条 clip 内 0.17~0.26）已经很平滑，
   加密采样不会找到新的极值。 */
const SPAN_SAMPLES = 24;

const AXIS_X = new THREE.Vector3(1, 0, 0);

/**
 * 八把锤，一个场景一把。key 和 BOSSES 一致。
 *
 * 每一把都呼应场景母题 —— 锤头就是那个场景的东西：
 *   altar     祭坛石板     arena  断裂的白石圆柱
 *   belfry    铜齿轮嵌钟   torii  朱红鸟居横梁
 *   bridge    锚块与铁链   garden 枯山水巨岩
 *   snowfield 结冰的石碑   bones  巨兽颅骨
 *
 * headEnd 全部是 +1（锤头在主轴正端），因为八张概念图都是"锤头在上、
 * 柄在下"的同一个构图 —— 但**仍然逐把量**，写进 boss-weapons.json，
 * 不在这里假设。图生 3D 不保证保持构图的朝向。
 */
export const BOSS_WEAPONS = {
  altar: { file: "hammer-altar.glb", name: "祭仪石槌" },
  arena: { file: "hammer-arena.glb", name: "刑柱巨槌" },
  belfry: { file: "hammer-belfry.glb", name: "齿轮钟槌" },
  torii: { file: "hammer-torii.glb", name: "鸟居横梁槌" },
  bridge: { file: "hammer-bridge.glb", name: "断桥锚槌" },
  garden: { file: "hammer-garden.glb", name: "石庭岩槌" },
  snowfield: { file: "hammer-snowfield.glb", name: "雪原碑槌" },
  bones: { file: "hammer-bones.glb", name: "髅骨巨槌" },
};

/** 场景 id → 这把锤的规格。没有就是这个 Boss 不拿武器。 */
export function bossWeaponFor(sceneId) {
  return BOSS_WEAPONS[sceneId] ?? null;
}

/* 模板缓存：场景 id → Promise<模板>。和 boss.js 的 templates 同一个理由 ——
   **必须按场景分开存**，共用一个变量会让第二间的 Boss 拿到第一间的锤。 */
const templates = new Map();
let loader = null;
/** 测量数据（scripts/measure-boss-hammers.mjs 产出）。加载失败不致命。 */
let calibration = null;
let calibrationLoad = null;

function loadCalibration() {
  calibrationLoad ??= fetch("/models/bosses/boss-weapons.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      calibration = data;
      return data;
    })
    .catch(() => null);
  return calibrationLoad;
}

/**
 * 加载一把锤，返回模板 { spec, model, rawLength, axis, headEnd }。
 *
 * 摆正在这里做一次（模板阶段），实例只做缩放和每帧的位姿 ——
 * 摆正是**几何事实**（这把锤的主轴是哪个方向），每个实例都一样；
 * 位姿是**每帧变化**的，两者分开才不会每帧重算不变量。
 */
export function loadBossWeapon(sceneId) {
  const spec = bossWeaponFor(sceneId);
  if (!spec) return Promise.resolve(null);
  if (templates.has(sceneId)) return templates.get(sceneId);

  loader ??= new GLTFLoader();
  const promise = Promise.all([
    loader.loadAsync(`/models/bosses/${spec.file}`),
    loadCalibration(),
  ])
    .then(([gltf]) => {
      const cal = calibration?.[sceneId];
      if (!cal) {
        /* 没有测量数据就不挂 —— **不要退回一个猜的主轴**。
           猜错的结果是锤子横穿过身体，比没有武器难看得多，
           而且"为什么这把是歪的"会很难查。 */
        console.warn(`[bossweapon] ${sceneId} 缺测量数据，不挂武器`);
        return null;
      }

      const model = gltf.scene;
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = false;
        /* 挥击时锤头会甩出原包围盒，剔除会闪。
           和 arsenal.js 对部署动画做的处理同一个理由。 */
        o.frustumCulled = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          /* Rodin 的 metalness 常在 0.8 以上，而场景只有两盏灯 ——
             没有环境反射可采，读出来是一块死黑。arsenal.js 踩过同一个坑。 */
          m.metalness = Math.min(m.metalness ?? 0, 0.12);
          m.roughness = Math.max(m.roughness ?? 0.8, 0.6);
          m.needsUpdate = true;
        }
      });

      /* 摆正：把「握持端 → 锤头」转到 +X。
         之后所有计算都可以假设"锤子沿 +X 躺着、柄尾在原点"，
         上层不用再关心这把锤原本躺在哪个轴上。 */
      const oriented = new THREE.Group();
      oriented.name = "hammer-oriented";
      oriented.add(model);
      const axis = new THREE.Vector3(
        cal.axis === "X" ? 1 : 0,
        cal.axis === "Y" ? 1 : 0,
        cal.axis === "Z" ? 1 : 0
      );
      // headEnd = +1 表示锤头在主轴正端，那"从柄尾指向锤头"就是主轴正方向
      const fromTail = axis.clone().multiplyScalar(cal.headEnd >= 0 ? 1 : -1);
      oriented.quaternion.setFromUnitVectors(fromTail, AXIS_X);

      // 柄尾归零：摆正后 +X 是锤头方向，柄尾就是 min.x
      oriented.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(oriented);
      oriented.position.x -= box.min.x;
      oriented.updateWorldMatrix(true, true);
      const finalBox = new THREE.Box3().setFromObject(oriented);
      const rawLength = finalBox.max.x - finalBox.min.x;

      console.info(
        `[bossweapon] ${spec.name} 就绪：主轴 ${cal.axis}${cal.headEnd >= 0 ? "+" : "-"}` +
          ` · 原长 ${rawLength.toFixed(3)}`
      );
      return { spec, oriented, rawLength };
    })
    .catch((error) => {
      console.warn(`[bossweapon] ${spec.file} 加载失败：`, error);
      return null;
    });

  templates.set(sceneId, promise);
  return promise;
}

/**
 * 一把挂在 Boss 手上的锤。
 *
 * ── 为什么不做成 R_Hand 的子节点 ──
 * 那是最自然的写法，但有两个硬伤：
 *   1. 姿态只由 R_Hand 一根骨决定，左手对不上（见文件头）
 *   2. **骨骼缩放会传下来**。boss.js 的 reshape 给 bones 的 L_Hand/R_Hand
 *      写了 1.3、给 Upperarm 写了 1.55 —— 挂在手骨下面的锤子会连着
 *      整条骨链的缩放一起胖一圈，而且每个 Boss 胖得不一样。
 *
 * 所以锤子挂在 **Boss 的 holder** 下（holder 自身缩放恒为 1，模型的
 * 归一化缩放在它的子节点 root 上），每帧从两只手的**世界**坐标反算位姿，
 * 再换算回 holder 的局部空间。挂 holder 而不是场景根，是为了让换房时
 * 移除 holder 就能把锤子一起带走 —— 不会有一把锤留在空场上。
 */
export class BossWeapon {
  /**
   * @param template   loadBossWeapon 的产物
   * @param bossGroup  Boss 的 holder，用来找骨骼
   * @param height     这个 Boss 的目标身高（米），只用来定锤长下限
   * @param handSpan   这个 Boss 在所有动作里能拉开的**最大双手间距**（米）。
   *                   锤长由它反推（见 GRIP_FRACTION）。传 0 就退回按身高算。
   */
  constructor(template, bossGroup, height, handSpan = 0) {
    this.spec = template.spec;
    this.rawLength = template.rawLength;

    /* 层级：root（每帧定位姿）→ align（缩放）→ oriented（摆正后的网格）
       缩放单独一层：位姿每帧改，缩放只在构造时算一次，混在一层里
       每帧都要重新乘一遍缩放，且 lookAt 之类的 API 会被非单位缩放干扰。 */
    this.root = new THREE.Group();
    this.root.name = "boss-weapon";
    /* 验证脚本读它。**不能让判据自己去量柄长** —— 世界包围盒是沿世界轴
       量的，锤子斜挂时比真实柄长大 5~13%，于是右手的 t 会假性漂移，
       自检报"锚点跑偏"而其实是判据不准（见 verify-boss-weapon.mjs）。 */
    this.root.userData.hammerLength = 0;
    this.align = new THREE.Group();
    this.align.add(template.oriented);
    this.root.add(this.align);

    /* 锤长：让**中位**握距正好等于两个握点之间的距离。
       解 handSpan = length × (GRIP_ANCHOR − GRIP_LEFT)。
       用中位数而不是最大值 —— 最大值出现在横扫的极限帧（双臂完全展开，
       那不是握姿是动作的极端），拿它定尺寸会做出一把 6.5m 的锤。 */
    const byGrip = handSpan > 1e-3 ? handSpan / (GRIP_ANCHOR - GRIP_LEFT) : 0;
    this.length = THREE.MathUtils.clamp(
      byGrip,
      height * MIN_LENGTH_RATIO,
      height * MAX_LENGTH_RATIO
    );
    this.align.scale.setScalar(this.length / Math.max(1e-6, this.rawLength));
    this.root.userData.hammerLength = this.length;
    console.info(
      `[bossweapon] ${this.spec.name} 握距 ${handSpan.toFixed(2)}m → 锤长 ${this.length.toFixed(2)}m`
    );

    const bones = new Map();
    bossGroup.traverse((o) => {
      if (o.isBone) bones.set(o.name, o);
    });
    this.rHand = bones.get("R_Hand") ?? null;
    this.lHand = bones.get("L_Hand") ?? null;
    if (!this.rHand) console.warn("[bossweapon] 找不到 R_Hand，武器不会跟手");

    this._r = new THREE.Vector3();
    this._l = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._y = new THREE.Vector3();
    this._z = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._m = new THREE.Matrix4();
    this._toLocal = new THREE.Matrix4();
    this._lastDir = new THREE.Vector3(1, 0, 0);
  }

  get visible() {
    return this.root.visible;
  }

  set visible(on) {
    this.root.visible = on;
  }

  /**
   * 每帧把锤子对到两只手上。
   *
   * ── 位置和朝向的定义 ──
   * 柄的方向 = L_Hand → R_Hand（锤头在右手外侧，实测，见文件头）。
   * 柄尾落在左手往回一点，锤头甩在右手外侧。
   *
   * ── 全程在世界空间算，最后一步换回局部 ──
   * 两只手的世界坐标是唯一可信的输入（局部方向逐帧变，见文件头的 51.2°）。
   * 但 root 是 holder 的子节点，写进去的必须是**局部**位姿 ——
   * 直接写世界坐标的话，Boss 一走动锤子就会漂到场地另一头
   * （holder 的位移会被叠加两次）。所以最后用 holder 的逆矩阵换算回去。
   *
   * ── 缺 L_Hand 时的退路 ──
   * 退回单手：沿 R_Hand 的局部 +Y（Blender 约定骨骼沿自身 +Y 生长，
   * 那是"顺着手指往外"）。拿不到左手时至少锤子还在右手里，
   * 不会飞到世界原点。
   */
  update() {
    if (!this.rHand) return;
    this.rHand.getWorldPosition(this._r);

    if (this.lHand) {
      this.lHand.getWorldPosition(this._l);
      // 柄尾 → 锤头 的方向：从左手指向右手，再往外延伸
      this._dir.subVectors(this._r, this._l);
      const span = this._dir.length();
      if (span > 1e-5) {
        this._dir.divideScalar(span);
        this._lastDir.copy(this._dir);
      } else {
        /* 两手重合（某些帧确实会）：方向未定义。
           保留上一帧的朝向而不是让它跳成默认值 —— 跳一帧比慢一帧难看得多。 */
        this._dir.copy(this._lastDir);
      }

      /* 柄尾的位置：**从右手往回退 GRIP_ANCHOR 个柄长**。
         右手是锚点（见 GRIP_ANCHOR 的注释）—— 它永远精确落在柄的
         62% 处，左手在两手拉得特别开的帧里会滑到柄尾附近或稍后一点。
         反过来钉左手的话，极限帧右手会穿到锤头外面去，那个更难看。 */
      this.root.position.copy(this._r).addScaledVector(this._dir, -this.length * GRIP_ANCHOR);
    } else {
      // 单手退路：沿 R_Hand 局部 +Y
      this.rHand.getWorldQuaternion(this._q);
      this._dir.set(0, 1, 0).applyQuaternion(this._q).normalize();
      this._lastDir.copy(this._dir);
      this.root.position.copy(this._r);
    }

    /* 把 +X 转到柄的方向。
       **用完整的正交基而不是 setFromUnitVectors** ——
       后者给的是"最短旋转"，绕柄自身的滚转是任意的，于是锤头会
       在挥击过程中自己转起来（方向对但姿态在打滚）。
       这里额外用右手骨的朝向定住滚转：锤面跟着手掌走，那才是握着的样子。 */
    this.rHand.getWorldQuaternion(this._q);
    this._up.set(0, 0, 1).applyQuaternion(this._q);
    // up 和柄平行时叉乘退化，换一个参考轴
    if (Math.abs(this._up.dot(this._dir)) > 0.98) {
      this._up.set(0, 1, 0).applyQuaternion(this._q);
    }
    this._z.crossVectors(this._dir, this._up).normalize();
    this._y.crossVectors(this._z, this._dir).normalize();
    this._m.makeBasis(this._dir, this._y, this._z);
    this.root.quaternion.setFromRotationMatrix(this._m);

    /* 世界 → holder 局部。
       root 的父节点就是 holder；它的 matrixWorld 在这一帧已经由渲染器
       （或 boss.js 写完 group.position 之后）更新过。 */
    const parent = this.root.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      this._toLocal.copy(parent.matrixWorld).invert();
      this.root.position.applyMatrix4(this._toLocal);
      this._q.setFromRotationMatrix(this._toLocal);
      this.root.quaternion.premultiply(this._q);
    }
  }

  dispose() {
    this.root.parent?.remove(this.root);
    /* 网格和材质属于**模板**，模板在场景之间复用 —— 这里不能 dispose，
       否则第二次进同一间会拿到一个已经被销毁的 geometry。
       和 boss.js 里 plates 的处理不同：那些是实例自己建的。 */
  }
}
