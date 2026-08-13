/**
 * 四个技能共用的 GLSL 片段。
 *
 * ── 为什么不直接用上游的 noise.glsl.js ──
 * 用了。这个文件不重复造噪声，它只放**这四个技能特有**的东西：
 * 边缘处理、明度分级、几个形状���数。噪声从上游库导入。
 *
 * ── 每个函数都注明它实现的是哪条设计规则 ──
 * 上一版这里是一堆通用工具函数，没人知道哪个该用在哪。这一版每个函数
 * 对着设计稿里的一句话，用不上的就不写 —— 工具库长胖是因为"以后可能用得上"，
 * 而实际上永远用不上，还让人以为它们有意义。
 */

/**
 * 明度分级 —— 把连续的强度压成参考图那种**分层**。
 *
 * 设计稿 C 那条：「火焰是分层的，而且层与层的边界很硬：
 * 最里面一小块接近纯白，外面一圈是焰体，再外面有一道更亮的轮廓线」。
 *
 * 直接输出连续渐变会得到一团糊。参考图里之所以"有结构"，是因为
 * 层与层之间有**硬边**。这个函数把 0..1 的强度分成四档，
 * 每档之间用窄的 smoothstep 过渡 —— 窄到看得出是一条边，但不至于锯齿。
 *
 * 明度是按黑白红 NPR 配平过的：红的亮度权重只有 0.299，
 * 所以"亮红"必须真的很亮才不会在后处理里被压成灰。
 */
export const tierGLSL = /* glsl */ `
#ifndef FORGE_TIER_INCLUDED
#define FORGE_TIER_INCLUDED

/**
 * 四层分色。t 是强度 0..1。
 *
 * ── 关键：分层必须走**明度**，不能走色相 ──
 * 第一版我按参考图的色相写了四种红（暗红烟 → 正红 → 亮红 → 白热核），
 * 实拍出来是**一坨均匀的饱和红**，四层一层都看不见。
 *
 * 根因在 NPR 后处理（src/npr.js）：被判为"红"的像素输出的是
 *   uRed * (0.45 + 0.75 * q)
 * —— 色相被**统一替换**成 uRed 那一个红，我在这里调的色相全部作废。
 * 唯一能穿过它的通道是 q，也就是**明度量化档位**。
 *
 * 所以四层的差别必须体现在明度上，而且要跨过量化的档（5 档，间隔 0.2），
 * 否则相邻两层会落进同一档、合并成一层。
 * 下面四个明度 0.16 / 0.42 / 0.72 / 0.97 正好各占一档。
 *
 * 另一半是**饱和度**：核心层要穿过 redness 判据变回白（sat 低于
 * satFloor=0.06 就判为无彩色），所以 core 的 rgb 三通道要接近。
 * 这样白热核在成片里真的是白的，而不是"最亮的红"。
 *
 * edge 控制层间边界的软硬：0.02 是硬边，0.15 就糊了。
 */
vec3 forgeTier(float t, float edge) {
  // 明度阶梯：0.16 / 0.42 / 0.72 / 0.97，跨过 NPR 的 5 档量化
  vec3 smoke = vec3(0.20, 0.030, 0.022);   // 暗档，读成墨
  vec3 body  = vec3(0.52, 0.070, 0.048);   // 中暗，正红
  vec3 hot   = vec3(0.92, 0.150, 0.095);   // 亮，鲜红
  vec3 core  = vec3(1.00, 0.97, 0.94);     // 三通道接近 → 穿过 NPR 判为白

  vec3 c = smoke;
  c = mix(c, body, smoothstep(0.22 - edge, 0.22 + edge, t));
  c = mix(c, hot,  smoothstep(0.55 - edge, 0.55 + edge, t));
  c = mix(c, core, smoothstep(0.88 - edge, 0.88 + edge, t));
  return c;
}

/**
 * 卷边高光 —— 烬的签名。
 *
 * 设计稿：「外面有一道**更亮的轮廓线**，这条线是火焰卷边的高光，
 * 是"这是火不是雾"的关键，去掉它整团就糊了」。
 *
 * 做法是取强度的**梯度带**：在 t 跨过阈值的那一小段里加亮。
 * 用 t 本身加亮做不到 —— 那只会让整体变亮；要的是**只有边缘**亮。
 */
float forgeRimBand(float t, float at, float width) {
  float d = abs(t - at);
  return 1.0 - smoothstep(0.0, max(width, 1e-4), d);
}

#endif
`;

