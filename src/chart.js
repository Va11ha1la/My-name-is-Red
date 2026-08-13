/**
 * Boss 战谱面：**一首曲子 = 一场固定的战斗**。
 *
 * ── 谱面写的是"命中落在第几拍"，不是"第几拍开始起手" ──
 * 这是整个设计里最关键的一处，写反了整套东西都不成立。
 *
 * 玩家要踩的点是**斧头砸下来的那一刻**，不是 Boss 抬手的那一刻。所以谱面
 * 声明 `beat: 8` 意思是"第 8 拍挨打"，系统**倒推**起手要在第几拍开始：
 *
 *     起手开始 = 命中拍 − 起手时长 ÷ 每拍秒数
 *
 * 反过来写（"第 8 拍起手"）的话，命中时刻会随起手时长漂移 —— 三招的
 * 起手是 1.05 / 0.85 / 0.7 秒，各不相同，于是同一份谱面里三种招式各踩各的点，
 * 而音乐是同一个节拍。那不是节奏游戏，那是三个不同步的定时器。
 *
 * ── 起手时长因此变成"被节拍决定"的量 ──
 * `MOVES` 里的 windup（1.05s 等）从**硬性时长**降级成**默认值**：
 * 谱面在跑时，起手要多长由"离命中拍还有多久"决定，动作的 timeScale
 * 跟着拉伸。这正是让打斗和配乐吻合的机制本身 —— 慢一点的曲子里 Boss
 * 抬手就更慢，而不是抬完手站着等。
 *
 * ── 为什么不做随机 AI ──
 * 见 campaign.js 文件头：随机遭遇下"第几拍出什么招"无从写起。
 * 谱面是**手写的固定序列**，这也意味着一场 Boss 战每次打都一样 ——
 * 那正是"演出"想要的：一段被排练过的戏，不是一次随机遭遇。
 *
 * ── 事件类型 ──
 *   attack   Boss 出招，玩家要在命中拍防御/闪避
 *   volley   连续几下（一拍一下），用 count 展开
 *   pause    留白。不出招，让玩家有输出窗口 —— 谱面里必须显式写，
 *            否则很容易写出一场从头打到尾没有呼吸的战斗
 */

/**
 * 一份谱面。
 *
 *   bpm / beatsPerBar / firstBeatOffset  交给 Conductor
 *   music        音频文件名（public/audio/music/ 下）。缺文件时静默降级
 *   lead         **提前量（拍）**：起手最早可以比命中拍早这么多。
 *                见 events 的注释
 *   events       事件列表，按 beat 升序
 *
 * 每个事件：
 *   beat    命中落在第几拍（0 起算）
 *   move    招式键（boss.js 的 MOVES：slam / sweep / charge）
 *   count   volley 专用，连续几下
 *   step    volley 每下间隔几拍，默认 1
 *   tell    预警强度 0~1，默认 1。**这是玩家唯一能读到的提示** ——
 *           用户明确要"敌人招式预警的感觉"而不是按键图标，所以提示走
 *           Boss 自己的起手红光（boss.js 的 WINDUP_DIM），强度随
 *           逼近命中拍而涨。给 0 就是无预警的偷袭，慎用
 */

/* ── 默认曲速 120 ──
 * 一拍 0.5s、一小节 2s。Boss 的起手 1.05s ≈ 2 拍，收招 1.15s ≈ 2 拍，
 * 一次完整攻防约 5 拍 —— 所以谱面按 **8 拍（两小节）一次攻击** 起步，
 * 中间三拍是玩家的输出窗口。这个密度是从现有招式时长倒推的，不是拍脑袋。 */
const BPM = 120;

/**
 * 展开 volley 和其它简写，得到扁平的事件序列。
 * 谱面是给人写的，运行时要的是一条排好序的清单 —— 转换放在这里做一次。
 */
function expand(events) {
  const out = [];
  for (const e of events) {
    if (e.kind === "pause") continue;         // 留白只是给写谱面的人看的
    const count = e.count ?? 1;
    const step = e.step ?? 1;
    for (let i = 0; i < count; i += 1) {
      out.push({
        beat: e.beat + i * step,
        move: e.move,
        tell: e.tell ?? 1,
        /* volley 的第一下给完整预警，后续几下预警减半 ——
           连击的后半段本来就该靠"上一下的节奏"预判，全程满预警
           会让连击读起来和单发一样。 */
        ...(i > 0 ? { tell: (e.tell ?? 1) * 0.5 } : {}),
      });
    }
  }
  return out.sort((a, b) => a.beat - b.beat);
}

