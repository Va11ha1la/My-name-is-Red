/**
 * 发光层材质 —— 22 个技能共用的六种发光零件。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 这一层和实体层的分工
 * ══════════════════════════════════════════════════════════════════════
 * 实体层（solid.js）用 MeshStandardMaterial，接光投影，负责**体积和重量**。
 * 这一层用 ShaderMaterial + 加法混合，负责**能量和光**。
 *
 * 上一版全用这一层，所以做出来是"纯矢量图"—— 加法混合没有暗部，
 * 没有暗部就没有体积。但反过来全用实体也不对：电和光**本来就没有实体**。
 * 上游正是这么分的：冰晶陨石用 Standard，电光光束用加法混合。
 *
 * ════════════════════════════��═════════════════════════════════════════
 * NPR 下的两条硬规矩（上一版栽在这两条上）
 * ══════════════════════════════════════════════════════════════════════
 * 1. **本体高明度**。`红 = uRed * (0.45 + 0.75q)`，q 是量化后的亮度。
 *    暗的红只能拿到发闷的暗红。所以发光层的 body 一律接近白。
 * 2. **层次靠空间分离**。五档明度装不下连续渐变，一整条渐变会塌进一档。
 *    要层次就画成**几条分开的线**，中间留空。
 */

import { ShaderMaterial, AdditiveBlending, NormalBlending, DoubleSide, Color, Vector2, Vector3 } from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { palette } from "./palette.js";

/** 每帧 uniform。和上游 FrameUniforms 同一个思路：时间只有一个来源。 */
export const frame = {
  uTime: { value: 0 },
  uResolution: { value: new Vector2(1, 1) },
};

const base = (pal) => {
  const p = palette(pal);
  return {
    uTime: frame.uTime,
    u: { value: 0 },
    uSeed: { value: 0 },
    uFade: { value: 1 },
    uBody: { value: new Color(p.body) },
    uMid: { value: new Color(p.mid) },
    uCore: { value: new Color(p.core) },
    uGlow: { value: new Color(p.glow) },
    uHot: { value: new Color(p.hot) },
    uIntensity: { value: 1 },
  };
};

export function advance(material, u, fade = 1) {
  if (!material?.uniforms) return;
  material.uniforms.u.value = u;
  material.uniforms.uFade.value = fade;
}

/**
 * 共用的着色器片段。
 *
 * `forgeShade` 是这一层的核心：把 0..1 的强度映射成颜色。
 * **它做的是分层不是渐变** —— 见文件头第 2 条。
 */
const LIB = /* glsl */ `
  /**
   * 强度 → 颜色。四层，层间是硬边。
   *
   * 上一版这里是一条连续渐变，结果 NPR 量化后整条塌进一两档，
   * 层次彻底消失。硬边过渡（edge 很窄的 smoothstep）才跨得过档位。
   */
  vec3 forgeShade(float t, vec3 body, vec3 mid, vec3 core, vec3 hot, float edge) {
    vec3 c = mid;
    c = mix(c, body, smoothstep(0.18 - edge, 0.18 + edge, t));
    c = mix(c, core, smoothstep(0.52 - edge, 0.52 + edge, t));
    c = mix(c, hot,  smoothstep(0.86 - edge, 0.86 + edge, t));
    return c;
  }

  /**
   * 边缘啃噬：让任何几何边界不像几何。
   * 扰的是**阈值**不是颜色 —— 涂淡只会模糊，扰阈值才是缺口。
   */
  float forgeErode(float v, float amount, float scale) {
    return (snoise(vec3(v * scale, 0.0, 0.0)) * 0.6
          + snoise(vec3(v * scale * 2.7, 11.3, 0.0)) * 0.4) * amount;
  }

  /** 锥形收笔：任何长条都要有起收，等宽的读成管子。 */
  float forgeTaper(float t, float head, float tail) {
    float a = pow(clamp(t / max(tail, 1e-3), 0.0, 1.0), 0.65);
    float b = pow(clamp((1.0 - t) / max(head, 1e-3), 0.0, 1.0), 0.85);
    return a * b;
  }

  /**
   * 世界空间 billboard：宽度方向 = 切线 × 视线。
   *
   * ── 这里栽过一次，记下来 ──
   * ribbon 躺在地面上放射出去时，正对镜头的那几条**宽度方向恰好沿视线**，
   * 被投影压成 1px。我先去加宽（没用，只是让别的变成红斑），
   * 又改用屏幕空间偏移（更错：ribbon 朝镜头飞时屏幕长度被压 4 倍
   * 而宽度不变，长宽比整个倒过来）。
   * 正解是这个 —— 宽度**永远垂直于视线**。
   * 教训：**先修投影，再调宽度**。顺序反了会一直在错的旋钮上打转。
   */
  vec3 forgeWiden(vec3 worldPoint, vec3 tangent) {
    vec3 toEye = normalize(cameraPosition - worldPoint);
    vec3 wide = cross(tangent, toEye);
    float len = length(wide);
    if (len < 1e-4) {
      wide = cross(tangent, vec3(0.0, 1.0, 0.0));
      len = length(wide);
      if (len < 1e-4) wide = vec3(1.0, 0.0, 0.0);
    }
    return normalize(wide);
  }

  /** 分段线性值噪声 —— **保住尖角**。电必须用这个，smoothstep 会把角磨圆。 */
  float vnoise(float x, float seed) {
    float i = floor(x), f = x - i;
    return mix(hash11(i + seed), hash11(i + 1.0 + seed), f) * 2.0 - 1.0;
  }
`;

