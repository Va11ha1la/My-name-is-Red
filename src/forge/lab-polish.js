/**
 * 特效工作台的“导入技能密度”实验层，也是主游戏增强配方的验收来源。
 *
 * 工作台通过 vfxlab.js 做 A/B；主游戏由 game-polish.js 以独立运行实例复用。
 * 第一轮专门给「雷池」做 A/B：
 *   - 真实点光，而不只是把材质颜色乘亮；
 *   - 按秒发射的火花 / 上升微粒 / 烟 / 碎屑；
 *   - 独立的程序化场地纹理与持续余波；
 *   - 持续效果读真实秒数，避免统一加速曲线导致前密后疏。
 */

import {
  AdditiveBlending,
  Color,
  DoubleSide,
  Mesh,
  PlaneGeometry,
  PointLight,
  ShaderMaterial,
  Vector3,
} from "three";
import { noiseGLSL } from "../casting/linear/shaders/lib/noise.glsl.js";
import { ParticleEngine, Shape } from "./particles.js";
import { BurstSystem, DecalKind, DecalSystem } from "./decals.js";
import { frame as materialFrame } from "./materials.js";
import { PALETTES } from "./palette.js";
import { ForgeLabExtraPolish } from "./lab-polish-extra.js";

const TAU = Math.PI * 2;
const UP = new Vector3(0, 1, 0);
const _pos = new Vector3();
const _dir = new Vector3();

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / Math.max(1e-5, b - a));
  return t * t * (3 - 2 * t);
};
const hash11 = (v) => {
  const n = Math.sin(v * 127.1) * 43758.5453123;
  return n - Math.floor(n);
};

const FIELD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * 雷池的第二层地表。
 *
 * 原技能的 disc 负责“这里有一个领域”；这层负责导入技能里更细的表面信息：
 * 扭曲电脉、压力环、边界刻度和中心热核。全部是程序纹理，不依赖贴图文件。
 */
const FIELD_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uTexture;
  uniform float uPulseRate;
  uniform vec3 uColorEdge;
  uniform vec3 uColorCore;
  varying vec2 vUv;

  ${noiseGLSL}

  #define TAU 6.28318530718

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);
    vec2 warp = vec2(
      snoise(vec3(p * 1.55, uTime * 0.16)),
      snoise(vec3(p.yx * 1.85 + 8.7, -uTime * 0.13))
    ) * 0.18 * uTexture;
    vec2 q = p + warp;
    float qr = length(q);

    // 噪声吃进阈值，得到真正弯折的电脉；只乘亮度仍会保留圆滑底图。
    float veinNoise = snoise(vec3(q * 4.2, uTime * 0.34));
    float veins = 1.0 - smoothstep(0.035, 0.18, abs(veinNoise));
    veins *= 1.0 - smoothstep(0.22, 0.98, qr);

    float rings = 0.5 + 0.5 * cos((qr * 4.4 - uTime * 0.82) * TAU);
    rings = pow(rings, 11.0) * (1.0 - smoothstep(0.82, 1.0, qr));

    float boundary = 1.0 - smoothstep(0.018, 0.055, abs(r - 0.92));
    float ticks = pow(max(0.0, cos(angle * 10.0 - uTime * 0.9)), 22.0)
                * smoothstep(0.78, 0.88, r)
                * (1.0 - smoothstep(0.95, 1.0, r));
    float core = 1.0 - smoothstep(0.02, 0.24, r);

    /* 地盘只承载结构，不能再是一整块发光填色。NPR 会把大面积连续红色
       压进同一明度档；把亮度集中回脉络、刻度和边界，中心才有呼吸。 */
    float body = (1.0 - smoothstep(0.12, 1.0, r))
               * (0.022 + veins * 0.38 * uTexture + rings * 0.10);
    float pulse = 0.82 + 0.18 * sin(uTime * uPulseRate * TAU);
    float energy = body + boundary * 0.72 + ticks * 0.50 + core * 0.24;
    float alpha = clamp(energy, 0.0, 1.0) * uOpacity * pulse;
    if (alpha < 0.012) discard;

    vec3 color = mix(uColorEdge, uColorCore,
      clamp(boundary + ticks + core * 0.8, 0.0, 1.0));
    gl_FragColor = vec4(color * (0.60 + alpha * 0.62), alpha);
  }
