import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { GOLD_FX_LAYER } from "./fxlayers.js";

/**
 * 黑白红 NPR 后处理。一个 pass 干三件事：
 *   1. 亮度五级量化 —— 出赛璐璐色阶
 *   2. 深度边缘检测 —— 出轮廓线（不用 outline mesh，省一遍绘制）
 *   3. 纸面噪声 + 轻微暗角 —— 压掉 3D 感
 *
 * 世界色彩严格往「墨黑 / 纸白 / 朱红」三色靠。金色刀光不在这里按颜色
 * 猜测，而是放在专用 layer，完成 NPR 后再叠加；这样地面绝不会被误判。
 *
 * 可以整体关掉（main.js 里按 N），关掉时走直出渲染 —— 阶段 1 验证
 * 「模型和动画对不对」时不该被 shader 问题挡住。
 */

/**
 * 色调量化的阈值。**导出**是有原因的：
 *
 * 「这个颜色在成片里会读成红、墨还是纸」不是看着 hex 就能判断的 ——
 * 判据在下面那段 GLSL 里，而调色发生在 `casting/<ability>/config/settings.js`。
 * 两边各写一份常数，改了一边另一边就开始说谎。
 *
 * 所以数值只在这里出现一次：着色器把它们插进模板，
 * `scripts/verify-casting-palette.mjs` 直接 import 同一个对象来复算。
 * 重新调这一段的手感时，调色板的验收会跟着一起变严或变松。
 */
export const NPR_TONE = {
  lumGain: 1.3,    // 量化前的亮度增益
  steps: 5,        // 亮度色阶数
  redGain: 2.4,    // (r - max(g,b)) 放大多少倍成为「红度」
  satFloor: 0.06,  // 饱和度低于此值直接判为无彩色
};

/** JS 数字 → GLSL float 字面量（`5` 在 GLSL 里是 int，会编译失败）。 */
const f = (n) => (Number.isInteger(n) ? `${n}.0` : `${n}`);

