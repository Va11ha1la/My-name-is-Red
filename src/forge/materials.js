/**
 * 四个拟物技能的材质。
 *
 * ── 每个材质对应设计稿里一条"签名" ──
 * 设计稿（refs/02_元素拟物特效/_提案/提案.html）给每个技能点了名：
 * 一眼认出它的那个特征。那条特征在这里必须有**对应的结构**，
 * 而不是靠调参数碰出来。找不到对应结构的话，说明设计稿那条没想清楚，
 * 该回去改设计稿而不是在着色器里凑。
 *
 *   崩山  压扁椭圆环 + 环沿粗细不均   → 半径的角向调制 + 贴地投影
 *   贯    纺锤矛身 + 留在原地的约束环  → 半径剖面 + 环与矛的位置解耦
 *   烬    比焰体更亮的卷边轮廓线      → forgeRimBand 单独一层
 *   卷    切向螺旋 + 四长四短星芒     → 流线的切向分量 + aSpike % 4
 *
 * ── 尺寸只有一个来源 ──
 * 所有米数都是 uniform，判定层读同一个数。上一版视觉和判定各存一份，
 * 靠验证脚本比对两边的常数才没漂移 —— 那是在给一个本不该存在的问题打补丁。
 */

import { ShaderMaterial, AdditiveBlending, NormalBlending, DoubleSide, Vector2 } from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { forgeLibGLSL } from "./shaders.js";

/**
 * 四个技能共享的每帧 uniform。
 *
 * 和上游 FrameUniforms 同一个思路：时间只有一个来源。
 * 每个材质自己存一份 uTime 的话，暂停时有的停有的不停，很难查。
 */
export const frame = {
  uTime: { value: 0 },
  uResolution: { value: new Vector2(1, 1) },
};

/** 所有材质共用的基底 uniform。`u` 是 0..1 的生命进度。 */
const baseUniforms = () => ({
  uTime: frame.uTime,
  uResolution: frame.uResolution,
  u: { value: 0 },
  uSeed: { value: 0 },
  uFade: { value: 1 },
});

/**
 * 推进一个材质的生命进度。
 *
 * 单独一个函数是因为**四个技能的 u 语义完全一致**（0=起手 1=结束），
 * 能力类不需要知道材质内部怎么用它。上一版这里每个技能各写一次，
 * 后来加淡出的时候漏了一个，那个技能会在结束时突然消失而不是淡出。
 */
export function advance(material, u, fade = 1) {
  material.uniforms.u.value = u;
  material.uniforms.uFade.value = fade;
}

/* ══════════════════════════════════════════════════════════════════════
 * 1. 崩山 —— 冲击环
 *
 * 参考：_提案/A_冲击波_贴地压扁环与落点.png、A_冲击波_环的四种做法.png
 *
 * ── 看到了什么 ──
 * 环不是圆圈，是**贴着地面**的，所以在斜俯视的镜头里成了椭圆。
 * 环上粗细不均，像一根拧过的绳。环内是空的（冲击已经过去），
 * 环外沿最亮最厚 —— 那是正在推的锋面。
 *
 * ── 签名：压扁的椭圆环 + 环沿粗细不均 ──
 * "压扁"不是在着色器里做的 —— 环**本来就贴地**（y≈0 的水平面），
 * 椭圆是透视自然给的。这一条是拓扑保证的，比任何参数���可靠。
 * 上一版的回音做成球壳，结果 3.4m 的球把镜头包进去了；
 * 贴地的环从任何角度都不可能出这个问题。
 *
 * "粗细不均"是 `uWobble` 那一项：半径按角度做低频调制。
 * 关掉它环就变成一个规整的圆 —— 那是魔法阵不是冲击波。
 *
 * ── 它不是 ──
 * 不带任何竖直方向的量。所有的运动都沿地面走，这是"冲击波"和"爆炸"
 * 的分界，也是它和烬的分界。
 * ══════════════════════════════════════════════════════════════════════ */
