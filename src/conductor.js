/**
 * 节拍时钟。**整个游戏里唯一有权回答"现在是第几拍"的东西。**
 *
 * ── 一条硬规矩：时钟是音乐，不是帧 ──
 * 所有拍点查询最终都归结到 `AudioContext.currentTime`，**绝不**用
 * `clock.getDelta()` 累加。理由不是洁癖：
 *   · 累加会攒浮点误差。60fps 下每帧误差 1e-7 秒看着无所谓，
 *     一首 3 分钟的曲子 10800 帧之后是毫秒级 —— 而音游判定窗口本身
 *     只有几十毫秒，误差吃掉一半窗口，玩家会觉得"后半段越来越难"
 *   · 掉帧时 dt 被夹在 0.05 上限（见 main.js 的 frame()），累加会**变慢**，
 *     而音乐不会。两条时间线一旦分叉就再也合不回来
 *   · 顿帧（show.stop）把 dt 归零 —— 那是打击感工具，音乐凭什么停
 * 所以：`songTime` 是算出来的，不是攒出来的。这一条不能松。
 *
 * ── 玩家听到的和引擎播的差一段 ──
 * `ctx.currentTime` 是**送进音频图**的时刻，不是喇叭响的时刻。中间隔着
 * 缓冲和设备延迟（`baseLatency` + `outputLatency`，实测在 Windows 上
 * 加起来能到 40~180ms）。判定必须按玩家**听到**的对齐，否则所有人都会
 * "早按"，而且早的量取决于他的声卡。这就是 #latency 的全部意义。
 * 另外留一个 `offset` 给玩家自己校准（人的听觉-动作延迟因人而异）。
 *
 * ── 没有音乐也必须能跑 ──
 * 这条是这个工程的血泪教训（见 README「不等预热」那一段：一个渲染优化
 * 把 Boss 入场锁住了 110 秒）。音频加载失败、浏览器不给建 AudioContext、
 * 用户没点过页面 —— 任何一条都不该让 Boss 战打不开。
 * 所以没有音频时自动退到 `performance.now()` 的静默时钟：拍点照走，
 * 演出照放，只是没声音。**降级是静默的，不是崩溃的。**
 */

/** 判定窗口（秒，距离拍点的绝对偏差）。三档，宽到窄。 */
export const JUDGE = Object.freeze({
  /* ── 为什么比常规音游宽得多 ──
   * 太鼓/osu 的 PERFECT 窗口在 ±25ms 一带。这个游戏**明确不要难**
   * （用户原话："不要太难，不要类魂，主打爽，主打帅"），而且判定的产物是
   * 一段慢镜头演出，不是分数 —— 让玩家看不到演出的代价远大于让他轻松拿到。
   * 所以 PERFECT 给到 ±90ms：跟着音乐按基本都能中，而乱按仍然中不了。 */
  perfect: 0.09,
  good: 0.18,
  late: 0.28,      // 超过这个就是没接住，走"打不出演出"的分支
});

/** 判定结果。`null` 表示压根没在窗口内按（不是"按坏了"，是"没按"）。 */
export function judge(deltaSeconds) {
  const d = Math.abs(deltaSeconds);
  if (d <= JUDGE.perfect) return "perfect";
  if (d <= JUDGE.good) return "good";
  if (d <= JUDGE.late) return "late";
  return null;
}

export class Conductor {
  /**
   * @param audioContext  SfxDirector 已经建好的那个。**共用一个** ——
   *                      浏览器对同页多个 AudioContext 的时钟不保证同步，
   *                      两个时钟的音游是没法判定的。
   */
  constructor(audioContext = null) {
    this.ctx = audioContext;
    this.bpm = 120;
    this.beatsPerBar = 4;
    /* 曲子第一拍在音频文件里的位置（秒）。几乎所有成品音乐都有一小段
       前奏/静音，不减掉的话整首歌的拍点会整体偏移。 */
    this.firstBeatOffset = 0;
    /** 玩家自校准（秒）。正 = 判定认为玩家听到得更晚，即容许他更晚按。 */
    this.offset = 0;

    this.playing = false;
    this.source = null;      // AudioBufferSourceNode
    this.buffer = null;
    this.gain = null;
    this.duration = 0;

    /* 曲子开始播放的那个 ctx 时刻。所有换算的原点。 */
    this._startedAt = 0;
    /* 静默降级用的原点（performance.now() 的毫秒值）。 */
    this._silentStartedMs = 0;
    this.silent = false;

    /* 上一帧的拍号，用来发"跨过了一个拍点"的边沿事件。
       **必须存整数而不是小数** —— 存小数的话掉帧跨过两拍时只会报一次。 */
    this._lastBeat = -1;
  }

