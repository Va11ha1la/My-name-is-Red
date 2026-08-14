/**
 * 验远景魔神在黑天空前**读不读得出剪影**。
 *
 * ── 为什么单独一个脚本 ──
 * 这是唯一的**像素判据**，而像素判据有两个别的判据没有的前提：
 *   1. 必须等揭幕 —— 软件光栅下预热要 43~75s，之前那块 #loading 遮罩
 *      盖在最上层，拍到的是一整块黑
 *   2. 必须跑在 **preview（生产构建）** 上，不能跑 dev ——
 *      Vite 监视整个工程，任何文件改动都会热重载，预载从头开始。
 *      实测在 dev 上连续四次导航、120s 都没揭幕成功。
 * 混进 verify-monster-model.mjs 会让那 12 条场景图判据陪着一起等两分钟，
 * 而它们根本不需要等。
 *
 * ── 判据为什么是 A/B 而不是"采一块和旁边比" ──
 * 试过两版"采样点 + 参照点"，都失败在**取样几何**上而不是画面上：
 *   · 采包围盒中心 → 130m 的模型沉了 52m，中心落在地平线以下
 *   · 参照取"左边两个身位" → 身体横向铺满大半屏，参照区也是怪物
 * 两次都报"差 0.0"，而截图里怪物清清楚楚（网格实测天空 1~2、躯干 32~39）。
 *
 * 改成**直接 A/B**：把模型藏起来拍一张、显示出来再拍一张，逐像素求差。
 * 这个判据不需要知道它投影在哪、多大、被什么挡着 ——
 * 它直接回答唯一要问的问题：这东西到底往画面上贡献了多少可见的光。
 *
 * 用法:
 *   npx vite build --mode development && npx vite preview --port 4181
 *   node scripts/verify-monster-visible.mjs [url]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "./lib/png.mjs";

const URL_ARG = process.argv[2] || "http://127.0.0.1:4181/?scene=highway";
const PORT = 18899;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1280,720",
    "--no-first-run",
    "--user-data-dir=" + join(tmpdir(), "mecha-visible"),
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return JSON.parse(r.result.value);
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
  let navigations = 0;
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
    if (msg.method === "Page.frameNavigated") navigations += 1;
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
      if (/魔神模型|preload\] 全部就绪/.test(text)) console.log(`  [页面] ${text}`);
    }
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ARG });

  /* 等揭幕。预热在软件光栅下要 43~75s，所以给到 150s ——
   * 但**不是死等**：每 2s 问一次 #loading 有没有 .done。 */
  console.log("等揭幕（软件光栅下预热 43~75s）…");
  let curtainUp = false;
  for (let i = 0; i < 75 && !curtainUp; i += 1) {
    await sleep(2000);
    try {
      curtainUp = await evaluate(
        `JSON.stringify(document.getElementById("loading")?.classList.contains("done") ?? false)`
      );
    } catch (e) { if (i % 5 === 0) console.log(`  [${i * 2}s] 问不到遮罩状态: ${e.message.slice(0, 70)}`); }
    if (i % 10 === 0 && !curtainUp) console.log(`  [${i * 2}s] 还没揭幕`);
  }
  ok(curtainUp, "加载遮罩已揭幕（像素判据的前提）", curtainUp ? "" : "150s 没揭幕");
  if (!curtainUp) cleanup(1);

  /* 跑在 preview 上就不该有热重载。真发生了要**报出来** ——
   * 一次重载会把预热从头开始，后面拍的两张图可能一张揭幕后一张揭幕前。 */
  const navBefore = navigations;

  /* ⚠️ `window.__scene` 只在 **dev** 挂（main.js 里包在 import.meta.env.DEV 中）。
   * 默认的 `vite build` 会把整段摇掉，于是这里找不到模型 ——
   * 而这个脚本又必须跑静态构建（dev server 会热重载，预热永远重来）。
   *
   * 解法是用 **`vite build --mode development`**：
   * 产物仍是静态文件（没有 HMR、没有文件监视），但 import.meta.env.DEV 为真，
   * 调试抓手保留。**不为了测试往产品代码里加全局** —— 那种钩子会一直留在
   * 生产包里，而且下一个人看不出它是给谁用的。 */
  const model = await evaluate(
    `JSON.stringify(Boolean(window.__scene?.getObjectByName("infernal-road-devourer-3d")))`
  );
  ok(model, "真模型在场景里", model ? "" : "构建时请用 --mode development，否则 __scene 会被摇掉");
  if (!model) cleanup(1);

  const capture = async () => {
    const shot = await send("Page.captureScreenshot", { format: "png" });
    return decodePng(Buffer.from(shot.data, "base64"));
  };
  const setVisible = (v) => evaluate(`(() => {
    const m = window.__scene.getObjectByName("infernal-road-devourer-3d");
    if (!m) return JSON.stringify(false);
    m.visible = ${v};
    return JSON.stringify(true);
  })()`);

  await setVisible(false);
  await sleep(900);           // 等几帧，让画面真的把它抹掉
  const without = await capture();
  await setVisible(true);
  await sleep(900);
  const shown = await capture();

  ok(navigations === navBefore, "测量期间页面没有重载", navigations === navBefore ? "" : `重载了 ${navigations - navBefore} 次，两张图不可比`);

  if (without.width !== shown.width || without.height !== shown.height) {
    ok(false, "两张截图尺寸一致");
    cleanup(1);
  }

  const W = without.width, H = without.height;
  let changed = 0, sumDelta = 0, peak = 0, sampled = 0;
  /* 只看上半屏。下半屏是路面和 HUD，那里的差异全是动画噪声
   * （灰烬在飘、装饰在摆），会把信号淹掉。 */
  for (let y = 0; y < Math.floor(H * 0.5); y += 2) {
    for (let x = 0; x < W; x += 2) {
      // decodePng 统一输出 RGBA，步长恒为 4
      const i = (y * W + x) * 4;
      const l0 = 0.2126 * without.data[i] + 0.7152 * without.data[i + 1] + 0.0722 * without.data[i + 2];
      const l1 = 0.2126 * shown.data[i] + 0.7152 * shown.data[i + 1] + 0.0722 * shown.data[i + 2];
      const d = Math.abs(l1 - l0);
      sampled += 1;
      if (d > 3) { changed += 1; sumDelta += d; }
      if (d > peak) peak = d;
    }
  }
  const pct = (changed / sampled) * 100;

  /* 两个门槛一起看 —— 只看占比会被"一大片几乎看不出的微弱变化"骗过去，
   * 只看峰值会被单个亮点骗过去。 */
  ok(
    pct >= 3 && peak >= 12,
    "在黑天空前读得出剪影",
    `上半屏 ${pct.toFixed(1)}% 像素改变 · 峰值差 ${peak.toFixed(0)} · 平均差 ${(changed ? sumDelta / changed : 0).toFixed(1)}`
  );

  console.log(
    FAIL.length
      ? `\n✗ ${FAIL.length} 条不符：${FAIL.join(" / ")}`
      : "\n✓ 魔神在黑天空前读得出剪影"
  );
  cleanup(FAIL.length ? 1 : 0);
}

main().catch((error) => {
  console.error("验证失败：", error.message);
  cleanup(1);
});
