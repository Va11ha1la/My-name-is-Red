import * as THREE from "three";
import { AbilityPhase } from "../linear/abilities/Ability.js";
import { CastShape } from "../linear/config/settings.js";
import { skillById } from "./skills.js";
import { addStatusStack, clearStatusStack, forceDirection } from "../../combat-status.js";

/**
 * 视觉技能 → 玩法判定桥。
 *
 * 每个技能的伤害与机制来自 skills.js 上的 gameplay；本文件只负责按能力进度
 * 选择线段/区域/曲线，并将状态与力施加给本帧真实命中的目标。
 */

const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _direction = new THREE.Vector3();

function statusesFor(spec, target, first) {
  const bossTuned = Boolean(target?.spec && spec.bossStatuses);
  const list = bossTuned ? spec.bossStatuses : spec.statuses;
  return [
    ...(first ? spec.firstStatuses ?? [] : []),
    ...(list ?? []).map((status) => bossTuned ? { ...status, bossTuned: true } : status),
  ];
}

function statusForCast(raw, skillId, power) {
  const status = { ...raw, sourceSkill: skillId };
  if (status.dps != null) status.dps *= power;
  return status;
}

function applyStatuses(target, statuses, skillId, power) {
  for (const raw of statuses) target.applyStatus?.(statusForCast(raw, skillId, power));
}

class ActiveCast {
  constructor({ ability, skill, castId, origin, direction, distance, points, pointCount, host }) {
    this.ability = ability;
    this.skill = skill;
    this.castId = castId;
    this.spec = skill?.gameplay;
    this.host = host;
    if (!this.spec) throw new Error(`技能 ${skill?.id ?? "?"} 缺少 gameplay 规格`);

    this.origin = origin ? origin.clone() : new THREE.Vector3();
    this.direction = direction ? direction.clone().setY(0).normalize() : new THREE.Vector3(0, 0, 1);
    this.distance = distance ?? 0;
    this.points = points ? points.slice(0, pointCount).map((p) => p.clone()) : null;
    this.pointCount = this.points?.length ?? 0;

    this.swept = 0;
    this.lastU = 0;
    this.totalHits = 0;
    this.totalKills = 0;
    this.done = false;
    this.started = false;
    this.finishApplied = false;
    this.firstHit = new Set();
    this.chainStarted = false;
    this.stackTargets = new Set();
    this.hitTicks = new Map();
    this.power = 1;
    this.reach = 0;
    this.refunded = false;
  }

  get finished() {
    if (this.done || !this.ability) return true;
    if (this.ability.castId !== this.castId) return true;
    return !this.ability.isActive;
  }

