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

import { Group, Mesh, InstancedMesh, Vector3, Matrix4, Quaternion } from "three";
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

    this.group = new Group();
    this.group.name = `Forge:${spec.id}`;
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    scene.add(this.group);

    this.phase = Phase.IDLE;
    this.age = 0;
    this.u = 0;
    this.position = new Vector3();
    this.origin = new Vector3();
    this.direction = new Vector3(0, 0, 1);
    this.length = 1;
    this.castId = null;

    /** 所有发光层的材质，统一推进 u 和淡出。 */
    this.glowMaterials = [];
    /** 实体层的材质，统一改余温。 */
    this.solidMaterials = [];
    /** 实例化层：{ mesh, dice, slots } —— animate 里写实例矩阵。 */
    this.pools = [];

    spec.build?.(this);
  }

  get isActive() { return this.phase !== Phase.IDLE && this.phase !== Phase.DONE; }
  get isFinished() { return this.phase === Phase.DONE; }

  /* ── 建层的三个入口 ─────────────────────────────────────────────── */

  /** 加一个发光层（加法混合、不投影）。 */
  glow(geometry, material, { y = 0, parent = null } = {}) {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    if (y) mesh.position.y = y;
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
    if (yaw === 0) _m.makeTranslation(x, 0, z);
    else { _m.makeRotationY(yaw); _m.setPosition(x, 0, z); }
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
    this.phase = Phase.TRAVEL;
    this.group.visible = true;

    // 每次施法换种子：同一招连放两次不该长得一模一样
    for (const m of this.glowMaterials) m.uniforms.uSeed.value = Math.random() * 100;

    /* 根节点默认转到瞄准方向。技能里凡是"沿 +Z"的层就自动对准了，
       以自身为心的技能不受影响（旋转对圆对称的东西无效）。 */
    this._root(this.origin.x, this.origin.z, Math.atan2(this.direction.x, this.direction.z));
    this.spec.spawn?.(this);
    return this;
  }

  update(dt) {
    if (!this.isActive) return;
    this.age += dt;
    const t = Math.min(1, this.age / this.duration);
    this.u = t;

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
