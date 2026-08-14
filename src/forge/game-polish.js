import { Group, PointLight, Vector3 } from "three";
import { frame as materialFrame } from "./materials.js";
import { ForgeLabPolish } from "./lab-polish.js";
import { ForgeLabExtraPolish, LAB_EXTRA_RECIPES } from "./lab-polish-extra.js";
import { ParticleEngine } from "./particles.js";
import { BurstSystem, DecalSystem } from "./decals.js";

const EXTRA_IDS = Object.freeze(Object.keys(LAB_EXTRA_RECIPES));
export const GAME_POLISH_IDS = Object.freeze(["pool", ...EXTRA_IDS]);

const GAME_PARTICLE_CAPACITIES = Object.freeze({
  arc: Object.freeze({ streaks: 900, motes: 520, smoke: 240, debris: 320 }),
  lumen: Object.freeze({ streaks: 1200, motes: 600, smoke: 160, debris: 160 }),
  molten: Object.freeze({ streaks: 1400, motes: 900, smoke: 520, debris: 520 }),
  star: Object.freeze({ streaks: 1600, motes: 900, smoke: 520, debris: 620 }),
  bloom: Object.freeze({ streaks: 640, motes: 520, smoke: 320, debris: 420 }),
  surge: Object.freeze({ streaks: 900, motes: 650, smoke: 440, debris: 580 }),
  tide: Object.freeze({ streaks: 1000, motes: 760, smoke: 520, debris: 360 }),
  prison: Object.freeze({ streaks: 520, motes: 720, smoke: 320, debris: 160 }),
});

const GAME_LIGHT_TUNING = Object.freeze({
  arc: Object.freeze({ lightScale: 0.56, lightDistanceScale: 0.68 }),
  lumen: Object.freeze({ lightScale: 0.60, lightDistanceScale: 0.70 }),
  molten: Object.freeze({ lightScale: 0.78, lightDistanceScale: 0.80 }),
  star: Object.freeze({ lightScale: 0.78, lightDistanceScale: 0.82 }),
  bloom: Object.freeze({ lightScale: 0.55, lightDistanceScale: 0.62 }),
  surge: Object.freeze({ lightScale: 0.60, lightDistanceScale: 0.68 }),
  tide: Object.freeze({ lightScale: 0.48, lightDistanceScale: 0.60 }),
  prison: Object.freeze({ lightScale: 0.44, lightDistanceScale: 0.58 }),
});

const WARMUP_ORIGIN = new Vector3(0, 0, 0);
const WARMUP_DIRECTION = new Vector3(0, 0, 1);
const WARMUP_STEP = 1 / 30;

/* 单招最多使用三盏增强灯（枪口 / 束中 / 落点）。
 *
 * three 会把“场景里可见的点光数量”写进 Standard/Physical program 的
 * cacheKey。之前闲置灯全部 visible=false，技能一开就从 12 盏变成
 * 13/14/15 盏，结果不是增强材质没预热，而是场景、角色和武器的 PBR 材质
 * 在第一次施放时重新编译一遍。
 *
 * 三盏零强度占位灯把这个数量固定下来；真正的技能灯亮几盏，就藏掉等量占位
 * 灯。并发超过三盏时只保留最亮的三盏：粒子、地贴和爆裂层仍全部保留，动态
 * 照明则有一个明确预算，避免并发技能把整场景推入新的光照 program 变体。 */
const GAME_LIGHT_BUDGET = 3;

/* 每招都取三个真正会出现不同资源组合的时刻：起手、主体、命中/余波。
 * 数值使用 ability.u（正式游戏时间线），不是工作台 rawU。 */
const WARMUP_STAGES = Object.freeze({
  pool: Object.freeze([0.12, 0.48, 0.78]),
  arc: Object.freeze([0.05, 0.22, 0.45]),
  lumen: Object.freeze([0.08, 0.30, 0.52]),
  molten: Object.freeze([0.24, 0.60, 0.78]),
  star: Object.freeze([0.28, 0.76, 0.88]),
  bloom: Object.freeze([0.08, 0.36, 0.65]),
  surge: Object.freeze([0.08, 0.48, 0.72]),
  tide: Object.freeze([0.10, 0.42, 0.68]),
  prison: Object.freeze([0.08, 0.45, 0.86]),
});