  #center(ability) {
    if (this.spec.selfCentered || this.skill.selfCentered || this.spec.kind === "buff") {
      return this.host.getPlayerPosition?.() ?? this.origin;
    }
    return _to.copy(this.origin).addScaledVector(this.direction, this.distance);
  }

  #damage(base) {
    return Math.max(0, Number(base) || 0) * this.power;
  }

  #radius(base) {
    return Math.max(0, (Number(base) || 0) + this.reach);
  }

  #canHit(target) {
    return !this.spec.maxTicks || (this.hitTicks.get(target) ?? 0) < this.spec.maxTicks;
  }

  #query(enemies, ability, phase, now) {
    const spec = this.spec;
    const common = {
      damage: this.#damage(spec.damage),
      poise: spec.poise,
      castId: this.castId,
      tick: spec.tick ?? 0,
      now,
      skillId: this.skill.id,
      damageKind: spec.statuses?.some((s) => s.kind === "shock") ? "shock" : "",
      allowTarget: spec.maxTicks ? (target) => this.#canHit(target) : null,
    };

    if (spec.kind === "buff") {
      if (this.started) return { hits: 0, kills: 0, targets: [] };
      this.started = true;
      if (spec.playerBuff?.invuln) this.host.grantInvuln?.(spec.playerBuff.invuln);
      const center = this.#center(ability);
      return enemies.strikeZone(center, {
        ...common,
        radius: this.#radius(spec.shockwave?.radius),
        damage: this.#damage(spec.damage),
        pass: "shockwave",
      });
    }

    if (spec.kind === "zone") {
      if (!spec.selfCentered && !this.skill.selfCentered && phase === AbilityPhase.TRAVEL) {
        return { hits: 0, kills: 0, targets: [] };
      }
      const center = this.#center(ability);
      const radius = this.#radius(spec.growing && typeof ability.waveRadius === "number"
        ? ability.waveRadius
        : (this.skill.zoneRadius || spec.radius || 4));
      const first = !this.started;
      this.started = true;
      const result = enemies.strikeZone(center, {
        ...common,
        radius,
        damage: first && spec.initialDamage != null ? this.#damage(spec.initialDamage) : common.damage,
        castId: first && spec.initialDamage != null ? `${this.castId}:initial` : this.castId,
        pass: first ? "initial" : "tick",
      });
      return result;
    }

    if (spec.kind === "curve") {
      if (!this.points) return { hits: 0, kills: 0, targets: [] };
      const reach = Math.max(2, Math.ceil((ability.u ?? 0) * this.pointCount));
      return enemies.strikeCurve(this.points, reach, {
        ...common,
        radius: this.#radius(spec.radius ?? 1.4),
        pass: "curve",
      });
    }

    // 直线推进；环刃在后半程重置一次去重表，允许回程再命中。
    const u = phase === AbilityPhase.TRAVEL ? ability.u : 1;
    let fromU = this.swept;
    let toU = u;
    let pass = "out";
    let damage = this.#damage(spec.damage);
    let castId = this.castId;
    if (spec.multiPass) {
      const returning = u > 0.5;
      const travelU = returning ? (1 - u) * 2 : u * 2;
      if (returning && this.lastU <= 0.5) this.swept = 1;
      fromU = this.swept;
      toU = travelU;
      pass = returning ? "return" : "out";
      damage = returning ? this.#damage(spec.returnDamage ?? spec.damage) : damage;
      castId = `${this.castId}:${pass}`;
      if (returning) {
        _from.copy(this.origin).addScaledVector(this.direction, this.distance * fromU);
        _to.copy(this.origin).addScaledVector(this.direction, this.distance * toU);
      }
    }
    this.lastU = u;

    if (!spec.multiPass && toU <= this.swept) return { hits: 0, kills: 0, targets: [] };
    if (spec.multiPass && Math.abs(toU - this.swept) < 1e-4) return { hits: 0, kills: 0, targets: [] };
    if (!spec.multiPass || pass === "out") {
      _from.copy(this.origin).addScaledVector(this.direction, this.distance * fromU);
      _to.copy(this.origin).addScaledVector(this.direction, this.distance * toU);
    }
    this.swept = toU;
    return enemies.strikeSegment(_from, _to, {
      ...common,
      radius: this.#radius(spec.radius ?? 1.4),
      damage,
      castId,
      pass,
    });
  }

  #applyResult(enemies, result) {
    const spec = this.spec;
    for (const hit of result.targets ?? []) {
      const target = hit.target;
      this.hitTicks.set(target, (this.hitTicks.get(target) ?? 0) + 1);
      const first = !this.firstHit.has(target);
      this.firstHit.add(target);
      applyStatuses(target, statusesFor(spec, target, first), this.skill.id, this.power);

      if (spec.stackStatus) {
        const stackKey = `${this.castId}:${spec.stackStatus.kind}`;
        this.stackTargets.add(target);
        const stacks = addStatusStack(target, stackKey);
        if (stacks >= spec.stackStatus.count) {
          target.applyStatus?.({
            kind: spec.stackStatus.kind,
            duration: spec.stackStatus.duration,
            sourceSkill: this.skill.id,
          });
          clearStatusStack(target, stackKey);
        }
      }

      const force = hit.pass === "finish" && spec.finishForce ? spec.finishForce : spec.force;
      if (force) {
        const direction = force.kind === "direction" && hit.direction
          ? hit.direction
          : forceDirection(force.kind, target, this.origin, this.direction, hit.closest);
        target.applyForce?.(direction, force.strength ?? 0);
      }
      if (spec.shockwave) {
        const direction = forceDirection("away", target, this.#center(this.ability), this.direction);
        target.applyForce?.(direction, spec.shockwave.force ?? 0);
      }
      if (spec.chain && !this.chainStarted) {
        this.chainStarted = true;
        const statuses = statusesFor(spec, target, false);
        const chained = enemies.chainFrom(target, {
          damage: this.#damage(spec.damage),
          count: spec.chain.count,
          radius: spec.chain.radius,
          falloff: spec.chain.falloff,
          exclude: (result.targets ?? []).map((entry) => entry.target),
          skillId: this.skill.id,
          damageKind: statuses.some((s) => s.kind === "shock") ? "shock" : "",
          statuses: statuses.map((status) => statusForCast(status, this.skill.id, this.power)),
        });
        result.hits += chained.length;
        result.kills += chained.filter((h) => h.killed).length;
      }

      if (hit.pass === "return" && spec.cooldownRefund && !this.refunded) {
        this.refunded = true;
        this.host.refundCooldown?.(this.skill.id, spec.cooldownRefund);
      }
    }
    return result;
  }

  #finish(enemies, now) {
    const spec = this.spec;
    if (this.finishApplied || (spec.finishDamage == null && spec.centerDamage == null)) {
      return { hits: 0, kills: 0, targets: [] };
    }
    this.finishApplied = true;
    const center = this.#center(this.ability);
    let result = { hits: 0, kills: 0, targets: [] };
    if (spec.finishDamage != null) {
      result = enemies.strikeZone(center, {
        radius: this.#radius(this.skill.zoneRadius || spec.radius || 4),
        damage: this.#damage(spec.finishDamage),
        poise: Math.max(spec.poise ?? 0, 30),
        castId: `${this.castId}:finish`, now, skillId: this.skill.id, pass: "finish",
      });
    }
    if (spec.centerDamage != null) {
      const centerResult = enemies.strikeZone(center, {
        radius: this.#radius(spec.centerRadius ?? 1.5),
        damage: this.#damage(spec.centerDamage),
        poise: spec.poise,
        castId: `${this.castId}:center`, now, skillId: this.skill.id, pass: "center",
      });
      result.hits += centerResult.hits;
      result.kills += centerResult.kills;
      result.targets.push(...centerResult.targets);
    }
    return this.#applyResult(enemies, result);
  }

  tick(enemies, now, { power = 1, reach = 0 } = {}) {
    if (this.finished) return { hits: 0, kills: 0, targets: [] };
    this.power = Math.max(0, Number(power) || 0);
    this.reach = Math.max(0, Number(reach) || 0);
    const ability = this.ability;
    const phase = ability.phase;
    let result = this.#query(enemies, ability, phase, now);
    result = this.#applyResult(enemies, result);

    if (!this.finishApplied && (ability.u ?? 0) >= 0.88) {
      const finish = this.#finish(enemies, now);
      result.hits += finish.hits;
      result.kills += finish.kills;
      result.targets.push(...finish.targets);
    }

    // Nova Beam 的终点余辉单独使用 hold castId，状态与主段互不串。
    if (this.spec.hold && phase !== AbilityPhase.TRAVEL) {
      const center = this.#center(ability);
      const held = enemies.strikeZone(center, {
        radius: this.#radius(this.spec.hold.radius),
        damage: this.#damage(this.spec.hold.damage),
        poise: this.spec.poise * 0.25,
        castId: `${this.castId}:hold`, tick: this.spec.hold.tick, now,
        skillId: this.skill.id, pass: "hold",
      });
      this.#applyResult(enemies, held);
      result.hits += held.hits;
      result.kills += held.kills;
      result.targets.push(...held.targets);
    }

    this.totalHits += result.hits;
    this.totalKills += result.kills;
    return result;
  }

  release(enemies) {
    for (const suffix of ["", ":initial", ":finish", ":center", ":hold", ":out", ":return"]) {
      enemies.releaseCast(`${this.castId}${suffix}`);
    }
    if (this.spec.stackStatus) {
      const stackKey = `${this.castId}:${this.spec.stackStatus.kind}`;
      for (const target of this.stackTargets) clearStatusStack(target, stackKey);
    }
    this.stackTargets.clear();
    this.done = true;
  }
}

