import * as THREE from "three";
import { CinemaCamera } from "./cinema.js";

/**
 * 演出导演：Boss 战的**贴脸慢镜头分镜**。
 *
 * ── 要做的那件事 ──
 * Boss 急冲过来、攻击落下、玩家贴着攻击躲过去 —— 这一下**如果玩家踩准了**，
 * 时间慢下来、镜头切到贴脸机位、擦身而过；**没踩准就什么都不发生**，
 * 攻击原速打过去。演出是奖励，不是过场。
 *
 * ── 和顿帧（show.stop）是两回事，不能复用 ──
 * 顿帧把 `dt` 归零，画面**冻住**。慢镜头要的是画面**继续走，只是变慢** ——
 * 冻住的是打击感（0.05 秒的"卡肉"），变慢的是分镜（0.6 秒的"看清楚"）。
 * 两者的实现和时长差一个量级，混在一起会让慢镜头看起来像卡顿。
 * 所以这里出的是 `timeScale`（0.12~1），main.js 把它乘进 dt。
 *
 * ── 镜头调度不在这里，在 cinema.js ──
 * 这个文件管**什么时候拍**，cinema.js 管**怎么拍**。分开是因为镜头语言
 * 需要反复调，而每次调都要重打一遍 Boss 的话就永远调不好 ——
 * 拆出去之后可以 `?cinema=brush` 直接预览，一秒一次迭代。
 *
 * 镜头必须能夺权：FollowCamera 的三个模式都是"每帧朝目标阻尼"，而分镜
 * 要的是"这一秒镜头就在这个位置"。在 FollowCamera 里加第四个模式会让
 * 那个类同时负责"跟着"和"不跟着"。所以演出期间由 CinemaCamera 直接写
 * camera 位姿，跳过 follow.update —— 和 rideoutro.js 同一条规矩。
 *
 * ── 防御窗口怎么开：现在按动作进度，将来按拍点 ──
 * **现在没有音乐**（用户还没给曲子），所以窗口挂在 Boss 自己的起手进度上：
 * `windup` 走到 WINDOW_OPEN~WINDOW_CLOSE 这一段就是可以按的时候。
 * 等 Conductor 接进来，只需要把 `openWindow()` 的调用时机从"起手进度"
 * 换成"离命中拍还有多久"，**这个文件一行都不用改** —— 那正是把窗口
 * 判定和演出分成两层的原因。
 *
 * ── 提示是"预警"不是图标 ──
 * 用户明确要"敌人招式预警的感觉"而不是屏幕上弹按键。所以窗口打开的信号
 * 全部长在 Boss 身上和画面上：起手红光陡然增亮（boss.js 的 WINDUP_DIM）、
 * 画面边缘一圈红、时间**微微**放慢（0.82）。最后一条最有效 ——
 * 玩家不会意识到自己在读时间变化，但手会跟上。
 */

/* ── 防御窗口 ──
 * 开在起手进度的 62%~100%。为什么不是整段起手：起手 1.05 秒（下劈），
 * 从抬手第一帧就能按的话，"读招"这件事就不存在了 —— 看见动就按即可。
 * 后 38%（约 0.4 秒）才是真正的"要来了"，而 0.4 秒略长于人的视觉反应
 * （0.25s），所以能反应过来但不能走神。 */
const WINDOW_OPEN = 0.62;

/** 判定档位。数字是"距离命中的绝对偏差占窗口的比例"。 */
export const GRADE = Object.freeze({
  perfect: "perfect",   // 贴脸慢镜头，全套分镜
  good: "good",         // 短慢镜头，无分镜切换
  miss: "miss",         // 什么都不发生，原速挨打
});

/**
 * 判定档 → 用哪个镜头（cinema.js 的 SHOTS 键）。
 *
 * ── 两档必须**看起来不一样** ──
 * perfect 给整套贴脸分镜（切机位 + 八倍慢放），good 只给一次轻慢放、
 * 镜头留在原地。分不开的话判定分档就没有意义 —— 玩家看不出自己按得好不好。
 *
 * good 用 `null` 而不是某个镜头：它要的正是"什么都没切，只是时间顿了一下"。
 */
/* Boss 交战中的躲避判定不再切换机位。
 *
 * FollowCamera 已经按真实 windup/strike 连续拍摄突进；判定成功后若再播放
 * brush/crash，就会在第一次正常的突刺镜头之后，突兀地补一张“敌我同框”。
 * perfect 仍保留更强的短慢放作为奖励，但 camera 始终由战斗跟随镜头持有。 */
const SHOT_OF = {
  perfect: null,
  good: null,
};

