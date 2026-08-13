/**
 * 抓开局的 JS profile，按函数归因卡顿。
 *
 * ── 为什么不靠 probe-startup 的日志锚点 ──
 * 那个脚本能告诉你"7.88s 处卡了 4.22s，之前最后一条日志是 [room]"，但
 * "之前最后一条日志"只是**时间上相邻**，不等于**因果相关** —— 开局同时有
 * 五六件事在跑（GLB 解析、贴图上传、着色器编译、技能预热、NPR 首帧）。
 * 按相邻日志归因，很容易把锅扣到刚好打完日志的那个模块头上。
 *
 * profiler 直接给出每个函数占了多少自采样时间，这是因果，不是巧合。
 *
 * 用法: node scripts/profile-startup.mjs [url] [秒数]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5179/";
const WATCH_S = Number(process.argv[3] || 26);
const GPU = process.argv.includes("--gpu");
const PROFILE = join(tmpdir(), "mecha-prof-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18883;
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
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const cleanup = (code) => {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(code);
};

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
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  });

  await send("Page.enable");
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 200 });
  await send("Profiler.start");
  await send("Page.navigate", { url: URL_ARG });
  console.log(`采样 ${WATCH_S}s…`);
  await sleep(WATCH_S * 1000);
  const { profile } = await send("Profiler.stop");

  // 自采样时间：命中该节点自身的样本数 × 采样间隔
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const total = profile.samples.length;
  for (const id of profile.samples) self.set(id, (self.get(id) ?? 0) + 1);

  /* profile.startTime/endTime 的单位是**微秒**，不是毫秒。
   * 第一版按毫秒算，打出 20524958ms（5.7 小时）这种明显荒谬的数 ——
   * 排名仍然有效（排名只看样本计数），但绝对值毫无意义。
   * 一个荒谬到一眼能看出的错误反而是幸运的；差 2 倍的错误才危险。 */
  const spanSeconds = (profile.endTime - profile.startTime) / 1e6;
  const perSampleMs = (spanSeconds * 1000) / Math.max(1, total);

  const rows = [];
  for (const [id, count] of self) {
    const node = byId.get(id);
    if (!node) continue;
    const f = node.callFrame;
    const where = f.url ? f.url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] : "";
    rows.push({
      name: f.functionName || "(匿名)",
      where: `${where}:${f.lineNumber + 1}`,
      ms: count * perSampleMs,
    });
  }
  rows.sort((a, b) => b.ms - a.ms);

  console.log(`\n采样窗口 ${spanSeconds.toFixed(1)}s · 样本 ${total} · 每样本 ${perSampleMs.toFixed(2)}ms\n`);
  console.log("自采样耗时最高的 22 个函数（这是因果归因，不是时间相邻）");
  for (const r of rows.slice(0, 22)) {
    if (r.ms < 30) break;
    console.log(`  ${r.ms.toFixed(0).padStart(6)}ms  ${r.name.padEnd(28)} ${r.where}`);
  }

  // 按文件汇总，看哪个模块整体最贵
  const byFile = new Map();
  for (const r of rows) {
    const file = r.where.split(":")[0] || "(引擎/原生)";
    byFile.set(file, (byFile.get(file) ?? 0) + r.ms);
  }
  console.log("\n按文件汇总");
  for (const [file, ms] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14)) {
    if (ms < 50) break;
    console.log(`  ${ms.toFixed(0).padStart(6)}ms  ${file}`);
  }

  /* 谁在调 onFirstUse —— 自采样只说"着色器编译很贵"，不说**谁的**着色器。
   * 沿 parent 链往上找第一个属于 /src/ 的调用者，那才是可以动手的地方。 */
  const parentOf = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parentOf.set(c, n.id);
  const blame = new Map();
  for (const [id, count] of self) {
    const node = byId.get(id);
    if (!node || node.callFrame.functionName !== "onFirstUse") continue;
    let cur = parentOf.get(id);
    let owner = "(找不到 /src/ 调用者)";
    let hops = 0;
    while (cur !== undefined && hops < 40) {
      const f = byId.get(cur)?.callFrame;
      if (f?.url?.includes("/src/")) {
        owner = `${f.functionName || "(匿名)"} ${f.url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]}:${f.lineNumber + 1}`;
        break;
      }
      cur = parentOf.get(cur);
      hops += 1;
    }
    blame.set(owner, (blame.get(owner) ?? 0) + count * perSampleMs);
  }
  console.log("\n着色器编译（onFirstUse）按 /src/ 调用方归因");
  for (const [owner, ms] of [...blame.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${ms.toFixed(0).padStart(6)}ms  ${owner}`);
  }
  cleanup(0);
}

main().catch((e) => { console.error("失败：", e.message); cleanup(1); });
