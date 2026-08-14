/**
 * 实体材质 —— 接光、投影、有暗面。
 *
 * ═════════════════════════���════════════════════════════════════════════
 * 这一版的差别：每种材料一套**独立的表面着色器**
 * ══════════════════════════════════════════════════════════════════════
 * 上一版有 6 种材料预设，但它们共用同一段片元代码，区别只是几个 uniform。
 * 结果石头、冰、骨、铁、炭、纸全是"褐色底 + 红裂缝"，只是深浅不同 ——
 * **参数能调出深浅，调不出质感**。
 *
 * 这一版每种材料调 `surfaces.js` 里自己的函数，每一项对应那种材料
 * 真实的物理：冰有厚度色和掠射闪烁，木有同心年轮，瓷有 voronoi 开片，
 * 铁有各向异性高光。它们的**结构**不同，不是同一套东西换颜色。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 透明度
 * ══════════════════════════════════════════════════════════════════════
 * 冰、骨、纸、玉是半透明的，表面函数返回 alpha。
 * 上游冰晶的注释解释了为什么要双面：
 *   "Ice is translucent, so the far wall of a crystal is part of what you
 *    see through the near one. Culling it left the interior empty and the
 *    spikes read as hollow shells wherever the body was thin."
 * 而 depthWrite 必须**留着** —— 关掉的话整片会自己穿透自己，排序全乱。
 */

import { MeshStandardMaterial, Color, DoubleSide, FrontSide } from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { patchOnBeforeCompile } from "../casting/linear/utils/shaderPatch.js";
import { frame } from "./glow.js";
import { SURFACE_PREAMBLE, SURFACES, SURFACE_FN } from "./surfaces.js";

/* ── 注入的着色器片段 ────────────────────────────────────────────────
 * 拆成常量而不是内联在 replace 里，是因为它们含大量引号和反引号，
 * 内联会让这个文件很难读，而且改一处要在字符串拼接里数括号。
 */

const VERT_DECL = /* glsl */ `#include <common>
  attribute float aSeed;
  attribute float aHeat;
  /* uSeedBase 顶点和片元**都要声明**。只在片元声明的话，顶点里读它
     会编译失败，而 ShaderMaterial 是懒编译的 —— 错误在第一次绘制时
     打成 console 错误然后**继续跑**，症状是"技能放了但什么都看不见"。 */
  uniform float uSeedBase;
  varying vec3  vSolidLocal;
  varying vec3  vSolidWorld;
  varying float vSolidSeed;
  varying float vSolidHeat;`;

const VERT_BODY = /* glsl */ `#include <begin_vertex>
  vSolidLocal = transformed;
  /* **世界**坐标要单独算：冰的裂面、石的层理按世界采样，纹理才有固定的
     物理尺寸，一大一小两块看起来同源。实例化时要过 instanceMatrix，
     否则一堆实例的纹理完全重合。 */
  #ifdef USE_INSTANCING
    vSolidWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
    vSolidSeed = aSeed;
    vSolidHeat = aHeat;
  #else
    vSolidWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vSolidSeed = uSeedBase;
    vSolidHeat = 1.0;
  #endif`;

const fragDecl = (key) => /* glsl */ `#include <common>
  uniform float uTime, uCharge, uSeedBase, uFloor, uBirth;
  uniform vec3  uBody, uDark, uSeam, uHot;
  varying vec3  vSolidLocal;
  varying vec3  vSolidWorld;
  varying float vSolidSeed;
  varying float vSolidHeat;
  ${noiseGLSL}
  ${SURFACE_PREAMBLE}
  ${SURFACES[key]}`;

const fragBody = (key) => /* glsl */ `#include <emissivemap_fragment>
  {
    ForgeSurface fs;
    fs.local  = vSolidLocal;
    fs.world  = vSolidWorld;
    fs.N      = normalize(normal);
    fs.ndv    = clamp(dot(fs.N, normalize(vViewPosition)), 0.0, 1.0);
    fs.fres   = pow(1.0 - fs.ndv, 2.4);
    fs.seed   = vSolidSeed + uSeedBase;
    fs.birth  = uBirth * vSolidHeat;
    fs.charge = uCharge * vSolidHeat;
    fs.time   = uTime;

    ForgeShaded sh = ${SURFACE_FN[key]}(fs, uBody, uDark, uSeam, uHot);
    diffuseColor.rgb *= sh.color;
    diffuseColor.a *= sh.alpha;
    /* 保底自发光**均匀加**，和朝向无关。我一度乘 (1-ndv) 想"只托暗面"，
       但那是**视线**夹角：正对镜头的面 ndv≈1 被关掉，而那恰恰是玩家
       看得见的面 —— 实测加了等于没加，数字一点没动。 */
    totalEmissiveRadiance += sh.emissive + uBody * uFloor;
  }`;

/**
 * 材料预设。
 *
 * `surface` 决定用哪套表面项 —— 质感的**结构**。
 * `roughness`/`metalness` 决定怎么接光 —— 质感的**物理**。
 * 四个颜色是那套表面项的输入。三者缺一不可。
 *
 * ── 本体一律高明度 ──
 * NPR（src/npr.js）里 `红 = uRed * (0.45 + 0.75q)`，q 是量化后的亮度：
 * 暗的红只能拿到发闷的暗红。上一版本体给了 #3a3330 这种暗色，
 * 实测明度 0.27，**判成 ink**，于是整批技能是黑块。
 * 现在本体全走 paper 档，红只出现在缝里和核心。
 */