  get secondsPerBeat() {
    return 60 / this.bpm;
  }

  get secondsPerBar() {
    return (60 / this.bpm) * this.beatsPerBar;
  }

  /**
   * 装一首曲子。**不播**，只是把参数和 buffer 准备好。
   *
   * @param buffer   已解码的 AudioBuffer；传 null = 静默模式（拍点照走，没声音）
   * @param spec     { bpm, beatsPerBar, firstBeatOffset }
   */
  load(buffer, { bpm = 120, beatsPerBar = 4, firstBeatOffset = 0 } = {}) {
    this.stop();
    this.buffer = buffer;
    this.bpm = bpm;
    this.beatsPerBar = beatsPerBar;
    this.firstBeatOffset = firstBeatOffset;
    this.duration = buffer?.duration ?? 0;
    return this;
  }

  /**
   * 起播。
   *
   * @param when  延后多少秒起播。**默认 0.12 而不是 0** —— 立刻起播会撞上
   *              Web Audio 的调度边界：`start(currentTime)` 时常被下一个
   *              渲染量子吃掉一小段，表现是"第一拍听起来晚了一点点"，
   *              而后面所有拍都是准的，最难查。给一点提前量，起播落在
   *              一个干净的边界上。
   */
  start(when = 0.12) {
    if (this.playing) return this;
    const ctx = this.ctx;

    /* ── 静默降级 ──
     * 没有 ctx、ctx 被浏览器挂起（用户还没点过页面）、或者压根没 buffer：
     * 全部退到 performance.now() 的时钟。拍点、判定、演出**一切照常**，
     * 只是没有声音。见文件头「没有音乐也必须能跑」。 */
    if (!ctx || ctx.state === "closed" || !this.buffer) {
      this.silent = true;
      this.playing = true;
      this._silentStartedMs = performance.now() + when * 1000;
      this._lastBeat = -1;
      return this;
    }

    this.silent = false;
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    const gain = ctx.createGain();
    gain.gain.value = 0.55;      // 音乐要压在音效下面，不然打击感全被盖住
    source.connect(gain).connect(ctx.destination);

    const at = ctx.currentTime + when;
    source.start(at);
    this.source = source;
    this.gain = gain;
    this._startedAt = at;
    this.playing = true;
    this._lastBeat = -1;
    /* 曲子自己放完（不是被 stop 掉的）也要落回停止态，
       否则 songTime 会一路涨到曲子长度之外，拍号继续增长而实际没声音了。 */
    source.onended = () => { if (this.source === source) this.playing = false; };
    return this;
  }

  stop() {
    if (this.source) {
      try { this.source.onended = null; this.source.stop(); } catch { /* 已经停了 */ }
    }
    this.source = null;
    this.gain = null;
    this.playing = false;
    this.silent = false;
    this._lastBeat = -1;
  }

  /**
   * 外部时钟同步：BGM 不是由 Conductor 播的（beatloop.js 用调度器直接
   * 放采样），但节拍查询要落在**同一把尺子**上。把 BGM 的起播时刻交给
   * Conductor，它就从这一刻起数拍 —— 不再自己建 source、不碰音频，
   * 只做节拍查询（beat / beatError / consumeBeats 全部照常可用）。
   *
   * @param startedAtCtxTime  BGM 起播的 ctx.currentTime 值；
   *                          传 null = 静默时钟（performance.now 原点），
   *                          和 start() 的静默降级是同一条路。
   */
  syncExternal(startedAtCtxTime = null) {
    this.stop();
    this.buffer = null;
    this.duration = 0;
    if (startedAtCtxTime == null || !this.ctx || this.ctx.state === "closed") {
      this.silent = true;
      this.playing = true;
      this._silentStartedMs = performance.now() + 0.12 * 1000;
      this._lastBeat = -1;
      return this;
    }
    this.silent = false;
    this._startedAt = startedAtCtxTime;
    this.playing = true;
    this._lastBeat = -1;
    return this;
  }

