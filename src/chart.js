/**
 * Boss 战斗谱面。
 *
 * 全游戏只有一条音乐时间轴：beatloop.js 播放 MikuTap 式节拍垫乐，
 * conductor.js 把它解释为 280 BPM 的八分网格（1 格 ≈ 214ms）。这里的
 * `beat` 也是同一种“八分格”，不再保留旧 Boss BGM 的 118/126/122 BPM。
 *
 * 谱面写的是“起手/重音落在哪一格”。ChartPlayer 每帧从音频时钟倒推
 * 剩余起手时间，Boss 不靠 dt 累加猜拍点。因此掉帧、顿帧、慢镜头都不会
 * 让后半场越打越偏。
 */

const DEFAULT_MIN_WINDUP = 0.24;

/**
 * 三场 Boss 的循环乐句。
 *
 * 间隔不低于 16 格（3.43s），足够完成起手、挥出和收招；第二场
 * 用 18 格的错位乐句制造机械踉跄感，终局则回到稳定的两小节一招。
 * `lead` 是提前多少格起手：弹簧咬需要 6 格读清压缩，快扫/冲锋只要 4 格。
 */
export const CHARTS = Object.freeze({
  b1: Object.freeze({
    id: "b1",
    label: "兽骨重拍",
    bpm: 280,
    beatsPerBar: 8,
    introBars: 2,
    loop: true,
    loopLength: 80,
    lead: 4,
    events: Object.freeze([
      { beat: 0, move: "native", accent: 1 },
      { beat: 20, move: "native", accent: 0.72 },
      { beat: 40, move: "native", accent: 1 },
      { beat: 60, move: "native", accent: 0.82 },
    ]),
  }),
  b2: Object.freeze({
    id: "b2",
    label: "齿轮错拍",
    bpm: 280,
    beatsPerBar: 8,
    introBars: 2,
    loop: true,
    loopLength: 72,
    lead: 5,
    events: Object.freeze([
      { beat: 0, move: "bite", lead: 6, accent: 1 },
      { beat: 18, move: "sweep", lead: 4, accent: 0.75 },
      { beat: 36, move: "charge", lead: 4, accent: 1 },
      { beat: 54, move: "bite", lead: 6, accent: 0.86 },
    ]),
  }),
  b3: Object.freeze({
    id: "b3",
    label: "终焔三相",
    bpm: 280,
    beatsPerBar: 8,
    introBars: 2,
    loop: true,
    loopLength: 96,
    lead: 5,
    events: Object.freeze([
      { beat: 0, move: "charge", lead: 4, accent: 1 },
      { beat: 16, move: "slam", lead: 5, accent: 0.78 },
      { beat: 32, move: "sweep", lead: 4, accent: 0.9 },
      { beat: 48, move: "charge", lead: 4, accent: 1 },
      { beat: 64, move: "slam", lead: 5, accent: 0.82 },
      { beat: 80, move: "sweep", lead: 4, accent: 0.94 },
    ]),
  }),
});

function expand(events = []) {
  const out = [];
  for (const event of events) {
    if (event.kind === "pause") continue;
    const count = Math.max(1, event.count ?? 1);
    const step = event.step ?? 1;
    for (let i = 0; i < count; i += 1) {
      out.push({
        ...event,
        beat: event.beat + i * step,
        ...(i > 0 && event.accent != null ? { accent: event.accent * 0.72 } : {}),
      });
    }
  }
  return out.sort((a, b) => a.beat - b.beat);
}

/**
 * 给 Boss 留完入场动作后，把谱面原点吸到下一个小节线。
 * 返回值是 Conductor 的绝对八分格拍号。
 */
export function chartStartBeat(conductor, introBars = 2) {
  const perBar = Math.max(1, conductor?.beatsPerBar ?? 8);
  const now = Math.max(0, Number(conductor?.beat) || 0);
  const nextBar = (Math.floor(now / perBar) + 1) * perBar;
  return nextBar + Math.max(0, introBars - 1) * perBar;
}

/**
 * 谱面播放头。它不碰 Boss、镜头或 HUD，只回答“下一招何时起手”。
 */