/**
 * 三场 Boss 战的谱面。
 *
 * ── 结构是三段式，和曲子的段落对齐 ──
 *   起手段（bar 0-7）    密度低，教玩家读这个 Boss 的预警
 *   推进段（bar 8-19）   加入 volley 和混合招式
 *   高潮段（bar 20+）    密度最高，也是最容易打出连续慢镜头的一段
 *
 * 谱面**故意留白**：每段之间有 4~8 拍不出招。没有留白的战斗不是难，
 * 是没得玩 —— 玩家永远在防御，一刀都砍不出去。
 */
export const CHARTS = {
  /* ── 第一场（bones · 嗜骸兽）──
   * 全程最稀，8 拍一次。职责是**教会玩家读起手红光**，
   * 所以清一色 slam（窄而近，站侧面能躲），不混招式。 */
  b1: {
    music: "boss-1.mp3",
    bpm: BPM,
    beatsPerBar: 4,
    firstBeatOffset: 0,
    lead: 4,
    events: [
      // 起手段：8 拍一次，全是下劈，让玩家把"红光 → 砸下来"连起来
      { beat: 8, move: "slam" },
      { beat: 16, move: "slam" },
      { beat: 24, move: "slam" },
      { beat: 32, move: "slam" },
      { kind: "pause", beat: 36 },
      // 推进段：加入横扫，6 拍一次
      { beat: 44, move: "sweep" },
      { beat: 50, move: "slam" },
      { beat: 56, move: "sweep" },
      { beat: 62, move: "slam" },
      { kind: "pause", beat: 66 },
      // 高潮段：第一次连击（两下下劈，隔 2 拍）
      { beat: 72, move: "slam", count: 2, step: 2 },
      { beat: 80, move: "sweep" },
      { beat: 86, move: "slam", count: 2, step: 2 },
      { beat: 94, move: "charge" },
      { beat: 100, move: "sweep" },
      { beat: 106, move: "slam", count: 3, step: 2 },
    ],
  },

  /* ── 第二场（belfry · 齿轮佝）──
   * 密度上一档，6 拍起步。混三种招式，逼玩家分辨"哪种预警对应哪种躲法"
   * （slam 站侧面 / sweep 后撤 / charge 横向绕）。 */
  b2: {
    music: "boss-2.mp3",
    bpm: BPM,
    beatsPerBar: 4,
    firstBeatOffset: 0,
    lead: 4,
    events: [
      { beat: 6, move: "sweep" },
      { beat: 12, move: "slam" },
      { beat: 18, move: "charge" },
      { beat: 24, move: "sweep" },
      { kind: "pause", beat: 28 },
      { beat: 34, move: "slam", count: 2, step: 2 },
      { beat: 42, move: "charge" },
      { beat: 48, move: "sweep", count: 2, step: 3 },
      { beat: 58, move: "slam" },
      { kind: "pause", beat: 62 },
      { beat: 68, move: "charge", count: 2, step: 3 },
      { beat: 76, move: "sweep" },
      { beat: 82, move: "slam", count: 3, step: 2 },
      { beat: 90, move: "charge" },
      { beat: 96, move: "sweep", count: 2, step: 2 },
      { beat: 104, move: "slam" },
      { beat: 108, move: "sweep" },
      { beat: 112, move: "charge", count: 2, step: 4 },
    ],
  },

  /* ── 第三场（altar · 祭主）──
   * 终局。**只有祭主烘了完整三招**（见 boss.js 的 pickMove），所以这场
   * 是唯一能把三种招式织进同一段旋律的。密度最高，4 拍一次是常态。 */
  b3: {
    music: "boss-3.mp3",
    bpm: BPM,
    beatsPerBar: 4,
    firstBeatOffset: 0,
    lead: 4,
    events: [
      { beat: 8, move: "charge" },
      { beat: 14, move: "slam" },
      { beat: 20, move: "sweep" },
      { beat: 26, move: "slam", count: 2, step: 2 },
      { kind: "pause", beat: 30 },
      { beat: 36, move: "charge" },
      { beat: 40, move: "sweep" },
      { beat: 44, move: "slam" },
      { beat: 48, move: "sweep", count: 2, step: 2 },
      { beat: 56, move: "charge", count: 2, step: 3 },
      { kind: "pause", beat: 62 },
      { beat: 68, move: "slam", count: 3, step: 2 },
      { beat: 76, move: "sweep" },
      { beat: 80, move: "charge" },
      { beat: 84, move: "slam" },
      { beat: 88, move: "sweep", count: 2, step: 2 },
      { beat: 96, move: "charge", count: 3, step: 2 },
      { beat: 104, move: "slam" },
      { beat: 108, move: "sweep" },
      { beat: 112, move: "slam", count: 4, step: 2 },
      { beat: 124, move: "charge" },
    ],
  },
};

