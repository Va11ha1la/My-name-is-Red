/**
 * 技能 31：雾缚。
 *
 * 这一招刻意不使用球壳、圆点精灵或实体模型。主体是多层环向 ribbon，
 * 以正常混合遮住后景；地面只留一层冷白霜膜。参考图见 refs/veil/。
 */

import { PlaneGeometry, Quaternion, Vector3 } from "three";
import {
  createDiscGeometry, createRingGeometry,
  createSpriteGeometry, createStrandGeometry, createVeilGeometry,
  withInstances, TAU,
} from "../kit.js";
import {
  createScrollGeometry, createWedgeGeometry,
} from "../shapes.js";
import {
  createDiscMaterial, createRingMaterial, createSpriteMaterial,
  createStrandMaterial, createVeilMaterial,
} from "../glow.js";
import { createSolidMaterial, setBirth, setCharge } from "../solid.js";
import { seg } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();
const _axis = new Vector3();
const _scale = new Vector3();
const _q = new Quaternion();

const PARAMS = {
  duration:    { label: "总时长", group: "时间", value: 3.8, min: 2.0, max: 6.0, step: 0.05, unit: "s" },
  growEnd:     { label: "铺开结束", group: "时间", value: 0.46, min: 0.18, max: 0.68, step: 0.01 },
  fadeStart:   { label: "撕裂起点", group: "时间", value: 0.72, min: 0.50, max: 0.90, step: 0.01 },
  reach:       { label: "覆盖半径", group: "轮廓", value: 4.8, min: 2.0, max: 8.0, step: 0.1, unit: "m" },
  layers:      { label: "雾纱层数", group: "轮廓", value: 20, min: 6, max: 40, step: 1, integer: true },
  height:      { label: "堆叠高度", group: "轮廓", value: 1.2, min: 0.15, max: 2.2, step: 0.05, unit: "m" },
  width:       { label: "单层厚度", group: "轮廓", value: 0.9, min: 0.18, max: 1.6, step: 0.02, unit: "m" },
  layerSpread: { label: "层间展开", group: "轮廓", value: 1.0, min: 0.55, max: 1.25, step: 0.01 },
  lift:        { label: "收尾上扬", group: "运动", value: 1.6, min: 0.0, max: 3.5, step: 0.05, unit: "m" },
  turbulence:  { label: "边缘翻卷", group: "运动", value: 0.52, min: 0.0, max: 1.8, step: 0.02 },
  speed:       { label: "流动速度", group: "运动", value: 0.35, min: 0.0, max: 1.5, step: 0.01 },
  erosion:     { label: "撕边强度", group: "质感", value: 0.22, min: 0.0, max: 0.75, step: 0.01 },
  erodeScale:  { label: "撕边尺度", group: "质感", value: 4.2, min: 1.0, max: 10.0, step: 0.1 },
  strata:      { label: "水平层理", group: "质感", value: 0.26, min: 0.0, max: 0.75, step: 0.01 },
  strataScale: { label: "层理密度", group: "质感", value: 10.0, min: 2.0, max: 22.0, step: 0.2 },
  opacity:     { label: "遮挡浓度", group: "明暗", value: 0.72, min: 0.1, max: 1.25, step: 0.01 },
  brightness:  { label: "雾面亮度", group: "明暗", value: 0.96, min: 0.35, max: 1.5, step: 0.01 },
  frostRadius: { label: "白霜半径", group: "残留", value: 4.4, min: 1.0, max: 8.0, step: 0.1, unit: "m" },
  frostAmount: { label: "白霜强度", group: "残留", value: 0.58, min: 0.0, max: 1.2, step: 0.01 },
  wispAmount:  { label: "游雾强度", group: "动态", value: 0.72, min: 0.0, max: 1.5, step: 0.01 },
  moteAmount:  { label: "雾屑密度", group: "动态", value: 0.62, min: 0.0, max: 1.5, step: 0.01 },
};

