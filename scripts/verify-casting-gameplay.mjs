import * as THREE from "three";
import { AbilityPhase } from "../src/casting/linear/abilities/Ability.js";
import { CastingDamage } from "../src/casting/bridge/damage.js";
import { CASTING_SKILLS } from "../src/casting/bridge/skills.js";
import { SKILL_GAMEPLAY } from "../src/casting/bridge/gameplay.js";
import {
  applyCombatStatus, combatAwarenessScale, combatDamageMultiplier, combatLift,
  combatMoveScale, initCombatStatuses, updateCombatStatuses,
} from "../src/combat-status.js";
import { EnemyField } from "../src/enemy.js";

const DT = 1 / 60;
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

function fakeTarget(x, z, { boss = false, hp = 10000 } = {}) {
  const target = {
    alive: true,
    hp,
    position: new THREE.Vector3(x, 0, z),
    castHits: new Map(),
    hits: 0,
    taken: 0,
    poiseTaken: 0,
    interrupts: 0,
    push: new THREE.Vector3(),
    spec: boss ? { height: 3.6 } : null,
    hurt(amount, fromX, fromZ, poise) {
      this.hits += 1;
      this.taken += amount;
      this.poiseTaken += poise ?? 0;
      this.hp -= amount;
      if (this.hp <= 0) {
        this.alive = false;
        return true;
      }
      return false;
    },
    applyStatus(status) {
      return applyCombatStatus(this, status, { boss });
    },
    interruptByStatus() {
      this.interrupts += 1;
    },
    applyForce(direction, strength) {
      this.push.addScaledVector(direction, strength);
    },
    applyPoiseDamage(amount) {
      this.poiseTaken += amount ?? 0;
      return false;
    },
  };
  initCombatStatuses(target);
  return target;
}

function fieldWith(...targets) {
  const field = new EnemyField(new THREE.Scene());
  field.list = targets;
  return field;
}

function fakeAbility({ phase = AbilityPhase.IMPACT, u = 0.9, waveRadius } = {}) {
  return { phase, u, waveRadius, isActive: true, castId: null };
}

function registerSkill(field, skill, target, host = {}) {
  const spec = skill.gameplay;
  const origin = new THREE.Vector3(0, 0, 0);
  const direction = new THREE.Vector3(0, 0, 1);
  const distance = Math.min(skill.range ?? 10, 10);
  const ability = fakeAbility({
    phase: spec.kind === "curve" || spec.kind === "segment"
      ? AbilityPhase.TRAVEL
      : AbilityPhase.IMPACT,
    u: spec.multiPass ? 0.45 : 0.9,
    waveRadius: skill.zoneRadius,
  });
  const damage = new CastingDamage(field, null, {
    getPlayerPosition: () => origin,
    ...host,
  });
  if (spec.kind === "curve") {
    const points = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 5),
      new THREE.Vector3(0, 0, 10),
    ];
    damage.register({ ability, elementId: skill.id, points, pointCount: points.length });
  } else {
    damage.register({ ability, elementId: skill.id, origin, direction, distance });
  }
  return { ability, damage, distance, target };
}

function targetPositionFor(skill) {
  const spec = skill.gameplay;
  const distance = Math.min(skill.range ?? 10, 10);
  if (spec.kind === "curve") return [0, 5];
  if (spec.kind === "buff" || spec.selfCentered || skill.selfCentered) return [0.4, 0];
  if (spec.kind === "zone") return [0, distance];
  return [0, distance * 0.35];
}

console.log("── 32 技能逐项接入 ──");
const registeredIds = CASTING_SKILLS.map((skill) => skill.id);
const gameplayIds = Object.keys(SKILL_GAMEPLAY);
check("技能注册表与玩法表数量一致", registeredIds.length === gameplayIds.length,
  `注册 ${registeredIds.length} · 玩法 ${gameplayIds.length}`);
check("技能注册表与玩法表 ID 完全一致",
  registeredIds.every((id) => gameplayIds.includes(id))
    && gameplayIds.every((id) => registeredIds.includes(id)));

