/**
 * 技能基类 + 层系统。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么是"层"
 * ══════════════════════════════════════════════════════════════════════
 * 上游一个技能是十来层叠出来的：
 *   主体 + 4 套粒子 + 爆裂球 + 地面裂纹 + 焦痕 + 动态光 + 震屏 + 屏闪
 * 我上一版只做了**主体一层**，所以看着就是几个石头 —— 这是"精细度"
 * 差距的真正来源，不是手法差距。
 *
 * 所以这一版把"层"做成一等公民：一个技能声明它有哪些层、每层什么时候
 * 出现、怎么动。加一层是加一行数据，不是抄一份代码。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 生命周期契约（和上游一致，判定层一行不用改）
 * ══════════════════════════════════════════════════════════════════════
 *   phase      'idle' | 'travel' | 'impact' | 'fade' | 'done'
 *   isActive   不是 idle 也不是 done
 *   u          0..1 的推进度
 *   position   当前"焦点"的世界坐标
 *   castId     由桥接层写入
 */

import { Group, Mesh, InstancedMesh, Vector3, Matrix4, Quaternion, NormalBlending } from "three";
import { advance, frame } from "./glow.js";

export const Phase = Object.freeze({
  IDLE: "idle", TRAVEL: "travel", IMPACT: "impact", FADE: "fade", DONE: "done",
});

/* 复用的暂存量。每帧每实例 new 一组的话，一次施法要分配上百个对象 ——
   战斗中每次 new 都是一次潜在的 GC 抖动。 */
const _m = new Matrix4();
const _pos = new Vector3();
const _axis = new Vector3();
const _quat = new Quaternion();
const _scale = new Vector3();

/** 0..1 的分段映射并夹紧。几乎每个技能都要按段推进，写一次。 */
export const seg = (t, a, b) => Math.max(0, Math.min(1, (t - a) / Math.max(b - a, 1e-4)));
export const clamp01 = (v) => Math.max(0, Math.min(1, v));

/*
 * 自研技能统一的演出曲线。
 *
 * 导入技能的“快”不是简单把总时长砍半，而是主要位移和形变集中在前半秒，
 * 后面仍留烟、碎屑和地面痕迹。指数曲线把 50% 的真实时间推进到约 83%，
 * 因而每个技能原有的分段事件会更早撞在一起，但收尾仍有空间。
 */
const QUICKNESS = 3.2;
const QUICKNESS_NORM = 1 - Math.exp(-QUICKNESS);
export const snappyProgress = (raw) => {
  const t = clamp01(raw);
  return clamp01((1 - Math.exp(-QUICKNESS * t)) / QUICKNESS_NORM);
};

/*
 * 一个有阻尼的整体尺度阶跃：0 → 约 1.19 的过冲 → 小幅回摆 → 1。
 * 统一作用在技能根节点上，所以实体、光效和残留共享同一次“砰”地弹开，
 * 不会出现主体回弹而粒子仍匀速飘的脱节。上限限制在 1.22，避免视觉范围
 * 短暂大到和实际判定完全脱离。
 */
export const elasticScale = (raw) => {
  const t = clamp01(raw);
  const damp = Math.exp(-7 * t);
  const scale = 1 - damp * (Math.cos(16 * t) + 0.28 * Math.sin(16 * t));
  return Math.max(0, Math.min(1.22, scale));
};

export class ForgeAbility {
  /**
   * @param spec {
   *   id, label, duration,
   *   build(ability): 建层；返回值忽略，层通过 this.layer(...) 登记
   *   animate(ability, t, dt): 每帧
   *   focus?(ability, t): 返回判定焦点的局部偏移；缺省是原点
   * }
   */
  constructor(spec, scene) {
    this.spec = spec;
    this.id = spec.id;
    this.element = spec.id;
    this.label = spec.label;
    this.duration = spec.duration ?? 1.5;
    this.scene = scene;

    /**
     * ── 可调参数 ──
     * `spec.params` 声明这个技能有哪些数字可以调，`this.p` 是它们的**当前值**。
     *
     * 为什么要这一层：上游那套的真正优势不是几何库，是**每个技能暴露几十个
     * 参数、在浏览器里实时拖**。我一直在源码里写死数字，改一次要重新加载 ——
     * 所以每个技能只调过两三轮就交付了，而调三十轮的东西必然更好。
     *
     * 技能实现里读 `a.p.xxx` 而不是写字面量。没声明的技能 `p` 是空对象，
     * 老技能一行不用改。
     */
    this.paramSpec = spec.params ?? {};
    this.p = {};
    for (const [key, def] of Object.entries(this.paramSpec)) this.p[key] = def.value;

    this.group = new Group();
    this.group.name = `Forge:${spec.id}`;
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    scene.add(this.group);

    this.phase = Phase.IDLE;
    this.age = 0;
    this.u = 0;
    this.rawU = 0;
    this.presentationScale = 0;
    this.position = new Vector3();
    this.origin = new Vector3();
    this.direction = new Vector3(0, 0, 1);
    this.length = 1;
    this.yaw = 0;
    this.castId = null;

    /** 所有发光层的材质，统一推进 u 和淡出。 */
    this.glowMaterials = [];
    /** 实体层的材质，统一改余温。 */
    this.solidMaterials = [];
    /** 实例化层：{ mesh, dice, slots } —— animate 里写实例矩阵。 */
    this.pools = [];

    spec.build?.(this);
    this.applyParams();
  }