export class ChartPlayer {
  constructor(spec, conductor, {
    startBeat = 0,
    loop = spec?.loop !== false,
    minWindup = DEFAULT_MIN_WINDUP,
  } = {}) {
    this.spec = spec ?? { events: [] };
    this.conductor = conductor;
    this.events = expand(this.spec.events);
    this.startBeat = startBeat;
    this.loop = loop;
    this.loopLength = Math.max(
      1,
      this.spec.loopLength ?? ((this.events.at(-1)?.beat ?? 0) + (this.spec.beatsPerBar ?? 8)),
    );
    this.minWindup = minWindup;
    this.cursor = 0;
    this.cycle = 0;
    this.pending = null;
    this.skipped = 0;
  }

  get finished() {
    return !this.loop && this.cursor >= this.events.length && !this.pending;
  }

  get remaining() {
    if (!this.events.length) return 0;
    return Math.max(0, this.events.length - Math.min(this.cursor, this.events.length));
  }

  get timeToHit() {
    if (!this.pending) return Infinity;
    return this.conductor.timeToBeat(this.pending.beat);
  }

  get tellStrength() {
    if (!this.pending) return 0;
    const left = this.timeToHit;
    if (left <= 0) return this.pending.tell;
    const span = Math.max(this.minWindup, this.pending.windup);
    if (left > span) return 0;
    const t = 1 - left / span;
    return t * t * this.pending.tell;
  }

  get label() {
    if (!this.events.length) return "无谱面";
    const cue = this.pending ?? this.#cueAtCursor();
    if (!cue) return "谱面结束";
    const left = this.pending ? this.timeToHit : this.conductor.timeToBeat(cue.beat);
    return `${this.spec.label ?? this.spec.id ?? "BOSS"} · ${cue.move} · ${Math.max(0, left).toFixed(2)}s`;
  }

  /**
   * 到达事件的提前量时返回一次 cue。调用方只应在 Boss 可以起手时 poll。
   * Boss 因硬直错过事件时，播放头会丢掉过期招式，等下一个完整拍点；
   * 它绝不会用 0.01s 的假起手追赶旧拍。
   */
  poll() {
    const c = this.conductor;
    if (!c?.playing || this.pending || !this.events.length || this.finished) return null;

    let guard = 0;
    while (guard < this.events.length * 3 + 4) {
      guard += 1;
      const cue = this.#cueAtCursor();
      if (!cue) return null;

      /* 切后台/长掉帧可能一次跨过整轮。先跳整轮，避免逐条追。 */
      if (this.loop && c.beat - cue.beat >= this.loopLength) {
        const cycles = Math.floor((c.beat - cue.beat) / this.loopLength);
        this.cycle += Math.max(1, cycles);
        this.skipped += this.events.length * Math.max(1, cycles);
        continue;
      }

      const timeToHit = c.timeToBeat(cue.beat);
      if (timeToHit < this.minWindup) {
        this.skipped += 1;
        this.#advance();
        continue;
      }

      const leadSteps = cue.lead ?? this.spec.lead ?? 4;
      if (timeToHit > leadSteps * c.secondsPerBeat) return null;

      this.pending = {
        ...cue,
        hitTime: c.timeOfBeat(cue.beat),
        windup: timeToHit,
        tell: cue.tell ?? cue.accent ?? 1,
      };
      this.#advance();
      return this.pending;
    }
    return null;
  }

  resolve() {
    this.pending = null;
  }

  reset(startBeat = this.startBeat) {
    this.startBeat = startBeat;
    this.cursor = 0;
    this.cycle = 0;
    this.pending = null;
    this.skipped = 0;
  }

  judgeNow(judgeFn) {
    if (!this.pending) return null;
    return judgeFn(-this.timeToHit);
  }

  #cueAtCursor() {
    if (!this.events.length || (!this.loop && this.cursor >= this.events.length)) return null;
    const event = this.events[this.cursor];
    if (!event) return null;
    return {
      ...event,
      localBeat: event.beat,
      beat: this.startBeat + this.cycle * this.loopLength + event.beat,
      cycle: this.cycle,
    };
  }

  #advance() {
    this.cursor += 1;
    if (this.cursor < this.events.length) return;
    if (!this.loop) return;
    this.cursor = 0;
    this.cycle += 1;
  }
}

/** 关卡 id → Boss 谱面。杂鱼关、驾驶关、跑酷关返回 null。 */
export function chartFor(levelId) {
  return CHARTS[levelId] ?? null;
}
