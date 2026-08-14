/**
 * 特效工作台第二批增强配方，也是主游戏正式效果的参数来源。
 *
 * 工作台一次只演示一招；主游戏由 game-polish.js 为每招建立隔离实例。
 * 八个配方各自使用真实粒子、地贴、爆裂球和三盏动态点光，并决定出生位置、
 * 物理、节奏与残留：
 *   arc    链击：逐跳命中火花 + 移动点光
 *   lumen  光束：枪口/终点/中段三点照明 + 沿束光屑
 *   molten 蓄力：吸入余烬 → 喷发 → 落灰与余震
 *   star   天罚：垂落光尘 → 重击爆发 → 场地余波
 *   bloom  冰莲：枝晶霜膜 → 分层绽开 → 晶屑与冻雾残留
 *   surge  冰浪：沿路结霜 → 卷浪推进 → 冻结脆裂定格
 *   tide   水浪：实体卷面 → 浪尖白沫 → 塌落湿痕
 *   prison 水牢：流动水膜 → 壳内气泡/水压 → 泄水涟漪
 *
 * 统一的只是运行时，不统一剪影。否则只是把雷池的粒子换颜色再贴四遍。
 */

import { Color, Group, IcosahedronGeometry, Mesh, PointLight, Vector3 } from "three";
import { ParticleEngine, Shape } from "./particles.js";
import { BurstSystem, DecalKind, DecalSystem } from "./decals.js";
import { frame as materialFrame } from "./materials.js";
import { PALETTES } from "./palette.js";
import { createScrollGeometry } from "./shapes.js";
import { createSolidMaterial, setBirth, setCharge } from "./solid.js";

const TAU = Math.PI * 2;
const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / Math.max(1e-5, b - a));
  return t * t * (3 - 2 * t);
};
const seg = (v, a, b) => clamp01((v - a) / Math.max(1e-5, b - a));

export const LAB_EXTRA_RECIPES = Object.freeze({
  arc: Object.freeze({
    label: "电弧 · Thunder 基准",
    defaults: Object.freeze({ light: 0.86, particles: 0.68, texture: 0.48, pulseRate: 1.8 }),
  }),
  lumen: Object.freeze({
    label: "光矛 · Beam 基准",
    defaults: Object.freeze({ light: 0.78, particles: 0.62, texture: 0.36, pulseRate: 2.1 }),
  }),
  molten: Object.freeze({
    label: "熔核 · Meteor 基准",
    defaults: Object.freeze({ light: 0.90, particles: 0.74, texture: 0.58, pulseRate: 1.15 }),
  }),
  star: Object.freeze({
    label: "星落 · Meteor Impact 基准",
    defaults: Object.freeze({ light: 0.92, particles: 0.76, texture: 0.58, pulseRate: 1.05 }),
  }),
  bloom: Object.freeze({
    label: "冰莲 · Ice Bloom 基准",
    defaults: Object.freeze({ light: 0.72, particles: 0.70, texture: 0.68, pulseRate: 0.90 }),
  }),
  surge: Object.freeze({
    label: "翻涌 · Glacier 基准",
    defaults: Object.freeze({ light: 0.72, particles: 0.70, texture: 0.72, pulseRate: 1.00 }),
  }),
  tide: Object.freeze({
    label: "潮啸 · Water Volume 基准",
    defaults: Object.freeze({ light: 0.62, particles: 0.78, texture: 0.78, pulseRate: 1.35 }),
  }),
  prison: Object.freeze({
    label: "水牢 · Water Shell 基准",
    defaults: Object.freeze({ light: 0.58, particles: 0.78, texture: 0.82, pulseRate: 1.20 }),
  }),
});

const EXTRA_IDS = new Set(Object.keys(LAB_EXTRA_RECIPES));

function setParticle(set, {
  gravity = [0, -9.8, 0], drag = 1.2, turbulence = 0,
  sizeIn = 0.08, sizeOut = 0.48, endSize = 0.2,
  opacity = 1, fadeIn = 0.04, fadeOut = 0.45,
} = {}) {
  const u = set.uniforms;
  u.uGravity.value.set(...gravity);
  u.uDrag.value = drag;
  u.uTurbulence.value = turbulence;
  u.uSizeIn.value = sizeIn;
  u.uSizeOut.value = sizeOut;
  u.uEndSize.value = endSize;
  u.uOpacity.value = opacity;
  u.uFadeIn.value = fadeIn;
  u.uFadeOut.value = fadeOut;
}

export class ForgeLabExtraPolish {
  constructor({
    scene,
    forge,
    onlyId = null,
    retime = true,
    particleEngine = null,
    decals = null,
    bursts = null,
    manageSharedSystems = true,
    resetParticlesOnReset = true,
    resetSharedSystemsOnReset = true,
    particleCapacities = null,
    lightScale = 1,
    lightDistanceScale = 1,
  } = {}) {
    if (!scene || !forge) throw new Error("ForgeLabExtraPolish requires scene and forge");
    if (onlyId != null && !EXTRA_IDS.has(onlyId)) {
      throw new Error(`Unsupported ForgeLabExtraPolish recipe: ${onlyId}`);
    }
    this.scene = scene;
    this.forge = forge;
    this.onlyId = onlyId;
    this.retime = !!retime;
    this.lightScale = Math.max(0, lightScale);
    this.lightDistanceScale = Math.max(0.1, lightDistanceScale);
    this._manageSharedSystems = !!manageSharedSystems;
    this._resetParticlesOnReset = !!resetParticlesOnReset;
    this._resetSharedSystemsOnReset = !!resetSharedSystemsOnReset;
    this.enabled = true;
    this.selectedId = onlyId ?? "arc";
    this.paramsBySkill = new Map(Object.entries(LAB_EXTRA_RECIPES)
      .filter(([id]) => onlyId == null || id === onlyId)
      .map(([id, recipe]) => [id, { ...recipe.defaults }]));

    const arc = PALETTES.arc;
    const ash = PALETTES.ash;
    const mist = PALETTES.mist;
    const iron = PALETTES.iron;
    const water = PALETTES.water;
    this.colors = {
      white: new Color(arc.hot),
      arc: new Color(arc.glow),
      arcCore: new Color(arc.core),
      ash: new Color(ash.glow),
      ashCore: new Color(ash.core),
      ashHot: new Color(ash.hot),
      mist: new Color(mist.mid),
      smoke: new Color(mist.body),
      debris: new Color(iron.mid),
      char: new Color("#4f3027"),
      iceWhite: new Color("#ffffff"),
      ice: new Color("#d9f4ff"),
      iceCore: new Color("#8fd8ee"),
      frost: new Color("#e8f9ff"),
      water: new Color("#9fd9e2"),
      waterDeep: new Color("#4f8995"),
      waterEdge: new Color(water.hot),
      foam: new Color("#ffffff"),
    };

    // 三点照明足够覆盖枪口/束中/终点或落点/左右余波；工作台一次只播一招。
    this.lights = Array.from({ length: 3 }, (_, i) => {
      const light = new PointLight(0xffffff, 0, 12, 2);
      light.name = `LabExtra:${onlyId ?? "workbench"}:Light${i}`;
      light.castShadow = false;
      light.visible = false;
      scene.add(light);
      return light;
    });

    const capacities = {
      streaks: 4200, motes: 3200, smoke: 1800, debris: 1600,
      ...particleCapacities,
    };
    const particlePrefix = onlyId ? `game.${onlyId}` : "lab.extra";
    this._ownsParticles = !particleEngine;
    this.particles = particleEngine ?? new ParticleEngine(scene);
    this.streaks = this.particles.get(`${particlePrefix}.streaks`, {
      capacity: capacities.streaks, shape: Shape.STREAK, additive: true, stretch: true,
    });
    this.motes = this.particles.get(`${particlePrefix}.motes`, {
      capacity: capacities.motes, shape: Shape.EMBER, additive: true,
    });
    this.smoke = this.particles.get(`${particlePrefix}.smoke`, {
      capacity: capacities.smoke, shape: Shape.SMOKE, additive: false,
    });
    this.debris = this.particles.get(`${particlePrefix}.debris`, {
      capacity: capacities.debris, shape: Shape.SHARD, additive: false,
    });
    this._particleSets = [this.streaks, this.motes, this.smoke, this.debris];
    this.smoke.mesh.renderOrder = 10;
    this.debris.mesh.renderOrder = 11;
    this.streaks.mesh.renderOrder = 12;
    this.motes.mesh.renderOrder = 12;

    this._ownsDecals = !decals;
    this._ownsBursts = !bursts;
    this.decals = decals ?? new DecalSystem(scene);
    this.bursts = bursts ?? new BurstSystem(scene, 10);
    for (const pool of this.decals.pools.values()) pool.mesh.renderOrder = 9;

    /* 水系的主体不能继续靠加法球壳。潮啸用有内壁的实体卷面，水牢用接场景
       光照的半透明水膜；两者共享 water 表面函数，但拓扑完全不同。 */
    this.surfaceRoots = new Map();
    this._surfaceObjects = [];
    if (onlyId == null || onlyId === "tide") this._buildTideSurface();
    if (onlyId == null || onlyId === "prison") this._buildPrisonSurface();

    this._activeId = null;
    this._lastAge = 0;
    this._lastU = 0;
    this._statsAge = 0;
    this._liveParticles = 0;
    this._emitAcc = new Map();
    this._events = {};
    this._impactTime = -999;
    this._lastHitTime = -999;
    this._nextPulse = Infinity;
    this._lastHit = new Vector3();
    this._p0 = new Vector3();
    this._p1 = new Vector3();
    this._pos = new Vector3();
    this._dir = new Vector3();
    if (onlyId) this._configureParticles(onlyId);
  }

  _surfaceRoot(id) {
    const root = new Group();
    root.name = `LabExtra:${this.onlyId ?? "workbench"}:${id}:SurfaceRoot`;
    root.visible = false;
    this.scene.add(root);
    this._surfaceObjects.push(root);
    return root;
  }

