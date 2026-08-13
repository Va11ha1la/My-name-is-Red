import { MeshStandardMaterial, Color } from 'three';
import { noiseGLSL } from '../shaders/lib/noise.glsl.js';
import { settings } from '../config/settings.js';
import { getColor } from '../utils/color.js';

/**
 * Procedurally shaded rock.
 *
 * Built on MeshStandardMaterial so erupting boulders cast and receive the
 * scene's cascaded shadows and pick up the HDR environment — the stylisation
 * (strata, a charred crown on upward faces, hot glow in the fresh cracks) is
 * injected.
 *
 * ── 宿主改动：上黑下红 ──
 * 上游这里是「苔藓长在朝上的面」，一套写实的棕 + 绿。本项目的成片走黑白红
 * 三色化后端（`src/npr.js`）：那个 pass 只保留 `r - max(g,b)` 明显为正的像素，
 * 其余按亮度去饱和成墨或纸。棕色的红边距只有 0.08，绿色是负的 —— 整块石头
 * 会被判成无彩色，量化后落在暗档，看起来就是**一坨黑**。
 *
 * 所以把 moss 那一项改成 crown（焦黑的顶盖），再补一条**世界高度**的渐变，
 * 让石头在地面附近是红的、往上走成黑的。两条一起用是有分工的：
 *   - 高度渐变管「整个法术上黑下红」—— 塔的顶端、腾起的巨岩上半截
 *   - 朝上面管「每一块石头自己也是上黑下红」—— 贴地的板块靠它才有对比，
 *     不然它们全在 y≈0，高度项给不出任何变化
 * 少了任何一条都只对一半的几何体生效。
 */
export function createRockMaterial(environment, crownAmount = 1) {
  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: true
  });

  const uniforms = {
    uColorRock: { value: getColor(settings.earth.colorRock).clone() },
    uColorDark: { value: getColor(settings.earth.colorRockDark).clone() },
    uColorCrown: { value: getColor(settings.earth.colorRockCrown).clone() },
    uGlowColor: { value: new Color(1, 0.45, 0.12) },
    uGlow: { value: 0 },
    // Ground plates lie flat, so the upward-facing term would otherwise cover
    // every one of them completely.
    uCrown: { value: crownAmount },
    // Metres of world height over which the body darkens to the crown colour.
    uRiseSpan: { value: 1 },
    uRiseBias: { value: 0 },
    uEmber: { value: 0 }
  };

  environment.registerShadowCasterWithPatch(material, (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vRockWorld;
         varying vec3 vRockLocal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vRockLocal = transformed;
         #ifdef USE_INSTANCING
           vRockWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
         #else
           vRockWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
         #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform vec3 uColorRock;
         uniform vec3 uColorDark;
         uniform vec3 uColorCrown;
         uniform vec3 uGlowColor;
         uniform float uGlow;
         uniform float uCrown;
         uniform float uRiseSpan;
         uniform float uRiseBias;
         uniform float uEmber;
         varying vec3 vRockWorld;
         varying vec3 vRockLocal;
         ${noiseGLSL}`
      )
      // Injected after the normal is resolved: with `flatShading` there is no
      // `vNormal` varying, so the moss term has to read the face normal that
      // <normal_fragment_begin> derives from screen-space derivatives.
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         {
           // Strata and grain.
           float strata = snoise01(vRockLocal * vec3(2.0, 9.0, 2.0));
           float grain = fbm3(vRockWorld * 5.5) * 0.5 + 0.5;
           vec3 rock = mix(uColorDark, uColorRock, strata * 0.6 + grain * 0.5);

           /* 上黑下红之一：世界高度。
              量的是**世界 Y**而不是局部 Y —— 局部的话每块石头都从自己的
              原点重新开始渐变，一根六米高的塔和一块贴地的碎石会长得一样，
              「整个法术上黑下红」就不成立了。 */
           float rise = clamp((vRockWorld.y - uRiseBias) / max(uRiseSpan, 0.001), 0.0, 1.0);
           // grain 掺进来打断等高线，否则渐变会在塔身上读成一条水平色带
           rise = clamp(rise * 0.85 + (grain - 0.5) * 0.3, 0.0, 1.0);

           /* 上黑下红之二：朝上的面结焦。
              贴地的板块全在 y≈0，高度项对它们是常数 —— 那一整层的对比
              完全由这一项给。 */
           vec3 upView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
           float upness = clamp(dot(normalize(normal), upView), 0.0, 1.0);
           float crown = smoothstep(0.35, 0.9, upness) * (0.45 + 0.55 * smoothstep(0.3, 0.75, grain));

           float char = clamp(rise + crown * uCrown, 0.0, 1.0);
           rock = mix(rock, uColorCrown, char);

           // A thin seam of heat where the rock was torn out of the ground.
           // Keep the threshold tight: a wide band turns the boulders into
           // glowing tiger stripes.
           float crack = smoothstep(0.90, 0.99, 1.0 - abs(strata - 0.5) * 2.0);
           diffuseColor.rgb *= rock;
           /* 裂缝的余烬在**下半段**最亮：焦黑的顶盖上还挂着一条亮红缝的话，
              上黑下红那层意思就被它自己拆掉了。 */
           totalEmissiveRadiance += uGlowColor * crack * uGlow * (1.0 - char * 0.75);

           /* ── 底部余烬 ──
            * 光靠反照率救不了"太黑"：石头是实体、会接阴影，实拍量到的红
            * 只有 0.110，而反照率中值已经是 0.205 —— 差的那一截是光照，
            * 再往上调 albedo 只会让向光面发糊、背光面照旧黑。
            *
            * 所以下半段补一层自发光。这不是硬凑亮度：石头是从地里烧着
            * 拱出来的，根部还烫、顶上已经结焦，本来就是「上层黑下层红」
            * 这句话的物理版本。用 (1 - char) 的平方让它紧贴地面，
            * 不会漫到已经黑掉的上半截去。 */
           float emberFalloff = (1.0 - char) * (1.0 - char);
           totalEmissiveRadiance += uColorRock * emberFalloff * uEmber
                                  * (0.65 + 0.35 * grain);
         }`
      );
  });

  material.userData.uniforms = uniforms;

  /** Refresh the palette from the editor. */
  material.userData.sync = (glow = 0) => {
    const c = settings.earth;
    uniforms.uColorRock.value.copy(getColor(c.colorRock));
    uniforms.uColorDark.value.copy(getColor(c.colorRockDark));
    uniforms.uColorCrown.value.copy(getColor(c.colorRockCrown));
    uniforms.uGlowColor.value.copy(getColor(c.lightColor));
    uniforms.uGlow.value = glow * c.glow * settings.global.glow;
    uniforms.uRiseSpan.value = c.charHeight;
    uniforms.uRiseBias.value = c.charBase;
    uniforms.uEmber.value = c.emberGlow * settings.global.glow;
  };

  return material;
}
