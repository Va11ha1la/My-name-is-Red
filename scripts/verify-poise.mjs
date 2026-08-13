/**
 * 韧性系统的数值校验。跑的是 src/poise.js **本体**和真正的 COMBAT 招式重量，
 * 不在测试里抄一份公式 —— 抄一份就等于给自己发一张「两边一起错」的通行证。
 *
 * 「手感对不对」是主观的，但这套系统有几条客观底线：
 *   1. 单下轻击打不断满韧性的敌人（这正是这次要修的问题）
 *   2. 连打够了一定能打断 —— 不能变成「永远打不断」
 *   3. 重招比轻招更快打断（否则玩家没有理由按重招）
 *   4. 打断后韧性回满，不会「刚起身又被秒破」
 *   5. 玩家韧性明显高于敌人：杂兵单下打不断玩家，被围殴才会破防
 *   6. 静默一段时间后韧性会自己回满
 *
 * 用法: node scripts/verify-poise.mjs
 */

import { Poise, poiseDamageFor } from "../src/poise.js";

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* main.js 的 COMBAT 表挂在整个玩法模块里（import 会拖进 three.js 和 DOM），
   所以这里只取**它实际用到的两个字段**做代表招式。数值和 main.js 一致；
   真正的公式在 poise.js 里，这里只是喂参数。 */
const MOVES = {
  轻击: { shake: 0.25, hit: [0.35] },
  疾横斩: { shake: 0.35, hit: [0.32] },
  重击: { shake: 0.5, hit: [0.42] },
  重下劈: { shake: 0.8, hit: [0.45] },
  四连刺: { shake: 0.4, hit: [0.2, 0.4, 0.6, 0.8] },
  蓄力爆发: { shake: 1, hit: [0.5] },
};

/* enemy.js 的档位。改那边要同步改这里 —— 但这是**故意**的：
   这几个数是这套系统的验收标准，让它们静默漂走比多维护一处更贵。 */
const POISE_BASE = 34;
const KIND_POISE = { terracotta: 0.75, stele: 1.1, guardian: 1.6 };
const PLAYER_POISE = 96;

console.log("招式韧性伤害（从 COMBAT 的 shake 推导，不新增字段）\n");
console.log("  招式        shake  段数   韧性伤害   打断甲士俑   打断镇墓将");
const table = [];
for (const [name, move] of Object.entries(MOVES)) {
  const dmg = poiseDamageFor(move);
  const light = Math.ceil((POISE_BASE * KIND_POISE.terracotta) / dmg);
  const heavy = Math.ceil((POISE_BASE * KIND_POISE.guardian) / dmg);
  table.push({ name, move, dmg, light, heavy });
  console.log(
    `  ${name.padEnd(10, "　")} ${String(move.shake).padStart(5)} ` +
      `${String(move.hit.length).padStart(4)} ${dmg.toFixed(1).padStart(10)} ` +
      `${String(light).padStart(10)} 下 ${String(heavy).padStart(10)} 下`
  );
}
console.log("");

/* ── 1. 单下轻击打不断（这次要修的问题） ── */
{
  const light = table.find((t) => t.name === "轻击");
  const enemy = new Poise(POISE_BASE * KIND_POISE.terracotta);
  const broke = enemy.hit(light.dmg);
  check(
    "单下轻击打不断最脆的敌人",
    !broke,
    `甲士俑韧性 ${enemy.max.toFixed(0)}，一下扣 ${light.dmg.toFixed(1)} → 剩 ${enemy.value.toFixed(1)}`
  );
  check(
    "轻击要 3 下以上才打断（不能一碰就断）",
    light.light >= 3,
    `实际 ${light.light} 下`
  );
}

/* ── 2. 连打够了一定能打断 ── */
{
  const light = table.find((t) => t.name === "轻击");
  const enemy = new Poise(POISE_BASE * KIND_POISE.guardian);
  let n = 0;
  let broke = false;
  // 不给回复时间：连段中途韧性不该回
  while (n < 40 && !broke) {
    broke = enemy.hit(light.dmg);
    n += 1;
  }
  check(
    "连续轻击最终能打断最硬的敌人（不是无敌）",
    broke && n <= 10,
    `镇墓将扛了 ${n} 下轻击`
  );
}

