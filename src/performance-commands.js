/**
 * 正式战斗的字母搓招表。
 *
 * 规则只有三条：
 *   1. WASD 永远只移动，H 永远只开关指令谱；
 *   2. 常用动作 = 同一个字母双击；
 *   3. 复杂技能 = 三个字母，绝不超过三键，也绝不使用 0–9。
 *
 * 这份表同时供输入、H 指令谱和佛龛技能卡读取，避免三处各写一份后漂移。
 */

const ORIGINAL_PAD_LETTERS = "BCEFGHIJKLMNOPQRTUVXYZ";
const RESERVED_LETTERS = new Set(["H"]);

/** 保留原 MikuTap 字母键对应的 pad 编号；只把 H 留给指令谱。 */
export const PERFORMANCE_KEY_DEFS = Object.freeze(
  [...ORIGINAL_PAD_LETTERS]
    .map((label, index) => Object.freeze({
      code: `Key${label}`,
      label,
      pad: 10 + index,
    }))
    .filter(({ label }) => !RESERVED_LETTERS.has(label)),
);

export const PERFORMANCE_KEY_LABELS = Object.freeze(
  PERFORMANCE_KEY_DEFS.map(({ label }) => label),
);

const action = (targetId, keys, label, hint, group = "基础动作") => ({
  id: `move-${targetId}`,
  kind: "move",
  targetId,
  keys,
  label,
  hint,
  group,
});

const cast = (skillId, keys, label, hint, group) => ({
  id: `cast-${skillId}`,
  kind: "skill",
  targetId: `cast_${skillId}`,
  skillId,
  keys,
  label,
  hint,
  group,
});

const RAW_COMMANDS = [
  /* ── 双击：一眼能猜到、战斗中最高频的动作 ── */
  action("light", "JJ", "轻击 · 二连斩", "基础近战"),
  action("chopX", "KK", "重击 · 重下劈", "基础近战"),
  action("slashX", "XX", "疾横斩", "快速横切"),
  action("spin", "OO", "回旋斩", "两段环扫"),
  action("kick", "CC", "回旋踢", "踢开近敌"),
  action("flurry", "FF", "极速连刺", "四段连刺"),
  action("lunge", "II", "突进刺", "短距贴身"),
  action("dash", "GG", "前冲斩", "冲锋斩击"),
  action("leap", "EE", "跃击", "跃起砸落"),
  action("triple", "YY", "三连刺", "推进三连"),
  action("roll", "RR", "前滚翻", "位移闪避", "身法"),
  action("sidestep", "TT", "侧闪", "横向闪避", "身法"),
  action("sideflip", "QQ", "侧空翻", "长距离侧移", "身法"),
  action("backdash", "BB", "后跃拉开", "向后脱离", "身法"),
  action("launch", "UU", "上挑斩", "挑空起手"),
  action("jump", "NN", "跳跃 / 墙跑", "靠墙时自动转为墙跑", "身法"),
  action("plunge", "MM", "高跃下砸", "空中重砸"),
  action("guard", "LL", "格挡", "抬刀防御", "守势"),
  action("burst", "PP", "蓄力爆发", "重型范围爆发", "形态"),
  action("vortex", "VV", "裂变重组", "解体旋涡重组", "形态"),
  action("shatter", "ZZ", "千刃碎裂", "千刃范围爆发", "形态"),

  /* ── 三键动作：仍是左手不离字母区的短口令 ── */
  action("aircombo", "JUB", "空中连斩", "Jump Up Blade", "空中"),
  action("dodge", "JEV", "前滚闪避", "Evade", "身法"),
  action("slide", "JRL", "滑铲", "Roll Low", "身法"),
  action("spellCast", "JPC", "朱雀符", "Paper Cast", "符咒"),
  action("spellBolt", "JPB", "落雷符", "Paper Bolt", "符咒"),
  action("spellWard", "JPG", "墨盾", "Paper Guard", "符咒"),
  action("toggleHold", "JTX", "收起 / 拔出武器", "Toggle", "武器"),
  action("morph", "JVM", "人形 ⇄ 摩托", "Vehicle Morph", "形态"),
  action("cast_ride", "JIR", "气盾骑乘", "Ink Ride", "轨迹"),

  /* ── 舶来直线 / 落点：JI + 末键 ── */
  cast("ice", "JIO", "Frost Lance", "冰枪直线", "舶来 · 直线"),
  cast("thunder", "JIT", "Storm Lance", "雷枪直线", "舶来 · 直线"),
  cast("meteor", "JIM", "Cinder Fall", "陨火落点", "舶来 · 直线"),
  cast("beam", "JIB", "Nova Beam", "新星光束", "舶来 · 直线"),
  cast("snare", "JIN", "Voltaic Snare", "伏电陷阱", "舶来 · 落点"),
  cast("glacier", "JIG", "Glacial Crown", "冰冠领域", "舶来 · 落点"),

  /* ── 四条轨迹：JO + 元素末键 ── */
  cast("fire", "JOF", "Fire Trail", "火焰轨迹", "舶来 · 轨迹"),
  cast("water", "JOU", "Water Trail", "水流轨迹", "舶来 · 轨迹"),
  cast("earth", "JOE", "Earth Trail", "岩土轨迹", "舶来 · 轨迹"),
  cast("wind", "JOV", "Wind Trail", "风压轨迹", "舶来 · 轨迹"),

  /* ── 自研第一谱：JK + 末键 ── */
  cast("grove", "JKG", "石林", "地面石柱群", "自研 · 一谱"),
  cast("thorn", "JKT", "荆锁", "荆棘束缚", "自研 · 一谱"),
  cast("arc", "JKC", "电弧", "弧形电击", "自研 · 一谱"),
  cast("pool", "JKP", "雷池", "持续伏电区域", "自研 · 一谱"),
  cast("molten", "JKM", "熔核", "熔火爆裂", "自研 · 一谱"),
  cast("lumen", "JKL", "光矛", "高速光矛", "自研 · 一谱"),
  cast("tide", "JKU", "潮啸", "水势冲击", "自研 · 一谱"),
  cast("fang", "JKF", "骨牙", "骨刺突生", "自研 · 一谱"),
  cast("prison", "JKR", "水牢", "禁锢水域", "自研 · 一谱"),
  cast("blight", "JKB", "疫种", "腐化种核", "自研 · 一谱"),
  cast("well", "JKQ", "引力井", "聚怪重压", "自研 · 一谱"),
  cast("star", "JKZ", "星落", "高空坠击", "自研 · 一谱"),

  /* ── 自研第二谱：KL + 末键 ── */
  cast("orbit", "KLO", "玉衡", "环身玉衡", "自研 · 二谱"),
  cast("chain", "KLC", "锁魂", "链式拘束", "自研 · 二谱"),
  cast("bloom", "KLI", "冰莲", "冰莲绽放", "自研 · 二谱"),
  cast("wood", "KLG", "枯枝", "枯木穿刺", "自研 · 二谱"),
  cast("blade", "KLB", "环刃", "环形飞刃", "自研 · 二谱"),
  cast("veil", "KLV", "雾缚", "寒雾覆盖", "自研 · 二谱"),
  cast("coat", "KLT", "铁衣", "护甲强化", "自研 · 二谱"),
  cast("shout", "KLY", "断喝", "近身震退", "自研 · 二谱"),
  cast("slab", "KLP", "碑压", "巨碑镇压", "自研 · 二谱"),
  cast("surge", "KLU", "翻涌", "冰浪推进", "自研 · 二谱"),
];

