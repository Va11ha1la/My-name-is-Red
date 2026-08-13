/**
 * 实体材质 —— 走和上游冰晶/陨石**完全同一条路径**。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 这一版和上一版的根本差别
 * ══════════════════════════════════════════════════════════════════════
 * 上一版：ShaderMaterial + AdditiveBlending + depthWrite:false
 *        → 没有暗部 → 没有体积 → 纯矢量图
 *
 * 这一版：MeshStandardMaterial + flatShading + castShadow/receiveShadow
 *        → 接场景的光、投自己的影 → 有暗面 → 是个实体
 *
 * 上游 MeteorMaterial 第一段注释说得很清楚：
 *   "Built on MeshStandardMaterial rather than a raw ShaderMaterial for the
 *    same reason the ice is: the rock is *solid*, so it has to cast and
 *    receive the stage's real shadows and pick up the HDR probe."
 *
 * 风格化是**注入在上面**的，不是取代它。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 注入的四件事（照搬陨石那套，每件都对应一个具体的读感）
 * ══════════════════════════════════════════════════════════════════════
 *   裂缝  fbm 的**零交叉**：`1 - smoothstep(0, w, abs(fbm))`。
 *         零交叉画出来是蜿蜒分叉的细线 —— 那才是裂缝的样子。
 *         直接拿 fbm 当亮度会得到云斑，完全不是裂缝。
 *   焦边  裂缝两侧更宽的一圈熏黑。上游注释：
 *         "A crack is a shadow first and a light second" ——
 *         没有这一圈，光就是画在表面上的。
 *   面调  用**几何法线**哈希出每个面自己的明度。
 *         object 空间的几何法线在一个三角形内是常数，所以哈希它
 *         正好给每个平面一个色阶 —— 这是"切出来的石头"和
 *         "刷了噪声的球"的分水岭，成本只有两个 derivative。
 *   凹陷  半径当曲率用：切面和坑比凸起更靠近球心。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 采样空间：局部 vs 世界
 * ══════════════════════════════════════════════════════════════════════
 * 全部用**局部空间**。裂缝因此焊在石头上跟着翻滚。
 * 用世界空间的话，裂缝会在旋转的碎块表面上游动，一眼就假 ——
 * 上游冰晶**故意**用世界空间（让整片冰看起来是从一整块里凿出来的），
 * 那是另一个需求，不能照抄。
 */

import { MeshStandardMaterial, Color, Vector3 } from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { patchOnBeforeCompile } from "../casting/linear/utils/shaderPatch.js";
import { frame } from "./materials.js";

/**
 * 黑白红三色下的实体配色。
 *
 * ── 为什么这几个值是这样 ──
 * NPR 后处理（src/npr.js）把判为"红"的像素统一涂成 uRed，明度只有 5 档。
 * 所以实体的层次**不能靠色相**，只能靠明度，而且要跨过量化档。
 *
 * 石身走**低饱和**（rgb 三通道接近）→ 被判为无彩色 → 走墨/纸那条路，
 * 于是它有真正的明暗层次，而不是一片红。
 * 只有裂缝和余温是高红度的 → 被判为红 → 涂成朱红。
 *
 * 这正是"实体为主、光效点缀"在这套 NPR 下的正确写法：
 * 石头是墨色的，红只出现在它裂开的地方。
 */
/**
 * 四种材料。
 *
 * ── 为什么要分化 ──
 * 上一版四个技能共用一份"熔岩石头"，结果是四个技能看着像同一批石头，
 * 而长矛因为套了哑光石头材质（roughness 0.95、metalness 0）显得黑不溜秋 ——
 * 金属该有的锐利高光一点没有。
 *
 * 材料的区别**首先是表面物理**，其次才是颜色：
 *   roughness 高 → 漫反射，看不出光源方向（石、炭）
 *   metalness 高 → 高光带颜色、暗部极暗（铁）
 * 只改颜色不改这两个，四种材料仍然是同一种东西涂了不同的漆。
 *
 * ── 配色仍受 NPR 约束 ──
 * NPR（src/npr.js）把判为"红"的像素统一涂成 uRed，明度只有 5 档。
 * 所以**本体一律低饱和**（rgb 三通道接近）→ 判为无彩色 → 走墨/纸阶，
 * 保住真正的明暗层次；只有裂缝和余温是高红度的 → 涂成朱红。
 * 「实体为主、光效点缀」在这套 NPR 下的正确写法就是：
 * 本体是墨色的，红只出现在它裂开/烧红的地方。
 */
