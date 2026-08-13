/**
 * 四个拟物技能的能力类。
 *
 * ── 生命周期契约（和上游一致，判定层一行不用改）──
 *   phase      'idle' | 'travel' | 'impact' | 'fade' | 'done'
 *   isActive   不是 idle 也不是 done
 *   u          0..1 的推进度
 *   position   当前"焦点"的世界坐标
 *   castId     由桥接层写入
 *
 * ── 为什么不继承上游的 Ability ──
 * 那个基类假设「一条直线上前进的锋面」（`front` / `side` / `pointAt` 全是
 * 为线技能设计的）。四个里只有"贯"是线性的，硬套会得到三个
 * 「length 设成 0 然后忽略 front」的畸形子类。
 *
 * ── 尺寸只有一个来源 ──
 * 米数全在材质的 uniform 里，判定层通过 getter 读**同一个** uniform。
 * 上一版视觉和判定各存一份常数，靠验证脚本比对两边才没漂移 ——
 * 那是在给一个本不该存在的问题打补丁。
 */

import { Group, Mesh, InstancedMesh, Vector3, Matrix4, Quaternion } from "three";
import {
  createRubbleGeometry, createBladeGeometry, createShardPlateGeometry,
  createCharStickGeometry, attachInstanceAttributes,
} from "./solids.js";
import { createSolidMaterial, setSolidCharge } from "./solidmaterials.js";
import {
  createRingBandGeometry, createBraceRingGeometry,
  createFlameTongueGeometry, createSpiralStrandGeometry, createStarburstGeometry,
  createGroundDiscGeometry,
} from "./geometry.js";
import { Shape } from "./particles.js";
import { DecalKind } from "./decals.js";
import {
  createShockRingMaterial, createBraceMaterial,
  createFlameMaterial, createSpiralMaterial, createStarburstMaterial,
  createScorchMaterial, advance,
} from "./materials.js";

export const ForgePhase = Object.freeze({
  IDLE: "idle",
  TRAVEL: "travel",
  IMPACT: "impact",
  FADE: "fade",
  DONE: "done",
});

const _m = new Matrix4();
/* 写实例矩阵用的暂存量。每帧每块石头 new 一组的话，一次施法要分配
   上百个对象 —— 战斗中每次 new 都是一次潜在的 GC 抖动。 */
const _mat = new Matrix4();
const _pos = new Vector3();
const _axis = new Vector3();
const _quat = new Quaternion();
const _scale = new Vector3();
/** 发射方向的暂存。emit 每次 new 一个 Vector3 的话，一次施法几十次分配。 */
const _dir = new Vector3();

/** 0..1 之间的线性映射并夹紧。四个技能都要按段推进，写一次。 */
const seg = (t, a, b) => Math.max(0, Math.min(1, (t - a) / Math.max(b - a, 1e-4)));

/**
 * 碎石的变体数和每个变体的实例槽位。
 *
 * 三个变体各自一个 InstancedMesh，和上游冰晶同一条理由：
 * 「three draw calls buys real silhouette variety that per-instance scaling
 *   alone cannot, because the *facets* differ, not just the proportions」。
 */
const RUBBLE_VARIANTS = 3;
const RUBBLE_COUNT = 27;
const RUBBLE_SLOTS = Math.ceil(RUBBLE_COUNT / RUBBLE_VARIANTS);
/** 烬的烧红碎屑。比崩山的碎石多、小 —— 它们是被炸碎的，不是被掀起的。 */
const EMBER_COUNT = 33;
const EMBER_SLOTS = Math.ceil(EMBER_COUNT / RUBBLE_VARIANTS);
/** 卷绞进来的碎块。数量介于两者之间。 */
const DEBRIS_COUNT = 24;
const DEBRIS_SLOTS = Math.ceil(DEBRIS_COUNT / RUBBLE_VARIANTS);

class ForgeAbility {
  /**
   * @param ctx 共享子系统 { particles, decals, bursts }。由管理层构造并传入 ——
   *   技能不自己 new 任何系统，这是"同名粒子只有一份"的前提。
   */
  constructor(id, scene, duration, ctx = {}) {
    this.id = id;
    this.element = id;
    this.scene = scene;
    this.duration = duration;
    this.ctx = ctx;

    this.group = new Group();
    this.group.name = `Forge:${id}`;
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    scene.add(this.group);

    this.phase = ForgePhase.IDLE;
    this.age = 0;
    this.u = 0;
    this.position = new Vector3();
    this.origin = new Vector3();
    this.direction = new Vector3(0, 0, 1);
    this.length = 1;
    this.castId = null;
    /** 子类填：所有需要每帧推进的材质。 */
    this.materials = [];

    this.build();
  }

  get isActive() {
    return this.phase !== ForgePhase.IDLE && this.phase !== ForgePhase.DONE;
  }

  get isFinished() {
    return this.phase === ForgePhase.DONE;
  }

  build() {}
  animate(_t, _dt) {}
  onSpawn() {}

  /** 把 group 摆到某个世界位置。matrixAutoUpdate 是关的，手动 compose。 */
  _place(x, z, yaw = 0) {
    if (yaw === 0) {
      _m.makeTranslation(x, 0, z);
    } else {
      _m.makeRotationY(yaw);
      _m.setPosition(x, 0, z);
    }
    this.group.matrix.copy(_m);
    this.group.matrixWorldNeedsUpdate = true;
  }

  spawn(origin, direction, distance) {
    this.origin.set(origin.x, 0, origin.z);
    this.direction.copy(direction).setY(0).normalize();
    this.length = Math.max(0.1, distance ?? 1);
    this.position.copy(this.origin);

    this.age = 0;
    this.u = 0;
    this.phase = ForgePhase.TRAVEL;
    this.group.visible = true;

    // 每次施法换种子：同一招连放两次不该长得一模一样
    for (const m of this.materials) m.uniforms.uSeed.value = Math.random() * 100;

    this.onSpawn();
    return this;
  }

  update(dt) {
    if (!this.isActive) return;
    this.age += dt;
    const t = Math.min(1, this.age / this.duration);
    this.u = t;

    if (t < 0.55) this.phase = ForgePhase.TRAVEL;
    else if (t < 0.8) this.phase = ForgePhase.IMPACT;
    else this.phase = ForgePhase.FADE;

    /* 统一的收尾淡出。上一版每个技能各写一次，加淡出时漏了一个，
       那个技能在结束时突然消失而不是淡出。 */
    const fade = 1 - seg(t, 0.82, 1.0);
    for (const m of this.materials) advance(m, t, fade);

    this.animate(t, dt);

    if (this.age >= this.duration) this.destroy();
  }

