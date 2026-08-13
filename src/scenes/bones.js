import { PALETTE } from "../stage.js";

/**
 * 场景八 · 巨兽骸骨战场
 * 概念图：游戏参考/场景概念图/场景8-巨兽骸骨战场.png
 *
 * 剪影最有辨识度的一个：两列巨大肋骨从盐滩里插出来、向中间弯，
 * **拱成了天然的场地边界** —— 这正好补上开阔场地缺边界的毛病，
 * 不用像雪原那样全靠一圈看不见的墙。
 *
 * 白骨用 PALETTE.BONE（比石材更白），在纯黑背景前读得最干净 ——
 * 这也是选它当收尾场景的理由：其他场景都在跟「暗件贴暗背景」较劲，
 * 这个场景的母题天生就是白的。
 *
 * ground.wall 仍然保留：概念图里地平线是一条硬直线（上黑下白），
 * 越肩镜头一转就露馅，一圈暗筒壁把它藏掉。
 */

const R = 20;

export default {
  id: "bones",
  name: "巨兽骸骨战场",
  role: "open",

  /* 肋骨占 60~108 和 252~300 两簇（虽然是 overhead 件，门开在骨头正下方
     读起来也是一团乱）。0 在两簇之间的前方空档，150/210 夹着后方的头骨。 */
  exits: [{ bearing: 0 }, { bearing: 150 }, { bearing: 210 }],

  ground: {
    kind: "plain",
    radius: R,
    color: 0xe4e0d7,
    /* margin 3.5 而不是 1.2：肋骨立在 17.5m 处，把可走半径压到约 16m
       才能保证玩家走不到骨头根部（它们是 overhead 件，没有碰撞体）。 */
    margin: 3.5,
    wall: { radius: 27, height: 24, color: 0x111111 },
    decor: {
      kind: "scatter",
      seed: 0xb04e,
      count: 26,
      span: R * 0.9,
      opacity: 0.4,
    },
  },

  props: {
    rib: { file: "rib.glb", basis: "height", color: PALETTE.BONE },
    skull: { file: "skull.glb", basis: "height", color: PALETTE.BONE },
    banner: { file: "banner.glb", basis: "height", color: PALETTE.RED },
    shard: { file: "rubble.glb", basis: "width", color: PALETTE.BONE },
  },

  instances: [
    /* 左右各三根肋骨，向场心倾，拱在头顶之上。
       **tilt 全部取负**：orient tangent 下局部 −X 指向场外，rotation.z 为正会把
       顶端往外掀。第一版一列正一列负，结果一边朝内拱、一边朝外倒。
       两列都要朝内，符号就都得是负的。

       **左右两列而不是绕后半圈铺一圈。** 第一版六根全在 bearing 92~268，
       从默认镜头看过去全挤在同一侧，看着像「只有单边肋骨」。
       概念图是左右夹道，所以分成 60~108 和 252~300 两簇，前后都留空。

       **overhead: true 是必须的，而且不只是为了省碰撞体。**
       肋骨是 C 形弧，它的包围盒接近正方（实测 X 0.9980 / Y 0.9512 / Z 0.9902）——
       弧本身很细，但它跨过的区域是方的。用 OBB 当占地会把六根肋骨算成
       六个 11m 见方的实心块，校验直接报出 16 项假插模。
       正确的处理不是放宽判据，而是承认语义：它们拱在玩家头顶，
       本来就不参与地面布局。骨头根部落在可走范围之外。 */
    { prop: "rib", bearing: 252, radius: 17.5, size: 11.0, orient: "tangent", tilt: -0.30, overhead: true },
    { prop: "rib", bearing: 276, radius: 17.5, size: 12.5, orient: "tangent", tilt: -0.26, overhead: true },
    { prop: "rib", bearing: 300, radius: 17.5, size: 10.0, orient: "tangent", tilt: -0.22, overhead: true },
    { prop: "rib", bearing: 60, radius: 17.5, size: 10.0, orient: "tangent", tilt: -0.22, overhead: true },
    { prop: "rib", bearing: 84, radius: 17.5, size: 12.5, orient: "tangent", tilt: -0.26, overhead: true },
    { prop: "rib", bearing: 108, radius: 17.5, size: 11.5, orient: "tangent", tilt: -0.30, overhead: true },

    /* 半埋的巨兽头骨，压在后方 */
    { prop: "skull", bearing: 180, radius: 10.5, size: 6.5, yaw: 0.1, sink: 1.2 },

    /* 两片朱红布幔挂在肋骨上。overhead：挂在半空、不做碰撞，但保留投影 */
    // 布幔比钟和铁链轻，摆幅可以大一点、频率快一点
    { prop: "banner", bearing: 246, radius: 13.5, size: 5.0, orient: "tangent", lift: 4.2, overhead: true, sway: { amp: 0.09, speed: 1.25 } },
    { prop: "banner", bearing: 114, radius: 13.5, size: 4.6, orient: "tangent", lift: 4.6, overhead: true, sway: { amp: 0.11, speed: 1.05 } },

    /* 两处碎骨堆，复用碎石堆资产改骨白 */
    { prop: "shard", bearing: 248, radius: 7.5, size: 3.2, yaw: 0.9, shrink: 0.72 },
    { prop: "shard", bearing: 106, radius: 8.0, size: 2.8, yaw: 2.5, shrink: 0.72 },
  ],
};
