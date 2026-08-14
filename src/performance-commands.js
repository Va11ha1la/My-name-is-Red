/**
 * 正式战斗的字母搓招表。
 *
 * 规则（2026-08-15 定稿）：
 *   1. WASD 永远只移动；指令谱开关是 **`（反引号）**，不再占用字母键；
 *   2. **12 个基础动作 + 7 个身法各占一个单键** —— 出招不该先搓两下；
 *   3. **导入（舶来）与自制（自研）技能一律三键**，绝不超过三键，也不用 0–9。
 *
 * ── 单键和多键怎么共存 ──
 * 前缀字母（Q / Z）本身**不能**是任何单键动作。否则按下它时输入层无法判断
 * 玩家是要出那一招还是在搓招，只能等下一个键 —— 单键就退化成"延迟一拍"。
 * 下面的校验会把这条钉死。
 *
 * 这份表同时供输入、指令谱窗口和佛龛技能卡读取，避免三处各写一份后漂移。
 */

const ORIGINAL_PAD_LETTERS = "BCEFGHIJKLMNOPQRTUVXYZ";
/* 指令谱挪到反引号之后，26 个字母全部还给动作和技能。
   留着这个集合是为了以后再需要保留某个字母时有地方写。 */
const RESERVED_LETTERS = new Set();

