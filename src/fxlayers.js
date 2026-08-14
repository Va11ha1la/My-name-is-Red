/**
 * 金色只属于刀光与技能特效，不能靠全屏颜色识别。
 *
 * 普通世界和红色特效在 layer 0，继续经过 NPR；明确标记 overlay 的金色特效
 * 放在 layer 7，由 NprRenderer 在水墨画面完成后单独叠加。这样米色地面、石材
 * 或角色装甲再接近黄色，也永远不会进入金色通道。
 */
export const GOLD_FX_LAYER = 7;

export function setFxLayer(object, style = null) {
  if (!object) return object;
  const layer = style?.overlay ? GOLD_FX_LAYER : 0;
  object.traverse?.((node) => node.layers.set(layer));
  if (!object.traverse) object.layers.set(layer);
  return object;
}
