import { PALETTE } from "../stage.js";

/**
 * 场景四 · 枯山水石庭
 * 概念图：游戏参考/场景概念图/场景4-枯山水石庭.png
 *
 * 拆件成本最低的一个：巨石是最理想的图生 3D 目标（实心、棱角、无悬空）。
 *
 * 两个和别的场景不一样的地方：
 *
 * 1. **枯枝复用 tree.glb，只把颜色换成朱红。** 这是跨场景复用的第一个
 *    颜色变体 —— measure-props.mjs 按「文件 + 归一化参数」去重，
 *    所以同一个 glb 在两个场景里用不同颜色不会被算成两份顶点。
 *
 * 2. **巨石用 PALETTE.DARK，不是真黑。** 概念图里它们是纯黑的，
 *    但 scene.background 也是 0x0a0a0a —— 真黑件会被 npr.js 量化到
 *    最暗档，和背景糊成一片，剪影直接消失。中灰才读得出来。
 */

const HX = 14;
const HZ = 13;

/* 巨石位置单独提出来：耙纹是绕着石头画的，两处必须同源，
   否则挪了石头而忘了挪波纹，砂地上会留下一圈没有石头的空涟漪。 */
/* size 是**高度**，但实测巨石比高更宽（X 0.9980 / Y 0.6895 / Z 0.8066），
   归一化后 unit.x = 1.4476 —— 也就是占地是高度的 1.45 倍。
   第一版按「概念图里看着的大小」写了 3.4，实际会摊开成 4.9m 宽的一坨。 */
const STONES = [
  { x: -6.5, z: 2.5, size: 2.6, yaw: 0.5 },
  { x: -2.0, z: -3.5, size: 1.9, yaw: 2.1 },
  { x: 3.5, z: -6.0, size: 1.6, yaw: 1.2 },
  { x: 8.5, z: 4.0, size: 2.3, yaw: 2.8 },
  { x: -9.2, z: -2.0, size: 2.1, yaw: 0.9 },
];

export default {
  id: "garden",
  name: "枯山水石庭",
  role: "cover",

  /* bearing 90/270 不能用 —— 两条长边被 x = ±12.4 的土墙整段占了。
     330/30 落在 +Z 边（x ≈ ∓6.7），180 落在 −Z 边中点。 */
  exits: [{ bearing: 330 }, { bearing: 30 }, { bearing: 180 }],

  ground: {
    kind: "rect",
    halfX: HX,
    halfZ: HZ,
    thickness: 0.8,
    color: 0xe4e0d7,          // 白砂，比石材更白
    margin: 0.9,
    decor: {
      kind: "sandRings",
      rings: 5,
      spacing: 0.46,
      opacity: 0.42,
      centers: STONES.map((s) => ({ x: s.x, z: s.z, r: s.size * 0.55 })),
    },
  },

  props: {
    boulder: { file: "boulder.glb", basis: "height", color: PALETTE.DARK },
    lowwall: { file: "lowwall.glb", basis: "width", color: PALETTE.STONE },
    /* 手水钵按 width 标定：实测 X 0.9980 / Y 0.5098 / Z 0.9980，
       是个浅而宽的盆。按 height 标定的话 1.7m 高会摊成 3.3m 宽的大缸。 */
    basin: { file: "basin.glb", basis: "width", color: PALETTE.STONE },
    branch: { file: "tree.glb", basis: "height", color: PALETTE.RED },
  },

  instances: [
    ...STONES.map((s) => ({ prop: "boulder", ...s, shrink: 0.85 })),

    /* 两段土墙贴着左右长边。size 是长度（basis: width），yaw≈π/2 顺着边躺 */
    { prop: "lowwall", x: -12.4, z: -1.5, size: 8.5, yaw: 1.5708, collider: "box" },
    { prop: "lowwall", x: 12.4, z: -0.5, size: 7.5, yaw: 1.5708, collider: "box" },

    /* 石制手水钵，右后角 */
    { prop: "basin", x: 11.5, z: -9.5, size: 1.6, yaw: 0.7 },

    /* 三根朱红枯枝，插在砂地上。
       枯枝占地是高度的 0.86 倍 —— size 7.8 就是 6.7m 宽，三根按概念图里
       看着的间距（约 5m）摆会互相插模（校验实测最严重 2.26m）。
       所以既缩小又拉开：x 间距 8~9m，z 收到 −8.5 以内不出场地。 */
    /* 枯枝的摆幅要比破旗还小：树是木的，肉眼对「树该有多硬」有很强的预期，
       晃大一点立刻读成橡胶。0.02 rad 在 6m 高处约 12cm。 */
    { prop: "branch", x: -8.5, z: -7.5, size: 5.5, yaw: 0.4, tilt: 0.1, sway: { amp: 0.02, speed: 0.8 } },
    { prop: "branch", x: 0.5, z: -8.5, size: 6.2, yaw: 2.3, tilt: -0.08, sway: { amp: 0.018, speed: 0.95 } },
    { prop: "branch", x: 8.0, z: -7.0, size: 5.0, yaw: 1.4, tilt: 0.14, sway: { amp: 0.022, speed: 0.7 } },
  ],
};