/** 保留原 MikuTap 字母键对应的 pad 编号。 */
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
  /* ── 单键：12 个基础动作 + 7 个身法（2026-08-15 用户拍板）──
   * 出招不该先搓两下。J / K 仍是轻击 / 重击（肌肉记忆最强的两个）。
   * 字母池就是用户给的 ertyuiopfghjklcvbnm —— 指令谱挪到反引号之后，
   * H 空出来接手了原先借用的 X，X 回到前缀池。 */
  action("light", "J", "轻击 · 二连斩", "基础近战"),
  action("chopX", "K", "重击 · 重下劈", "基础近战"),
  action("slashX", "H", "疾横斩", "快速横切"),
  action("spin", "O", "回旋斩", "两段环扫"),
  action("kick", "C", "回旋踢", "踢开近敌"),
  action("flurry", "F", "极速连刺", "四段连刺"),
  action("lunge", "I", "突进刺", "短距贴身"),
  action("dash", "G", "前冲斩", "冲锋斩击"),
  action("leap", "E", "跃击", "跃起砸落"),
  action("triple", "Y", "三连刺", "推进三连"),
  action("launch", "U", "上挑斩", "挑空起手"),
  action("plunge", "M", "高跃下砸", "空中重砸"),

  action("roll", "R", "前滚翻", "位移闪避", "身法"),
  action("sidestep", "T", "侧闪", "横向闪避", "身法"),
  action("sideflip", "V", "侧空翻", "长距离侧移", "身法"),
  action("backdash", "B", "后跃拉开", "向后脱离", "身法"),
  action("jump", "N", "跳跃 / 墙跑", "靠墙时自动转为墙跑", "身法"),
  action("dodge", "P", "前滚闪避", "空格也可", "身法"),
  action("slide", "L", "滑铲", "低姿冲刺", "身法"),

  /* ── 两键：Q + 末键 = 符咒 / 武器 / 骑乘 / 守势 / 形态 / 空中 ──
   * 单键吃掉 19 个字母后，能做前缀的只剩 Q / X / Z（前缀字母本身不能是
   * 单键，否则单键会被当成前缀一直等第二键，出招延迟一拍）。
   * 这一组不是"技能"，所以留在两键 —— 用户点名要三键的是导入和自制技能。 */
  action("guard", "QG", "格挡", "抬刀防御", "守势"),
  action("burst", "QB", "蓄力爆发", "重型范围爆发", "形态"),
  action("shatter", "QY", "千刃碎裂", "千刃范围爆发", "形态"),
  action("aircombo", "QJ", "空中连斩", "跃起两段", "空中"),
  action("spellCast", "QC", "朱雀符", "追踪弹", "符咒"),
  action("spellBolt", "QK", "落雷符", "索敌三道", "符咒"),
  action("spellWard", "QO", "墨盾", "短暂无敌", "符咒"),
  action("toggleHold", "QT", "收起 / 拔出武器", "切换手持", "武器"),
  action("cast_ride", "QR", "气盾骑乘", "画线骑乘", "轨迹"),

  /* ── 导入（舶来）技能：一律三键，QX / QZ + 末键（2026-08-15 用户点名）──
       QX = 直线与落点，QZ = 四条画线轨迹。 */
  cast("ice", "QXI", "Frost Lance", "冰枪直线", "舶来 · 直线"),
  cast("thunder", "QXT", "Storm Lance", "雷枪直线", "舶来 · 直线"),
  cast("meteor", "QXM", "Cinder Fall", "陨火落点", "舶来 · 直线"),
  cast("beam", "QXN", "Nova Beam", "新星光束", "舶来 · 直线"),
  cast("snare", "QXV", "Voltaic Snare", "伏电陷阱", "舶来 · 落点"),
  cast("glacier", "QXG", "Glacial Crown", "冰冠领域", "舶来 · 落点"),

  cast("fire", "QZF", "Fire Trail", "火焰轨迹", "舶来 · 轨迹"),
  cast("water", "QZU", "Water Trail", "水流轨迹", "舶来 · 轨迹"),
  cast("earth", "QZE", "Earth Trail", "岩土轨迹", "舶来 · 轨迹"),
  cast("wind", "QZP", "Wind Trail", "风压轨迹", "舶来 · 轨迹"),

  /* ── 自制（自研）第一谱：一律三键，ZX + 末键 ── */
  cast("grove", "ZXG", "石林", "地面石柱群", "自研 · 一谱"),
  cast("thorn", "ZXT", "荆锁", "荆棘束缚", "自研 · 一谱"),
  cast("arc", "ZXC", "电弧", "弧形电击", "自研 · 一谱"),
  cast("pool", "ZXP", "雷池", "持续伏电区域", "自研 · 一谱"),
  cast("molten", "ZXM", "熔核", "熔火爆裂", "自研 · 一谱"),
  cast("lumen", "ZXL", "光矛", "高速光矛", "自研 · 一谱"),
  cast("tide", "ZXU", "潮啸", "水势冲击", "自研 · 一谱"),
  cast("fang", "ZXF", "骨牙", "骨刺突生", "自研 · 一谱"),
  cast("prison", "ZXR", "水牢", "禁锢水域", "自研 · 一谱"),
  cast("blight", "ZXB", "疫种", "腐化种核", "自研 · 一谱"),
  cast("well", "ZXE", "引力井", "聚怪重压", "自研 · 一谱"),
  cast("star", "ZXN", "星落", "高空坠击", "自研 · 一谱"),

  /* ── 自制（自研）第二谱：一律三键，ZZ + 末键 ── */
  cast("orbit", "ZZO", "玉衡", "环身玉衡", "自研 · 二谱"),
  cast("chain", "ZZC", "锁魂", "链式拘束", "自研 · 二谱"),
  cast("bloom", "ZZI", "冰莲", "冰莲绽放", "自研 · 二谱"),
  cast("wood", "ZZG", "枯枝", "枯木穿刺", "自研 · 二谱"),
  cast("blade", "ZZB", "环刃", "环形飞刃", "自研 · 二谱"),
  cast("veil", "ZZV", "雾缚", "寒雾覆盖", "自研 · 二谱"),
  cast("coat", "ZZT", "铁衣", "护甲强化", "自研 · 二谱"),
  cast("shout", "ZZY", "断喝", "近身震退", "自研 · 二谱"),
  cast("slab", "ZZP", "碑压", "巨碑镇压", "自研 · 二谱"),
  cast("surge", "ZZU", "翻涌", "冰浪推进", "自研 · 二谱"),
];

const allowed = new Set(PERFORMANCE_KEY_LABELS);
const seen = new Set();
for (const command of RAW_COMMANDS) {
  if (command.keys.length < 1 || command.keys.length > 3) {
    throw new Error(`搓招 ${command.id} 必须是 1–3 键`);
  }
  if ([...command.keys].some((key) => !allowed.has(key))) {
    throw new Error(`搓招 ${command.id} 使用了保留键或非字母键：${command.keys}`);
  }
  if (seen.has(command.keys)) throw new Error(`搓招重复：${command.keys}`);
  seen.add(command.keys);
}
/* 前缀检查是单键判定的命门：任何一招的键序列都不能是另一招的开头。
   单键动作被这条同时保护 —— 只要没有别的招以它开头，按下去就能立刻出手，
   输入层不必再等"下一个键会不会来"。 */
for (const command of RAW_COMMANDS) {
  const longer = RAW_COMMANDS.find((other) =>
    other !== command && other.keys.startsWith(command.keys));
  if (longer) {
    throw new Error(
      `${command.keys}（${command.label}）是 ${longer.keys}（${longer.label}）的前缀，`
      + `会让 ${command.keys} 无法即时出手`);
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