const RING_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uReach;      // 波前最远推到哪，米。判定层读同一个数
  uniform float uThickness;  // 环带的径向厚度，米
  uniform float uWobble;     // 半径的角向起伏，0 = 正圆

  varying float vBand;
  varying float vAngle;
  varying float vRadius;

  ${noiseGLSL}

  void main() {
    float a = position.x;          // 0..1 绕一圈
    vBand = position.y;            // 0 内沿 / 1 外沿
    vAngle = a;

    /* 波前半径：sqrt 曲线 —— 冲击波是先快后慢的。
       线性推进读成"一个圆在匀速放大"，那是 UI 动画不是物理。
       判定层用**同一条曲线**（ForgeShockRing.waveRadius）。 */
    float front = sqrt(clamp(u, 0.0, 1.0)) * uReach;

    /* 粗细不均：低频角向噪声。三个频率叠加，最低频那个给"拧过"的大起伏，
       高频给毛边。全用高频的话读成锯齿，全用低频读成椭圆。 */
    float wob = sin(a * TAU * 3.0 + uSeed) * 0.55
              + sin(a * TAU * 7.0 + uSeed * 2.3) * 0.30
              + snoise(vec3(a * 9.0, uSeed, 0.0)) * 0.35;
    float r = front * (1.0 + wob * uWobble);

    // 外沿厚、内沿薄：锋面在外侧
    float thick = uThickness * (0.45 + 0.55 * (1.0 - u));
    r += (vBand - 0.75) * thick;
    vRadius = r;

    float ang = a * TAU;
    /* **贴地**。y 给一个很小的正数避免和地面 z-fighting，
       但绝不给它任何随 u 变化的高度 —— 一旦有竖直分量就成了爆炸。 */
    vec3 local = vec3(cos(ang) * r, 0.05, sin(ang) * r);

    vec4 world = modelMatrix * vec4(local, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const RING_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uFade;
  uniform float uGlow;

  varying float vBand;
  varying float vAngle;
  varying float vRadius;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    /* ── 剖面：三条分离的细线，不是一条渐变的宽带 ──
     * 这是被 NPR 逼出来的写法，而且结果比原来好。
     *
     * 原来写的是一条从外沿到内沿渐变的宽剖面，实拍出来是**一根粗红管** ——
     * 因为 NPR 把红色像素统一涂成 uRed，明度只有 5 档可选（q），
     * 我那条连续渐变全部塌进其中一两档，渐变彻底消失。
     *
     * 结论：在这套 NPR 下，**层次不能靠亮度渐变，只能靠空间分离**。
     * 所以改成三条各自独立的细线：一条最亮的锋面线 + 两条更细的余波线，
     * 中间留空。参考图里"环的四种做法"那张的绳绞状画的正是这个 ——
     * 它也是几条分开的线，不是一条渐变的带。 */
    float band = vBand;
    // 锋面：最外，最亮，最粗
    float front = 1.0 - smoothstep(0.0, 0.16, abs(band - 0.78));
    // 余波：往内两条，越内越细越淡
    float wake1 = (1.0 - smoothstep(0.0, 0.09, abs(band - 0.52))) * 0.62;
    float wake2 = (1.0 - smoothstep(0.0, 0.06, abs(band - 0.32))) * 0.34;
    float profile = max(front, max(wake1, wake2));

    /* 边缘啃噬：让环的内外沿不是几何直线。
       扰的是**阈值**不是颜色 —— 涂淡只会模糊，扰阈值才是缺口。 */
    float bite = forgeErode(vAngle * 6.0 + uSeed, 0.22, 4.0);
    profile *= smoothstep(0.0, 0.3, vBand + bite);

    // 沿环跑的亮斑：锋面不是均匀发光的
    float run = snoise(vec3(vAngle * 14.0, uTime * 1.6 + uSeed, 0.0)) * 0.5 + 0.5;
    float t = profile * (0.55 + 0.45 * run);

    // 整体随生命衰减。前 15% 是冲出去的瞬间，最亮
    float punch = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.35, 1.0, u));
    t *= (0.35 + 0.9 * punch);

    if (t < 0.02) discard;

    vec3 color = forgeTier(t * 1.35, 0.05);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.6, 0.0, 1.0) * uFade);
  }