export const MATERIALS = {
  /** 崩山：被掀起来的熔岩碎石。哑光、粗糙、缝里透红。 */
  lava: {
    roughness: 0.95, metalness: 0.0,
    body: "#3a3330",    // 暖灰石身
    char: "#141110",    // 缝两侧熏黑
    crack: "#c8321c",   // 缝：朱红
    hot: "#ffd9c4",     // 缝心：近白
    crackScale: 0.85, crackWidth: 0.055, crackGlow: 2.6,
    facetTint: 0.42, soot: 0.85, cavity: 0.45,
  },

  /** 贯：烧红的锻铁矛刃。金属 —— 高光锐利、暗部极暗，这是它不再黑的关键。 */
  forgedIron: {
    /* metalness 0.85 + roughness 0.32：锻打过的铁。
       金属的暗部本来就很暗（没有漫反射底），所以本体色要**比石头亮**
       才不会黑成一团 —— 这正是上一版矛发黑的原因：
       我给它用了石头的暗色 + 石头的粗糙度，两头都错。 */
    roughness: 0.32, metalness: 0.85,
    body: "#8c8177",    // 亮得多的铁色
    char: "#2a2320",    // 锻打的氧化皮
    crack: "#ff5a2a",   // 刃口的赤热
    hot: "#fff2e0",
    /* 缝走**沿刃的长条**而不是网状：锻件的纹理是顺着锤打方向的。
       crackScale 给小 + 刃身细长，采样自然被拉成纵纹。 */
    crackScale: 0.55, crackWidth: 0.10, crackGlow: 3.4,
    facetTint: 0.30, soot: 0.45, cavity: 0.25,
  },

  /** 烬：炭化的木碎。最黑最哑，靠缝里的余烬发红 —— 烧过的东西就是这样。 */
  charcoal: {
    roughness: 1.0, metalness: 0.0,
    body: "#241d1a",    // 炭黑
    char: "#0d0a09",
    crack: "#e8451f",   // 余烬比熔岩更橙更亮
    hot: "#ffd9a8",
    /* 木炭的裂是**顺纹的密裂**，比石头密得多。
       这是四种材料里唯一把 crackScale 调高的 —— 它的质感就来自密裂。 */
    crackScale: 2.1, crackWidth: 0.075, crackGlow: 4.0,
    facetTint: 0.55, soot: 0.95, cavity: 0.55,
  },

  /** 卷：被绞碎的镀锌铁皮。冷、薄、有金属反光但不发热。 */
  scrapSteel: {
    roughness: 0.45, metalness: 0.7,
    body: "#6e6a66",    // 冷灰钢
    char: "#1d1a18",
    crack: "#a83a22",   // 只有撕裂口带一点锈红
    hot: "#d8c0b0",
    /* 铁皮不"裂"，它**撕**。缝宽而少、边缘不发光 ——
       crackGlow 是四种里最低的，因为它是冷的：卷绞碎的是场地里的废铁，
       不是它自己在燃烧。 */
    crackScale: 0.6, crackWidth: 0.13, crackGlow: 1.1,
    facetTint: 0.38, soot: 0.7, cavity: 0.35,
  },
};

/**
 * 一份实体材质。
 *
 * @param material 'lava' | 'forgedIron' | 'charcoal' | 'scrapSteel'
 * @param charged  0 = 冷透（只有暗裂缝），1 = 烧到最红
 * @param seed     同一种材料的不同实例，裂缝网络不同
 *
 * ── crackScale 是"每单位半径几条缝"，别调大 ──
 * 我第一次给 2.6，实拍里碎石变成了**红黑麻点球**：缝比棱面还密，
 * 表面被切碎，反而看不出它是有平面的石头。碎石只有几十个像素大，
 * 一块上面看得清的缝**最多两三条**。质感来自棱面，缝只是点缀。
 * （唯一的例外是木炭 —— 它的质感本来就是密裂。）
 */