/**
 * **招式**专属分镜。有的招式的看点和别的不在一个空间上，
 * 通用的 brush（对准两人中点）会把它们拍平。
 *
 * 齿轮佝的弹簧咬击已经由 FollowCamera 在真实蓄力/突刺阶段完整拍摄。
 * 判定导演必须显式跳过它；否则同一招会先拍突刺，随后又切到敌我同框，
 * 正是实机里那一下突兀的重复展示。null 的语义是“保留慢放，不再切镜头”。
 *
 * 查不到就退回 SHOT_OF —— 加一个招式不必同时加一个镜头。
 */
const SHOT_BY_MOVE = {
  bite: null,
  charge: null,
  slam: null,
  sweep: null,
};

/**
 * **事件**分镜：不是玩家按出来的，是战斗自己走到那一步就放。
 *
 * ── 和判定分镜的区别 ──
 * SHOT_OF / SHOT_BY_MOVE 都挂在"玩家按对了"上，是**奖励**。
 * 只保留 Boss 入场建立镜头。战斗结束不再自动追加敌我同框/环绕展示；
 * 击杀后直接把控制权交还普通跟随。
 */
export const EVENT_SHOTS = {
  /* 入场：低角仰拍。4.4~5.3 米的东西从下往上看才读得出体量，
     而这正是"放大 Boss 增加压迫感"要兑现的那一眼。 */
  spawn: { shot: "lowAngle", slow: 1.0 },
};

/** good 档的轻慢放（没有镜头，所以倍率写在这）。 */
const SLOW_GOOD = 0.35;
const T_GOOD = 0.42;
const SLOW_PERFECT = 0.18;
const T_PERFECT = 1.15;
/** 窗口打开时的"预感"减速。**极轻** —— 重了会变成明示的 QTE 提示 */
const SLOW_HINT = 0.82;

export class Director {
  /**
   * @param overlay 画面边缘红光的 DOM（main.js 建好传进来）。
   *                用 DOM 不用后处理：NPR 链的最后一道是三色化，
   *                往里插 pass 要改 composer 顺序，而这只是个边框。
   */
  constructor(overlay = null) {
    this.overlay = overlay;

    /* ── 窗口态 ── */
    this.windowOpen = false;
    this.windowMove = null;       // 这一发是什么招式（决定演出形状）
    this.windowLeft = 0;          // 距离命中还有多久（秒，真实时间）
    this.windowSpan = 0.4;        // 这次窗口总共多长，用来算提示强度
    this._consumed = false;       // 这一发已经按过了（一发只能判一次）
    /* ── 这一发接住了没有 ──
     * **必须和演出分开存**：good 档的演出只有 0.42 秒，而挥出可能发生在
     * 演出放完之后（窗口开在起手 62%，挥出还要再等一会儿）。
     * 拿 `playing` 当"躲开了"的判据的话，good 档会出现
     * "演出放完了但还是挨打"—— 玩家看到自己躲开又被打中，最费解的一种 bug。
     * 由挥出那一刻的 consumeDodge() 取走并清零。 */
    this.dodged = false;

    /* ── 演出态 ── */
    this.playing = false;
    this.grade = null;
    this.time = 0;
    this.duration = 0;
    /** 事件演出（入场/击杀）的慢放倍率。见 EVENT_SHOTS。 */
    this.eventSlow = 1;

    /** 镜头调度。**所有相机操作都走它** —— 见文件头的分层说明。 */
    this.cinema = new CinemaCamera();

    /* 统计。调 Boss 战手感时唯一有用的数字：玩家一场里接住了几次。
       接住率太低说明窗口太窄或预警太弱，太高说明可以加密谱面。 */
    this.stats = { perfect: 0, good: 0, miss: 0 };
  }

  /**
   * 开一次防御窗口。
   *
   * @param move    招式键（slam / sweep / charge），决定分镜形状
   * @param leadTime 距离命中还有多久（秒）
   */
  openWindow(move, leadTime) {
    this.windowOpen = true;
    /* move 是**招式对象**（boss.js 的 MOVES 里那条），不是名字 ——
       分镜要按招式挑（见 SHOT_BY_MOVE），而招式对象上带着 key。 */
    this.windowMove = move;
    this.windowLeft = leadTime;
    this.windowSpan = Math.max(0.12, leadTime);
    this._consumed = false;
  }

  /** 关掉窗口（命中了、被打断了、Boss 死了）。 */
  /** 关掉窗口。**不碰 dodged** —— 那个由挥出那一刻的 consumeDodge 取走。 */
  closeWindow() {
    this.windowOpen = false;
    this.windowMove = null;
    this.windowLeft = 0;
    this._consumed = false;
  }

