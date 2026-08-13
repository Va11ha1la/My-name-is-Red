/**
 * 施法韧性验收：施法起手期间挨打，没破防就该照样放出去。
 *
 * ── 这条规则为什么重要 ──
 * 近战招式早就有韧性了：挥刀挥到一半被杂兵蹭一下会挥完，只有韧性被打空
 * 才进受击动作。但导入技能那条路上，`hurtPlayer()` 里有一句无条件的
 * `pendingCast = null` —— 意思是**任何**一下伤害都会让已经确认的施法哑火，
 * 韧性 96 这个数值对法术完全不生效。
 *
 * 玩家看到的是：角色做完了整套施法动作，什么都没飞出去。比「被打断」更糟，
 * 因为它看起来像技能坏了而不是像被打断了。
 *
 * ── 为什么能在 node 里测 ──
 * 这是一条**纯状态机规则**：受击 → 扣韧性 → 破防与否 → 要不要丢弃
 * pendingCast。不需要 GL，也不需要真的放出技能。这里直接用真的 Poise 类
 * 重演那段逻辑 —— 自己抄一份判定的话，测的就是那份副本。
 *
 * 用法: node scripts/verify-cast-poise.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Poise, poiseDamageFor } from "../src/poise.js";

let failed = false;
const check = (label, ok, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 1. 源码层面：那句无条件清空必须已经被条件化 ──
 * 行为测试用的是重演的逻辑，证明不了 main.js 里真的改了。
 * 这一条把两者钉在一起：真实代码里 pendingCast 的清空必须受 broke 控制。 */
console.log("── 源码 ──");
{
  const source = readFileSync(resolve(import.meta.dirname, "../src/main.js"), "utf8");
  const hurt = source.slice(source.indexOf("function hurtPlayer"), source.indexOf("function hurtPlayer") + 2400);

  const guarded = /if\s*\(\s*broke\s*\)\s*pendingCast\s*=\s*null/.test(hurt);
  check("hurtPlayer 里 pendingCast 的清空受 broke 控制", guarded);

  // 无条件那句不能还留着
  const unconditional = /\n\s*pendingCast\s*=\s*null;/.test(hurt);
  check("hurtPlayer 里没有无条件的 pendingCast = null", !unconditional);

  /* 瞄准仍然该被无条件打断 —— 那和施法是两回事，不能一起改掉。
     取消那句写在 `if (targeting?.isArmed)` 里面，所以调用本身没有 `?.`。 */
  check("瞄准仍然无条件取消（举着瞄准圈挨打不该继续举着）",
    /targeting\?\.isArmed\)\s*targeting\.cancel\("hurt"\)/.test(hurt));
}

/* ── 2. 行为：扛住的那些下不该丢技能 ── */
console.log("");
console.log("── 连续挨打 ──");
{
  /** 重演 hurtPlayer 的那一段：返回每一下之后 pendingCast 还在不在 */
  const simulate = (max, hits) => {
    const poise = new Poise(max);
    let pendingCast = { fired: false };
    const timeline = [];
    for (const amount of hits) {
      const broke = poise.hit(amount);
      if (broke) pendingCast = null;
      timeline.push({ broke, alive: pendingCast !== null, left: poise.value });
    }
    return timeline;
  };

  // 玩家满韧性 96（main.js 的取值），轻击一下 8 点
  const light = poiseDamageFor({ shake: 0.25, hit: [1] });
  const t = simulate(96, Array(6).fill(light));
  const survived = t.filter((x) => x.alive).length;
  check("轻击连挨 6 下，施法都没丢", survived === 6,
    `每下 ${light.toFixed(1)} 点 · 存活 ${survived}/6 · 剩余韧性 ${t.at(-1).left.toFixed(0)}`);
}

/* ── 3. 但破防了必须丢 ──
 * 只测「不丢」的话，一个把那行整个删掉的实现也能通过 —— 那就变成了
 * 「怎么打都打不断」，同样是错的。两头都要卡。 */
console.log("");
console.log("── 打到破防 ──");
{
  const poise = new Poise(96);
  let pendingCast = { fired: false };
  let hits = 0;
  const heavy = poiseDamageFor({ shake: 1.0, hit: [1] });   // 爆发级，25 点
  while (pendingCast && hits < 20) {
    hits += 1;
    if (poise.hit(heavy)) pendingCast = null;
  }
  check("重击连挨到破防时施法被丢弃", pendingCast === null, `第 ${hits} 下破防（每下 ${heavy.toFixed(1)} 点）`);
  check("破防发生在合理的下数（不是第一下也不是永远不破）", hits >= 3 && hits <= 6, `${hits} 下`);
}

/* ── 4. 韧性会回复，所以拖长的施法不该被零散骚扰打断 ──
 * 施法起手有一秒多（ext_cast3 三秒多、release 在 45%），期间挨到的
 * 零散伤害之间韧性是会回的。这一条确认那个回复真的在帮玩家。 */
console.log("");
console.log("── 零散骚扰（间隔够长，韧性能回）──");
{
  const poise = new Poise(96);
  let pendingCast = { fired: false };
  const light = poiseDamageFor({ shake: 0.25, hit: [1] });
  for (let i = 0; i < 12; i += 1) {
    if (poise.hit(light)) pendingCast = null;
    // 每下之间静默 2 秒：超过 REGEN_DELAY 1.1s，会回一段
    for (let f = 0; f < 120; f += 1) poise.update(1 / 60);
  }
  check("被慢节奏骚扰 12 下仍然放得出去", pendingCast !== null,
    `剩余韧性 ${poise.value.toFixed(0)}/96`);
}

console.log("");
if (failed) {
  console.log("✗ 施法韧性验收未通过");
  process.exit(1);
}
console.log("✓ cast poise verification passed");
