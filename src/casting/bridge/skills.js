import { Vector3 } from "three";
import { settings as linearSettings, ELEMENTS as LINEAR_ELEMENTS, ELEMENT_META, CastShape, castShapeOf } from "../linear/config/settings.js";
import { settings as avatarSettings, ELEMENTS as AVATAR_ELEMENTS } from "../avatar/config/settings.js";
/* 自研技能的**定义**来自 forge，这里只补玩法字段（冷却、施法动作）。
   手写第二份的话，加技能要改两处、改射程要改两处，迟早漂移。 */
import { SKILL_SPECS } from "../../forge/index.js";
import { gameplayFor } from "./gameplay.js";

/**
 * 上游的 castAnim（'cast1'…）→ 本项目 GLB 里的 clip 名（'ext_cast1'…）。
 *
 * 重定向进 mecha.glb 时**必须**加前缀，否则会和项目已有的 clip 撞名。
 * 而这张表如果直接用上游的名字，`animator.has('cast3')` 永远是 false ——
 * 症状是技能能瞄能确认，但角色不做施法动作。加前缀是唯一的连接点，
 * 所以在这里做，而不是散在每个调用点。
 */
const clipOf = (castAnim) => `ext_${castAnim}`;

/* 远程技能不能按投射物原始 demo 的 0.4~1.6s 连续倾泻。
 * 这里是进入完整游戏后的玩法冷却：单体枪较短，范围/持续技较长。 */
const LINEAR_COOLDOWN = Object.freeze({
  ice: 1.8,
  thunder: 2.4,
  meteor: 3.2,
  beam: 4.0,
  snare: 3.5,
  glacier: 4.2,
});

const AVATAR_COOLDOWN = Object.freeze({
  fire: 3.0,
  water: 3.2,
  earth: 3.8,
  wind: 2.8,
});

export const LINEAR_SKILLS = Object.freeze([
  { id: "ice", label: "Frost Lance", family: "linear", shape: CastShape.LINE, animation: clipOf(linearSettings.ice.castAnim), range: linearSettings.ice.range, speed: linearSettings.ice.speed, cooldown: LINEAR_COOLDOWN.ice },
  { id: "thunder", label: "Storm Lance", family: "linear", shape: CastShape.LINE, animation: clipOf(linearSettings.thunder.castAnim), range: linearSettings.thunder.range, speed: linearSettings.thunder.speed, cooldown: LINEAR_COOLDOWN.thunder },
  { id: "meteor", label: "Cinder Fall", family: "linear", shape: CastShape.LINE, animation: clipOf(linearSettings.meteor.castAnim), range: linearSettings.meteor.range, speed: linearSettings.meteor.speed, cooldown: LINEAR_COOLDOWN.meteor },
  { id: "beam", label: "Nova Beam", family: "linear", shape: CastShape.LINE, animation: clipOf(linearSettings.beam.castAnim), range: linearSettings.beam.range, speed: linearSettings.beam.speed, cooldown: LINEAR_COOLDOWN.beam },
  { id: "snare", label: "Voltaic Snare", family: "linear", shape: CastShape.ZONE, animation: clipOf(linearSettings.snare.castAnim), range: linearSettings.snare.range, speed: linearSettings.snare.speed, cooldown: LINEAR_COOLDOWN.snare, zoneRadius: linearSettings.snare.zoneRadius },
  { id: "glacier", label: "Glacial Crown", family: "linear", shape: CastShape.ZONE, animation: clipOf(linearSettings.glacier.castAnim), range: linearSettings.glacier.range, speed: linearSettings.glacier.speed, cooldown: LINEAR_COOLDOWN.glacier, zoneRadius: linearSettings.glacier.zoneRadius },
].map((skill) => Object.freeze({ ...skill, gameplay: gameplayFor(skill.id) })));

export const AVATAR_SKILLS = Object.freeze([
  { id: "fire", label: "Fire Trail", family: "avatar", shape: "path", animation: "ext_cast1", speed: avatarSettings.fire.speed, cooldown: AVATAR_COOLDOWN.fire },
  { id: "water", label: "Water Trail", family: "avatar", shape: "path", animation: "ext_cast2", speed: avatarSettings.water.speed, cooldown: AVATAR_COOLDOWN.water },
  { id: "earth", label: "Earth Trail", family: "avatar", shape: "path", animation: "ext_cast3", speed: avatarSettings.earth.speed, cooldown: AVATAR_COOLDOWN.earth },
  { id: "wind", label: "Wind Trail", family: "avatar", shape: "path", animation: "ext_cast2", speed: avatarSettings.wind.speed, cooldown: AVATAR_COOLDOWN.wind },
].map((skill) => Object.freeze({ ...skill, gameplay: gameplayFor(skill.id) })));

