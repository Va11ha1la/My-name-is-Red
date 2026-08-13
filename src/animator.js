import * as THREE from "three";

/**
 * 动画层。两条互不干扰的轨道：
 *
 *  - locomotion：idle / walk / run 三条 clip 常驻播放，权重按速度连续分配，
 *    和总为 1。速度混合而不是硬切，是走跑过渡不跳变的前提。
 *  - oneShot：攻击 / 受击这类一次性动作，淡入盖住 locomotion，播完淡回。
 *
 * 骨骼叠加（二次夸张）不在这里做 —— 它必须发生在 mixer.update 之后，
 * 否则会被下一帧的采样覆盖，所以放在 Character.update 末尾。
 */

const LOCOMOTION = ["idle", "walk", "run"];

export class Animator {
  constructor(root, clips) {
    this.mixer = new THREE.AnimationMixer(root);
    this.actions = new Map();
    this.clipNames = [];

    for (const clip of clips) this.addClip(clip.name, clip);

    // locomotion 三条常驻。缺失的档位在 blend 时会被跳过，
    // 所以只有 idle 一条时也能正常工作（阶段 1 就是这个状态）。
    this.locomotion = new Map();
    for (const name of LOCOMOTION) {
      const action = this.actions.get(name);
      if (!action) continue;
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.enabled = true;
      action.setEffectiveWeight(name === "idle" ? 1 : 0);
      action.play();
      this.locomotion.set(name, action);
    }

    this.oneShot = null;
    this.oneShotName = "";
    this.locomotionScale = 0;
    this.forced = "";
  }

  /**
   * 强制单条循环播放，用于逐条浏览动作。
   *
   * 不能走 play() —— play() 对 locomotion clip 直接 return false，
   * 所以 idle/walk/run 三个键会毫无反应，看起来像"打不断"。
   * 这条轨道无视速度混合，任何时候按下都立刻切过去。
   */
  force(name) {
    const action = this.actions.get(name);
    if (!action) return false;

    if (this.oneShot && this.oneShot !== action) this.oneShot.fadeOut(0.08);
    this.oneShot = null;
    this.oneShotName = "";

    if (this.forced && this.forced !== name) {
      const previous = this.actions.get(this.forced);
      if (previous && !this.locomotion.has(this.forced)) previous.stop();
    }

    this.forced = name;
    action.reset();
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;
    action.timeScale = 1;
    action.enabled = true;
    action.setEffectiveWeight(1);
    action.play();
    return true;
  }

  /** 退出强制预览，交还速度混合 */
  clearForce() {
    if (!this.forced) return;
    const action = this.actions.get(this.forced);
    if (action && !this.locomotion.has(this.forced)) action.stop();
    this.forced = "";
  }

  addClip(name, clip) {
    if (this.actions.has(name)) return;
    const action = this.mixer.clipAction(clip);
    this.actions.set(name, action);
    this.clipNames.push(name);
  }

  has(name) {
    return this.actions.has(name);
  }

  /**
   * speed01: 0 = 静止，0.5 = 行走上限，1 = 疾跑上限。
   * 只在相邻两档之间插值，避免 idle 和 run 同时有权重导致的抖动。
   */
  setLocomotion(speed01) {
    this.locomotionScale = speed01;
    const weights = { idle: 0, walk: 0, run: 0 };
    if (speed01 <= 0.5) {
      const t = speed01 / 0.5;
      weights.idle = 1 - t;
      weights.walk = t;
    } else {
      const t = (speed01 - 0.5) / 0.5;
      weights.walk = 1 - t;
      weights.run = t;
    }

    // 缺档位时把权重让给存在的邻档，保证总和仍是 1
    let total = 0;
    for (const name of LOCOMOTION) if (this.locomotion.has(name)) total += weights[name];
    const norm = total > 1e-4 ? 1 / total : 0;

    for (const [name, action] of this.locomotion) {
      const w = weights[name] * norm;
      action.setEffectiveWeight(this.oneShot ? w * (1 - this.oneShotWeight) : w);
    }
  }

  get oneShotWeight() {
    return this.oneShot ? this.oneShot.getEffectiveWeight() : 0;
  }

  /** 播一次性动作。已在播同一条时不打断（连点不会卡在第一帧）。 */
  play(name, { fade = 0.12, timeScale = 1 } = {}) {
    const action = this.actions.get(name);
    if (!action || this.locomotion.has(name)) return false;
    if (this.oneShotName === name && this.oneShot && this.oneShot.isRunning()) return false;

    if (this.oneShot) this.oneShot.fadeOut(fade);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.timeScale = timeScale;
    action.setEffectiveWeight(1);
    action.fadeIn(fade).play();

    this.oneShot = action;
    this.oneShotName = name;
    this._fade = fade;
    return true;
  }

  update(dt) {
    // 强制预览：只有被选中的那条有权重，其余全部让位
    if (this.forced) {
      for (const [name, action] of this.actions) {
        action.setEffectiveWeight(name === this.forced ? 1 : 0);
      }
      this.mixer.update(dt);
      return;
    }

    // 一次性动作播完后交还 locomotion
    if (this.oneShot) {
      const clip = this.oneShot.getClip();
      const remaining = clip.duration - this.oneShot.time;
      if (!this.oneShot.isRunning() || remaining <= this._fade) {
        this.oneShot.fadeOut(this._fade);
        this.oneShot = null;
        this.oneShotName = "";
      }
    }
    this.setLocomotion(this.locomotionScale);
    this.mixer.update(dt);
  }

  /**
   * 当前一次性动作的播放进度。
   * Tripo 预设带很长的起手和收势（slash 6.6s / hurt 13.9s），要当战斗动作
   * 用必须裁剪。裁剪点得肉眼定，所以把 time/duration 暴露给调试面板读。
   * 定好区间后用 THREE.AnimationUtils.subclip 在 addClip 前切。
   */
  oneShotInfo() {
    if (!this.oneShot) return null;
    return {
      name: this.oneShotName,
      time: this.oneShot.time,
      duration: this.oneShot.getClip().duration,
    };
  }

  /** 调试面板用：当前所有非零权重 */
  weights() {
    const out = [];
    for (const [name, action] of this.actions) {
      const w = action.getEffectiveWeight();
      if (action.isRunning() && w > 0.001) out.push([name, w]);
    }
    return out.sort((a, b) => b[1] - a[1]);
  }
}