/**
 * @param opts.normal true = 正常混合（NormalBlending），false/省略 = 加法混合
 *
 * ── 为什么需要这个开关 ──
 * 加法混合把颜色**加**到背景上，所以它永远比背景亮、永远没有暗部。
 * 那对电和光是对的（它们本来就是在发光），对**烟、雾、尘**是错的 ——
 * 烟是靠**挡住背后的东西**存在的，加法混合下它反而把背后照亮了。
 *
 * 结果就是"一堆发光的红球"：软圆点 + 加法混合 + NPR 量化，
 * 三者叠在一起必然得到纯色发光圆盘。
 *
 * 上游六个技能的烟尘层**全部**是 `additive: false`，零例外。
 * 我一个都没这么做，所以红球出现在四个技能里。
 */
const mk = (pal, vert, frag, extra = {}, opts = {}) => new ShaderMaterial({
  uniforms: { ...base(pal), ...extra },
  vertexShader: vert,
  fragmentShader: frag,
  transparent: true,
  depthWrite: false,
  blending: opts.normal ? NormalBlending : AdditiveBlending,
  side: DoubleSide,
  toneMapped: false,
});

/* ══════════════════════════════════════════════════════════════════════
 * 1. 贴地环 —— 冲击环、预警圈、领域边界、余波
 * ══════════════════════════════════════════════════════════════════════ */

const RING_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uTime, u, uSeed, uReach, uThickness, uWobble, uGrow, uLift;
  varying float vBand, vAngle;
  ${noiseGLSL}
  void main() {
    float a = position.x; vBand = position.y; vAngle = a;
    /* 半径曲线：uGrow<1 时先快后慢（冲击波），=1 匀速，>1 先慢后快。
       线性推进读成"一个圆在匀速放大"，那是 UI 动画不是物理。 */
    float front = pow(clamp(u, 0.0, 1.0), uGrow) * uReach;
    // 粗细不均：三个频率叠加。全高频读成锯齿，全低频读成椭圆
    float wob = sin(a * TAU * 3.0 + uSeed) * 0.55
              + sin(a * TAU * 7.0 + uSeed * 2.3) * 0.30
              + snoise(vec3(a * 9.0, uSeed, 0.0)) * 0.35;
    float r = front * (1.0 + wob * uWobble) + (vBand - 0.75) * uThickness;
    float ang = a * TAU;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix
                * vec4(cos(ang) * r, uLift, sin(ang) * r, 1.0);
  }
`;

const RING_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity, uLines;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying float vBand, vAngle;
  ${noiseGLSL}
  ${LIB}
  void main() {
    /* **三条分离的细线**，不是一条渐变的宽带 —— 见文件头第 2 条。
       参考图里"环的四种做法"那张的绳绞状画的正是这个。 */
    float front = 1.0 - smoothstep(0.0, 0.15, abs(vBand - 0.78));
    float w1 = (1.0 - smoothstep(0.0, 0.085, abs(vBand - 0.52))) * 0.62 * uLines;
    float w2 = (1.0 - smoothstep(0.0, 0.055, abs(vBand - 0.32))) * 0.34 * uLines;
    float profile = max(front, max(w1, w2));
    profile *= smoothstep(0.0, 0.3, vBand + forgeErode(vAngle * 6.0 + uSeed, 0.22, 4.0));

    float run = snoise(vec3(vAngle * 14.0, uTime * 1.6 + uSeed, 0.0)) * 0.5 + 0.5;
    float t = profile * (0.58 + 0.42 * run);
    float punch = smoothstep(0.0, 0.10, u) * (1.0 - smoothstep(0.4, 1.0, u));
    t *= (0.4 + 0.85 * punch);
    if (t < 0.02) discard;
    gl_FragColor = vec4(forgeShade(t * 1.3, uBody, uMid, uCore, uHot, 0.05) * uIntensity,
                        clamp(t * 1.6, 0.0, 1.0) * uFade);
  }
`;

export const createRingMaterial = (pal = "bone", o = {}) => mk(pal, RING_V, RING_F, {
  uReach: { value: o.reach ?? 4.2 },
  uThickness: { value: o.thickness ?? 1.5 },
  uWobble: { value: o.wobble ?? 0.13 },
  uGrow: { value: o.grow ?? 0.5 },      // 0.5 = sqrt，冲击波
  uLift: { value: o.lift ?? 0.05 },
  uLines: { value: o.lines ?? 1 },
}, { normal: !!o.normal });