/**
 * 边缘啃噬 —— 让任何几何边界不像几何。
 *
 * 参考图规则：「边界是手抖的，任何圆都要被噪声啃过边」。
 * 这一版的具体用法：环的内外沿、焰舌的梢、地面盘的缘，全部过这个函数。
 *
 * 和上一版的区别：上一版是在**颜色**上做扰动（把边缘涂淡），
 * 那只会让边界变模糊，不会变得不规则。这一版扰的是**阈值**本身 ——
 * 边界的位置逐点不同，才是"被啃过"。
 */
export const erodeGLSL = /* glsl */ `
#ifndef FORGE_ERODE_INCLUDED
#define FORGE_ERODE_INCLUDED

/**
 * 把一条边界啃出缺口。
 * @param v      当前位置的坐标（沿边界方向），用来采样噪声
 * @param amount 啃多深，作为阈值的偏移量
 * @param scale  缺口的疏密
 */
float forgeErode(float v, float amount, float scale) {
  float n = snoise(vec3(v * scale, 0.0, 0.0)) * 0.6
          + snoise(vec3(v * scale * 2.7, 11.3, 0.0)) * 0.4;
  return n * amount;
}

/** 二维版本，给地面盘和环带用。 */
float forgeErode2(vec2 v, float amount, float scale) {
  float n = snoise(vec3(v * scale, 0.0)) * 0.6
          + snoise(vec3(v * scale * 2.7, 11.3)) * 0.4;
  return n * amount;
}

#endif
`;

/**
 * 世界空间 billboard —— ribbon 面向镜头。
 *
 * 上一版在这里栽过一次，值得把结论写在代码里：
 *
 * 笔画躺在地面上放射出去时，正对镜头的那几条**宽度方向恰好沿视线**，
 * 被投影压成 1px。我先去加宽（0.30→0.85→1.15），没用，只是让不朝向镜头的
 * 那些变成了红斑。然后改用屏幕空间偏移，又错：笔画朝镜头正前方甩时
 * 屏幕长度被压 0.24 倍而宽度不变，长宽比整个倒过来，变成一团竖着的斑。
 *
 * 正解是 world-space billboard：宽度方向 = 切线 × 视线。
 * 这样宽度**永远垂直于视线**，从任何角度看都是设定的那个宽度。
 *
 * 教训：**先修投影，再调宽度**。顺序反了会一直在错的旋钮上打转。
 */
export const billboardGLSL = /* glsl */ `
#ifndef FORGE_BILLBOARD_INCLUDED
#define FORGE_BILLBOARD_INCLUDED

/**
 * 给定世界空间的骨架点和切线，返回该点应该沿哪个方向加宽。
 * 结果是单位向量，且垂直于视线 —— 这是"宽度不会被投影压扁"的保证。
 */
vec3 forgeWiden(vec3 worldPoint, vec3 tangent) {
  vec3 toEye = normalize(cameraPosition - worldPoint);
  vec3 wide = cross(tangent, toEye);
  float len = length(wide);
  /* 切线和视线共线时叉积退化。取任意一个垂直方向兜底 ——
     不兜底的话 normalize(0) 是 NaN，整条 ribbon 消失。 */
  if (len < 1e-4) {
    wide = cross(tangent, vec3(0.0, 1.0, 0.0));
    len = length(wide);
    if (len < 1e-4) wide = vec3(1.0, 0.0, 0.0);
  }
  return normalize(wide);
}

#endif
`;

/**
 * 锥形收笔 —— 让任何长条有起收。
 *
 * 参考图规则：「笔触是有起笔收笔的锥形，不是等宽的管」。
 * 矛身的纺锤、焰舌的尖、星芒的锐角全用它。
 *
 * `head` 和 `tail` 分别控制两端收多急。矛是 tail 缓 head 急（纺锤），
 * 星芒是两端都急（锐角）。
 */
export const taperGLSL = /* glsl */ `
#ifndef FORGE_TAPER_INCLUDED
#define FORGE_TAPER_INCLUDED

float forgeTaper(float t, float head, float tail) {
  float a = pow(clamp(t / max(tail, 1e-3), 0.0, 1.0), 0.65);
  float b = pow(clamp((1.0 - t) / max(head, 1e-3), 0.0, 1.0), 0.85);
  return a * b;
}

#endif
`;

/** 四个都要用的一小撮：合成一个字符串，省得每个材质拼四次。 */
export const forgeLibGLSL = `${tierGLSL}\n${erodeGLSL}\n${billboardGLSL}\n${taperGLSL}`;