/**
 * Production wrapper for the VFX recipes accepted in the workbench.
 *
 * Forge keeps one reusable ability object per skill, but different skills may
 * overlap. The workbench runtime intentionally owns one active recipe at a
 * time, so the game gives every supported skill an isolated runtime. This
 * prevents a new cast from clearing another cast's particles, decals or light.
 */
export class ForgeGamePolish {
  constructor({ scene, forge } = {}) {
    if (!scene || !forge) throw new Error("ForgeGamePolish requires scene and forge");
    this.scene = scene;
    this.forge = forge;
    this.pool = new ForgeLabPolish({
      scene,
      forge,
      includeExtra: false,
      retime: false,
      particleScale: 0.65,
      lightScale: 0.72,
      lightDistanceScale: 0.78,
    });
    this.extraParticles = new ParticleEngine(scene);
    this.extraDecals = new DecalSystem(scene);
    this.extraBursts = new BurstSystem(scene, 20);
    this.extras = new Map(EXTRA_IDS.map((id) => [
      id,
      new ForgeLabExtraPolish({
        scene,
        forge,
        onlyId: id,
        retime: false,
        particleEngine: this.extraParticles,
        decals: this.extraDecals,
        bursts: this.extraBursts,
        manageSharedSystems: false,
        resetParticlesOnReset: false,
        resetSharedSystemsOnReset: false,
        particleCapacities: GAME_PARTICLE_CAPACITIES[id],
        ...GAME_LIGHT_TUNING[id],
      }),
    ]));
    this._lights = [
      this.pool.light,
      ...[...this.extras.values()].flatMap((runtime) => runtime.lights),
    ];
    this._activeLights = [];
    this._lightPads = Array.from({ length: GAME_LIGHT_BUDGET }, (_, index) => {
      const light = new PointLight(0xffffff, 0, 0.1, 2);
      light.name = `ForgeGamePolish:LightPad${index}`;
      light.castShadow = false;
      light.visible = true;
      scene.add(light);
      return light;
    });
    this._running = new Set();
    this._syncLightBudget();
  }

  /** 保持增强层对场景暴露的点光数量恒为三。 */
  _syncLightBudget() {
    const active = this._activeLights;
    active.length = 0;
    for (const light of this._lights) {
      if (light.intensity > 0.001) active.push(light);
      light.visible = false;
    }
    active.sort((a, b) => b.intensity - a.intensity);
    const kept = Math.min(GAME_LIGHT_BUDGET, active.length);
    for (let i = 0; i < kept; i += 1) active[i].visible = true;
    const padding = GAME_LIGHT_BUDGET - kept;
    for (let i = 0; i < this._lightPads.length; i += 1) {
      this._lightPads[i].visible = i < padding;
    }
  }

  /** 只收集增强层新增的网格；基础技能组由 ForgeCasting.warmup 负责。 */
  _warmupObjects() {
    return [
      this.pool.field,
      ...[...this.pool.particles.sets.values()].map((set) => set.mesh),
      ...[...this.pool.decals.pools.values()].map((pool) => pool.mesh),
      ...this.pool.bursts.slots.map((slot) => slot.mesh),
      ...[...this.extraParticles.sets.values()].map((set) => set.mesh),
      ...[...this.extraDecals.pools.values()].map((pool) => pool.mesh),
      ...this.extraBursts.slots.map((slot) => slot.mesh),
      ...[...this.extras.values()].flatMap((runtime) => runtime.warmupObjects()),
    ].filter(Boolean);
  }

  _updateOne(id, runtime, dt, time) {
    const ability = this.forge.abilities.get(id) ?? null;
    if (ability?.isActive) {
      runtime.update(dt, { time, ability });
      this._running.add(id);
      return;
    }
    if (this._running.delete(id)) runtime.update(dt, { time, ability: null });
  }