/* ══════════════════════════════════════════════════════════════════════
 * 2. 束 —— 电弧、藤、流线、拖尾、焰舌
 *
 * 这是最通用的一个：形状全靠 uMode 分支。
 * 分支而不是四个材质，是因为它们的**顶点管线完全一样**
 * （参数 → 骨架点 → billboard 加宽），只有骨架的算法不同。
 * ══════════════════════════════════════════════════════════════════════ */

const STRAND_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uTime, u, uSeed, uCount, uMode;
  uniform float uReach, uWidth, uSpread, uJitter, uSag, uCurl;
  uniform vec3 uFrom, uTo;
  attribute float aStrand;
  varying float vT, vSide, vStrand, vLife;
  ${noiseGLSL}
  ${LIB}

  /** 一条束在参数 t 处的位置（局部空间）。 */
  vec3 strandAt(float t, float id) {
    float seed = id * 7.31 + uSeed;

    if (uMode < 0.5) {
      /* ── 模式 0：电弧 ── 从 uFrom 到 uTo 的折线。
         **分段线性**噪声保住尖角 —— 上游原话：
         "the corners are the entire reason it reads as lightning". */
      vec3 axis = mix(uFrom, uTo, t);
      axis.y += sin(t * 3.14159) * uSag;
      float amp = uJitter * sin(t * 3.14159);   // 两端收拢
      vec2 k = vec2(0.0);
      float a = 1.0, f = 4.0;
      for (int i = 0; i < 4; i++) {
        k.x += a * vnoise(t * f + uTime * 6.0, seed + float(i) * 13.0);
        k.y += a * vnoise(t * f + uTime * 5.1, seed + 71.3 + float(i) * 13.0);
        a *= 0.55; f *= 2.0;
      }
      vec3 dir = normalize(uTo - uFrom + vec3(1e-5));
      vec3 n1 = normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5));
      vec3 n2 = cross(dir, n1);
      float fan = (id / max(uCount, 1.0) - 0.5) * uSpread * t;
      return axis + (n1 * (k.x * amp + fan) + n2 * (k.y * amp));
    }

    if (uMode < 1.5) {
      /* ── 模式 1：焰舌 ── 从原点向外发散，被卷曲噪声推歪。
         方向用黄金角铺满球面：随机会结块，某些方向密某些稀。 */
      float phi = acos(1.0 - 2.0 * (id + 0.5) / max(uCount, 1.0));
      float theta = id * 2.39996;
      vec3 dir = normalize(vec3(sin(phi) * cos(theta), cos(phi) * 0.7 + 0.3, sin(phi) * sin(theta)));
      vec3 curl = vec3(
        snoise(dir * 2.4 + vec3(uTime * 1.3, 0.0, seed)),
        snoise(dir * 2.4 + vec3(0.0, uTime * 1.5, seed + 3.1)),
        snoise(dir * 2.4 + vec3(seed + 7.7, 0.0, uTime * 1.1)));
      float len = uReach * (0.45 + hash11(seed * 5.9) * 0.55);
      return dir * (t * len) + curl * (t * t * len * uCurl);
    }

    if (uMode < 2.5) {
      /* ── 模式 2：螺旋 ── 半径收缩 + 角度增加。
         两者一起变才是螺旋：只收半径是"落下"，只转角度是"绕圈"。
         角速度和半径倒数挂钩 —— 角动量守恒的直觉，"绞"的手感来源。 */
      float r0 = uReach * (0.55 + hash11(seed) * 0.45);
      float a0 = (id / max(uCount, 1.0)) * TAU;
      float r = r0 * (1.0 - 0.94 * u);
      float swirl = t * (2.6 + 1.8 * (1.0 - r / max(r0, 1e-3)));
      float ang = a0 + swirl * (1.0 + u * 1.4);
      float h = (0.3 + hash11(seed * 3.9) * 0.8) * (1.0 - t);
      return vec3(cos(ang) * r, h, sin(ang) * r);
    }

    /* ── 模式 3：藤 ── 从地面窜出并缠绕。
       低频摆动 + 沿轴螺旋，末端收紧（uCurl 当收紧量用）。 */
    float a0 = (id / max(uCount, 1.0)) * TAU + hash11(seed) * 0.5;
    float grip = uCurl;                       // 0 松 1 紧
    float r = uReach * (1.0 - grip * 0.72) * (1.0 - t * 0.55);
    float ang = a0 + t * 5.5 + uTime * 0.4;
    float wob = snoise(vec3(t * 3.0, seed, uTime * 0.8)) * 0.35 * (1.0 - grip);
    return vec3(cos(ang) * (r + wob), t * uReach * 1.15, sin(ang) * (r + wob));
  }

  void main() {
    float t = position.x; vSide = position.y; vT = t; vStrand = aStrand;

    /* 每条各自的生灭：统一周期的话所有条同起同落，整团在呼吸，读成一个球。 */
    float ph = hash11(aStrand * 3.7 + uSeed);
    float rate = 0.75 + hash11(aStrand * 5.3) * 0.9;
    vLife = uMode > 0.5 && uMode < 1.5
      ? pow(fract(u * rate * 2.4 + ph), 0.35) * (1.0 - smoothstep(0.55, 1.0, fract(u * rate * 2.4 + ph)))
      : 1.0;

    vec3 p1 = strandAt(t, aStrand);
    vec3 p2 = strandAt(clamp(t + 0.045, 0.0, 1.0), aStrand);
    vec4 w1 = modelMatrix * vec4(p1, 1.0);
    vec4 w2 = modelMatrix * vec4(p2, 1.0);
    vec3 tangent = normalize(w2.xyz - w1.xyz + vec3(1e-5));
    vec3 wide = forgeWiden(w1.xyz, tangent);
    float w = uWidth * forgeTaper(t, 0.4, 0.16) * vLife;
    gl_Position = projectionMatrix * viewMatrix * vec4(w1.xyz + wide * (vSide * w), 1.0);
  }