  get isActive() { return this.phase !== Phase.IDLE && this.phase !== Phase.DONE; }
  get isFinished() { return this.phase === Phase.DONE; }
  get paramCount() { return Object.keys(this.paramSpec).length; }

  /**
   * 把参数对象同步到已经存在的材质 / 几何实例。
   *
   * 上游编辑器能在暂停时继续生效，靠的不是重放技能，而是零时长帧里仍然
   * 从 settings 读尺寸。这里沿用同一条规则：参数只保存无量纲随机结果之外的
   * 尺寸和时间，`configure` 改 uniform，`animate(..., dt=0)` 重算当前帧姿态。
   */
  applyParams() {
    this.spec.configure?.(this, this.p);
    return this;
  }

  setParam(key, value) {
    const def = this.paramSpec[key];
    if (!def) return false;
    let next = Number(value);
    if (!Number.isFinite(next)) return false;
    if (Number.isFinite(def.min)) next = Math.max(def.min, next);
    if (Number.isFinite(def.max)) next = Math.min(def.max, next);
    if (def.integer) next = Math.round(next);
    this.p[key] = next;
    this.applyParams();
    return true;
  }

  setParams(values = {}) {
    let changed = false;
    for (const [key, value] of Object.entries(values)) {
      const def = this.paramSpec[key];
      if (!def) continue;
      let next = Number(value);
      if (!Number.isFinite(next)) continue;
      if (Number.isFinite(def.min)) next = Math.max(def.min, next);
      if (Number.isFinite(def.max)) next = Math.min(def.max, next);
      if (def.integer) next = Math.round(next);
      this.p[key] = next;
      changed = true;
    }
    if (changed) this.applyParams();
    return changed;
  }

  resetParams() {
    for (const [key, def] of Object.entries(this.paramSpec)) this.p[key] = def.value;
    this.applyParams();
  }

  /* ── 建层的三个入口 ─────────────────────────────────────────────── */

  /** 加一个发光层（加法混合、不投影）。 */
  glow(geometry, material, { y = 0, parent = null } = {}) {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    if (y) mesh.position.y = y;
    /* ── 混合方式决定画的先后 ──
       两种都关了 depthWrite，所以深度缓冲挡不住它们，**顺序全靠 renderOrder**。
       正常混合的烟要先画：它是"挡住背后"的，画在加法层之后会把光盖掉；
       而加法层无论何时画都只是往上加，画在最后正好。
       上游同一套编号（10 / 12），这里跟着用，混在同一个场景里才不会打架。 */
    mesh.renderOrder = material.blending === NormalBlending ? 10 : 12;
    (parent ?? this.group).add(mesh);
    this.glowMaterials.push(material);
    return mesh;
  }

  /** 加一个实体层（接光、投影）。 */
  solid(geometry, material, { parent = null } = {}) {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    /* 手动写矩阵：父 group 关了 matrixAutoUpdate，three **不会**
       去遍历子节点重算世界矩阵。改 position 一点效果都没有 ——
       上一版矛停在原点竖着不动就是这个原因，症状看起来像"几何方向错了"。 */
    mesh.matrixAutoUpdate = false;
    (parent ?? this.group).add(mesh);
    this.solidMaterials.push(material);
    return mesh;
  }

  /**
   * 加一个实例化实体层（一堆碎石/冰晶/刺）。
   *
   * @param variants 几个几何变体。**多个变体是必要的** —— 上游冰晶的注释：
   *   "three draw calls buys real silhouette variety that per-instance
   *    scaling alone cannot, because the *facets* differ"
   * @param dice     每个实例的骰子。只存**无量纲**的随机量，
   *                 米/弧度/秒一律每帧对着 uniform 重新解析。
   */
  pool(variants, material, count, dice) {
    const slots = Math.ceil(count / variants.length);
    const meshes = variants.map((geometry) => {
      const mesh = new InstancedMesh(geometry, material, slots);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    });
    this.solidMaterials.push(material);
    const entry = { meshes, dice, slots, count };
    this.pools.push(entry);
    return entry;
  }

  /* ── 写实例矩阵 ─────────────────────────────────────────────────── */