  /**
   * 玩家在**此刻**按了防御/闪避。
   *
   * ── 判定判的是"离命中还有多久"，不是"按得多快" ──
   * 越接近命中那一刻按下，评价越高 —— 这就是"贴着攻击躲过去"的字面意思。
   * 提前老早按下去是躲开了，但不帅，所以只给 good。
   *
   * @returns {null|"perfect"|"good"} null = 窗口没开，这一按不算数
   */
  press() {
    if (!this.windowOpen || this._consumed) return null;
    this._consumed = true;
    /* 剩余时间占窗口的比例。0 = 命中那一刻按的（最帅），1 = 窗口刚开就按了。
       前 45% 给 perfect —— 比听起来宽，因为这个游戏明确"不要太难"，
       而判定的产物是一段演出：让玩家看不到演出的代价远大于让他轻松拿到。 */
    const ratio = this.windowLeft / this.windowSpan;
    const grade = ratio <= 0.45 ? GRADE.perfect : GRADE.good;
    this.stats[grade] += 1;
    this.dodged = true;
    return grade;
  }

  /**
   * 挥出那一刻问一次：**这一发躲开了吗**。取走并清零。
   *
   * 清零很重要 —— 不清的话下一发攻击会继承上一发的"躲开了"，
   * 玩家按对一次之后就永远免疫了。
   */
  consumeDodge() {
    const was = this.dodged;
    this.dodged = false;
    return was;
  }

  /** 窗口过期没人按。记一次 miss，攻击原速打过去。 */
  expire() {
    if (this.windowOpen && !this._consumed) this.stats.miss += 1;
    this.closeWindow();
  }

  /**
   * 起演出。
   *
   * @param grade   press() 的返回值
   * @param camera  当前相机（读它现在的位姿当起点）
   * @param player  玩家位置
   * @param boss    Boss 位置
   */
  begin(grade, camera, player, boss) {
    if (grade === GRADE.miss) return;
    this.playing = true;
    this.grade = grade;
    this.time = 0;

    /* ── 镜头交给 cinema ──
     * 这里只决定「用哪个镜头」，机位怎么摆是 cinema.js 的事。
     *
     * **没有相机也要能起演出**：慢放和统计不依赖镜头，而 Boss 还在加载、
     * 或者单测里根本没有 three.js 场景时 camera 就是 null。
     * 少了这个空判，一次判定就能把整条主循环打断。 */
    /* 招式专属分镜优先，没有才用判定档的通用镜头。
       **只有 perfect 配招式镜头** —— good 那一档要的正是"什么都没切"。 */
    const moveKey = this.windowMove?.key;
    /* Object.hasOwn 不能换成 ??：bite:null 是有意取消第二次切镜，若用 ??，
       null 会被当成“未配置”并退回 brush，敌我同框展示就又回来了。 */
    const key = grade === GRADE.perfect
      ? (Object.hasOwn(SHOT_BY_MOVE, moveKey) ? SHOT_BY_MOVE[moveKey] : SHOT_OF[grade])
      : SHOT_OF[grade];
    if (key && camera && this.cinema.play(key, camera, player, boss)) {
      // 时长由**镜头自己**定：镜头多长，演出就多长。两处各写一个数必然漂移
      this.duration = this.cinema.duration;
    } else {
      this.duration = grade === GRADE.perfect ? T_PERFECT : T_GOOD;
    }
  }

  /**
   * 放一段**事件**分镜（当前只用于入场）。
   *
   * 和 begin() 的区别：这个不是玩家按出来的，是战斗走到那一步就放。
   * 所以没有判定档、没有 dodged，只有"放哪个镜头、慢到什么程度"。
   *
   * **不打断正在放的判定演出** —— 那个是玩家挣来的，凭什么被系统抢掉。
   *
   * @param name   EVENT_SHOTS 的键（spawn）
   * @returns 起没起来
   */
  playEvent(name, camera, player, boss) {
    const spec = EVENT_SHOTS[name];
    if (!spec || !camera) return false;
    if (this.playing) return false;

    if (!this.cinema.play(spec.shot, camera, player, boss)) return false;
    this.playing = true;
    /* 事件演出没有判定档。标成 event —— timeScale 和 ownsCamera 都要
       认得它，而 GRADE.perfect 那一档带着"玩家躲开了"的语义，借用会串。 */
    this.grade = "event";
    this.eventSlow = spec.slow;
    this.time = 0;
    this.duration = this.cinema.duration;
    /* 事件演出期间**关掉窗口** —— 入场镜头里 Boss 还没起手。 */
    this.closeWindow();
    return true;
  }

