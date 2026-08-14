import { judge } from "./conductor.js";

/**
 * 演奏/出招层的节拍倍率。
 *
 * ── 为什么从 2 回到 1（2026-08-15 用户："节奏条频率除以 2"）──
 * 之前是一条 2x 的“伪节拍”：音乐仍在 280 BPM 八分网格上，但指引条和动作
 * 判定按两倍速推进，命点每约 107ms 一次。改回 1 之后命点与音乐同频，
 * 每约 214ms 一次 —— 技能的可踩点频率正好减半，一个声音格对应一次命点。
 *
 * 音频调度和这里无关：按键音本来就每约 214ms 最多触发一次，改倍率不会
 * 把按键音加速或减速。
 */
export const RHYTHM_RATE = 1;
export const RHYTHM_STEP = 1;

export function rhythmTiming(conductor) {
  if (!conductor?.playing || !Number.isFinite(conductor.beat)) {
    return { grade: null, error: Infinity, targetBeat: null, targetTime: null };
  }
  const performanceBeat = conductor.beat * RHYTHM_RATE;
  const targetPerformanceBeat = Math.round(performanceBeat / RHYTHM_STEP) * RHYTHM_STEP;
  const targetBeat = targetPerformanceBeat / RHYTHM_RATE;
  const targetTime = conductor.timeOfBeat(targetBeat);
  const error = conductor.songTime - targetTime; // 正 = 晚，负 = 早
  const grade = judge(error);
  return {
    grade: grade === "late" ? null : grade,
    error,
    targetBeat,
    targetTime,
  };
}

/**
 * 宽松的爽感型节律链。
 *
 * - PERFECT / GOOD 只给加成；不踩点仍是原本的 1.0 倍战斗。
 * - 断连只清连数并削一点同步，不扣血、不扣朱红、不封招式。
 * - 同步等级提供很小的常驻伤害增幅和更明显的朱红收益，鼓励玩家看节拍，
 *   但不会把不玩音游的玩家挡在战斗外。
 */
export class RhythmChain {
  constructor() {
    this.combo = 0;
    this.best = 0;
    this.levelBest = 0;
    this.sync = 0;
    this.lastGrade = null;
    this.lastError = 0;
    this.hold = 0;
    this.serial = 0;
  }

  measure(conductor) {
    return rhythmTiming(conductor);
  }

  commit(grade, { error = 0, defense = false } = {}) {
    const clean = grade === "perfect" || grade === "good" ? grade : null;
    this.lastGrade = clean;
    this.lastError = Number.isFinite(error) ? error : 0;
    this.serial += 1;

    if (clean === "perfect") {
      this.combo += 1;
      this.sync = Math.min(100, this.sync + (defense ? 15 : 12) + Math.min(4, Math.floor(this.combo / 4)));
      this.hold = 2.4;
    } else if (clean === "good") {
      this.combo += 1;
      this.sync = Math.min(100, this.sync + (defense ? 10 : 7));
      this.hold = 1.8;
    } else {
      this.combo = 0;
      this.sync = Math.max(0, this.sync - 6);
      this.hold = 0.45;
    }
    this.best = Math.max(this.best, this.combo);
    this.levelBest = Math.max(this.levelBest, this.combo);
    return this.snapshot();
  }

  update(dt, active = true) {
    if (!(dt > 0)) return;
    this.hold = Math.max(0, this.hold - dt);
    if (active && this.hold <= 0 && this.sync > 0) {
      this.sync = Math.max(0, this.sync - dt * (this.combo > 0 ? 1.35 : 2.5));
      if (this.sync <= 0.01) {
        this.sync = 0;
        this.combo = 0;
      }
    }
  }

  /** 换场保留“这一趟”的熟练感，但不把上一场连数直接带进下一场。 */
  soften() {
    this.combo = 0;
    this.levelBest = 0;
    this.sync *= 0.6;
    this.lastGrade = null;
    this.hold = 0.8;
  }

  reset() {
    this.combo = 0;
    this.best = 0;
    this.levelBest = 0;
    this.sync = 0;
    this.lastGrade = null;
    this.lastError = 0;
    this.hold = 0;
    this.serial += 1;
  }

  get tier() {
    if (this.sync >= 85) return 3;
    if (this.sync >= 60) return 2;
    if (this.sync >= 30) return 1;
    return 0;
  }

  get rankLabel() {
    return ["未入律", "合拍", "朱律", "满振"][this.tier];
  }

  get passiveDamageMultiplier() {
    return [1, 1.03, 1.06, 1.1][this.tier];
  }

  get displayDamageMultiplier() {
    return this.hold > 0 && this.lastGrade
      ? this.damageMultiplier(this.lastGrade)
      : this.passiveDamageMultiplier;
  }

  damageMultiplier(grade = this.lastGrade) {
    const timing = grade === "perfect" ? 1.2 : grade === "good" ? 1.1 : 1;
    return timing * this.passiveDamageMultiplier;
  }

  rewardMultiplier(grade = this.lastGrade) {
    const syncBonus = [0, 0.1, 0.2, 0.3][this.tier];
    const timingBonus = grade === "perfect" ? 0.2 : grade === "good" ? 0.1 : 0;
    return 1 + syncBonus + timingBonus;
  }

  snapshot(active = true) {
    return {
      combo: this.combo,
      best: this.best,
      sync: this.sync,
      tier: this.tier,
      rank: this.rankLabel,
      multiplier: this.displayDamageMultiplier,
      lastGrade: this.lastGrade,
      active,
      serial: this.serial,
    };
  }
}
