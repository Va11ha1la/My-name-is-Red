/**
 * 自研技能的管理层：22 个技能的实例、每帧推进、和宿主的唯一接口。
 *
 * ── 为什么每个技能只有一个实例 ──
 * 每个技能都有冷却（最短 3.5s，比效果本身长），同一个技能不可能同时存在两发。
 * 池子是为并发存在的，没有并发就不需要池子。
 * **技能之间**当然可以同时活着。
 */

import { Group, Vector3 } from "three";
import { ForgeAbility, Phase } from "./ability.js";
import { frame } from "./glow.js";
import { BATCH_1 } from "./skills/01-05.js";
import { BATCH_2 } from "./skills/06-10.js";
import { BATCH_3 } from "./skills/11-15.js";
import { BATCH_4 } from "./skills/16-20.js";
import { BATCH_5 } from "./skills/21-30.js";
import { BATCH_6 } from "./skills/31-35.js";
import { BATCH_7 } from "./skills/36-40.js";

/** 全部技能的定义，按设计稿顺序。 */
export const SKILL_SPECS = Object.freeze([
  ...BATCH_1, ...BATCH_2, ...BATCH_3, ...BATCH_4, ...BATCH_5,
  ...BATCH_6, ...BATCH_7,
]);

const _origin = new Vector3();
const _direction = new Vector3(0, 0, 1);

export class ForgeCasting {
  constructor({ scene, specs = SKILL_SPECS } = {}) {
    if (!scene) throw new Error("ForgeCasting requires a scene");
    this.scene = scene;
    this.elapsed = 0;

    /** id → 实例。构造时全部建好，之后不再分配。 */
    this.abilities = new Map();
    for (const spec of specs) {
      this.abilities.set(spec.id, new ForgeAbility(spec, scene));
    }
  }

  get active() {
    return [...this.abilities.values()].filter((a) => a.isActive);
  }

  get skillState() {
    return this.active.map((a) => ({ id: a.id, phase: a.phase, progress: a.u }));
  }

  /** 技能表，给面板和验证脚本用。 */
  get catalog() {
    return [...this.abilities.values()].map((a) => ({
      id: a.id, label: a.label, duration: a.duration, aim: a.spec.aim ?? null,
      paramCount: a.paramCount,
    }));
  }

  cast(id, origin, direction, distance, meta = {}) {
    const ability = this.abilities.get(id);
    if (!ability) return null;
    _origin.copy(origin);
    _direction.copy(direction).setY(0);
    if (_direction.lengthSq() < 1e-6) _direction.set(0, 0, 1);
    _direction.normalize();

    ability.spawn(_origin, _direction, distance);
    ability.castId = meta.castId ?? `forge-${id}-${this.elapsed.toFixed(3)}`;
    return ability;
  }

  /** 把一个仍在生效的附身型技能根节点挪到宿主当前位置。 */
  follow(id, origin) {
    return this.abilities.get(id)?.follow(origin) ?? false;
  }

  /**
   * 每帧推进。
   *
   * `time` 走真实时钟而 `dt` 可能是 0（顿帧）—— 材质里的翻腾、流动这些
   * "环境动画"该继续走，而生命进度该冻住。两者分开传就是为了这个区分。
   */
  update(dt, { time = this.elapsed } = {}) {
    this.elapsed = time;
    frame.uTime.value = time;
    for (const a of this.abilities.values()) if (a.isActive) a.update(dt);
  }

  setViewport(width, height, pixelRatio = 1) {
    frame.uResolution.value.set(
      Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio));
  }

  clear() {
    for (const a of this.abilities.values()) if (a.isActive) a.destroy();
  }

  /**
   * 预热：把技能各放一次并编译着色器，再收掉。
   *
   * 和上游同一套规矩：
   *   1. 埋在 y = -400，编译真的发生但玩家看不到
   *   2. **绑游戏真正渲染到的 render target** 再编 —— three 把输出色彩空间
   *      写进 program 的 cacheKey，不绑的话编出来的是用不上的另一份变体
   *   3. **只编译自研技能自己的网格**。传整个场景在软件光栅下要几十秒，
   *      而超时被放弃的轮询**并没有停**，撞上任何一次 dispose 就抛 TypeError
   *
   * 22 个技能分批编，每批之间让出一帧 —— 一次占住主线程太久，
   * 加载画面会卡死（那正是"预热"要避免的事）。
   */
  async warmup(renderer, camera, target = null, { signal = null } = {}) {
    if (signal?.aborted) return;
    const origin = new Vector3(0, -400, 0);
    const direction = new Vector3(0, 0, 1);
    const ids = [...this.abilities.keys()];
    const BATCH = 5;
    const previousTarget = renderer?.getRenderTarget?.() ?? null;
    const clearOnAbort = () => this.clear();
    signal?.addEventListener("abort", clearOnAbort, { once: true });

    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        if (signal?.aborted) break;
        const slice = ids.slice(i, i + BATCH);
        for (const id of slice) this.cast(id, origin, direction, 10);
        this.update(1 / 60, { time: 0 });

        if (renderer?.compileAsync) {
          const probe = new Group();
          probe.children = slice.map((id) => this.abilities.get(id).group);
          renderer.setRenderTarget(target);
          // 灯光仍从真实场景取（第三个参数），否则编出零光变体
          const done = renderer.compileAsync(probe, camera, this.scene);
          renderer.setRenderTarget(previousTarget);
          try { await done; } finally { probe.children = []; }
        }
        if (signal?.aborted) break;
        this.clear();
        await new Promise((r) => requestAnimationFrame(r));
      }
    } finally {
      signal?.removeEventListener("abort", clearOnAbort);
      /* 中止回调已经在超时当下清过一次。旧 compileAsync 日后才结束时不能
         再清，否则可能把玩家在揭幕后释放的真实技能一起收掉。 */
      if (!signal?.aborted) this.clear();
      renderer?.setRenderTarget?.(previousTarget);
    }
  }

  dispose() {
    for (const a of this.abilities.values()) a.dispose();
    this.abilities.clear();
  }
}

export { Phase as ForgePhase, ForgeAbility };