/**
 * 自研的 22 个技能（`src/forge/`）。
 *
 * ── 从 SKILL_SPECS 生成，不手写第二份 ──
 * 技能的**定义**（id、标签、时长、瞄准形状和范围）全在 forge 的设计文件里。
 * 这里手写一份的话，加技能要改两处、改射程要改两处，迟早漂移 ——
 * 上一版就是这样，四个技能的 zone 半径在两边各存了一份。
 *
 * 这一层只补 forge 不关心的**玩法**字段：冷却和施法动作。
 * 它们属于这个游戏，不属于特效库 —— 特效库应该能被别的项目直接拿走。
 */
const FORGE_PLAY = {
  // 冷却按"这一招有多强"定：解围和聚怪最贵，常规输出最便宜
  grove:  { cooldown: 6.0, animation: "ext_cast2" },
  thorn:  { cooldown: 6.5, animation: "ext_cast2" },
  arc:    { cooldown: 4.0, animation: "ext_cast3" },
  pool:   { cooldown: 9.0, animation: "ext_cast2" },
  molten: { cooldown: 8.0, animation: "ext_cast1" },
  lumen:  { cooldown: 4.0, animation: "ext_cast3" },
  tide:   { cooldown: 5.5, animation: "ext_cast1" },
  fang:   { cooldown: 5.5, animation: "ext_cast2" },
  prison: { cooldown: 8.0, animation: "ext_cast2" },
  blight: { cooldown: 7.0, animation: "ext_cast1" },
  well:   { cooldown: 9.0, animation: "ext_cast2" },
  star:   { cooldown: 10.0, animation: "ext_cast1" },
  // 21–30
  orbit:  { cooldown: 7.5, animation: "ext_cast2" },
  chain:  { cooldown: 7.0, animation: "ext_cast2" },
  bloom:  { cooldown: 6.5, animation: "ext_cast1" },
  wood:   { cooldown: 6.0, animation: "ext_cast1" },
  blade:  { cooldown: 4.0, animation: "ext_cast3" },
  /* 参考图工作流产出的 31–35。自身向的冷却给得长 —— 铁衣是持续增益，
     能连放的话就没有"什么时候开"这个决策了。 */
  veil:   { cooldown: 7.0,  animation: "ext_cast2" },
  coat:    { cooldown: 12.0, animation: "ext_cast2" },
  shout:   { cooldown: 5.0,  animation: "ext_cast2" },
  slab:    { cooldown: 5.5,  animation: "ext_cast1" },
  surge:   { cooldown: 5.0,  animation: "ext_cast1" },
  sweep:   { cooldown: 3.0,  animation: "ext_cast3" },
  chime:   { cooldown: 11.0, animation: "ext_cast2" },
  cinder:  { cooldown: 8.0,  animation: "ext_cast1" },
  canopy:  { cooldown: 10.0, animation: "ext_cast2" },
  talis:   { cooldown: 3.5,  animation: "ext_cast3" },
  torrent: { cooldown: 4.5,  animation: "ext_cast3" },
};

export const FORGE_SKILLS = Object.freeze(SKILL_SPECS.map((spec) => {
  const play = FORGE_PLAY[spec.id] ?? { cooldown: 6.0, animation: "ext_cast2" };
  /* ── self 和 arc 也走 ZONE 的瞄准 ──
     上游的 AimController 只认 LINE 和 ZONE 两种指示器。
     自身向（self）和弧形扫（arc）在**玩法**上和落点区域不同，
     但在**瞄准**上它们都是"以自己为心的一个范围"，用 ZONE ���圈正好。
     漏掉这一条的话它们会被当成线技能，玩家要拖一条瞄准线出去 ——
     而技能本身根本不往那边打，指示器和效果对不上。 */
  const shape = spec.aim?.shape;
  const zone = shape === "zone" || shape === "self" || shape === "arc";
  return {
    id: spec.id,
    label: spec.label,
    family: "forge",
    shape: zone ? CastShape.ZONE : CastShape.LINE,
    animation: play.animation,
    /* ── 自身向技能的 range 不能是 0 ──
       它们在**玩法**上不需要射程（打自己周围），但下游有两个地方
       要求非零：verifyCastingSkills 的 `range > 0` 校验，以及
       AimController 的 `clamp(raw, minRange, max(0.4, range))` ——
       range 为 0 时那个 clamp 把距离压成 0.4，落点圈缩成一个点。
       取半径本身：自身向技能的"射程"就是它的作用半径。 */
    range: (spec.aim?.range || spec.aim?.radius) ?? 12,
    speed: 14,
    cooldown: play.cooldown,
    zoneRadius: zone ? (spec.aim?.radius ?? 3) : 0,
    /* 只认设计稿明确写出的 self / arc。不能再用“射程短”猜：zone 的射程
       只决定落点能放多远，猜错后视觉会永远钉在玩家脚下。 */
    selfCentered: shape === "self" || shape === "arc",
    gameplay: gameplayFor(spec.id),
  };
}));

