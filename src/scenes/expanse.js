import { PALETTE } from "../stage.js";

/**
 * 场景九 · 断城长台（Boss 战专用的开阔场）
 *
 * ── 为什么要新开一张，而不是改现有八张 ──
 * 现有场地全是 R14~22 的圆台，那是**杂鱼区**的尺度：一波敌人围上来，
 * 玩家在小圈里转着打，场地小反而紧凑。
 *
 * 但 Boss 战要的是相反的东西。实测的问题（用户原话「第一地图太小导致
 * 几乎没什么运动空间」）：
 *   · arena 半径 14m，autopilot 的理想距离 5.76m
 *     → 两人被绑在一个直径 11m 的小圈里，占场地不到一半
 *   · 参考视频（游戏参考/1.mp4）里两人是**横穿整个场地**在打的，
 *     背景城市天际线一直在横移 —— 那个位移感正是「帅」的来源
 *
 * 所以这张是 **R48**，是 arena 的 3.4 倍、面积 12 倍。Boss 一次冲锋
 * 2.5m、玩家一次前冲斩 3m，在这里都只是「挪了一点」，两人可以真的
 * 从一头打到另一头。
 *
 * ── 三条视觉设计，全部来自参考视频 ──
 * 1. **背景是城市剪影，不是围墙。** 视频里镜头一横，整条天际线跟着移，
 *    这是速度感的唯一来源 —— 空旷的地平线横移时没有参照物，等于没动。
 *    所以外圈站一整圈高低错落的塔，间距刻意不均。
 * 2. **地面要有纵向纹理。** 视频里地面全是横向的裂纹和碎块，镜头贴地
 *    时它们向后飞。纯色地面在超广角下会读成一张纸。
 * 3. **中央空无一物。** 战斗区不放任何碰撞体 —— 这是和杂鱼区最大的
 *    区别：那边靠柱子做掩体，这边任何障碍都会打断冲锋和分镜。
 *    所有的量都推到 R30 以外，只当背景。
 */

/** 战斗区半径。玩家和 Boss 都被 clamp 在这里面。 */
const R = 48;
/** 背景塔所在的圈。必须在 clamp 之外，玩家走不到，纯背景。 */
const SKYLINE = 62;

/* 一整圈城市剪影。
   ── 间距和高度都**刻意不均** ──
   均匀分布的塔在横移时会读成一道栅栏（等间隔 = 频闪），
   而参考视频里的天际线是有疏有密、有高有低的。
   角度用质数步长错开，高度按一个不重复的序列给。 */
const TOWERS = [];
{
  /* 37° 步长绕圈：360/37 不是整数，所以转完一圈不会回到起点，
     29 座塔铺满整圈且没有两座重合。 */
  const heights = [26, 14, 38, 19, 31, 11, 44, 22, 17, 35, 13, 28, 41, 16, 24,
                   33, 12, 47, 20, 29, 15, 37, 23, 18, 42, 27, 10, 34, 21];
  for (let i = 0; i < heights.length; i += 1) {
    const bearing = (i * 37) % 360;
    /* 半径也抖一下：全在同一个圈上会读成一堵墙。
       ±7m 的抖动在 62m 的距离上足够拉开前后层次。 */
    const radius = SKYLINE + ((i * 13) % 15) - 7;
    TOWERS.push({
      prop: "tower",
      bearing,
      radius,
      size: heights[i],
      yaw: (i * 0.7) % Math.PI,
      backdrop: true,
      collider: "none",
    });
  }
}