  update(dt, { time = this.forge.elapsed } = {}) {
    materialFrame.uTime.value = time;
    this.extraBursts.update(Math.max(0, dt));
    this._updateOne("pool", this.pool, dt, time);
    for (const [id, runtime] of this.extras) this._updateOne(id, runtime, dt, time);
    this._syncLightBudget();
    this.extraParticles.flush();
    this.extraDecals.flush();
  }

  setViewport(width, height, pixelRatio = 1) {
    materialFrame.uResolution.value.set(
      Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio));
    this.pool.setViewport(width, height, pixelRatio);
    for (const runtime of this.extras.values()) {
      runtime.setViewport(width, height, pixelRatio);
    }
  }

  clear() {
    this.pool.reset();
    for (const runtime of this.extras.values()) runtime.reset();
    this.extraParticles.reset();
    this.extraDecals.reset();
    this.extraBursts.reset();
    this.extraParticles.flush();
    this.extraDecals.flush();
    this._running.clear();
    this._syncLightBudget();
  }

  /**
   * 编译并真正绘制增强层的全部阶段。
   *
   * compileAsync 负责 program；三阶段 render 负责实例缓冲上传，以及只有在命中
   * 时才 visible=true 的 Burst 网格。只在一个 78% 时间点画一帧会漏掉光矛的
   * 起手爆裂和星落的三点命中光，这正是之前“代码里有 warmup、首放仍卡”的原因。
   */
  async warmup(renderer, camera, target = null, { signal = null } = {}) {
    if (!renderer || !camera || signal?.aborted) return;
    const previousTarget = renderer.getRenderTarget();
    let time = Math.max(0, this.forge.elapsed);
    const clearWarmup = () => {
      this.clear();
      this.forge.clear();
    };
    signal?.addEventListener("abort", clearWarmup, { once: true });
    try {
      if (renderer.compileAsync) {
        const probe = new Group();
        probe.children = this._warmupObjects();
        renderer.setRenderTarget(target);
        const done = renderer.compileAsync(probe, camera, this.scene);
        renderer.setRenderTarget(previousTarget);
        try { await done; } finally { probe.children = []; }
      }
      if (signal?.aborted) return;

      for (const id of GAME_POLISH_IDS) {
        if (signal?.aborted) break;
        this.clear();
        this.forge.clear();
        const ability = this.forge.cast(id, WARMUP_ORIGIN, WARMUP_DIRECTION, 10);
        if (!ability) continue;

        for (const stage of WARMUP_STAGES[id] ?? [0.5]) {
          if (signal?.aborted) break;
          let guard = 0;
          while (!signal?.aborted && ability.isActive
              && ability.u + 1e-4 < stage && guard < 240) {
            const remaining = Math.max(0, ability.duration - ability.age);
            const dt = Math.min(WARMUP_STEP, remaining || WARMUP_STEP);
            time += dt;
            this.forge.update(dt, { time });
            this.update(dt, { time });
            guard += 1;
          }
          if (signal?.aborted) break;

          renderer.setRenderTarget(target);
          renderer.render(this.scene, camera);
          renderer.setRenderTarget(previousTarget);
        }

        this.clear();
        this.forge.clear();
        if (signal?.aborted) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    } finally {
      signal?.removeEventListener("abort", clearWarmup);
      /* abort 时已经即时清场。旧编译任务若在揭幕后才返回，不能再次清理共享
         runtime，否则玩家刚释放的技能会被这个迟到的 finally 收走。 */
      if (!signal?.aborted) clearWarmup();
      renderer.setRenderTarget(previousTarget);
    }
  }

  dispose() {
    this.clear();
    this.pool.dispose();
    for (const runtime of this.extras.values()) runtime.dispose();
    this.extras.clear();
    this.extraParticles.dispose();
    this.extraDecals.dispose();
    this.extraBursts.dispose();
    for (const light of this._lightPads) this.scene.remove(light);
    this._lightPads.length = 0;
    this._lights.length = 0;
    this._activeLights.length = 0;
  }
}