/**
 * 把自研技能的**瞄准参数**注册进上游的两张注册表。
 *
 * ── 为什么必须做 ──
 * `AimController` 读 `settings[element]` 和 `ELEMENT_META[element]`。
 * 自研技能不在这两张表里，于是
 *   `settings[this.element] ?? settings[ELEMENTS[0]]`
 * 静默回落到**冰枪**的配置 —— 区域技能被当成线技能瞄。
 * 实测症状是"按钮能武装、鼠标能瞄、点下去什么都不发生"，**零报错**。
 * 这类"读到了别人的默认值"的 bug 最难查，因为每一步看起来都成功了。
 *
 * ── 为什么写在桥接层而不是改上游 settings.js ──
 * 那是快照，改它等于改上游代码，升级时会冲突。这里在**运行时**补登记。
 */
function registerForgeAiming() {
  for (const skill of FORGE_SKILLS) {
    if (!linearSettings[skill.id]) {
      linearSettings[skill.id] = {
        range: skill.range,
        minRange: skill.selfCentered ? 0 : 2.0,   // 打自身的不该有"太近"限制
        speed: skill.speed,
        cooldown: skill.cooldown,
        zoneRadius: skill.zoneRadius,
      };
    }
    if (!ELEMENT_META[skill.id]) {
      ELEMENT_META[skill.id] = { label: skill.label, accent: "#e0301e", cast: skill.shape };
    }
  }
}
registerForgeAiming();

export const CASTING_SKILLS = Object.freeze([...LINEAR_SKILLS, ...AVATAR_SKILLS, ...FORGE_SKILLS]);

export function skillById(id) {
  return CASTING_SKILLS.find((skill) => skill.id === id) ?? null;
}

export function verifyCastingSkills() {
  const issues = [];
  if (LINEAR_ELEMENTS.length !== LINEAR_SKILLS.length) issues.push("linear element registry drift");
  if (AVATAR_ELEMENTS.length !== AVATAR_SKILLS.length) issues.push("avatar element registry drift");
  for (const skill of LINEAR_SKILLS) {
    const config = linearSettings[skill.id];
    if (!config) issues.push(`${skill.id}: missing settings`);
    if (castShapeOf(skill.id) !== skill.shape) issues.push(`${skill.id}: cast shape drift`);
    // 比的是「上游配置 + 前缀」和这张表是否一致，不是裸名 —— 见 clipOf
    if (clipOf(config?.castAnim) !== skill.animation) issues.push(`${skill.id}: cast animation drift`);
    if (!skill.animation.startsWith("ext_")) issues.push(`${skill.id}: clip 名缺少 ext_ 前缀`);
    if (!(config?.range > 0) || !(config?.speed > 0) || !(config?.cooldown >= 0)) issues.push(`${skill.id}: invalid cast values`);
    if (skill.shape === CastShape.ZONE && !(config?.zoneRadius > 0)) issues.push(`${skill.id}: invalid zone radius`);
  }
  for (const skill of AVATAR_SKILLS) {
    const config = avatarSettings[skill.id];
    if (!config) issues.push(`${skill.id}: missing settings`);
    if (!(config?.speed > 0)) issues.push(`${skill.id}: invalid path speed`);
  }
  /* 自研技能没有上游 settings，所以校的是**这张表自己**的自洽性。
     这几条全都对应过一个真实的失败模式：
       - 动作名写错 → 能瞄能确认但角色不做动作（clip 名缺 ext_ 前缀那次）
       - zone 没给半径 → 判定层拿默认值 4，和视觉对不上
       - 冷却为 0 → 可以连点，四���里有两个是解围技，那会破坏战斗节奏 */
  for (const skill of FORGE_SKILLS) {
    if (!skill.animation?.startsWith("ext_")) issues.push(`${skill.id}: clip 名缺少 ext_ 前缀`);
    if (!(skill.range > 0) || !(skill.speed > 0)) issues.push(`${skill.id}: invalid cast values`);
    if (!(skill.cooldown > 0)) issues.push(`${skill.id}: 自研技能必须有冷却`);
    if (skill.shape === CastShape.ZONE && !(skill.zoneRadius > 0)) issues.push(`${skill.id}: invalid zone radius`);
    if (skill.family !== "forge") issues.push(`${skill.id}: family 必须是 forge`);
  }
  for (const skill of CASTING_SKILLS) {
    if (!skill.gameplay) issues.push(`${skill.id}: missing gameplay spec`);
    if (!skill.gameplay?.description) issues.push(`${skill.id}: missing gameplay description`);
    if (!skill.gameplay?.stats || !Object.keys(skill.gameplay.stats).length) issues.push(`${skill.id}: missing gameplay stats`);
  }
  /* id 全局唯一。撞名的话 skillById 会静默返回**先注册的那个** ——
     我的"陨雨"一度也叫 meteor，和上游 Cinder Fall 撞了，
     结果面板点陨雨放出来的是上游那招，零报错。 */
  const ids = CASTING_SKILLS.map((s) => s.id);
  if (new Set(ids).size !== ids.length) issues.push("技能 id 有重复");
  return { ok: issues.length === 0, issues };
}

export const castingSkills = CASTING_SKILLS;

// Keep Vector3 in this module's import graph explicit for tooling that validates
// all bridge metadata modules under the same Three.js runtime.
export const SKILL_ORIGIN = new Vector3();