  /**
   * 归还池子。**设回 IDLE 而不是 DONE**，和上游同一条规矩：
   * DONE 只在被回收前一瞬存在，判定层靠 isActive + castId 判生死。
   *
   * u 留在 1 不清零：清零会让 u 在最后一帧从 1 掉回 0，
   * 而"进度倒退"在任何读它的地方都是错的信号。下一次 spawn 会重置它。
   */
  destroy() {
    this.phase = ForgePhase.IDLE;
    this.group.visible = false;
    this.age = 0;
    this.u = 1;
  }

  dispose() {
    this.group.traverse((node) => {
      node.geometry?.dispose?.();
      const material = node.material;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material?.dispose?.();
    });
    this.scene.remove(this.group);
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 1. 崩山 (Shock Ring) —— 脚下炸开的一圈冲击波
 *
 * 设计稿：_提案 §A。判定 zone，以自身为心，半径随时间长大。
 * 四个里唯一**纯向外**的运动。
 * ══════════════════════════════════════════════════════════════════════ */
export class ShockRingAbility extends ForgeAbility {
  constructor(scene, ctx) {
    super("shock", scene, 0.95, ctx);
  }

  build() {
    /* 两圈：主波 + 稍慢的余波。参考图里的扩散都是一到两道边，
       三道以上就成了"雾"。 */
    this.rings = [];
    for (let i = 0; i < 2; i += 1) {
      const material = createShockRingMaterial(1 + i * 3.7);
      material.uniforms.uReach.value = i === 0 ? 4.2 : 3.0;
      material.uniforms.uThickness.value = i === 0 ? 0.85 : 0.55;
      const mesh = new Mesh(createRingBandGeometry(192), material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.rings.push({ material, delay: i * 0.14 });
      this.materials.push(material);
    }

    // 地面辉光：环扫过之后地被烫伤了
    this.scorch = createScorchMaterial(11);
    this.scorch.uniforms.uRadius.value = 3.4;
    const disc = new Mesh(createGroundDiscGeometry(96, 12), this.scorch);
    disc.frustumCulled = false;
    this.group.add(disc);
    this.materials.push(this.scorch);

    /* ── 主体：被掀起来的实体碎石 ──
     * 这是这个技能的**主角**，不是配角。上一版用加法混合的三角贴片，
     * 做出来是"漂浮的红纸片"；实体碎石接场景的光、投自己的影，
     * 才有"地被掀起来了"的重量。
     *
     * 三个变体各自一个 InstancedMesh —— 和上游冰晶同一条理由：
     * 三次 draw call 换来真正的侧影多样性，那是纯缩放买不到的，
     * 因为**棱面**不同，不只是比例不同。 */
    this.rubble = [];
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      const geometry = attachInstanceAttributes(
        createRubbleGeometry({ seed: 7 + v * 13.7, cuts: 8 + v, cutDepth: 0.30 + v * 0.06 }),
        RUBBLE_SLOTS
      );
      const material = createSolidMaterial({
        material: "lava", charged: 0.5, seed: 3 + v,
        crackScale: 0.75 + v * 0.18,      // 三个变体缝的疏密略不同
      });
      const mesh = new InstancedMesh(geometry, material, RUBBLE_SLOTS);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      this.rubble.push(mesh);
    }
    /* 每块碎石的骰子。只存**无量纲**的随机量 —— 米、弧度、秒
       一律每帧对着 uniform 重新解析，和上游那条"a spike record stores
       only what the dice decided"的规矩一致。 */
    this.rocks = [];
    for (let i = 0; i < RUBBLE_COUNT; i += 1) {
      this.rocks.push({
        angle: (i / RUBBLE_COUNT) * Math.PI * 2 + Math.random() * 0.35,
        lag: 0.55 + Math.random() * 0.32,     // 落在波前后面多少
        hop: 0.35 + Math.random() * 0.75,     // 被掀多高
        size: 0.16 + Math.random() * 0.26,
        spin: (Math.random() - 0.5) * 7,
        tilt: Math.random() * Math.PI,
      });
    }
  }

  onSpawn() {
    /* 落点在瞄准的远端 —— 它是投掷型的，不是脚下爆开。
       判定层的 zone 圆心也读 `position`，两边同一个点。 */
    this.position.copy(this.origin).addScaledVector(this.direction, this.length);
    this._place(this.position.x, this.position.z);
    this._emitted = 0;

    const { particles, decals, bursts } = this.ctx;
    if (!particles) return;
    const P = this.position;

    /* ══ 落地那一瞬的三层 ══
     * 顺序有讲究：爆裂球最先（它是中心的体积），然后向外是碎屑和火花，
     * 地贴最后。这个顺序也正是它们在画面上从内到外的排列。 */

    // 1. 爆裂球 —— 一个有体积的中心。没有它，爆炸中间是空的
    bursts?.spawn(P, { radius: 1.5, life: 0.5, displace: 0.42,
      core: "#ffd9c4", edge: "#c8321c" });

    // 2. 冲天的尘柱 —— 砸击的第一个信号是**竖直**的
    particles.get("shock.dust", { capacity: 900, shape: Shape.SMOKE, additive: false })
      .emit(46, { position: P, radius: 0.7, direction: _dir.set(0, 1, 0),
        speed: 5.2, speedVar: 0.6, spread: 0.7, size: 0.85, sizeVar: 0.6,
        life: 1.5, lifeVar: 0.5, spin: 1.1, color: 0x554a44 });

    // 3. 沿地面横扫出去的火花 —— 冲击是**贴地**跑的
    particles.get("shock.sparks", { capacity: 1400, shape: Shape.STREAK, stretch: true })
      .emit(70, { position: P, radius: 0.5, direction: _dir.set(0, 0.16, 0),
        speed: 11, speedVar: 0.75, spread: 1.8, size: 0.16, sizeVar: 0.7,
        life: 0.55, lifeVar: 0.5, color: 0xff6a34 });

    /* 4. 被崩起来的小碎屑（大块走 InstancedMesh，这些是补密度的）
     * ── 颜色不能给纯暗色 ──
     * 我第一次给 0x3a322e，实拍出来是一片**黑色小三角**贴在画面上：
     * 粒子是无光照的自发光片，给暗色就真的是暗色，不像实体碎石那样
     * 有受光面。碎屑要么给亮色（读成被照亮的碎片），要么干脆不画。
     * 这里给暖灰偏亮 —— 它们是从火里飞出来的，本来就该带一点热。 */
    particles.get("shock.grit", { capacity: 1000, shape: Shape.SHARD, additive: false })
      .emit(54, { position: P, radius: 0.6, direction: _dir.set(0, 0.75, 0),
        speed: 7.5, speedVar: 0.7, spread: 1.3, size: 0.13, sizeVar: 0.8,
        life: 1.1, lifeVar: 0.45, spin: 7, color: 0x9c8378 });

    /* 地面：焦痕 + 放射裂纹。这两层是"这里发生过一件事"的唯一留存 ——
       只有空中效果的话，技能结束后场地一尘不染。 */
    decals?.spawn(DecalKind.SCORCH, P, { size: 3.0, life: 2.4, color: 0x2a1a14 });
    decals?.spawn(DecalKind.CRACK, P, { size: 4.4, life: 2.2, color: 0xd8321e });
    decals?.spawn(DecalKind.SHOCKWAVE, P, { size: 5.0, life: 0.85, color: 0xff8a5c });
  }

  animate(t, dt) {
    // 余波比主波晚一点起步
    for (const ring of this.rings) {
      ring.material.uniforms.u.value = Math.max(0, Math.min(1, t - ring.delay));
    }

    /* ── 碎石：和环**共用同一条半径曲线** ──
     * 设计稿那条「碎片是被环带出去的，不是自己飞的」就是这里：
     * 速度方向全部沿半径，位置读同一个 uReach，落在波前后面一点。
     * 各存一份半径的话，调环的大小碎石就跟不上了。 */
    const reach = this.rings[0].material.uniforms.uReach.value;
    const front = Math.sqrt(Math.min(1, t)) * reach;
    const counts = new Array(RUBBLE_VARIANTS).fill(0);

    for (let i = 0; i < this.rocks.length; i += 1) {
      const rock = this.rocks[i];
      const variant = i % RUBBLE_VARIANTS;
      const slot = counts[variant];
      if (slot >= RUBBLE_SLOTS) continue;

      const r = front * rock.lag;
      // 抛物线：被掀起来再落下。这是碎石唯一允许有的竖直分量 ——
      // 它是被环掀的，不是自己飞的，所以最高点很矮
      const y = Math.sin(Math.min(1, t) * Math.PI) * rock.hop * 0.55;
      _pos.set(Math.cos(rock.angle) * r, y + rock.size * 0.5, Math.sin(rock.angle) * r);

      // 翻滚：绕自己的一个固定轴转，转速各不相同
      _axis.set(Math.cos(rock.tilt), 0.6, Math.sin(rock.tilt)).normalize();
      _quat.setFromAxisAngle(_axis, t * rock.spin * 4);
      _scale.setScalar(rock.size);
      _mat.compose(_pos, _quat, _scale);

      this.rubble[variant].setMatrixAt(slot, _mat);
      counts[variant] = slot + 1;
    }
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      this.rubble[v].count = counts[v];
      this.rubble[v].instanceMatrix.needsUpdate = true;
    }
    // position 在 onSpawn 时定在落点，整段不动 —— 不要拉回施法者脚下
  }

  /**
   * 当前波前半径，米。判定层用它做逐渐扩大的 zone。
   *
   * 直接读主波材质的 uniform —— 视觉和判定**同一个数**，
   * 不可能漂移。曲线也是同一条 sqrt（着色器里 `sqrt(u) * uReach`）。
   */
  get waveRadius() {
    return Math.sqrt(Math.min(1, this.u)) * this.rings[0].material.uniforms.uReach.value;
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 2. 贯 (Pierce Lance) —— 聚能后射出的一根长矛
 *
 * 设计稿：_提案 §B。判定 segment，沿线扫。
 * 签名是「约束环留在原地」—— 所以环挂在**施法者位置**的子组里，
 * 矛在另一个子组里飞。两者位置解耦是结构决定的，不是参数。
 * ══════════════════════════════════════════════════════════════════════ */
export class PierceLanceAbility extends ForgeAbility {
  /** 聚能占整段生命的比例。之后才是飞行。 */
  static CHARGE = 0.28;

  constructor(scene, ctx) {
    super("pierce", scene, 1.25, ctx);
  }

  /** 矛的缩放。onSpawn 按射程算一次，animate 每帧 compose 时复用。 */
  _bladeScale = new Vector3(0.16, 0.16, 3.6);

  build() {
    /* 两个子组：环留在原地，矛往前飞。
       这是"射出去了"这个读感的**唯一**来源，所以做成结构而不是参数。 */
    this.braceRoot = new Group();
    this.braceRoot.matrixAutoUpdate = false;
    this.group.add(this.braceRoot);

    this.brace = createBraceMaterial(3);
    const braceMesh = new Mesh(createBraceRingGeometry(3, 64), this.brace);
    braceMesh.frustumCulled = false;
    this.braceRoot.add(braceMesh);
    this.materials.push(this.brace);

    /* ── 矛身：实体多棱刃，不是发光管 ──
     * 上一版是加法混合的管，实拍出来是"一个实心红块"，怎么调渐变都没用 ——
     * 加法混合没有暗部，没有暗部就没有体积。
     * 换成实体之后棱面各自受光、有暗面、投自己的影，才是一把兵器。
     *
     * 几何是单位空间的（长 1、半径 1），米数靠 mesh 的 scale 给 ——
     * 于是改长短粗细不用重建几何，和参数空间那套是同一个道理。 */
    /* 锻铁。**不是石头** —— 上一版给它套了石头材质（哑光、暗色），
       实拍出来黑不溜秋，因为金属的暗部本来就没有漫反射底，
       再配上石头的暗本体色就是一团黑。锻铁预设把本体调亮、
       metalness 提到 0.85，高光才出得来。 */
    this.bladeSolid = createSolidMaterial({
      material: "forgedIron", charged: 0.9, seed: 5,
    });
    this.blade = new Mesh(
      attachInstanceAttributes(createBladeGeometry({ sides: 5, nodes: 30, seed: 4 }), 1),
      this.bladeSolid
    );
    this.blade.castShadow = true;
    this.blade.receiveShadow = true;
    this.blade.frustumCulled = false;
    /* ── 必须手动写矩阵 ──
     * 父 group 的 `matrixAutoUpdate` 是关的。three 在父节点关掉自动更新时
     * **不会**去遍历子节点重算它们的世界矩阵，所以改 `blade.position`
     * 一点效果都没有 —— 实拍里矛停在原点竖着不动，看起来像一根竖直的线。
     * 这个症状很误导：它长得像"几何方向错了"，其实几何完全正确。
     * 自己 compose 矩阵，和 group 一样的做法。 */
    this.blade.matrixAutoUpdate = false;
    this.group.add(this.blade);
  }

  onSpawn() {
    // group 转到瞄准方向；矛沿局部 +Z 飞
    this._place(this.origin.x, this.origin.z, Math.atan2(this.direction.x, this.direction.z));
    // 约束环在施法者身前一点点，抬到胸口高度
    _m.makeTranslation(0, 1.1, 0.6);
    this.braceRoot.matrix.copy(_m);
    this.braceRoot.matrixWorldNeedsUpdate = true;
    /* 矛长跟着射程走但有下限：瞄很近时也不能缩成一小段 ——
       那会读成"打了个小火花"而不是"射出一根矛"。
       ── 长细比才是"矛"的定义 ──
       实测：比值 10 以下无论多大都读成水滴，参考图里的矛在 15~25。
       长 3.6m、半径 0.16m（几何单位半径 1 × scale）→ 比值 22。 */
    this.spearLength = Math.max(3.0, Math.min(4.2, this.length * 0.32));
    /* ── 半径：0.16 太细，实拍里矛是一条几乎看不见的线 ──
     * 算错在于我忘了几何本身的剖面已经是 0.3~0.55（见 createBladeGeometry），
     * 所以实际最粗处只有 0.16 × 0.55 ≈ 9cm —— 比手指粗不了多少。
     * 0.42 让杆约 13cm、刃约 23cm，长细比 4.2/0.23 ≈ 18，
     * 落在参考图那些矛的 15~25 区间里。 */
    this._bladeScale.set(0.42, 0.42, this.spearLength);
    this._trail = 0;
    this._fired = false;

    /* ── 聚能：粒子**向内**吸 ──
     * 这是四个技能里唯一有"向内"运动的粒子。崩山、烬、卷全是向外发散，
     * 只有贯在出手前先把能量收拢 —— 这个反向运动本身就是"蓄力"的读感，
     * 不需要任何 UI 提示。
     * 做法：出生点在球壳上，速度指向球心（在 emit 里用负半径方向）。 */
    const { particles } = this.ctx;
    if (!particles) return;
    const P = _pos.copy(this.origin).setY(1.15).addScaledVector(this.direction, 0.6);
    const inward = particles.get("pierce.charge", { capacity: 900, shape: Shape.EMBER });
    for (let i = 0; i < 34; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const el = Math.acos(2 * Math.random() - 1);
      const r = 1.5 + Math.random() * 0.9;
      _dir.set(Math.sin(el) * Math.cos(a), Math.cos(el) * 0.6, Math.sin(el) * Math.sin(a));
      _scale.copy(P).addScaledVector(_dir, r);
      // 速度朝**心**：负方向
      inward.emit(1, { position: _scale, radius: 0.06, direction: _dir.negate(),
        speed: r * 3.4, speedVar: 0.2, spread: 0.08, size: 0.12, sizeVar: 0.5,
        life: 0.34, lifeVar: 0.15, color: 0xff8a4a });
    }
  }

  animate(t, dt) {
    const C = PierceLanceAbility.CHARGE;

    /* 聚能段：矛还在手上，环收拢脉动。 */
    const flight = seg(t, C, 1);
    this.brace.uniforms.uBurst.value = seg(t, C, C + 0.22);

    /* 飞行：前段快，末段略缓 —— 纯匀速读成"一根杆在平移"。 */
    const travel = Math.pow(flight, 0.82);

    /* 矛的位置。几何在局部空间沿 +Z 从 0 到 1，scale 之后是 0 到 spearLength，
       所以整条往前挪 travel × 射程就是它飞过的距离。
       高度齐胸 —— 长矛是端平射出去的，贴地会和地面效果糊在一起。
       手动 compose：父 group 关了 matrixAutoUpdate，见 build() 里的注释。 */
    _pos.set(0, 1.15, travel * this.length);
    _quat.identity();
    _mat.compose(_pos, _quat, this._bladeScale);
    this.blade.matrix.copy(_mat);
    this.blade.matrixWorldNeedsUpdate = true;

    /* 出手的一瞬最烫，飞行途中慢慢冷下来。
       实体材质的余温是它和"发光管"最大的区别：石头/金属会冷，光不会。 */
    setSolidCharge(this.bladeSolid, 0.95 - 0.45 * travel);

    const { particles, decals, bursts } = this.ctx;
    if (!particles) return;
    // 矛尖当前的世界位置。粒子在世界空间里活，要自己算
    _pos.copy(this.origin).addScaledVector(this.direction, travel * this.length).setY(1.15);

    /* ── 出膛那一下 ──
     * 只放一次，用闩锁而不是"t 落在某个区间" —— 区间判断在低帧率下
     * 可能被整个跳过（一帧 dt 大于区间宽度），那样炸开就丢了。 */
    if (!this._fired && flight > 0) {
      this._fired = true;
      bursts?.spawn(_pos, { radius: 0.85, life: 0.32, displace: 0.3,
        core: "#fff2e0", edge: "#ff5a2a" });
      // 出膛的侧向溅射：垂直于矛，像枪口焰
      _dir.set(-this.direction.z, 0.35, this.direction.x);
      particles.get("pierce.muzzle", { capacity: 700, shape: Shape.STREAK, stretch: true })
        .emit(38, { position: _pos, radius: 0.22, direction: _dir,
          speed: 9, speedVar: 0.8, spread: 1.5, size: 0.17, sizeVar: 0.6,
          life: 0.3, lifeVar: 0.5, color: 0xffb070 });
    }

    /* ── 飞行拖尾 ──
     * 沿飞行路径持续撒火星，速度**反向**（相对矛在后退）——
     * 这是"它在高速前进"的唯一证据。同向撒的话粒子会追着矛跑，
     * 读成"矛在推着一团火"。 */
    if (flight > 0 && flight < 0.95) {
      this._trail = (this._trail ?? 0) + dt * 190;
      const n = Math.floor(this._trail);
      this._trail -= n;
      if (n > 0) {
        _dir.copy(this.direction).multiplyScalar(-1).setY(0.25);
        particles.get("pierce.trail", { capacity: 1500, shape: Shape.STREAK, stretch: true })
          .emit(n, { position: _pos, radius: 0.22, direction: _dir,
            speed: 3.6, speedVar: 0.8, spread: 0.55, size: 0.14, sizeVar: 0.6,
            life: 0.4, lifeVar: 0.5, color: 0xff7038 });
      }
    }

    /* ── 命中：只在末端一次 ── */
    if (!this._hit && travel >= 0.99) {
      this._hit = true;
      bursts?.spawn(_pos, { radius: 1.4, life: 0.45, displace: 0.38,
        core: "#fff2e0", edge: "#c8321c" });
      _dir.copy(this.direction).multiplyScalar(-1).setY(0.5);
      particles.get("pierce.muzzle", { capacity: 700, shape: Shape.STREAK, stretch: true })
        .emit(46, { position: _pos, radius: 0.3, direction: _dir,
          speed: 10, speedVar: 0.8, spread: 1.2, size: 0.18, sizeVar: 0.6,
          life: 0.42, lifeVar: 0.5, color: 0xffa060 });
      _scale.copy(_pos).setY(0);
      decals?.spawn(DecalKind.SCORCH, _scale, { size: 1.5, life: 2.0, color: 0x2a1a14 });
      decals?.spawn(DecalKind.CRACK, _scale, { size: 2.4, life: 1.8, color: 0xd8321e });
    }

    /* 聚能期间矛还没出手，判定不该推进。u 是判定层用的推进度，
       所以这里覆盖掉基类的线性 t —— 否则玩家会在矛还在手上时就打到人。 */
    this.u = travel;
    this.position.copy(this.origin).addScaledVector(this.direction, travel * this.length);
  }

  destroy() {
    super.destroy();
    this._fired = false;
    this._hit = false;
    _pos.set(0, 1.15, 0);
    _quat.identity();
    _mat.compose(_pos, _quat, this._bladeScale);
    this.blade.matrix.copy(_mat);
    this.blade.matrixWorldNeedsUpdate = true;
    this.brace.uniforms.uBurst.value = 0;
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 3. 烬 (Ember Burst) —— 落点炸开的一团火
 *
 * 设计稿：_提案 §C。判定 zone + tick（站在里面持续掉血）。
 * 四个里唯一**原地翻腾**的 —— 不推不飞，就在那里烧。
 * ══════════════════════════════════════════════════════════════════════ */
export class EmberBurstAbility extends ForgeAbility {
  constructor(scene, ctx) {
    super("ember", scene, 2.2, ctx);
  }

  build() {
    const TONGUES = 30;
    this.flame = createFlameMaterial(4, TONGUES);
    const mesh = new Mesh(createFlameTongueGeometry(24, TONGUES), this.flame);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.materials.push(this.flame);

    /* 地面：火烧在地上，地要有反应 —— 但**只是伴奏**。
       第一版给的强度和火焰差不多，实拍里地面裂纹比火本身还抢眼，
       整个效果读成"地上有个发光的洞"而不是"这里烧着火"。
       主体是火，地面压到 0.5。 */
    this.scorch = createScorchMaterial(17);
    this.scorch.uniforms.uRadius.value = 2.6;
    this.scorch.uniforms.uGlow.value = 0.5;
    const disc = new Mesh(createGroundDiscGeometry(96, 12), this.scorch);
    disc.frustumCulled = false;
    this.group.add(disc);
    this.materials.push(this.scorch);

    /* ── 烧红的实体碎屑：给火**重量** ──
     * 纯火焰（加法混合）永远轻飘飘，因为它没有暗部。掺进实体碎屑之后
     * 有了会挡光、会投影、会翻滚的东西，整团才有"这里在烧"的分量。
     * 这些碎屑余温给得高（charged 0.9）—— 它们是烧红的，不是冷石头。 */
    this.embers = [];
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      /* ── 炭条，不是碎石 ──
       * 木头沿纤维裂开，所以烧剩的是**长条**，截面是多边形 ——
       * 各向同性的碎石块表达不了这一点，而"每个技能都是一堆石头"
       * 正是上一版最没创意的地方。 */
      const geometry = attachInstanceAttributes(
        createCharStickGeometry({ seed: 21 + v * 8.3, sides: 4 + v, nodes: 5 }),
        EMBER_SLOTS
      );
      const material = createSolidMaterial({
        material: "charcoal", charged: 0.95, seed: 11 + v,
      });
      const mesh = new InstancedMesh(geometry, material, EMBER_SLOTS);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      this.embers.push(mesh);
    }
    this.emberDice = [];
    for (let i = 0; i < EMBER_COUNT; i += 1) {
      this.emberDice.push({
        // 黄金角铺开，均匀不结块
        angle: i * 2.39996,
        rise: 0.5 + Math.random() * 0.9,      // 被顶多高
        drift: 0.35 + Math.random() * 0.75,   // 往外飘多远
        size: 0.10 + Math.random() * 0.16,
        spin: (Math.random() - 0.5) * 9,
        tilt: Math.random() * Math.PI,
        phase: Math.random(),                 // 各自的生灭相位
      });
    }
  }

  onSpawn() {
    // 落点在瞄准的远端
    this.position.copy(this.origin).addScaledVector(this.direction, this.length);
    this._place(this.position.x, this.position.z);
    this._rise = 0;

    const { particles, decals, bursts } = this.ctx;
    if (!particles) return;
    const P = this.position;

    /* ── 和崩山的分工 ──
     * 崩山是**贴地横扫**（火花沿地面跑、尘柱短促），
     * 烬是**向上翻腾**（余烬持续上升、浓烟高而慢）。
     * 两者的粒子配方必须在"方向"和"寿命"上拉开，否则读成同一个爆炸。 */

    // 中心火球：比崩山的大而慢 —— 它要烧一会儿
    bursts?.spawn(_pos.copy(P).setY(0.9), { radius: 2.0, life: 0.75, displace: 0.5,
      core: "#ffd9a8", edge: "#e8451f" });

    // 炸开瞬间的横向冲击（一次性，之后全是上升运动）
    particles.get("ember.blast", { capacity: 900, shape: Shape.STREAK, stretch: true })
      .emit(52, { position: _pos.copy(P).setY(0.5), radius: 0.6, direction: _dir.set(0, 0.3, 0),
        speed: 9.5, speedVar: 0.8, spread: 1.7, size: 0.19, sizeVar: 0.6,
        life: 0.5, lifeVar: 0.5, color: 0xffa040 });

    // 飞散的炭屑：带自转，正常混合（它们是实物不是光）
    particles.get("ember.char", { capacity: 900, shape: Shape.SHARD, additive: false })
      .emit(44, { position: _pos.copy(P).setY(0.6), radius: 0.7, direction: _dir.set(0, 0.9, 0),
        speed: 6.5, speedVar: 0.75, spread: 1.1, size: 0.14, sizeVar: 0.8,
        life: 1.4, lifeVar: 0.5, spin: 8, color: 0x8a6a58 });

    decals?.spawn(DecalKind.SCORCH, P, { size: 3.2, life: 3.0, color: 0x2a1508 });
    decals?.spawn(DecalKind.SHOCKWAVE, P, { size: 4.2, life: 0.7, color: 0xffa040 });
  }

  animate(t, dt) {
    /* 起手是一个紧实的球，之后展开 —— 「从紧到散」。
       uReach 从 55% 涨到 100% 再略收，模拟火焰吃完燃料后的塌缩。 */
    const bloom = t < 0.18
      ? 0.55 + seg(t, 0, 0.18) * 0.45
      : 1.0 - seg(t, 0.6, 1.0) * 0.35;
    this.flame.uniforms.uReach.value = 3.4 * bloom;

    /* ── 持续上升的余烬和浓烟 ──
     * 这是烬和其它三个最大的区别：它**烧了两秒多**，所以粒子必须持续补充。
     * 只在出生时发射的话，1 秒后火焰主体还在而周围什么都没有，
     * 读成"一个火焰模型挂在那里"。
     *
     * 发射率随生命衰减：燃料在烧完。恒定发射率读成"一个稳定的火把"。 */
    const parts = this.ctx.particles;
    if (parts && t < 0.85) {
      const rate = 105 * (1 - seg(t, 0.25, 0.9) * 0.75);
      this._rise = (this._rise ?? 0) + dt * rate;
      const n = Math.floor(this._rise);
      this._rise -= n;
      if (n > 0) {
        const P = this.position;
        // 余烬：小、亮、飘着上升，带湍流
        const embers = parts.get("ember.motes", { capacity: 1600, shape: Shape.EMBER });
        embers.uniforms.uGravity.value.set(0, 1.6, 0);   // **向上**的"重力"：热气流
        embers.uniforms.uTurbulence.value = 0.55;
        embers.uniforms.uDrag.value = 0.9;
        embers.emit(n, { position: _pos.copy(P).setY(0.4), radius: 1.1,
          direction: _dir.set(0, 1, 0), speed: 2.2, speedVar: 0.7, spread: 0.6,
          size: 0.13, sizeVar: 0.7, life: 1.3, lifeVar: 0.5, color: 0xff9040 });

        // 浓烟：慢、大、越飘越大
        if (n > 1) {
          const smoke = parts.get("ember.smoke", { capacity: 800, shape: Shape.SMOKE, additive: false });
          smoke.uniforms.uGravity.value.set(0, 0.9, 0);
          smoke.uniforms.uTurbulence.value = 0.4;
          smoke.uniforms.uEndSize.value = 2.4;      // 烟要**变大**，火星要缩小
          smoke.emit(Math.ceil(n / 3), { position: _pos.copy(P).setY(0.8), radius: 0.9,
            direction: _dir.set(0, 1, 0), speed: 1.5, speedVar: 0.6, spread: 0.5,
            size: 0.9, sizeVar: 0.5, life: 1.8, lifeVar: 0.4, spin: 0.6, color: 0x4a3e38 });
        }
      }
    }

    /* 碎屑：被爆炸顶起来再落下，各自有生灭相位 ——
       统一起落的话整堆同时出现同时消失，读成一次闪烁。 */
    const counts = new Array(RUBBLE_VARIANTS).fill(0);
    for (let i = 0; i < this.emberDice.length; i += 1) {
      const d = this.emberDice[i];
      const variant = i % RUBBLE_VARIANTS;
      const slot = counts[variant];
      if (slot >= EMBER_SLOTS) continue;

      // 各自的局部时间：早出晚出错开
      const local = Math.max(0, Math.min(1, (t - d.phase * 0.22) / 0.78));
      if (local <= 0) continue;

      const r = d.drift * 2.2 * Math.pow(local, 0.55);
      // 抛物线：被顶上去再落回来
      const y = Math.sin(local * Math.PI) * d.rise * 1.6 + d.size;
      _pos.set(Math.cos(d.angle) * r, y, Math.sin(d.angle) * r);

      _axis.set(Math.cos(d.tilt), 0.7, Math.sin(d.tilt)).normalize();
      _quat.setFromAxisAngle(_axis, t * d.spin * 5);
      // 落地前缩小：烧尽了
      /* 炭条是**长条**：z 方向拉长 3~5 倍。等比缩放会得到一根短粗的柱，
         那读成"小石头"，木炭的辨识度就没了。 */
      const shrink = 1 - 0.45 * seg(local, 0.6, 1);
      _scale.set(d.size * shrink, d.size * shrink, d.size * shrink * (3.2 + d.rise));
      _mat.compose(_pos, _quat, _scale);

      this.embers[variant].setMatrixAt(slot, _mat);
      counts[variant] = slot + 1;
    }
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      this.embers[v].count = counts[v];
      this.embers[v].instanceMatrix.needsUpdate = true;
    }
    // 位置固定：原地翻腾，不推不飞
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 4. 卷 (Rend Vortex) —— 把周围绞进来再炸开
 *
 * 设计稿：_提案 §D。判定 zone，两段式。
 * 四个里唯一**先向内后向外**的 —— 也是全部技能里唯一有"吸"的。
 * ══════════════════════════════════════════════════════════════════════ */
export class RendVortexAbility extends ForgeAbility {
  /** 吸的阶段占多长。之后是炸。 */
  static SUCK = 0.55;
  /** 流线从多远开始被吸进来，米。判定层的 zone 半径读它。 */
  /**
   * 流线能伸到多远，米。
   *
   * ── 这个常数差点变成第二份真相 ──
   * 材质里 `uReach` 也有一份，我改材质那份（3.6→2.6）时忘了改这里，
   * 于是视觉收到 2.6m 而判定还在 3.6m —— 表现是"看着没碰到但掉血了"。
   * 这正是文件头说的"尺寸只有一个来源"要防的东西。
   *
   * 保留这个常数是因为 build() 之前就要用它（星芒和地面盘按它定比例），
   * 但 **`waveRadius` 一律读材质的 uniform**，那是唯一的真相。
   */
  static REACH = 2.6;

  constructor(scene, ctx) {
    super("rend", scene, 1.7, ctx);
  }

  build() {
    const STRANDS = 24;
    this.spiral = createSpiralMaterial(5, STRANDS);
    this.spiral.uniforms.uReach.value = RendVortexAbility.REACH;
    const mesh = new Mesh(createSpiralStrandGeometry(64, STRANDS), this.spiral);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.materials.push(this.spiral);

    const SPIKES = 8;
    this.star = createStarburstMaterial(6, SPIKES);
    this.star.uniforms.uReach.value = RendVortexAbility.REACH * 1.25;
    const starMesh = new Mesh(createStarburstGeometry(SPIKES, 8), this.star);
    starMesh.frustumCulled = false;
    this.group.add(starMesh);
    this.materials.push(this.star);

    this.scorch = createScorchMaterial(19);
    this.scorch.uniforms.uRadius.value = RendVortexAbility.REACH * 0.9;
    const disc = new Mesh(createGroundDiscGeometry(96, 12), this.scorch);
    disc.frustumCulled = false;
    this.group.add(disc);
    this.materials.push(this.scorch);

    /* ── 被绞进来的实体碎块 ──
     * 设计稿里那句「被卷进来的碎片在切向运动的同时**自转**，
     * 这是"绞"和"吸"的区别」——自转必须发生在一个**有朝向**的东西上，
     * 而发光流线没有朝向。所以这一条只有实体能表达。
     *
     * 余温给得低（0.35）：这些是被卷起来的**冷石头**，不是能量。
     * 只有旋涡本身是发光的，石头衬托它。 */
    this.debris = [];
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      /* ── 撕开的铁皮，不是碎石 ──
       * 旋涡绞碎的是场地里的废铁：薄板、边缘锋利、轮廓被撕成锯齿。
       * 薄板在翻滚时会周期性地"消失又出现"（转到侧面几乎不可见），
       * 那个闪烁正是金属薄片翻转的读感，碎石块做不出来。 */
      const geometry = attachInstanceAttributes(
        createShardPlateGeometry({ seed: 31 + v * 6.1, sides: 6 + v, thickness: 0.05 }),
        DEBRIS_SLOTS
      );
      const material = createSolidMaterial({
        material: "scrapSteel", charged: 0.3, seed: 17 + v,
      });
      const mesh = new InstancedMesh(geometry, material, DEBRIS_SLOTS);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      this.debris.push(mesh);
    }
    this.debrisDice = [];
    for (let i = 0; i < DEBRIS_COUNT; i += 1) {
      this.debrisDice.push({
        a0: (i / DEBRIS_COUNT) * Math.PI * 2 + Math.random() * 0.4,
        r0: 0.55 + Math.random() * 0.45,     // 从多远开始被吸
        height: 0.25 + Math.random() * 1.1,
        size: 0.12 + Math.random() * 0.2,
        spin: (Math.random() - 0.5) * 11,    // 自转 —— "绞"和"吸"的区别
        tilt: Math.random() * Math.PI,
      });
    }
  }

  onSpawn() {
    this._place(this.origin.x, this.origin.z);
    this._suckEmit = 0;
    this._blown = false;

    const { decals } = this.ctx;
    /* 阵纹：四个技能里**唯一**用 GLYPH 的。
       它代表"这是人为召唤的东西"，和崩山/烬的自然爆裂痕迹形成对比 ——
       四个技能的地贴各不相同，这也是"表现形式不重复"的一部分。 */
    decals?.spawn(DecalKind.GLYPH, this.origin, {
      size: RendVortexAbility.REACH * 1.1, life: 1.5, color: 0xd8321e,
    });
  }

  animate(t, dt) {
    const S = RendVortexAbility.SUCK;

    /* 吸：0 → S，用 pow 让它**越到后面越急** —— 匀速吸读不出"收紧"。 */
    this.spiral.uniforms.uSuck.value = Math.pow(seg(t, 0, S), 0.7);
    /* 炸：S → 1，反过来前段极快。这是明确的"转折"，
       「不停转的是持续场，卷必须有明确的炸的时刻」。 */
    const blow = seg(t, S, 1);
    this.spiral.uniforms.uBlow.value = Math.pow(blow, 0.55);
    /* 星芒只在炸开那一下。窗口窄到只有 0.22 的生命 ——
       给宽了会读成"一个星形的东西挂在那里"。 */
    this.star.uniforms.uFlash.value = seg(t, S - 0.02, S + 0.30);

    /* ══ 粒子：两段式，和其它三个技能的"一次性发散"完全不同 ══ */
    const { particles, decals, bursts } = this.ctx;
    if (particles) {
      const O = this.origin;

      if (t < S) {
        /* ── 吸入段：粒子从外圈**向心**飞 ──
         * 崩山/烬/贯的粒子全都向外，只有这里向内。
         * 而且是**切向**进入（速度带一个垂直于半径的分量），
         * 所以看起来是绞进去而不是掉进去 —— 那正是"旋涡"和"洞"的区别。 */
        this._suckEmit = (this._suckEmit ?? 0) + dt * 165;
        const n = Math.floor(this._suckEmit);
        this._suckEmit -= n;
        if (n > 0) {
          const motes = particles.get("rend.intake", { capacity: 1800, shape: Shape.STREAK, stretch: true });
          motes.uniforms.uGravity.value.set(0, 0, 0);   // 旋涡里没有重力，只有向心
          motes.uniforms.uDrag.value = 0.35;
          const R = RendVortexAbility.REACH;
          for (let i = 0; i < n; i += 1) {
            const a = Math.random() * Math.PI * 2;
            const r = R * (0.75 + Math.random() * 0.5);
            _pos.set(Math.cos(a) * r, 0.15 + Math.random() * 1.4, Math.sin(a) * r).add(O);
            // 向心 + 切向：这两项的比例决定螺旋有多"紧"
            _dir.set(-Math.cos(a) * 1.0 - Math.sin(a) * 1.35, 0.12,
                     -Math.sin(a) * 1.0 + Math.cos(a) * 1.35).normalize();
            motes.emit(1, { position: _pos, radius: 0.1, direction: _dir,
              speed: 6.5, speedVar: 0.3, spread: 0.12, size: 0.15, sizeVar: 0.5,
              life: 0.62, lifeVar: 0.25, color: 0xff6a34 });
          }
        }
      } else if (!this._blown) {
        /* ── 炸开：一次性，向外 ──
         * 方向整个翻转。这个 180° 的转折是"卷"的签名，
         * 也是它和另外三个技能在**时间结构**上的区别：
         * 它们是"炸开→消散"，卷是"收拢→炸开→消散"。 */
        this._blown = true;
        bursts?.spawn(_pos.copy(O).setY(0.9), { radius: 1.8, life: 0.5, displace: 0.46,
          core: "#ffe0c8", edge: "#c8321c" });

        particles.get("rend.blast", { capacity: 1400, shape: Shape.STREAK, stretch: true })
          .emit(84, { position: _pos.copy(O).setY(0.7), radius: 0.5, direction: _dir.set(0, 0.28, 0),
            speed: 13, speedVar: 0.8, spread: 1.9, size: 0.2, sizeVar: 0.6,
            life: 0.6, lifeVar: 0.5, color: 0xffa060 });

        // 被绞碎的铁屑向外甩
        particles.get("rend.scrap", { capacity: 900, shape: Shape.SHARD, additive: false })
          .emit(46, { position: _pos.copy(O).setY(0.6), radius: 0.6, direction: _dir.set(0, 0.55, 0),
            speed: 8.5, speedVar: 0.8, spread: 1.5, size: 0.15, sizeVar: 0.7,
            life: 1.2, lifeVar: 0.5, spin: 9, color: 0xa8a09a });

        decals?.spawn(DecalKind.SHOCKWAVE, O, { size: 5.4, life: 0.8, color: 0xffa060 });
        decals?.spawn(DecalKind.CRACK, O, { size: 3.8, life: 2.0, color: 0xd8321e });
      }
    }

    /* ── 碎块走**和着色器里流线同一条曲线** ──
     * 半径收缩 + 角度增加，且角度增量和半径挂钩（越靠中心转得越快，
     * 角动量守恒的直觉）。两边��开写的话，石头和流线迟早分家，
     * 表现成"石头在旋涡外面自己转圈"。 */
    const suck = this.spiral.uniforms.uSuck.value;
    const blowV = this.spiral.uniforms.uBlow.value;
    const reach = this.spiral.uniforms.uReach.value;
    const counts = new Array(RUBBLE_VARIANTS).fill(0);

    for (let i = 0; i < this.debrisDice.length; i += 1) {
      const d = this.debrisDice[i];
      const variant = i % RUBBLE_VARIANTS;
      const slot = counts[variant];
      if (slot >= DEBRIS_SLOTS) continue;

      const r0 = reach * d.r0;
      // 吸：半径收缩到 6%
      let r = r0 * (1 - 0.94 * suck);
      // 炸：沿半径甩出去
      r += blowV * reach * 1.35;
      // 切向：越靠中心转得越快
      const swirl = suck * (2.6 + 1.8 * (1 - r / Math.max(r0, 1e-3)));
      const a = d.a0 + swirl * 1.4;

      const y = d.height * (1 - blowV * 0.55) + d.size;
      _pos.set(Math.cos(a) * r, y, Math.sin(a) * r);

      // 自转：这是"绞"和"吸"的区别，发光流线表达不了这一条
      _axis.set(Math.cos(d.tilt), 0.65, Math.sin(d.tilt)).normalize();
      _quat.setFromAxisAngle(_axis, t * d.spin * 6);
      /* 铁皮是**片**：xy 铺开、z 极薄。几何本身已经是薄板，
         这里再拉宽一点让它更接近"一块被撕下来的板"。 */
      const k = d.size * (1 - 0.5 * seg(t, 0.82, 1));
      _scale.set(k * 2.2, k * 2.2, k);
      _mat.compose(_pos, _quat, _scale);

      this.debris[variant].setMatrixAt(slot, _mat);
      counts[variant] = slot + 1;
    }
    for (let v = 0; v < RUBBLE_VARIANTS; v += 1) {
      this.debris[v].count = counts[v];
      this.debris[v].instanceMatrix.needsUpdate = true;
    }

    this.position.copy(this.origin);
  }

  /**
   * 当前判定半径，米。
   *
   * 两段式所以判定也是两段：吸的时候范围**收缩**（被拉进来的敌人才吃伤害），
   * 炸的时候范围外扩。和着色器里流线的 r 走同一个方向。
   */
  destroy() {
    super.destroy();
    this._blown = false;
  }

  get waveRadius() {
    const S = RendVortexAbility.SUCK;
    // 读**材质的** uReach，不读静态常数 —— 见 REACH 那里的注释
    const R = this.spiral.uniforms.uReach.value;
    if (this.u < S) return R * (1 - 0.35 * seg(this.u, 0, S));
    return R * (0.65 + 0.75 * Math.pow(seg(this.u, S, 1), 0.55));
  }
}

/**
 * 四个技能的构造表。
 *
 * id 全部是新的（shock / pierce / ember / rend）—— 上一版那四个
 * （mirror / talisman / vine / echo）连同 src/forge/ 整个目录一起删了，
 * 沿用旧 id 只会让 git 历史里的两版在搜索时混在一起。
 */
export const FORGE_ABILITIES = Object.freeze({
  shock: ShockRingAbility,
  pierce: PierceLanceAbility,
  ember: EmberBurstAbility,
  rend: RendVortexAbility,
});

export { ForgeAbility };