for (const skill of CASTING_SKILLS) {
  const [x, z] = targetPositionFor(skill);
  const target = fakeTarget(x, z);
  const field = fieldWith(target);
  let invuln = 0;
  const { ability, damage } = registerSkill(field, skill, target, {
    grantInvuln: (seconds) => { invuln = Math.max(invuln, seconds); },
  });
  damage.update(DT, 0, { power: 1, reach: 0 });
  const affected = target.taken > 0 || target.statuses.size > 0 || target.push.lengthSq() > 0 || invuln > 0;
  check(`${skill.id.padEnd(8)} 有实际玩法结果`, affected,
    `伤害 ${target.taken.toFixed(1)} · 状态 ${target.statuses.size} · 推力 ${target.push.length().toFixed(1)}`);
  ability.isActive = false;
  damage.update(DT, DT);
  check(`${skill.id.padEnd(8)} 判定可回收`, damage.activeCount === 0);
}

console.log("\n── 特殊机制 ──");
{
  const run = (power, reach, x = 0) => {
    const target = fakeTarget(x, 3.5);
    const field = fieldWith(target);
    const skill = CASTING_SKILLS.find((entry) => entry.id === "ice");
    const { damage } = registerSkill(field, skill, target);
    damage.update(DT, 0, { power, reach });
    return target;
  };
  const base = run(1, 0);
  const powered = run(2, 0);
  const outside = run(1, 0, 2.4);
  const extended = run(1, 0.5, 2.4);
  check("祝福 power 精确缩放施法伤害", powered.taken === base.taken * 2,
    `${base.taken} → ${powered.taken}`);
  check("祝福 reach 扩大施法命中半径", outside.hits === 0 && extended.hits === 1,
    `基础 ${outside.hits} · 扩展 ${extended.hits}`);
}

{
  const target = fakeTarget(0, 10);
  const field = fieldWith(target);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "bloom");
  const { damage } = registerSkill(field, skill, target);
  for (let i = 0; i < 12; i += 1) damage.update(DT, i * 0.3);
  check("冰莲最多结算三层", target.hits === 3, `${target.hits} 层`);
  check("冰莲三层命中触发冻结", target.statuses.has("root"));
}

{
  const source = fakeTarget(0, 4);
  const chained = fakeTarget(4, 4);
  const field = fieldWith(source, chained);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "blight");
  const { damage } = registerSkill(field, skill, source);
  damage.update(DT, 0);
  check("疫种会传染到线外目标", chained.taken > 0, `伤害 ${chained.taken.toFixed(1)}`);
  check("疫种连锁传递灼烧和易伤", chained.statuses.has("burn") && chained.statuses.has("vulnerable"));
}

{
  const a = fakeTarget(0, 6);
  const b = fakeTarget(0, 8);
  const field = fieldWith(a, b);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "blade");
  let refunds = 0;
  const { ability, damage } = registerSkill(field, skill, a, {
    refundCooldown: () => { refunds += 1; },
  });
  damage.update(DT, 0);
  ability.u = 0.75;
  damage.update(DT, 0.1);
  check("环刃去程和回程各可命中", a.hits === 2 && b.hits === 2,
    `${a.hits}/${b.hits} 次`);
  check("环刃回程只返还一次冷却", refunds === 1, `${refunds} 次`);
}

{
  const target = fakeTarget(0.5, 0);
  const field = fieldWith(target);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "coat");
  let invuln = 0;
  const { damage } = registerSkill(field, skill, target, {
    grantInvuln: (seconds) => { invuln = seconds; },
  });
  damage.update(DT, 0);
  check("铁衣授予 2.5 秒无敌", invuln === 2.5, `${invuln}s`);
  check("铁衣起手冲击波造成伤害和击退", target.taken > 0 && target.push.lengthSq() > 0);
}

{
  const target = fakeTarget(0, 3.5);
  const field = fieldWith(target);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "ice");
  const { damage } = registerSkill(field, skill, target);
  damage.update(DT, 0);
  check("施法韧性每次命中只扣一次", target.poiseTaken === skill.gameplay.poise,
    `${target.poiseTaken} / ${skill.gameplay.poise}`);
}

