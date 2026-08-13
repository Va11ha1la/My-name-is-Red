/**
 * 端到端：真的技能 + 真的伤害桥 + 假的敌人。
 *
 * verify-casting-runtime 证明技能跑得完，verify-casting-damage 证明查询算得对。
 * 这一条证明**两者接起来之后**掉血确实发生、确实只发生该有的次数、
 * 技能结束后确实停手 —— 三者是分开的失败模式，只测前两个会漏掉接线错误。
 *
 * 用法: node scripts/verify-casting-integration.mjs
 */

import * as THREE from "three";
import { ImportedCasting } from "../src/casting/bridge/ImportedCasting.js";
import { CastingDamage } from "../src/casting/bridge/damage.js";
import { LINEAR_SKILLS, AVATAR_SKILLS } from "../src/casting/bridge/skills.js";
import { EnemyField } from "../src/enemy.js";

const DT = 1 / 60;
const MAX_SECONDS = 30;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

function fakeEnemy(x, z, hp = 10000) {
  return {
    alive: true,
    hp,
    position: new THREE.Vector3(x, 0, z),
    castHits: new Map(),
    hits: 0,
    taken: 0,
    hurt(amount) {
      this.hits += 1;
      this.taken += amount;
      this.hp -= amount;
      if (this.hp <= 0) { this.alive = false; return true; }
      return false;
    },
  };
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 400);
const casting = new ImportedCasting({
  scene, camera, depthTexture: new THREE.DepthTexture(64, 64),
});
casting.setViewport(1280, 720, 1);

const origin = new THREE.Vector3(0, 0, 0);
const direction = new THREE.Vector3(0, 0, 1);

/** 跑一个技能到结束，返回 { enemy, feedbacks, seconds } */
function runSkill(skill, { curve = null } = {}) {
  const enemies = new EnemyField(new THREE.Scene());
  // 目标摆在技能会经过的地方
  const target = curve ? fakeEnemy(2.5, 3) : fakeEnemy(0, Math.min(skill.range ?? 10, 10) * 0.6);
  enemies.list = [target];

  const feedbacks = [];
  const damage = new CastingDamage(enemies, (f) => feedbacks.push(f));

  let ability;
  if (curve) {
    ability = casting.castPath(curve, skill.id);
    const pts = [];
    const n = 48;
    for (let i = 0; i < n; i += 1) pts.push(curve.getPointAt(i / (n - 1)));
    damage.register({ ability, elementId: skill.id, points: pts, pointCount: n });
  } else {
    const distance = Math.min(skill.range ?? 10, 10);
    ability = casting.castLinear(origin, direction, distance, skill.id);
    damage.register({ ability, elementId: skill.id, origin, direction, distance });
  }

  let t = 0;
  const manager = curve ? casting.avatar : casting.linear;
  while (manager.active.length > 0 && t < MAX_SECONDS) {
    casting.update(DT, { time: t });
    damage.update(DT, t, { power: 1, reach: 0 });
    t += DT;
  }
  // 技能结束后再跑 1 秒 —— 判定必须停手
  const hitsAtEnd = target.hits;
  for (let i = 0; i < 60; i += 1) {
    casting.update(DT, { time: t });
    damage.update(DT, t, { power: 1, reach: 0 });
    t += DT;
  }

  return { target, feedbacks, seconds: t, hitsAtEnd, damage };
}

console.log("── 六个 Linear 技能 ──");
for (const skill of LINEAR_SKILLS) {
  const { target, feedbacks, hitsAtEnd, damage } = runSkill(skill);
  check(
    `${skill.id.padEnd(8)} 造成伤害`,
    target.taken > 0,
    `${target.hits} 次 · 共 ${target.taken.toFixed(1)} 伤害`
  );
  check(`${skill.id.padEnd(8)} 结束后停手`, target.hits === hitsAtEnd, `结束时 ${hitsAtEnd} → 之后 ${target.hits}`);
  check(`${skill.id.padEnd(8)} 判定已回收`, damage.activeCount === 0);
  check(`${skill.id.padEnd(8)} 有演出反馈`, feedbacks.length > 0 && feedbacks[0].shake > 0, `${feedbacks.length} 条`);
}

