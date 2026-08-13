import * as THREE from "three";
import { AbilityPhase } from "../linear/abilities/Ability.js";
import { CastShape } from "../linear/config/settings.js";
import { skillById } from "./skills.js";

/**
 * 把上游纯视觉的技能接到当前的敌人伤害上。
 *
 * ── 分工 ──
 * 上游的 Ability 只知道自己推进到哪、处在哪个阶段；它不认识敌人，也不该认识。
 * 这一层每帧读它的 `position` / `u` / `phase`，翻译成 EnemyField 的三种查询。
 * 伤害数值、祝福倍率、顿帧和震屏全部留在这一侧 —— 升级上游代码时玩法不受影响。
 *
 * ── 伤害量从哪来 ──
 * **不新开一张数值表。** 上游 settings 里的 `range` / `speed` / `cooldown`
 * 已经表达了「这一发多远、多快、多贵」，冷却长的就该疼。所以伤害由冷却推导：
 * 一个 1.6s 冷却的大招（Nova Beam / Glacial Crown）自然比 0.4s 的冰枪疼。
 * 这条规矩和 enemy.js 的 hitSpecFor 是同一个思路 —— 从已有的数推导，
 * 避免出现两份互相漂移的真相。
 *
 * ── 为什么区分瞬发和持续 ──
 * 冰枪、雷矛、陨石是「推进到哪打到哪」，一个敌人整段只该吃一次。
 * 光束、雷网、冰冠是**站着的场**，站在里面就该持续掉血，所以按固定 tick 走。
 * 判定层的 castId 去重保证了这两种都和帧率无关（见 verify-casting-damage）。
 */

/** 每个技能的判定形状与手感参数。缺省值走 DEFAULT。 */
const DAMAGE_SPEC = {
  // ── Linear：沿线推进 ──
  ice: { kind: "segment", radius: 1.6, shake: 0.5, stop: 0.05 },
  thunder: { kind: "segment", radius: 1.0, shake: 0.45, stop: 0.04 },
  meteor: { kind: "segment", radius: 2.0, shake: 0.8, stop: 0.07 },
  // 光束落点烧 1.15 秒 —— 走完之后在终点持续结算
  beam: { kind: "segment", radius: 1.1, shake: 0.7, stop: 0.06, hold: { radius: 2.2, tick: 0.25 } },

  // ── Linear：区域 ──
  snare: { kind: "zone", shake: 0.55, stop: 0.05, tick: 0.4 },
  glacier: { kind: "zone", shake: 0.75, stop: 0.06, tick: 0.5 },

  // ── Avatar：沿曲线扫掠 ──
  fire: { kind: "curve", radius: 1.5, shake: 0.5, stop: 0.05 },
  water: { kind: "curve", radius: 1.5, shake: 0.45, stop: 0.05 },
  earth: { kind: "curve", radius: 1.8, shake: 0.7, stop: 0.06 },
  wind: { kind: "curve", radius: 1.6, shake: 0.45, stop: 0.04 },

  /* ── 自研四条（src/forge/）──
   * 判定形状复用同一套 kind，所以这四条不需要任何新代码路径。
   * 唯一的新东西是 `selfCentered` 和 `growing`，两者都对应一个**别处没有**
   * 的玩法：打自己周围、以及范围随时间变化。 */
  /* 崩山：砸在落点，向外推的锋面，扫过一次就够 —— 不给 tick。
     不再是 selfCentered：它现在是投掷型的，圆心在瞄准的落点上。 */
  shock: { kind: "zone", shake: 0.7, stop: 0.06, growing: true },
  // 贯：沿线扫。半径比冰枪(1.6)细 —— 它是"一根矛"不是"一堵墙"
  pierce: { kind: "segment", radius: 1.15, shake: 0.5, stop: 0.05 },
  // 烬：站在火里持续掉血。tick 0.42 比冰冠(0.5)稍快，因为单次伤害更低
  ember: { kind: "zone", shake: 0.45, stop: 0.04, tick: 0.42 },
  /* 卷：两段式。growing 让判定跟着 waveRadius 走 —— 吸的时候范围收缩、
     炸的时候外扩，和视觉里流线的方向一致。tick 给 0：castId 去重保证
     每个敌人只吃一次，否则"吸+炸"会变成两段伤害叠在一起。 */
  rend: { kind: "zone", shake: 0.75, stop: 0.07, selfCentered: true, growing: true },
};

