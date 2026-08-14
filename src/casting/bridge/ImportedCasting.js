import { CatmullRomCurve3, Group, Vector2, Vector3 } from "three";
import { patchOnBeforeCompile } from "../linear/utils/shaderPatch.js";
import { AbilityManager as LinearAbilityManager } from "../linear/abilities/AbilityManager.js";
import { AbilityManager as AvatarAbilityManager } from "../avatar/abilities/AbilityManager.js";
import { frame as linearFrame } from "../linear/core/FrameUniforms.js";
import { frame as avatarFrame } from "../avatar/core/FrameUniforms.js";
import { ParticleEngine as LinearParticles } from "../linear/particles/ParticleEngine.js";
import { ParticleEngine as AvatarParticles } from "../avatar/particles/ParticleEngine.js";
import { LightPool as LinearLights } from "../linear/effects/LightPool.js";
import { LightPool as AvatarLights } from "../avatar/effects/LightPool.js";
import { DecalSystem as LinearDecals } from "../linear/effects/GroundDecals.js";
import { DecalSystem as AvatarDecals } from "../avatar/effects/GroundDecals.js";
import { FissureSystem } from "../linear/effects/GroundFissures.js";
import { BurstSystem as LinearBursts } from "../linear/effects/BurstSphere.js";
import { BurstSystem as AvatarBursts } from "../avatar/effects/BurstSphere.js";
import { PathDrawer } from "../avatar/input/PathDrawer.js";
import { AimController } from "../linear/input/AimController.js";
import { ELEMENTS as LINEAR_ELEMENTS, settings as linearSettings } from "../linear/config/settings.js";
import { ELEMENTS as AVATAR_ELEMENTS, settings as avatarSettings } from "../avatar/config/settings.js";

const _resolution = new Vector2(1, 1);
const _origin = new Vector3();
const _direction = new Vector3(0, 0, 1);

/**
 * Stand-in for the upstream `Environment`.
 *
 * The vendored ice and meteor materials are built on MeshStandardMaterial and
 * inject their procedural shading through this hook. The host already lights and
 * shadows the scene itself, so the only part that still has to happen is the
 * shader patch — dropping it would compile the crystals as plain white plastic.
 */
const hostEnvironment = {
  registerShadowCaster(material) {
    return material;
  },
  registerShadowCasterWithPatch(material, patch) {
    patchOnBeforeCompile(material, patch);
    return material;
  },
};

const noopShake = { add() {}, rumble() {}, reset() {}, update() {} };
const noopFlash = { trigger() {}, reset() {}, update() {} };

/**
 * Host bridge for the two vendored ability sandboxes.
 *
 * The bridge owns the imported visual services, but never owns the host's RAF,
 * renderer, character, enemies, or HUD. The host calls `update()` once per frame
 * and uses the returned events to apply gameplay damage in its own coordinate
 * and state systems.
 */
export class ImportedCasting {
  constructor({ scene, camera, renderer, depthTexture = null, shake = null, flash = null } = {}) {
    if (!scene || !camera) throw new Error("ImportedCasting requires scene and camera");
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer ?? null;
    this.depthTexture = depthTexture;
    this.shake = shake ?? noopShake;
    this.flash = flash ?? noopFlash;
    this.elapsed = 0;
    this.events = [];
    this.active = false;

    this.linearParticles = new LinearParticles(scene);
    this.avatarParticles = new AvatarParticles(scene);
    this.linearLights = new LinearLights(scene);
    this.avatarLights = new AvatarLights(scene);
    this.linearDecals = new LinearDecals(scene);
    this.avatarDecals = new AvatarDecals(scene);
    this.fissures = new FissureSystem(scene);
    this.linearBursts = new LinearBursts(scene);
    this.avatarBursts = new AvatarBursts(scene);

    this.linear = new LinearAbilityManager(this._context({
      particles: this.linearParticles,
      lights: this.linearLights,
      decals: this.linearDecals,
      fissures: this.fissures,
      bursts: this.linearBursts,
    }));
    this.avatar = new AvatarAbilityManager(this._context({
      particles: this.avatarParticles,
      lights: this.avatarLights,
      decals: this.avatarDecals,
      bursts: this.avatarBursts,
    }));

    this.aim = new AimController(camera);
    this.path = new PathDrawer(camera);
    this.scene.add(this.aim.object3D, this.path.object3D);
    this.linearFrame = linearFrame;
    this.avatarFrame = avatarFrame;
    this._syncFrames(0, 0);
  }

