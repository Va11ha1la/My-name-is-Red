/**
 * Shared shading helpers: soft particles, fresnel, dissolve, gradients.
 *
 * This host uses a native DepthTexture. `softFade` therefore samples the depth
 * channel directly instead of unpacking the upstream RGBA depth prepass.
 */
export const commonGLSL = /* glsl */ `
#ifndef COMMON_LIB_INCLUDED
#define COMMON_LIB_INCLUDED

float perspectiveDepthToViewZ(float depth, float near, float far) {
  float ndc = depth * 2.0 - 1.0;
  return (2.0 * near * far) / (far + near - ndc * (far - near));
}

/**
 * 深度软淡入。
 *
 * 宿主没有独立的深度预 pass —— 主 RenderPass 正在写入的那张深度附件不能同时
 * 当采样源（WebGL 会报 feedback loop，绘制结果未定义）。所以这里默认**不做**
 * 深度淡入：直接返回 1（完全不透明地画出来）。
 *
 * 不能退回直接采样然后指望读到空纹理：未绑定的
 * sampler2D 取到的是黑色，算出来 sceneViewZ ≈ near，淡入系数恒为 0，
 * 整个技能会**完全消失**。这类"看起来只是少个效果"的写法实际是全灭。
 *
 * 宿主哪天补了深度预 pass，把 HOST_HAS_SCENE_DEPTH 定义出来即可恢复上游行为。
 */
float softFade(sampler2D sceneDepth, vec2 screenUV, float fragViewZ, float near, float far, float fadeDist) {
#ifdef HOST_HAS_SCENE_DEPTH
  float sceneDepthRaw = texture2D(sceneDepth, screenUV).x;
  float sceneViewZ = perspectiveDepthToViewZ(sceneDepthRaw, near, far);
  return clamp((fragViewZ - sceneViewZ) / max(fadeDist, 1e-4), 0.0, 1.0);
#else
  return 1.0;
#endif
}

/** Standard Schlick-ish rim term. */
float fresnelTerm(vec3 viewDir, vec3 normal, float power, float scale) {
  return clamp(scale * pow(1.0 - abs(dot(normalize(viewDir), normalize(normal))), power), 0.0, 4.0);
}

/** Threshold dissolve with an emissive burn edge. Returns vec2(alphaMask, edge). */
vec2 dissolveMask(float noiseValue, float threshold, float edgeWidth) {
  float mask = step(threshold, noiseValue);
  float edge = smoothstep(threshold, threshold + edgeWidth, noiseValue) - mask;
  return vec2(mask, clamp(edge, 0.0, 1.0));
}

/** 4-stop gradient sampled by t in 0..1 (core → mid → edge → tail). */
vec3 gradient4(vec3 c0, vec3 c1, vec3 c2, vec3 c3, float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 a = mix(c0, c1, smoothstep(0.0, 0.34, t));
  vec3 b = mix(a, c2, smoothstep(0.30, 0.68, t));
  return mix(b, c3, smoothstep(0.64, 1.0, t));
}

/** Screen-space UV of the current fragment (needs the clip position). */
vec2 screenUVFromClip(vec4 clipPos) {
  return (clipPos.xy / clipPos.w) * 0.5 + 0.5;
}

/** Anti-aliased step using screen-space derivatives where available. */
float aastep(float threshold, float value) {
  float afwidth = fwidth(value) * 0.7;
  return smoothstep(threshold - afwidth, threshold + afwidth, value);
}

#endif
`;
