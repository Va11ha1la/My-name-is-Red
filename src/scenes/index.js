import arena from "./arena.js";
import belfry from "./belfry.js";
import torii from "./torii.js";
import bridge from "./bridge.js";
import garden from "./garden.js";
import snowfield from "./snowfield.js";
import altar from "./altar.js";
import bones from "./bones.js";
import expanse from "./expanse.js";
import highway from "./highway.js";

/**
 * 场景注册表。
 *
 * 每个场景是一份纯数据 spec，装配器在 src/stage.js。
 * 校验脚本（scripts/validate-stages.mjs）和标定脚本（measure-props.mjs）
 * 都 import 这一份 —— 判据和摆放代码必须同源，否则校验通过而画面错位，
 * 判据本身就在说谎。
 */
export const SCENES = [arena, belfry, torii, bridge, garden, snowfield, altar, bones];

// highway 是独立驾驶场，不进入肉鸽抽取池，但允许 ?scene=highway 精确访问。
/* expanse（断城长台）和 highway 都**不进 SCENES**，理由相同：不是杂鱼区。
   R48 的开阔场放一波杂兵会变成"满地图找人"，那正是它为 Boss 战优化掉的东西。 */
export const SCENE_BY_ID = Object.fromEntries(
  [...SCENES, expanse, highway].map((s) => [s.id, s])
);

export const DEFAULT_SCENE = "arena";

/** URL 里 ?scene=xxx 指定，非法就回退到默认。 */
export function resolveSceneId(raw) {
  return raw && SCENE_BY_ID[raw] ? raw : DEFAULT_SCENE;
}

/** 上一个 / 下一个场景，两头循环。绑在 , 和 . 上（也就是 < 和 >）。 */
export function nextSceneId(current) {
  const index = SCENES.findIndex((s) => s.id === current);
  return SCENES[(index + 1) % SCENES.length].id;
}

export function prevSceneId(current) {
  const index = SCENES.findIndex((s) => s.id === current);
  return SCENES[(index - 1 + SCENES.length) % SCENES.length].id;
}