export const MATERIALS = {
  /** 岩：陨石、石柱、碎石。哑光、不透明、缝里透红。 */
  stone: {
    surface: "rock", roughness: 0.95, metalness: 0.0, translucent: false,
    body: "#e0d8ce", dark: "#8d8177", seam: "#c8321c", hot: "#ffd9c4", floor: 0.15,
  },

  /** 冰：冰晶、霜刺。半透明 —— 这是它和石头最直接的区别。 */
  ice: {
    surface: "ice", roughness: 0.16, metalness: 0.0, translucent: true,
    body: "#eae4dd", dark: "#a9bec6", seam: "#ffffff", hot: "#d4564a", floor: 0.18,
  },

  /** 水：不是冰的换色。表面纹理持续迁移，白沫只出现在波峰与掠射边。 */
  water: {
    surface: "water", roughness: 0.10, metalness: 0.0, translucent: true,
    body: "#e5f1f2", dark: "#7fa5ad", seam: "#ffffff", hot: "#d8fbff", floor: 0.07,
  },

  /** 骨：骨刺、牙。半透、龟裂、边缘薄。 */
  bone: {
    surface: "bone", roughness: 0.72, metalness: 0.0, translucent: true,
    body: "#f0e9dd", dark: "#b3a695", seam: "#c04030", hot: "#ffd8c8", floor: 0.24,
  },

  /** 锻铁：矛刃。金属高光是它不再发黑的关键。 */
  iron: {
    surface: "metal", roughness: 0.30, metalness: 0.88, translucent: false,
    /* floor 0.12 太低：金属没有漫反射底，背光面会整块塌进 NPR 的 ink 档。
       锁魂和环刃实测本体均亮只有 0.20/0.21，全靠缝里那点红撑着。
       0.24 让铁在暗面也保住轮廓，同时不至于洗掉高光的对比。 */
    body: "#cfc7bd", dark: "#6e655c", seam: "#ff5a2a", hot: "#fff2e0", floor: 0.24,
  },

  /** 木/藤：年轮和顺纹，方向性最强的一种。 */
  wood: {
    surface: "wood", roughness: 0.88, metalness: 0.0, translucent: false,
    body: "#d8c9b4", dark: "#7d6b52", seam: "#b8442a", hot: "#ffcaa0", floor: 0.18,
  },

  /** 纸/符：极亮、透光、方角符文。 */
  paper: {
    surface: "paper", roughness: 0.9, metalness: 0.0, translucent: true,
    body: "#f7ece2", dark: "#cbb9a8", seam: "#d8321e", hot: "#fffaf4", floor: 0.30,
  },

  /** 玉：浑浊的次表面散射。和冰互为反面 —— 冰通透，玉浑。 */
  jade: {
    surface: "jade", roughness: 0.42, metalness: 0.0, translucent: true,
    body: "#e6e0d2", dark: "#9aa08c", seam: "#c2503c", hot: "#fff0e2", floor: 0.20,
  },

  /** 炭：最哑，密裂，余烬爬动。 */
  char: {
    surface: "char", roughness: 1.0, metalness: 0.0, translucent: false,
    body: "#b4a89e", dark: "#4a3f38", seam: "#e2431f", hot: "#ffd0a0", floor: 0.14,
  },
};

/**
 * @param material MATERIALS 的键
 * @param charged  0 = 冷透（只有暗纹），1 = 烧到最红
 * @param seed     同一种材料的不同实例，纹理不同
 */
export function createSolidMaterial({
  material: preset = "stone", charged = 0.5, seed = 1, floor,
} = {}) {
  const M = MATERIALS[preset] ?? MATERIALS.stone;
  const key = M.surface;

  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: M.roughness,
    metalness: M.metalness,
    /* 平面着色。上游注释：
       "Faceted, like the crystals: it is what makes a low-poly rock read as
        rock rather than as a smooth ball with a texture on it." */
    flatShading: true,
    transparent: M.translucent,
    side: M.translucent ? DoubleSide : FrontSide,
    depthWrite: true,
  });

  const uniforms = {
    uTime: frame.uTime,
    uBody: { value: new Color(M.body) },
    uDark: { value: new Color(M.dark) },
    uSeam: { value: new Color(M.seam) },
    uHot: { value: new Color(M.hot) },
    uCharge: { value: charged },
    uSeedBase: { value: seed },
    /** 保底自发光。技能是一次性的，玩家没机会绕到光源那边看暗面。 */
    uFloor: { value: floor ?? M.floor ?? 0.16 },
    /** 出生闪光 1→0：刚长出来的晶体从内部发亮。 */
    uBirth: { value: 0 },
  };

  patchOnBeforeCompile(material, (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", VERT_DECL)
      .replace("#include <begin_vertex>", VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", fragDecl(key))
      /* 接在 <emissivemap_fragment> 后面：那时 `normal` 已经由
         <normal_fragment_begin> 算好（flatShading 下来自屏幕空间导数），
         而 `diffuseColor` 还没进光照计算。 */
      .replace("#include <emissivemap_fragment>", fragBody(key));
  });

  material.userData.forgeUniforms = uniforms;
  material.userData.surface = key;
  return material;
}

/** 改一份实体材质的余温（0 = 冷透，1 = 烧红）。 */
export function setCharge(material, charge) {
  const u = material?.userData?.forgeUniforms;
  if (u) u.uCharge.value = charge;
}

/** 出生闪光：刚长出来时从内部发亮，随后熄灭。 */
export function setBirth(material, birth) {
  const u = material?.userData?.forgeUniforms;
  if (u) u.uBirth.value = birth;
}