  _waterMaterial(seed, name) {
    const material = createSolidMaterial({ material: "water", charged: 0.10, seed, floor: 0.055 });
    material.name = name;
    material.opacity = 0;
    // 水膜必须让壳内环流和后层浪面透出来；透明材质写深度会把它们整块挡掉。
    material.depthWrite = false;
    return material;
  }

  _buildTideSurface() {
    const root = this._surfaceRoot("tide");
    const meshes = [];
    const materials = [];
    for (let i = 0; i < 2; i += 1) {
      const material = this._waterMaterial(211 + i * 17, `LabExtra:Tide:Water${i}`);
      const geometry = createScrollGeometry({
        turns: 0.52 + i * 0.12,
        steps: 88,
        width: 0.40 - i * 0.06,
        r0: 1.0,
        r1: 0.18 + i * 0.03,
        seed: 223 + i * 11,
        planar: true,
      });
      const mesh = new Mesh(geometry, material);
      mesh.name = `LabExtra:Tide:Scroll${i}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.renderOrder = 10 + i;
      mesh.rotation.x = -Math.PI / 2;
      root.add(mesh);
      meshes.push(mesh);
      materials.push(material);
    }
    this.surfaceRoots.set("tide", { root, meshes, materials });
  }

  _buildPrisonSurface() {
    const root = this._surfaceRoot("prison");
    const material = this._waterMaterial(271, "LabExtra:Prison:WaterMembrane");
    const mesh = new Mesh(new IcosahedronGeometry(1, 4), material);
    mesh.name = "LabExtra:Prison:Membrane";
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 10;
    root.add(mesh);
    this.surfaceRoots.set("prison", { root, mesh, materials: [material] });
  }

  _syncSurfaceRoot(id, ability) {
    const entry = this.surfaceRoots.get(id);
    if (!entry) return null;
    entry.root.position.set(ability.origin.x, 0, ability.origin.z);
    entry.root.rotation.set(0, ability.yaw, 0);
    entry.root.scale.setScalar(Math.max(0.001, ability.presentationScale || 1));
    entry.root.visible = true;
    return entry;
  }

  _hideSurfaceRoots() {
    for (const entry of this.surfaceRoots.values()) {
      entry.root.visible = false;
      for (const material of entry.materials) material.opacity = 0;
    }
  }

  warmupObjects() { return [...this._surfaceObjects]; }

  supports(id) { return EXTRA_IDS.has(id) && (this.onlyId == null || id === this.onlyId); }
  labelFor(id) { return LAB_EXTRA_RECIPES[id]?.label ?? null; }
  defaultsFor(id) { return LAB_EXTRA_RECIPES[id]?.defaults ?? null; }

  select(id) {
    if (!this.supports(id)) return false;
    if (this.selectedId !== id && this._activeId) this.reset();
    this.selectedId = id;
    return true;
  }

  valuesFor(id = this.selectedId) {
    const values = this.paramsBySkill.get(id);
    return values ? { ...values } : null;
  }

  configure(values = {}) {
    const defaults = this.defaultsFor(this.selectedId);
    const params = this.paramsBySkill.get(this.selectedId);
    if (!defaults || !params) return;
    for (const key of Object.keys(defaults)) {
      const value = Number(values[key]);
      if (Number.isFinite(value)) params[key] = Math.max(0, value);
    }
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.reset();
  }

  setViewport(width, height, pixelRatio = 1) {
    materialFrame.uResolution.value.set(
      Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio));
  }

  _params(id) {
    return this.paramsBySkill.get(id) ?? LAB_EXTRA_RECIPES[id]?.defaults;
  }

  _clearLights() {
    for (const light of this.lights) {
      light.intensity = 0;
      light.visible = false;
    }
  }

  _hideLight(index) {
    const light = this.lights[index];
    if (!light) return;
    light.intensity = 0;
    light.visible = false;
  }

  _setLight(index, position, color, intensity, distance = 12, decay = 2) {
    const light = this.lights[index];
    if (!light) return;
    light.position.copy(position);
    light.color.copy(color);
    light.intensity = Math.max(0, intensity * this.lightScale);
    light.distance = Math.max(0.1, distance * this.lightDistanceScale);
    light.decay = decay;
    light.visible = light.intensity > 0.001;
  }

  _flushParticles() {
    for (const set of this._particleSets) set.flush();
  }

  _countLiveParticles(time) {
    let count = 0;
    for (const set of this._particleSets) count += set.countLive(time);
    return count;
  }

  _timeline(ability) {
    return this.retime ? ability.rawU : ability.u;
  }

  _take(key, rate, dt) {
    if (dt <= 0 || rate <= 0) return 0;
    const next = (this._emitAcc.get(key) ?? 0) + rate * dt;
    const count = Math.floor(next);
    this._emitAcc.set(key, next - count);
    return count;
  }

  /** 把 Forge 技能的局部点变成世界点。根节点的弹性缩放也要算进去。 */
  _world(ability, x, y, z, out = this._pos) {
    const scale = Math.max(0.001, ability.presentationScale || 1);
    const dx = ability.direction.x;
    const dz = ability.direction.z;
    const lx = x * scale;
    const lz = z * scale;
    out.set(
      ability.origin.x + dz * lx + dx * lz,
      y * scale,
      ability.origin.z - dx * lx + dz * lz,
    );
    return out;
  }

  _worldVector(ability, local, out = this._pos) {
    return this._world(ability, local.x, local.y, local.z, out);
  }

  _randomDisc(ability, radius, y = 0.05, out = this._pos) {
    const angle = Math.random() * TAU;
    const r = Math.sqrt(Math.random()) * radius;
    out.set(
      ability.origin.x + Math.cos(angle) * r,
      y,
      ability.origin.z + Math.sin(angle) * r,
    );
    return { angle, radius, r, position: out };
  }

  _retimeRaw(ability) {
    if (!this.retime) return;
    const raw = ability.rawU;
    ability.spec.animate?.(ability, raw, 0);
    const fade = 1 - smooth(0.86, 1, raw);
    for (const material of ability.glowMaterials) {
      if (material.uniforms?.uFade) material.uniforms.uFade.value = fade;
    }
  }

  _restoreAuthoredTiming(ability) {
    if (!ability?.isActive || !this.supports(ability.id)) return;
    ability.spec.animate?.(ability, ability.u, 0);
    // 下面几项在原配方里只推进 u、不会每帧重写强度；增强层调低后要显式还原，
    // 否则 A/B 关掉时仍会残留“增强版”的低亮度。
    if (ability.id === "lumen" && ability.end?.uniforms?.uIntensity) {
      ability.end.uniforms.uIntensity.value = 1;
      if (ability.beam?.uniforms?.uRadius) ability.beam.uniforms.uRadius.value = 0.32;
      if (ability.halo?.uniforms?.uRadius) ability.halo.uniforms.uRadius.value = 0.90;
      if (ability.muzzle?.uniforms?.uIntensity) ability.muzzle.uniforms.uIntensity.value = 1;
    } else if (ability.id === "arc") {
      if (ability.scar?.uniforms?.uIntensity) ability.scar.uniforms.uIntensity.value = 1;
    } else if (ability.id === "molten") {
      if (ability.scorch?.uniforms?.uIntensity) ability.scorch.uniforms.uIntensity.value = 1;
      if (ability.blast?.uniforms?.uIntensity) ability.blast.uniforms.uIntensity.value = 1;
    } else if (ability.id === "star") {
      if (ability.warn?.uniforms?.uIntensity) ability.warn.uniforms.uIntensity.value = 1;
      if (ability.blast?.uniforms?.uIntensity) ability.blast.uniforms.uIntensity.value = 1;
      if (ability.scorch?.uniforms?.uIntensity) ability.scorch.uniforms.uIntensity.value = 1;
    }
    const fade = 1 - smooth(0.85, 1, ability.u);
    for (const material of ability.glowMaterials) {
      if (material.uniforms?.uFade) material.uniforms.uFade.value = fade;
    }
  }

  _configureParticles(id) {
    if (id === "arc") {
      setParticle(this.streaks, { gravity: [0, -5.5, 0], drag: 0.82, turbulence: 0.22,
        sizeIn: 0.018, sizeOut: 0.40, endSize: 0.035, opacity: 0.72, fadeIn: 0.01, fadeOut: 0.50 });
      setParticle(this.motes, { gravity: [0, 1.7, 0], drag: 1.45, turbulence: 0.72,
        sizeIn: 0.05, sizeOut: 0.44, endSize: 0.10, opacity: 0.54 });
      setParticle(this.smoke, { gravity: [0, 0.45, 0], drag: 1.1, turbulence: 0.5,
        sizeIn: 0.12, sizeOut: 0.65, endSize: 1.8, opacity: 0.05 });
      setParticle(this.debris, { gravity: [0, -12, 0], drag: 0.35, turbulence: 0.1,
        sizeIn: 0.03, sizeOut: 0.65, endSize: 0.4, opacity: 0.42 });
    } else if (id === "lumen") {
      setParticle(this.streaks, { gravity: [0, 0, 0], drag: 0.42, turbulence: 0.10,
        sizeIn: 0.012, sizeOut: 0.38, endSize: 0.024, opacity: 0.62, fadeIn: 0.01, fadeOut: 0.58 });
      setParticle(this.motes, { gravity: [0, 0.4, 0], drag: 1.25, turbulence: 0.45,
        sizeIn: 0.042, sizeOut: 0.48, endSize: 0.07, opacity: 0.50 });
      setParticle(this.smoke, { gravity: [0, 0.25, 0], drag: 1.25, turbulence: 0.35,
        sizeIn: 0.12, sizeOut: 0.72, endSize: 1.5, opacity: 0.025 });
      setParticle(this.debris, { gravity: [0, -8, 0], drag: 0.45, turbulence: 0.08,
        sizeIn: 0.03, sizeOut: 0.65, endSize: 0.3, opacity: 0.3 });
    } else if (id === "molten") {
      setParticle(this.streaks, { gravity: [0, -9.5, 0], drag: 0.58, turbulence: 0.28,
        sizeIn: 0.022, sizeOut: 0.46, endSize: 0.05, opacity: 0.80, fadeIn: 0.01, fadeOut: 0.50 });
      setParticle(this.motes, { gravity: [0, 2.25, 0], drag: 1.35, turbulence: 0.68,
        sizeIn: 0.07, sizeOut: 0.58, endSize: 0.16, opacity: 0.72 });
      setParticle(this.smoke, { gravity: [0, 0.62, 0], drag: 1.0, turbulence: 0.55,
        sizeIn: 0.12, sizeOut: 0.68, endSize: 2.55, opacity: 0.13 });
      setParticle(this.debris, { gravity: [0, -16.5, 0], drag: 0.3, turbulence: 0.16,
        sizeIn: 0.03, sizeOut: 0.7, endSize: 0.5, opacity: 0.68 });
    } else if (id === "star") {
      setParticle(this.streaks, { gravity: [0, -11.5, 0], drag: 0.52, turbulence: 0.22,
        sizeIn: 0.018, sizeOut: 0.44, endSize: 0.04, opacity: 0.78, fadeIn: 0.01, fadeOut: 0.50 });
      setParticle(this.motes, { gravity: [0, 1.65, 0], drag: 1.3, turbulence: 0.64,
        sizeIn: 0.07, sizeOut: 0.58, endSize: 0.13, opacity: 0.68 });
      setParticle(this.smoke, { gravity: [0, 0.55, 0], drag: 1.0, turbulence: 0.58,
        sizeIn: 0.12, sizeOut: 0.68, endSize: 2.35, opacity: 0.11 });
      setParticle(this.debris, { gravity: [0, -18, 0], drag: 0.28, turbulence: 0.14,
        sizeIn: 0.03, sizeOut: 0.72, endSize: 0.48, opacity: 0.66 });
    } else if (id === "bloom") {
      setParticle(this.streaks, { gravity: [0, -6.5, 0], drag: 0.72, turbulence: 0.18,
        sizeIn: 0.02, sizeOut: 0.48, endSize: 0.035, opacity: 0.64, fadeIn: 0.01, fadeOut: 0.54 });
      setParticle(this.motes, { gravity: [0, 0.55, 0], drag: 1.05, turbulence: 0.42,
        sizeIn: 0.06, sizeOut: 0.62, endSize: 0.10, opacity: 0.66 });
      setParticle(this.smoke, { gravity: [0, 0.10, 0], drag: 0.82, turbulence: 0.46,
        sizeIn: 0.10, sizeOut: 0.76, endSize: 2.15, opacity: 0.14 });
      setParticle(this.debris, { gravity: [0, -10.5, 0], drag: 0.42, turbulence: 0.10,
        sizeIn: 0.025, sizeOut: 0.70, endSize: 0.34, opacity: 0.62 });
    } else if (id === "surge") {
      setParticle(this.streaks, { gravity: [0, -4.2, 0], drag: 0.54, turbulence: 0.30,
        sizeIn: 0.018, sizeOut: 0.50, endSize: 0.04, opacity: 0.72, fadeIn: 0.01, fadeOut: 0.55 });
      setParticle(this.motes, { gravity: [0, -0.35, 0], drag: 0.92, turbulence: 0.52,
        sizeIn: 0.05, sizeOut: 0.64, endSize: 0.10, opacity: 0.66 });
      setParticle(this.smoke, { gravity: [0, 0.28, 0], drag: 0.72, turbulence: 0.58,
        sizeIn: 0.10, sizeOut: 0.78, endSize: 2.35, opacity: 0.16 });
      setParticle(this.debris, { gravity: [0, -13.5, 0], drag: 0.34, turbulence: 0.15,
        sizeIn: 0.025, sizeOut: 0.72, endSize: 0.40, opacity: 0.68 });
    } else if (id === "tide") {
      setParticle(this.streaks, { gravity: [0, -11.5, 0], drag: 0.44, turbulence: 0.34,
        sizeIn: 0.018, sizeOut: 0.58, endSize: 0.045, opacity: 0.72, fadeIn: 0.01, fadeOut: 0.62 });
      setParticle(this.motes, { gravity: [0, -0.55, 0], drag: 0.88, turbulence: 0.62,
        sizeIn: 0.06, sizeOut: 0.70, endSize: 0.12, opacity: 0.74 });
      setParticle(this.smoke, { gravity: [0, 0.62, 0], drag: 0.70, turbulence: 0.76,
        sizeIn: 0.10, sizeOut: 0.78, endSize: 2.55, opacity: 0.18 });
      setParticle(this.debris, { gravity: [0, -12.5, 0], drag: 0.40, turbulence: 0.24,
        sizeIn: 0.025, sizeOut: 0.74, endSize: 0.32, opacity: 0.54 });
    } else if (id === "prison") {
      setParticle(this.streaks, { gravity: [0, -9.0, 0], drag: 0.58, turbulence: 0.28,
        sizeIn: 0.018, sizeOut: 0.56, endSize: 0.04, opacity: 0.62, fadeIn: 0.01, fadeOut: 0.60 });
      setParticle(this.motes, { gravity: [0, 1.25, 0], drag: 1.18, turbulence: 0.36,
        sizeIn: 0.06, sizeOut: 0.72, endSize: 0.12, opacity: 0.72 });
      setParticle(this.smoke, { gravity: [0, 0.22, 0], drag: 0.92, turbulence: 0.48,
        sizeIn: 0.10, sizeOut: 0.78, endSize: 2.0, opacity: 0.11 });
      setParticle(this.debris, { gravity: [0, -10, 0], drag: 0.48, turbulence: 0.18,
        sizeIn: 0.025, sizeOut: 0.70, endSize: 0.30, opacity: 0.44 });
    }
  }

  _begin(ability, time) {
    this._activeId = ability.id;
    this._lastAge = 0;
    this._lastU = 0;
    this._emitAcc.clear();
    this._events = {};
    this._impactTime = -999;
    this._lastHitTime = -999;
    this._nextPulse = Infinity;
    if (!this.onlyId) this._configureParticles(ability.id);

    if (ability.id === "arc") this._events.hops = [];
  }

  _beginLumen(ability, time) {
    const params = this._params("lumen");
    const muzzle = this._world(ability, 0, 1.2, 0, this._p0);
    const end = this._world(ability, 0, 1.2, ability.length, this._p1);
    this.bursts.spawn(muzzle, {
      radius: 0.34, life: 0.20, displace: 0.20, opacity: 0.34,
      core: this.colors.white, edge: this.colors.arc,
    });
    this.bursts.spawn(end, {
      radius: 0.62, life: 0.28, displace: 0.24, opacity: 0.44,
      core: this.colors.white, edge: this.colors.arc,
    });
    this.streaks.emit(Math.round(18 * params.particles), {
      position: muzzle, radius: 0.16, direction: ability.direction,
      speed: 7.2, speedVar: 0.34, spread: 0.48,
      size: 0.042, sizeVar: 0.46, life: 0.30, lifeVar: 0.30,
      color: this.colors.white, time,
    });
    this.streaks.emit(Math.round(30 * params.particles), {
      position: end, radius: 0.28, direction: ability.direction,
      speed: 5.8, speedVar: 0.40, spread: 1.05,
      size: 0.048, sizeVar: 0.50, life: 0.36, lifeVar: 0.34,
      color: this.colors.arc, time,
    });
  }

  _hitArc(ability, index, time, params) {
    const end = this._worldVector(ability, ability.path[index + 1], this._p1);
    const ground = this._pos.set(end.x, 0.035, end.z);
    this.streaks.emit(Math.round(18 * params.particles), {
      position: end, radius: 0.16, direction: UP,
      speed: 5.2, speedVar: 0.42, spread: 1.05,
      size: 0.045, sizeVar: 0.48, life: 0.34, lifeVar: 0.34,
      color: index % 2 ? this.colors.arc : this.colors.white, time,
    });
    this.motes.emit(Math.round(10 * params.particles), {
      position: end, radius: 0.24, direction: UP,
      speed: 2.4, speedVar: 0.44, spread: 0.9,
      size: 0.058, sizeVar: 0.52, life: 0.66, lifeVar: 0.36,
      color: this.colors.arcCore, time,
    });
    this.decals.spawn(DecalKind.CRACK, ground, {
      size: 0.42 + params.texture * 0.30,
      life: 1.15, color: this.colors.arc, time,
    });
    if (index === (ability.path?.length ?? 1) - 2) {
      this.decals.spawn(DecalKind.SHOCKWAVE, ground, {
        size: 0.68 + params.texture * 0.28,
        life: 0.30, color: this.colors.arc, time,
      });
    }
    this.bursts.spawn(end, {
      radius: 0.30 + params.texture * 0.10,
      life: 0.20, displace: 0.20, opacity: 0.34,
      core: this.colors.white, edge: this.colors.arc,
    });
    this._lastHit.copy(end);
    this._lastHitTime = time;
  }

  _updateArc(dt, time, ability, params) {
    this._retimeRaw(ability);
    const u = this._timeline(ability);
    if (ability.scar?.uniforms) {
      // 每跳已有局部裂纹，原版整张大焦痕在增强模式里会把四段链击并成一个圆盘。
      ability.scar.uniforms.uFade.value = 0;
      ability.scar.uniforms.uIntensity.value = 0.52;
    }
    if (ability.ball?.uniforms?.uFade) ability.ball.uniforms.uFade.value *= 0.52;
    if (ability.ion?.uniforms?.uFade) ability.ion.uniforms.uFade.value *= 0.62;
    ability.hops?.forEach(({ core, halo }) => {
      if (core?.uniforms?.uFade) core.uniforms.uFade.value *= 0.88;
      if (halo?.uniforms?.uFade) halo.uniforms.uFade.value *= 0.42;
    });
    const path = ability.path ?? [];
    for (let i = 0; i < Math.max(0, path.length - 1); i += 1) {
      const threshold = i * 0.11;
      if (dt > 0 && !this._events.hops[i] && u >= threshold) {
        this._events.hops[i] = true;
        this._hitArc(ability, i, time, params);
      }
    }

    if (path.length >= 2 && dt > 0) {
      const hop = Math.min(path.length - 2, Math.max(0, Math.floor(u / 0.11)));
      const flow = (1 - smooth(0.52, 0.96, u));
      const count = this._take("arc.flow", 92 * params.particles * flow, dt);
      const a = this._worldVector(ability, path[hop], this._p0);
      const b = this._worldVector(ability, path[hop + 1], this._p1);
      this._dir.subVectors(b, a).normalize();
      for (let i = 0; i < count; i += 1) {
        const t = Math.random();
        this._pos.lerpVectors(a, b, t);
        this.streaks.emit(1, {
          position: this._pos, radius: 0.08 + params.texture * 0.05,
          direction: this._dir, speed: 3.8, speedVar: 0.38, spread: 0.42,
          size: 0.028, sizeVar: 0.46, life: 0.24, lifeVar: 0.32,
          color: i % 4 ? this.colors.arc : this.colors.white, time,
        });
      }
      const mid = this._pos.lerpVectors(a, b, 0.5);
      this._setLight(1, mid, this.colors.arc, 6 * params.light * flow, 8.0, 2);
    } else this._hideLight(1);

    const hitAge = time - this._lastHitTime;
    const flash = Math.exp(-Math.max(0, hitAge) * 9.5) * (1 - smooth(0.72, 1, u));
    this._setLight(0, this._lastHit, this.colors.arc, 18 * params.light * flash, 9, 2);
    this._hideLight(2);
  }

  _updateLumen(dt, time, ability, params) {
    this._retimeRaw(ability);
    if (dt > 0 && !this._events.open) {
      this._events.open = true;
      this._beginLumen(ability, time);
    }
    const raw = this._timeline(ability);
    const on = smooth(0, 0.045, raw) * (1 - smooth(0.58, 1, raw));
    const pulse = 0.86 + Math.sin(ability.age * params.pulseRate * TAU) * 0.14;
    // 主光柱只承担贯穿剪影，强光与运动细节交给三点照明和沿束光屑；
    // 否则 NPR 会把整根粗管压成没有纹理的实心红块。
    if (ability.beam?.uniforms) {
      ability.beam.uniforms.uIntensity.value = 1.15 * on;
      ability.beam.uniforms.uFade.value *= 0.70;
      ability.beam.uniforms.uRadius.value = 0.21;
    }
    if (ability.halo?.uniforms) {
      ability.halo.uniforms.uIntensity.value = 0.14 * on;
      ability.halo.uniforms.uFade.value *= 0.13;
      ability.halo.uniforms.uRadius.value = 0.52;
    }
    if (ability.threads?.uniforms) {
      ability.threads.uniforms.uIntensity.value = 0.62 * on;
      ability.threads.uniforms.uFade.value *= 0.62;
    }
    if (ability.muzzle?.uniforms) {
      ability.muzzle.uniforms.uIntensity.value = 0.46;
      ability.muzzle.uniforms.uFade.value *= 0.20;
    }
    if (ability.end?.uniforms) {
      ability.end.uniforms.uIntensity.value = 0.68 * on;
      ability.end.uniforms.uFade.value *= 0.38;
    }
    const muzzle = this._world(ability, 0, 1.2, 0, this._p0);
    const end = this._world(ability, 0, 1.2, ability.length, this._p1);
    const mid = this._pos.lerpVectors(muzzle, end, 0.5);
    this._setLight(0, muzzle, this.colors.arc, 8 * params.light * on * pulse, 9, 2);
    this._setLight(1, mid, this.colors.white, 5 * params.light * on, 8, 2);
    this._setLight(2, end, this.colors.arc, 12 * params.light * on * pulse, 10, 2);

    const count = this._take("lumen.flow", 135 * params.particles * on, dt);
    for (let i = 0; i < count; i += 1) {
      const z = Math.random() * ability.length;
      const angle = Math.random() * TAU;
      const radius = (0.08 + params.texture * 0.24) * Math.sqrt(Math.random());
      const p = this._world(ability, Math.cos(angle) * radius, 1.2 + Math.sin(angle) * radius, z, this._pos);
      this.streaks.emit(1, {
        position: p, radius: 0.025, direction: ability.direction,
        speed: 5.2, speedVar: 0.30, spread: 0.16,
        size: 0.024, sizeVar: 0.42, life: 0.24, lifeVar: 0.30,
        color: i % 5 ? this.colors.arc : this.colors.white, time,
      });
    }
    const endMotes = this._take("lumen.end", 42 * params.particles * on, dt);
    this.motes.emit(endMotes, {
      position: end, radius: 0.44, direction: ability.direction,
      speed: 2.5, speedVar: 0.42, spread: 0.88,
      size: 0.044, sizeVar: 0.50, life: 0.48, lifeVar: 0.34,
      color: this.colors.white, time,
    });
  }

  _impactMolten(ability, time, params) {
    const center = this._world(ability, 0, 0.72, 0, this._p0);
    const ground = this._p1.set(center.x, 0.035, center.z);
    this.bursts.spawn(center, {
      radius: 1.22, life: 0.46, displace: 0.40, opacity: 0.50,
      core: this.colors.ashHot, edge: this.colors.ashCore,
    });
    this.decals.spawn(DecalKind.CRACK, ground, {
      size: 2.6 + params.texture * 0.65, life: 2.6,
      color: this.colors.ashCore, time,
    });
    this.decals.spawn(DecalKind.SHOCKWAVE, ground, {
      size: 3.6, life: 0.54, color: this.colors.ashCore, time,
    });
    this.streaks.emit(Math.round(105 * params.particles), {
      position: center, radius: 0.55, direction: UP,
      speed: 8.0, speedVar: 0.46, spread: 1.05,
      size: 0.078, sizeVar: 0.54, life: 0.68, lifeVar: 0.38,
      color: this.colors.ashHot, time,
    });
    this.motes.emit(Math.round(42 * params.particles), {
      position: center, radius: 0.72, direction: UP,
      speed: 4.6, speedVar: 0.48, spread: 1.2,
      size: 0.10, sizeVar: 0.58, life: 1.15, lifeVar: 0.4,
      color: this.colors.ash, time,
    });
    this.smoke.emit(Math.round(16 * params.particles), {
      position: ground, radius: 0.82, direction: UP,
      speed: 1.2, speedVar: 0.42, spread: 0.8,
      size: 0.48, sizeVar: 0.45, life: 1.75, lifeVar: 0.36,
      spin: 0.65, color: this.colors.char, time,
    });
    this.debris.emit(Math.round(32 * params.particles), {
      position: ground, radius: 0.52, direction: UP,
      speed: 5.8, speedVar: 0.48, spread: 1.3,
      size: 0.075, sizeVar: 0.62, life: 1.15, lifeVar: 0.4,
      spin: 8, color: this.colors.debris, time,
    });
    this._impactTime = time;
    this._nextPulse = time + 1 / Math.max(0.35, params.pulseRate);
  }

  _updateMolten(dt, time, ability, params) {
    this._retimeRaw(ability);
    const raw = this._timeline(ability);
    const charge = seg(raw, 0, 0.57);
    const blow = seg(raw, 0.57, 1);
    if (ability.shell?.uniforms?.uIntensity) ability.shell.uniforms.uIntensity.value = 0.62 + charge * 1.05;
    if (ability.shell?.uniforms?.uFade) ability.shell.uniforms.uFade.value *= 0.78;
    if (ability.suck?.uniforms) {
      ability.suck.uniforms.uIntensity.value = charge * 0.82;
      ability.suck.uniforms.uFade.value *= 0.72;
    }
    if (ability.jet?.uniforms) {
      ability.jet.uniforms.uIntensity.value = 1.05 * (1 - seg(blow, 0.52, 1));
      ability.jet.uniforms.uFade.value *= 0.76;
    }
    if (ability.scorch?.uniforms) {
      ability.scorch.uniforms.uIntensity.value = 0.24 + params.texture * 0.16;
      ability.scorch.uniforms.uFade.value *= 0.22;
    }
    if (ability.blast?.uniforms) {
      ability.blast.uniforms.uIntensity.value = 0.62;
      ability.blast.uniforms.uFade.value *= 0.56;
    }

    if (raw < 0.57 && dt > 0) {
      const count = this._take("molten.inward", 82 * params.particles * (0.28 + charge * 0.72), dt);
      for (let i = 0; i < count; i += 1) {
        const angle = Math.random() * TAU;
        const radius = 1.4 + Math.random() * 1.6;
        const y = 0.25 + Math.random() * 2.1;
        const p = this._pos.set(
          ability.origin.x + Math.cos(angle) * radius,
          y,
          ability.origin.z + Math.sin(angle) * radius,
        );
        this._dir.set(ability.origin.x - p.x, 1.3 - p.y, ability.origin.z - p.z).normalize();
        this.motes.emit(1, {
          position: p, radius: 0.05, direction: this._dir,
          speed: 3.8 + charge * 2.2, speedVar: 0.35, spread: 0.20,
          size: 0.065, sizeVar: 0.48, life: 0.72, lifeVar: 0.35,
          color: i % 4 ? this.colors.ash : this.colors.ashHot, time,
        });
      }
    }

    if (dt > 0 && !this._events.impact && raw >= 0.57) {
      this._events.impact = true;
      this._impactMolten(ability, time, params);
    }

    const center = this._world(ability, 0, 1.28, 0, this._p0);
    if (this._events.impact && dt > 0) {
      const fade = 1 - smooth(0.84, 1, raw);
      this.streaks.emit(this._take("molten.jet", 112 * params.particles * fade, dt), {
        position: center, radius: 0.46, direction: UP,
        speed: 8.4, speedVar: 0.45, spread: 0.72,
        size: 0.075, sizeVar: 0.55, life: 0.72, lifeVar: 0.4,
        color: this.colors.ashHot, time,
      });
      this.motes.emit(this._take("molten.ember", 64 * params.particles * fade, dt), {
        position: center, radius: 0.72, direction: UP,
        speed: 3.5, speedVar: 0.45, spread: 0.85,
        size: 0.085, sizeVar: 0.55, life: 1.12, lifeVar: 0.4,
        color: this.colors.ash, time,
      });
      this.smoke.emit(this._take("molten.smoke", 18 * params.particles * fade, dt), {
        position: center, radius: 0.65, direction: UP,
        speed: 1.0, speedVar: 0.42, spread: 0.75,
        size: 0.44, sizeVar: 0.4, life: 1.65, lifeVar: 0.35,
        spin: 0.55, color: this.colors.char, time,
      });
      const cracks = this._take("molten.cracks", 1.8 * params.texture, dt);
      for (let i = 0; i < cracks; i += 1) {
        const { position } = this._randomDisc(ability, 3.0, 0.035, this._p1);
        this.decals.spawn(DecalKind.CRACK, position, {
          size: 0.52 + Math.random() * 0.78,
          life: 0.9 + Math.random() * 0.45,
          color: this.colors.ashCore, time,
        });
      }
      while (time >= this._nextPulse && raw < 0.9) {
        const ground = this._p1.set(ability.origin.x, 0.035, ability.origin.z);
        this.decals.spawn(DecalKind.SHOCKWAVE, ground, {
          size: 2.8 + params.texture * 0.7, life: 0.48,
          color: this.colors.ash, time,
        });
        this.bursts.spawn(this._p0.set(ability.origin.x, 0.82, ability.origin.z), {
          radius: 0.68, life: 0.30, displace: 0.32, opacity: 0.26,
          core: this.colors.ashHot, edge: this.colors.ash,
        });
        this._nextPulse += 1 / Math.max(0.35, params.pulseRate);
      }
    }

    const impactAge = time - this._impactTime;
    const impactLight = this._events.impact ? Math.exp(-Math.max(0, impactAge) * 0.9) : 0;
    const chargeLight = this._events.impact ? 0 : (0.28 + charge * 0.72);
    this._setLight(0, center, this.colors.ash,
      params.light * (8 + charge * 18) * chargeLight + 28 * params.light * impactLight,
      14, 2);
    this._setLight(1, this._p1.set(center.x, 2.9, center.z), this.colors.ashHot,
      12 * params.light * blow * (1 - smooth(0.82, 1, raw)), 11, 2);
    this._hideLight(2);
  }

  _impactStar(ability, time, params) {
    const center = this._world(ability, 0, 0.78, 0, this._p0);
    const ground = this._p1.set(center.x, 0.035, center.z);
    this.bursts.spawn(center, {
      radius: 1.62, life: 0.50, displace: 0.44, opacity: 0.48,
      core: this.colors.white, edge: this.colors.arcCore,
    });
    this.decals.spawn(DecalKind.CRACK, ground, {
      size: 3.0 + params.texture * 0.72, life: 2.8,
      color: this.colors.arcCore, time,
    });
    this.decals.spawn(DecalKind.SHOCKWAVE, ground, {
      size: 4.6, life: 0.62, color: this.colors.arcCore, time,
    });
    this.streaks.emit(Math.round(150 * params.particles), {
      position: center, radius: 0.72, direction: UP,
      speed: 9.4, speedVar: 0.48, spread: 1.18,
      size: 0.082, sizeVar: 0.56, life: 0.72, lifeVar: 0.38,
      color: this.colors.white, time,
    });
    this.motes.emit(Math.round(48 * params.particles), {
      position: center, radius: 0.92, direction: UP,
      speed: 4.2, speedVar: 0.5, spread: 1.4,
      size: 0.09, sizeVar: 0.58, life: 1.22, lifeVar: 0.42,
      color: this.colors.arc, time,
    });
    this.smoke.emit(Math.round(18 * params.particles), {
      position: ground, radius: 1.0, direction: UP,
      speed: 1.15, speedVar: 0.42, spread: 0.86,
      size: 0.50, sizeVar: 0.45, life: 1.82, lifeVar: 0.38,
      spin: 0.65, color: this.colors.smoke, time,
    });
    this.debris.emit(Math.round(40 * params.particles), {
      position: ground, radius: 0.72, direction: UP,
      speed: 6.4, speedVar: 0.48, spread: 1.42,
      size: 0.075, sizeVar: 0.62, life: 1.2, lifeVar: 0.42,
      spin: 9, color: this.colors.debris, time,
    });
    this._impactTime = time;
    this._nextPulse = time + 1 / Math.max(0.35, params.pulseRate);
  }

  _updateStar(dt, time, ability, params) {
    this._retimeRaw(ability);
    const raw = this._timeline(ability);
    const charge = seg(raw, 0, 0.62);
    const impactAt = 0.75;
    if (ability.spark?.uniforms) {
      ability.spark.uniforms.uIntensity.value = 0.68 + charge * 1.38;
      ability.spark.uniforms.uFade.value *= 0.82;
    }
    if (ability.mark?.uniforms) {
      ability.mark.uniforms.uIntensity.value *= 0.58;
      ability.mark.uniforms.uFade.value *= 0.54;
    }
    if (ability.warn?.uniforms) {
      ability.warn.uniforms.uIntensity.value = 0.30 + params.texture * 0.16;
      ability.warn.uniforms.uFade.value *= 0.44;
    }
    ability.pillars?.forEach(({ m, mesh }) => {
      if (m?.uniforms) {
        m.uniforms.uIntensity.value *= 0.42;
        m.uniforms.uFade.value *= 0.38;
      }
      if (mesh) {
        mesh.scale.x *= 0.58;
        mesh.scale.y *= 0.58;
      }
    });
    if (ability.blast?.uniforms) {
      ability.blast.uniforms.uIntensity.value = 0.58;
      ability.blast.uniforms.uFade.value *= 0.56;
    }
    if (ability.scorch?.uniforms) {
      ability.scorch.uniforms.uIntensity.value = 0.24 + params.texture * 0.14;
      ability.scorch.uniforms.uFade.value *= 0.24;
    }

    if (raw < impactAt && dt > 0) {
      const falling = this._take("star.fall", 76 * params.particles * (0.25 + charge * 0.75), dt);
      for (let i = 0; i < falling; i += 1) {
        const angle = Math.random() * TAU;
        const radius = Math.sqrt(Math.random()) * (0.18 + params.texture * 0.38);
        const y = 1.0 + Math.random() * 13.0;
        const p = this._pos.set(
          ability.origin.x + Math.cos(angle) * radius,
          y,
          ability.origin.z + Math.sin(angle) * radius,
        );
        this.streaks.emit(1, {
          position: p, radius: 0.02, direction: DOWN,
          speed: 5.8 + charge * 3.2, speedVar: 0.32, spread: 0.12,
          size: 0.045, sizeVar: 0.48, life: 0.66, lifeVar: 0.34,
          color: i % 5 ? this.colors.arc : this.colors.white, time,
        });
      }
      const groundMotes = this._take("star.ground", 30 * params.particles * charge, dt);
      this.motes.emit(groundMotes, {
        position: this._p1.set(ability.origin.x, 0.08, ability.origin.z),
        radius: 2.2, direction: UP,
        speed: 2.8, speedVar: 0.42, spread: 0.62,
        size: 0.065, sizeVar: 0.55, life: 0.92, lifeVar: 0.38,
        color: this.colors.arc, time,
      });
    }

    if (dt > 0 && !this._events.impact && raw >= impactAt) {
      this._events.impact = true;
      this._impactStar(ability, time, params);
    }

    const sky = this._p0.set(ability.origin.x, 14, ability.origin.z);
    const ground = this._p1.set(ability.origin.x, 0.35, ability.origin.z);
    if (!this._events.impact) {
      this._setLight(0, sky, this.colors.white, (5 + charge * 14) * params.light, 20, 2);
      this._setLight(1, ground, this.colors.arc, (2 + charge * 6) * params.light, 11, 2);
      this._hideLight(2);
    } else {
      const impactAge = time - this._impactTime;
      const flash = Math.exp(-Math.max(0, impactAge) * 1.45) * (1 - smooth(0.92, 1, raw));
      this._setLight(0, ground, this.colors.white, 25 * params.light * flash, 16, 2);
      this._setLight(1, this._pos.set(ability.origin.x + 2.2, 0.55, ability.origin.z),
        this.colors.arc, 10 * params.light * flash, 10, 2);
      this._setLight(2, sky, this.colors.arc, 6 * params.light * flash, 16, 2);

      if (dt > 0) {
        const fade = 1 - smooth(0.9, 1, raw);
        this.motes.emit(this._take("star.after.motes", 52 * params.particles * fade, dt), {
          position: ground, radius: 2.6, direction: UP,
          speed: 2.7, speedVar: 0.46, spread: 0.78,
          size: 0.07, sizeVar: 0.56, life: 1.05, lifeVar: 0.4,
          color: this.colors.arcCore, time,
        });
        this.smoke.emit(this._take("star.after.smoke", 12 * params.particles * fade, dt), {
          position: ground, radius: 2.0, direction: UP,
          speed: 0.8, speedVar: 0.42, spread: 0.76,
          size: 0.42, sizeVar: 0.4, life: 1.65, lifeVar: 0.36,
          spin: 0.5, color: this.colors.smoke, time,
        });
        const cracks = this._take("star.after.cracks", 1.4 * params.texture, dt);
        for (let i = 0; i < cracks; i += 1) {
          const { position } = this._randomDisc(ability, 3.0, 0.035, this._pos);
          this.decals.spawn(DecalKind.CRACK, position, {
            size: 0.62 + Math.random() * 0.9,
            life: 1.0 + Math.random() * 0.5,
            color: this.colors.arc, time,
          });
        }
        while (time >= this._nextPulse && raw < 0.94) {
          this.decals.spawn(DecalKind.SHOCKWAVE, ground, {
            size: 4.0 + params.texture * 0.9, life: 0.56,
            color: this.colors.arc, time,
          });
          this.bursts.spawn(this._pos.set(ability.origin.x, 0.85, ability.origin.z), {
            radius: 0.82, life: 0.32, displace: 0.34, opacity: 0.24,
            core: this.colors.white, edge: this.colors.arc,
          });
          this._nextPulse += 1 / Math.max(0.35, params.pulseRate);
        }
      }
    }
  }

  _beginBloom(ability, time, params) {
    const ground = this._p0.set(ability.origin.x, 0.035, ability.origin.z);
    const center = this._p1.set(ability.origin.x, 0.34, ability.origin.z);
    this.decals.spawn(DecalKind.FROST, ground, {
      size: 2.55 + params.texture * 0.45,
      life: ability.duration + 1.5,
      color: this.colors.frost,
      time,
    });
    this.bursts.spawn(center, {
      radius: 0.44, life: 0.26, displace: 0.16, opacity: 0.26,
      core: this.colors.iceWhite, edge: this.colors.iceCore,
    });
    this._impactTime = time;
    this._events.pulseCount = 0;
    this._nextPulse = time + 1 / Math.max(0.4, params.pulseRate);
  }

  _bloomPetalBurst(ability, index, time, params) {
    const radii = [0.72, 1.28, 1.86];
    const radius = radii[index] ?? 1.5;
    const count = Math.round((16 + index * 8) * params.particles);
    for (let i = 0; i < count; i += 1) {
      const angle = (i / Math.max(1, count)) * TAU + Math.random() * 0.22;
      const r = radius * (0.72 + Math.random() * 0.32);
      const p = this._world(ability, Math.cos(angle) * r, 0.18 + Math.random() * 0.56,
        Math.sin(angle) * r, this._pos);
      this._dir.set(Math.cos(angle), 0.7 + Math.random() * 0.55, Math.sin(angle)).normalize();
      this.debris.emit(1, {
        position: p, radius: 0.035, direction: this._dir,
        speed: 2.2 + index * 0.8, speedVar: 0.38, spread: 0.28,
        size: 0.045 + index * 0.008, sizeVar: 0.54,
        life: 0.72 + index * 0.12, lifeVar: 0.34,
        spin: 7, color: i % 4 ? this.colors.ice : this.colors.iceWhite, time,
      });
    }
    this._lastHit.set(ability.origin.x, 0.52, ability.origin.z);
    this._lastHitTime = time;
  }

  _updateBloom(dt, time, ability, params) {
    this._retimeRaw(ability);
    const u = this._timeline(ability);
    const open = seg(u, 0.02, 0.52);
    const core = seg(u, 0.24, 0.66);
    const fade = 1 - smooth(0.84, 1, u);

    if (ability.frost?.uniforms) {
      ability.frost.uniforms.uIntensity.value = (0.07 + params.texture * 0.045) * fade;
      ability.frost.uniforms.uFade.value *= 0.18;
    }
    if (ability.mist?.uniforms) {
      ability.mist.uniforms.uIntensity.value = (0.20 + params.texture * 0.12) * fade;
      ability.mist.uniforms.uFade.value *= 0.45;
    }

    if (dt > 0 && !this._events.open) {
      this._events.open = true;
      this._events.petals = [];
      this._beginBloom(ability, time, params);
    }
    const petalAt = [0.08, 0.20, 0.34];
    for (let i = 0; i < petalAt.length; i += 1) {
      if (dt > 0 && !this._events.petals?.[i] && u >= petalAt[i]) {
        this._events.petals[i] = true;
        this._bloomPetalBurst(ability, i, time, params);
      }
    }

    if (dt > 0 && u < 0.9) {
      const fogCount = this._take("bloom.fog", 13 * params.particles * fade, dt);
      for (let i = 0; i < fogCount; i += 1) {
        const { position } = this._randomDisc(ability, 2.7 + params.texture * 0.35,
          0.08 + Math.random() * 0.18, this._pos);
        this._dir.set(position.x - ability.origin.x, 0.16,
          position.z - ability.origin.z).normalize();
        this.smoke.emit(1, {
          position, radius: 0.16, direction: this._dir,
          speed: 0.36, speedVar: 0.48, spread: 0.50,
          size: 0.22, sizeVar: 0.42, life: 1.05, lifeVar: 0.32,
          spin: 0.32, color: this.colors.frost, time,
        });
      }
      const sparkleCount = this._take("bloom.sparkle",
        52 * params.particles * (0.24 + core * 0.76) * fade, dt);
      for (let i = 0; i < sparkleCount; i += 1) {
        const angle = Math.random() * TAU;
        const r = Math.sqrt(Math.random()) * (0.55 + open * 1.9);
        const p = this._world(ability, Math.cos(angle) * r,
          0.24 + Math.random() * (0.55 + core * 1.0), Math.sin(angle) * r, this._pos);
        this.motes.emit(1, {
          position: p, radius: 0.035, direction: UP,
          speed: 0.55 + core * 0.75, speedVar: 0.42, spread: 0.58,
          size: 0.038, sizeVar: 0.50, life: 0.78, lifeVar: 0.34,
          color: i % 5 ? this.colors.ice : this.colors.iceWhite, time,
        });
      }
      const coreShards = this._take("bloom.coreShards",
        20 * params.particles * (0.18 + core * 0.82) * fade, dt);
      this.streaks.emit(coreShards, {
        position: this._p1.set(ability.origin.x, 0.38, ability.origin.z),
        radius: 0.28 + open * 0.18, direction: UP,
        speed: 1.45 + core * 0.85, speedVar: 0.34, spread: 0.24,
        size: 0.026, sizeVar: 0.42, life: 0.58, lifeVar: 0.28,
        color: this.colors.iceWhite, time,
      });
    }

    const center = this._p0.set(ability.origin.x, 0.76 + core * 0.48, ability.origin.z);
    const flash = Math.exp(-Math.max(0, time - this._lastHitTime) * 5.6);
    this._setLight(0, center, this.colors.iceWhite,
      params.light * fade * (5 + core * 14 + flash * 6), 6.2, 2);
    const orbit = ability.age * params.pulseRate * TAU * 0.34;
    this._setLight(1, this._p1.set(
      ability.origin.x + Math.cos(orbit) * 1.45,
      0.42 + Math.sin(orbit * 1.7) * 0.16,
      ability.origin.z + Math.sin(orbit) * 1.45),
    this.colors.ice, 3.2 * params.light * open * fade, 5.0, 2);
    this._setLight(2, this._pos.set(
      ability.origin.x - Math.cos(orbit) * 1.25,
      0.34,
      ability.origin.z - Math.sin(orbit) * 1.25),
    this.colors.iceCore, 2.4 * params.light * open * fade, 4.6, 2);
  }

  _surgeTrail(ability, index, time, params, travelScale) {
    const fraction = (index + 0.45) / 12;
    const z = ability.length * travelScale * fraction;
    const x = Math.sin(index * 2.17) * (0.18 + params.texture * 0.26);
    const ground = this._world(ability, x, 0.035, z, this._p0);
    this.decals.spawn(DecalKind.FROST, ground, {
      size: 0.72 + params.texture * 0.42,
      life: ability.duration + 1.0,
      angle: ability.yaw,
      color: this.colors.frost,
      time,
    });
  }

  _freezeSurge(ability, time, params, travel, width, height) {
    const center = this._world(ability, 0, Math.max(0.65, height * 0.64), travel, this._p0);
    const ground = this._world(ability, 0, 0.035, travel, this._p1);
    this.bursts.spawn(center, {
      radius: Math.max(0.72, width * 0.34), life: 0.36,
      displace: 0.22, opacity: 0.34,
      core: this.colors.iceWhite, edge: this.colors.iceCore,
    });
    this.decals.spawn(DecalKind.FROST, ground, {
      size: width * (0.78 + params.texture * 0.22),
      life: ability.duration + 1.4, angle: ability.yaw,
      color: this.colors.frost, time,
    });
    this.decals.spawn(DecalKind.RIPPLE, ground, {
      size: width * 1.34, life: 0.64,
      color: this.colors.ice, time,
    });
    this.debris.emit(Math.round(48 * params.particles), {
      position: center, radius: width * 0.32, direction: UP,
      speed: 5.2, speedVar: 0.48, spread: 1.18,
      size: 0.060, sizeVar: 0.56, life: 0.96, lifeVar: 0.36,
      spin: 9, color: this.colors.ice, time,
    });
    this.streaks.emit(Math.round(32 * params.particles), {
      position: center, radius: width * 0.24, direction: ability.direction,
      speed: 6.2, speedVar: 0.42, spread: 1.0,
      size: 0.052, sizeVar: 0.54, life: 0.52, lifeVar: 0.34,
      color: this.colors.iceWhite, time,
    });
    this._impactTime = time;
    this._lastHit.copy(center);
    this._lastHitTime = time;
  }

  _updateSurge(dt, time, ability, params) {
    this._retimeRaw(ability);
    const u = this._timeline(ability);
    const p = ability.p ?? {};
    const freezeAt = p.freezeStart ?? 0.68;
    const travelScale = p.travel ?? 0.88;
    const width = p.waveWidth ?? 2.45;
    const height = p.waveHeight ?? 2.25;
    const advance = seg(u, 0.08, freezeAt);
    const freeze = seg(u, freezeAt, 1);
    const travel = advance * ability.length * travelScale;
    const fade = 1 - smooth(0.90, 1, u);

    // 基础层只保留冰浪剪影；密集冻雾和大冰屑交给增强层按真实秒数控制。
    if (ability.crestMist?.uniforms) {
      ability.crestMist.uniforms.uIntensity.value *= 0.40;
      ability.crestMist.uniforms.uFade.value *= 0.52;
    }
    if (ability.chips?.uniforms) {
      ability.chips.uniforms.uIntensity.value *= 0.46;
      ability.chips.uniforms.uFade.value *= 0.58;
    }
    if (ability.snap?.uniforms) ability.snap.uniforms.uIntensity.value *= 0.70;

    if (dt > 0 && !this._events.open) {
      this._events.open = true;
      this._events.trailIndex = -1;
      const start = this._p0.set(ability.origin.x, 0.035, ability.origin.z);
      this.decals.spawn(DecalKind.RIPPLE, start, {
        size: width * 0.72, life: 0.52, color: this.colors.ice, time,
      });
    }
    const trailTarget = Math.min(11, Math.floor(advance * 12));
    while (dt > 0 && this._events.trailIndex < trailTarget) {
      this._events.trailIndex += 1;
      this._surgeTrail(ability, this._events.trailIndex, time, params, travelScale);
    }

    const crest = this._world(ability, 0, Math.max(0.5, height * 0.70), travel, this._p0);
    if (dt > 0 && u < 0.92) {
      this._dir.set(-ability.direction.x, 0.42, -ability.direction.z).normalize();
      this.smoke.emit(this._take("surge.mist",
        20 * params.particles * (0.24 + advance * 0.76) * fade, dt), {
        position: crest, radius: width * 0.30, direction: this._dir,
        speed: 0.92, speedVar: 0.44, spread: 0.72,
        size: 0.25, sizeVar: 0.44, life: 0.96, lifeVar: 0.34,
        spin: 0.42, color: this.colors.frost, time,
      });
      this.motes.emit(this._take("surge.crystals",
        50 * params.particles * (0.22 + advance * 0.78) * fade, dt), {
        position: crest, radius: width * 0.38, direction: ability.direction,
        speed: 2.2, speedVar: 0.48, spread: 0.82,
        size: 0.042, sizeVar: 0.52, life: 0.72, lifeVar: 0.34,
        color: this.colors.ice, time,
      });
      this.debris.emit(this._take("surge.chips",
        16 * params.particles * (0.20 + advance * 0.80) * fade, dt), {
        position: crest, radius: width * 0.32, direction: UP,
        speed: 3.4, speedVar: 0.48, spread: 0.92,
        size: 0.044, sizeVar: 0.54, life: 0.76, lifeVar: 0.34,
        spin: 8, color: this.colors.iceWhite, time,
      });
    }

    if (dt > 0 && !this._events.impact && u >= freezeAt) {
      this._events.impact = true;
      this._freezeSurge(ability, time, params, travel, width, height);
    }

    const impactAge = time - this._impactTime;
    const snap = this._events.impact ? Math.exp(-Math.max(0, impactAge) * 4.8) : 0;
    this._setLight(0, crest, this.colors.ice,
      params.light * fade * (5.5 + advance * 7.5 + snap * 10), 7.2, 2);
    this._setLight(1, this._world(ability, -width * 0.42, height * 0.34,
      travel, this._p1), this.colors.iceWhite,
    params.light * fade * (2.6 + snap * 5.5), 5.8, 2);
    this._setLight(2, this._world(ability, width * 0.42, height * 0.28,
      travel, this._pos), this.colors.iceCore,
    params.light * fade * (2.2 + freeze * 3.5), 5.6, 2);
  }

  _updateTideSurface(ability, u, params) {
    const entry = this._syncSurfaceRoot("tide", ability);
    if (!entry) return;
    const push = seg(u, 0.02, 0.58);
    const fall = seg(u, 0.56, 1);
    const on = smooth(0, 0.055, u) * (1 - smooth(0.90, 1, u));
    const z = push * ability.length * 0.52;
    entry.meshes.forEach((mesh, i) => {
      mesh.position.set((i - 0.5) * 0.16, 1.04 - fall * (0.62 + i * 0.08), z - i * 0.24);
      mesh.scale.set(
        (2.20 - i * 0.24) * (0.55 + push * 0.45),
        (0.54 - i * 0.08) * (1 - fall * 0.46),
        (0.96 + i * 0.10) * (1 - fall * 0.62),
      );
      const material = entry.materials[i];
      material.opacity = (0.48 - i * 0.14) * on;
      setBirth(material, 1 - smooth(0.02, 0.22, u));
      setCharge(material, 0.08 + params.texture * 0.08 + (1 - fall) * 0.05);
    });
    entry.root.visible = on > 0.003;
  }

  _tideTrail(ability, index, time, params) {
    const fraction = (index + 0.5) / 10;
    const z = ability.length * 0.52 * fraction;
    const x = Math.sin(index * 1.9) * (0.28 + params.texture * 0.36);
    const ground = this._world(ability, x, 0.035, z, this._p0);
    this.decals.spawn(DecalKind.WET, ground, {
      size: 1.0 + params.texture * 0.62,
      life: ability.duration + 1.2,
      angle: ability.yaw,
      color: this.colors.waterDeep,
      time,
    });
  }

  _impactTide(ability, time, params, z) {
    const center = this._world(ability, 0, 0.72, z, this._p0);
    const ground = this._world(ability, 0, 0.035, z, this._p1);
    this.bursts.spawn(center, {
      radius: 0.92, life: 0.34, displace: 0.26, opacity: 0.30,
      core: this.colors.foam, edge: this.colors.water,
    });
    this.decals.spawn(DecalKind.WET, ground, {
      size: 2.6 + params.texture * 0.72, life: ability.duration + 1.5,
      color: this.colors.waterDeep, time,
    });
    this.streaks.emit(Math.round(60 * params.particles), {
      position: center, radius: 0.72, direction: UP,
      speed: 6.4, speedVar: 0.52, spread: 1.42,
      size: 0.060, sizeVar: 0.58, life: 0.72, lifeVar: 0.40,
      color: this.colors.waterEdge, time,
    });
    this.motes.emit(Math.round(44 * params.particles), {
      position: center, radius: 0.90, direction: UP,
      speed: 3.4, speedVar: 0.52, spread: 1.32,
      size: 0.085, sizeVar: 0.62, life: 0.92, lifeVar: 0.42,
      color: this.colors.foam, time,
    });
    this._impactTime = time;
    this._lastHit.copy(center);
    this._lastHitTime = time;
  }

  _updateTide(dt, time, ability, params) {
    this._retimeRaw(ability);
    const u = this._timeline(ability);
    const push = seg(u, 0.02, 0.58);
    const fall = seg(u, 0.56, 1);
    const z = push * ability.length * 0.52;
    const fade = 1 - smooth(0.90, 1, u);
    this._updateTideSurface(ability, u, params);

    // 原来的 icosahedron 壳只留一层淡薄水量，主体交给真正有卷口内壁的水面。
    if (ability.body?.uniforms) {
      ability.body.uniforms.uIntensity.value = 0.08 * fade;
      ability.body.uniforms.uFade.value *= 0.06;
    }
    if (ability.crest?.uniforms) {
      ability.crest.uniforms.uIntensity.value *= 0.22;
      ability.crest.uniforms.uFade.value *= 0.28;
    }
    if (ability.foam?.uniforms) {
      ability.foam.uniforms.uIntensity.value *= 0.34;
      ability.foam.uniforms.uFade.value *= 0.44;
    }
    if (ability.drops?.uniforms) {
      ability.drops.uniforms.uIntensity.value *= 0.46;
      ability.drops.uniforms.uFade.value *= 0.54;
    }
    if (ability.wet?.uniforms) {
      ability.wet.uniforms.uIntensity.value *= 0.28;
      ability.wet.uniforms.uFade.value *= 0.36;
    }

    if (dt > 0 && !this._events.open) {
      this._events.open = true;
      this._events.trailIndex = -1;
      this._nextPulse = time + 1 / Math.max(0.5, params.pulseRate);
    }
    const trailTarget = Math.min(9, Math.floor(push * 10));
    while (dt > 0 && this._events.trailIndex < trailTarget) {
      this._events.trailIndex += 1;
      this._tideTrail(ability, this._events.trailIndex, time, params);
    }

    const crest = this._world(ability, 0, 1.24 - fall * 0.58, z, this._p0);
    if (dt > 0 && u < 0.93) {
      this._dir.set(-ability.direction.x, 0.58, -ability.direction.z).normalize();
      this.smoke.emit(this._take("tide.foamMist",
        24 * params.particles * (0.28 + push * 0.72) * fade, dt), {
        position: crest, radius: 1.15 + params.texture * 0.32,
        direction: this._dir, speed: 1.05, speedVar: 0.48, spread: 0.82,
        size: 0.28, sizeVar: 0.46, life: 0.92, lifeVar: 0.34,
        spin: 0.48, color: this.colors.foam, time,
      });
      this.motes.emit(this._take("tide.foam",
        64 * params.particles * (0.22 + push * 0.78) * fade, dt), {
        position: crest, radius: 1.45 + params.texture * 0.30,
        direction: ability.direction, speed: 2.7, speedVar: 0.52, spread: 0.94,
        size: 0.058, sizeVar: 0.56, life: 0.76, lifeVar: 0.36,
        color: this.colors.foam, time,
      });
      this._dir.set(ability.direction.x, -0.72, ability.direction.z).normalize();
      this.streaks.emit(this._take("tide.drops",
        58 * params.particles * push * fade, dt), {
        position: crest, radius: 1.35, direction: this._dir,
        speed: 4.2, speedVar: 0.52, spread: 0.86,
        size: 0.038, sizeVar: 0.52, life: 0.68, lifeVar: 0.36,
        color: this.colors.water, time,
      });
    }

    if (dt > 0 && !this._events.impact && u >= 0.56) {
      this._events.impact = true;
      this._impactTide(ability, time, params, z);
    }

    const impact = this._events.impact
      ? Math.exp(-Math.max(0, time - this._impactTime) * 3.4) : 0;
    this._setLight(0, crest, this.colors.waterEdge,
      params.light * fade * (4.5 + push * 5.5 + impact * 6), 7.0, 2);
    this._setLight(1, this._world(ability, -1.15, 0.52, z - 0.3, this._p1),
      this.colors.water, params.light * fade * (2.2 + push * 2.8), 5.4, 2);
    this._setLight(2, this._world(ability, 1.05, 0.28, z, this._pos),
      this.colors.foam, params.light * fade * (1.8 + impact * 4.5), 5.0, 2);
  }

  _updatePrisonSurface(ability, life, params) {
    const entry = this._syncSurfaceRoot("prison", ability);
    if (!entry) return;
    const form = seg(life, 0, 0.14);
    const release = seg(life, 0.80, 0.88);
    const on = form * (1 - release);
    const breathe = 1 + Math.sin(ability.age * params.pulseRate * TAU) * 0.026 * on;
    entry.mesh.position.set(0, 1.48, 0);
    entry.mesh.rotation.set(ability.age * 0.08, -ability.age * 0.14, ability.age * 0.05);
    entry.mesh.scale.setScalar((1.28 + form * 0.24) * breathe);
    entry.materials[0].opacity = 0.34 * on;
    setBirth(entry.materials[0], 1 - form);
    setCharge(entry.materials[0], 0.08 + params.texture * 0.07);
    entry.root.visible = on > 0.003;
  }

  _releasePrison(ability, time, params) {
    const center = this._p0.set(ability.origin.x, 1.48, ability.origin.z);
    const ground = this._p1.set(ability.origin.x, 0.035, ability.origin.z);
    this.bursts.spawn(center, {
      radius: 1.34, life: 0.38, displace: 0.30, opacity: 0.30,
      core: this.colors.foam, edge: this.colors.water,
    });
    this.decals.spawn(DecalKind.RIPPLE, ground, {
      size: 3.5 + params.texture * 0.8, life: 0.82,
      color: this.colors.waterEdge, time,
    });
    this.decals.spawn(DecalKind.WET, ground, {
      size: 2.55 + params.texture * 0.62, life: 2.6,
      color: this.colors.waterDeep, time,
    });
    this.streaks.emit(Math.round(96 * params.particles), {
      position: center, radius: 1.08, direction: DOWN,
      speed: 5.2, speedVar: 0.55, spread: 1.55,
      size: 0.052, sizeVar: 0.60, life: 0.78, lifeVar: 0.42,
      color: this.colors.water, time,
    });
    this.motes.emit(Math.round(58 * params.particles), {
      position: center, radius: 1.15, direction: UP,
      speed: 2.8, speedVar: 0.52, spread: 1.45,
      size: 0.078, sizeVar: 0.62, life: 0.88, lifeVar: 0.40,
      color: this.colors.foam, time,
    });
    this._impactTime = time;
    this._lastHit.copy(center);
    this._lastHitTime = time;
  }

  _updatePrison(dt, time, ability, params) {
    this._retimeRaw(ability);
    const u = this._timeline(ability);
    // 水牢是持续控制，不让 snappyProgress 在真实半程就把主体提前淡没。
    const life = ability.rawU;
    const form = seg(life, 0, 0.14);
    const release = seg(life, 0.80, 0.88);
    const on = form * (1 - release);
    this._updatePrisonSurface(ability, life, params);

    if (ability.shell?.uniforms) {
      ability.shell.uniforms.uIntensity.value = 0.04 * on;
      ability.shell.uniforms.uFade.value *= 0.05;
    }
    if (ability.flow?.uniforms) {
      ability.flow.uniforms.uIntensity.value = 0.96 * on;
      ability.flow.uniforms.uFade.value *= 0.90;
    }
    if (ability.flowMesh) {
      ability.flowMesh.rotation.x = 0.34 + Math.sin(ability.age * 0.82) * 0.08;
      ability.flowMesh.rotation.y = ability.age * 0.46;
      ability.flowMesh.rotation.z = Math.sin(ability.age * 0.58) * 0.12;
      ability.flowMesh.scale.setScalar(1.04 + Math.sin(ability.age * 1.7) * 0.035);
    }
    if (ability.bubbles?.uniforms) {
      ability.bubbles.uniforms.uIntensity.value = 1.08 * on;
      ability.bubbles.uniforms.uFade.value *= 0.86;
    }
    ability.rings?.forEach((ring) => {
      if (ring.material?.uniforms) ring.material.uniforms.uIntensity.value *= 0.54;
    });

    if (dt > 0 && !this._events.open) {
      this._events.open = true;
      this._events.pulseCount = 0;
      const ground = this._p0.set(ability.origin.x, 0.035, ability.origin.z);
      this.decals.spawn(DecalKind.WET, ground, {
        size: 2.15 + params.texture * 0.55,
        life: ability.duration + 1.2, color: this.colors.waterDeep, time,
      });
      this.decals.spawn(DecalKind.RIPPLE, ground, {
        size: 2.35, life: 0.68, color: this.colors.waterEdge, time,
      });
      this._nextPulse = time + 1 / Math.max(0.45, params.pulseRate);
    }

    if (dt > 0 && on > 0.02) {
      const bubbleCount = this._take("prison.bubbles", 58 * params.particles * on, dt);
      for (let i = 0; i < bubbleCount; i += 1) {
        const angle = Math.random() * TAU;
        const r = Math.sqrt(Math.random()) * 1.05;
        const y = 0.32 + Math.random() * 2.16;
        const p = this._world(ability, Math.cos(angle) * r, y,
          Math.sin(angle) * r, this._pos);
        this.motes.emit(1, {
          position: p, radius: 0.02, direction: UP,
          speed: 0.38 + Math.random() * 0.42, speedVar: 0.28, spread: 0.18,
          size: 0.044, sizeVar: 0.52, life: 0.96, lifeVar: 0.34,
          color: i % 5 ? this.colors.water : this.colors.foam, time,
        });
      }
      this.smoke.emit(this._take("prison.condense", 10 * params.particles * on, dt), {
        position: this._p0.set(ability.origin.x, 0.12, ability.origin.z),
        radius: 1.35, direction: UP,
        speed: 0.34, speedVar: 0.42, spread: 0.72,
        size: 0.30, sizeVar: 0.46, life: 1.25, lifeVar: 0.34,
        spin: 0.28, color: this.colors.water, time,
      });

      while (time >= this._nextPulse && life < 0.80) {
        const y = -0.72 + Math.random() * 1.44;
        const radial = Math.sqrt(Math.max(0, 1 - y * y));
        const angle = Math.random() * TAU;
        this._dir.set(Math.cos(angle) * radial, y, Math.sin(angle) * radial).normalize();
        const p = this._p0.set(ability.origin.x, 1.48, ability.origin.z)
          .addScaledVector(this._dir, 1.46);
        this.streaks.emit(Math.round(12 * params.particles), {
          position: p, radius: 0.10, direction: this._dir,
          speed: 2.4, speedVar: 0.38, spread: 0.34,
          size: 0.040, sizeVar: 0.50, life: 0.46, lifeVar: 0.34,
          color: this.colors.waterEdge, time,
        });
        this.bursts.spawn(p, {
          radius: 0.20, life: 0.22, displace: 0.16, opacity: 0.18,
          core: this.colors.foam, edge: this.colors.water,
        });
        this._events.pulseCount += 1;
        this._nextPulse += 1 / Math.max(0.45, params.pulseRate);
      }
    }

    if (dt > 0 && !this._events.release && life >= 0.80) {
      this._events.release = true;
      this._releasePrison(ability, time, params);
    }

    const center = this._p0.set(ability.origin.x, 1.48, ability.origin.z);
    const releaseFlash = this._events.release
      ? Math.exp(-Math.max(0, time - this._impactTime) * 3.8) : 0;
    const pulse = 0.84 + Math.sin(ability.age * params.pulseRate * TAU) * 0.16;
    this._setLight(0, center, this.colors.water,
      params.light * (5.2 + form * 5.5) * on * pulse + releaseFlash * params.light * 7,
      6.2, 2);
    const orbit = ability.age * 0.72;
    this._setLight(1, this._p1.set(
      ability.origin.x + Math.cos(orbit) * 1.05,
      1.42 + Math.sin(orbit * 1.7) * 0.42,
      ability.origin.z + Math.sin(orbit) * 1.05),
    this.colors.waterEdge, 2.6 * params.light * on, 4.8, 2);
    this._setLight(2, this._pos.set(ability.origin.x, 0.18, ability.origin.z),
      this.colors.foam, params.light * (1.8 * on + releaseFlash * 5.5), 4.6, 2);
  }

  update(dt, { time = 0, ability = null } = {}) {
    materialFrame.uTime.value = time;
    if (this._manageSharedSystems) this.bursts.update(Math.max(0, dt));

    const supported = this.enabled && ability?.isActive && this.supports(ability.id);
    if (!supported) {
      if (this._activeId) this.reset();
      this._flushParticles();
      if (this._manageSharedSystems) this.decals.flush();
      return;
    }

    if (this._activeId !== ability.id || ability.age + 1e-5 < this._lastAge) {
      if (this._activeId) this.reset();
      this._begin(ability, time);
    }

    const params = this._params(ability.id);
    if (ability.id === "arc") this._updateArc(dt, time, ability, params);
    else if (ability.id === "lumen") this._updateLumen(dt, time, ability, params);
    else if (ability.id === "molten") this._updateMolten(dt, time, ability, params);
    else if (ability.id === "star") this._updateStar(dt, time, ability, params);
    else if (ability.id === "bloom") this._updateBloom(dt, time, ability, params);
    else if (ability.id === "surge") this._updateSurge(dt, time, ability, params);
    else if (ability.id === "tide") this._updateTide(dt, time, ability, params);
    else if (ability.id === "prison") this._updatePrison(dt, time, ability, params);

    this._flushParticles();
    if (this._manageSharedSystems) this.decals.flush();
    this._lastAge = ability.age;
    this._lastU = this._timeline(ability);

    this._statsAge += Math.max(0, dt);
    if (this._statsAge >= 0.15) {
      this._statsAge = 0;
      this._liveParticles = this._countLiveParticles(time);
    }
  }

  reset() {
    const ability = this._activeId ? this.forge.abilities.get(this._activeId) : null;
    this._restoreAuthoredTiming(ability);
    this._activeId = null;
    this._lastAge = 0;
    this._lastU = 0;
    this._statsAge = 0;
    this._liveParticles = 0;
    this._emitAcc.clear();
    this._events = {};
    this._impactTime = -999;
    this._lastHitTime = -999;
    this._nextPulse = Infinity;
    this._clearLights();
    this._hideSurfaceRoots();
    if (this._resetParticlesOnReset) {
      for (const set of this._particleSets) set.reset();
    }
    if (this._resetSharedSystemsOnReset) {
      this.decals.reset();
      this.bursts.reset();
    }
  }

  stats() {
    return {
      enabled: this.enabled,
      active: !!this._activeId,
      liveParticles: this._liveParticles,
      lightIntensity: this.lights.reduce((sum, light) => sum + light.intensity, 0),
    };
  }

  dispose() {
    this.reset();
    for (const light of this.lights) this.scene.remove(light);
    for (const entry of this.surfaceRoots.values()) {
      entry.root.traverse((node) => {
        node.geometry?.dispose?.();
        const material = node.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose?.());
        else material?.dispose?.();
      });
      this.scene.remove(entry.root);
    }
    this.surfaceRoots.clear();
    this._surfaceObjects.length = 0;
    if (this._ownsParticles) this.particles.dispose();
    if (this._ownsDecals) this.decals.dispose();
    if (this._ownsBursts) this.bursts.dispose();
  }
}