export default {
  id: "expanse",
  name: "断城长台",
  role: "open",

  /* 出口在正后方。Boss 战打完才升起，位置不影响战斗。 */
  exits: [{ bearing: 180 }],

  ground: {
    kind: "plain",
    radius: R,
    /* ── 地面要**比石材更白**，和雪原同一档 ──
     * 第一版给 0xcfcac1（比 arena 的 0xdad5cc 还暗），实拍出来整片场地
     * 读成褐色泥地，和黑白红三色化的目标正好相反。
     * 原因是 npr.js 的五级量化：地面占画面一半以上，它落在哪一档决定了
     * 整张图的基调。0xe6e2da 稳定落在最亮档，Boss 的黑装甲才能压出剪影。 */
    color: 0xe6e2da,
    margin: 1.2,
    /* 外圈暗墙压住地平线。开阔场地没有天然边界，而且地平线会是一条
       硬直线，镜头一转就露馅（snowfield 那边记过这条）。
       这里的墙要比雪原**高得多** —— 背景塔有 47m，墙矮了会被塔"骑"在上面。 */
    wall: { radius: R + 6, height: 34, color: 0x0d0d0d },
    decor: {
      kind: "radial",
      seed: 0x7a11,
      count: 44,
      focus: { x: 0, z: 0 },
      /* 四条主裂缝，从场心往外爆开。
         这是超广角贴地机位下**唯一的速度参照** —— 地面上没有纹理的话，
         镜头横移时画面下半部分等于是静止的（见文件头第 2 条）。 */
      mainCracks: [
        { angle: 0.4, width: 0.09, length: R * 0.9, from: { x: -6, z: -4 } },
        { angle: 2.1, width: 0.07, length: R * 0.85, from: { x: 5, z: -7 } },
        { angle: 3.9, width: 0.08, length: R * 0.88, from: { x: 3, z: 6 } },
        { angle: 5.3, width: 0.06, length: R * 0.8, from: { x: -7, z: 5 } },
      ],
    },
  },

  props: {
    /* 背景塔复用断墙资产：它本来就是一块竖直的板，立起来放大就是楼。
       squashZ 沿用 arena 那边实测的 0.45（单图重建把深度补对称了）。 */
    tower: { file: "wall.glb", basis: "height", squashZ: 0.45, color: PALETTE.STONE },
    rubble: { file: "rubble.glb", basis: "width", color: PALETTE.STONE },
    column: { file: "column.glb", basis: "height", color: PALETTE.STONE },
  },

  instances: [
    ...TOWERS,

    /* ── 中距离的碎块：给横移一个中景层 ──
     * 只有远处的塔和脚下的地面，镜头横移时会缺一层 —— 远景移得慢、
     * 近景移得快，中间空着的话视差是断的。
     * 全部在 R32~R42，**战斗区（R30 以内）一件不放**。 */
    { prop: "rubble", bearing: 25, radius: 34, size: 6.5, yaw: 0.4, shrink: 0.72 },
    { prop: "rubble", bearing: 78, radius: 39, size: 5.2, yaw: 1.7, shrink: 0.72 },
    { prop: "rubble", bearing: 133, radius: 33, size: 7.8, yaw: 2.9, shrink: 0.72 },
    { prop: "rubble", bearing: 196, radius: 41, size: 5.8, yaw: 0.9, shrink: 0.72 },
    { prop: "rubble", bearing: 251, radius: 36, size: 6.9, yaw: 2.2, shrink: 0.72 },
    { prop: "rubble", bearing: 304, radius: 38, size: 5.5, yaw: 1.3, shrink: 0.72 },
    { prop: "rubble", bearing: 347, radius: 42, size: 7.2, yaw: 0.2, shrink: 0.72 },

    /* 几根倒下的巨柱，横躺着当中景。lay: true 让它平放 ——
       竖着的柱子在这个尺度下会读成又一排塔，而躺着的能强调「地面很远」。 */
    { prop: "column", bearing: 55, radius: 37, size: 14, yaw: 1.9, lay: true, collider: "none", backdrop: true },
    { prop: "column", bearing: 168, radius: 35, size: 11, yaw: 0.6, lay: true, collider: "none", backdrop: true },
    { prop: "column", bearing: 285, radius: 40, size: 16, yaw: 2.5, lay: true, collider: "none", backdrop: true },
  ],
};
