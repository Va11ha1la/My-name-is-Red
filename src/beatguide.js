import { RHYTHM_RATE, RHYTHM_STEP } from "./rhythmchain.js";

/**
 * 节奏指引条。屏幕底部一条轨道，标记从两侧滑向中央圆环 ——
 * **标记压到环上那一刻按下，就是踩点命中**。
 *
 * ── 为什么不用 CSS 动画 ──
 * CSS animation 走的是文档时间轴，而判定走 AudioContext 时钟。两条时间线
 * 会漂（尤其掉帧和切后台之后），漂开的表现是"看着明明压在环上，判定却说没中"——
 * 那比没有指引条更糟。所以标记位置每帧从 `conductor.beat` 算出来，
 * 和判定读的是同一把尺子，结构上不可能对不上。
 *
 * ── 视觉与音频同频（RHYTHM_RATE = 1）──
 * Conductor 是 280 BPM（214ms 一格），MikuTap 的伴奏和按键采样也是这个
 * 频率。这里把视觉 beat 乘 RHYTHM_RATE 后在每个视觉步放一个标记：
 * 倍率为 1 时标记每约 214ms 到一次中央，动作命点同样是约 214ms
 * —— 一格声音对应一次命点（2026-08-15 用户要求把可触发频率减半）。
 * rhythmchain.js 使用同一倍率，所以视觉命中与出招判定不会漂开。
 *
 * ── 环的大小是**照判定窗画的**，不是随手定的 ──
 * 判定窗 ±90ms，跑道长 LEAD_STEPS 个视觉步（约 429ms）。所以窗口占半程的
 * 90/429 ≈ 21% —— 环的半径就取半程的 21%。玩家看到"压进环里"
 * 和系统判"命中"是同一件事，不需要靠猜。
 */

/** 跑道长度（视觉步）。提前量固定约 429ms —— 步长随 RHYTHM_RATE 变化
 *  （倍率 2 时一步 107ms 要 4 步，倍率 1 时一步 214ms 只要 2 步），
 *  写成除法而不是常数 4，改倍率时提前量不会跟着翻倍。 */
const LEAD_STEPS = Math.max(1, Math.round(4 / RHYTHM_RATE));
/** 每几个“伪节拍”放一个标记；与出招判定共用同一常量。 */
const STEP_EVERY = RHYTHM_STEP;
/** 判定窗（秒）。和 conductor.js 的 JUDGE.perfect 同源，改那边要改这里。 */
const PERFECT_WINDOW = 0.09;

export class BeatGuide {
  /**
   * @param root  #beat-guide，样式见 style.css
   */
  constructor(root) {
    this.root = root;
    this.track = root?.querySelector("#beat-track") ?? null;
    this.ring = root?.querySelector("#beat-ring") ?? null;
    /* 标记池。每个"步"要左右各一个，所以按 pair 存。
       池化而不是每帧建 DOM：一秒 60 帧建删十几个节点，
       12 个敌人同屏时那点开销就变成掉帧了（和 hud.js 只在变化时写
       innerHTML 是同一条规矩）。 */
    this.pairs = [];
    this.visible = false;
    this._flash = 0;
  }

  /** 环的半径占半程的比例 —— 判定窗的可视化，见文件头。 */
  static ringRatio(secondsPerStep) {
    return PERFECT_WINDOW / (secondsPerStep * LEAD_STEPS);
  }

  show(on) {
    if (on === this.visible) return;
    this.visible = on;
    this.root?.classList.toggle("on", on);
  }

  /** 踩中了。PERFECT 用金色双脉冲，GOOD 保留较轻的纸白确认。 */
  hit(grade = "perfect") {
    this._flash = 1;
    if (!this.ring) return;
    /* 重启动画：先摘类、强制回流、再挂回去。不这么做的话连续两拍命中
       只会闪第一下（类名没变，浏览器不重放动画）。 */
    this.ring.classList.remove("hit", "perfect", "good");
    void this.ring.offsetWidth;
    this.ring.classList.add("hit", grade === "good" ? "good" : "perfect");
  }

