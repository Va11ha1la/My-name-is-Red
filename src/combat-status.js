import * as THREE from "three";

const GLOWS = Object.freeze({
  shock: 0xffd24a,
  burn: 0xff4a22,
  slow: 0xc9f4ff,
  root: 0xe9fbff,
  vulnerable: 0xe0301e,
  wet: 0xcdeeff,
  blind: 0x8e8b86,
  silence: 0xd9d0c4,
  launch: 0xf2efe9,
});

export function initCombatStatuses(target) {
  target.statuses = new Map();
  target.statusStacks = new Map();
}

export function hasCombatStatus(target, kind) {
  return (target.statuses?.get(kind)?.time ?? 0) > 0;
}

/** 合并同类状态：时长取较长，强度取较强。 */
export function applyCombatStatus(target, raw, { boss = false } = {}) {
  if (!target?.alive || !raw?.kind || raw.duration <= 0) return false;
  const status = { ...raw };
  const bossTuned = Boolean(status.bossTuned);
  delete status.bossTuned;

  if (boss && !bossTuned) {
    // Boss 不吃完整长控，但每种控制仍然有清楚的玩法反馈。
    status.duration *= status.kind === "burn" || status.kind === "vulnerable" || status.kind === "wet" ? 0.75 : 0.45;
    if (status.kind === "root") {
      status.kind = "slow";
      status.scale = Math.min(status.scale ?? 0.4, 0.55);
    }
    if (status.kind === "launch") {
      status.kind = "shock";
      status.duration = Math.min(status.duration, 0.24);
    }
  }

  const old = target.statuses?.get(status.kind);
  if (!target.statuses) initCombatStatuses(target);
  const merged = {
    ...old,
    ...status,
    time: Math.max(old?.time ?? 0, status.duration),
    nextTick: Math.min(old?.nextTick ?? 0.5, status.tick ?? 0.5),
  };
  if (status.scale != null) merged.scale = Math.min(old?.scale ?? 1, status.scale);
  if (status.amount != null) merged.amount = Math.max(old?.amount ?? 0, status.amount);
  if (status.dps != null) merged.dps = Math.max(old?.dps ?? 0, status.dps);
  target.statuses.set(status.kind, merged);

  if (["shock", "launch"].includes(status.kind)) target.interruptByStatus?.(status.kind, merged.time);
  return true;
}

export function addStatusStack(target, key, count = 1) {
  if (!target.statusStacks) target.statusStacks = new Map();
  const next = (target.statusStacks.get(key) ?? 0) + count;
  target.statusStacks.set(key, next);
  return next;
}

export function clearStatusStack(target, key) {
  target.statusStacks?.delete(key);
}

export function combatMoveScale(target) {
  if (!target?.statuses) return 1;
  let scale = 1;
  const slow = target.statuses.get("slow");
  if (slow?.time > 0) scale = Math.min(scale, slow.scale ?? 0.5);
  if (hasCombatStatus(target, "root") || hasCombatStatus(target, "shock") || hasCombatStatus(target, "launch")) scale = 0;
  return scale;
}

export function combatAttackScale(target) {
  if (hasCombatStatus(target, "shock") || hasCombatStatus(target, "silence") || hasCombatStatus(target, "launch")) return 0;
  return 1;
}

export function combatAwarenessScale(target) {
  const blind = target?.statuses?.get("blind");
  if (!(blind?.time > 0)) return 1;
  return THREE.MathUtils.clamp(1 - (blind.amount ?? 0.5), 0.2, 1);
}

export function combatLift(target) {
  const launch = target?.statuses?.get("launch");
  if (!(launch?.time > 0) || !(launch.duration > 0)) return 0;
  const progress = THREE.MathUtils.clamp(1 - launch.time / launch.duration, 0, 1);
  return Math.sin(progress * Math.PI) * (launch.height ?? 0.85);
}

export function combatDamageMultiplier(target, incomingKind = "") {
  let scale = 1;
  const vulnerable = target?.statuses?.get("vulnerable");
  if (vulnerable?.time > 0) scale *= 1 + (vulnerable.amount ?? 0.1);
  if (incomingKind === "shock" && hasCombatStatus(target, "wet")) scale *= 1.25;
  return scale;
}

export function statusGlow(target) {
  if (!target?.statuses) return 0;
  for (const kind of ["shock", "burn", "root", "slow", "vulnerable", "wet", "blind", "silence", "launch"]) {
    if (hasCombatStatus(target, kind)) return GLOWS[kind] ?? 0;
  }
  return 0;
}

/**
 * 推进状态；燃烧按 0.5 秒固定节拍回调，不受帧率影响。
 * onDot(amount, status) 必须走宿主的统一伤害出口，才能触发击杀与朱红掉落。
 */
export function updateCombatStatuses(target, dt, onDot) {
  if (!target?.statuses || dt <= 0) return;
  for (const [kind, status] of target.statuses) {
    const activeDt = Math.min(dt, Math.max(0, status.time));
    if (kind === "burn" && activeDt > 0) {
      const tick = Math.max(1e-3, status.tick ?? 0.5);
      status.nextTick -= activeDt;
      while (status.nextTick <= 1e-9) {
        onDot?.((status.dps ?? 4) * tick, status);
        status.nextTick += tick;
      }
    }
    status.time -= dt;
    if (status.time <= 0) target.statuses.delete(kind);
  }
}

/** 给区域/线段冲击算力方向。 */
export function forceDirection(kind, target, origin, direction, closest = origin) {
  const out = new THREE.Vector3();
  if (kind === "direction") return out.copy(direction).setY(0).normalize();
  const from = closest ?? origin;
  out.set(target.position.x - from.x, 0, target.position.z - from.z);
  if (kind === "toward-center" || kind === "toward-path") out.multiplyScalar(-1);
  if (out.lengthSq() < 1e-6) out.copy(direction).setY(0);
  return out.normalize();
}