export const mistVeil = {
  id: "veil", label: "雾缚", duration: 3.8, palette: "mist",
  aim: { shape: "zone", range: 20, radius: 4.8 },
  params: PARAMS,

  build(a) {
    // 40 是面板允许的最大层数；uLayers 在 shader 内即时裁掉多余实例。
    a.veil = createVeilMaterial("mist");
    a.veilMesh = a.glow(createVeilGeometry(97, 40), a.veil);

    // 收尾残留是贴地霜膜，不是法阵。hold 让它长成后保留到统一淡出。
    a.frost = createDiscMaterial("mist", { mode: 2, fill: 0.42, hold: true });
    a.frostMesh = a.glow(createDiscGeometry(128, 16), a.frost, { y: 0.04 });

    // 预兆、伴随游雾、悬浮雾屑和收尾扩散构成四段次级事件。
    a.warning = createRingMaterial("mist", { reach: 4.8, thickness: 0.13, grow: 0.9, lift: 0.035 });
    a.warningMesh = a.glow(createRingGeometry(96), a.warning);
    a.wisps = [0, 1, 2].map((i) => {
      const material = createStrandMaterial("mist", {
        mode: 2, count: 5, reach: 3.8 - i * 0.25, width: 0.055 + i * 0.01,
        jitter: 0.34 + i * 0.08, curl: 0.55 + i * 0.12,
      });
      const mesh = a.glow(createStrandGeometry(40, 5), material, { y: 0.30 + i * 0.34 });
      return { material, mesh, phase: i * 0.13 };
    });
    a.motes = createSpriteMaterial("mist", {
      mode: 1, count: 52, reach: 4.4, size: 0.085, rise: 2.6, shape: 0,
    });
    a.moteMesh = a.glow(createSpriteGeometry(52), a.motes, { y: 0.12 });
    a.release = createRingMaterial("porcelain", { reach: 5.1, thickness: 0.24, grow: 0.7, lift: 0.10 });
    a.releaseMesh = a.glow(createRingGeometry(96), a.release);
  },

  configure(a, p) {
    a.duration = p.duration;
    const u = a.veil.uniforms;
    u.uReach.value = p.reach;
    u.uLayers.value = p.layers;
    u.uHeight.value = p.height;
    u.uWidth.value = p.width;
    u.uLayerSpread.value = p.layerSpread;
    u.uLift.value = p.lift;
    u.uTurbulence.value = p.turbulence;
    u.uSpeed.value = p.speed;
    u.uGrowEnd.value = p.growEnd;
    u.uFadeStart.value = p.fadeStart;
    u.uErosion.value = p.erosion;
    u.uErodeScale.value = p.erodeScale;
    u.uStrata.value = p.strata;
    u.uStrataScale.value = p.strataScale;
    u.uOpacity.value = p.opacity;
    u.uIntensity.value = p.brightness;

    a.frost.uniforms.uRadius.value = p.frostRadius;
    a.warning.uniforms.uReach.value = p.reach * 0.96;
    a.release.uniforms.uReach.value = p.reach * 1.08;
    a.motes.uniforms.uReach.value = p.reach * 0.92;
    a.wisps.forEach(({ material }, i) => {
      material.uniforms.uReach.value = p.reach * (0.76 - i * 0.045);
    });
  },

  animate(a, t) {
    // 主体的生长、撕裂和上扬都在 shader 里从当前参数读取。
    a.veil.uniforms.u.value = t;

    // 中段以后凝出一层不规则白霜；到 80% 左右铺满，随后随全局淡出。
    const frost = seg(t, 0.48, 0.80);
    a.frostMesh.visible = frost > 0;
    a.frost.uniforms.u.value = frost;
    a.frost.uniforms.uIntensity.value = a.p.frostAmount * seg(t, 0.48, 0.68);

    const fore = seg(t, 0.0, 0.18);
    const warningFade = 1 - seg(t, 0.20, 0.36);
    a.warningMesh.visible = warningFade > 0.01;
    a.warning.uniforms.u.value = fore;
    a.warning.uniforms.uIntensity.value = 0.76 * fore * warningFade;

    const hold = seg(t, 0.10, 0.30) * (1 - seg(t, a.p.fadeStart, 1));
    a.wisps.forEach(({ material, mesh, phase }, i) => {
      material.uniforms.u.value = 0.18 + Math.sin((t + phase) * TAU * 0.72) * 0.07;
      material.uniforms.uIntensity.value = a.p.wispAmount * hold * (0.88 - i * 0.12);
      mesh.rotation.y = (i % 2 ? -1 : 1) * (t * (1.05 + i * 0.32) + phase * TAU);
      const pulse = 0.96 + Math.sin((t + phase) * TAU * 2.0) * 0.05;
      mesh.scale.set(pulse, 1, pulse);
    });
    a.motes.uniforms.u.value = t;
    a.motes.uniforms.uIntensity.value = a.p.moteAmount * hold;
    a.moteMesh.rotation.y = t * 0.42;

    const release = seg(t, a.p.fadeStart - 0.03, Math.min(1, a.p.fadeStart + 0.18));
    a.releaseMesh.visible = release > 0.001;
    a.release.uniforms.u.value = release;
    a.release.uniforms.uIntensity.value = a.p.wispAmount * release
      * (1 - seg(t, a.p.fadeStart + 0.12, 1));
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 铁衣 · Iron Coat —— 自身 / 铁
 * 签名：离散甲片一层压一层；绝不是连续球壳。
 * 参考：refs/coat/01-三阶段概念.png
 * ══════════════════════════════════════════════════════════════════════ */

const COAT_PARAMS = {
  duration:    { label: "总时长", group: "时间", value: 3.4, min: 2.2, max: 5.0, step: 0.05, unit: "s" },
  closeEnd:    { label: "合拢结束", group: "时间", value: 0.38, min: 0.18, max: 0.58, step: 0.01 },
  shedStart:   { label: "脱落起点", group: "时间", value: 0.74, min: 0.55, max: 0.90, step: 0.01 },
  plateCount:  { label: "甲片组数", group: "轮廓", value: 30, min: 12, max: 30, step: 1, integer: true },
  radius:      { label: "贴身半径", group: "轮廓", value: 0.86, min: 0.45, max: 1.25, step: 0.02, unit: "m" },
  scatter:     { label: "起手散开", group: "运动", value: 1.45, min: 0.3, max: 2.8, step: 0.05, unit: "m" },
  plateWidth:  { label: "甲片宽度", group: "轮廓", value: 0.60, min: 0.35, max: 1.25, step: 0.02, unit: "m" },
  plateHeight: { label: "甲片高度", group: "轮廓", value: 0.56, min: 0.2, max: 0.9, step: 0.02, unit: "m" },
  heat:        { label: "赤热边缘", group: "明暗", value: 0.06, min: 0.0, max: 1.0, step: 0.01 },
  sparks:      { label: "脱落火星", group: "残留", value: 0.72, min: 0.0, max: 1.5, step: 0.01 },
  assemblyGlow:{ label: "合拢脉冲", group: "动态", value: 0.66, min: 0.0, max: 1.5, step: 0.01 },
  orbitSpeed:  { label: "磁流转速", group: "动态", value: 1.15, min: 0.0, max: 3.0, step: 0.05 },
};

export const ironCoat = {
  id: "coat", label: "铁衣", duration: 3.4, palette: "iron",
  aim: { shape: "self", range: 2.4, radius: 2.4 },
  params: COAT_PARAMS,

  build(a) {
    a.plateMat = createSolidMaterial({ material: "iron", charged: 0.2, seed: 71, floor: 0.34 });
    const variants = [73, 79, 83].map((seed) => withInstances(
      createWedgeGeometry({ seed, thick: 0.22, skew: (seed % 3 - 1) * 0.07 }), 10));
    a.plates = a.pool(variants, a.plateMat, 30,
      Array.from({ length: 30 }, (_, i) => {
        const ring = i % 10;
        const row = Math.floor(i / 10);
        return {
          angle: (ring / 10) * TAU + (row % 2) * 0.21,
          y: 0.32 + row * 0.52,
          delay: row * 0.055 + ring * 0.009,
          out: rand(0.65, 1.25),
          fall: rand(1.1, 2.0),
        };
      }));

    a.sparks = createSpriteMaterial("iron", {
      mode: 2, count: 42, reach: 1.8, size: 0.075, rise: 2.5, shape: 1,
    });
    a.glow(createSpriteGeometry(42), a.sparks, { y: 0.2 });

    // 三段高度不同的合拢脉冲，让甲片不再只是线性平移到身体表面。
    a.assembly = [0, 1, 2].map((i) => {
      const material = createRingMaterial("iron", {
        reach: 1.55 - i * 0.12, thickness: 0.10 + i * 0.018, grow: 0.85, lift: 0.02,
      });
      const mesh = a.glow(createRingGeometry(72), material, { y: 0.34 + i * 0.52 });
      return { material, mesh, delay: i * 0.065 };
    });
    a.magnet = createStrandMaterial("iron", {
      mode: 2, count: 12, reach: 2.15, width: 0.045, jitter: 0.34, curl: 0.82,
    });
    a.magnetMesh = a.glow(createStrandGeometry(36, 12), a.magnet, { y: 0.92 });
  },

  configure(a, p) {
    a.duration = p.duration;
    a.sparks.uniforms.uReach.value = p.radius + p.scatter * 0.55;
    a.magnet.uniforms.uReach.value = p.radius + p.scatter * 0.82;
    a.assembly.forEach(({ material }, i) => {
      material.uniforms.uReach.value = p.radius * (1.78 - i * 0.12);
    });
  },

  animate(a, t) {
    const p = a.p;
    const close = seg(t, 0.04, p.closeEnd);
    const shed = seg(t, p.shedStart, 1);
    a.fill(a.plates, (d, i) => {
      if (i >= p.plateCount || shed > 0.96 - d.delay * 0.2) return null;
      const angle = d.angle + Math.sin(t * 2.2 + i) * 0.018;
      const radius = p.radius + (1 - close) * p.scatter * d.out + shed * d.out * 0.42;
      _v.set(Math.sin(angle) * radius,
        d.y + (1 - close) * (0.25 + d.delay) - shed * d.fall,
        Math.cos(angle) * radius);
      _scale.set(p.plateWidth, p.plateHeight, 0.72);
      return { pos: _v, scale: _scale, spin: angle, axis: _axis.set(0, 1, 0) };
    });
    setCharge(a.plateMat, p.heat + (1 - close) * 0.18 + shed * 0.45);
    setBirth(a.plateMat, (1 - close) * 0.55);

    const settleFade = 1 - seg(t, p.closeEnd + 0.02, p.closeEnd + 0.25);
    a.assembly.forEach(({ material, mesh, delay }, i) => {
      const pulse = seg(t, 0.025 + delay, p.closeEnd - 0.02 + delay);
      material.uniforms.u.value = pulse;
      material.uniforms.uIntensity.value = p.assemblyGlow * pulse * settleFade * (1 - i * 0.12);
      const squeeze = 1.28 - close * 0.28;
      mesh.scale.set(squeeze, 1, squeeze);
      mesh.rotation.y = (i % 2 ? -1 : 1) * t * p.orbitSpeed;
    });
    a.magnet.uniforms.u.value = close;
    a.magnet.uniforms.uIntensity.value = p.assemblyGlow * (1 - shed)
      * (0.35 + 0.65 * settleFade);
    a.magnetMesh.rotation.y = t * TAU * p.orbitSpeed;

    a.sparks.uniforms.u.value = Math.max(close * 0.32, shed);
    a.sparks.uniforms.uIntensity.value = p.sparks * (close * (1 - shed) * 0.20 + shed);
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 断喝 · Shout —— 自身 / 纸
 * 签名：纸片翻到正面才闪白，侧面几乎消失。
 * 参考：refs/shout/01-三阶段概念.png
 * ══════════════════════════════════════════════════════════════════════ */

const SHOUT_PARAMS = {
  duration:    { label: "总时长", group: "时间", value: 1.2, min: 0.7, max: 2.2, step: 0.02, unit: "s" },
  burstEnd:    { label: "炸开结束", group: "时间", value: 0.50, min: 0.24, max: 0.68, step: 0.01 },
  fallStart:   { label: "飘落起点", group: "时间", value: 0.62, min: 0.42, max: 0.82, step: 0.01 },
  paperCount:  { label: "符纸数量", group: "轮廓", value: 48, min: 12, max: 48, step: 1, integer: true },
  reach:       { label: "爆开半径", group: "轮廓", value: 3.8, min: 1.5, max: 6.0, step: 0.1, unit: "m" },
  paperSize:   { label: "纸片尺寸", group: "轮廓", value: 0.34, min: 0.12, max: 0.65, step: 0.01, unit: "m" },
  lift:        { label: "上扬幅度", group: "运动", value: 1.65, min: 0.2, max: 3.5, step: 0.05, unit: "m" },
  flipSpeed:   { label: "翻面速度", group: "运动", value: 9.0, min: 1.0, max: 18.0, step: 0.2 },
  fall:        { label: "飘落距离", group: "运动", value: 2.1, min: 0.4, max: 4.0, step: 0.05, unit: "m" },
  glyph:       { label: "符字亮度", group: "明暗", value: 0.04, min: 0.0, max: 1.0, step: 0.01 },
  shockAmount: { label: "声浪强度", group: "动态", value: 0.88, min: 0.0, max: 1.6, step: 0.01 },
  inkAmount:   { label: "墨屑强度", group: "动态", value: 0.58, min: 0.0, max: 1.5, step: 0.01 },
};

export const paperShout = {
  id: "shout", label: "断喝", duration: 1.2, palette: "porcelain",
  aim: { shape: "self", range: 4.0, radius: 4.0 },
  params: SHOUT_PARAMS,

  build(a) {
    a.paperMat = createSolidMaterial({ material: "paper", charged: 0.12, seed: 89, floor: 0.45 });
    // NPR 会把略暖的纸白也向朱红侧拉；断喝需要“白纸 + 少量红字”的面积关系。
    const ink = a.paperMat.userData.forgeUniforms;
    ink.uBody.value.set("#f4f4f0");
    ink.uDark.value.set("#bcbcb6");
    ink.uSeam.value.set("#7a2c24");
    ink.uHot.value.set("#ffffff");
    const variants = [0.08, -0.06, 0.12].map((fold, i) => {
      // 纸面放在 XZ，paper shader 的方角符纹才能同时读到横纵坐标；
      // 放在默认 XY 会让 z 恒定，整张纸都命中同一条红纹。
      const paper = new PlaneGeometry(0.72, 1.34, 1, 2)
        .rotateX(-Math.PI / 2).toNonIndexed();
      const pos = paper.getAttribute("position");
      for (let k = 0; k < pos.count; k += 1) {
        const z = pos.getZ(k);
        pos.setY(k, (1 - Math.min(1, Math.abs(z) / 0.67)) * fold);
        pos.setX(k, pos.getX(k) + z * (i - 1) * 0.045);
      }
      pos.needsUpdate = true;
      paper.computeVertexNormals();
      return withInstances(paper, 16);
    });
    a.papers = a.pool(variants, a.paperMat, 48,
      Array.from({ length: 48 }, (_, i) => ({
        angle: (i / 48) * TAU + rand(-0.09, 0.09),
        elev: rand(-0.28, 0.72),
        reach: rand(0.68, 1.08),
        spin: rand(-1, 1),
        ax: rand(-1, 1), ay: rand(-1, 1), az: rand(-1, 1),
        delay: rand(0, 0.16),
      })));

    a.shockwaves = [0, 1, 2].map((i) => {
      const material = createRingMaterial(i === 2 ? "vermilion" : "porcelain", {
        reach: 3.8, thickness: 0.16 + i * 0.08, grow: 0.72 - i * 0.08, lift: 0.04,
      });
      const mesh = a.glow(createRingGeometry(96), material, { y: 0.06 + i * 0.46 });
      return { material, mesh, delay: i * 0.045 };
    });
    a.voice = createStrandMaterial("porcelain", {
      mode: 1, count: 14, reach: 4.2, width: 0.046, jitter: 0.18, curl: 0.12,
    });
    a.voiceMesh = a.glow(createStrandGeometry(32, 14), a.voice, { y: 1.22 });
    a.inkDust = createSpriteMaterial("ash", {
      mode: 2, count: 38, reach: 4.0, size: 0.075, rise: 1.8, shape: 1,
    });
    a.inkMesh = a.glow(createSpriteGeometry(38), a.inkDust, { y: 0.84 });
  },

  configure(a, p) {
    a.duration = p.duration;
    a.voice.uniforms.uReach.value = p.reach * 1.06;
    a.inkDust.uniforms.uReach.value = p.reach;
    a.shockwaves.forEach(({ material }, i) => {
      material.uniforms.uReach.value = p.reach * (0.86 + i * 0.08);
    });
  },

  animate(a, t) {
    const p = a.p;
    const burst = Math.pow(seg(t, 0.06, p.burstEnd), 1.35);
    const fall = seg(t, p.fallStart, 1);
    a.fill(a.papers, (d, i) => {
      if (i >= p.paperCount || fall > 0.94 + d.delay * 0.25) return null;
      const r = p.reach * d.reach * burst;
      _v.set(Math.cos(d.angle) * r,
        1.35 + Math.sin(d.elev) * r * 0.48 + burst * p.lift * d.elev - fall * p.fall * (0.55 + d.delay),
        Math.sin(d.angle) * r);
      _axis.set(d.ax, d.ay, d.az).normalize();
      const flash = 0.76 + Math.abs(Math.sin((t + d.delay) * p.flipSpeed)) * 0.34;
      _scale.setScalar(p.paperSize * flash * (1 - fall * 0.18));
      return { pos: _v, scale: _scale, spin: d.spin + t * p.flipSpeed, axis: _axis };
    });
    setCharge(a.paperMat, p.glyph * (1 - fall * 0.72));
    setBirth(a.paperMat, (1 - burst) * 0.8);

    a.shockwaves.forEach(({ material, mesh, delay }, i) => {
      const wave = seg(t, 0.035 + delay, p.burstEnd * (0.70 + i * 0.08));
      const fade = 1 - seg(t, p.burstEnd * (0.55 + i * 0.06), p.fallStart + delay);
      material.uniforms.u.value = wave;
      material.uniforms.uIntensity.value = p.shockAmount * wave * fade * (1 - i * 0.16);
      mesh.rotation.y = (i % 2 ? -1 : 1) * t * (1.4 + i * 0.35);
    });
    a.voice.uniforms.u.value = burst;
    a.voice.uniforms.uIntensity.value = p.shockAmount * burst * (1 - fall) * 0.88;
    a.voiceMesh.rotation.y = t * 0.62;
    const ink = seg(t, 0.10, p.burstEnd + 0.10);
    a.inkDust.uniforms.u.value = ink;
    a.inkDust.uniforms.uIntensity.value = p.inkAmount * ink * (1 - fall * 0.72);
    a.inkMesh.rotation.y = -t * 1.25;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 碑压 · Slab Press —— 区域 / 岩
 * 签名：正面是一堵墙、侧面只剩一条线；落地后仍然站着。
 * 参考：refs/slab/01-三阶段概念.png
 * ══════════════════════════════════════════════════════════════════════ */

const SLAB_PARAMS = {
  duration:    { label: "总时长", group: "时间", value: 1.4, min: 0.9, max: 2.8, step: 0.02, unit: "s" },
  impactAt:    { label: "落地时刻", group: "时间", value: 0.42, min: 0.24, max: 0.58, step: 0.01 },
  tipStart:    { label: "倾倒起点", group: "时间", value: 0.68, min: 0.52, max: 0.86, step: 0.01 },
  width:       { label: "石碑宽度", group: "轮廓", value: 3.2, min: 1.5, max: 5.5, step: 0.1, unit: "m" },
  height:      { label: "石碑高度", group: "轮廓", value: 5.2, min: 2.5, max: 8.0, step: 0.1, unit: "m" },
  thickness:   { label: "石碑厚度", group: "轮廓", value: 1.45, min: 0.5, max: 2.8, step: 0.05 },
  dropHeight:  { label: "坠落高度", group: "运动", value: 8.5, min: 4.0, max: 14.0, step: 0.2, unit: "m" },
  tipAngle:    { label: "倾倒角度", group: "运动", value: 0.34, min: -0.8, max: 0.8, step: 0.01, unit: "rad" },
  crackRadius: { label: "裂纹半径", group: "残留", value: 3.8, min: 1.2, max: 6.5, step: 0.1, unit: "m" },
  dust:        { label: "尘浪强度", group: "明暗", value: 0.86, min: 0.0, max: 1.5, step: 0.01 },
  shardAmount: { label: "崩石数量", group: "动态", value: 16, min: 0, max: 18, step: 1, integer: true },
  aftershock:  { label: "二次震波", group: "动态", value: 0.72, min: 0.0, max: 1.5, step: 0.01 },
};

export const slabPress = {
  id: "slab", label: "碑压", duration: 1.4, palette: "bone",
  aim: { shape: "zone", range: 20, radius: 3.8 },
  params: SLAB_PARAMS,

  build(a) {
    a.slabMat = createSolidMaterial({ material: "stone", charged: 0.08, seed: 103, floor: 0.32 });
    const rock = a.slabMat.userData.forgeUniforms;
    rock.uBody.value.set("#e5e3df");
    rock.uDark.value.set("#85827e");
    a.slab = a.solid(withInstances(createWedgeGeometry({ seed: 107, thick: 0.18, skew: 0.08 }), 1), a.slabMat);

    a.scarMat = createSolidMaterial({ material: "char", charged: 0.28, seed: 109, floor: 0.18 });
    a.scar = a.solid(withInstances(new PlaneGeometry(1, 1, 1, 1), 1), a.scarMat);

    a.crack = createDiscMaterial("ash", { radius: 3.8, mode: 2, fill: 0.82, hold: true });
    a.glow(createDiscGeometry(96, 12), a.crack, { y: 0.035 });
    a.impact = createRingMaterial("mist", { reach: 3.5, thickness: 0.55, grow: 0.55, lift: 0.05 });
    a.glow(createRingGeometry(96), a.impact);
    a.dust = createSpriteMaterial("mist", { mode: 1, count: 54, reach: 3.8, size: 0.24, rise: 1.5, shape: 0 });
    a.glow(createSpriteGeometry(54), a.dust);

    a.warning = createRingMaterial("ash", { reach: 3.8, thickness: 0.12, grow: 0.92, lift: 0.025 });
    a.glow(createRingGeometry(88), a.warning);
    a.fallLines = createStrandMaterial("mist", {
      mode: 0, count: 14, width: 0.065, jitter: 0.28, spread: 0.72,
    });
    a.glow(createStrandGeometry(30, 14), a.fallLines);
    a.fallChips = createSpriteMaterial("bone", {
      mode: 2, count: 30, reach: 2.4, size: 0.09, rise: 2.0, shape: 1,
    });
    a.fallChipMesh = a.glow(createSpriteGeometry(30), a.fallChips);

    a.shards = a.pool(
      [149, 151, 157].map((seed) => withInstances(
        createWedgeGeometry({ seed, thick: 0.24, skew: (seed % 4 - 1.5) * 0.08 }), 6)),
      a.slabMat, 18,
      Array.from({ length: 18 }, (_, i) => ({
        angle: (i / 18) * TAU + rand(-0.15, 0.15),
        reach: rand(0.62, 1.18), up: rand(0.7, 1.5),
        size: rand(0.12, 0.26), spin: rand(-2.4, 2.4), delay: rand(0, 0.10),
      })));
    a.aftershock = createRingMaterial("porcelain", {
      reach: 4.4, thickness: 0.26, grow: 0.62, lift: 0.08,
    });
    a.glow(createRingGeometry(96), a.aftershock);
  },

  configure(a, p) {
    a.duration = p.duration;
    a.crack.uniforms.uRadius.value = p.crackRadius;
    a.impact.uniforms.uReach.value = p.crackRadius;
    a.dust.uniforms.uReach.value = p.crackRadius;
    a.warning.uniforms.uReach.value = p.crackRadius * 0.92;
    a.aftershock.uniforms.uReach.value = p.crackRadius * 1.22;
    a.fallChips.uniforms.uReach.value = p.width * 0.76;
  },

  animate(a, t) {
    const p = a.p;
    const drop = seg(t, 0.02, p.impactAt);
    const hit = seg(t, p.impactAt, Math.min(0.9, p.impactAt + 0.18));
    const tip = seg(t, p.tipStart, 1);

    const slabY = p.dropHeight * (1 - Math.pow(drop, 1.65)) + 0.035;
    _v.set(0, slabY, 0);
    _scale.set(p.width, p.height, p.thickness);
    _q.setFromAxisAngle(_axis.set(0, 0, 1), p.tipAngle * tip * tip);
    a.place(a.slab, _v, _scale, _q);
    setBirth(a.slabMat, (1 - hit) * seg(t, p.impactAt - 0.05, p.impactAt + 0.02));

    _v.set(0, 0.018, 0);
    _scale.set(p.width * 1.28, p.width * 0.86, 1);
    _q.setFromAxisAngle(_axis.set(1, 0, 0), -Math.PI / 2);
    a.place(a.scar, _v, _scale, _q);
    setCharge(a.scarMat, 0.34 * (1 - seg(t, 0.76, 1)));

    a.crack.uniforms.u.value = hit;
    a.crack.uniforms.uIntensity.value = 0.75 * hit;
    a.impact.uniforms.u.value = hit;
    a.impact.uniforms.uIntensity.value = p.dust * (1 - seg(t, p.impactAt + 0.14, p.tipStart));
    a.dust.uniforms.u.value = hit;
    a.dust.uniforms.uIntensity.value = p.dust * hit;

    const warn = seg(t, 0.0, p.impactAt * 0.72);
    const warnFade = 1 - seg(t, p.impactAt * 0.66, p.impactAt);
    a.warning.uniforms.u.value = warn;
    a.warning.uniforms.uIntensity.value = 0.62 * warn * warnFade;

    const falling = seg(t, 0.035, p.impactAt * 0.84)
      * (1 - seg(t, p.impactAt - 0.045, p.impactAt + 0.012));
    a.fallLines.uniforms.uFrom.value.set(0, slabY + Math.min(4.2, p.dropHeight * 0.48), 0);
    a.fallLines.uniforms.uTo.value.set(0, slabY + p.height * 0.08, 0);
    a.fallLines.uniforms.u.value = drop;
    a.fallLines.uniforms.uIntensity.value = 0.38 * falling;
    a.fallChipMesh.position.set(0, slabY, 0);
    a.fallChips.uniforms.u.value = drop;
    a.fallChips.uniforms.uIntensity.value = p.dust * 0.42 * falling;

    const eject = seg(t, p.impactAt, Math.min(0.96, p.impactAt + 0.34));
    const shardFade = 1 - seg(t, p.impactAt + 0.25, 1);
    a.fill(a.shards, (d, i) => {
      if (i >= p.shardAmount || eject <= d.delay) return null;
      const fly = seg(eject, d.delay, 1);
      const r = p.crackRadius * 0.68 * d.reach * fly;
      _v.set(Math.cos(d.angle) * r,
        0.08 + Math.sin(fly * Math.PI) * d.up - fly * 0.18,
        Math.sin(d.angle) * r);
      _scale.setScalar(d.size * shardFade);
      _axis.set(Math.sin(d.angle), 0.6, Math.cos(d.angle)).normalize();
      return { pos: _v, scale: _scale, spin: d.spin * fly, axis: _axis };
    });

    const echo = seg(t, p.impactAt + 0.10, Math.min(0.98, p.impactAt + 0.36));
    const echoFade = 1 - seg(t, p.impactAt + 0.30, p.tipStart + 0.20);
    a.aftershock.uniforms.u.value = echo;
    a.aftershock.uniforms.uIntensity.value = p.aftershock * echo * echoFade;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 翻涌 · Frozen Surge —— 直线 / 冰
 * 签名：能看见卷进去的内壁；收尾定格成墙而不是塌落。
 * 参考：refs/surge/01-三阶段概念.png
 * ══════════════════════════════════════════════════════════════════════ */

const SURGE_PARAMS = {
  duration:    { label: "总时长", group: "时间", value: 2.0, min: 1.2, max: 3.8, step: 0.05, unit: "s" },
  riseEnd:     { label: "卷浪成形", group: "时间", value: 0.34, min: 0.16, max: 0.55, step: 0.01 },
  freezeStart: { label: "冻结起点", group: "时间", value: 0.68, min: 0.48, max: 0.84, step: 0.01 },
  travel:      { label: "推进比例", group: "运动", value: 0.54, min: 0.45, max: 1.1, step: 0.01 },
  waveWidth:   { label: "浪墙宽度", group: "轮廓", value: 1.95, min: 1.0, max: 4.2, step: 0.05, unit: "m" },
  waveHeight:  { label: "卷口高度", group: "轮廓", value: 2.00, min: 0.8, max: 4.0, step: 0.05, unit: "m" },
  thickness:   { label: "冰层厚度", group: "轮廓", value: 0.44, min: 0.16, max: 1.2, step: 0.02, unit: "m" },
  layers:      { label: "卷浪层数", group: "轮廓", value: 2, min: 1, max: 3, step: 1, integer: true },
  frostWidth:  { label: "霜纹宽度", group: "残留", value: 0.075, min: 0.02, max: 0.2, step: 0.005, unit: "m" },
  chips:       { label: "冰屑强度", group: "残留", value: 0.60, min: 0.0, max: 1.5, step: 0.01 },
  charge:      { label: "裂隙余温", group: "明暗", value: 0.08, min: 0.0, max: 0.8, step: 0.01 },
  mistAmount:  { label: "浪尖冻雾", group: "动态", value: 0.52, min: 0.0, max: 1.6, step: 0.01 },
  rimeCount:   { label: "沿途冰棱", group: "动态", value: 8, min: 0, max: 18, step: 1, integer: true },
  snapAmount:  { label: "封冻脆响", group: "动态", value: 0.92, min: 0.0, max: 1.6, step: 0.01 },
};

export const frozenSurge = {
  id: "surge", label: "翻涌", duration: 2.0, palette: "bone",
  aim: { shape: "line", range: 20 },
  params: SURGE_PARAMS,

  build(a) {
    a.iceMat = createSolidMaterial({ material: "ice", charged: 0.05, seed: 113, floor: 0.34 });
    const ice = a.iceMat.userData.forgeUniforms;
    ice.uBody.value.set("#f2f3f0");
    ice.uDark.value.set("#aeb3b2");
    ice.uSeam.value.set("#ffffff");
    ice.uHot.value.set("#e4faff");
    a.scrolls = [0, 1, 2].map((i) => a.solid(withInstances(createScrollGeometry({
      turns: 0.62 + i * 0.10, steps: 84, width: 0.44 - i * 0.04, r0: 1.0,
      r1: 0.15 + i * 0.025, seed: 127 + i * 6, planar: true,
    }), 1), a.iceMat));

    a.wall = a.pool(
      [131, 137].map((seed) => withInstances(
        createWedgeGeometry({ seed, thick: 0.20, skew: (seed % 5 - 2) * 0.08 }), 6)),
      a.iceMat, 11,
      Array.from({ length: 11 }, (_, i) => ({
        x: i / 10 - 0.5,
        height: rand(0.62, 1.18),
        delay: Math.abs(i - 5) * 0.035,
        lean: rand(-0.16, 0.16),
      })));

    a.frost = [0, 1, 2].map((i) => {
      const m = createStrandMaterial("mist", {
        mode: 0, count: 2, width: 0.075, jitter: 0.22 + i * 0.04, spread: 0.32,
      });
      a.glow(createStrandGeometry(36, 2), m, { y: 0.035 });
      return m;
    });
    a.chips = createSpriteMaterial("mist", {
      mode: 1, count: 46, reach: 2.8, size: 0.105, rise: 2.0, shape: 1,
    });
    a.chipMesh = a.glow(createSpriteGeometry(46), a.chips);

    a.crestMist = createSpriteMaterial("mist", {
      mode: 2, count: 64, reach: 2.8, size: 0.16, rise: 2.8, shape: 0,
    });
    a.crestMistMesh = a.glow(createSpriteGeometry(64), a.crestMist);

    a.rime = a.pool(
      [163, 167, 173].map((seed) => withInstances(
        createWedgeGeometry({ seed, thick: 0.16, skew: (seed % 5 - 2) * 0.06 }), 6)),
      a.iceMat, 18,
      Array.from({ length: 18 }, (_, i) => ({
        at: 0.08 + (i / 17) * 0.84,
        x: (i % 2 ? -1 : 1) * rand(0.18, 0.88),
        height: rand(0.20, 0.52), width: rand(0.09, 0.19),
        delay: rand(0.0, 0.045), lean: rand(-0.32, 0.32),
      })));
    a.snap = createRingMaterial("porcelain", {
      reach: 3.3, thickness: 0.32, grow: 0.58, lift: 0.16,
    });
    a.snapMesh = a.glow(createRingGeometry(96), a.snap);
  },

  configure(a, p) {
    a.duration = p.duration;
    for (const m of a.frost) m.uniforms.uWidth.value = p.frostWidth;
    a.chips.uniforms.uReach.value = p.waveWidth * 1.25;
    a.crestMist.uniforms.uReach.value = p.waveWidth * 1.18;
    a.snap.uniforms.uReach.value = p.waveWidth * 1.48;
  },

  animate(a, t) {
    const p = a.p;
    const rise = Math.pow(seg(t, 0.03, p.riseEnd), 0.66);
    const freeze = seg(t, p.freezeStart, 1);
    const advance = seg(t, 0.08, p.freezeStart);
    const travel = advance * a.length * p.travel;

    _q.setFromAxisAngle(_axis.set(1, 0, 0), -Math.PI / 2);
    a.scrolls.forEach((mesh, i) => {
      mesh.visible = i < p.layers;
      const layer = 1 - i * 0.14;
      _v.set(0, p.waveHeight * (0.72 - i * 0.045) * rise,
        travel - i * p.thickness * 0.55);
      _scale.set(p.waveWidth * layer * rise,
        p.thickness * (1 + i * 0.16), p.waveHeight * layer * rise);
      a.place(mesh, _v, _scale, _q);
    });
    a.fill(a.wall, (d, i) => {
      if (i < 2 || i > 8) return null;
      const grow = seg(freeze, d.delay, d.delay + 0.62);
      if (grow <= 0) return null;
      const h = p.waveHeight * d.height * 0.62 * Math.pow(grow, 0.62);
      _v.set(d.x * p.waveWidth * 1.18, 0.025, travel - p.thickness * 0.45);
      _scale.set(p.waveWidth * 0.085, h, p.thickness * 0.78);
      return { pos: _v, scale: _scale, spin: d.lean, axis: _axis.set(0, 0, 1) };
    });
    setBirth(a.iceMat, (1 - rise) * 0.75);
    setCharge(a.iceMat, p.charge + freeze * 0.05);

    a.frost.forEach((m, i) => {
      const x = (i - 1) * p.waveWidth * 0.34;
      m.uniforms.uFrom.value.set(x * 0.2, 0, 0);
      m.uniforms.uTo.value.set(x, 0, travel);
      m.uniforms.u.value = Math.min(1, rise + i * 0.05);
      m.uniforms.uIntensity.value = 0.72 + freeze * 0.22;
    });

    a.chipMesh.position.set(0, p.waveHeight * 0.82 * rise, travel);
    a.chips.uniforms.u.value = t;
    a.chips.uniforms.uIntensity.value = p.chips * rise * (0.55 + freeze * 0.45);

    // 浪尖冻雾持续跟随卷口，沿途冰棱按通过顺序逐根长出。
    a.crestMistMesh.position.set(0, p.waveHeight * 0.68 * rise, travel - p.thickness * 0.12);
    a.crestMistMesh.rotation.y = -t * 0.84;
    a.crestMist.uniforms.u.value = t;
    a.crestMist.uniforms.uIntensity.value = p.mistAmount * rise * (1 - freeze * 0.36);

    a.fill(a.rime, (d, i) => {
      if (i >= p.rimeCount) return null;
      const grow = seg(advance, d.at + d.delay, d.at + d.delay + 0.10);
      if (grow <= 0) return null;
      const h = p.waveHeight * d.height * 0.64 * Math.pow(grow, 0.58);
      _v.set(d.x * p.waveWidth, 0.025, d.at * a.length * p.travel);
      _scale.set(p.waveWidth * d.width * 0.74, h, p.thickness * (0.26 + d.width));
      return { pos: _v, scale: _scale, spin: d.lean, axis: _axis.set(0, 0, 1) };
    });

    const snap = seg(t, p.freezeStart, Math.min(0.96, p.freezeStart + 0.18));
    const snapFade = 1 - seg(t, p.freezeStart + 0.14, 1);
    a.snapMesh.position.set(0, 0.03, a.length * p.travel);
    a.snap.uniforms.u.value = snap;
    a.snap.uniforms.uIntensity.value = p.snapAmount * snap * snapFade;
  },

  focus(a, t) { return seg(t, 0.08, a.p.freezeStart) * a.length * a.p.travel; },
};

export const BATCH_6 = [mistVeil, ironCoat, paperShout, slabPress, frozenSurge];
