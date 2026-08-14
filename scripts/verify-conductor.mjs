/**
 * 校验节拍时钟与谱面（src/conductor.js + src/chart.js）。
 *
 * ── 为什么是无头的纯计算测试 ──
 * 这两个模块**不碰 three.js、不碰 DOM**，正是为了能这样测。节拍换算是
 * 一堆算术，而算术错误在浏览器里表现成"手感有点怪"—— 那是最查不出来的
 * 一类 bug。这里直接喂一个假时钟，逐拍比对。
 *
 * 假 AudioContext 是必需的：真的时钟走得太慢（测 128 拍要 64 秒），
 * 而且不可控。喂一个能手动推进的 currentTime，一次运行几毫秒。
 *
 * 量五组：
 *   1. 拍点换算（beat / bar / phase / timeToBeat）在若干 BPM 下都对
 *   2. 输出延迟真的被减掉了（判定基准是"玩家听到的"而不是"送进音频图的"）
 *   3. 跨拍边沿不漏不重 —— 包括掉帧一次跨多拍的情况
 *   4. 判定窗口对称，且中心在命中拍上
 *   5. 谱面倒推：起手时长算出来之后，命中**正好落在谱面写的那一拍**
 *      这一条是整套设计的核心，错了什么都不用谈
 *
 * 用法: node scripts/verify-conductor.mjs
 */

import { Conductor, judge, JUDGE } from "../src/conductor.js";
import { CHARTS, ChartPlayer, chartFor, chartStartBeat } from "../src/chart.js";

/* ── 假 AudioContext ──
 * 只需要 currentTime / state / outputLatency 三个字段，外加一个能建
 * BufferSource 的壳。Conductor 在 silent 模式下压根不碰后两者，
 * 但我们要测的**恰恰是非 silent 路径**（延迟补偿只在那条路上），
 * 所以得把 createBufferSource 也顶上。 */
function fakeContext({ latency = 0 } = {}) {
  const ctx = {
    currentTime: 0,
    state: "running",
    outputLatency: latency,
    baseLatency: 0,
    destination: { name: "dest" },
    createBufferSource() {
      return {
        buffer: null, onended: null,
        connect: (n) => n,
        start() {}, stop() {},
      };
    },
    createGain() {
      return { gain: { value: 1 }, connect: (n) => n };
    },
    /** 推进时钟（秒）。测试里代替"时间流逝"。 */
    advance(dt) { this.currentTime += dt; },
  };
  return ctx;
}

/** 假的 AudioBuffer，只有 duration 会被读到。 */
const fakeBuffer = (duration = 180) => ({ duration });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/* ══════════════════════ 一、拍点换算 ══════════════════════ */
console.log("\n[拍点换算]");
{
  const ctx = fakeContext();
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 120, beatsPerBar: 4 });
  c.start(0);

  check("120 BPM 一拍 0.5 秒", near(c.secondsPerBeat, 0.5));
  check("4/4 一小节 2 秒", near(c.secondsPerBar, 2));
  check("起播时 beat = 0", near(c.beat, 0));

  ctx.advance(0.5);
  check("走 0.5s 后是第 1 拍", c.beatIndex === 1, `beat=${c.beat}`);
  ctx.advance(0.25);
  check("拍内相位 0.5", near(c.beatPhase, 0.5), `phase=${c.beatPhase}`);
  check("小节号仍是 0", c.bar === 0, `bar=${c.bar}`);

  ctx.advance(1.25);   // 累计 2.0s = 第 4 拍 = 第 2 小节第 1 拍
  check("2 秒后进入第 2 小节", c.bar === 1, `bar=${c.bar} beat=${c.beat}`);
  check("timeOfBeat(8) = 4 秒", near(c.timeOfBeat(8), 4));
  check("timeToBeat(8) = 剩余 2 秒", near(c.timeToBeat(8), 2), `${c.timeToBeat(8)}`);

  // 换个非整数 BPM，确认没有写死 120
  const c2 = new Conductor(fakeContext()).load(fakeBuffer(), { bpm: 138 });
  check("138 BPM 一拍 ≈ 0.4348 秒", near(c2.secondsPerBeat, 60 / 138, 1e-12));
}

