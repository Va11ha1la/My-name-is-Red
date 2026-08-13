/**
 * 导入技能的判定与去重校验。
 *
 * 判定是玩法的一部分，肉眼看不出对错 —— 「技能扫过去掉了多少血」这种事
 * 靠截图是判断不了的，只能算。这里用假敌人（只要有 position / alive / hurt
 * 三样，EnemyField 的三个查询就能跑）把每条规则单独钉住。
 *
 * 特别要钉的是**去重**：这些技能是持续的，光束烧 1.15 秒、冰墙站 4.2 秒。
 * 每帧调一次判定而不去重的话，一个技能能打出七十次伤害 —— 而且伤害量会
 * 随帧率变化，60fps 和 144fps 打出来的数不一样。那是最隐蔽的一类 bug。
 *
 * 用法: node scripts/verify-casting-damage.mjs
 */

import * as THREE from "three";
import { EnemyField } from "../src/enemy.js";

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/** 造一个够用的假敌人：三个查询只读 alive/position，只写 hurt */
function fakeEnemy(x, z, hp = 100) {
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

/** 一个只装了假敌人的 EnemyField —— 不建场景、不加载 GLB */
function fieldWith(...enemies) {
  const field = new EnemyField(new THREE.Scene());
  field.list = enemies;
  return field;
}

/* ── 1. 线段：只打线上的，不打线外的 ── */
{
  const on = fakeEnemy(0, 5);      // 正在 (0,0)→(0,10) 这条线上
  const off = fakeEnemy(6, 5);     // 侧向 6m，远在半径外
  const near = fakeEnemy(1.5, 5);  // 侧向 1.5m，半径 1.2 + 体半径 0.5 = 1.7，擦边命中
  const behind = fakeEnemy(0, -4); // 在线段起点**后面**，不该被打到
  const field = fieldWith(on, off, near, behind);

  const result = field.strikeSegment(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 10),
    { radius: 1.2, damage: 10, castId: "seg-1" }
  );
  check("线段命中线上目标", on.hits === 1, `伤害 ${on.taken}`);
  check("线段擦边仍算命中", near.hits === 1, "侧向 1.5m ≤ 1.2+0.5");
  check("线段不打侧向 6m 的目标", off.hits === 0);
  check("线段不打起点后方的目标", behind.hits === 0, "z=-4 在线段之外");
  check("线段返回命中数正确", result.hits === 2, `hits ${result.hits}`);
}

/* ── 2. 区域：圆内命中，圆外不中 ── */
{
  const inside = fakeEnemy(2, 2);    // 距圆心 2.83m
  const outside = fakeEnemy(9, 0);   // 距圆心 9m
  const field = fieldWith(inside, outside);

  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4.4, damage: 8, castId: "zone-1" });
  check("区域命中圆内目标", inside.hits === 1, `伤害 ${inside.taken}`);
  check("区域不打圆外目标", outside.hits === 0);
}

/* ── 3. 曲线扫掠：拐弯处只算一次 ──
 * 这是最容易翻车的一条。一条重采样曲线有几十段，站在拐弯处的敌人会同时
 * 落在相邻好几段的胶囊里。不做同帧去重的话它会一次吃三四倍伤害。 */
{
  const atCorner = fakeEnemy(5, 5);
  const field = fieldWith(atCorner);
  // 一条在 (5,5) 处急拐的折线，拐点附近密集采样
  const pts = [];
  for (let i = 0; i <= 10; i += 1) pts.push(new THREE.Vector3(i * 0.5, 0, 5));
  for (let i = 1; i <= 10; i += 1) pts.push(new THREE.Vector3(5, 0, 5 + i * 0.5));

  field.strikeCurve(pts, pts.length, { radius: 1.4, damage: 12, castId: "curve-1" });
  check("曲线拐点处同帧只结算一次", atCorner.hits === 1, `实际 ${atCorner.hits} 次 · 伤害 ${atCorner.taken}`);
}

/* ── 4. 瞬发去重：同一个 cast 连调多帧只算一次 ── */
{
  const target = fakeEnemy(0, 5);
  const field = fieldWith(target);
  const a = new THREE.Vector3(0, 0, 0);
  const b = new THREE.Vector3(0, 0, 10);
  // 模拟这个技能在场上活了 30 帧，每帧都跑一次判定
  for (let f = 0; f < 30; f += 1) {
    field.strikeSegment(a, b, { radius: 1.2, damage: 10, castId: "burst-1", tick: 0, now: f / 60 });
  }
  check("瞬发技能整段只结算一次", target.hits === 1, `${target.hits} 次 · 伤害 ${target.taken}`);
}

/* ── 5. 持续去重：按 tick 走，且**与帧率无关** ──
 * 同一段时间跑 60fps 和 144fps，结算次数必须一样。不然高刷屏玩家伤害更高。 */
{
  const tickRate = 0.5;   // 每 0.5 秒一跳
  const duration = 3.0;   // 持续 3 秒 → 应该 6 跳（0/0.5/…/2.5）

  const count = (fps) => {
    const target = fakeEnemy(0, 0);
    const field = fieldWith(target);
    const frames = Math.round(duration * fps);
    for (let f = 0; f < frames; f += 1) {
      field.strikeZone(new THREE.Vector3(0, 0, 0), {
        radius: 4, damage: 5, castId: "hold-1", tick: tickRate, now: f / fps,
      });
    }
    return target.hits;
  };

  const at60 = count(60);
  const at144 = count(144);
  check("持续伤害按 tick 结算", at60 === 6, `3s / 0.5s tick → ${at60} 跳`);
  check("持续伤害与帧率无关", at60 === at144, `60fps ${at60} 跳 · 144fps ${at144} 跳`);
}

/* ── 6. 两次施法是两份伤害（castId 不同就不该互相去重）── */
{
  const target = fakeEnemy(0, 0);
  const field = fieldWith(target);
  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4, damage: 7, castId: "cast-A" });
  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4, damage: 7, castId: "cast-B" });
  check("不同 castId 各自结算", target.hits === 2, `${target.hits} 次 · 伤害 ${target.taken}`);
}

/* ── 7. releaseCast 清掉记录 ── */
{
  const target = fakeEnemy(0, 0);
  const field = fieldWith(target);
  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4, damage: 7, castId: "cast-C" });
  check("施法后留有去重记录", target.castHits.size === 1);
  field.releaseCast("cast-C");
  check("releaseCast 清掉记录", target.castHits.size === 0);
}

/* ── 8. 死掉的敌人不再吃伤害 ── */
{
  const target = fakeEnemy(0, 0, 10);
  const field = fieldWith(target);
  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4, damage: 25, castId: "kill-1" });
  check("一击致死后标记为 dead", !target.alive, `hp ${target.hp}`);
  field.strikeZone(new THREE.Vector3(0, 0, 0), { radius: 4, damage: 25, castId: "kill-2" });
  check("尸体不再吃伤害", target.hits === 1, `${target.hits} 次`);
}

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 线段 / 区域 / 曲线判定与去重全部通过");