`;

const STRAND_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity, uMode;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying float vT, vSide, vStrand, vLife;
  ${noiseGLSL}
  ${LIB}
  void main() {
    float across = 1.0 - abs(vSide);
    /* 沿束的强度分布。电弧和光是**中间亮两端收**，
       焰舌和藤是**根部亮梢部弱**（能量来自根）。 */
    float along = uMode < 0.5
      ? (0.55 + 0.45 * sin(vT * 3.14159))
      : (1.0 - pow(clamp(vT, 0.0, 1.0), 0.75));
    float flick = snoise(vec3(vT * 7.0, vStrand * 2.3, uTime * 4.0 + uSeed)) * 0.5 + 0.5;
    float t = across * along * mix(0.6, 1.0, flick) * vLife;
    if (t < 0.03) discard;
    gl_FragColor = vec4(forgeShade(t * 1.25, uBody, uMid, uCore, uHot, 0.045) * uIntensity,
                        clamp(t * 1.5, 0.0, 1.0) * uFade);
  }
`;

/** @param mode 0=电弧 1=焰舌 2=螺旋 3=藤 */
export const createStrandMaterial = (pal = "arc", o = {}) => mk(pal, STRAND_V, STRAND_F, {
  uCount: { value: o.count ?? 16 },
  uMode: { value: o.mode ?? 0 },
  uReach: { value: o.reach ?? 3 },
  uWidth: { value: o.width ?? 0.12 },
  uSpread: { value: o.spread ?? 0.8 },
  uJitter: { value: o.jitter ?? 0.5 },
  uSag: { value: o.sag ?? 0 },
  uCurl: { value: o.curl ?? 0.4 },
  uFrom: { value: o.from ?? new Vector3(0, 1, 0) },
  uTo: { value: o.to ?? new Vector3(0, 1, 6) },
});

/* ══════════════════════════════════════════════════════════════════════
 * 3. 地面盘 —— 裂纹、焦痕、霜壳、预警圈、腐蚀
 * ══════════════════════════════════════════════════════════════════════ */

const DISC_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uRadius, u;
  varying float vR, vA;
  void main() {
    vA = position.x; vR = position.y;
    float ang = vA * TAU, r = vR * uRadius;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix
                * vec4(cos(ang) * r, 0.02, sin(ang) * r, 1.0);
  }
`;

const DISC_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity, uMode, uFill, uHold;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying float vR, vA;
  ${noiseGLSL}
  ${LIB}
  void main() {
    /* 放射裂纹：**角向高频、径向低频** —— 沿角度变化剧烈、沿半径几乎不变，
       结果就是从中心射出去的线。反过来采样会得到同心圆。 */
    float crack = pow(snoise(vec3(vA * 42.0, vR * 1.2, uSeed)) * 0.5 + 0.5, 3.5);
    float disc = 1.0 - smoothstep(0.55, 1.0, vR + forgeErode(vA * 7.0 + uSeed, 0.16, 3.0));

    float t;
    if (uMode < 0.5) {
      // 裂纹 / 焦痕：中心最烫向外冷
      t = disc * (crack * 0.75 + 0.25) * (1.0 - pow(vR, 0.8));
    } else if (uMode < 1.5) {
      // 预警圈：只有一道边，中间空 —— 它要能看清底下站着谁
      float edge = 1.0 - smoothstep(0.0, 0.06, abs(vR - 0.92));
      float sweep = step(fract(vA - u * 0.8), 0.5);   // 转动的缺口
      t = edge * mix(0.45, 1.0, sweep);
    } else {
      // 霜壳 / 腐蚀：**从中心向外生长**，生长边缘最亮
      float grow = clamp(u * 1.25, 0.0, 1.0);
      float shell = 1.0 - smoothstep(grow - 0.12, grow, vR);
      float lip = 1.0 - smoothstep(0.0, 0.09, abs(vR - grow));
      t = disc * (shell * uFill * (0.35 + 0.3 * crack) + lip * 0.9);
    }
    // 普通冲击层随自己的推进消退；残留层把生灭交给统一的 uFade。
    t *= mix(1.0 - smoothstep(0.45, 1.0, u), 1.0, uHold);
    if (t < 0.02) discard;
    gl_FragColor = vec4(forgeShade(t * 1.15, uBody, uMid, uCore, uHot, 0.06) * uIntensity,
                        clamp(t * 1.35, 0.0, 1.0) * uFade);
  }
`;