const DEFAULT = { kind: "segment", radius: 1.4, shake: 0.4, stop: 0.04, tick: 0 };

/**
 * 伤害 = 基准 + 冷却带来的加成。
 * 冷却 0.4s 的冰枪 ≈ 12，1.6s 的光束 ≈ 26 —— 和近战重击（约 18）同一量级，
 * 但大招更疼，符合「冷却就是价格」的直觉。
 */
function damageFor(skill) {
  const cooldown = skill?.cooldown ?? 0.8;
  return 9 + cooldown * 10.5;
}

const _from = new THREE.Vector3();
const _to = new THREE.Vector3();

/**
 * 一次施法的判定状态。技能活着的时候每帧被 tick 一次。
 */
class ActiveCast {
  constructor({ ability, skill, castId, origin, direction, distance, points, pointCount }) {
    this.ability = ability;
    this.skill = skill;
    this.castId = castId;
    this.spec = { ...DEFAULT, ...(DAMAGE_SPEC[skill?.id] ?? {}) };
    this.damage = damageFor(skill);

    this.origin = origin ? origin.clone() : new THREE.Vector3();
    this.direction = direction ? direction.clone() : new THREE.Vector3(0, 0, 1);
    this.distance = distance ?? 0;

    /* 曲线技能：把折线**拷一份**。玩家画完就会重画，
       PathDrawer 的 resampled 是复用缓冲区，直接引用会在下一次绘制时被改写。 */
    this.points = null;
    this.pointCount = 0;
    if (points && pointCount > 1) {
      this.points = [];
      for (let i = 0; i < pointCount; i += 1) this.points.push(points[i].clone());
      this.pointCount = pointCount;
    }

    /** 线段技能已经结算到线上的哪一点（0..1），只往前推进 */
    this.swept = 0;
    this.totalHits = 0;
    this.totalKills = 0;
    this.done = false;
  }

  /**
   * 判定是否该停手。
   *
   * ── 不能只看 phase === DONE ──
   * 上游 AbilityManager 收尾时调的是 `destroy()`，它把 phase 设回 **IDLE**
   * 并把对象**还给池子**，`DONE` 只在被回收前的那一瞬存在，几乎抓不到。
   * 只判 DONE 的话判定永远不回收，区域技能会在效果消失后继续掉血。
   * `isActive` 恰好就是「不是 IDLE 也不是 DONE」，用它。
   *
   * ── 还要认 castId ──
   * 池子会把同一个实例发给下一次施法。那时 phase 又变回 TRAVEL，
   * 光看 isActive 会让旧判定搭上新技能的车，凭空多打一轮伤害。
   * 施法时写在 ability 上的 castId 是唯一能区分「还是不是我那一发」的凭据。
   */
  get finished() {
    if (this.done || !this.ability) return true;
    if (this.ability.castId !== this.castId) return true;   // 已被池子转手
    return !this.ability.isActive;
  }