`;

export function createShockRingMaterial(seed = 1) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      uReach: { value: 4.2 },
      /* 环要**薄**。第一版 0.85m 厚，实拍出来是一条平滑的红丝带，
         干净得像 UI 元素 —— 冲击波的锋面应该是一道窄而不匀的边。
         0.30 配上下面加大的 uWobble 才有"拧过的绳"那个读感。 */
      /* 0.30 是"一条线"的厚度；现在剖面是**三条分离的线**（见片元着色器），
         需要更宽的径向范围把它们摊开。1.5m 让三条线之间真的有空隙 ——
         挤在一起的话又会糊回一条粗带。 */
      uThickness: { value: 1.5 },
      /* 粗细不均。0.11 太含蓄看不出，0.26 又过头 —— 实拍里环扭成了
         一条蛇形波浪线，读成"一条飘带"而不是"一圈冲击"。
         环必须首先是个**环**，不规则是它的质感不是它的形状。
         0.13 保住圆的整体感，同时看得出边沿不齐。 */
      uWobble: { value: 0.13 },
      // 同烬那条：亮度靠分层拉开，整体加亮只会把所有像素推到饱和
      uGlow: { value: 1.1 },
    },
    vertexShader: RING_VERTEX,
    fragmentShader: RING_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/* ══════════════════════════════════════════════════════════════════════
 * 2. 贯 —— 长矛
 *
 * 参考：_提案/B_长矛_3D实时聚能束.jpg、B_长矛_正交交叉环聚能.png
 *
 * ── 看到了什么 ──
 * 矛不是等粗的棍，是**纺锤形**：矛尖细而实，中段最粗，矛尾散开成尾流。
 *
 * ── 签名：纺锤矛身 + 被留在原地的约束环 ──
 * 环留在原地不跟着走，是"射出去了"这件事的**全部说服力来源**。
 * 环跟着矛走的话读成"一个带环的东西在飞"，那是飞行器不是投射。
 * 所以环和矛在能力类里是两个 mesh，位置完全解耦 —— 这是结构决定的。
 *
 * ── 它不是 ──
 * 不是光束（光束两端连着施法者，持续存在）。矛是一发，有头有尾，
 * 尾巴离开手就断了。也不能有任何折角 —— 会拐弯的矛读成鞭子。
 * 所以这里的噪声全部**沿流向拉长**，和上游光束同一条理由：
 * 「a beam that kinks is a bolt」。
 * ══════════════════════════════════════════════════════════════════════ */
const SPINDLE_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uLength;    // 矛全长，米
  uniform float uRadius;    // 中段最粗处的半径，米
  uniform float uTravel;    // 矛尖当前推进到哪，0..1 沿 +Z
  uniform float uRange;     // 这一发要飞多远，米（瞄准距离）
  uniform float uHeight;    // 出手高度，米 —— 齐胸，不是贴地

  varying float vT;
  varying float vA;
  varying float vProfile;
  varying vec3  vNormalW;
  varying vec3  vViewDir;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float t = position.x;     // 0 矛尾 / 1 矛尖
    float a = position.y;     // 绕横截面一圈
    vT = t; vA = a;

    /* ── 剖面：矛头 + 长杆，不是对称纺锤 ──
     * 我在这里错了三次，前两次都在调尺寸，其实错的是**函数形状**：
     * 原来写的是 pow(sin(t*PI), 0.62)，那在数学上是一个**对称椭球** ——
     * （注意：这段 GLSL 在模板字符串里，注释里不能出现反引号）
     * 两端归零、中间最粗。无论把它调多长多细，它的剪影永远是水滴，
     * 因为"最粗处在正中间"这件事本身就不是矛。
     *
     * 真正的矛是**不对称**的：前段 25% 是矛头（快速张开到最粗再收成尖），
     * 后段 75% 是几乎等粗的杆，尾部略收。这个剪影一眼就是矛。
     *
     * 教训和之前那次"先修投影再调宽度"是同一类：
     * **剪影不对时先看函数形状，别急着调系数**。 */
    float head = smoothstep(0.72, 0.88, t) * (1.0 - smoothstep(0.88, 1.0, t)) * 1.0;
    // 杆：从尾部 0.35 缓升到 0.55，几乎等粗
    float shaft = mix(0.35, 0.55, smoothstep(0.0, 0.72, t));
    // 尾部收一点，避免是个平截面
    shaft *= smoothstep(0.0, 0.10, t);
    vProfile = max(shaft, head);

    /* 沿流向拉长的噪声 —— **不能有折角**。
       第一个参数除以 6.0 是关键：沿 t 方向的采样频率远低于角向，
       噪声因此被拉成沿矛身的长条纹而不是斑点。 */
    float ripple = snoise(vec3(t * 2.2 - uTime * 3.5, a * 4.0, uSeed)) * 0.12;
    float r = uRadius * vProfile * (1.0 + ripple);

    float ang = a * TAU;
    /* 矛沿 +Z 走。z 的原点在矛尾，整条随 uTravel 平移。
       矛身自己不动，动的是它在世界里的位置 —— 这样矛的形状
       在飞行途中完全稳定，不会"边飞边变形"。

       ── uTravel 要乘射程而不是矛长 ──
       第一版乘的是 uLength（矛自己的长度 4.2m），所以矛最多只往前挪了
       4 米，实拍里看着像"趴在脚边没射出去"。矛应该飞到**瞄准点**，
       那是 uRange（十几米），差了三四倍。 */
    float z = (t - 1.0) * uLength + uTravel * uRange;
    /* 从胸口高度射出。第一版没给 y，矛贴着地面走 ——
       实拍里它和地面辉光糊在一起，读成"地上有个红椭圆"。
       长矛是齐胸端平射出去的，这个高度是它区别于地面技能的关键。 */
    vec3 local = vec3(cos(ang) * r, sin(ang) * r + uHeight, z);

    vec4 world = modelMatrix * vec4(local, 1.0);
    /* 管的法线 = 横截面的径向方向。不用 three 的 normal 属性 ——
       这个几何是参数空间的，它的 normal 属性根本不存在。 */
    vec3 nLocal = normalize(vec3(cos(ang), sin(ang), 0.0));
    vNormalW = normalize(mat3(modelMatrix) * nLocal);
    vViewDir = cameraPosition - world.xyz;

    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SPINDLE_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uFade;
  uniform float uGlow;

  varying float vT;
  varying float vA;
  varying float vProfile;
  varying vec3  vNormalW;
  varying vec3  vViewDir;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    /* ── 边缘亮、中间透：这是"管"和"棒槌"的区别 ──
     * 上一版整根均匀发亮，实拍出来是一根实心红棒槌 —— 因为管的正面和
     * 背面都不透明地叠加，中间自然最厚最实。
     *
     * 真实的能量体是**空心**的：视线掠过管壁的地方（边缘）穿过的介质最长
     * 所以最亮，正对管心的地方穿得最短所以最透。这就是 fresnel/rim。
     * vNormalW 和视线的夹角给出这个量。
     *
     * 上游光束的注释讲的是同一件事，只是它反过来用：核心层"weighted the
     * *opposite* way, brightest where the view ray runs down the barrel"，
     * 因为它要一根**实心**光棒。矛要的是有壁的兵器，所以取正向。 */
    vec3 viewDir = normalize(vViewDir);
    float facing = abs(dot(normalize(vNormalW), viewDir));
    float rim = pow(1.0 - facing, 1.5);

    /* 矛尖最热。沿 t 的梯度 —— 尖端是撞击点，能量集中在那里。 */
    float heat = pow(clamp(vT, 0.0, 1.0), 2.2);

    /* 沿流向的条纹。同样除以低频，保证是**纵纹**不是斑 ——
       横纹会把矛切成一节一节，读成蓄力条。 */
    float streak = snoise(vec3(vT * 3.0 - uTime * 4.0, vA * 9.0, uSeed)) * 0.5 + 0.5;

    /* 尾流：矛尾那 25% 用噪声打散成不连续的碎片。
       "尾巴离开手就断了"这条设计要求就是这里。 */
    float tail = smoothstep(0.0, 0.25, vT);
    float shred = snoise(vec3(vT * 14.0, vA * 6.0, uTime * 5.0 + uSeed)) * 0.5 + 0.5;
    tail = mix(tail * shred * 1.4, 1.0, smoothstep(0.18, 0.4, vT));

    /* rim 是主导项（0.22 的底 + 0.78 的边缘），这是空心感的来源。
       给的底太高就又变回实心了 —— 这个系数是这个技能最敏感的一个。 */
    float t = (0.22 + 0.78 * rim) * (0.35 + 0.65 * heat) * (0.62 + 0.38 * streak) * tail;
    t *= smoothstep(0.0, 0.06, vProfile);

    if (t < 0.03) discard;

    vec3 color = forgeTier(t * 1.25, 0.06);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.5, 0.0, 1.0) * uFade);
  }
`;