  /**
   * 输出延迟：从 `ctx.currentTime` 到**玩家真的听见**之间隔了多久。
   *
   * `outputLatency` 是设备真实延迟，但不是所有浏览器都实现（Firefox 有，
   * Safari 没有）。缺了就退到 `baseLatency`（只含渲染量子，偏小但总比 0 好）。
   * 两个都没有就当 0 —— 那时判定会偏严一点，但不会错到离谱。
   */
  get latency() {
    const ctx = this.ctx;
    if (!ctx || this.silent) return 0;
    return (ctx.outputLatency ?? 0) || (ctx.baseLatency ?? 0);
  }

  /**
   * **玩家听到的那一刻**，曲内第几秒。整套判定的基准。
   *
   * 没在播时返回 0。播放中的公式：
   *   已播时长 − 输出延迟 − 第一拍偏移 + 玩家自校准
   */
  get songTime() {
    if (!this.playing) return 0;
    const elapsed = this.silent
      ? (performance.now() - this._silentStartedMs) / 1000
      : this.ctx.currentTime - this._startedAt;
    if (elapsed < 0) return 0;    // 还没到起播时刻
    return elapsed - this.latency - this.firstBeatOffset + this.offset;
  }

  /** 现在是第几拍（小数）。第一拍是 0。负数 = 还在前奏里。 */
  get beat() {
    return this.songTime / this.secondsPerBeat;
  }

  /** 当前拍号（整数，向下取整）。 */
  get beatIndex() {
    return Math.floor(this.beat);
  }

  /** 当前小节号（整数，从 0 起）。 */
  get bar() {
    return Math.floor(this.beat / this.beatsPerBar);
  }

  /** 在这一拍里的位置 0~1。做"跟着拍子呼吸"的视觉时直接用它。 */
  get beatPhase() {
    const b = this.beat;
    return b - Math.floor(b);
  }

  /** 第 n 拍对应曲内第几秒。 */
  timeOfBeat(n) {
    return n * this.secondsPerBeat;
  }

  /**
   * 距离第 n 拍还有多久（秒）。**正 = 还没到，负 = 已经过了。**
   *
   * 这是整个 Boss 战时间轴的核心查询：起手动作要播多快，才能让挥出的
   * 那一帧正好落在第 n 拍上 —— 答案就是这个函数除以动作时长。
   */
  timeToBeat(n) {
    return this.timeOfBeat(n) - this.songTime;
  }

  /** 距离下一个整拍还有多久。给"踩点触发"用。 */
  get timeToNextBeat() {
    return (1 - this.beatPhase) * this.secondsPerBeat;
  }

  /**
   * 离**最近**的整拍差多少秒。正 = 拍点已过（按晚了），负 = 还没到（按早了）。
   *
   * 判定就是 `judge(conductor.beatError)` —— 玩家按下的那一刻问一次。
   * 注意最近的拍可能在前面也可能在后面，所以要比较两侧。
   */
  get beatError() {
    const phase = this.beatPhase;
    const spb = this.secondsPerBeat;
    // phase 0.9 意味着离下一拍只差 0.1 拍，误差应该记成 −0.1×spb（按早了）
    return phase <= 0.5 ? phase * spb : (phase - 1) * spb;
  }

  /**
   * 跨拍边沿。每帧调一次，返回**这一帧新跨过的拍号数组**（通常 0 或 1 个）。
   *
   * 为什么返回数组而不是布尔：掉帧时一帧可能跨过好几拍（软件光栅下实测
   * 一帧 0.5 秒 = 120BPM 下整整一拍）。返回布尔的话谱面会漏派发，
   * 而漏掉的正好是"卡的时候"—— 那时玩家最需要看到东西还在按拍走。
   */
  consumeBeats() {
    if (!this.playing) return [];
    const now = this.beatIndex;
    if (now < 0) return [];
    if (this._lastBeat < 0) {
      this._lastBeat = now;
      return [now];
    }
    if (now <= this._lastBeat) return [];
    const out = [];
    for (let b = this._lastBeat + 1; b <= now; b += 1) out.push(b);
    this._lastBeat = now;
    return out;
  }

  /** 调试面板用的一行摘要。 */
  get label() {
    if (!this.playing) return "停";
    const b = this.beat;
    if (b < 0) return `前奏 ${b.toFixed(1)}`;
    const beatInBar = Math.floor(b) % this.beatsPerBar;
    return `${this.bar + 1}小节 ${beatInBar + 1}拍${this.silent ? " (静默)" : ""}`;
  }
}