/**
 * 谱面播放头。
 *
 * 职责只有一件事：**每帧回答"现在该让 Boss 干什么"**。
 * 它不碰 Boss、不碰镜头、不碰判定 —— 那些是调用方的事。
 * 这样谱面逻辑可以脱离浏览器直接单测（scripts/verify-conductor.mjs）。
 */
export class ChartPlayer {
  /**
   * @param spec       CHARTS 里的一条
   * @param conductor  节拍时钟
   */
  constructor(spec, conductor) {
    this.spec = spec;
    this.conductor = conductor;
    this.events = expand(spec.events ?? []);
    this.lead = spec.lead ?? 4;
    /* 下一个待触发事件的下标。**单调递增，不回退** ——
       谱面是一条时间线，跳回去意味着同一次攻击放两遍。 */
    this.cursor = 0;
    /* 已经交给 Boss 但还没打到的那一发。判定要用它的命中拍。 */
    this.pending = null;
  }

  get finished() {
    return this.cursor >= this.events.length && !this.pending;
  }

  /** 剩余事件数。HUD 上的"还有几招"用它。 */
  get remaining() {
    return Math.max(0, this.events.length - this.cursor) + (this.pending ? 1 : 0);
  }

  /**
   * 每帧问一次：**现在要不要让 Boss 起手**。
   *
   * 返回非 null 时调用方应当让 Boss 进入起手态，并把返回的 `windup`
   * 当作起手时长（它是**算出来的**，不是 MOVES 里那个常量）——
   * 这样挥出的那一帧正好落在 `beat` 上。
   *
   * @returns {null | { move, beat, hitTime, windup, tell }}
   */
  poll() {
    const c = this.conductor;
    if (!c.playing || this.cursor >= this.events.length) return null;

    const next = this.events[this.cursor];
    const beatsAway = next.beat - c.beat;
    // 还没到提前量，再等等
    if (beatsAway > this.lead) return null;

    /* 起手时长 = 离命中拍还有多久。
       **夹一个下限**：谱面写得太密、或者掉帧让我们晚发现了，
       算出来可能是 0 甚至负数 —— 那会让 Boss 瞬间出手，玩家零反应时间。
       0.25s 是"看得见"的下限（比人的视觉反应 0.2s 略长）。
       真出现这种情况说明谱面有问题，所以顺带警告一次。 */
    const raw = c.timeToBeat(next.beat);
    const windup = Math.max(0.25, raw);
    if (raw < 0.25) {
      console.warn(`[chart] 第 ${next.beat} 拍的 ${next.move} 起手只剩 ${raw.toFixed(2)}s，已夹到 0.25s`);
    }

    this.cursor += 1;
    this.pending = {
      move: next.move,
      beat: next.beat,
      hitTime: c.timeOfBeat(next.beat),
      windup,
      tell: next.tell,
    };
    return this.pending;
  }

  /**
   * 当前这一发离命中还有多久（秒）。**预警强度就是从它算的** ——
   * 越接近 0 红光越亮，那正是"敌人招式预警"的读法。
   *
   * 没有待命中的攻击时返回 Infinity。
   */
  get timeToHit() {
    if (!this.pending) return Infinity;
    return this.pending.hitTime - this.conductor.songTime;
  }

  /**
   * 预警强度 0~1。0 = 没有攻击在路上，1 = 就是现在。
   *
   * ── 曲线为什么是二次方而不是线性 ──
   * 线性的话红光从起手开始就均匀变亮，玩家读到的是"有攻击"，
   * 读不到"还有多久"。二次方让最后 30% 的时间里亮度涨掉一半以上 ——
   * 那一下"陡然亮起"就是可以按的信号，不需要任何图标。
   */
  get tellStrength() {
    const p = this.pending;
    if (!p) return 0;
    const left = this.timeToHit;
    if (left <= 0) return p.tell;
    const span = Math.max(0.25, p.windup);
    if (left > span) return 0;
    const t = 1 - left / span;    // 0 = 刚起手，1 = 命中
    return t * t * p.tell;
  }

  /** 这一发打完了（命中或被躲过），交还给谱面。 */
  resolve() {
    this.pending = null;
  }

  /**
   * 玩家在**此刻**按下防御/闪避，判得如何。
   *
   * 判的是"离命中拍差多少"，不是"离最近的整拍差多少" —— 后者会让玩家
   * 在没有攻击的拍点上乱按也能得 perfect。攻击的命中拍才是要踩的点。
   *
   * @returns {null | "perfect" | "good" | "late"}
   */
  judgeNow(judgeFn) {
    if (!this.pending) return null;
    return judgeFn(-this.timeToHit);
  }
}

/** 关卡 id → 谱面。没有谱面的关（杂鱼区、驾驶关）返回 null。 */
export function chartFor(levelId) {
  return CHARTS[levelId] ?? null;
}