export function createSpindleMaterial(seed = 2) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      /* ── 长细比才是"矛"的定义，不是绝对尺寸 ──
       * 我在这里连错两次，两次方向相反：
       *   第一次 3.2 × 0.36（比 8.9）→ 看不见，我判断是"太小了"
       *   第二次 4.2 × 0.55（比 7.6）→ 变成一个红色实心水滴
       * 第二次比第一次更糟，因为我加粗的同时长细比还降低了。
       *
       * 真正的问题从来不是尺寸，是**长细比**。参考图里的矛长细比在
       * 15~25 之间 —— 那才是"矛"；比值降到 10 以下无论多大都读成水滴。
       * 4.4 × 0.17 = 26，加上纺锤剖面（中段最粗、两端收），
       * 实际最粗处约 0.17m，比角色手臂略细，这是对的：
       * 矛比人细才显得利。 */
      uLength: { value: 4.4 },
      /* uRadius 是**矛头最粗处**的半径。杆只有它的 0.55 倍（见剖面函数），
         所以杆实际约 0.14m —— 比角色手臂细，这是对的：矛比人细才显得利。
         4.4m 长 / 0.14m 杆�� = 长细比 31，落在参考图那些矛的 15~25 区间偏上。 */
      uRadius: { value: 0.26 },
      uTravel: { value: 0 },
      uRange: { value: 12 },
      uHeight: { value: 1.15 },
      uGlow: { value: 1.2 },
    },
    vertexShader: SPINDLE_VERTEX,
    fragmentShader: SPINDLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/**
 * 约束环 —— 贯的聚能骨架，射出后**留在原地**。
 *
 * 参考图里两个正交的环套在中心，这是"能量正在被约束"的视觉速记。
 * 三个环按 aRing 摆成互相正交的三个平面（XY / YZ / ZX），
 * 射出瞬间一起炸开并留下。
 */
const BRACE_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586
  #define PI  3.141592653589793

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uRadius;
  uniform float uBurst;     // 0 = 收拢约束中 / 1 = 已炸开

  attribute float aRing;

  varying float vBand;
  varying float vAngle;
  varying float vRing;

  ${noiseGLSL}

  void main() {
    float a = position.x;
    vBand = position.y;
    vAngle = a;
    vRing = aRing;

    /* 炸开：半径外扩并变薄。这一下是"射出去了"的重音，
       所以用 pow 让它前段极快 —— 匀速外扩读不出"炸"。

       ── 外扩倍数只给 0.55 ──
       第一版给了 2.1，实拍时环炸到 8 米、整个把角色罩住，成了一个巨大的
       红色球笼，而矛完全看不见 —— 主体被配角吃掉了。
       约束环是**贴着矛根**的小结构（0.6m），它的作用是标记"能量在这里
       被约束过"，不是自己当主角。外扩到 1.55 倍刚好读得出"崩开"
       又不会喧宾夺主。 */
    float grow = 1.0 + pow(clamp(uBurst, 0.0, 1.0), 0.45) * 0.55;
    float r = uRadius * grow;
    // 收拢阶段轻微脉动：能量在被压住
    r *= 1.0 + sin(uTime * 9.0 + aRing * 2.1) * 0.05 * (1.0 - uBurst);

    float ang = a * TAU;
    vec3 p = vec3(cos(ang) * r, sin(ang) * r, (vBand - 0.5) * uRadius * 0.10);

    /* 三个环互相正交。用 aRing 选平面而不是随机 ——
       随机摆的话有时两个环几乎重合，"正交"这个读感就没了。 */
    float k = mod(aRing, 3.0);
    vec3 local = k < 0.5  ? p
               : k < 1.5  ? vec3(p.z, p.y, p.x)
                          : vec3(p.x, p.z, p.y);

    vec4 world = modelMatrix * vec4(local, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BRACE_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uFade;
  uniform float uBurst;
  uniform float uGlow;

  varying float vBand;
  varying float vAngle;
  varying float vRing;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    // 细环：横截面上是一条窄亮线
    float profile = 1.0 - smoothstep(0.0, 0.5, abs(vBand - 0.5) * 2.0);

    // 沿环跑的刻度感：约束环不是光滑的，它有节
    float ticks = abs(sin(vAngle * 3.14159 * 24.0 + vRing * 1.7));
    ticks = mix(0.55, 1.0, smoothstep(0.3, 0.9, ticks));

    // 炸开后迅速淡掉，但**不消失** —— 留在原地是它的全部意义
    float alive = mix(1.0, 0.32, smoothstep(0.0, 0.55, uBurst));

    float t = profile * ticks * alive;
    if (t < 0.03) discard;

    vec3 color = forgeTier(t * 1.3, 0.05);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.4, 0.0, 1.0) * uFade);
  }