  /**
   * 这一帧的时间倍率。**main.js 把它乘进 dt。**
   *
   * 三种来源：
   *   演出中     由**镜头自己**给（cinema.js 的 SHOTS.timeScale）——
   *              慢放是镜头语言的一部分，不是外挂在上面的效果。
   *              没有镜头的档（good）用 SLOW_GOOD
   *   窗口开着   0.82，极轻的「预感」减速
   *   其余       1
   */
  get timeScale() {
    if (this.playing) {
      /* 事件演出用 EVENT_SHOTS 给的倍率，不用镜头自带的 ——
         同一个镜头在不同场合该有不同的时间感：`arc` 当击杀演出要慢
         （让玩家多看两秒），而将来当过场用时可能就该常速。 */
      const base = this.grade === "event"
        ? this.eventSlow
        : this.cinema.playing
          ? this.cinema.timeScale
          : this.grade === GRADE.perfect ? SLOW_PERFECT : SLOW_GOOD;
      /* 尾段回速：最后 30% 从慢速滑回 1，不是突然弹回。
         突然弹回会有一下「顿」，而这一顿正好落在玩家要接着操作的时刻。 */
      const p = this.duration > 0 ? this.time / this.duration : 1;
      if (p > 0.7) return THREE.MathUtils.lerp(base, 1, (p - 0.7) / 0.3);
      return base;
    }
    if (this.windowOpen) return SLOW_HINT;
    return 1;
  }

  /**
   * 预警强度 0~1。Boss 的起手红光和画面边缘红光都读它。
   *
   * 二次曲线而不是线性：线性的话红光均匀变亮，玩家读到"有攻击"，
   * 读不到"就是现在"。二次让最后 30% 陡然亮起 —— 那一下就是可以按的信号，
   * 不需要任何按键图标。
   */
  get tell() {
    if (!this.windowOpen) return 0;
    const t = 1 - this.windowLeft / this.windowSpan;   // 0 = 刚开窗，1 = 命中
    return Math.max(0, Math.min(1, t * t));
  }

  /**
   * 每帧推进。**用 realDt** —— 演出自己的时间轴不该被自己的慢放影响
   * （那会变成一个越放越慢的无穷级数）。
   *
   * @returns true 表示演出刚好放完（只在结束那一帧返回一次）
   */
  update(realDt, camera) {
    // 窗口倒计时也走真实时间：它是「还有多久挨打」，和慢放无关
    if (this.windowOpen) {
      this.windowLeft -= realDt;
      if (this.windowLeft <= 0) this.expire();
    }

    this.#syncOverlay();

    /* 镜头**自己推进**。cinema 用 realDt，理由和这里一样：
       镜头的时间轴不能被它自己的慢放影响，否则是越放越慢的无穷级数。 */
    this.cinema.update(realDt, camera);

    if (!this.playing) return false;
    this.time += realDt;

    if (this.time >= this.duration) {
      this.playing = false;
      this.grade = null;
      this.time = 0;
      this.cinema.stop();
      return true;
    }
    return false;
  }

  /** 画面边缘红光。窗口开着时随预警增强，演出中保持一个底。 */
  #syncOverlay() {
    if (!this.overlay) return;
    let a = 0;
    if (this.playing) a = this.grade === GRADE.perfect ? 0.5 : 0.25;
    else if (this.windowOpen) a = this.tell * 0.55;
    if (a !== this._lastAlpha) {
      this._lastAlpha = a;
      this.overlay.style.opacity = String(a);
    }
  }

  /**
   * 演出期间是否该接管镜头（main.js 用它决定跳不跳 follow.update）。
   *
   * **判据是 cinema 在不在放**，不是"这一档该不该有镜头" ——
   * begin() 可能因为没相机而没起成镜头，那时仍然返回 true 的话，
   * 主循环会跳过 follow 而这边又没东西可写，镜头会僵在原地。
   */
  get ownsCamera() {
    return this.cinema.playing;
  }

  /** 中断一切（换场景、玩家死了）。 */
  reset() {
    this.closeWindow();
    this.dodged = false;
    this.playing = false;
    this.grade = null;
    this.time = 0;
    this.cinema.stop();
    if (this.overlay) {
      this._lastAlpha = 0;
      this.overlay.style.opacity = "0";
    }
  }

  /** 调试面板用的一行摘要。 */
  get label() {
    // 演出中优先报**镜头**的名字：调分镜时要看的是「现在在拍哪个头」
    if (this.playing) {
      const shot = this.cinema.playing ? this.cinema.label : "无镜头";
      return `${this.grade} · ${shot}`;
    }
    // 镜头单放（Alt+1..7 预览）：没有判定档，只报镜头
    if (this.cinema.playing) return `预览 · ${this.cinema.label}`;
    // windowMove 是招式**对象**，直接插值会印出 [object Object]
    if (this.windowOpen) {
      return `窗口 ${this.windowMove?.key ?? "?"} ${this.windowLeft.toFixed(2)}s`;
    }
    const s = this.stats;
    return `完美${s.perfect} 良${s.good} 失${s.miss}`;
  }
}

/** 窗口该在起手进度的哪一点打开。boss.js 的起手段推进到这里就叫 openWindow。 */
export { WINDOW_OPEN };