  _context({ particles, lights, decals, fissures = null, bursts }) {
    return {
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      environment: hostEnvironment,
      particles,
      lights,
      decals,
      fissures,
      bursts,
      shake: this.shake,
      flash: this.flash,
    };
  }

  get linearActive() {
    return this.linear.active;
  }

  get avatarActive() {
    return this.avatar.active;
  }

  get focus() {
    return this.linear.focus ?? this.avatar.focus ?? null;
  }

  get skillState() {
    return {
      active: this.active,
      linear: this.linear.active.map((ability) => ({
        id: ability.element,
        phase: ability.phase,
        progress: ability.u,
        position: ability.position,
      })),
      avatar: this.avatar.active.map((ability) => ({
        id: ability.element,
        phase: ability.phase,
        progress: ability.u,
        position: ability.position,
      })),
    };
  }

  _syncFrames(time, dt) {
    for (const frame of [linearFrame, avatarFrame]) {
      frame.uTime.value = time;
      frame.uDelta.value = dt;
      frame.uResolution.value.copy(_resolution);
      frame.uSceneDepth.value = this.depthTexture;
      frame.uCameraNear.value = this.camera.near;
      frame.uCameraFar.value = this.camera.far;
    }
  }

  setViewport(width, height, pixelRatio = 1) {
    _resolution.set(Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio));
  }

  setDepthTexture(depthTexture) {
    this.depthTexture = depthTexture;
  }

  selectLinear(element) {
    this.linear.select(element);
    this.activeFamily = "linear";
    this.activeElement = element;
  }

  selectAvatar(element) {
    this.avatar.select(element);
    this.activeFamily = "avatar";
    this.activeElement = element;
  }

  armLinear(element = this.activeElement ?? LINEAR_ELEMENTS[0]) {
    this.selectLinear(element);
    this.aim.setElement(element);
    this.aim.arm();
  }

  /**
   * 收起瞄准指示器和画到一半的路径。
   *
   * 坑：PathDrawer 继承 EventEmitter，它的 `clear()` 清的是**监听器**不是笔画。
   * 调那个会静默摘掉调用方刚挂上的 'cast' 监听，于是下一次画完线什么都不会发生 ——
   * 不报错，只是技能放不出来。这里按笔画状态收，不碰监听器。
   */
  cancelAim() {
    this.aim.cancel();
    this.path.active = false;
    this.path.samples.length = 0;
    this.path.resampledCount = 0;
    this.path.trail.hide();
  }

  /**
   * 预热：把十个技能的对象和着色器全部建出来并编译，再收回池子。
   *
   * ── 为什么必须做 ──
   * 上游的能力类是**懒构造**的（第一次 cast 才 new），而每个技能带一到五个
   * 自定义 ShaderMaterial —— 冰晶、雷丝、体积火、体积水、光束、冰冠各一套。
   * 不预热的话第一次施法要在那一帧里同步编译它们，实测**单帧卡 4841ms**，
   * 玩起来就是"按下去整个游戏顿一下"。体积火和体积水的着色器最长，
   * 卡到浏览器判定无响应，看起来就是"法术放不出来、游戏死了"。
   *
   * ── 为什么在这里做，而不是在 main.js ──
   * 只有这一层知道十个技能各自的构造入口。而且 spawn 一次再 destroy 是
   * 唯一能保证「所有材质都真的走过一次编译」的办法 —— 光 new 出来不画，
   * 驱动不会编译它。
   *
   * ── 这十个技能有 55 个 ShaderMaterial 实例 ──
   * ShaderMaterial **每个实例都是独立 program**（three.js 只能按材质类型
   * 去重，去重不了自定义着色器）。实测开局共编译 99~101 个 program，
   * 一多半来自这里。这个成本消不掉，只能挪开 —— main.js 的 preload() 把它
   * 放在**加载画面还没揭幕**的时候做完，那是玩家本来就在等的一段时间。
   * （早先试过"进场后第 60 帧再开始"，但那正是玩家想动的几秒，
   *   表现成"进游戏闪一下然后卡住"，比放在加载画面里更糟。）
   *
   * @param {THREE.WebGLRenderer} renderer 用它的 compileAsync 做异步编译
   * @param {THREE.Camera} camera
   * @returns {Promise<void>} 编译完成
   */
  /**
   * 只编译**导入技能自己**的材质，不碰整个场景。
   *
   * ── 为什么不能直接 compileAsync(scene, camera) ──
   * three 的 compileAsync 会先 compile 整个场景拿到一份材质清单，然后轮询
   * 每个材质的 `program.isReady()` 直到全部就绪。问题在于这期间**场景里的
   * 一次性特效会被销毁**：近战的斩击弧、冲击环寿命只有 0.2~0.6 秒，玩家在
   * 预热期间挥一刀，那些材质就在轮询名单里被 dispose 了，下一轮取到
   * `materialProperties.currentProgram === undefined`，抛
   *   Cannot read properties of undefined (reading 'isReady')
   * 这个异常从 Promise 里冒出来，是条 unhandled rejection —— 实测就是
   * shoot-vfx-shaders.mjs 抓到的那条 pageerror。
   *
   * 预热本来也只关心技能自己的材质，把范围收窄既修了这个竞态，
   * 也顺带少编译一堆本就不该它管的东西。
   *
   * ── 第三个参数 targetScene 不能省 ──
   * `compile(scene, camera, targetScene)` 的分工是：**材质**从 `scene` 收，
   * **灯光**从 `targetScene` 收（`targetScene` 缺省时就等于 `scene`）。
   * 只传探针组的话灯光数是 0，而冰晶、岩石、陨石都是 MeshStandardMaterial ——
   * 灯光数量直接进 program 的 defines，编出来的是一个游戏里根本不会用到的
   * 零光变体。那等于白编：真正要用的那份仍然留到第一次施法时现编。
   * 所以材质范围收窄到探针组，灯光仍然从真实场景取。
   */
  async _compile(renderer, camera, target = null) {
    /* compileAsync 要的是一棵子树，而技能的 group 是直接挂在 scene 下的散件。
       临时借一个 Group 把它们串起来遍历 —— 用 add/attach 会改动 parent 和
       世界变换，这里只需要遍历，所以直接换 children 数组再还原。 */
    const owned = [
      ...this.linear.active.map((a) => a.group),
      ...this.avatar.active.map((a) => a.group),
      /* 瞄准指示器和落点圈也要一起编译。
         它们从不 spawn（是常驻对象，靠 setVisible 切换），所以只 cast 技能
         碰不到它们 —— 实测第一次武装任何一个瞄准型技能都会 +1 个 program、
         卡 218ms。而这个卡顿出现在**举起瞄准圈**的那一刻，很容易误判成
         "技能本身没预热"。 */
      this.aim.object3D,
      this.path.object3D,
    ].filter(Boolean);
    if (!owned.length) return;
    const probe = new Group();
    probe.children = owned;
    const previousTarget = renderer.getRenderTarget?.() ?? null;
    try {
      /* 绑定游戏真正渲染到的那个 target 再编。
         three 把输出色彩空间写进 cacheKey（直出画布 `srgb`、渲到 target
         `srgb-linear`），不绑的话编的是另一份变体，游戏一帧都用不上 ——
         预热"成功"但第一次施法照样卡。只需要在**发起**时绑上。 */
      renderer.setRenderTarget(target);
      const done = renderer.compileAsync(probe, camera, this.scene);
      renderer.setRenderTarget(previousTarget);
      await done;
    } finally {
      // 必须还原：children 是借来的，留着会让这些 group 认错父节点
      probe.children = [];
      renderer.setRenderTarget(previousTarget);
    }
  }

  async warmup(renderer, camera = this.camera, target = null, { signal = null } = {}) {
    if (signal?.aborted) return;
    const origin = new Vector3(0, -400, 0);       // 场地下方 400m，玩家看不到
    const direction = new Vector3(0, 0, 1);
    /* 一条最短的合法曲线，同样埋在场地下面。轨迹技能的材质要真的 spawn 过
       才会编译 —— 光 new 出来不画，驱动不会碰它。 */
    const curve = new CatmullRomCurve3([
      new Vector3(0, -400, 0), new Vector3(2, -400, 2),
      new Vector3(4, -400, 1), new Vector3(6, -400, 3),
    ]);

    /* **一个一个来。** AbilityManager 的并发上限是 4（linear）/ 8（avatar），
       一次性 cast 六个会把最先那两个挤出池子 —— 它们的材质永远编译不到，
       而那正是最需要预热的两个（冰枪和雷矛是默认前两格）。
       每个之间让出一帧，避免一次占住主线程太久。 */
    /* cap() 超时只会放行加载流程，无法取消 three 内部的 compileAsync。
       因此 abort 必须在这里立即收掉预热对象；而等旧 Promise 日后醒来时，
       不能再 clear 一次，否则会误杀玩家已经放出的真实技能。 */
    const clearOnAbort = () => this.clear();
    signal?.addEventListener("abort", clearOnAbort, { once: true });

    const step = async (spawn) => {
      if (signal?.aborted) return false;
      spawn();
      this._syncFrames(0, 1 / 60);
      this.linear.update(1 / 60);
      this.avatar.update(1 / 60);
      this.linearParticles.flush();
      this.avatarParticles.flush();
      if (renderer?.compileAsync) await this._compile(renderer, camera, target);
      if (signal?.aborted) return false;
      this.clear();
      // 让主循环喘一帧，预热期间画面不能卡住
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return !signal?.aborted;
    };

    try {
      for (const element of LINEAR_ELEMENTS) {
        if (!await step(() => this.linear.cast(origin, direction, 8, element))) break;
      }
      if (!signal?.aborted) {
        for (const element of AVATAR_ELEMENTS) {
          if (!await step(() => this.avatar.cast(curve, element))) break;
        }
      }
    } finally {
      signal?.removeEventListener("abort", clearOnAbort);
      if (!signal?.aborted) this.clear();
    }

    /* ── 试过但**没有效果**的一条，记下来免得再试 ──
     * 我曾怀疑 compileAsync 编的是"直出到画布"的变体，而游戏走 NPR 后处理，
     * 两条路径的 program 不通用，于是加了个 renderFrame 回调想用最终路径
     * 再渲一帧。两种实现都试了：
     *   每个技能各渲一帧 → 开局更糟（把编译成本换成了全屏后处理成本）
     *   最后统一渲一帧   → program 总数 99 → 46，看着有效
     * 但重复测三次都是 99/101/101，那个 46 是**单次波动**。这条路没用，
     * 已经撤掉。教训还是那个：这个环境单次测量不可信，改动必须重复验证。 */
  }

  castLinear(origin, direction, distance, element = this.activeElement ?? LINEAR_ELEMENTS[0], meta = {}) {
    _origin.copy(origin);
    _direction.copy(direction).setY(0).normalize();
    this.selectLinear(element);
    const ability = this.linear.cast(_origin, _direction, distance, element);
    if (ability) {
      ability.castId = meta.castId ?? `linear-${this.elapsed.toFixed(3)}-${element}`;
      this.events.push({ type: "cast", family: "linear", element, ability, castId: ability.castId, meta });
      this.active = true;
    }
    return ability;
  }

  castPath(curve, element = this.activeElement ?? AVATAR_ELEMENTS[0], meta = {}) {
    this.selectAvatar(element);
    const ability = this.avatar.cast(curve, element);
    if (ability) {
      ability.castId = meta.castId ?? `path-${this.elapsed.toFixed(3)}-${element}`;
      this.events.push({ type: "cast", family: "avatar", element, ability, castId: ability.castId, meta });
      this.active = true;
    }
    return ability;
  }

  update(dt, { time = this.elapsed, paused = false } = {}) {
    this.elapsed = time;
    if (!paused) {
      this._syncFrames(time, dt);
      this.linear.update(dt);
      this.avatar.update(dt);
      this.linearDecals.update(dt);
      this.avatarDecals.update(dt);
      this.fissures.update(dt);
      this.linearBursts.update(dt);
      this.avatarBursts.update(dt);
      this.linearLights.update(dt);
      this.avatarLights.update(dt);
      this.linearParticles.flush();
      this.avatarParticles.flush();
    } else {
      this._syncFrames(time, 0);
    }
    this.path.update(dt);
    this.active = this.linear.active.length > 0 || this.avatar.active.length > 0 || this.path.active;
    const events = this.events;
    this.events = [];
    return events;
  }

  clear() {
    this.cancelAim();
    this.linear.clear();
    this.avatar.clear();
    this.linearParticles.reset();
    this.avatarParticles.reset();
    this.linearDecals.clear();
    this.avatarDecals.clear();
    this.fissures.clear();
    this.linearBursts.clear();
    this.avatarBursts.clear();
    this.linearLights.reset();
    this.avatarLights.reset();
    this.events.length = 0;
    this.active = false;
  }

  dispose() {
    this.clear();
    this.aim.dispose();
    this.path.dispose();
    this.linear.dispose();
    this.avatar.dispose();
    this.linearParticles.dispose();
    this.avatarParticles.dispose();
    this.linearDecals.dispose();
    this.avatarDecals.dispose();
    this.fissures.dispose();
    this.linearBursts.dispose();
    this.avatarBursts.dispose();
    this.linearLights.dispose();
    this.avatarLights.dispose();
  }
}

export { linearSettings, avatarSettings };