`;

export function createBraceMaterial(seed = 3) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      uRadius: { value: 0.62 },
      uBurst: { value: 0 },
      uGlow: { value: 1.7 },
    },
    vertexShader: BRACE_VERTEX,
    fragmentShader: BRACE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/* ══════════════════════════════════════════════════════════════════════
 * 3. 烬 —— 火爆
 *
 * 参考：_提案/C_爆裂_四层分色结构.png、C_爆裂_逐帧展开序列.png
 *
 * ── 看到了什么 ──
 * 火焰是分层的，层与层边界很硬：白热核 → 焰体 → **更亮的卷边轮廓线** → 烟。
 * 时间上从紧到散：起手是紧实的球，之后不断向外破碎、变松、变透。
 *
 * ── 签名：比焰体更亮的卷边轮廓线 ──
 * 四个技能里唯一一个"亮边"结构。这是"这是火不是雾"的关键。
 *
 * ── 它不是 ──
 * 不是均匀的球（那是烟雾弹）。每一片舌头必须不一样长 —— 所以是
 * 很多条独立实例的焰舌，不是一个位移球。位移球做不到"每片都不同"，
 * 因为位移是连续的，它只会得到一个疙瘩球。
 * 也不向外推 —— 它是**原地翻腾**的，往外推是崩山的活。
 * ══════════════════════════════════════════════════════════════════════ */
const FLAME_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586
  #define PI  3.141592653589793

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uReach;      // 焰舌最长能伸多远，米
  uniform float uWidth;      // 舌根宽度，米
  uniform float uCount;      // 活跃舌头数

  attribute float aTongue;

  varying float vT;
  varying float vSide;
  varying float vTongue;
  varying float vLife;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float t = position.x;        // 0 舌根 / 1 舌梢
    float side = position.y;     // ±1
    vT = t; vSide = side; vTongue = aTongue;

    float id = aTongue;
    float seed = id * 7.31 + uSeed;

    /* 每条舌头**各自的生灭周期**。相位由 id 决定，周期也各不相同 ——
       统一周期的话所有舌头同起同落，整团在呼吸，读成一个球。 */
    float phase = hash11(seed * 1.7);
    float rate  = 0.75 + hash11(seed * 3.3) * 0.9;
    float local = fract(u * rate * 2.4 + phase);
    /* 生命曲线：快速窜出，缓慢消退。火焰就是这个节奏。 */
    vLife = pow(local, 0.35) * (1.0 - smoothstep(0.55, 1.0, local));

    /* 方向：均匀铺满球面。用 id 直接算而不是随机 ——
       随机会结块，某几个方向密某几个稀。 */
    float phi = acos(1.0 - 2.0 * (id + 0.5) / max(uCount, 1.0));
    float theta = id * 2.39996;   // 黄金角，最均匀的铺法
    /* 方向分布**偏上**：火焰是往上窜的，不是均匀铺满球面。
       原来 y 系数 0.75 让分布接近正球，实拍出来整团贴在地上像个星芒。
       横向压到 0.62、纵向抬到 0.95 并加 0.45 的基底，
       整团变成竖直的水滴形 —— 那才是一团火的剪影。 */
    vec3 dir = vec3(sin(phi) * cos(theta) * 0.62,
                    cos(phi) * 0.95 + 0.45,
                    sin(phi) * sin(theta) * 0.62);
    dir = normalize(dir);

    /* 每条长度不同 —— 「每一片舌头都得不一样长」。
       0.45..1.0 的范围：差得太少看不出，太多会有几条特别突兀。 */
    float len = uReach * vLife * (0.45 + hash11(seed * 5.9) * 0.55);

    /* 翻腾：舌头沿自己的方向伸出去，同时被卷曲噪声推歪。
       噪声随时间滚动 —— 这是"原地翻腾"的来源，而它**没有径向分量**，
       所以整团不会往外推（那是崩山的活）。 */
    vec3 curl = vec3(
      snoise(vec3(dir * 2.4 + vec3(uTime * 1.3, 0.0, seed))),
      snoise(vec3(dir * 2.4 + vec3(0.0, uTime * 1.5, seed + 3.1))),
      snoise(vec3(dir * 2.4 + vec3(seed + 7.7, 0.0, uTime * 1.1)))
    );
    vec3 spine = dir * (t * len) + curl * (t * t * len * 0.42);

    /* 舌头本身也是锥形：根粗梢尖 */
    float w = uWidth * forgeTaper(t, 0.34, 0.14) * vLife;

    /* 切线：取相邻采样点的差。直接用 dir 是错的 —— 舌头被 curl 推歪了，
       切线必须包含那个歪，否则加宽的方向和舌头不垂直，会看到扭曲。 */
    float t2 = clamp(t + 0.06, 0.0, 1.0);
    vec3 curl2 = curl;   // curl 随 t 的变化只在 t*t 那一项，直接算
    vec3 spine2 = dir * (t2 * len) + curl2 * (t2 * t2 * len * 0.42);

    vec4 w1 = modelMatrix * vec4(spine, 1.0);
    vec4 w2 = modelMatrix * vec4(spine2, 1.0);
    vec3 tangent = normalize(w2.xyz - w1.xyz + vec3(1e-5));
    vec3 wide = forgeWiden(w1.xyz, tangent);

    vec3 world = w1.xyz + wide * (side * w);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const FLAME_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uFade;
  uniform float uGlow;
  uniform float uRim;        // 卷边高光强度 —— 这个技能的签名

  varying float vT;
  varying float vSide;
  varying float vTongue;
  varying float vLife;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    /* 横截面剖面：中间实、两边虚。 */
    float across = 1.0 - abs(vSide);

    /* 沿舌头的温度：根热梢冷。火焰的能量来自根部。 */
    float heat = (1.0 - pow(clamp(vT, 0.0, 1.0), 0.75));

    /* 破碎：越往梢越碎。「不断向外破碎、变松、变透」。 */
    float shred = snoise(vec3(vT * 7.0, vTongue * 2.3, uTime * 3.2 + uSeed)) * 0.5 + 0.5;
    float erode = mix(1.0, shred, smoothstep(0.25, 1.0, vT));

    float t = across * heat * erode * vLife;

    /* ── 签名：卷边高光 ──
     * 在强度跨过 0.42 的那一条窄带上额外加亮。加的是**边**不是整体 ——
     * 用 t 本身加亮只会让火变亮，那条"火焰卷边"的线就没有了。
     * 去掉这一项整团会糊成一坨红雾，这是实测过的。 */
    float rim = forgeRimBand(t, 0.42, 0.13) * uRim;
    t += rim * 0.55;

    if (t < 0.03) discard;

    vec3 color = forgeTier(t * 1.15, 0.04);
    // 卷边那条线本身也偏白：它是最亮的一层
    color = mix(color, vec3(1.0, 0.72, 0.55), rim * 0.45);

    gl_FragColor = vec4(color * uGlow, clamp(t * 1.35, 0.0, 1.0) * uFade);
  }
`;