const allowed = new Set(PERFORMANCE_KEY_LABELS);
const seen = new Set();
for (const command of RAW_COMMANDS) {
  if (command.keys.length < 2 || command.keys.length > 3) {
    throw new Error(`搓招 ${command.id} 必须是 2–3 键`);
  }
  if ([...command.keys].some((key) => !allowed.has(key))) {
    throw new Error(`搓招 ${command.id} 使用了保留键或非字母键：${command.keys}`);
  }
  if (seen.has(command.keys)) throw new Error(`搓招重复：${command.keys}`);
  seen.add(command.keys);
}
for (const command of RAW_COMMANDS) {
  if (RAW_COMMANDS.some((other) => other !== command && other.keys.startsWith(command.keys))) {
    throw new Error(`短搓招 ${command.keys} 不能成为另一招前缀`);
  }
}

export const PERFORMANCE_COMMANDS = Object.freeze(
  RAW_COMMANDS.map((command) => Object.freeze({
    ...command,
    display: command.keys,
  })),
);

export const PERFORMANCE_COMMAND_BY_KEYS = new Map(
  PERFORMANCE_COMMANDS.map((command) => [command.keys, command]),
);

export const PERFORMANCE_COMMAND_BY_TARGET = new Map(
  PERFORMANCE_COMMANDS.map((command) => [command.targetId, command]),
);

export function performanceCommandForTarget(targetId) {
  return PERFORMANCE_COMMAND_BY_TARGET.get(targetId) ?? null;
}

export function performanceCommandDisplay(targetId, unlocked = true) {
  const command = performanceCommandForTarget(targetId);
  if (!command) return "—";
  return unlocked ? command.display : "???";
}