export class CastingDamage {
  constructor(enemies, onFeedback = null, host = {}) {
    this.enemies = enemies;
    this.onFeedback = onFeedback;
    this.host = host;
    this.casts = [];
    this._seq = 0;
  }

  register({ ability, elementId, origin, direction, distance, points, pointCount }) {
    if (!ability) return null;
    const skill = skillById(elementId);
    if (!skill?.gameplay) throw new Error(`技能 ${elementId} 缺少 gameplay 规格`);
    const castId = `${elementId}#${this._seq += 1}`;
    ability.castId = castId;
    const cast = new ActiveCast({
      ability, skill, castId, origin, direction, distance, points, pointCount, host: this.host,
    });
    this.casts.push(cast);
    return cast;
  }

  update(dt, now, modifiers = {}) {
    if (dt <= 0 || !this.enemies) return;
    for (let i = this.casts.length - 1; i >= 0; i -= 1) {
      const cast = this.casts[i];
      const perSkill = modifiers.forSkill?.(cast.skill.id) ?? null;
      const result = cast.tick(this.enemies, now, perSkill ? {
        power: (modifiers.power ?? 1) * (perSkill.power ?? 1),
        reach: (modifiers.reach ?? 0) + (perSkill.reach ?? 0),
      } : modifiers);
      if (result.hits > 0) {
        this.onFeedback?.({
          hits: result.hits,
          kills: result.kills,
          shake: cast.spec.shake ?? 0.4,
          stop: cast.spec.stop ?? 0.04,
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

  clear() {
    for (const cast of this.casts) cast.release(this.enemies);
    this.casts.length = 0;
  }

  get activeCount() {
    return this.casts.length;
  }
}

export { CastShape };