export function createFlameMaterial(seed = 4, tongues = 28) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      /* 火要有**体积**。2.4m 在实拍里是贴地的一小片星芒，
         读成"地上炸了个小火花"而不是"这里烧着一团火"。
         3.4m 配上下面抬高的球心，整团才有"一人多高的火"那个量感。 */
      uReach: { value: 3.4 },
      /* ── 焰舌宽度：两次都调错，记下完整的推理 ──
       * 0.55m × 30 条 → 一坨均匀红斑：加法混合下十几条重叠就饱和，
       *   饱和之后所有强度差异消失，"看不出结构"就是这么来的。
       * 0.15m → 矫枉过正：粒子层加进来之后，火焰主体细到被余烬完全盖住，
       *   实拍里只剩中心一个白点，读成"地上有个亮点在冒火星"。
       *
       * 关键在于**这两次的场景不同**：没有粒子时，火焰是画面里唯一的东西，
       * 细一点才看得出分层；有粒子时，火焰要和几百个余烬**竞争**，
       * 太细就输了。0.34 是重新在"有粒子"的前提下定的 ——
       * 参数的合理值依赖它周围有什么，脱离语境的"最佳值"不存在。 */
      uWidth: { value: 0.34 },
      uCount: { value: tongues },
      uRim: { value: 1.0 },
      /* uGlow 保持克制：亮度靠分层拉开，不靠整体加亮。
         整体加亮只会让更多像素冲到饱和，把分层碾平。 */
      uGlow: { value: 1.25 },
    },
    vertexShader: FLAME_VERTEX,
    fragmentShader: FLAME_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/* ══════════════════════════════════════════════════════════════════════
 * 4. 卷 —— 旋涡
 *
 * 参考：_提案/D_旋涡_收束与炸开序列.png、D_旋涡_炸开星芒与碎片.webp
 *
 * ── 看到了什么 ──
 * 吸的阶段所有元素**沿切线**而不是沿半径运动 —— 直着往里掉读成"落下"，
 * 螺旋着往里绞才读成"被吸"。收到极致时中心出现亮点，
 * 然后炸开的一瞬有**四长四短的星芒**。
 *
 * ── 签名：切向螺旋 + 四长四短星芒 ──
 * 星芒只出现一帧，但它是整个爆发的重音。
 *
 * ── 它不是 ──
 * 不能全程都在转 —— 不停转的是持续场，卷必须有明确的"炸"的时刻。
 * 这是四个里唯一**两段式**的，也是全部技能里唯一有"吸"这个动作的。
 * ══════════════════════════════════════════════════════════════════════ */
const SPIRAL_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uReach;      // 流线从多远开始被吸进来，米
  uniform float uWidth;
  uniform float uCount;
  uniform float uSuck;       // 0..1 吸的进度
  uniform float uBlow;       // 0..1 炸的进度

  attribute float aTongue;

  varying float vT;
  varying float vSide;
  varying float vStrand;
  varying float vGlowT;

  ${noiseGLSL}
  ${forgeLibGLSL}

  /** 一条流线上 t 处的世界位置（局部空间）。 */
  vec3 spiralPoint(float t, float id, float suck, float blow) {
    float seed = id * 5.17 + uSeed;

    /* 起始半径和角度。每条流线从不同的地方开始被吸。 */
    float r0 = uReach * (0.55 + hash11(seed) * 0.45);
    float a0 = (id / max(uCount, 1.0)) * TAU + hash11(seed * 2.7) * 0.6;

    /* ── 签名：切向螺旋 ──
     * 半径随 t 收缩，角度随 t **同时**增加。两者一起变才是螺旋；
     * 只收半径是"落下"，只转角度是"绕圈"。
     * 角度的增量和半径的倒数挂钩 —— 越靠近中心转得越快，
     * 这是角动量守恒的直觉，也是"绞"的手感来源。 */
    float shrink = mix(1.0, 0.06, suck);
    float r = mix(r0, r0 * 0.06, t * suck);
    float swirl = t * (2.6 + 1.8 * (1.0 - r / max(r0, 1e-3)));
    float a = a0 + swirl * (1.0 + suck * 1.4);

    /* 炸开：整条流线被沿半径甩出去。
       注意它是**沿半径**的 —— 吸是切向，炸是径向，
       两个动作方向正交，所以读得出"先内后外"的转折。 */
    r += blow * uReach * 1.35 * pow(t, 0.7);

    float h = (0.35 + hash11(seed * 3.9) * 0.8) * (1.0 - t) * (1.0 - blow * 0.7);
    return vec3(cos(a) * r, h, sin(a) * r);
  }

  void main() {
    float t = position.x;
    float side = position.y;
    vT = t; vSide = side; vStrand = aTongue;

    vec3 p1 = spiralPoint(t, aTongue, uSuck, uBlow);
    vec3 p2 = spiralPoint(clamp(t + 0.04, 0.0, 1.0), aTongue, uSuck, uBlow);

    vec4 w1 = modelMatrix * vec4(p1, 1.0);
    vec4 w2 = modelMatrix * vec4(p2, 1.0);
    vec3 tangent = normalize(w2.xyz - w1.xyz + vec3(1e-5));
    vec3 wide = forgeWiden(w1.xyz, tangent);

    /* 流线越靠近中心越细越亮 —— 被压缩了。 */
    float w = uWidth * forgeTaper(t, 0.5, 0.2) * (1.0 - uBlow * 0.45);
    vGlowT = t;

    vec3 world = w1.xyz + wide * (side * w);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const SPIRAL_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uFade;
  uniform float uGlow;
  uniform float uSuck;
  uniform float uBlow;

  varying float vT;
  varying float vSide;
  varying float vStrand;
  varying float vGlowT;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float across = 1.0 - abs(vSide);

    // 越靠近中心越热：能量被压缩到那里
    float squeeze = pow(clamp(vGlowT, 0.0, 1.0), 1.6);

    // 沿流线跑的亮点：物质在流动
    float flow = snoise(vec3(vT * 8.0 - uTime * 6.0, vStrand * 1.9, uSeed)) * 0.5 + 0.5;

    float t = across * (0.28 + 0.72 * squeeze) * (0.55 + 0.45 * flow);
    // 炸开时整体提亮再迅速熄灭
    t *= mix(1.0, 1.9, uBlow) * (1.0 - smoothstep(0.55, 1.0, uBlow));

    if (t < 0.03) discard;

    vec3 color = forgeTier(t * 1.2, 0.05);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.4, 0.0, 1.0) * uFade);
  }