/* ══════════════════════ 二、输出延迟补偿 ══════════════════════ */
console.log("\n[输出延迟]");
{
  /* 这一组测的是整套判定的正确性基石：`ctx.currentTime` 是**送进音频图**
     的时刻，玩家真正听见要晚 latency 秒。不减掉的话所有人都会"早按"，
     而且早的量取决于他的声卡。 */
  const LAT = 0.12;
  const ctx = fakeContext({ latency: LAT });
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 120 });
  c.start(0);
  ctx.advance(1.0);

  check("latency 读到了", near(c.latency, LAT), `${c.latency}`);
  check("songTime 减掉了输出延迟", near(c.songTime, 1.0 - LAT),
    `songTime=${c.songTime.toFixed(3)} 期望=${(1 - LAT).toFixed(3)}`);

  // 玩家自校准叠加在延迟之上
  c.offset = 0.03;
  check("offset 叠加在延迟上", near(c.songTime, 1.0 - LAT + 0.03),
    `songTime=${c.songTime.toFixed(3)}`);
  c.offset = 0;

  // firstBeatOffset：曲子前奏
  const c2 = new Conductor(fakeContext()).load(fakeBuffer(), { bpm: 120, firstBeatOffset: 2.5 });
  c2.start(0);
  c2.ctx.advance(2.5);
  check("firstBeatOffset 让第一拍落在前奏之后", near(c2.beat, 0),
    `beat=${c2.beat}`);
}

/* ══════════════════════ 三、跨拍边沿 ══════════════════════ */
console.log("\n[跨拍边沿]");
{
  const ctx = fakeContext();
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 120 });
  c.start(0);

  const first = c.consumeBeats();
  check("起播首次拿到第 0 拍", first.length === 1 && first[0] === 0, JSON.stringify(first));
  check("同一拍内再问拿不到", c.consumeBeats().length === 0);

  ctx.advance(0.5);
  check("跨一拍拿到 [1]", JSON.stringify(c.consumeBeats()) === "[1]");

  /* 掉帧：一帧跨过 3 拍。**必须三个都报** ——
     返回布尔的实现会漏掉两拍，而漏掉的正好是卡顿时，
     那时玩家最需要看到东西还在按拍走。 */
  ctx.advance(1.5);
  const jumped = c.consumeBeats();
  check("掉帧跨 3 拍全部补报", JSON.stringify(jumped) === "[2,3,4]", JSON.stringify(jumped));

  // 总数守恒：跑完 16 拍，一个不多一个不少
  const ctx2 = fakeContext();
  const c2 = new Conductor(ctx2).load(fakeBuffer(), { bpm: 120 });
  c2.start(0);
  const seen = [];
  for (let i = 0; i < 200; i += 1) {
    ctx2.advance(0.04);          // 25fps
    seen.push(...c2.consumeBeats());
  }
  const uniq = new Set(seen);
  check("拍号不重复", uniq.size === seen.length, `${seen.length} 个，去重后 ${uniq.size}`);
  check("拍号连续无缺口",
    seen.every((b, i) => i === 0 || b === seen[i - 1] + 1),
    `首尾 ${seen[0]}..${seen[seen.length - 1]}`);
}

/* ══════════════════════ 四、判定窗口 ══════════════════════ */
console.log("\n[判定窗口]");
{
  check("正中 = perfect", judge(0) === "perfect");
  check("窗口对称（早按 / 晚按同判）",
    judge(0.05) === judge(-0.05) && judge(0.15) === judge(-0.15) && judge(0.25) === judge(-0.25));
  check("perfect 边界", judge(JUDGE.perfect) === "perfect" && judge(JUDGE.perfect + 1e-6) === "good");
  check("good 边界", judge(JUDGE.good) === "good" && judge(JUDGE.good + 1e-6) === "late");
  check("late 之外 = 没接住（null）", judge(JUDGE.late + 1e-6) === null);
  check("窗口宽到「不难」（perfect ≥ ±80ms）", JUDGE.perfect >= 0.08, `${JUDGE.perfect * 1000}ms`);

  // beatError：离最近整拍的偏差，两侧都要能读
  const ctx = fakeContext();
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 120 });
  c.start(0);
  ctx.advance(0.55);            // 第 1 拍过了 0.05s
  check("beatError 晚按为正", near(c.beatError, 0.05, 1e-9), `${c.beatError}`);
  ctx.advance(0.4);             // 到 0.95s，离第 2 拍还差 0.05s
  check("beatError 早按为负", near(c.beatError, -0.05, 1e-9), `${c.beatError}`);
}

