/**
 * 表面项库 —— 每种材料的**独立**着色器片段。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么要重写（上一版"所有 mesh 都是同一张贴图"的根因）
 * ══════════════════════════════════════════════════════════════════════
 * 上一版 `solid.js` 有 6 种材料预设，但它们**共用同一段片元代码** ——
 * 区别只是几个 uniform（颜色、粗糙度、裂缝密度）。
 * 于是石头、冰、骨、铁、炭、纸全都是"褐色底 + 红裂缝"，
 * 只是深浅不同。参数能调出深浅，调不出**质感**。
 *
 * 上游冰晶的做法完全不同 —— 它的片元里有五个**结构不同**的项：
 *
 *   厚度色    正对面的光程最长 → 暗；掠射只切到边 → 浅
 *             "makes the field read as a solid you can see *into*
 *              rather than as blue plastic"
 *   世界裂面  ridged 噪声按**世界**坐标采样 → 裂面尺寸和晶体大小无关，
 *             一片冰看起来像从同一块凿出来的
 *   局部脉纹  fbm 按**局部**坐标 → 絮状纹跟着每根晶体自己的轴
 *   底部霜    从根部往上爬
 *   掠射闪烁  高频硬阈值，偏向掠射角 —— 真冰就是在那些角度闪
 *
 * 这五项**没有一项**是我上一版有的。所以这一版按材料写各自的表面函数，
 * 每个函数只做那种材料真正需要的事。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 采样空间：局部 vs 世界（照抄上游的判据）
 * ══════════════════════════════════════════════════════════════════════
 *   **局部** —— 纹理要跟着物体走、跟着它转。裂缝焊在石头上、
 *               木纹顺着枝条、脉纹沿晶体轴。
 *   **世界** —— 纹理要有**固定物理尺寸**，和物体大小无关。
 *               冰的裂面、石头的层理 —— 一大一小两块看起来同源。
 * 用错的后果：世界空间的纹理会在旋转的物体表面**游动**，一眼就假。
 */

/**
 * 所有表面函数共用的输入。
 *
 * 写成一个结构体而不是散着传，是因为**每个表面函数的签名必须一致** ——
 * 否则 `createSurfaceMaterial` 没法统一注入。
 */
export const SURFACE_PREAMBLE = /* glsl */ `
  struct ForgeSurface {
    vec3  local;      // 局部坐标
    vec3  world;      // 世界坐标
    vec3  N;          // 面法线
    float ndv;        // 法线·视线，0=掠射 1=正对
    float fres;       // 归一化菲涅耳 0..1
    float seed;       // 每实例种子
    float birth;      // 出生闪光 1→0
    float charge;     // 余温 0..1
    float time;
  };

  /** 结果：颜色 + 自发光 + 不透明度调制。 */
  struct ForgeShaded {
    vec3  color;
    vec3  emissive;
    float alpha;
  };

  /**
   * charge → 自发光强度。**不是线性的**。
   *
   * ── 为什么必须弯 ──
   * 上一版八个面全是 emissive * s.charge * k，线性。石林传 0.45，
   * 于是拿到接近一半的发光强度，整根石柱被红裂纹网住 ——
   * 实拍出来就是"黑底 + 红裂痕贴图"，被点名要删的正是这个。
   *
   * 根因是我把 charge 当成了"这个技能有多红"，但它真正的语义是
   * **"这东西有多热"**。石头、骨头、玉、木头都是**冷的**，
   * 它们身上的缝是凹进去接不到光的暗线，不是发光的红线。
   * 只有熔核那种真在烧的东西才该发光。
   *
   * 指数 2.2 让两端分开：
   *   0.45（冷石）→ 0.17　几乎看不出
   *   0.95（熔岩）→ 0.89　该亮的照亮
   * 线性做不到 —— 线性下 0.45 就是 0.45，没有"冷"这个状态。
   */
  float forgeHeat(float charge) {
    return pow(clamp(charge, 0.0, 1.0), 2.2);
  }
`;

