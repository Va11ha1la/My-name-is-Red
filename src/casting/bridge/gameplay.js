export const EFFECT_KINDS = Object.freeze({
  NONE: "none",
  SLOW: "slow",
  ROOT: "root",
  SHOCK: "shock",
  BURN: "burn",
  VULNERABLE: "vulnerable",
  WET: "wet",
  BLIND: "blind",
  SILENCE: "silence",
  LAUNCH: "launch",
});

/**
 * 施法技能的唯一玩法规格。
 *
 * 视觉技能只负责“长什么样”；这里负责“打多疼、控制多久、把人往哪推”。
 * damage.js 与技能谱都读这一张表，禁止静默回落成通用伤害。
 */
export const SKILL_GAMEPLAY = Object.freeze({
  // ── 导入：直线 / 区域 ──
  ice: {
    kind: "segment", radius: 1.6, damage: 18, poise: 10,
    statuses: [{ kind: "slow", duration: 3, scale: 0.45 }, { kind: "root", duration: 0.45 }],
    shake: 0.5, stop: 0.05,
    description: "冰矛贯穿敌人，直击先冻结，再留下持续霜冻减速。",
    stats: { 伤害: "18", 冻结: "0.45s", 减速: "55% · 3s", 半径: "1.6m" },
  },
  thunder: {
    kind: "segment", radius: 1, damage: 16, poise: 12,
    statuses: [{ kind: "shock", duration: 0.65 }],
    chain: { count: 3, radius: 6, falloff: [0.70, 0.55, 0.40] },
    shake: 0.45, stop: 0.04,
    description: "雷矛麻痹首个目标，并向附近三个目标逐跳传递电流。",
    stats: { 首击: "16", 电击: "0.65s", 连锁: "3 跳 · 6m", 衰减: "70/55/40%" },
  },
  meteor: {
    kind: "segment", radius: 2, damage: 34, poise: 34,
    statuses: [{ kind: "burn", duration: 3, dps: 5 }],
    force: { kind: "away", strength: 3.2 }, shake: 0.8, stop: 0.07,
    description: "烬星砸出高额爆发和破韧，并点燃命中的敌人。",
    stats: { 爆发: "34", 灼烧: "5/s · 3s", 破韧: "34", 半径: "2m" },
  },
  beam: {
    // fullRange 同光矛 / 疫种：光束永远打满整条射程，终点余辉也落在满射程处。
    kind: "segment", radius: 1.1, damage: 24, poise: 18, fullRange: true,
    force: { kind: "direction", strength: 2.2 },
    hold: { radius: 2.2, damage: 7, tick: 0.25 }, shake: 0.7, stop: 0.06,
    description: "白光打满整条射程并贯穿沿途所有敌人；终点余辉持续烧灼并沿光束方向推离目标。",
    stats: { 贯穿: "24", 余辉: "7 / 0.25s", 推力: "2.2", 终点场: "2.2m", 射程: "打满" },
  },
  snare: {
    kind: "zone", damage: 6, tick: 0.4, poise: 5,
    firstStatuses: [{ kind: "root", duration: 1.2 }],
    statuses: [{ kind: "slow", duration: 1, scale: 0.55 }, { kind: "shock", duration: 0.18 }],
    shake: 0.55, stop: 0.05,
    description: "电网首次命中定身，之后持续放电并降低区域内敌人的行动速度。",
    stats: { 每跳: "6 / 0.4s", 定身: "1.2s", 减速: "45%", 范围: "技能半径" },
  },
  glacier: {
    kind: "zone", damage: 5, initialDamage: 22, tick: 0.5, poise: 8,
    statuses: [{ kind: "slow", duration: 2, scale: 0.4 }],
    stackStatus: { count: 2, kind: "root", duration: 1 },
    shake: 0.75, stop: 0.06,
    description: "冰冠落地先爆裂，领域内持续结霜；累计两次命中会冻结目标。",
    stats: { 首爆: "22", 领域: "5 / 0.5s", 冻结: "叠 2 层 · 1s", 减速: "60%" },
  },

  // ── 导入：画线 ──
  fire: {
    kind: "curve", radius: 1.5, damage: 16, poise: 8,
    statuses: [{ kind: "burn", duration: 4, dps: 4 }],
    shake: 0.5, stop: 0.05,
    description: "火痕沿玩家画出的路径扫过，命中后持续灼烧。",
    stats: { 触碰: "16", 灼烧: "4/s · 4s", 轨迹半径: "1.5m", 形态: "画线" },
  },
  water: {
    kind: "curve", radius: 1.5, damage: 12, poise: 14,
    statuses: [{ kind: "slow", duration: 3, scale: 0.65 }, { kind: "wet", duration: 4 }],
    force: { kind: "toward-path", strength: 2.2 }, shake: 0.45, stop: 0.05,
    description: "水痕把敌人卷向轨迹并施加潮湿；潮湿目标承受更强电击。",
    stats: { 伤害: "12", 潮湿: "4s", 减速: "35% · 3s", 牵引: "2.2" },
  },
  earth: {
    kind: "curve", radius: 1.8, damage: 20, poise: 34,
    force: { kind: "away-from-path", strength: 4.2 }, shake: 0.7, stop: 0.06,
    description: "地脊沿画线隆起，高破韧并把敌人推到路径两侧。",
    stats: { 伤害: "20", 破韧: "34", 横向击退: "4.2", 半径: "1.8m" },
  },
  wind: {
    kind: "curve", radius: 1.6, damage: 10, poise: 8,
    force: { kind: "direction", strength: 5 },
    statuses: [{ kind: "launch", duration: 0.55 }], shake: 0.45, stop: 0.04,
    description: "风痕低伤高位移，沿路径卷走敌人并短暂抛起普通目标。",
    stats: { 伤害: "10", 推力: "5", 抛起: "0.55s", 半径: "1.6m" },
  },

  // ── 自研 ──
  grove: {
    kind: "segment", radius: 1.7, damage: 18, poise: 24,
    statuses: [{ kind: "launch", duration: 0.8 }], force: { kind: "direction", strength: 2 },
    shake: 0.7, stop: 0.06,
    description: "石柱沿直线依次顶起，打散队形并抛起普通敌人。",
    stats: { 每柱: "18", 抛起: "0.8s", 破韧: "24", 半径: "1.7m" },
  },
  thorn: {
    kind: "zone", damage: 4, initialDamage: 10, finishDamage: 12, tick: 0.5, poise: 6,
    firstStatuses: [{ kind: "root", duration: 2.2 }], shake: 0.5, stop: 0.05,
    description: "带刺藤蔓缠住目标持续穿刺，收紧时再造成一次伤害。",
    stats: { 首击: "10", 持续: "4 / 0.5s", 收紧: "12", 定身: "2.2s" },
  },
  arc: {
    kind: "segment", radius: 1.15, damage: 14, poise: 10,
    statuses: [{ kind: "shock", duration: 0.4 }],
    chain: { count: 4, radius: 6, falloff: [0.85, 0.72, 0.61, 0.52] },
    shake: 0.45, stop: 0.04,
    description: "电弧瞬间跳过四个目标，每跳衰减并造成短暂麻痹。",
    stats: { 首击: "14", 连锁: "4 跳 · 6m", 电击: "0.4s", 衰减: "85%/跳" },
  },
  pool: {
    kind: "zone", damage: 7, tick: 0.5, poise: 7,
    statuses: [{ kind: "slow", duration: 0.8, scale: 0.55 }],
    stackStatus: { count: 3, kind: "shock", duration: 0.8 },
    force: { kind: "away", strength: 1.4 }, shake: 0.5, stop: 0.04,
    description: "雷池持续排斥并放电，累计三次命中后麻痹敌人。",
    stats: { 每跳: "7 / 0.5s", 麻痹: "叠 3 层 · 0.8s", 减速: "45%", 排斥: "1.4" },
  },
  molten: {
    kind: "zone", damage: 38, poise: 42,
    statuses: [{ kind: "burn", duration: 4, dps: 5 }],
    force: { kind: "away", strength: 5 }, shake: 0.95, stop: 0.09,
    description: "熔核完成蓄力后爆发，强力击退并留下长时间灼烧。",
    stats: { 爆发: "38", 灼烧: "5/s · 4s", 破韧: "42", 击退: "5" },
  },
  lumen: {
    /* fullRange：瞄准距离不跟着最近的敌人收缩，永远打满整条射程。
       segment 判定本来就命中沿途每一个目标，收缩射程才是"只打到第一个人"
       的真正原因 —— 光矛的签名是贯穿，不该停在第一个身上。 */
    kind: "segment", radius: 0.8, damage: 32, poise: 28, fullRange: true,
    shake: 0.7, stop: 0.06,
    description: "瞬发白光打满整条射程并贯穿沿途所有敌人，高伤高破韧但不击退。",
    stats: { 贯穿: "32", 破韧: "28", 半径: "0.8m", 射程: "打满" },
  },
  tide: {
    kind: "segment", radius: 2.4, damage: 18, poise: 18,
    statuses: [{ kind: "wet", duration: 4 }], force: { kind: "direction", strength: 5 },
    shake: 0.65, stop: 0.06,
    description: "卷浪大面积向前推进，把敌人冲走并施加潮湿。",
    stats: { 伤害: "18", 推力: "5", 潮湿: "4s", 半径: "2.4m" },
  },
  fang: {
    kind: "zone", damage: 26, poise: 38,
    statuses: [{ kind: "root", duration: 1.4 }], shake: 0.8, stop: 0.07,
    description: "两排骨牙合拢咬住中心目标，造成高破韧并定身。",
    stats: { 伤害: "26", 定身: "1.4s", 破韧: "38", 范围: "2.6m" },
  },
  prison: {
    kind: "zone", damage: 8, poise: 8,
    statuses: [{ kind: "root", duration: 2.5 }, { kind: "silence", duration: 2.5 }],
    bossStatuses: [{ kind: "slow", duration: 2.5, scale: 0.4 }, { kind: "silence", duration: 1 }],
    shake: 0.45, stop: 0.04,
    description: "水牢封住普通敌人的移动与攻击；Boss 改为强减速和短暂封招。",
    stats: { 伤害: "8", 囚禁: "2.5s", Boss减速: "60%", Boss封招: "1s" },
  },
  blight: {
    // fullRange 同光矛：疫种铺满整条射程并感染沿途每一个，不停在第一个身上。
    kind: "segment", radius: 1.3, damage: 12, poise: 8, fullRange: true,
    statuses: [{ kind: "burn", duration: 3, dps: 4 }, { kind: "vulnerable", duration: 3, amount: 0.12 }],
    chain: { count: 4, radius: 5, falloff: [0.8, 0.7, 0.6, 0.5], slow: true },
    shake: 0.4, stop: 0.04,
    description: "疫种沿地面打满整条射程，贯穿感染沿途所有敌人并让他们承受更多伤害。",
    stats: { 首击: "12", 腐蚀: "4/s · 3s", 易伤: "12% · 3s", 传染: "4 个", 射程: "打满" },
  },
  well: {
    kind: "zone", damage: 5, finishDamage: 24, tick: 0.4, poise: 10,
    force: { kind: "toward-center", strength: 3.6 }, shake: 0.7, stop: 0.06,
    description: "引力井持续把敌人拉向中心，塌缩时造成高额伤害与破韧。",
    stats: { 持续: "5 / 0.4s", 塌缩: "24", 牵引: "3.6", 破韧: "塌缩 30" },
  },
  star: {
    kind: "zone", damage: 42, centerDamage: 21, centerRadius: 1.5, poise: 52,
    force: { kind: "away", strength: 5.5 }, shake: 1, stop: 0.1,
    description: "星体垂直砸下，中心追加伤害并强力击退、破韧。",
    stats: { 外圈: "42", 中心追加: "21", 破韧: "52", 击退: "5.5" },
  },
  orbit: {
    // 演出拉长一倍后同步放慢伤害跳频，保持总命中次数与原版接近。
    kind: "zone", damage: 7, finishDamage: 20, tick: 0.70, poise: 8,
    force: { kind: "toward-center", strength: 2.8 }, finishForce: { kind: "away", strength: 4 }, shake: 0.6, stop: 0.05,
    description: "三枚玉环先聚拢敌人并多段碾压，最后向外爆开。",
    stats: { 环击: "7 / 0.70s", 终爆: "20", 聚拢: "2.8", 范围: "2.8m" },
  },
  chain: {
    kind: "zone", damage: 8, finishDamage: 10, poise: 12,
    statuses: [{ kind: "root", duration: 1.2 }, { kind: "silence", duration: 1.8 }],
    shake: 0.5, stop: 0.05,
    description: "刚性锁链定住目标并封住攻击，收紧时追加伤害。",
    stats: { 首击: "8", 收紧: "10", 定身: "1.2s", 封招: "1.8s" },
  },
  bloom: {
    kind: "zone", damage: 8, tick: 0.28, maxTicks: 3, poise: 7,
    statuses: [{ kind: "slow", duration: 2.5, scale: 0.5 }],
    stackStatus: { count: 3, kind: "root", duration: 1.4 },
    shake: 0.55, stop: 0.05,
    description: "冰莲三层依次绽开；三层全中会将目标完全冻结。",
    stats: { 每层: "8", 层数: "3", 冻结: "全中 · 1.4s", 减速: "50%" },
  },
  wood: {
    kind: "zone", damage: 16, poise: 20,
    statuses: [{ kind: "burn", duration: 3, dps: 3 }],
    force: { kind: "away", strength: 2 }, shake: 0.6, stop: 0.05,
    description: "枯枝分叉穿刺并阻断区域，留下持续流血伤害。",
    stats: { 穿刺: "16", 流血: "3/s · 3s", 破韧: "20", 阻断: "2s" },
  },
  blade: {
    kind: "segment", radius: 1.45, damage: 15, returnDamage: 18, poise: 16,
    multiPass: true, cooldownRefund: 0.25, shake: 0.55, stop: 0.05,
    description: "环刃去程和回程可各命中一次；回程命中返还部分冷却。",
    stats: { 去程: "15", 回程: "18", 命中次数: "最多 2", 冷却返还: "25%" },
  },
  veil: {
    kind: "zone", damage: 4, tick: 0.6, poise: 3,
    statuses: [{ kind: "blind", duration: 1.2, amount: 0.55 }, { kind: "slow", duration: 1.2, scale: 0.65 }],
    shake: 0.35, stop: 0.03,
    description: "雾纱持续削弱视野与索敌距离，并让敌人减速。",
    stats: { 每跳: "4 / 0.6s", 致盲: "索敌 -55%", 减速: "35%", 范围: "4.8m" },
  },
  coat: {
    kind: "buff", damage: 8, poise: 20,
    playerBuff: { invuln: 2.5 }, shockwave: { radius: 4.5, force: 6 },
    shake: 0.8, stop: 0.08,
    description: "甲片合拢后获得 2.5 秒完全免伤；起手冲击波弹开近身敌人。",
    stats: { 免伤: "2.5s", 冲击: "8", 半径: "4.5m", 击退: "6" },
  },
  shout: {
    kind: "zone", damage: 12, poise: 44,
    statuses: [{ kind: "shock", duration: 1.2 }],
    bossStatuses: [{ kind: "shock", duration: 0.25 }],
    force: { kind: "away", strength: 6 }, shake: 0.85, stop: 0.08,
    description: "声浪震晕并强力弹开普通敌人；Boss 只受到短硬直和高破韧。",
    stats: { 伤害: "12", 眩晕: "1.2s", Boss硬直: "0.25s", 击退: "6" },
  },
  slab: {
    kind: "zone", damage: 18, centerDamage: 18, centerRadius: 1.8, poise: 80,
    force: { kind: "away", strength: 3.5 }, shake: 0.95, stop: 0.09,
    description: "石碑外圈重压，中心目标承受双倍伤害并被强制破韧。",
    stats: { 外圈: "18", 中心: "36", 破韧: "80", 击退: "3.5" },
  },
  surge: {
    kind: "segment", radius: 2.1, damage: 16, poise: 18,
    statuses: [{ kind: "slow", duration: 3, scale: 0.5 }],
    force: { kind: "direction", strength: 4.5 }, shake: 0.65, stop: 0.06,
    description: "冻结浪墙沿直线推进，推开敌人并留下霜冻减速。",
    stats: { 伤害: "16", 减速: "50% · 3s", 推力: "4.5", 半径: "2.1m" },
  },
});

export function gameplayFor(id) {
  return SKILL_GAMEPLAY[id] ?? null;
}
