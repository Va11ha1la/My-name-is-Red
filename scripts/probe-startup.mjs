/**
 * 探开局"闪一下然后卡住、过一会才恢复"到底卡在哪。
 *
 * ── 为什么要逐帧记 ──
 * 「卡住」在时间轴上是一段**帧间隔异常大**的区间，而截图和肉眼都定位不到它的
 * 起止时刻。更麻烦的是开局同时在做好几件事（GLB 加载、着色器编译、
 * 技能预热、NPR 首次渲染），只知道"卡了"没法判断是哪一件 ——
 * 必须把卡顿区间和各阶段的时间戳对齐才能归因。
 *
 * 做法：在页面里挂一个 rAF 采样器，记录**每一帧的间隔**和当时的加载状态，
 * 然后把超过阈值的帧全部列出来，并标注它落在哪个阶段。
 *
 * 顺带记录 console 的时间戳 —— 各阶段的完成日志是现成的锚点。
 *
 * 用法: node scripts/probe-startup.mjs [url] [观察秒数]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5179/";
const WATCH_S = Number(process.argv[3] || 30);
const GPU = process.argv.includes("--gpu");
const PROFILE = join(tmpdir(), "mecha-startup-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18881;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    ...(GPU ? ["--use-angle=default", "--enable-gpu"] : ["--enable-unsafe-swiftshader", "--disable-gpu"]),
    "--window-size=1280,720",
    "--no-first-run",
    "--user-data-dir=" + PROFILE,
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws = null;
let nextId = 1;
const pending = new Map();
const logs = [];
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

function cleanup(code) {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(code);
}

async function main() {
  let wsUrl = null;
  for (let i = 0; i < 40 && !wsUrl; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
    } catch { /* 端口还没起 */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error("等不到 CDP");

  const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
  ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  const t0 = Date.now();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = (msg.params.args ?? [])
        .map((a) => a.value ?? a.description ?? "")
        .join(" ")
        .slice(0, 120);
      if (text) logs.push({ at: ((Date.now() - t0) / 1000).toFixed(2), text });
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      logs.push({ at: ((Date.now() - t0) / 1000).toFixed(2), text: `[异常] ${d.text} ${d.exception?.description ?? ""}`.slice(0, 200) });
    }
  });

  await send("Runtime.enable");
  await send("Page.enable");

  /* 采样器必须在页面脚本**之前**注入，否则漏掉最早那几秒 ——
   * 而"闪一下"正好发生在最早那几秒。addScriptToEvaluateOnNewDocument
   * 保证它在每次导航时第一个跑。 */
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__fps = { frames: [], start: performance.now() };
      (function tick(now) {
        const f = window.__fps;
        f.frames.push(performance.now());
        requestAnimationFrame(tick);
      })();
    `,
  });

  await send("Page.navigate", { url: URL_ARG });
  console.log(`观察 ${WATCH_S}s…`);
  await sleep(WATCH_S * 1000);

  const r = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      start: window.__fps.start,
      frames: window.__fps.frames,
    })`,
    returnByValue: true,
  });
  const { start, frames } = JSON.parse(r.result.value);

  if (frames.length < 2) {
    console.log("✗ 一帧都没记到 —— 页面可能没跑起来");
    cleanup(1);
  }

  // 帧间隔
  const gaps = [];
  for (let i = 1; i < frames.length; i += 1) {
    gaps.push({ at: (frames[i] - start) / 1000, gap: frames[i] - frames[i - 1] });
  }
  const sorted = [...gaps].map((g) => g.gap).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  /* 卡顿阈值取"中位帧间隔的 4 倍，且至少 150ms"。
   * 用中位数而不是平均：平均会被卡顿本身抬高，于是卡得越狠越检测不出来。
   * 至少 150ms 是因为无头软件光栅本来就慢（中位数可能有 60ms），
   * 纯按倍数会把正常帧全报成卡顿。 */
  const threshold = Math.max(150, median * 4);

  console.log(`\n总帧数 ${frames.length} · 中位帧间隔 ${median.toFixed(1)}ms · 卡顿阈值 ${threshold.toFixed(0)}ms`);
  console.log(`观察窗口 ${((frames[frames.length - 1] - start) / 1000).toFixed(1)}s\n`);

  const stalls = gaps.filter((g) => g.gap >= threshold);
  if (!stalls.length) {
    console.log("✓ 没有超过阈值的卡顿");
  } else {
    console.log(`卡顿 ${stalls.length} 处，总计 ${(stalls.reduce((s, g) => s + g.gap, 0) / 1000).toFixed(2)}s：`);
    for (const s of stalls) {
      // 找这次卡顿之前最近的一条日志，作为归因线索
      const before = logs.filter((l) => Number(l.at) <= s.at).slice(-1)[0];
      console.log(
        `  ${s.at.toFixed(2)}s 处卡了 ${(s.gap / 1000).toFixed(2)}s` +
          (before ? `   ← 之前最后一条日志：${before.text}` : "")
      );
    }
  }

  // 每秒帧数分布，看"过一会才恢复"具体是几秒
  console.log("\n逐秒帧数（看卡顿区间和恢复点）");
  const perSecond = new Map();
  for (const g of gaps) {
    const s = Math.floor(g.at);
    perSecond.set(s, (perSecond.get(s) ?? 0) + 1);
  }
  const maxSec = Math.max(...perSecond.keys());
  for (let s = 0; s <= maxSec; s += 1) {
    const n = perSecond.get(s) ?? 0;
    console.log(`  ${String(s).padStart(2)}s ${String(n).padStart(3)} 帧 ${"█".repeat(Math.min(60, n))}`);
  }

  console.log("\n页面日志时间线");
  for (const l of logs) console.log(`  ${l.at.padStart(6)}s ${l.text}`);

  cleanup(0);
}

main().catch((error) => {
  console.error("探测失败：", error.message);
  cleanup(1);
});