/* ══════════ 五、谱面倒推：命中必须落在谱面写的那一拍 ══════════ */
console.log("\n[谱面倒推]");
{
  /* 这一条是整套设计的核心。谱面声明“第 n 格落重音”，系统倒推起手时长；
     如果倒推错了，Boss 会在别的拍上砸下来，而音乐照旧 —— 那就是
     "打斗和配乐不吻合"的全部成因。 */
  const ctx = fakeContext();
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 280, beatsPerBar: 8 });
  c.start(0);
  const player = new ChartPlayer(CHARTS.b1, c, { startBeat: 16, loop: false });

  check("谱面按拍升序", (() => {
    const bs = player.events.map((e) => e.beat);
    return bs.every((b, i) => i === 0 || b >= bs[i - 1]);
  })(), `${player.events.length} 个事件`);

  check("单轮事件数与谱面一致", player.events.length === CHARTS.b1.events.length,
    `${player.events.length} 个重音`);

  /* 逐帧跑一遍，记录每一发"起手时刻 + 算出来的起手时长"，
     核对 起手时刻 + 起手时长 是否等于谱面拍的时刻。 */
  const fired = [];
  const FPS = 60;
  const totalBeats = player.startBeat + player.events[player.events.length - 1].beat + 8;
  const frames = Math.ceil((totalBeats * c.secondsPerBeat) * FPS);
  for (let i = 0; i < frames; i += 1) {
    ctx.advance(1 / FPS);
    const cue = player.poll();
    if (cue) {
      fired.push({
        beat: cue.beat,
        firedAt: c.songTime,
        windup: cue.windup,
        lead: cue.lead ?? CHARTS.b1.lead,
        landsAt: c.songTime + cue.windup,
        wantAt: c.timeOfBeat(cue.beat),
      });
      player.resolve();          // 假装这一发打完了
    }
  }

  check("每一发都触发了", fired.length === player.events.length,
    `${fired.length}/${player.events.length}`);

  /* 误差上限一帧（1/60s）：poll 是每帧问一次的，最坏情况正好在两帧之间
     跨过提前量。**这个误差不会累积** —— 每一发都是独立从 songTime 倒推的，
     这正是"不用 dt 累加"换来的性质。 */
  const worst = fired.reduce((m, f) => Math.max(m, Math.abs(f.landsAt - f.wantAt)), 0);
  check("命中落在谱面拍上（误差 ≤ 一帧）", worst <= 1 / FPS + 1e-9,
    `最大误差 ${(worst * 1000).toFixed(2)}ms`);

  const late = fired.filter((f) => f.windup < 0.25 + 1e-9);
  check("没有起手被夹到下限（谱面不过密）", late.length === 0,
    late.length ? `${late.length} 发过密` : "");

  /* 提前量：起手不该比 lead 拍更早。太早的话红光亮着老半天，
     预警就失去了"就是现在"的意义。 */
  const tooEarly = fired.filter((f) => (f.wantAt - f.firedAt) > (f.lead + 0.5) * c.secondsPerBeat);
  check("起手不早于提前量", tooEarly.length === 0, `${tooEarly.length} 发过早`);
}