/** @param mode 0=裂纹 1=预警圈 2=生长的壳 */
export const createDiscMaterial = (pal = "ash", o = {}) => mk(pal, DISC_V, DISC_F, {
  uRadius: { value: o.radius ?? 3.2 },
  uMode: { value: o.mode ?? 0 },
  uFill: { value: o.fill ?? 1 },
  uHold: { value: o.hold ? 1 : 0 },
});

/* ══════════════════════════════════════════════════════════════════════
 * 4. 光柱 / 管 —— 光矛、星落的垂线、水浪体
 * ══════════════════════════════════════════════════════════════════════ */

const TUBE_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uTime, u, uSeed, uLength, uRadius, uTravel, uMode;
  varying float vT, vA, vProfile;
  ${noiseGLSL}
  ${LIB}
  void main() {
    float t = position.x, a = position.y; vT = t; vA = a;
    float prof;
    if (uMode < 0.5) {
      // 光柱：等粗，两端略收
      prof = forgeTaper(t, 0.12, 0.08);
    } else {
      // 纺锤：中段最粗，尖端收成实心尖
      prof = pow(sin(clamp(t, 0.0, 1.0) * 3.14159), 0.62) * (1.0 - smoothstep(0.88, 1.0, t));
    }
    vProfile = prof;
    // 沿流向拉长的噪声 —— **不能有折角**，会拐的光束就成了闪电
    float ripple = snoise(vec3(t * 2.2 - uTime * 3.5, a * 4.0, uSeed)) * 0.1;
    float r = uRadius * prof * (1.0 + ripple);
    float ang = a * TAU;
    float z = t * uLength + uTravel;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix
                * vec4(cos(ang) * r, sin(ang) * r, z, 1.0);
  }
`;

const TUBE_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying float vT, vA, vProfile;
  ${noiseGLSL}
  ${LIB}
  void main() {
    // 沿流向的条纹。横纹会把柱子切成一节节，读成蓄力条
    float streak = snoise(vec3(vT * 3.0 - uTime * 4.0, vA * 9.0, uSeed)) * 0.5 + 0.5;
    float t = (0.5 + 0.5 * pow(clamp(vT, 0.0, 1.0), 1.6)) * (0.62 + 0.38 * streak);
    t *= smoothstep(0.0, 0.06, vProfile);
    if (t < 0.03) discard;
    gl_FragColor = vec4(forgeShade(t * 1.3, uBody, uMid, uCore, uHot, 0.05) * uIntensity,
                        clamp(t * 1.5, 0.0, 1.0) * uFade);
  }
`;

/** @param mode 0=等粗光柱 1=纺锤 */
export const createTubeMaterial = (pal = "arc", o = {}) => mk(pal, TUBE_V, TUBE_F, {
  uLength: { value: o.length ?? 6 },
  uRadius: { value: o.radius ?? 0.3 },
  uTravel: { value: o.travel ?? 0 },
  uMode: { value: o.mode ?? 0 },
});

/* ══════════════════════════════════════════════════════════════════════
 * 5. 精灵点 —— 蜂群、孢子、火星、气泡、雪
 * ══════════════════════════════════════════════════════════════════════ */

