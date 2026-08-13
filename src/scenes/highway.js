/**
 * 摩托专用的循环公路。
 *
 * 它故意不进入 SCENES 的肉鸽房间池，只通过 ?scene=highway 或调试入口进入。
 * 几何由 highway.js 运行时生成和循环，不能交给普通 buildStage：普通场景有
 * 有限边界，而这条路只限制横向，纵向必须允许持续驾驶。
 */
export default {
  id: "highway",
  name: "炼狱机道",
  role: "ride",
  rideOnly: true,
  exits: [],
};