{
  const source = fakeTarget(0, 4);
  const direct = fakeTarget(0, 7);
  const chainA = fakeTarget(4, 4);
  const chainB = fakeTarget(4, 7);
  const field = fieldWith(source, direct, chainA, chainB);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "thunder");
  const { ability, damage } = registerSkill(field, skill, source);
  ability.u = 0.9;
  damage.update(DT, 0);
  check("雷矛多直击目标只启动一条连锁",
    chainA.hits + chainB.hits <= skill.gameplay.chain.count,
    `${chainA.hits} + ${chainB.hits} 跳`);
}

{
  const runPathForce = (id, x) => {
    const target = fakeTarget(x, 5);
    const field = fieldWith(target);
    const skill = CASTING_SKILLS.find((entry) => entry.id === id);
    const { damage } = registerSkill(field, skill, target);
    damage.update(DT, 0);
    return target.push.x;
  };
  check("水痕把敌人拉向路径", runPathForce("water", 2) < 0);
  check("地脊把敌人推离路径", runPathForce("earth", 2) > 0);
}

{
  const target = fakeTarget(1, 10);
  const field = fieldWith(target);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "orbit");
  const { damage } = registerSkill(field, skill, target);
  damage.update(DT, 0);
  check("玉环终爆把目标向外推出", target.push.x > 0, `${target.push.x.toFixed(2)} x 推力`);
}

{
  const target = fakeTarget(0, 8);
  const field = fieldWith(target);
  const skill = CASTING_SKILLS.find((entry) => entry.id === "glacier");
  const { ability, damage } = registerSkill(field, skill, target);
  damage.update(DT, 0);
  ability.isActive = false;
  damage.update(DT, DT);
  check("未满层叠加在施法回收时清理", target.statusStacks.size === 0);
}

{
  const boss = fakeTarget(0, 8, { boss: true });
  const field = fieldWith();
  field.extra = boss;
  const skill = CASTING_SKILLS.find((entry) => entry.id === "prison");
  const { damage } = registerSkill(field, skill, boss);
  damage.update(DT, 0);
  check("Boss 专用水牢时长不再二次缩短",
    boss.statuses.get("slow")?.time === 2.5 && boss.statuses.get("silence")?.time === 1,
    `${boss.statuses.get("slow")?.time}s / ${boss.statuses.get("silence")?.time}s`);
}

{
  const target = fakeTarget(0, 0);
  target.applyStatus({ kind: "burn", duration: 1, dps: 4 });
  let dot = 0;
  updateCombatStatuses(target, 1, (amount) => { dot += amount; });
  check("燃烧整数倍时长不丢最后一跳", dot === 4, `${dot} 伤害`);
}

{
  const target = fakeTarget(0, 0);
  target.applyStatus({ kind: "wet", duration: 2 });
  check("潮湿目标承受 25% 额外电击伤害",
    combatDamageMultiplier(target, "shock") === 1.25);
  target.applyStatus({ kind: "blind", duration: 2, amount: 0.55 });
  check("致盲把索敌距离缩短 55%", Math.abs(combatAwarenessScale(target) - 0.45) < 1e-6);
  target.applyStatus({ kind: "launch", duration: 1, height: 0.85 });
  target.statuses.get("launch").time = 0.5;
  check("抛起状态产生可见升空曲线", combatLift(target) > 0.8, `${combatLift(target).toFixed(2)}m`);
}

{
  const target = fakeTarget(0, 0);
  target.applyStatus({ kind: "burn", duration: 1.1, dps: 4, sourceSkill: "fire" });
  let dot = 0;
  updateCombatStatuses(target, 0.5, (amount) => { dot += amount; });
  updateCombatStatuses(target, 0.5, (amount) => { dot += amount; });
  check("燃烧按固定 0.5 秒节拍结算", dot === 4, `${dot} 伤害`);
}

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log(`✓ ${CASTING_SKILLS.length} 个施法技能及特殊机制全部通过`);