console.log("");
console.log("── 四个 Avatar 轨迹技能 ──");
const curve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(2.5, 0, 3),
  new THREE.Vector3(1, 0, 6.5),
  new THREE.Vector3(-2, 0, 9),
]);
curve.arcLengthDivisions = 128;

for (const skill of AVATAR_SKILLS) {
  const { target, feedbacks, hitsAtEnd, damage } = runSkill(skill, { curve });
  check(
    `${skill.id.padEnd(8)} 造成伤害`,
    target.taken > 0,
    `${target.hits} 次 · 共 ${target.taken.toFixed(1)} 伤害`
  );
  check(`${skill.id.padEnd(8)} 结束后停手`, target.hits === hitsAtEnd);
  check(`${skill.id.padEnd(8)} 判定已回收`, damage.activeCount === 0);
  check(`${skill.id.padEnd(8)} 有演出反馈`, feedbacks.length > 0, `${feedbacks.length} 条`);
}

/* ── 曲线技能不该在玩家画完的瞬间打全场 ──
 * 效果还在起点、终点的敌人已经掉血 = 视觉和判定对不上。 */
console.log("");
{
  const enemies = new EnemyField(new THREE.Scene());
  const far = fakeEnemy(-2, 9);     // 曲线的**终点**
  enemies.list = [far];
  const damage = new CastingDamage(enemies);
  const ability = casting.castPath(curve, "fire");
  const pts = [];
  for (let i = 0; i < 48; i += 1) pts.push(curve.getPointAt(i / 47));
  damage.register({ ability, elementId: "fire", points: pts, pointCount: 48 });

  // 只跑 3 帧：效果刚离开起点
  for (let f = 0; f < 3; f += 1) {
    casting.update(DT, { time: f * DT });
    damage.update(DT, f * DT, {});
  }
  check("曲线技能不会立刻打到终点的敌人", far.hits === 0, `起步 3 帧后命中 ${far.hits} 次`);
  casting.clear();
  damage.clear();
}

/* ── 祝福倍率生效 ── */
{
  const run = (power) => {
    const enemies = new EnemyField(new THREE.Scene());
    const target = fakeEnemy(0, 6);
    enemies.list = [target];
    const damage = new CastingDamage(enemies);
    const ability = casting.castLinear(origin, direction, 10, "ice");
    damage.register({ ability, elementId: "ice", origin, direction, distance: 10 });
    let t = 0;
    while (casting.linear.active.length > 0 && t < MAX_SECONDS) {
      casting.update(DT, { time: t });
      damage.update(DT, t, { power });
      t += DT;
    }
    return target.taken;
  };
  const base = run(1);
  const boosted = run(2);
  check("祝福倍率作用在伤害上", boosted > base * 1.9, `×1 → ${base.toFixed(1)} · ×2 → ${boosted.toFixed(1)}`);
}

/* ── 顿帧期间（dt=0）不结算 ── */
{
  const enemies = new EnemyField(new THREE.Scene());
  const target = fakeEnemy(0, 6);
  enemies.list = [target];
  const damage = new CastingDamage(enemies);
  const ability = casting.castLinear(origin, direction, 10, "thunder");
  damage.register({ ability, elementId: "thunder", origin, direction, distance: 10 });
  for (let f = 0; f < 40; f += 1) damage.update(0, f * DT, {});
  check("顿帧期间不结算伤害", target.hits === 0, `${target.hits} 次`);
  casting.clear();
  damage.clear();
}

casting.dispose();

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 十个技能端到端：施法 → 推进 → 掉血 → 收手 全部打通");