/* ══════════════════════════════════════════════════════════════════════
 * 冰 —— 半透明、有厚度、掠射闪烁
 *
 * 照抄上游冰晶的五项。这是**唯一**一个我直接对着上游实现学的，
 * 因为它是那套代码里质感最好的一个，而且注释把每一项的作用都写清楚了。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_ICE = /* glsl */ `
ForgeShaded surfIce(ForgeSurface s, vec3 cDeep, vec3 cBody, vec3 cRim, vec3 cCore) {
  // 厚度：正对看穿整根晶体 → 深；掠射只切到边 → 浅
  float thickness = clamp(s.ndv * 1.15, 0.0, 1.0);

  // **世界**空间的裂面：一大一小两根晶体看起来是从同一块凿出来的
  float cracks = smoothstep(0.55, 0.98, ridged(s.world * 6.5 + s.seed * 37.0, 4));

  // **局部**空间的脉纹：絮状纹跟着每根晶体自己的轴
  float veins = smoothstep(0.45, 0.92, fbm3(s.local * 5.2 + s.seed * 11.0) * 0.5 + 0.5);

  vec3 body = mix(cBody, cDeep, thickness);
  body = mix(body, cRim, veins * 0.55);
  body = mix(body, cRim, cracks * 0.4);

  // 根部的霜：从底往上爬
  float rime = smoothstep(0.55, 0.0, s.local.y) * (0.5 + 0.5 * fbm3(s.local * 9.0 + s.seed * 5.0));
  body = mix(body, cRim, clamp(rime, 0.0, 1.0) * 0.7);

  // 面与面拉开：侧影读成一束平面而不是一团
  body *= mix(1.0, 0.55 + 0.9 * s.ndv, 0.68);

  // 掠射闪烁：真冰就是在这些角度闪。硬阈值 —— 软的读成噪点
  float sp = snoise(s.world * 22.0 + vec3(0.0, s.time * 0.6, 0.0) + s.seed * 23.0);
  sp = pow(clamp(sp, 0.0, 1.0), 14.0) * smoothstep(0.0, 0.7, s.fres + 0.3);

  ForgeShaded o;
  o.color = body;
  o.emissive = cCore * (s.fres * 0.5 + sp * 2.2 + s.birth * 1.4);
  /* 半透明：掠射处更透（只切到边），正对更实（看穿整根）。
     这是"能看进去"的来源 —— 不透明的冰是蓝塑料。 */
  o.alpha = mix(0.55, 0.94, thickness);
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 水 —— 流动的厚度色、交叉波纹、掠射白沫
 *
 * 水不能复用冰的“裂面 + 晶闪”。冰的纹理焊在实体上，水的纹理必须持续
 * 沿表面迁移；冰靠棱面读体积，水靠厚度色和掠射反光读体积。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_WATER = /* glsl */ `