const NPR_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2() },
    uNear: { value: 0.05 },
    uFar: { value: 400 },
    uTime: { value: 0 },
    uEdge: { value: 1.0 },
    uPaper: { value: new THREE.Color(0xf2efe9) },
    uInk: { value: new THREE.Color(0x0a0a0a) },
    uRed: { value: new THREE.Color(0xe0301e) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uNear;
    uniform float uFar;
    uniform float uTime;
    uniform float uEdge;
    uniform vec3 uPaper;
    uniform vec3 uInk;
    uniform vec3 uRed;
    varying vec2 vUv;

    // 透视深度 -> 线性视距，否则远处边缘会全部糊成一片
    float linearDepth(vec2 uv) {
      float z = texture2D(tDepth, uv).x;
      float ndc = z * 2.0 - 1.0;
      float viewZ = (2.0 * uNear * uFar) / (uFar + uNear - ndc * (uFar - uNear));
      return viewZ;
    }

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }

    void main() {
      vec2 texel = 1.0 / uResolution;
      vec4 src = texture2D(tDiffuse, vUv);

      // ---- 三色化：偏红留红，其余去饱和成墨/纸 ----
      // 提一点亮度增益，否则中等光照下量化后全落在暗档，纸色读不出来
      float lum = clamp(dot(src.rgb, vec3(0.299, 0.587, 0.114)) * ${f(NPR_TONE.lumGain)}, 0.0, 1.0);
      float maxc = max(src.r, max(src.g, src.b));
      float minc = min(src.r, min(src.g, src.b));
      float sat = maxc - minc;
      float redness = clamp((src.r - max(src.g, src.b)) * ${f(NPR_TONE.redGain)}, 0.0, 1.0)
                    * step(${f(NPR_TONE.satFloor)}, sat);

      // 五级量化
      float steps = ${f(NPR_TONE.steps)};
      float q = floor(lum * steps + 0.5) / steps;

      vec3 mono = mix(uInk, uPaper, q);
      vec3 tinted = mix(uRed * (0.45 + 0.75 * q), mono, 1.0 - redness);

      // ---- 深度边缘 ----
      float d = linearDepth(vUv);
      float dl = linearDepth(vUv - vec2(texel.x, 0.0));
      float dr = linearDepth(vUv + vec2(texel.x, 0.0));
      float du = linearDepth(vUv - vec2(0.0, texel.y));
      float dd = linearDepth(vUv + vec2(0.0, texel.y));
      float grad = abs(dl - dr) + abs(du - dd);
      // 阈值随距离放宽，近处细线远处不炸
      float edge = smoothstep(0.012 * d, 0.05 * d, grad) * uEdge;

      vec3 color = mix(tinted, uInk, clamp(edge, 0.0, 1.0));

      // ---- 纸面噪声 ----
      float grain = hash(floor(vUv * uResolution / 1.5) + floor(uTime * 12.0));
      color += (grain - 0.5) * 0.035;

      // ---- 暗角 ----
      vec2 c = vUv - 0.5;
      color *= 1.0 - dot(c, c) * 0.22;

      gl_FragColor = vec4(color, 1.0);
    }
  `,
};

export class NprRenderer {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.enabled = true;

    const size = renderer.getSize(new THREE.Vector2());
    const pixelRatio = renderer.getPixelRatio();

    // 边缘检测要深度，所以自己造带 depthTexture 的 target
    this.target = new THREE.WebGLRenderTarget(
      size.x * pixelRatio,
      size.y * pixelRatio,
      {
        type: THREE.HalfFloatType,
        depthTexture: new THREE.DepthTexture(size.x * pixelRatio, size.y * pixelRatio),
      }
    );

    this.composer = new EffectComposer(renderer, this.target);
    // EffectComposer 会 clone 一份 target 做 ping-pong。深度必须两个 buffer
    // 共用同一张 DepthTexture —— 不要赌 clone() 会不会带上它，显式绑。
    this.depthTexture = this.target.depthTexture;
    this.composer.renderTarget1.depthTexture = this.depthTexture;
    this.composer.renderTarget2.depthTexture = this.depthTexture;

    this.composer.addPass(new RenderPass(scene, camera));

    this.pass = new ShaderPass(NPR_SHADER);
    this.pass.uniforms.tDepth.value = this.depthTexture;
    this.pass.uniforms.uNear.value = camera.near;
    this.pass.uniforms.uFar.value = camera.far;
    this.pass.uniforms.uResolution.value.set(size.x * pixelRatio, size.y * pixelRatio);
    this.composer.addPass(this.pass);
  }

  setSize(width, height) {
    const pr = this.renderer.getPixelRatio();
    this.composer.setSize(width, height);
    this.depthTexture.image.width = width * pr;
    this.depthTexture.image.height = height * pr;
    this.depthTexture.needsUpdate = true;
    this.composer.renderTarget1.depthTexture = this.depthTexture;
    this.composer.renderTarget2.depthTexture = this.depthTexture;
    this.pass.uniforms.uResolution.value.set(width * pr, height * pr);
  }

  render(time) {
    const originalMask = this.camera.layers.mask;
    const goldBit = 1 << GOLD_FX_LAYER;
    if (!this.enabled) {
      this.camera.layers.mask = originalMask | goldBit;
      this.renderer.render(this.scene, this.camera);
      this.camera.layers.mask = originalMask;
      return;
    }
    /* 世界渲染明确排除金色专层。不能让它先被 NPR 去色，再叠一次原色。 */
    this.camera.layers.mask = originalMask & ~goldBit;
    this.pass.uniforms.uTime.value = time;
    this.composer.render();

    /* 只叠加明确标记的金色特效。临时移除 scene.background，避免第二次 render
       清/画背景覆盖掉 composer 已经输出的水墨画面。 */
    const background = this.scene.background;
    const autoClear = this.renderer.autoClear;
    this.scene.background = null;
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.camera.layers.set(GOLD_FX_LAYER);
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = autoClear;
    this.scene.background = background;
    this.camera.layers.mask = originalMask;
  }
}