  /**
   * 按 `place(die, i) → {pos, scale, spin, axis} | null` 重写一个池子。
   * 返回 null 表示这个实例这一帧不出现（还没生成 / 已经消失）。
   */
  fill(entry, place) {
    const n = entry.meshes.length;
    const counts = new Array(n).fill(0);
    for (let i = 0; i < entry.dice.length; i += 1) {
      const v = i % n;
      const slot = counts[v];
      if (slot >= entry.slots) continue;
      const r = place(entry.dice[i], i);
      if (!r) continue;
      _pos.copy(r.pos);
      _axis.copy(r.axis ?? _axis.set(0, 1, 0)).normalize();
      _quat.setFromAxisAngle(_axis, r.spin ?? 0);
      /* scale 可以是数字（等比）或 Vector3（各轴不同）。
         柱状的东西必须能各轴不同 —— 石柱是"细而高"，等比缩放
         只会得到又粗又高的方块。 */
      if (typeof r.scale === "number" || r.scale == null) _scale.setScalar(r.scale ?? 1);
      else _scale.copy(r.scale);
      _m.compose(_pos, _quat, _scale);
      entry.meshes[v].setMatrixAt(slot, _m);
      counts[v] = slot + 1;
    }
    for (let v = 0; v < n; v += 1) {
      entry.meshes[v].count = counts[v];
      entry.meshes[v].instanceMatrix.needsUpdate = true;
    }
  }

  /** 摆一个非实例化的 mesh（矛、球）。 */
  place(mesh, pos, scale = 1, quat = null) {
    _pos.copy(pos);
    _quat.copy(quat ?? _quat.identity());
    if (typeof scale === "number") _scale.setScalar(scale);
    else _scale.copy(scale);
    _m.compose(_pos, _quat, _scale);
    mesh.matrix.copy(_m);
    mesh.matrixWorldNeedsUpdate = true;
  }

  /* ── 生命周期 ───────────────────────────────────────────────────── */

  _root(x, z, yaw = 0) {
    _pos.set(x, 0, z);
    _quat.setFromAxisAngle(_axis.set(0, 1, 0), yaw);
    _scale.setScalar(this.presentationScale);
    _m.compose(_pos, _quat, _scale);
    this.group.matrix.copy(_m);
    this.group.matrixWorldNeedsUpdate = true;
  }

  spawn(origin, direction, distance) {
    this.origin.set(origin.x, 0, origin.z);
    this.direction.copy(direction).setY(0);
    if (this.direction.lengthSq() < 1e-6) this.direction.set(0, 0, 1);
    this.direction.normalize();
    this.length = Math.max(0.1, distance ?? 1);
    this.position.copy(this.origin);

    this.age = 0;
    this.u = 0;
    this.rawU = 0;
    this.presentationScale = 0;
    this.phase = Phase.TRAVEL;
    this.group.visible = true;

    // 每次施法换种子：同一招连放两次不该长得一模一样
    for (const m of this.glowMaterials) m.uniforms.uSeed.value = Math.random() * 100;

    /* 根节点默认转到瞄准方向。技能里凡是"沿 +Z"的层就自动对准了，
       以自身为心的技能不受影响（旋转对圆对称的东西无效）。 */
    this.yaw = Math.atan2(this.direction.x, this.direction.z);
    this._root(this.origin.x, this.origin.z, this.yaw);
    this.spec.spawn?.(this);
    return this;
  }

  /**
   * 让附身型效果跟随宿主。只移动技能根节点，不改局部动画；铁衣的甲片因此
   * 仍按自己的时间线开合，但角色走动时不会把一副空甲留在原地。
   */
  follow(origin) {
    if (!this.isActive || !origin) return false;
    this.origin.set(origin.x, 0, origin.z);
    this.position.copy(this.origin);
    this._root(this.origin.x, this.origin.z, this.yaw);
    return true;
  }

  update(dt) {
    if (!this.isActive) return;
    this.age += dt;
    const rawT = Math.min(1, this.age / this.duration);
    const t = snappyProgress(rawT);
    this.rawU = rawT;
    this.u = t;
    this.presentationScale = elasticScale(rawT);
    this._root(this.origin.x, this.origin.z, this.yaw);

    if (t < 0.55) this.phase = Phase.TRAVEL;
    else if (t < 0.8) this.phase = Phase.IMPACT;
    else this.phase = Phase.FADE;

    /* 统一的收尾淡出。上一版每个技能各写一次，加淡出时漏了一个，
       那个技能在结束时突然消失而不是淡出。 */
    const fade = 1 - seg(t, 0.85, 1.0);
    for (const m of this.glowMaterials) advance(m, t, fade);

    this.spec.animate?.(this, t, dt);

    // 判定焦点。缺省在原点；直线技能覆盖它
    const f = this.spec.focus?.(this, t);
    if (f) this.position.copy(this.origin).addScaledVector(this.direction, f);
    else this.position.copy(this.origin);

    if (this.age >= this.duration) this.destroy();
  }

  /**
   * 归还池子。**设回 IDLE 而不是 DONE** —— 和上游同一条规矩：
   * DONE 只在被回收前一瞬存在，判定层靠 isActive + castId 判生死。
   *
   * u 留在 1 不清零：清零会让 u 在最后一帧从 1 掉回 0，
   * "进度倒退"在任何读它的地方都是错的信号。下一次 spawn 会重置。
   */
  destroy() {
    this.phase = Phase.IDLE;
    this.group.visible = false;
    this.age = 0;
    this.u = 1;
    this.rawU = 1;
    this.presentationScale = 1;
    this.spec.reset?.(this);
  }

  dispose() {
    this.group.traverse((n) => {
      n.geometry?.dispose?.();
      const m = n.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose?.();
    });
    this.scene.remove(this.group);
  }
}

export { frame };
