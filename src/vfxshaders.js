/**
 * 近战特效的程序化材质。
 *
 * ── 为什么要有这个文件 ──
 * 现有的斩击弧、冲击环、地面冲击波都是 `MeshBasicMaterial` + 一个整体
 * `opacity`：整片面同一个颜色、同一个透明度，靠缩放和淡出做动画。在三色化
 * 后端下这类面会被判成一整块纯色，边缘是几何体的硬边 —— 读起来是「一个
 * 半透明的环」，不是「一道斩击」。
 *
 * 导入的那两个上游沙盒（`src/casting/`）走的是另一条路：不用贴图、不用
 * 精灵图，形状全部在片元着色器里用噪声算出来。同样的做法搬到自家特效上，
 * 边缘就有了撕裂和消散，同一个环每次出现也不一样。
 *
 * ── 为什么复用 casting 的 noise 库而不是新写一份 ──
 * 那份已经在项目里、已经在十个技能上跑过了。再写一份 simplex 只会让两套
 * 噪声在同一个画面里出现两种颗粒感，而且第二份没人验证过。
 *
 * ── 三色化后端下的取色规矩 ──
 * `src/npr.js` 只保留 `r - max(g,b)` 足够大的像素，其余按亮度去饱和。
 * 所以这里的颜色要么明确偏红（留红），要么接近中性高亮（成纸白）。
 * 中间地带（暗青、褐、墨绿）会被判成无彩色再压进暗档，也就是「变黑」。
 * 详见 `scripts/verify-casting-palette.mjs` 顶部那段。
 */

import * as THREE from "three";
import { noiseGLSL } from "./casting/linear/shaders/lib/noise.glsl.js";

export const VFX_RED = new THREE.Color(0xe0301e);
export const VFX_PAPER = new THREE.Color(0xf2efe9);

/**
 * 所有程序化特效共用的顶点着色器。
 *
 * ── 为什么要自己算极坐标，不用 uv ──
 * `RingGeometry` 的 uv **不是**「径向 / 角向」，而是把顶点位置做了一次平面
 * 投影再压到 0..1：
 *   uv.x = (x / outerRadius + 1) / 2;  uv.y = (y / outerRadius + 1) / 2;
 * 按 uv.x 当半径用，得到的是「屏幕左右」而不是「内外」—— 环会被横着切成
 * 两半，完全不是想要的形状。这个坑不看 three 源码是发现不了的：
 * uv 确实在 0..1，取样也不报错，只是意思完全不同。
 *
 * 所以极坐标由局部位置现算：`vVfxRadial` 是到轴心的距离（未归一化，
 * 由片元按各自的几何尺寸决定怎么用），`vVfxAngle` 是绕轴的角度 0..1。
 * CylinderGeometry 的 uv 倒是规规矩矩的（u 绕圈、v 沿高），所以柱体
 * 那一支仍然读 uv。
 */