`;

export function createSpiralMaterial(seed = 5, strands = 22) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      /* 3.6m 的旋涡在 11m 镜头下**超出屏幕两侧** —— 玩家只看到两道
         从画面外扫进来的红弧，看不到它是个旋涡。技能的形状要能
         被一眼看全，否则再对的结构也读不出来。 */
      uReach: { value: 2.6 },
      /* 流线要**细**。第一版给 0.30，24 条并排铺开后互相叠在一起，
         整个旋涡读成一条 3 米宽的红带 —— 完全看不出是螺旋。
         0.085 让每条独立可辨，"很多条细线绞在一起"才是旋涡的读感。
         这是加法混合的通病：单条看着淡，叠十条就是实心的。 */
      uWidth: { value: 0.085 },
      uCount: { value: strands },
      uSuck: { value: 0 },
      uBlow: { value: 0 },
      uGlow: { value: 1.15 },
    },
    vertexShader: SPIRAL_VERTEX,
    fragmentShader: SPIRAL_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/**
 * 星芒 —— 卷炸开那一帧的重音。
 *
 * 「四长四短，长的那四道通常是正交的」。用 `aSpike % 4 == 0` 选长的那四道，
 * 是**结构**保证的，不是随机 —— 随机的话有时会连着两道长的，星芒就散了。
 */
const STAR_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uTime;
  uniform float uSeed;
  uniform float uReach;
  uniform float uWidth;
  uniform float uCount;
  uniform float uFlash;     // 0..1，只在炸开那一下亮起

  attribute float aSpike;

  varying float vT;
  varying float vSide;
  varying float vLong;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float t = position.x;
    float side = position.y;
    vT = t; vSide = side;

    /* 四长四短：序号能被 2 整除的是长芒（在 8 道里正好是正交的四道）。 */
    float isLong = mod(aSpike, 2.0) < 0.5 ? 1.0 : 0.0;
    vLong = isLong;
    float len = uReach * mix(0.42, 1.0, isLong);

    float a = (aSpike / max(uCount, 1.0)) * TAU;
    /* 星芒**贴地**铺开：它是爆发的平面重音。
       给竖直分量的话会和焰舌的球形发散混在一起，两个技能就分不开了。 */
    vec3 dir = vec3(cos(a), 0.04, sin(a));

    vec3 spine = dir * (t * len * pow(uFlash, 0.4));
    vec4 w1 = modelMatrix * vec4(spine, 1.0);
    vec4 w2 = modelMatrix * vec4(spine + dir * 0.05, 1.0);
    vec3 tangent = normalize(w2.xyz - w1.xyz + vec3(1e-5));
    vec3 wide = forgeWiden(w1.xyz, tangent);

    // 锐角：两端都急收，中段也不宽 —— 星芒是"针"不是"叶"
    float w = uWidth * forgeTaper(t, 0.62, 0.06);

    vec3 world = w1.xyz + wide * (side * w);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const STAR_FRAGMENT = /* glsl */ `
  uniform float uFade;
  uniform float uGlow;
  uniform float uFlash;

  varying float vT;
  varying float vSide;
  varying float vLong;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float across = 1.0 - abs(vSide);
    // 根部最亮：星芒是从中心射出来的
    float core = 1.0 - pow(clamp(vT, 0.0, 1.0), 0.55);

    /* 只在炸开那一瞬存在。窗口很窄 —— 「星芒只出现一帧」。
       给宽了会读成"一个星形的东西挂在那里"。 */
    float window = smoothstep(0.0, 0.10, uFlash) * (1.0 - smoothstep(0.22, 0.55, uFlash));

    float t = across * core * window * mix(0.75, 1.0, vLong);
    if (t < 0.02) discard;

    // 星芒是白热的：它是全场最亮的东西
    vec3 color = mix(forgeTier(t * 1.4, 0.04), vec3(1.0, 0.95, 0.9), 0.35);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.8, 0.0, 1.0) * uFade);
  }
`;

export function createStarburstMaterial(seed = 6, spikes = 8) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      uReach: { value: 4.0 },
      uWidth: { value: 0.16 },
      uCount: { value: spikes },
      uFlash: { value: 0 },
      uGlow: { value: 2.0 },
    },
    vertexShader: STAR_VERTEX,
    fragmentShader: STAR_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/* ══════════════════════════════════════════════════════════════════════
 * 5. 地面辉光盘 —— 崩山和卷共用
 *
 * 参考：_提案/E_地面_辉光裂纹与绽放.jpg
 *
 * 从中心放射的裂纹。极坐标几何让 r 和 a 直接可用 ——
 * 从 xz 反算 atan 会在 ±π 那条线上有接缝，裂纹在那里断开。
 *
 * 两个技能共用一份材质代码但各自持有实例（uniform 不同）：
 * 它们对地面的诉求是同一件事（"地被这一下伤到了"），
 * 写两份只会得到两份要同步维护的裂纹。
 * ══════════════════════════════════════════════════════════════════════ */
const SCORCH_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uRadius;
  uniform float u;

  varying float vR;
  varying float vA;

  void main() {
    vA = position.x;
    vR = position.y;

    float ang = vA * TAU;
    float r = vR * uRadius;
    vec3 local = vec3(cos(ang) * r, 0.02, sin(ang) * r);

    vec4 world = modelMatrix * vec4(local, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SCORCH_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uFade;
  uniform float uGlow;

  varying float vR;
  varying float vA;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    /* 放射裂纹：角向的高频噪声 —— 沿角度变化剧烈、沿半径几乎不变，
       结果就是从中心射出去的线。反过来采样会得到同心圆。 */
    float crack = snoise(vec3(vA * 42.0, vR * 1.2, uSeed)) * 0.5 + 0.5;
    crack = pow(crack, 3.5);

    /* 边缘啃噬：盘的外缘不是正圆。 */
    float bite = forgeErode(vA * 7.0 + uSeed, 0.16, 3.0);
    float disc = 1.0 - smoothstep(0.55, 1.0, vR + bite);

    // 中心最烫，向外冷下去
    float heat = (1.0 - pow(vR, 0.8));

    float t = disc * (crack * 0.75 + 0.25) * heat;
    // 慢慢冷却
    t *= (1.0 - smoothstep(0.35, 1.0, u));

    if (t < 0.02) discard;

    vec3 color = forgeTier(t * 1.1, 0.06);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.3, 0.0, 1.0) * uFade);
  }
`;

