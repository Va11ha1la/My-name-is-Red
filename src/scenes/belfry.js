import { PALETTE } from "../stage.js";

/**
 * 场景六 · 钟楼齿轮平台
 * 概念图：游戏参考/场景概念图/场景6-钟楼齿轮平台.png
 *
 * 复用场景一的圆盘地面和放射裂缝 —— 这是选它当第二个场景的理由：
 * 地面和标定路径都是现成的，只有三个新资产（齿轮、铆钉梁柱、钟）。
 *
 * 朱红铜钟悬在半空，是全场唯一的重音。它 overhead：不做碰撞（玩家从下面
 * 走过），但**保留投影** —— 那道影子是它「真的悬在场上」的唯一证据，
 * 关掉就变成一张贴在空气里的画。
 */

const R = 14;
const RIM = 12.4;

export default {
  id: "belfry",
  name: "钟楼齿轮平台",
  role: "standard",

  /* 梁柱占 85/125/165/230/280，280→85 之间（穿过 0）是整段空的。 */
  exits: [{ bearing: 310 }, { bearing: 0 }, { bearing: 45 }],

  ground: {
    kind: "disc",
    radius: R,
    thickness: 1.2,
    color: 0xdad5cc,
    margin: 0.9,
    decor: {
      kind: "radial",
      seed: 0x8e11,
      count: 30,
      focus: { x: 0, z: 0 },     // 概念图里放射线正对圆心
      // 起点故意从圆心挪开：第一版从圆心裂出去，两道缝在战斗区正中交叉，
      // 实拍读成一个压住画面的黑叉。宽度也再收一档。
      mainCracks: [
        { angle: 1.15, width: 0.05, length: R * 0.75, from: { x: -3.2, z: -2.4 } },
        { angle: 3.55, width: 0.04, length: R * 0.65, from: { x: 3.6, z: -1.8 } },
      ],
    },
  },

  props: {
    rivetpost: { file: "rivetpost.glb", basis: "height", color: PALETTE.STONE },
    gear: { file: "gear.glb", basis: "height", color: PALETTE.STONE },
    bell: { file: "bell.glb", basis: "height", color: PALETTE.RED },
    rubble: { file: "rubble.glb", basis: "width", color: PALETTE.STONE },
  },

  instances: [
    /* 五根断裂梁柱贴着外缘。正面扇区（bearing ±55°）空着当战斗面 */
    { prop: "rivetpost", bearing: 85, radius: RIM, size: 6.8, yaw: 0.4 },
    { prop: "rivetpost", bearing: 125, radius: RIM, size: 5.0, yaw: 1.6 },
    { prop: "rivetpost", bearing: 165, radius: RIM, size: 5.6, yaw: 2.2 },
    { prop: "rivetpost", bearing: 230, radius: RIM, size: 6.2, yaw: 0.9 },
    { prop: "rivetpost", bearing: 280, radius: RIM, size: 7.2, yaw: 2.6 },

    /* 两个巨大齿轮半嵌在平台外，纯背景件。
       orient tangent：齿轮是薄盘，要让盘面正对玩家而不是侧着。
       sink 让它看起来是从地里插出来的。 */
    { prop: "gear", bearing: 202, radius: 17.5, size: 13, orient: "tangent", sink: 2.6, backdrop: true, collider: "none" },
    { prop: "gear", bearing: 148, radius: 16.5, size: 9.5, orient: "tangent", sink: 2.0, backdrop: true, collider: "none" },

    /* 悬吊的朱红大钟。lift 抬到 9m —— 角色高 1.8m，钟底离头顶还有一截，
       从下面走过去不会穿模。overhead 跳过碰撞但保留投影。
       概念图里它被一根断链吊着；链条资产（scene3 的 chain）做好之后接上来。 */
    // lift 是钟**底**的高度。第一版 9.0 在越肩镜头里整个跑出画面外，
    // 只剩地上一团影子；6.2 既压不到 1.8m 高的角色，也还在取景框里。
    // sway：悬着的钟静止不动最出戏 —— 它明显该受重力，一动不动等于告诉玩家
    // 「这是贴在空气里的画」。摆幅 0.05 rad（约 3°）是「有重量的大钟」的量级，
    // 再大就像纸糊的了。
    { prop: "bell", bearing: 172, radius: 5.4, size: 5.2, lift: 6.2, yaw: 0.5, tilt: 0.16, overhead: true, sway: { amp: 0.05, speed: 0.85 } },

    /* 断裂的梁与齿轮碎片，复用碎石堆 */
    { prop: "rubble", bearing: 243, radius: 9.0, size: 3.2, yaw: 0.8, shrink: 0.72 },
    { prop: "rubble", bearing: 108, radius: 9.6, size: 2.8, yaw: 2.4, shrink: 0.72 },

    /* 概念图中央那个黑洞。做成真洞要改碰撞和边界逻辑，代价远大于收益 ——
       贴地的深色圆面在五级量化下读出来是一样的。
       第一版放在 radius 4.6，实拍时它就在角色背后、几乎占满战斗区，
       像个要掉下去的坑。推到 8.5 并收小。 */
    { shape: "inlay", bearing: 186, radius: 8.5, size: 3.0, color: 0x0f0f0f },
  ],
};