/* ── 3. 重招打断更快 ── */
{
  const light = table.find((t) => t.name === "轻击");
  const heavy = table.find((t) => t.name === "重击");
  const burst = table.find((t) => t.name === "蓄力爆发");
  check(
    "重击比轻击打断更快",
    heavy.light < light.light,
    `轻击 ${light.light} 下 / 重击 ${heavy.light} 下`
  );
  check(
    "蓄力爆发是最强的打断手段",
    burst.dmg > heavy.dmg && burst.light <= 2,
    `爆发 ${burst.dmg.toFixed(1)} 点 → ${burst.light} 下`
  );
  const flurry = table.find((t) => t.name === "四连刺");
  check(
    "多段招式按段数分摊，不白拿四倍韧性伤害",
    flurry.dmg < heavy.dmg,
    `四连刺单段 ${flurry.dmg.toFixed(1)} < 重击 ${heavy.dmg.toFixed(1)}`
  );
}

/* ── 4. 打断后回满 ── */
{
  const enemy = new Poise(POISE_BASE * KIND_POISE.terracotta);
  const burst = table.find((t) => t.name === "蓄力爆发");
  while (!enemy.hit(burst.dmg));
  check(
    "打断后韧性立刻回满（硬直本身就是代价，不叠加）",
    enemy.value === enemy.max,
    `${enemy.value.toFixed(0)}/${enemy.max.toFixed(0)}`
  );
}

/* ── 5. 玩家韧性明显更高 ── */
{
  // 第 1 层敌人伤害 ~9（run.js: 7 + depth*1.6），韧性伤害按 damage*0.5 折算
  const enemyDamage = 9;
  const poiseHit = enemyDamage * 0.5;
  const player = new Poise(PLAYER_POISE);
  check(
    "玩家韧性远高于敌人基准",
    PLAYER_POISE >= POISE_BASE * 2.5,
    `玩家 ${PLAYER_POISE} / 敌人基准 ${POISE_BASE}（${(PLAYER_POISE / POISE_BASE).toFixed(1)}×）`
  );
  check("杂兵单下打不断玩家的招式", !player.hit(poiseHit), `一拳扣 ${poiseHit.toFixed(1)}`);

  let n = 1;
  while (n < 200 && !player.hit(poiseHit)) n += 1;
  check(
    "被持续围殴仍然会破防（不是无敌）",
    n >= 8 && n < 200,
    `连挨 ${n} 拳破防`
  );
}

/* ── 6. 静默会回复，但连段间隙不会 ── */
{
  const DT = 1 / 60;
  const T = Poise.tuning;
  const enemy = new Poise(POISE_BASE);
  enemy.hit(20);
  const afterHit = enemy.value;

  // 连段间隙（短于 REGEN_DELAY）不该回
  for (let t = 0; t < T.REGEN_DELAY * 0.8; t += DT) enemy.update(DT);
  check(
    "连段间隙内韧性不回（否则永远攒不满）",
    enemy.value === afterHit,
    `${T.REGEN_DELAY}s 延迟内保持 ${enemy.value.toFixed(1)}`
  );

  // 静默够久会回满
  for (let t = 0; t < T.REGEN_DELAY + T.REGEN_TIME + 0.2; t += DT) enemy.update(DT);
  check(
    "静默足够久后回满",
    Math.abs(enemy.value - enemy.max) < 1e-6,
    `${(T.REGEN_DELAY + T.REGEN_TIME).toFixed(1)}s 后 ${enemy.value.toFixed(1)}/${enemy.max}`
  );
}

/* ── 7. max<=0 关闭韧性（保留给测试和特殊敌人） ── */
{
  const none = new Poise(0);
  check("满值 0 = 关闭韧性，每下都打断", none.hit(1) === true);
}

console.log("");
console.log(
  `参数：敌人基准 ${POISE_BASE}（甲士俑 ×${KIND_POISE.terracotta} / 碑灵 ×${KIND_POISE.stele} / 镇墓将 ×${KIND_POISE.guardian}）` +
    ` · 玩家 ${PLAYER_POISE}`
);
console.log(
  `     回复：静默 ${Poise.tuning.REGEN_DELAY}s 后开始，${Poise.tuning.REGEN_TIME}s 回满`
);
console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 全部通过");