const SPRITE_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uTime, u, uSeed, uCount, uMode, uReach, uSize, uRise;
  attribute float aIndex;
  varying float vLife, vIdx;
  varying vec2 vQuad;
  ${noiseGLSL}
  void main() {
    vQuad = position.xy; vIdx = aIndex;
    float seed = aIndex * 9.13 + uSeed;
    float ph = hash11(seed);
    float local = fract(u * (0.8 + hash11(seed * 2.1) * 0.7) + ph);
    vLife = sin(local * 3.14159);

    vec3 p;
    if (uMode < 0.5) {
      /* 蜂群：整体有方向 + 个体乱窜。
         只有整体方向读成弹幕，只有乱窜读成雾 —— 两个都要。 */
      float swarm = u * uReach;
      p = vec3(
        snoise(vec3(seed, uTime * 1.6, 0.0)) * 1.1,
        1.2 + snoise(vec3(0.0, seed, uTime * 1.4)) * 0.8,
        swarm + snoise(vec3(uTime * 1.5, 0.0, seed)) * 1.1);
    } else if (uMode < 1.5) {
      // 上升的火星 / 气泡
      float ang = hash11(seed * 3.3) * TAU;
      float rad = uReach * sqrt(hash11(seed * 5.7)) * local;
      p = vec3(cos(ang) * rad, local * uRise, sin(ang) * rad);
    } else {
      // 下落的雪 / 灰
      float ang = hash11(seed * 3.3) * TAU;
      float rad = uReach * sqrt(hash11(seed * 5.7));
      p = vec3(cos(ang) * rad, uRise * (1.0 - local), sin(ang) * rad);
    }

    vec4 world = modelMatrix * vec4(p, 1.0);
    // 面向镜头的四边形
    vec3 right = normalize(vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]));
    vec3 up    = normalize(vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]));
    float s = uSize * (0.5 + hash11(seed * 7.1)) * vLife;
    gl_Position = projectionMatrix * viewMatrix
                * vec4(world.xyz + right * (vQuad.x * s) + up * (vQuad.y * s), 1.0);
  }
`;

const SPRITE_F = /* glsl */ `
  uniform float uTime, uFade, uIntensity, uShape;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying float vLife, vIdx;
  varying vec2 vQuad;
  ${noiseGLSL}
  ${LIB}
  void main() {
    /* ── 粒子不能是纯圆球 ──
     * 实拍里一堆完美的圆球是"没设计感"最直接的来源：真实的火星、
     * 碎屑、水花没有一个是正圆的。三种形状按用途分：
     *   0 软点  —— 雾、烟。圆但边缘极软，看不出轮廓
     *   1 碎片  —— 火星、碎屑、灰。**多边形**，每个转角不同
     *   2 拉丝  —— 水滴、飞溅。沿一个方向拉长
     * 这一条改完之后 22 个技能的粒子层全部受益，因为它们共用这个材质。 */
    float d = length(vQuad);
    float t;

    if (uShape < 0.5) {
      /* 烟 / 雾 / 尘：**fbm 侵蚀过的团**，不是圆点。
         上游 ParticleShape.SMOKE 的做法 ——
             smoothstep(1.0, 0.05, d + fbm3(...) * 0.42)
         关键在噪声加在**距离**上而不是乘在亮度上：
         加在距离上，边界本身被啃出缺口；乘在亮度上只是把圆点涂花，
         轮廓还是正圆。这两者的差别就是"烟"和"发光球"的差别。
         噪声里带 uTime，所以团在自己翻腾，不是一张静止的贴图。 */
      float n = fbm3(vec3(vQuad * 1.6, vIdx * 21.0 + uTime * 0.25));
      t = smoothstep(1.0, 0.05, d + n * 0.42) * vLife * 0.9;
    } else if (uShape < 1.5) {
      /* 碎片：把圆的半径按角度扰动 —— 得到不规则多边形。
         每个实例的扰动相位不同（vIdx），所以没有两片一样。 */
      float ang = atan(vQuad.y, vQuad.x);
      float wob = 0.62 + 0.38 * (snoise(vec3(cos(ang) * 2.0, sin(ang) * 2.0, vIdx * 3.7)) * 0.5 + 0.5);
      if (d > wob) discard;
      // 边缘硬：碎片有明确的轮廓，不是雾
      t = smoothstep(wob, wob * 0.45, d) * vLife;
    } else {
      // 拉丝：竖直方向拉长，横向收窄
      vec2 q = vec2(vQuad.x * 2.6, vQuad.y * 0.75);
      float dd = length(q);
      if (dd > 1.0) discard;
      t = (1.0 - dd * dd) * vLife;
    }

    if (t < 0.03) discard;

    if (uShape < 0.5) {
      /* 烟走**正常混合**，所以这里不能再用 forgeShade 的四段发光 ——
         那套映射是给"在发光的东西"用的，t 高就往热色走。
         烟不发光，它只有**明度**：厚的地方接近本体色（近白），
         薄的地方靠 alpha 变透明。这样它才会挡住背后的东西，
         而不是把背后照亮。

         ── 薄处**不能压暗** ──
         直觉是"薄=淡=暗"，但正常混合下"淡"已经由 alpha 表达了；
         再把颜色也压暗，薄边就成了一圈脏灰。ash.mid 是 #7d736b，
         再乘 0.55 直接掉进 NPR 最低那一档，实拍出来是烟周围镶了圈污渍。
         正确做法：**颜色几乎不变，只让 alpha 变** —— 真实的雾也是这样，
         薄雾和浓雾是同一个白，区别只在你能透过它看到多少。 */
      vec3 smoke = mix(uMid, uBody, smoothstep(0.05, 0.6, t));
      smoke = mix(smoke, uCore, smoothstep(0.85, 1.0, t) * 0.3);
      gl_FragColor = vec4(smoke * uIntensity, clamp(t * 1.15, 0.0, 1.0) * uFade);
      return;
    }

    gl_FragColor = vec4(forgeShade(t * 1.4, uBody, uMid, uCore, uHot, 0.05) * uIntensity,
                        clamp(t * 1.3, 0.0, 1.0) * uFade);
  }