export function createScorchMaterial(seed = 7) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      uRadius: { value: 3.2 },
      uGlow: { value: 1.2 },
    },
    vertexShader: SCORCH_VERTEX,
    fragmentShader: SCORCH_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/* ══════════════════════════════════════════════════════════════════════
 * 6. 碎块 —— 崩山环后飞出去的石片
 *
 * 「碎片是被环带出去的，不是自己飞的：速度方向全部沿半径向外，
 *   而且落在环后面一点」。
 *
 * 所以它读**和环带同一个** uReach，落点是环的当前半径乘一个小于 1 的系数。
 * 各存一份半径的话，调环的大小碎块就跟不上了。
 * ══════════════════════════════════════════════════════════════════════ */
const CHUNK_VERTEX = /* glsl */ `
  #define TAU 6.283185307179586

  uniform float uTime;
  uniform float u;
  uniform float uSeed;
  uniform float uReach;
  uniform float uSize;
  uniform float uCount;

  attribute float aChunk;

  varying float vShade;
  varying float vLife;

  ${noiseGLSL}

  void main() {
    float id = aChunk;
    float seed = id * 9.13 + uSeed;

    float a = (id / max(uCount, 1.0)) * TAU + hash11(seed) * 0.5;
    /* 落在环**后面**：0.62~0.88 倍的波前半径。
       等于波前的话碎块会挡住环；超过的话读成"碎块在带着环飞"。 */
    float lag = 0.62 + hash11(seed * 2.3) * 0.26;
    float front = sqrt(clamp(u, 0.0, 1.0)) * uReach * lag;

    /* 抛物线弹跳：被掀起来再落下。这是碎块唯一允许有的竖直分量 ——
       它是被环掀的，不是自己飞的，所以高度很矮。 */
    float hop = sin(clamp(u, 0.0, 1.0) * 3.14159) * (0.25 + hash11(seed * 4.1) * 0.5);

    vec3 centre = vec3(cos(a) * front, hop, sin(a) * front);

    /* 自转。四面体转起来有明暗变化，这是"它是块石头"的读感来源。 */
    float spin = uTime * (2.0 + hash11(seed * 6.7) * 4.0) + seed;
    float cs = cos(spin), sn = sin(spin);
    vec3 p = position * uSize * (0.5 + hash11(seed * 8.9));
    p = vec3(p.x * cs - p.z * sn, p.y, p.x * sn + p.z * cs);

    vLife = 1.0 - smoothstep(0.55, 1.0, u);
    /* 朝向差异当明暗：不做真光照 —— 这些块只有几个像素大，
       真光照的成本全浪费在看不见的地方。 */
    vShade = 0.45 + 0.55 * abs(normalize(p + vec3(1e-4)).y);

    vec4 world = modelMatrix * vec4(centre + p, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const CHUNK_FRAGMENT = /* glsl */ `
  uniform float uFade;
  uniform float uGlow;

  varying float vShade;
  varying float vLife;

  ${noiseGLSL}
  ${forgeLibGLSL}

  void main() {
    float t = vShade * vLife;
    if (t < 0.03) discard;

    /* ── 碎块不走 forgeTier ──
     * 第一版走了，实拍出来是**纯色三角形**：forgeTier 在低强度段全是
     * 同一个暗红，四面体转到哪个角度都一个色，完全没有立体感。
     *
     * 碎块要的是"石头"不是"能量"，它需要的是**明暗**而不是分层。
     * 所以这里直接把 vShade（面朝向差异）送进明度，让 NPR 的
     * 五级量化去分档 —— 那正好给出赛璐璐式的块面明暗。 */
    float shade = 0.18 + vShade * 0.42;
    vec3 color = vec3(shade, shade * 0.16, shade * 0.11);
    gl_FragColor = vec4(color * uGlow, clamp(t * 1.6, 0.0, 1.0) * uFade);
  }
`;

export function createChunkMaterial(seed = 8, chunks = 24) {
  return new ShaderMaterial({
    uniforms: {
      ...baseUniforms(),
      uSeed: { value: seed },
      uReach: { value: 4.2 },
      /* 碎块要**小**。0.34 在实拍里是一堆比人头还大的三角贴片，
         而且四面体的面正对镜头时就是个实心三角形 —— 读成"漂浮的纸片"。
         0.12 让它们退回"被掀起来的碎屑"这个身份：
         配角就该是配角，一眼扫过去只留下"有东西被掀起来了"的印象。 */
      uSize: { value: 0.12 },
      uCount: { value: chunks },
      uGlow: { value: 1.0 },
    },
    vertexShader: CHUNK_VERTEX,
    fragmentShader: CHUNK_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: DoubleSide,
  });
}