const VERTEX = /* glsl */ `
  varying vec2 vVfxUv;
  varying vec3 vVfxLocal;
  varying float vVfxRadial;
  varying float vVfxAngle;
  void main() {
    vVfxUv = uv;
    vVfxLocal = position;
    // 环类几何体建在 XY 平面上，轴是 +Z
    vVfxRadial = length(position.xy);
    vVfxAngle = atan(position.y, position.x) / 6.2831853 + 0.5;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * 造一个加法混合的程序化材质。
 *
 * @param body 片元着色器主体，可以用 `vVfxUv` / `vVfxLocal` / `uT`（0..1 生命）
 *             / `uSeed` / `uStrength`，最后写 `alpha` 和 `tint`。
 */
function makeMaterial(body, { color, hotColor = VFX_PAPER, seed, inner = 0, outer = 1 }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uT: { value: 0 },
      uSeed: { value: seed },
      uStrength: { value: 1 },
      uColor: { value: color.clone() },
      uHot: { value: hotColor.clone() },
      /* 环的内外半径。片元要把 vVfxRadial 归一化成 0..1 才能画"外缘锐、
         内缘拖尾"，而那个范围只有建几何体的人知道 —— uv 给不出来
         （见 VERTEX 的注释）。 */
      uInner: { value: inner },
      uOuter: { value: outer },
    },
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `
      uniform float uT;
      uniform float uSeed;
      uniform float uStrength;
      uniform vec3 uColor;
      uniform vec3 uHot;
      uniform float uInner;
      uniform float uOuter;
      varying vec2 vVfxUv;
      varying vec3 vVfxLocal;
      varying float vVfxRadial;
      varying float vVfxAngle;
      ${noiseGLSL}
      void main() {
        float alpha = 1.0;
        vec3 tint = uColor;
        ${body}
        if (alpha <= 0.001) discard;
        gl_FragColor = vec4(tint, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

/**
 * 斩击弧。
 *
 * 三件事让它不再是一个"半透明月牙"：
 *   1. 沿弧长方向的噪声把刃口啃出缺口，每次挥击都不一样（uSeed）
 *   2. 横切方向做成**内薄外厚**的刃形，而不是等宽的环
 *   3. 前缘留一条近白的热边，后半段迅速淡掉 —— 读起来有了方向
 */
export function createSlashMaterial(seed, {
  inner = 0.5, outer = 1, color = VFX_RED, hotColor = VFX_PAPER,
} = {}) {
  return makeMaterial(/* glsl */ `
    // 极坐标现算，不用 uv —— 见 VERTEX 那段注释
    float across = clamp((vVfxRadial - uInner) / max(uOuter - uInner, 1e-4), 0.0, 1.0);
    float along = vVfxAngle;

    /* 刃形：中间厚两边薄。用 pow 而不是 smoothstep，
       后者两头对称、出来是个均匀的带子，读不出"刃"。 */
    float blade = pow(sin(across * 3.14159), 0.55);

    // 沿弧长撕开缺口。频率高、只取上半截，才像崩裂而不是波浪
    float tear = fbm3(vec3(along * 9.0, uSeed * 13.0, uT * 1.4));
    blade *= smoothstep(-0.35, 0.35, tear + 0.55 - uT * 0.5);

    /* 前缘热边。弧的一端是挥击方向的前方，给它一条近白 ——
       三色化下这条会成纸白，和红色刃身分得开。 */
    float lead = smoothstep(0.35, 0.62, along);
    tint = mix(uColor, uHot, lead * 0.85);

    // 整体寿命：先亮后消，不是线性淡出
    float life = (1.0 - uT) * (1.0 - uT * 0.35);
    /* 0.55 的总量上限。
       加法混合下，一块大面积的 alpha=1 会把它后面的场景整个冲白 ——
       第一版就是这样：斩击弧糊掉了半个屏幕，噪声细节全被烧没了。
       程序化材质比原来那个纯色环**覆盖面积更大**（刃形铺满整个扇形，
       不只是一条窄带），所以单位亮度必须相应压低。 */
    alpha = blade * life * uStrength * 0.55;
  `, { color, hotColor, seed, inner, outer });
}

/**
 * 冲击环 / 地面冲击波。
 *
 * 关键是环**不是一整圈均匀的**：沿角度方向的噪声让它有的地方厚、有的地方
 * 几乎断开，这一条比任何缩放曲线都更能把"光圈"变成"冲击波"。
 */
export function createRingMaterial(seed, {
  hot = false, inner = 0, outer = 1, color = VFX_RED, hotColor = VFX_PAPER,
} = {}) {
  return makeMaterial(/* glsl */ `
    float radial = clamp((vVfxRadial - uInner) / max(uOuter - uInner, 1e-4), 0.0, 1.0);
    float angle = vVfxAngle;

    /* 环体：外缘锐、内缘拖尾。冲击波是往外推的，
       所以亮边必须在外侧，内侧是已经过去的余波。 */
    float band = smoothstep(0.0, 0.45, radial) * smoothstep(1.0, 0.72, radial);

    // 沿角度打断。uT 进去让缺口随时间漂移，环张开的过程里一直在变
    float broken = fbm3(vec3(angle * 5.0, uSeed * 7.0, uT * 0.8)) * 0.5 + 0.5;
    band *= mix(0.35, 1.25, broken);

    // 外缘那一圈热边
    float crest = smoothstep(0.62, 0.95, radial);
    tint = mix(uColor, uHot, crest * ${hot ? "0.9" : "0.55"});

    // 0.5 上限，理由同斩击弧：加法混合 + 大面积 = 把场景冲白
    alpha = clamp(band, 0.0, 1.0) * (1.0 - uT) * uStrength * 0.5;
  `, { color: hot ? hotColor : color, hotColor, seed, inner, outer });
}

/**
 * 竖直光柱 / 上冲气浪。
 *
 * 沿高度方向的 ridged 噪声把柱体撕成几条上窜的火舌，
 * 顶部逐渐消散 —— 而不是一根等宽的圆筒淡出。
 */
export function createPillarMaterial(seed, { color = VFX_RED, hotColor = VFX_PAPER } = {}) {
  return makeMaterial(/* glsl */ `
    float up = vVfxUv.y;              // 0 底 → 1 顶（CylinderGeometry 的 uv 是规矩的）
    float around = vVfxUv.x;          // 0..1 绕圈

    /* 环向坐标要**接得上缝**。直接用 around 当噪声的 x，0 和 1 是同一条
       母线却取到完全不同的噪声值，柱子上会出现一条竖直的硬缝。
       绕成圆再采样就没有这个问题。 */
    float ang = around * 6.2831853;
    vec3 np = vec3(cos(ang), 0.0, sin(ang)) * 2.2;
    np.y = up * 3.2 - uT * 2.6;       // 竖向频率高一些，火舌才细长

    /* smoothstep 的窗口必须**窄**。
       ridged 的典型值集中在 0.5~0.7，用 (0.25, 0.95) 那种宽窗口映射出来
       几乎处处是 0.4~0.6 —— 没有洞、没有尖，柱体就是一块半透明板砖，
       实拍出来正是如此。窄窗口才切得出火舌之间的空隙。 */
    float flame = ridged(np + uSeed * 5.0, 3);
    flame = smoothstep(0.52, 0.78, flame);

    // 顶端消散、底部实
    float fade = smoothstep(1.0, 0.1, up);
    /* 火舌最实的地方给白心。
       上一版这里是 pow(abs(around*2-1))，想做"边缘亮"，但 around 是**环向**
       坐标不是视角量 —— 那画出来是一条固定在模型上的竖条纹，柱子转过去
       条纹跟着转，完全不是边缘光。用噪声强度代替：亮的地方是火焰的芯。 */
    tint = mix(uColor, uHot, smoothstep(0.55, 1.0, flame) * 0.7);

    // 0.45 上限：柱体是这三个里覆盖面积最大的，压得也最狠
    alpha = flame * fade * (1.0 - uT) * uStrength * 0.45;
  `, { color, hotColor, seed });
}

/**
 * 把材质的时间推进一帧。
 *
 * 单独抽出来是因为这些材质由 `Burst` 池子驱动，而那个池子只知道
 * "0..1 的生命进度"，不该去认识每个材质各自有哪些 uniform。
 */
export function advanceVfxMaterial(material, t, strength = 1) {
  const u = material.uniforms;
  if (!u) return;
  u.uT.value = t;
  u.uStrength.value = strength;
}