`;

/** @param mode 0=蜂群 1=上升 2=下落 */
export const createSpriteMaterial = (pal = "porcelain", o = {}) => mk(pal, SPRITE_V, SPRITE_F, {
  uCount: { value: o.count ?? 48 },
  uMode: { value: o.mode ?? 1 },
  uReach: { value: o.reach ?? 2.5 },
  uSize: { value: o.size ?? 0.12 },
  uRise: { value: o.rise ?? 3 },
  /** 0 = 烟团（fbm 侵蚀，正常混合）　1 = 碎片（火星/碎屑）　2 = 拉丝（水滴） */
  uShape: { value: o.shape ?? 1 },
  // 烟团**必须**走正常混合，理由见 mk 的注释。这一条是自动的，不给调用方选。
}, { normal: (o.shape ?? 1) < 0.5 });


/* ══════════════════════════════════════════════════════════════════════
 * 7. 雾幕 —— 开放的贴地薄纱
 *
 * 这不是球壳，也不是一堆 sprite：几条宽 ribbon 沿地面向外铺开，
 * 每条有自己的层高、翻卷和侵蚀边。正常混合让它真正遮挡背景，
 * fbm 只侵蚀边界，不拿来做一张"红色噪声贴图"。
 * ══════════════════════════════════════════════════════════════════════ */

const VEIL_V = /* glsl */ `
  #define TAU 6.283185307179586
  uniform float uTime, u, uSeed, uReach, uHeight, uWidth, uLift;
  uniform float uLayers, uTurbulence, uSpeed, uGrowEnd, uLayerSpread, uFadeStart;
  attribute float aVeil;
  varying vec2 vVeil;
  varying float vLayer, vFold, vEnabled, vAngle;
  ${noiseGLSL}

  void main() {
    float id = aVeil;
    float t = position.x;
    float side = position.y;
    vEnabled = step(id + 0.5, uLayers);
    float layer = clamp(id / max(uLayers - 1.0, 1.0), 0.0, 1.0);
    float phase = id * 2.39996 + uSeed * 0.017;
    float growth = smoothstep(0.0, max(uGrowEnd, 0.01), u);
    float front = pow(clamp(growth, 0.0, 1.0), 0.72);

    /* 每个实例是一圈完整的竖向雾纱。多圈不同半径的雾纱互相遮挡，
       形成厚雾，而不是从中心放射出去的扇形三角片。 */
    float angle = t * TAU + uTime * uSpeed * (0.025 + layer * 0.045);
    float cx = cos(angle), cz = sin(angle);
    float band = mix(0.18, 1.0, pow(layer, 0.78)) * uLayerSpread;
    float radialNoise = snoise(vec3(cx * 1.8, cz * 1.8,
      id * 0.37 + uTime * uSpeed + uSeed));
    float radial = uReach * front * band
                 + radialNoise * uTurbulence * (0.07 + uReach * 0.025);

    float fold = snoise(vec3(cx * 2.1 + phase, cz * 2.1 - phase,
      uTime * uSpeed * 1.35 + id * 0.19));
    float settle = smoothstep(uFadeStart, 1.0, u);
    float riseMask = pow(clamp(fold * 0.5 + 0.5, 0.0, 1.0), 2.2)
                   * (0.45 + 0.55 * layer);
    float baseY = 0.08 + pow(layer, 1.28) * uHeight * 0.58;
    float halfHeight = uWidth * mix(0.34, 0.62, layer);
    float y = baseY + side * halfHeight
            + fold * uHeight * (0.045 + 0.12 * layer)
            + settle * uLift * riseMask * (0.30 + 0.92 * max(side, 0.0));

    vec3 p = vec3(cx * radial, y, cz * radial);
    vVeil = vec2(t, side);
    vLayer = layer;
    vFold = fold;
    vAngle = angle;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0);
  }