ForgeShaded surfWater(ForgeSurface s, vec3 cBody, vec3 cDeep, vec3 cFoam, vec3 cHot) {
  vec3 p = s.local;

  // 两组不同方向、不同速度的波互相切过，避免出现一张平移的条纹贴图。
  float n0 = snoise(vec3(p.x * 2.2, p.z * 2.8, s.time * 0.55) + s.seed * 7.0);
  float n1 = snoise(vec3(p.z * 3.6, p.y * 2.4, -s.time * 0.42) + s.seed * 13.0);
  float waveA = sin(p.z * 8.0 - s.time * 3.1 + n0 * 1.8);
  float waveB = sin((p.x * 6.2 + p.z * 2.1) + s.time * 2.0 + n1 * 1.4);
  float wave = waveA * 0.58 + waveB * 0.42;

  // 正对时看进水体更深，掠射时只看见一层亮薄膜。
  float thickness = clamp(s.ndv * 1.18, 0.0, 1.0);
  vec3 body = mix(cBody, cDeep, thickness * 0.72);
  body *= 0.88 + wave * 0.10;

  // 白沫只长在波峰和掠射边缘；整面发白会重新读成塑料壳。
  float crest = smoothstep(0.56, 0.92, wave * 0.5 + 0.5);
  float torn = ridged(vec3(p.x * 5.4, p.y * 4.0, p.z * 5.4)
                       + vec3(0.0, s.time * 0.36, 0.0) + s.seed * 19.0, 3);
  float foam = crest * smoothstep(0.36, 0.78, torn) * (0.34 + s.fres * 0.92);
  body = mix(body, cFoam, clamp(foam * 0.82 + s.fres * 0.16, 0.0, 0.9));

  ForgeShaded o;
  o.color = body;
  o.emissive = cHot * (foam * 0.72 + s.fres * 0.18 + s.birth * 0.34)
             + cBody * 0.035;
  o.alpha = clamp(mix(0.34, 0.76, thickness) + foam * 0.14, 0.28, 0.9);
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 岩 —— 不透明、粗糙、熔缝
 *
 * 和冰正相反：没有厚度色（光透不过去），靠**面调**和**空腔**做体积。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_ROCK = /* glsl */ `
ForgeShaded surfRock(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  /* 熔缝：fbm 的**零交叉**，不是 fbm 本身。
     |fbm| 接近 0 处是场变号的地方，画出来是蜿蜒且会分叉的细线。
     直接拿 fbm 当亮度得到的是云斑，完全不是裂缝。 */
  vec3  p  = s.local * 0.85 + s.seed * 19.0;
  float f1 = fbm3(p), f2 = fbm3(p * 2.7 + 11.3);
  float w  = 0.055 * (1.0 + s.charge * 0.8);
  float d  = min(abs(f1), abs(f2) / 0.62);
  float fissure = 1.0 - smoothstep(w * 0.35, w, d);
  float lip     = 1.0 - smoothstep(w, w * 2.0, d);
  float core    = 1.0 - smoothstep(0.0, w * 0.45, d);

  float mottle = fbm3(s.local * 3.4 + s.seed * 31.0) * 0.5 + 0.5;
  vec3 body = mix(cBody, cDark, smoothstep(0.35, 0.9, mottle));

  /* 每个面自己的明度。object 空间的几何法线在一个三角形内是常数，
     哈希它正好给每个平面一个色阶 —— 这是"切出来的石头"和
     "刷了噪声的球"的分水岭，成本只有两个 derivative。 */
  vec3 faceN = normalize(cross(dFdx(s.local), dFdy(s.local)));
  body *= 1.0 + (hash13(faceN * 37.0 + s.seed + 0.5) - 0.5) * 0.42;

  // 半径当曲率：切面和坑比凸起更靠近球心
  body *= mix(0.6, 1.0, smoothstep(0.55, 1.0, length(s.local)));
  body = mix(body, cDark, lip * 0.55);
  body *= 1.0 - fissure * 0.88;
  body *= mix(0.62, 1.15, s.ndv);

  float pulse = snoise(s.local * 4.0 + vec3(0.0, s.time * 1.1, 0.0) + s.seed * 7.0);
  ForgeShaded o;
  o.color = body;
  // 石头是冷的：缝凹进去接不到光，本该暗。发光只给真在烧的石头（见 forgeHeat）
  o.emissive = mix(cSeam, cHot, core * core) * fissure * (0.45 + 0.75 * (pulse * 0.5 + 0.5))
             * forgeHeat(s.charge) * 1.9 + cBody * 0.15;
  o.alpha = 1.0;
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 骨 / 瓷 —— 半透、细密龟裂、边缘薄透
 *
 * 和岩的区别在**次表面**：骨和瓷薄的地方会透光。
 * 龟裂是细密的网，不是熔岩那种粗缝。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_BONE = /* glsl */ `
ForgeShaded surfBone(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  /* 龟裂：**voronoi 的边**，不是 fbm 的零交叉。
     瓷器开片是胞状的（每块之间一条缝），而熔岩裂缝是分叉的树状 ——
     两者的拓扑不同，用同一个函数做不出区别。 */
  vec2 cell = voronoi2(s.local.xz * 9.0 + s.local.y * 3.0 + s.seed);
  float crack = 1.0 - smoothstep(0.0, 0.07, cell.x);

  // 骨质的层理：沿轴向的细纹
  float grain = fbm3(vec3(s.local.x * 2.0, s.local.y * 16.0, s.local.z * 2.0) + s.seed * 3.0);
  vec3 body = mix(cBody, cDark, smoothstep(-0.2, 0.5, grain) * 0.35);
  body = mix(body, cDark, crack * 0.55);

  /* 次表面：薄的地方透光。用掠射角当"薄"的代理 ——
     真正的厚度要 raymarch，而骨刺只有几十像素，不值得。 */
  float thin = pow(1.0 - s.ndv, 1.6);
  body = mix(body, cHot, thin * 0.32);
  body *= mix(0.7, 1.12, s.ndv);

  ForgeShaded o;
  o.color = body;
  // 骨是冷的。它的亮来自**次表面透光**（thin 那一项），不是自己在发光
  o.emissive = cSeam * crack * forgeHeat(s.charge) * 1.4 + cHot * thin * 0.35 + cBody * 0.22;
  // 边缘薄透：这是"骨"和"石"最直接的区别
  o.alpha = mix(0.72, 1.0, s.ndv);
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 金属 —— 各向异性高光、锤痕、赤热
 *
 * 金属的质感来自**各向异性**：高光沿一个方向拉长（锻打或车削的方向）。
 * 各向同性的高光读成塑料。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_METAL = /* glsl */ `
ForgeShaded surfMetal(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  /* 锤痕：沿轴向拉长的低频噪声。
     采样时把 y 压扁 → 噪声被拉成横向的带，那就是锻打的痕迹。 */
  float hammer = fbm3(vec3(s.local.x * 8.0, s.local.y * 1.2, s.local.z * 8.0) + s.seed * 13.0);
  vec3 body = mix(cBody, cDark, smoothstep(-0.3, 0.4, hammer) * 0.5);

  /* 各向异性高光：沿 y（刃身方向）拉长的窄带。
     真正的各向异性要改 BRDF，这里用一条随视角移动的亮带近似 ——
     金属件很小很快，够用。 */
  float aniso = pow(1.0 - abs(fract(s.local.y * 3.0 + s.ndv * 2.0) - 0.5) * 2.0, 8.0);
  body += cHot * aniso * 0.35;

  // 边缘的赤热：刃口最先烧红
  float edge = pow(1.0 - s.ndv, 2.2);
  ForgeShaded o;
  o.color = body * mix(0.5, 1.2, s.ndv);
  /* 金属的 charge 语义是"烧到什么程度"，所以它比别的材质更该保住高段。
     但仍然要弯 —— 冷铁（铁衣那种）不该整片刃口在发红。 */
  o.emissive = mix(cSeam, cHot, edge) * forgeHeat(s.charge) * (edge * 2.2 + 0.35) + cBody * 0.12;
  o.alpha = 1.0;
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 木 / 藤 —— 顺纹、结疤、边缘绒毛
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_WOOD = /* glsl */ `
ForgeShaded surfWood(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  /* 年轮：**同心**的环，不是随机噪声。
     取到轴的距离再做周期函数 —— 这是木头和石头最直接的区别，
     石头的纹理没有方向性，木头的完全由生长轴决定。 */
  float r = length(s.local.xz);
  float rings = fract(r * 14.0 + fbm3(s.local * 2.0 + s.seed) * 2.2);
  rings = smoothstep(0.35, 0.5, rings) * (1.0 - smoothstep(0.5, 0.65, rings));

  // 顺纹：沿轴的细丝
  float grain = fbm3(vec3(s.local.x * 22.0, s.local.y * 1.5, s.local.z * 22.0) + s.seed * 7.0);

  vec3 body = mix(cBody, cDark, rings * 0.55 + smoothstep(0.0, 0.6, grain) * 0.25);

  // 结疤：稀疏的暗斑
  vec2 knot = voronoi2(s.local.xz * 3.0 + s.seed * 5.0);
  body = mix(body, cDark, smoothstep(0.28, 0.0, knot.x) * 0.5);

  body *= mix(0.68, 1.1, s.ndv);
  ForgeShaded o;
  o.color = body;
  // 木头不发光。年轮是**颜色深浅**，不是发亮的环
  o.emissive = cSeam * forgeHeat(s.charge) * rings * 0.9 + cBody * 0.18;
  // 边缘绒毛：藤的轮廓是毛的，不是光的
  o.alpha = 1.0 - pow(1.0 - s.ndv, 4.0) * 0.35;
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 纸 / 符 —— 纤维、极亮、透光
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_PAPER = /* glsl */ `
ForgeShaded surfPaper(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  // 纤维：两个方向的高频细纹交叉 —— 纸就是纤维压出来的
  float fx = fbm3(vec3(s.local.x * 40.0, s.local.y * 3.0, s.local.z * 4.0) + s.seed);
  float fy = fbm3(vec3(s.local.x * 4.0, s.local.y * 3.0, s.local.z * 40.0) + s.seed * 2.3);
  vec3 body = mix(cBody, cDark, (fx * 0.5 + 0.5) * (fy * 0.5 + 0.5) * 0.3);

  /* 符文：硬边的红纹。**方形转角** —— 印章和符箓的笔画是直角的，
     圆角会读成手写涂鸦。 */
  vec2 g = abs(fract(s.local.xz * 4.0 + s.seed) - 0.5);
  float glyph = step(0.34, max(g.x, g.y)) * step(max(g.x, g.y), 0.44);

  /* 纸是**透光**的：背光时能看到透过来的光。
     用 1-ndv 当"背光"的代理。 */
  float through = pow(1.0 - s.ndv, 1.3);
  body = mix(body, cHot, through * 0.4);

  ForgeShaded o;
  o.color = body;
  /* 纸是例外：符咒上的字**本来就该亮**，那是它的全部内容。
     但 glyph 是个很小的遮罩（只有笔画），所以亮的面积天然受限 ——
     和石头"整片裂纹网"不是一回事。底噪从 0.6 降到 0.25：
     没充能的符纸应该只是纸，不是一张自己在发光的纸。 */
  o.emissive = cSeam * glyph * (0.25 + forgeHeat(s.charge) * 1.1) + cBody * 0.3;
  o.alpha = mix(0.78, 0.96, s.ndv);
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 玉 / 晶 —— 深度次表面、内部絮状、几乎无高光
 *
 * 和冰的区别：玉是**浑浊**的（絮状物在内部散射），冰是**通透**的。
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_JADE = /* glsl */ `
ForgeShaded surfJade(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  /* 絮状物：**三层不同频率**的 fbm 相乘 —— 单层是云，
     相乘之后才会出现玉那种"一团一团、边界不清"的内含物。 */
  float a = fbm3(s.local * 3.2 + s.seed * 3.0) * 0.5 + 0.5;
  float b = fbm3(s.local * 7.5 + s.seed * 9.0) * 0.5 + 0.5;
  float c = fbm3(s.local * 15.0 + s.seed * 17.0) * 0.5 + 0.5;
  float cloud = a * mix(0.7, 1.0, b) * mix(0.85, 1.0, c);

  // 厚度：玉正对时最浑浊（光程长，散射多），掠射时最亮
  float thickness = clamp(s.ndv * 1.3, 0.0, 1.0);
  vec3 body = mix(cBody, cDark, thickness * cloud);
  body = mix(body, cSeam, smoothstep(0.62, 0.95, cloud) * 0.45);

  // 玉几乎没有锐利高光 —— 有的话读成玻璃
  body += cHot * pow(1.0 - s.ndv, 3.5) * 0.22;

  ForgeShaded o;
  o.color = body;
  // 玉是冷的，而且它的通透靠 alpha 和次表面，不靠发光
  o.emissive = cSeam * cloud * forgeHeat(s.charge) * 0.8 + cBody * 0.2;
  o.alpha = mix(0.62, 0.9, thickness);
  return o;
}
`;

/* ══════════════════════════════════════════════════════════════════════
 * 炭 / 灰 —— 极哑、密裂、余烬
 * ══════════════════════════════════════════════════════════════════════ */
export const SURF_CHAR = /* glsl */ `
ForgeShaded surfChar(ForgeSurface s, vec3 cBody, vec3 cDark, vec3 cSeam, vec3 cHot) {
  // 木炭的裂是**顺纹的密裂**，比石头密一个量级 —— 它的质感就来自这个
  vec3 p = vec3(s.local.x * 2.0, s.local.y * 9.0, s.local.z * 2.0) * 2.1 + s.seed * 19.0;
  float f1 = fbm3(p), f2 = fbm3(p * 2.4 + 7.1);
  float d = min(abs(f1), abs(f2) / 0.7);
  float fissure = 1.0 - smoothstep(0.02, 0.075, d);

  float ash = fbm3(s.local * 12.0 + s.seed * 5.0) * 0.5 + 0.5;
  vec3 body = mix(cBody, cDark, ash * 0.6);
  body *= 1.0 - fissure * 0.75;
  body *= mix(0.55, 1.05, s.ndv);

  // 余烬在缝里爬
  float ember = snoise(s.local * 6.0 + vec3(0.0, s.time * 1.6, 0.0) + s.seed * 3.0) * 0.5 + 0.5;
  ForgeShaded o;
  o.color = body;
  o.emissive = mix(cSeam, cHot, ember * ember) * fissure * s.charge * 3.2 + cBody * 0.12;
  o.alpha = 1.0;
  return o;
}
`;

/** 全部表面函数。材质按需拼进去 —— 只拼要用的那个，省编译时间。 */
export const SURFACES = {
  ice: SURF_ICE,
  water: SURF_WATER,
  rock: SURF_ROCK,
  bone: SURF_BONE,
  metal: SURF_METAL,
  wood: SURF_WOOD,
  paper: SURF_PAPER,
  jade: SURF_JADE,
  char: SURF_CHAR,
};

/** 表面函数名。注入时要用。 */
export const SURFACE_FN = {
  ice: "surfIce", water: "surfWater", rock: "surfRock", bone: "surfBone", metal: "surfMetal",
  wood: "surfWood", paper: "surfPaper", jade: "surfJade", char: "surfChar",
};
