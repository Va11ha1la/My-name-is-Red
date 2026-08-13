import { PALETTE } from "../stage.js";

/**
 * 场景三 · 悬空断桥
 * 概念图：游戏参考/场景概念图/场景3-悬空断桥.png
 *
 * 唯一的长条战场：52m × 11m 的桥面悬在纯黑虚空里，前后两侧直接是深渊。
 * 玩法形状和其他场景完全不同 —— 走位被压成一条走廊，Boss 只能正面来。
 *
 * 地面用 rect 而不是 disc，所以边界钳制是矩形的（stage.js 里按 ground.kind 分派）。
 * 不加 ground.wall：桥就该悬在虚空里，加一圈筒壁等于把深渊填了。
 *
 * 朱红铁链是纯装饰：从虚空垂下来、末端断开、不接触桥面，overhead 跳过碰撞
 * 但保留投影 —— 影子落在桥面上才说明它真的悬在头顶。
 */

const HX = 26;
const HZ = 5.5;

export default {
  id: "bridge",
  name: "悬空断桥",
  role: "corridor",

  /* **只有两扇门，就在桥的两头。** 一条 52m 的走廊本来就只有两个方向，
     硬塞第三扇门只能塞在长边上 —— 那等于开在悬崖上。
     场地形状决定出口数，这是这套数据驱动最省事的地方。 */
  exits: [{ bearing: 90 }, { bearing: 270 }],

  ground: {
    kind: "rect",
    halfX: HX,
    halfZ: HZ,
    thickness: 1.4,
    color: 0xdad5cc,
    margin: 0.9,
    decor: {
      kind: "tiles",
      step: 3.0,
      opacity: 0.45,
      mainCracks: [
        { angle: 1.35, width: 0.05, length: 9, from: { x: -6.0, z: -3.5 } },
        { angle: 1.85, width: 0.045, length: 8, from: { x: 9.0, z: 2.5 } },
      ],
    },
  },

  props: {
    bridgetower: { file: "bridgetower.glb", basis: "height", color: PALETTE.STONE },
    /* 石栏必须按 width 标定。实测 X 0.1582 / Y 0.3926 / Z 0.9980 ——
       它是「低而长」的件，按 height 标定会把 1 米的目标放成 2.5 米长、
       size 3.6 直接变成 3.6m 高 × 9.2m 长的巨物。
       measure-props.mjs 的「最长轴不是 Y」警告就是为这种情况留的。 */
    balustrade: { file: "balustrade.glb", basis: "width", color: PALETTE.STONE },
    lamppost: { file: "lamppost.glb", basis: "height", color: PALETTE.RED },
    chain: { file: "chain.glb", basis: "height", color: PALETTE.RED },
  },

  instances: [
    /* 四座断裂桥塔贴着两条长边站，高低交错。
       正面扇区（±55°）必须空：靠近原点又在 +Z 一侧的位置全部不能用。 */
    // z 收到 ±3.6：桥面只有 11m 宽，7.5m 高的塔占地 2.25m，
    // 贴到 ±4.1 时转过 yaw 之后角点就伸出桥沿了（校验实测 −5.27 / −5.49）。
    { prop: "bridgetower", x: -16.0, z: -3.5, size: 7.5, yaw: 0.2 },
    { prop: "bridgetower", x: -7.5, z: 3.7, size: 6.2, yaw: 1.4 },
    { prop: "bridgetower", x: 8.5, z: -3.6, size: 6.8, yaw: 0.7 },
    { prop: "bridgetower", x: 17.5, z: 3.8, size: 5.6, yaw: 2.5 },

    /* 三段石栏残段，矮件，贴边放。桥没有完整护栏，只剩这几截。
       size 是**长度**（basis: width），高度约为长度的 0.39 倍。
       yaw ≈ π/2 让它顺着长边躺，不是横在路上。 */
    { prop: "balustrade", x: -11.5, z: 4.4, size: 4.4, yaw: 1.55, collider: "box" },
    { prop: "balustrade", x: 3.5, z: -4.5, size: 3.8, yaw: 1.62, collider: "box" },
    { prop: "balustrade", x: 13.5, z: -4.4, size: 5.0, yaw: 1.48, collider: "box" },

    /* 两根朱红灯柱，摆在桥的两端 */
    { prop: "lamppost", x: -20.5, z: 3.6, size: 5.0, yaw: 2.1 },
    { prop: "lamppost", x: 21.0, z: -3.7, size: 4.6, yaw: 0.6 },

    /* 三条朱红铁链从虚空垂下，末端断开悬在空中，不接触桥面。
       lift 是链条**下端**的高度 —— 都在角色（1.8m）头顶之上。 */
    /* sway kind:"lash" —— 两个频率相乘的不规则抽甩，不是钟摆式的规则往复。
       悬在虚空里的断链本来就该被气流带着晃；三条链的相位由 stage.js
       按下标自动错开，同频摆动比不摆还假。 */
    { prop: "chain", x: -9.0, z: 0.5, size: 9.0, lift: 6.5, yaw: 0.3, overhead: true, sway: { kind: "lash", amp: 0.07, speed: 0.9 } },
    { prop: "chain", x: 2.0, z: 2.0, size: 11.0, lift: 5.8, yaw: 1.1, overhead: true, sway: { kind: "lash", amp: 0.06, speed: 1.15 } },
    { prop: "chain", x: 12.5, z: -1.5, size: 8.0, lift: 7.4, yaw: 2.2, overhead: true, sway: { kind: "lash", amp: 0.08, speed: 0.75 } },
  ],
};