/* ══════════════════════ 六、预警强度曲线 ══════════════════════ */
console.log("\n[预警强度]");
{
  const ctx = fakeContext();
  const c = new Conductor(ctx).load(fakeBuffer(), { bpm: 280, beatsPerBar: 8 });
  c.start(0);
  const player = new ChartPlayer(CHARTS.b1, c, { startBeat: 16, loop: false });

  check("无攻击时预警为 0", player.tellStrength === 0);

  // 推到第一发起手
  let cue = null;
  for (let i = 0; i < 600 && !cue; i += 1) {
    ctx.advance(1 / 60);
    cue = player.poll();
  }
  check("拿到第一发", Boolean(cue), cue ? `第 ${cue.beat} 拍 ${cue.move}` : "");

  const atStart = player.tellStrength;
  // 推进到起手过半
  const half = cue.windup / 2;
  for (let t = 0; t < half; t += 1 / 60) ctx.advance(1 / 60);
  const atHalf = player.tellStrength;
  // 推到命中前一点点
  while (player.timeToHit > 0.02) ctx.advance(1 / 60);
  const atEnd = player.tellStrength;

  check("预警随逼近而增强", atStart < atHalf && atHalf < atEnd,
    `${atStart.toFixed(3)} → ${atHalf.toFixed(3)} → ${atEnd.toFixed(3)}`);
  /* 二次曲线的意义：过半时**还不到一半亮度**，最后 30% 才陡然亮起。
     线性的话玩家读到的是"有攻击"，读不到"就是现在"。 */
  check("曲线后段陡（过半时亮度 < 0.5）", atHalf < 0.5, `${atHalf.toFixed(3)}`);
  check("命中时接近满强度", atEnd > 0.85, `${atEnd.toFixed(3)}`);
}

/* ══════════════════════ 七、静默降级 ══════════════════════ */
console.log("\n[静默降级]");
{
  /* 音频拿不到时**一切照常，只是没声音**。这条是这个工程的血泪教训
     （README「不等预热」：一个渲染优化把 Boss 入场锁了 110 秒）。 */
  const c = new Conductor(null).load(null, { bpm: 120 });
  c.start(0);
  check("没有 AudioContext 也能起播", c.playing === true);
  check("标记为静默", c.silent === true);
  check("静默模式 latency 为 0", c.latency === 0);
  check("label 标出静默", c.label.includes("静默"), c.label);

  const c2 = new Conductor(fakeContext()).load(null, { bpm: 120 });
  c2.start(0);
  check("有 context 但没 buffer 也降级", c2.silent === true && c2.playing === true);
}

/* ══════════════════════ 八、三份谱面的体检 ══════════════════════ */
console.log("\n[谱面体检]");
{
  for (const [id, spec] of Object.entries(CHARTS)) {
    const ctx = fakeContext();
    const c = new Conductor(ctx).load(fakeBuffer(), spec);
    c.start(0);
    const startBeat = chartStartBeat(c, spec.introBars);
    const p = new ChartPlayer(spec, c, { startBeat, loop: false });
    const beats = p.events.map((e) => e.beat);
    const gaps = beats.slice(1).map((b, i) => b - beats[i]);
    gaps.push(spec.loopLength - beats.at(-1) + beats[0]);
    const minGap = Math.min(...gaps);
    const span = spec.loopLength;

    /* 280 BPM 下 12 格 ≈ 2.57s。再密就会和上一招收势重叠。 */
    check(`${id} 最小间隔 ≥ 12 格`, minGap >= 12, `min=${minGap} 格`);
    check(`${id} 每招之间都有输出窗`, gaps.every((g) => g >= 12),
      `最大间隔 ${Math.max(...gaps)} 格`);
    check(`${id} 单轮时长合理（${(span * c.secondsPerBeat).toFixed(1)}s）`,
      span * c.secondsPerBeat >= 10 && span * c.secondsPerBeat <= 30,
      `${(span * c.secondsPerBeat).toFixed(1)}s / ${p.events.length} 招`);

    const bad = p.events.filter((e) => !["native", "bite", "slam", "sweep", "charge"].includes(e.move));
    check(`${id} 招式名全部有效`, bad.length === 0,
      bad.length ? `未知招式 ${bad.map((e) => e.move).join(",")}` : "");
    check(`${id} 入场后从小节线启动`, startBeat % spec.beatsPerBar === 0,
      `start=${startBeat}`);
  }

  check("chartFor 认得三场 Boss",
    chartFor("b1") && chartFor("b2") && chartFor("b3"));
  check("chartFor 对杂鱼关返回 null", chartFor("l1") === null);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);
