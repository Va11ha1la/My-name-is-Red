import { PALETTE } from "../stage.js";

/**
 * 场景七 · 下沉环形阶梯祭坛
 * 概念图：游戏参考/场景概念图/场景7-下沉环形阶梯祭坛.png
 *
 * 唯一有高度差的场景，也是这一批里最贵的一个 —— 它需要引擎支持地面高度：
 * `character.js` 把「空中抬升」和「地面高度」拆成两个绝对值相加，
 * `stage.js` 的 steppedDisc 提供 heightAt(x,z)，`main.js` 每帧把结果喂回角色。
 * 其余七个场景的 heightAt 恒返回 0，所以这套东西对它们完全无副作用。
 *
 * ── steps 为什么全是非负数 ──
 * 直觉写法是「中心 0、外圈 −1.8」（往下沉），但 stage.js 建每层圆柱时
 * 高度是 thickness + step.height，负值会算出负高度的几何体。
 * 改成「外圈最高、中心为 0」，同样是下沉的观感，但所有数都 ≥ 0。
 *
 * 祭坛石是唯一允许出现在战斗区正中的东西 —— 它是 shape: "inlay"，
 * 完全贴平地面、不做碰撞，不会挡走位。
 */

const R = 16;

export default {
  id: "altar",
  name: "下沉阶梯祭坛",
  /* grand：每 5 层来一次的大场（run.js 里写死指向这一间）。
     它是八个场景里唯一有高低差的，也是唯一有中心仪式石板的 ——
     真正的 BOSS 房以后就长在这里。 */
  role: "grand",

  /* 拱门占 80/125/180/235/280，且它们就站在 radius 14.2 —— 和门的锚点
     （16 − 1.0 − 0.6 = 14.4）几乎同一圈，所以方位必须挑在拱门之间的空档：
     310 距 280 有 30°（≈7.5m），45 距 80 有 35°（≈8.8m）。 */
  exits: [{ bearing: 310 }, { bearing: 0 }, { bearing: 45 }],

  ground: {
    kind: "steppedDisc",
    radius: R,
    thickness: 1.2,
    color: 0xdad5cc,
    margin: 1.0,
    // 由外到内：外圈最高，中心最低（=0），走进去就是往下走三级
    steps: [
      { radius: 16.0, height: 1.8 },
      { radius: 12.5, height: 0.9 },
      { radius: 9.0, height: 0.0 },
    ],
    decor: {
      kind: "radial",
      seed: 0xa17a2,
      count: 22,
      focus: { x: 0, z: 0 },
      mainCracks: [{ angle: 2.05, width: 0.045, length: 7.5, from: { x: 2.0, z: -2.5 } }],
    },
  },

  props: {
    arch: { file: "arch.glb", basis: "height", color: PALETTE.STONE },
    brazier: { file: "brazier.glb", basis: "height", color: PALETTE.RED },
    rubble: { file: "rubble.glb", basis: "width", color: PALETTE.STONE },
  },

  instances: [
    /* 五座破损白石拱门立在最外一级上。collider posts —— 玩家能从拱下穿过，
       用盒子挡门是这条管线上最容易犯的错。 */
    { prop: "arch", bearing: 80, radius: 14.2, size: 7.0, orient: "tangent", collider: "posts" },
    { prop: "arch", bearing: 125, radius: 14.2, size: 6.2, orient: "tangent", collider: "posts" },
    { prop: "arch", bearing: 180, radius: 14.2, size: 7.6, orient: "tangent", collider: "posts" },
    { prop: "arch", bearing: 235, radius: 14.2, size: 6.6, orient: "tangent", collider: "posts" },
    { prop: "arch", bearing: 280, radius: 14.2, size: 7.2, orient: "tangent", collider: "posts" },

    /* 两座朱红火盆架，摆在拱门之间的外圈上 */
    { prop: "brazier", bearing: 152, radius: 12.6, size: 3.6, yaw: 0.4 },
    { prop: "brazier", bearing: 208, radius: 12.6, size: 3.6, yaw: 2.2 },

    /* 三处白石碎块堆散在阶梯上 */
    { prop: "rubble", bearing: 105, radius: 10.6, size: 2.8, yaw: 1.1, shrink: 0.72 },
    { prop: "rubble", bearing: 191, radius: 9.4, size: 3.2, yaw: 2.6, shrink: 0.72 },
    { prop: "rubble", bearing: 262, radius: 11.0, size: 2.4, yaw: 0.6, shrink: 0.72 },

    /* 中心的朱红祭坛石。贴地嵌入面，不做碰撞，所以允许在战斗区正中 */
    { shape: "inlay", x: 0, z: 0, size: 3.2, color: PALETTE.RED },
  ],
};
