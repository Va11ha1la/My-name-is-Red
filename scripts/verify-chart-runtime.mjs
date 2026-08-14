/**
 * 实机校验 Boss 谱面接线。
 *
 * 纯计算测试能证明 ChartPlayer 算对了时间，但证明不了 main.js 真的
 * 把 cue 交给 Boss，也证明不了 director 慢放后 Boss 还在拍线上挥出。
 * 这里不截图，只采样时间状态：一招从 windup 进入 strike 时，
 * `conductor.beat` 必须和 `bossChart.pending.beat` 重合。
 *
 * 用法: node scripts/verify-chart-runtime.mjs [baseUrl]
 */

import { chromium } from "playwright";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--mute-audio",
  ],
});

const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
/* SwiftShader 在 CI/无显卡机器上常见 150~300ms 一帧，而 280 BPM 的一格
 * 只有 214ms。页面逻辑不可能在两个渲染帧之间切换 Boss 状态，所以实机冒烟
 * 应验收“没有比最近一帧更晚”，精确拍线则由 verify-conductor 的 61 条纯时钟
 * 测试负责。这里在应用脚本之前装一个 rAF 探针，量到的是真实渲染帧间隔。 */
await page.addInitScript(() => {
  const probe = {
    last: null,
    samples: [],
    reset() {
      this.last = performance.now();
      this.samples.length = 0;
    },
  };
  window.__chartRuntimeFrameProbe = probe;
  const tick = (now) => {
    if (probe.last != null) {
      const seconds = (now - probe.last) / 1000;
      if (seconds > 0 && seconds < 2) {
        probe.samples.push(seconds);
        if (probe.samples.length > 240) probe.samples.shift();
      }
    }
    probe.last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  const text = message.text();
  if (text.startsWith("[chart]") || text.startsWith("[boss]")) console.log(`  ${text}`);
});

const checks = [];
function check(name, pass, detail = "") {
  checks.push(Boolean(pass));
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? `：${detail}` : ""}`);
}

async function snapshot() {
  return page.evaluate(() => {
    const debug = window.__dbg;
    const boss = debug?.boss;
    const chart = debug?.bossChart;
    const conductor = debug?.conductor;
    const frameSamples = window.__chartRuntimeFrameProbe?.samples ?? [];
    return {
      ready: Boolean(document.getElementById("loading")?.classList.contains("done")),
      boss: Boolean(boss),
      alive: Boolean(boss?.alive),
      chart: Boolean(chart),
      chartId: chart?.spec?.id ?? null,
      controlled: Boolean(boss?.chartControlled),
      scripted: Boolean(boss?.scriptedMove),
      state: boss?.state ?? null,
      move: boss?.move?.key ?? null,
      serial: boss?.attackSerial ?? 0,
      strikeSerial: boss?.group?.userData?.scriptStrikeSerial ?? null,
      strikeErrorSeconds: boss?.group?.userData?.scriptStrikeErrorSeconds ?? null,
      beat: conductor?.beat ?? null,
      secondsPerBeat: conductor?.secondsPerBeat ?? null,
      pendingBeat: chart?.pending?.beat ?? null,
      timeToHit: chart?.timeToHit ?? null,
      skipped: chart?.skipped ?? 0,
      maxFrameSeconds: frameSamples.length ? Math.max(...frameSamples) : null,
    };
  });
}

try {
  const url = `${BASE}/?level=b2&god=1&nowarm=1`;
  console.log(`导航 ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

  const deadline = Date.now() + 180000;
  let ready = null;
  while (Date.now() < deadline) {
    ready = await snapshot();
    if (ready.ready && ready.boss && ready.chart) break;
    await sleep(500);
  }
  check("第二场 Boss 和谱面都已就绪", ready?.ready && ready?.boss && ready?.chart,
    JSON.stringify(ready));
  if (!ready?.boss || !ready?.chart) throw new Error("没等到 Boss 谱面就绪");

  check("战役 Boss 由谱面接管", ready.controlled && ready.chartId === "b2",
    `chart=${ready.chartId} controlled=${ready.controlled}`);
  await page.evaluate(() => window.__chartRuntimeFrameProbe?.reset());

  const starts = [];
  const strikes = [];
  let previous = ready;
  const combatDeadline = Date.now() + 50000;
  while (Date.now() < combatDeadline && strikes.length < 2) {
    await sleep(16);
    const current = await snapshot();
    if (current.serial > previous.serial) starts.push(current);
    if (current.strikeSerial != null && current.strikeSerial !== previous.strikeSerial) strikes.push(current);
    previous = current;
  }

  check("谱面至少发起两次攻击", starts.length >= 2,
    starts.map((x) => `${x.move}@${x.pendingBeat}`).join(" / "));
  check("谱面攻击没有被随机 AI 插招", starts.every((x) => x.scripted),
    starts.map((x) => `${x.move}:${x.scripted}`).join(" / "));

  const errorsInSteps = strikes
    .filter((x) => Number.isFinite(x.strikeErrorSeconds) && Number.isFinite(x.secondsPerBeat))
    .map((x) => Math.abs(x.strikeErrorSeconds / x.secondsPerBeat));
  const worst = errorsInSteps.length ? Math.max(...errorsInSteps) : Infinity;
  const renderedFrameSteps = strikes
    .filter((x) => Number.isFinite(x.maxFrameSeconds) && Number.isFinite(x.secondsPerBeat))
    .map((x) => x.maxFrameSeconds / x.secondsPerBeat);
  const frameBudget = renderedFrameSteps.length ? Math.max(...renderedFrameSteps) : 0.16;
  const runtimeTolerance = Math.max(0.16, frameBudget + 0.12);
  check("挥出偏差不超过软件渲染一帧",
    strikes.length >= 2 && worst <= runtimeTolerance,
    `最大偏差 ${Number.isFinite(worst) ? worst.toFixed(3) : "无样本"} 格 / ` +
    `帧预算 ${runtimeTolerance.toFixed(3)} 格 · ` +
    strikes.map((x) => `${x.move}:${Number(x.strikeErrorSeconds * 1000).toFixed(1)}ms`).join(" / "));
  check("挥出没有跨过两个节拍网格", strikes.length >= 2 && worst < 2,
    `最大偏差 ${Number.isFinite(worst) ? worst.toFixed(3) : "无样本"} 格`);
  check("页面无运行时异常", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}

const failed = checks.filter((value) => !value).length;
console.log(`\n${checks.length - failed}/${checks.length} 通过`);
process.exit(failed ? 1 : 0);