`;

export const LAB_POLISH_DEFAULTS = Object.freeze({
  light: 0.85,
  particles: 0.8,
  texture: 0.72,
  pulseRate: 1.5,
});

const NO_EXTRA_POLISH = Object.freeze({
  supports: () => false,
  labelFor: () => null,
  defaultsFor: () => null,
  valuesFor: () => null,
  select: () => false,
  configure: () => {},
  setEnabled: () => {},
  setViewport: () => {},
  update: () => {},
  reset: () => {},
  stats: () => ({ enabled: false, active: false, liveParticles: 0, lightIntensity: 0 }),
  dispose: () => {},
});

export class ForgeLabPolish {
  constructor({
    scene,
    forge,
    includeExtra = true,
    retime = true,
    particleScale = 1,
    lightScale = 1,
    lightDistanceScale = 1,
  } = {}) {
    if (!scene || !forge) throw new Error("ForgeLabPolish requires scene and forge");
    this.scene = scene;
    this.forge = forge;
    this.retime = !!retime;
    this.lightScale = Math.max(0, lightScale);
    this.lightDistanceScale = Math.max(0.1, lightDistanceScale);
    this.enabled = true;
    this.params = { ...LAB_POLISH_DEFAULTS };

    const arc = PALETTES.arc;
    const mist = PALETTES.mist;
    const iron = PALETTES.iron;
    this.colors = {
      core: new Color(arc.hot),
      edge: new Color(arc.glow),
      body: new Color(arc.core),
      mist: new Color(mist.mid),
      smoke: new Color(mist.body),
      debris: new Color(iron.mid),
    };

    this.fieldMaterial = new ShaderMaterial({
      uniforms: {
        uTime: materialFrame.uTime,
        uOpacity: { value: 0 },
        uTexture: { value: 1 },
        uPulseRate: { value: 1.5 },
        uColorEdge: { value: this.colors.body.clone() },
        // 白色只留给电弧和粒子的热核；大面积地盘边缘用淡暖色，避免白圈抢主体。
        uColorCore: { value: new Color(arc.mid) },
      },
      vertexShader: FIELD_VERTEX,
      fragmentShader: FIELD_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: DoubleSide,
      toneMapped: false,
    });
    this.field = new Mesh(
      new PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      this.fieldMaterial
    );
    this.field.name = "LabPolish:StormField";
    this.field.renderOrder = 11;
    this.field.frustumCulled = false;
    this.field.visible = false;
    scene.add(this.field);

    this.light = new PointLight(this.colors.edge, 0, 12, 2);
    this.light.name = "LabPolish:StormLight";
    this.light.castShadow = false;
    this.light.visible = false;
    scene.add(this.light);

    const capacity = (value) => Math.max(32, Math.ceil(value * Math.max(0.1, particleScale)));
    this.particles = new ParticleEngine(scene);
    this.sparks = this.particles.get("lab.pool.sparks", {
      capacity: capacity(2600), shape: Shape.STREAK, additive: true, stretch: true,
    });
    this.motes = this.particles.get("lab.pool.updraft", {
      capacity: capacity(2200), shape: Shape.EMBER, additive: true,
    });
    this.smoke = this.particles.get("lab.pool.smoke", {
      capacity: capacity(1200), shape: Shape.SMOKE, additive: false,
    });
    this.debris = this.particles.get("lab.pool.debris", {
      capacity: capacity(900), shape: Shape.SHARD, additive: false,
    });
    this.#configureParticleMaterials();

    this.decals = new DecalSystem(scene);
    this.bursts = new BurstSystem(scene, 8);
    for (const pool of this.decals.pools.values()) pool.mesh.renderOrder = 9;
    this.smoke.mesh.renderOrder = 10;
    this.debris.mesh.renderOrder = 11;
    this.sparks.mesh.renderOrder = 12;
    this.motes.mesh.renderOrder = 12;

    this._active = false;
    this._lastAge = 0;
    this._statsAge = 0;
    this._liveParticles = 0;
    this._emitAcc = { sparks: 0, motes: 0, smoke: 0, debris: 0 };
    this._nextArc = 0;
    this._nextPulse = 0;
    this.selectedId = "pool";
    this.extra = includeExtra
      ? new ForgeLabExtraPolish({ scene, forge })
      : NO_EXTRA_POLISH;
  }

  #configureParticleMaterials() {
    Object.assign(this.sparks.uniforms, this.sparks.uniforms);
    this.sparks.uniforms.uGravity.value.set(0, -13, 0);
    this.sparks.uniforms.uDrag.value = 0.72;
    this.sparks.uniforms.uTurbulence.value = 0.24;
    this.sparks.uniforms.uSizeIn.value = 0.025;
    this.sparks.uniforms.uSizeOut.value = 0.58;
    this.sparks.uniforms.uEndSize.value = 0.08;
    this.sparks.uniforms.uFadeIn.value = 0.02;
    this.sparks.uniforms.uFadeOut.value = 0.52;
    this.sparks.uniforms.uOpacity.value = 0.76;

    this.motes.uniforms.uGravity.value.set(0, 3.4, 0);
    this.motes.uniforms.uDrag.value = 1.45;
    this.motes.uniforms.uTurbulence.value = 0.72;
    this.motes.uniforms.uSizeIn.value = 0.08;
    this.motes.uniforms.uSizeOut.value = 0.50;
    this.motes.uniforms.uEndSize.value = 0.22;
    this.motes.uniforms.uOpacity.value = 0.64;

    this.smoke.uniforms.uGravity.value.set(0, 0.72, 0);
    this.smoke.uniforms.uDrag.value = 1.05;
    this.smoke.uniforms.uTurbulence.value = 0.62;
    this.smoke.uniforms.uSizeIn.value = 0.10;
    this.smoke.uniforms.uSizeOut.value = 0.62;
    this.smoke.uniforms.uEndSize.value = 2.15;
    this.smoke.uniforms.uOpacity.value = 0.12;

    this.debris.uniforms.uGravity.value.set(0, -15.5, 0);
    this.debris.uniforms.uDrag.value = 0.28;
    this.debris.uniforms.uTurbulence.value = 0.18;
    this.debris.uniforms.uSizeIn.value = 0.03;
    this.debris.uniforms.uSizeOut.value = 0.72;
    this.debris.uniforms.uEndSize.value = 0.52;
    this.debris.uniforms.uOpacity.value = 0.58;
  }

  supports(id) {
    return id === "pool" || this.extra.supports(id);
  }

  labelFor(id) {
    if (id === "pool") return "雷池 · Voltaic Snare 基准";
    return this.extra.labelFor(id);
  }

  defaultsFor(id) {
    if (id === "pool") return LAB_POLISH_DEFAULTS;
    return this.extra.defaultsFor(id);
  }

  valuesFor(id = this.selectedId) {
    if (id === "pool") return { ...this.params };
    return this.extra.valuesFor(id);
  }

  select(id) {
    if (this.selectedId !== id) this.reset();
    this.selectedId = id;
    if (!this.supports(id)) {
      return false;
    }
    if (this.extra.supports(id)) this.extra.select(id);
    return true;
  }

  configure(values = {}) {
    if (this.extra.supports(this.selectedId)) {
      this.extra.configure(values);
      return;
    }
    for (const key of Object.keys(LAB_POLISH_DEFAULTS)) {
      const value = Number(values[key]);
      if (Number.isFinite(value)) this.params[key] = Math.max(0, value);
    }
    this.fieldMaterial.uniforms.uTexture.value = this.params.texture;
    this.fieldMaterial.uniforms.uPulseRate.value = this.params.pulseRate;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.extra.setEnabled(this.enabled);
    if (!this.enabled) this.reset();
  }

  setViewport(width, height, pixelRatio = 1) {
    materialFrame.uResolution.value.set(
      Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio));
    this.extra.setViewport(width, height, pixelRatio);
  }

  #resetPool() {
    this._active = false;
    this._lastAge = 0;
    this._statsAge = 0;
    this._liveParticles = 0;
    for (const key of Object.keys(this._emitAcc)) this._emitAcc[key] = 0;
    this._nextArc = 0;
    this._nextPulse = 0;
    this.light.intensity = 0;
    this.light.visible = false;
    this.field.visible = false;
    this.fieldMaterial.uniforms.uOpacity.value = 0;
    this.particles.reset();
    this.decals.reset();
    this.bursts.reset();
    this.#restorePoolMaterial();
  }

  reset() {
    this.#resetPool();
    this.extra.reset();
  }

  #restorePoolMaterial() {
    const pool = this.forge.abilities.get("pool");
    const hold = pool?.mesh?.uniforms?.uHold;
    if (hold) hold.value = 0;
  }

  #begin(ability, time) {
    this._active = true;
    this._lastAge = ability.age;
    for (const key of Object.keys(this._emitAcc)) this._emitAcc[key] = 0;
    this._nextArc = 0.08;
    this._nextPulse = 0.12;

    const radius = ability.spec.aim?.radius ?? ability.spec.RADIUS ?? 3.4;
    this.field.visible = true;
    this.field.position.set(ability.origin.x, 0.036, ability.origin.z);
    this.field.scale.setScalar(radius * 1.06);

    _pos.set(ability.origin.x, 0.22, ability.origin.z);
    this.bursts.spawn(_pos, {
      radius: radius * 0.62,
      life: 0.42,
      displace: 0.48,
      opacity: 0.58,
      core: this.colors.core,
      edge: this.colors.edge,
    });
    this.decals.spawn(DecalKind.CRACK, ability.origin, {
      // 大裂纹随持续时间从中心长开；不用高覆盖阵纹，避免 NPR 压成实心红盘。
      size: radius * 1.02,
      life: ability.duration + 1.2,
      color: this.colors.body,
      time,
    });
    this.decals.spawn(DecalKind.SHOCKWAVE, ability.origin, {
      size: radius * 1.45,
      life: 0.72,
      color: this.colors.core,
      time,
    });

    const gain = this.params.particles;
    this.#emitSparks(Math.round(120 * gain), ability, time, 1.45);
    this.#emitMotes(Math.round(55 * gain), ability, time, 1.25);
    this.#emitSmoke(Math.round(18 * gain), ability, time, 1.35);
    this.#emitDebris(Math.round(34 * gain), ability, time, 1.45);
  }

  #takeRate(key, rate, dt) {
    this._emitAcc[key] += Math.max(0, rate) * Math.max(0, dt);
    const count = Math.floor(this._emitAcc[key]);
    this._emitAcc[key] -= count;
    return count;
  }

  #randomDisc(ability, radiusScale = 1) {
    const radius = (ability.spec.aim?.radius ?? 3.4) * radiusScale;
    const angle = Math.random() * TAU;
    const r = Math.sqrt(Math.random()) * radius;
    _pos.set(
      ability.origin.x + Math.cos(angle) * r,
      0.06,
      ability.origin.z + Math.sin(angle) * r
    );
    return { angle, radius, r };
  }

  #emitSparks(count, ability, time, speedScale = 1) {
    const radius = ability.spec.aim?.radius ?? 3.4;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * TAU;
      const r = radius * (0.68 + Math.random() * 0.34);
      _pos.set(
        ability.origin.x + Math.cos(angle) * r,
        0.18 + Math.random() * 1.2,
        ability.origin.z + Math.sin(angle) * r
      );
      _dir.set(Math.cos(angle) * 0.35, 0.78 + Math.random() * 0.45, Math.sin(angle) * 0.35).normalize();
      this.sparks.emit(1, {
        position: _pos, radius: 0.08, direction: _dir,
        speed: (7.2 + Math.random() * 3.8) * speedScale,
        speedVar: 0.42, spread: 0.62,
        size: 0.09, sizeVar: 0.55,
        life: 0.52, lifeVar: 0.42,
        color: i % 4 === 0 ? this.colors.core : this.colors.edge,
        time,
      });
    }
  }

  #emitMotes(count, ability, time, speedScale = 1) {
    for (let i = 0; i < count; i += 1) {
      const { angle, r } = this.#randomDisc(ability, 0.92);
      _dir.set(
        (ability.origin.x - _pos.x) * 0.28 + Math.cos(angle) * 0.08,
        1.0,
        (ability.origin.z - _pos.z) * 0.28 + Math.sin(angle) * 0.08
      ).normalize();
      _pos.y = 0.10 + Math.random() * 0.34;
      this.motes.emit(1, {
        position: _pos, radius: Math.min(0.18, r * 0.04), direction: _dir,
        speed: (2.6 + Math.random() * 2.2) * speedScale,
        speedVar: 0.42, spread: 0.28,
        size: 0.065, sizeVar: 0.55,
        life: 1.18, lifeVar: 0.42,
        color: i % 3 === 0 ? this.colors.core : this.colors.body,
        time,
      });
    }
  }

  #emitSmoke(count, ability, time, speedScale = 1) {
    for (let i = 0; i < count; i += 1) {
      this.#randomDisc(ability, 0.95);
      _pos.y = 0.08;
      _dir.copy(UP);
      this.smoke.emit(1, {
        position: _pos, radius: 0.26, direction: _dir,
        speed: (0.48 + Math.random() * 0.5) * speedScale,
        speedVar: 0.46, spread: 0.62,
        size: 0.42 + Math.random() * 0.28, sizeVar: 0.36,
        life: 1.65, lifeVar: 0.38,
        spin: 0.7,
        color: i % 3 === 0 ? this.colors.smoke : this.colors.mist,
        time,
      });
    }
  }

  #emitDebris(count, ability, time, speedScale = 1) {
    for (let i = 0; i < count; i += 1) {
      const { angle } = this.#randomDisc(ability, 0.82);
      _pos.y = 0.05;
      _dir.set(Math.cos(angle) * 0.28, 1, Math.sin(angle) * 0.28).normalize();
      this.debris.emit(1, {
        position: _pos, radius: 0.16, direction: _dir,
        speed: (3.1 + Math.random() * 2.2) * speedScale,
        speedVar: 0.45, spread: 0.58,
        size: 0.055, sizeVar: 0.62,
        life: 1.05, lifeVar: 0.42,
        spin: 8,
        color: this.colors.debris,
        time,
      });
    }
  }

  #retimePool(ability) {
    const raw = this.retime ? ability.rawU : ability.u;
    const age = ability.age;
    const fade = 1 - smooth(0.84, 1, raw);
    const on = smooth(0, 0.08, raw) * fade;

    // 原先统一加速后的 t 在真实 55% 时已经约 86%，领域会提前进入淡出。
    // 工作台样例把“存在多久”还给 rawU，把闪烁与换相交给真实秒数。
    for (const material of ability.glowMaterials) {
      if (material.uniforms?.uFade) material.uniforms.uFade.value = fade;
    }
    if (ability.mesh?.uniforms) {
      if (ability.mesh.uniforms.uHold) ability.mesh.uniforms.uHold.value = 1;
      ability.mesh.uniforms.u.value = raw * 0.28;
      // 原雷池只做低亮残留底，不再和新增场地层叠成实心红盘。
      ability.mesh.uniforms.uIntensity.value = on * (0.34 + this.params.texture * 0.12);
    }

    ability.fence?.forEach((material, i) => {
      const tick = Math.floor(age * 24 + i * 0.71);
      const restrike = hash11(tick * 2.37 + i * 17.1);
      const shimmer = 0.58 + restrike * 1.15;
      material.uniforms.uIntensity.value = on * shimmer;
    });

    ability.wander?.forEach(({ m, phase }, i) => {
      const phaseTime = age * 1.9 + phase;
      const cycle = phaseTime - Math.floor(phaseTime);
      const bucket = Math.floor(phaseTime);
      const a0 = hash11(bucket * 7.3 + i * 3.1) * TAU;
      const a1 = hash11(bucket * 11.9 + i * 5.7) * TAU;
      const radius = (ability.spec.aim?.radius ?? 3.4) * 0.82;
      m.uniforms.uFrom.value.set(Math.cos(a0) * radius * 0.64, 0.10, Math.sin(a0) * radius * 0.64);
      m.uniforms.uTo.value.set(Math.cos(a1) * radius, 1.45, Math.sin(a1) * radius);
      m.uniforms.uIntensity.value = on * 1.85 * Math.max(0, 1 - cycle * 3.4);
    });

    if (ability.mist?.uniforms) {
      ability.mist.uniforms.u.value = (age * 0.31) % 1;
      ability.mist.uniforms.uIntensity.value = on * (0.26 + this.params.texture * 0.22);
    }
    if (ability.pulse?.uniforms) {
      ability.pulse.uniforms.u.value = (age * this.params.pulseRate) % 1;
      ability.pulse.uniforms.uIntensity.value = on * (0.72 + this.params.texture * 0.22);
    }
    return { on, fade };
  }

  #updateLight(ability, time, on) {
    const radius = ability.spec.aim?.radius ?? 3.4;
    const step = Math.floor(time * 24);
    const flicker = 0.64 + hash11(step * 1.91 + 4.7) * 0.50;
    const pulse = 0.82 + Math.sin(time * this.params.pulseRate * TAU) * 0.18;
    this.light.position.set(ability.origin.x, 1.35, ability.origin.z);
    this.light.distance = radius * 3.5 * this.lightDistanceScale;
    this.light.intensity = 24 * this.params.light * on * flicker * pulse * this.lightScale;
    this.light.visible = this.light.intensity > 0.001;
  }

  #emitContinuous(dt, ability, time, on) {
    const gain = this.params.particles * on;
    this.#emitSparks(this.#takeRate("sparks", 210 * gain, dt), ability, time);
    this.#emitMotes(this.#takeRate("motes", 125 * gain, dt), ability, time);
    this.#emitSmoke(this.#takeRate("smoke", 30 * gain, dt), ability, time);
    this.#emitDebris(this.#takeRate("debris", 13 * gain, dt), ability, time);

    const age = ability.age;
    const textureGain = Math.max(0.2, this.params.texture);
    while (age >= this._nextArc) {
      this.#randomDisc(ability, 0.96);
      this.decals.spawn(DecalKind.CRACK, _pos, {
        size: 0.55 + Math.random() * 0.72,
        life: 0.68 + Math.random() * 0.28,
        color: Math.random() > 0.36 ? this.colors.edge : this.colors.core,
        time,
      });
      this._nextArc += 1 / (5 * textureGain);
    }

    while (age >= this._nextPulse) {
      const radius = ability.spec.aim?.radius ?? 3.4;
      this.decals.spawn(DecalKind.SHOCKWAVE, ability.origin, {
        size: radius * (0.96 + Math.random() * 0.28),
        life: 0.58,
        color: this.colors.core,
        time,
      });
      // 把余波抬离地面，避免球壳与地盘相交后从斜视角读成一块实心红圆。
      _pos.set(ability.origin.x, 0.68, ability.origin.z);
      this.bursts.spawn(_pos, {
        radius: 0.52 + this.params.texture * 0.28,
        life: 0.34,
        displace: 0.30,
        opacity: 0.16 + this.params.texture * 0.10,
        core: this.colors.core,
        edge: this.colors.edge,
      });
      this._nextPulse += 1 / Math.max(0.35, this.params.pulseRate);
    }
  }

  update(dt, { time = 0, ability = null } = {}) {
    materialFrame.uTime.value = time;

    // 第二批技能完全交给各自配方。先撤掉雷池层，避免扩展后的 supports()
    // 把它们误送进雷池的场地逻辑。
    if (this.extra.supports(ability?.id)) {
      if (this._active) this.#resetPool();
      this.extra.update(dt, { time, ability });
      return;
    }

    // 播放雷池或未覆盖技能时，清掉上一招可能留下的动态灯、粒子和地贴。
    this.extra.update(dt, { time, ability: null });
    this.bursts.update(Math.max(0, dt));

    const supported = this.enabled && ability?.isActive && ability.id === "pool";
    if (!supported) {
      if (this._active) {
        this._active = false;
        this.light.intensity = 0;
        this.light.visible = false;
        this.field.visible = false;
        this.fieldMaterial.uniforms.uOpacity.value = 0;
        this.#restorePoolMaterial();
      }
      this.particles.flush();
      this.decals.flush();
      return;
    }

    if (!this._active || ability.age + 1e-5 < this._lastAge) this.#begin(ability, time);
    this._lastAge = ability.age;

    const { on } = this.#retimePool(ability);
    const radius = ability.spec.aim?.radius ?? 3.4;
    this.field.visible = true;
    this.field.position.set(ability.origin.x, 0.036, ability.origin.z);
    this.field.scale.setScalar(radius * 1.06);
    this.fieldMaterial.uniforms.uOpacity.value = on * (0.16 + this.params.texture * 0.16);
    this.fieldMaterial.uniforms.uTexture.value = this.params.texture;
    this.fieldMaterial.uniforms.uPulseRate.value = this.params.pulseRate;
    this.#updateLight(ability, time, on);

    if (dt > 0) this.#emitContinuous(dt, ability, time, on);
    this.particles.flush();
    this.decals.flush();

    this._statsAge += Math.max(0, dt);
    if (this._statsAge >= 0.15) {
      this._statsAge = 0;
      this._liveParticles = this.particles.countLive(time);
    }
  }

  stats() {
    const extraStats = this.extra.stats();
    if (extraStats.active || this.extra.supports(this.selectedId)) return extraStats;
    return {
      enabled: this.enabled,
      active: this._active,
      liveParticles: this._liveParticles,
      lightIntensity: this.light.intensity,
    };
  }

  dispose() {
    this.reset();
    this.scene.remove(this.field, this.light);
    this.field.geometry.dispose();
    this.fieldMaterial.dispose();
    this.particles.dispose();
    this.decals.dispose();
    this.bursts.dispose();
    this.extra.dispose();
  }
}
