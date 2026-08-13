/**
 * 韧性（poise）。玩家和敌人共用同一套模型。
 *
 * ── 解决的问题 ──
 * 之前敌人只要在起手或追击时挨到**任何**一下就必然进硬直。结果是
 * 「先手即胜」：玩家轻击连段的间隔比敌人起手还短，站着按 J 就能把一个敌人
 * 锁死到死，敌人永远挥不出第二刀。那不是难度低，是战斗根本没有来回。
 *
 * ── 模型 ──
 * 韧性是**第二条血**：伤害照常吃，但只有把这条打空才会进硬直。
 *
 *   1. 每次受击扣 poise，扣的量由招式重量（COMBAT 表的 shake）推出来。
 *      不给招式表新加字段 —— shake 早就编码了「这一招多重」，
 *      再写一个 poiseDamage 只会出现两份互相漂移的真相。
 *   2. 打空 → 进硬直 + 韧性立刻回满。所以硬直是「攒够了才给」的奖励，
 *      不是每一下都给。
 *   3. 没被打时静默 REGEN 秒后开始回复。回复要有延迟，否则连段中途的
 *      那点空隙就能把进度冲掉，永远攒不满。
 *
 * ── 为什么玩家韧性更高 ──
 * 玩家一次挨打的代价比敌人大得多：被打断的是一整套连段，而且镜头会晃。
 * 敌人是一群，玩家只有一个 —— 同样的韧性值下，玩家会被围殴到抬不起手。
 * 具体倍率见 main.js 和 enemy.js 里的 max 取值。
 *
 * 纯数据类，不碰 three.js 也不碰 DOM —— scripts/verify-poise.mjs 直接拿它跑。
 */

/** 静默多久后开始回复（秒）。短于一套连段的间隔，否则永远攒不满 */
const REGEN_DELAY = 1.1;
/** 回满需要几秒 */
const REGEN_TIME = 2.4;

/**
 * 招式重量 → 韧性伤害。
 *
 * 从 COMBAT 表已有的 shake 推导，**不新增字段**（和 hitSpecFor 同一条规矩）。
 * 标定点：
 *   shake 0.25（轻击）  → 8    满韧性 34 的敌人要 5 下才打断
 *   shake 0.5（重击）   → 14   3 下
 *   shake 1.0（爆发）   → 25   2 下
 * 多段招式按段数开方分摊，否则四连刺（4 段）会白拿四倍韧性伤害 ——
 * 和 hitSpecFor 分摊实际伤害是同一个理由。
 */
export function poiseDamageFor(move) {
  const shake = move?.shake ?? 0.3;
  const count = Math.max(1, (move?.hit ?? []).length);
  return (3 + shake * 22) / Math.sqrt(count);
}

export class Poise {
  /**
   * @param max 满韧性。0 或负数 = 关闭韧性（每一下都打断），保留给测试用
   */
  constructor(max) {
    this.max = max;
    this.value = max;
    this.quiet = 0;   // 距上次受击过了多久
  }

  /** 换一档满值（章节加成、场地加成）。当前值按比例跟着走，不会凭空回满或清零 */
  setMax(max) {
    const ratio = this.max > 0 ? this.value / this.max : 1;
    this.max = max;
    this.value = max * ratio;
    return this;
  }

  reset() {
    this.value = this.max;
    this.quiet = 0;
    return this;
  }

  /** 0~1，给 HUD 和调试面板用 */
  get ratio() {
    return this.max > 0 ? Math.max(0, Math.min(1, this.value / this.max)) : 0;
  }

  /** 已经被打空、正在硬直窗口里（外部状态机负责真正的硬直计时） */
  get broken() {
    return this.max > 0 && this.value <= 0;
  }

  /**
   * 吃一下韧性伤害。返回 true 表示**这一下把韧性打空了** —— 调用方据此进硬直。
   *
   * 打空之后立刻回满：硬直本身就是代价，不该再叠一段「刚起身又被秒破」。
   */
  hit(amount) {
    this.quiet = 0;
    if (this.max <= 0) return true;       // 关闭韧性 = 每下都打断
    this.value -= Math.max(0, amount);
    if (this.value <= 0) {
      this.value = this.max;
      return true;
    }
    return false;
  }

  /** 每帧推进。静默够久才开始回复 */
  update(dt) {
    if (this.max <= 0 || this.value >= this.max) return this;
    this.quiet += dt;
    if (this.quiet < REGEN_DELAY) return this;
    this.value = Math.min(this.max, this.value + (this.max / REGEN_TIME) * dt);
    return this;
  }

  static get tuning() {
    return { REGEN_DELAY, REGEN_TIME };
  }
}