`;

const VEIL_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity;
  uniform float uGrowEnd, uFadeStart, uErosion, uErodeScale;
  uniform float uStrata, uStrataScale, uOpacity, uSpeed;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying vec2 vVeil;
  varying float vLayer, vFold, vEnabled, vAngle;
  ${noiseGLSL}

  void main() {
    if (vEnabled < 0.5) discard;
    float t = vVeil.x;
    float side = vVeil.y;
    float growth = smoothstep(0.0, max(uGrowEnd, 0.01), u);
    float settle = smoothstep(uFadeStart, 1.0, u);
    float retreat = 1.0 - smoothstep(uFadeStart, 1.0, u) * 0.58;

    // 中心保持连续，只让上下边缘被 fbm 咬开，避免透明三角形显出网格。
    float cx = cos(vAngle), cz = sin(vAngle);
    float grain = fbm3(vec3(cx * uErodeScale, cz * uErodeScale,
      vLayer * 11.0 + side * 0.65 + uTime * uSpeed * 0.65));
    float ragged = abs(side) + (grain - 0.50) * uErosion * 1.15;
    float body = smoothstep(1.04, 0.52, ragged);
    float innerMist = smoothstep(0.10, 0.62, grain + 0.18);
    float density = body * mix(1.0, innerMist, uErosion * 0.30)
                  * growth * retreat;

    // 收尾把完整雾幕撕成几段，只留下会抬升的薄缕。
    float breakup = smoothstep(-0.18, 0.62,
      snoise(vec3(cx * 2.7, cz * 2.7,
        vLayer * 13.0 + uTime * uSpeed * 0.5 + uSeed)));
    density *= mix(1.0, breakup * (0.48 + 0.52 * max(vFold, 0.0)), settle);

    // 水平层理：不是彩色裂缝，而是雾的厚薄带。
    float strata = smoothstep(-0.55, 0.62,
      snoise(vec3(cx * uStrataScale, cz * uStrataScale,
        side * 0.9 + vLayer * 7.0 + uTime * uSpeed * 0.55)));
    density *= mix(1.0 - uStrata, 1.0, strata);
    if (density < 0.018) discard;

    vec3 color = mix(uMid, uBody, smoothstep(0.12, 0.62, density));
    color = mix(color, uHot, smoothstep(0.82, 1.0, density) * 0.10);
    // 只用冷白灰；红色不参与雾幕。存在感来自遮挡，不来自自发光。
    gl_FragColor = vec4(color * uIntensity,
      clamp(density * uOpacity, 0.0, 0.88) * uFade);
  }
`;

export const createVeilMaterial = (pal = "mist", o = {}) => mk(pal, VEIL_V, VEIL_F, {
  uReach: { value: o.reach ?? 4.8 },
  uHeight: { value: o.height ?? 1.2 },
  uWidth: { value: o.width ?? 0.9 },
  uLift: { value: o.lift ?? 1.6 },
  uLayers: { value: o.layers ?? 20 },
  uTurbulence: { value: o.turbulence ?? 0.52 },
  uSpeed: { value: o.speed ?? 0.35 },
  uGrowEnd: { value: o.growEnd ?? 0.46 },
  uFadeStart: { value: o.fadeStart ?? 0.72 },
  uLayerSpread: { value: o.layerSpread ?? 1.0 },
  uErosion: { value: o.erosion ?? 0.22 },
  uErodeScale: { value: o.erodeScale ?? 4.2 },
  uStrata: { value: o.strata ?? 0.26 },
  uStrataScale: { value: o.strataScale ?? 10.0 },
  uOpacity: { value: o.opacity ?? 0.72 },
}, { normal: true });

const SHELL_V = /* glsl */ `
  uniform float uTime, u, uSeed, uRadius, uDisplace;
  varying vec3 vNormalW, vLocal;
  varying float vDisp;
  ${noiseGLSL}
  void main() {
    // 翻腾的表面：噪声沿法线推，随时间滚动
    vec3 np = normal * 2.2 + vec3(uSeed * 13.0) - vec3(0.0, uTime * 0.8, 0.0);
    float n = fbm4(np);
    vDisp = n;
    vec3 p = normal * uRadius * (1.0 + n * uDisplace);
    vLocal = p;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SHELL_F = /* glsl */ `
  uniform float uTime, u, uSeed, uFade, uIntensity, uRim;
  uniform vec3 uBody, uMid, uCore, uGlow, uHot;
  varying vec3 vNormalW, vLocal;
  varying float vDisp;
  ${noiseGLSL}
  ${LIB}
  void main() {
    vec3 V = normalize(cameraPosition - vLocal);
    // 菲涅耳：边缘亮 —— 这是"壳"而不是"球"的关键
    float fres = pow(1.0 - abs(dot(normalize(vNormalW), V)), 2.4);
    float t = (0.28 + 0.72 * fres * uRim) * (0.6 + 0.4 * (vDisp * 0.5 + 0.5));
    t *= (1.0 - smoothstep(0.5, 1.0, u));
    if (t < 0.03) discard;
    gl_FragColor = vec4(forgeShade(t * 1.3, uBody, uMid, uCore, uHot, 0.05) * uIntensity,
                        clamp(t * 1.2, 0.0, 1.0) * uFade);
  }
`;

export const createShellMaterial = (pal = "arc", o = {}) => mk(pal, SHELL_V, SHELL_F, {
  uRadius: { value: o.radius ?? 1.5 },
  uDisplace: { value: o.displace ?? 0.22 },
  uRim: { value: o.rim ?? 1 },
});