  /**
   * 推进一帧判定。
   * @returns {{hits:number, kills:number}} 这一帧新造成的命中
   */
  tick(enemies, now, powerScale, reachBonus) {
    if (this.finished) return { hits: 0, kills: 0 };
    const ability = this.ability;
    const phase = ability.phase;
    const spec = this.spec;
    const damage = this.damage * powerScale;

    if (spec.kind === "zone") {
      /* 圆心在哪：
         - 常规区域技能打**落点**（线的远端），travel 阶段还在飞，不结算
         - selfCentered 的打**施法者周围**，从第一帧就该生效 —— 它们是解围技，
           等"飞到"再结算的话，被围住的那一刻恰好什么都不会发生

         用它们的是崩山和卷 —— 两个都打施法者周围。 */
      if (spec.selfCentered) {
        _to.copy(this.origin);
      } else {
        if (phase === AbilityPhase.TRAVEL) return { hits: 0, kills: 0 };
        _to.copy(this.origin).addScaledVector(this.direction, this.distance);
      }
      /* 半径：growing 的技能读能力自己当前的波前半径，其余用固定值。
         `waveRadius` 是能力类算的，和视觉共用同一条 sqrt 曲线 ——
         判定自己再算一遍的话，两条曲线迟早漂移，表现为"看着打到了但没掉血"。 */
      const base = spec.growing && typeof ability.waveRadius === "number"
        ? ability.waveRadius
        : (this.skill?.zoneRadius ?? 4);
      return this.#tally(enemies.strikeZone(_to, {
        radius: base + reachBonus, damage, castId: this.castId, tick: spec.tick, now,
      }));
    }

    if (spec.kind === "curve") {
      if (!this.points) return { hits: 0, kills: 0 };
      /* 只扫「头部已经走过」的那一段。整条一次性结算的话，玩家画完的瞬间
         全场就掉血了，而效果还在起点 —— 视觉和判定对不上是最劝退的一类 bug。 */
      const reach = Math.max(2, Math.ceil(ability.u * this.pointCount));
      return this.#tally(enemies.strikeCurve(this.points, reach, {
        radius: spec.radius + reachBonus, damage, castId: this.castId, now,
      }));
    }

    // ── 线段：只结算「上次到这次之间新推进的那一段」 ──
    const u = phase === AbilityPhase.TRAVEL ? ability.u : 1;
    let result = { hits: 0, kills: 0 };
    if (u > this.swept) {
      _from.copy(this.origin).addScaledVector(this.direction, this.distance * this.swept);
      _to.copy(this.origin).addScaledVector(this.direction, this.distance * u);
      this.swept = u;
      result = enemies.strikeSegment(_from, _to, {
        radius: spec.radius + reachBonus, damage, castId: this.castId, now,
      });
    }

    /* 光束落地后在终点持续烧。这是它和其它线技能唯一的区别，
       用一个可选的 hold 块表达，不给每个技能都加一堆字段。 */
    if (spec.hold && phase !== AbilityPhase.TRAVEL) {
      _to.copy(this.origin).addScaledVector(this.direction, this.distance);
      const held = enemies.strikeZone(_to, {
        radius: spec.hold.radius + reachBonus,
        damage: damage * 0.45,
        castId: `${this.castId}:hold`,
        tick: spec.hold.tick,
        now,
      });
      result = { hits: result.hits + held.hits, kills: result.kills + held.kills };
    }

    return this.#tally(result);
  }

  #tally(result) {
    this.totalHits += result.hits;
    this.totalKills += result.kills;
    return result;
  }

  /** 收尾：把去重记录还回去，免得 Map 跟着敌人一直留着 */
  release(enemies) {
    enemies.releaseCast(this.castId);
    if (this.spec.hold) enemies.releaseCast(`${this.castId}:hold`);
    this.done = true;
  }
}

/**
 * 导入技能的伤害桥。
 *
 * 用法：施法时 `register()`，每帧 `update()`，换房/败北时 `clear()`。
 * 它只吃 EnemyField 和一个回调，不认识角色、相机和 HUD。
 */
export class CastingDamage {
  /**
   * @param enemies EnemyField
   * @param onFeedback ({hits, kills, shake, stop, skill}) => void 演出层回调
   */
  constructor(enemies, onFeedback = null) {
    this.enemies = enemies;
    this.onFeedback = onFeedback;
    this.casts = [];
    this._seq = 0;
  }

  /** 施法时登记一次判定。origin/direction/distance 走线与区域，points 走曲线。 */
  register({ ability, elementId, origin, direction, distance, points, pointCount }) {
    if (!ability) return null;
    const castId = `${elementId}#${this._seq += 1}`;
    ability.castId = castId;
    const cast = new ActiveCast({
      ability,
      skill: skillById(elementId),
      castId,
      origin,
      direction,
      distance,
      points,
      pointCount,
    });
    this.casts.push(cast);
    return cast;
  }

  /**
   * @param dt   秒（顿帧时为 0 —— 顿帧期间伤害也该停）
   * @param now  场内累计时刻，持续伤害的 tick 用它
   */
  update(dt, now, { power = 1, reach = 0 } = {}) {
    if (dt <= 0 || !this.enemies) return;

    for (let i = this.casts.length - 1; i >= 0; i -= 1) {
      const cast = this.casts[i];
      const result = cast.tick(this.enemies, now, power, reach);

      if (result.hits > 0 && this.onFeedback) {
        this.onFeedback({
          hits: result.hits,
          kills: result.kills,
          shake: cast.spec.shake,
          stop: cast.spec.stop,
          skill: cast.skill,
          castId: cast.castId,
        });
      }

      if (cast.finished) {
        cast.release(this.enemies);
        this.casts.splice(i, 1);
      }
    }
  }

  /** 换房、败北、清场：所有在飞的判定立刻作废 */
  clear() {
    for (const cast of this.casts) cast.release(this.enemies);
    this.casts.length = 0;
  }

  get activeCount() {
    return this.casts.length;
  }
}

export { DAMAGE_SPEC, damageFor, CastShape };
