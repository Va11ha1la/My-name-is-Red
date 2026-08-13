import { PALETTE } from "../stage.js";

/**
 * 场景二 · 鸟居废墟
 * 概念图：游戏参考/场景概念图/场景2-鸟居废墟-暗底.png
 *
 * 第一个方形场地。用直角坐标摆件 —— 概念图里鸟居是**排成一列**的，
 * 极坐标写不出「沿着一条直线依次后退」这种关系。
 *
 * 鸟居是这条管线上第一个**门框类**碰撞体：玩家能从两柱之间穿过去，
 * 所以碰撞必须是两根柱子（collider: "posts"）而不是一个盒。
 * 拿盒子挡门是最容易犯的错，表现是「明明看见门开着却撞上空气」。
 *
 * 概念图里的「黑色枯树」在引擎里用 PALETTE.DARK（中灰）而不是真黑：
 * scene.background 是 0x0a0a0a，纯黑件会被量化到最暗档、和背景糊在一起。
 */

const HX = 15;
const HZ = 13;

export default {
  id: "torii",
  name: "鸟居废墟",
  role: "cover",

  /* 三面开门，避开 x ≈ −10.5 那一列鸟居（bearing 270 会正撞上去）。
     方形场地的锚点是从原点打射线求交，所以 bearing 90 落在 +X 长边中点。 */
  exits: [{ bearing: 0 }, { bearing: 90 }, { bearing: 180 }],

  ground: {
    kind: "rect",
    halfX: HX,
    halfZ: HZ,
    thickness: 1.0,
    color: 0xdad5cc,
    margin: 0.9,
    decor: {
      kind: "tiles",
      step: 2.4,
      opacity: 0.5,
      mainCracks: [
        { angle: 0.5, width: 0.05, length: 12, from: { x: -1.5, z: 4.5 } },
        { angle: 2.3, width: 0.04, length: 9, from: { x: 4.0, z: -2.0 } },
      ],
    },
  },

  props: {
    torii: { file: "torii.glb", basis: "height", color: PALETTE.RED },
    lantern: { file: "lantern.glb", basis: "height", color: PALETTE.STONE },
    bell: { file: "bell.glb", basis: "height", color: PALETTE.STONE },
    tree: { file: "tree.glb", basis: "height", color: PALETTE.DARK },
  },

  instances: [
    /* 四座朱红鸟居排成一列往里退，由近到远递减。
       yaw ≈ π/2 是实测定的，不是猜的：鸟居的门洞朝**局部 ±X** 开
       （实测 X 0.2520 薄 / Z 0.9590 宽），要让玩家沿 Z 走着穿过去，
       必须先把它转 90°。yaw 0 的话门洞是朝侧面开的，这一列就走不通。 */
    { prop: "torii", x: -10.0, z: 6.5, size: 7.4, yaw: 1.61, collider: "posts" },
    { prop: "torii", x: -10.6, z: 1.5, size: 6.4, yaw: 1.51, collider: "posts" },
    { prop: "torii", x: -11.1, z: -3.5, size: 5.4, yaw: 1.66, collider: "posts" },
    { prop: "torii", x: -11.5, z: -8.0, size: 4.5, yaw: 1.54, collider: "posts" },

    /* 五个石灯笼散布，其中一个倒了。高度到人胸口（角色 1.8m）。
       第一版有两个落在正面 ±55° 扇区里（偏离正面 32° 和 37°），
       会挡住战斗面 —— 校验报出来后往两侧挪开。 */
    { prop: "lantern", x: -6.0, z: 2.0, size: 2.0, yaw: 0.6 },
    { prop: "lantern", x: -1.0, z: -6.5, size: 1.8, yaw: 2.2 },
    { prop: "lantern", x: 4.6, z: -7.6, size: 2.1, yaw: 1.1 },
    { prop: "lantern", x: 9.6, z: 2.4, size: 1.7, yaw: 0.3 },
    { prop: "lantern", x: 9.5, z: 6.0, size: 1.9, yaw: 1.7, lay: true },

    /* 砸落的大钟，半埋在石板里。
       **不要用 lay** —— 第一版把它放平躺着，钟口正对镜头，于是玩家看到的是
       钟腔内部：一个没有受光的黑洞，读起来像一颗黑球而不是一口钟。
       改成钟口朝下、微微歪斜、埋进地面，剪影才是「钟砸下来」。 */
    { prop: "bell", x: 8.6, z: -3.0, size: 4.6, yaw: 2.5, tilt: 0.34, sink: 1.15 },

    /* 两棵枯树。放在方庭里而不是外面 —— 它们能挡镜头和挡路，
       是这个场景唯一的高大掩体，扔到场外就白做了。
       z 不能再往里推：树占地 5.3×6.0m，转过 yaw 之后沿 Z 的伸展是 4.0m，
       z = −8.0 时最远角点到 −12.0，刚好卡在 halfZ 12.7 − 余量之内。 */
    { prop: "tree", x: -4.6, z: -8.4, size: 7.0, yaw: 0.8 },
    { prop: "tree", x: 11.2, z: -9.4, size: 6.2, yaw: 2.9 },

    /* 纸白满月。不建模，一个正对相机的扁圆就够 —— 它只贡献剪影。 */
    { shape: "disc", x: -3.0, z: -46.0, size: 26, height: 15, color: PALETTE.BONE, backdrop: true, collider: "none" },
  ],
};