  /**
   * 每帧调一次。
   * @param conductor  节拍时钟（bpm 280 = 八分步）
   * @param on         这一帧该不该显示（骑车 / 入场演出 / 败北时收起来）
   */
  update(conductor, on) {
    this.show(on && Boolean(conductor?.playing));
    if (!this.visible || !this.track) return;

    const beat = conductor.beat * RHYTHM_RATE; // 演奏节拍（倍率 1 = 与音乐同频）
    if (!Number.isFinite(beat)) return;

    /* 半程像素宽度。用 clientWidth 而不是写死：轨道宽度是 CSS 里按视口
       算的，窗口一改就变。 */
    const half = this.track.clientWidth * 0.5;
    if (half <= 0) return;

    /* 下一个"标记步"。标记只放在 STEP_EVERY 的整数倍上，
       所以要把当前位置向上取到最近的倍数。 */
    const first = Math.ceil(beat / STEP_EVERY) * STEP_EVERY;
    const count = Math.floor(LEAD_STEPS / STEP_EVERY) + 1;

    for (let i = 0; i < count; i += 1) {
      const step = first + i * STEP_EVERY;
      const away = step - beat;           // 还差几步到环上
      const pair = this.#pair(i);
      if (away < 0 || away > LEAD_STEPS) {
        pair.left.style.opacity = "0";
        pair.right.style.opacity = "0";
        continue;
      }
      const t = away / LEAD_STEPS;        // 1 = 刚出发（边缘），0 = 压在环上
      const offset = t * half;
      /* 越近越实。淡入是必须的：标记在边缘"啪"地出现会一直抢注意力，
         而这条是**辅助**，不该比战斗本身显眼。 */
      const alpha = (1 - t) * 0.9 + 0.1;
      /* 强拍（每 4 个八分步，和鼓组 [0,1,2,1] 的循环对齐）画粗一点。
         没有强弱的话四个标记长得一样，玩家读不出小节。 */
      const strong = step % (4 * RHYTHM_RATE) === 0;
      pair.left.style.transform = `translateX(${(-offset).toFixed(1)}px)`;
      pair.right.style.transform = `translateX(${offset.toFixed(1)}px)`;
      pair.left.style.opacity = String(alpha.toFixed(3));
      pair.right.style.opacity = String(alpha.toFixed(3));
      pair.left.classList.toggle("strong", strong);
      pair.right.classList.toggle("strong", strong);
    }
    // 池子里多出来的（窗口变窄时）全部收起来
    for (let i = count; i < this.pairs.length; i += 1) {
      this.pairs[i].left.style.opacity = "0";
      this.pairs[i].right.style.opacity = "0";
    }

    if (this.ring) {
      /* 环的直径 = 判定窗在跑道上占的宽度（见文件头）。**每帧按当前
         轨道宽度算**，不写死 px：窗口一改跑道就变宽，写死的话
         "压进环里"和"判命中"就对不上了 —— 那正是这条 UI 最不能出的错。
         直径 = 2 × ratio × half（左右各一个窗口的余量）。 */
      const spb = conductor.secondsPerBeat / RHYTHM_RATE;
      if (spb > 0) {
        /* 直径 = 判定窗在跑道上占的宽度。不要再乘 2：
           半程已经是 half，ratio 是「窗口占半程的比例」，
           所以窗口宽度就是 ratio * half。 */
        const diameter = BeatGuide.ringRatio(spb) * half;
        this.ring.style.width = `${diameter.toFixed(1)}px`;
        this.ring.style.height = `${diameter.toFixed(1)}px`;
        this.ring.style.margin = `${(-diameter / 2).toFixed(1)}px 0 0 ${(-diameter / 2).toFixed(1)}px`;
      }
      /* 跟着拍子轻微呼吸：拍点上最大，随相位衰减。
         这是唯一"跟着音乐动"的东西 —— 用户明确不要镜头缩放，
         所以节奏感只由这条指引条承担。 */
      const phase = beat - Math.floor(beat);
      const pulse = 1 + Math.max(0, 1 - phase * 4) * 0.12;
      this.ring.style.setProperty("--pulse", pulse.toFixed(3));
    }
  }

  #pair(i) {
    if (this.pairs[i]) return this.pairs[i];
    const left = document.createElement("i");
    const right = document.createElement("i");
    left.className = "beat-mark";
    right.className = "beat-mark";
    left.style.opacity = "0";
    right.style.opacity = "0";
    this.track.appendChild(left);
    this.track.appendChild(right);
    const pair = { left, right };
    this.pairs[i] = pair;
    return pair;
  }
}
