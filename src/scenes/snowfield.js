import { PALETTE } from "../stage.js";

/**
 * 场景五 · 雪原碑林与红日
 * 概念图：游戏参考/场景概念图/场景5-雪原碑林与红日.png
 *
 * 第一个 plain 地面：开阔雪原，没有台面边缘。
 *
 * 开阔场地有两个概念图看不出来的问题，都靠 ground.wall 一起解决：
 *   1. 没有天然边界，玩家可以一直往外走
 *   2. **地平线是一条硬直线**（上黑下白），镜头一转就露馅
 * 一圈暗色筒壁把地平线藏掉，同时给玩家一个视觉边界。
 *
 * 巨大红日不建模 —— 一个正对相机的扁圆就够，它只贡献剪影。
 * 这是这批场景里最省的英雄元素。
 */

const R = 22;

export default {
  id: "snowfield",
  name: "雪原碑林",
  role: "open",

  /* 碑占 72~288，288→72 之间（穿过 0）整段空着，正好摆三扇门。 */
  exits: [{ bearing: 320 }, { bearing: 0 }, { bearing: 40 }],

  ground: {
    kind: "plain",
    radius: R,
    color: 0xe8e5dd,           // 雪，比石材更白
    margin: 1.2,
    wall: { radius: 30, height: 26, color: 0x111111 },
    decor: {
      kind: "scatter",
      seed: 0x5008,
      count: 22,
      span: R * 0.95,
      opacity: 0.38,
    },
  },

  props: {
    // 概念图里碑是纯黑的，引擎里必须用中灰：真黑会和 0x0a0a0a 的背景糊成一片
    stele: { file: "stele.glb", basis: "height", color: PALETTE.DARK },
    flag: { file: "flag.glb", basis: "height", color: PALETTE.RED },
    rock: { file: "rubble.glb", basis: "width", color: PALETTE.DARK },
  },

  instances: [
    /* 八块石碑，高低歪斜。正面 ±55° 扇区留空 */
    { prop: "stele", bearing: 72, radius: 11.0, size: 5.4, yaw: 0.3, tilt: 0.05 },
    { prop: "stele", bearing: 100, radius: 16.5, size: 4.2, yaw: 1.2, tilt: -0.07 },
    { prop: "stele", bearing: 130, radius: 9.5, size: 6.0, yaw: 2.4, tilt: 0.09 },
    { prop: "stele", bearing: 160, radius: 15.0, size: 3.6, yaw: 0.8 },
    { prop: "stele", bearing: 190, radius: 10.5, size: 5.0, yaw: 1.9, tilt: -0.05 },
    { prop: "stele", bearing: 220, radius: 17.0, size: 4.6, yaw: 2.8, tilt: 0.11 },
    { prop: "stele", bearing: 250, radius: 12.0, size: 5.8, yaw: 0.5 },
    { prop: "stele", bearing: 288, radius: 15.5, size: 4.0, yaw: 1.6, tilt: -0.09 },

    /* 三面朱红破旗插在碑林之间 */
    /* 破旗插在雪地里，摆动是**绕根部**的（件的底面对齐 y=0，绕自身原点转
       就是绕插入点转）—— 所以摆幅必须很小：0.035 rad 在 6m 高的旗顶端
       是约 20cm 的位移，读起来是风；再大旗杆就像橡皮了。 */
    { prop: "flag", bearing: 86, radius: 14.0, size: 6.2, yaw: 0.9, tilt: 0.12, sway: { amp: 0.035, speed: 1.1 } },
    { prop: "flag", bearing: 175, radius: 7.5, size: 5.4, yaw: 2.1, tilt: -0.15, sway: { amp: 0.03, speed: 1.35 } },
    { prop: "flag", bearing: 266, radius: 17.5, size: 5.8, yaw: 1.4, tilt: 0.08, sway: { amp: 0.04, speed: 0.95 } },

    /* 两堆黑碎岩，复用碎石堆资产改中灰 */
    { prop: "rock", bearing: 238, radius: 7.0, size: 3.4, yaw: 0.7, shrink: 0.72 },
    { prop: "rock", bearing: 112, radius: 6.6, size: 3.0, yaw: 2.3, shrink: 0.72 },

    /* 巨大朱红圆日，压在地平线上。radius 要够远：它在筒壁之外，
       否则会被 ground.wall 挡住。 */
    /* 放在远端黑色边界墙内侧：越过半径 30 的墙会被深度遮住，只剩墙顶以上
       的一道红色月牙。这里仍在所有碑石之后，但能完整还原概念图里的红日。 */
    { shape: "disc", bearing: 180, radius: 17, size: 24, height: 12, color: PALETTE.RED, backdrop: true, collider: "none" },
  ],
};