export function createSolidMaterial({
  material: preset = "lava",
  charged = 0.55,
  seed = 1,
  // 下面几个留作单点覆盖，正常情况下用预设里的值
  crackScale, crackWidth, crackGlow, facetTint, soot,
} = {}) {
  const M = MATERIALS[preset] ?? MATERIALS.lava;
  crackScale ??= M.crackScale;
  crackWidth ??= M.crackWidth;
  crackGlow ??= M.crackGlow;
  facetTint ??= M.facetTint;
  soot ??= M.soot;

  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: M.roughness,
    metalness: M.metalness,
    /* 平面着色。上游注释：
       "Faceted, like the crystals: it is what makes a low-poly rock read as
        rock rather than as a smooth ball with a texture on it." */
    flatShading: true,
  });

  const uniforms = {
    uTime: frame.uTime,
    uColorRock: { value: new Color(M.body) },
    uColorChar: { value: new Color(M.char) },
    uColorCrack: { value: new Color(M.crack) },
    uColorHot: { value: new Color(M.hot) },
    uCrackScale: { value: crackScale },
    uCrackWidth: { value: crackWidth },
    uCrackBranches: { value: 0.62 },
    uCrackGlow: { value: crackGlow },
    uFacetTint: { value: facetTint },
    uCavity: { value: M.cavity },
    uSoot: { value: soot },
    uCharge: { value: charged },
    uSeedBase: { value: seed },
    uFlowSpeed: { value: 1.1 },
  };

  patchOnBeforeCompile(material, (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float aSeed;
        attribute float aHeat;
        varying vec3  vSolidLocal;
        varying float vSolidSeed;
        varying float vSolidHeat;`)
      /* `transformed` 由 <begin_vertex> 声明，所以要接在它后面。
         局部空间的位置就是裂缝的采样坐标 —— 见文件头。 */
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSolidLocal = transformed;
        vSolidSeed = aSeed;
        vSolidHeat = aHeat;`);

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform float uTime;
        uniform vec3  uColorRock;
        uniform vec3  uColorChar;
        uniform vec3  uColorCrack;
        uniform vec3  uColorHot;
        uniform float uCrackScale;
        uniform float uCrackWidth;
        uniform float uCrackBranches;
        uniform float uCrackGlow;
        uniform float uFacetTint;
        uniform float uCavity;
        uniform float uSoot;
        uniform float uCharge;
        uniform float uSeedBase;
        uniform float uFlowSpeed;
        varying vec3  vSolidLocal;
        varying float vSolidSeed;
        varying float vSolidHeat;
        ${noiseGLSL}`)
      /* 接在 <emissivemap_fragment> 后面：那时 `normal` 已经由
         <normal_fragment_begin> 算好（flatShading 下它来自屏幕空间导数），
         `diffuseColor` 也还没进光照计算。 */
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        {
          vec3  N   = normalize(normal);
          float ndv = clamp(dot(N, normalize(vViewPosition)), 0.0, 1.0);

          /* ── 裂缝：fbm 的零交叉，不是 fbm 本身 ──
             |fbm| 接近 0 的地方就是场变号的地方，画出来是一条蜿蜒且
             会分叉的细线。直接拿 fbm 当亮度得到的是云斑，不是裂缝。 */
          vec3  p  = vSolidLocal * uCrackScale + (vSolidSeed + uSeedBase) * 19.0;
          float f1 = fbm3(p);
          float f2 = fbm3(p * 2.7 + 11.3);

          float width = max(0.004, uCrackWidth * (1.0 + uCharge * 0.8));
          float dist  = min(abs(f1), abs(f2) / max(uCrackBranches, 0.05));

          float fissure = 1.0 - smoothstep(width * 0.35, width, dist);
          float lip     = 1.0 - smoothstep(width, width * 2.0, dist);
          float core    = 1.0 - smoothstep(0.0, width * 0.45, dist);

          // 缝里的亮度在爬动：不是一条静止的亮线
          float pulse = snoise(vSolidLocal * 4.0 + vec3(0.0, uTime * uFlowSpeed, 0.0)
                               + vSolidSeed * 7.0);
          float flow  = 0.45 + 0.75 * (pulse * 0.5 + 0.5);

          /* ── 石身 ── */
          float mottle = fbm3(vSolidLocal * 3.4 + vSolidSeed * 31.0) * 0.5 + 0.5;
          vec3  rock   = mix(uColorRock, uColorChar, smoothstep(0.3, 0.85, mottle));

          /* 每个面自己的明度。object 空间的几何法线在一个三角形内是常数，
             所以哈希它正好给每个平面一个色阶 —— 这是"切出来的石头"
             和"刷了噪声的球"的分水岭。 */
          vec3  faceN = normalize(cross(dFdx(vSolidLocal), dFdy(vSolidLocal)));
          float facet = hash13(faceN * 37.0 + vSolidSeed + 0.5);
          rock *= 1.0 + (facet - 0.5) * uFacetTint;

          // 半径当曲率用：切面和坑比凸起更靠近球心
          float cavity = smoothstep(0.55, 1.0, length(vSolidLocal));
          rock *= mix(1.0 - uCavity, 1.0, cavity);

          // 裂缝两侧熏黑，缝里没有石头
          rock = mix(rock, uColorChar, lip * uSoot);
          rock *= 1.0 - fissure * 0.92;

          // 面与面之间拉开对比：侧影读成一束平面而不是一团
          rock *= mix(0.55, 1.15, ndv);
          diffuseColor.rgb *= rock;

          /* ── 发光的只有缝 ── */
          float heat = fissure * flow * vSolidHeat * uCharge;
          vec3  glow = mix(uColorCrack, uColorHot, core * core) * heat * uCrackGlow;
          totalEmissiveRadiance += glow;
        }`);
  });

  material.userData.forgeUniforms = uniforms;
  return material;
}

/** 改一份实体材质的余温（0 = 冷透，1 = 烧红）。 */
export function setSolidCharge(material, charge) {
  const u = material.userData.forgeUniforms;
  if (u) u.uCharge.value = charge;
}


