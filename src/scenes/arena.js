import { PALETTE } from "../stage.js";

/**
 * 场景一 · 圆形竞技场
 * 概念图：游戏参考/场景概念图/场景1-圆形竞技场.png
 *
 * 这是第一个跑通的场景，其余场景的写法都照它。
 * 布局角度和半径是人眼从概念图上读的，尺寸来自实测包围盒 ——
 * 两者不保证兼容，必须过 scripts/validate-arena.mjs。
 */

const R = 14;
const RIM = 12.5;   // 柱子站的圈，略收在台面内

export default {
  id: "arena",
  name: "圆形竞技场",
  role: "standard",

  /* 出口方位。三扇门全在正面扇区 —— 那不是偷懒，是因为柱子本来就故意
     绕着后半圈站（战斗面留空），正面正好是唯一的空档。
     已占用：柱 88/110/140/170/205/240/285、倒柱 60（切向，跨 45~75）、
     断墙 150/100/215、碎石 250/185/78。 */
  exits: [{ bearing: 300 }, { bearing: 340 }, { bearing: 20 }],

  ground: {
    kind: "disc",
    radius: R,
    thickness: 1.2,
    color: 0xdad5cc,
    margin: 0.9,
    decor: {
      kind: "radial",
      seed: 0x5eed,
      count: 26,
      focus: { x: 1.4, z: -0.8 },     // 概念图里的汇聚点略偏心
      mainCracks: [
        { angle: 0.35, width: 0.055, length: R * 0.85 },
        { angle: 2.55, width: 0.045, length: R * 0.85 },
      ],
    },
  },

  props: {
    column: { file: "column.glb", basis: "height", color: PALETTE.STONE },
    // squashZ 0.45：单图重建没有背视图，Tripo 把深度按对称补满了
    // （实测 Z 0.7949 vs X 0.9980，本该是块板），压回来才是板
    wall: { file: "wall.glb", basis: "height", squashZ: 0.45, color: PALETTE.STONE },
    rubble: { file: "rubble.glb", basis: "width", color: PALETTE.STONE },
    ring: { file: "ring.glb", basis: "height", color: PALETTE.RED },
  },

  instances: [
    /* 七根站立石柱。正面（bearing 0 附近）刻意不放 —— 那是战斗面 */
    { prop: "column", bearing: 88, radius: RIM, size: 7.0, yaw: 0.3 },
    { prop: "column", bearing: 110, radius: RIM, size: 4.6, yaw: 1.1 },
    { prop: "column", bearing: 140, radius: RIM, size: 5.5, yaw: 2.4 },
    { prop: "column", bearing: 170, radius: RIM, size: 3.8, yaw: 0.7 },
    { prop: "column", bearing: 205, radius: RIM, size: 5.0, yaw: 1.9 },
    { prop: "column", bearing: 240, radius: RIM, size: 6.2, yaw: 2.8 },
    { prop: "column", bearing: 285, radius: RIM, size: 7.4, yaw: 0.5 },

    /* 概念图右侧那根横躺的柱子，复用同一资产转 90°。
       yaw 2.618 = bearing 60 的切向。**不能让它指着圆心**：
       6.6m 长径向摆会伸出台面（实测 R+4.13 ≤ 13.7 ⇒ R ≤ 9.57），
       收到 9.5 又会把内端顶到场地中央挡出生点。切向摆两头都在台面上。 */
    { prop: "column", bearing: 60, radius: 11.5, size: 6.6, yaw: 2.618, lay: true },

    /* 三块断墙，宽面朝场心当掩体 */
    { prop: "wall", bearing: 150, radius: 9.4, size: 4.5, orient: "center", yaw: 0.2, tilt: 0.06, collider: "box" },
    { prop: "wall", bearing: 100, radius: 8.2, size: 3.2, orient: "center", yaw: -0.5, tilt: 0.24, collider: "box" },
    { prop: "wall", bearing: 215, radius: 9.2, size: 3.6, orient: "center", yaw: 0.35, tilt: -0.10, collider: "box" },

    /* 碎石堆。shrink 0.72：边缘是零散小块，按包围盒挡人会挡出一圈空气墙 */
    { prop: "rubble", bearing: 250, radius: 8.0, size: 4.0, yaw: 0.4, shrink: 0.72 },
    // 概念图里这堆在后方偏右，但那个扇区被 wall1/wall2/column2/column3 占满
    // （校验实测：塞进去无论怎么挪都插模）。挪到后方正中的空档，散布感一样成立。
    { prop: "rubble", bearing: 185, radius: 8.6, size: 3.4, yaw: 2.1, shrink: 0.72 },
    { prop: "rubble", bearing: 78, radius: 5.6, size: 2.6, yaw: 1.3, shrink: 0.72 },

    /* 朱红破碎圆环。纯背景件：不碰撞、不投影。
       radius 必须让环的近边躲开台面 —— 环的厚度沿径向张 ±5.57m（0.4286×26/2），
       22 − 5.57 = 16.4 > 台面 14，才不会有一段弧插进台面里。
       实测盘面在 YZ 平面（薄轴是 X），orient tangent 才面向玩家；
       Tripo 缩略图看着是正对镜头的，但预览相机朝向不可知 —— 以包围盒为准。 */
    {
      prop: "ring", bearing: 200, radius: 22, size: 26,
      orient: "tangent", pitch: -0.12, sink: 3.0,
      landmark: "exit-ring", portalDiameter: 18.2, planeAxis: "x",
      backdrop: true, collider: "none",
    },
  ],
};
