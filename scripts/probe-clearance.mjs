/**
 * 探针：终章大结算为什么不出现。
 *
 * 采样 clearance 元素的存在、class、计算样式和分数文本，
 * 以及 run.cleared / clearanceOpen 两个状态位。
 *
 * 用法: node scripts/probe-clearance.mjs <url>
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5176/?clearance=1";
const PROFILE = join(tmpdir(), "mecha-probe-clearance");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18890;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu",
  "--window-size=1280,720", "--no-first-run",
  "--user-data-dir=" + PROFILE, "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (m, p = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method: m, params: p }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const done = (c) => {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(c);
};

let wsUrl = null;
for (let i = 0; i < 40 && !wsUrl; i += 1) {
  try {
    const l = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    wsUrl = l.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
  } catch { /* 端口还没起 */ }
  if (!wsUrl) await sleep(250);
}
if (!wsUrl) { console.error("等不到 CDP"); done(2); }

const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r));

const errs = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    errs.push(d.exception?.description ?? d.text);
  }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    errs.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
  }
});

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: URL_ARG });

const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return "EVAL_ERR: " + (r.exceptionDetails.exception?.description ?? "");
  return r.result?.value;
};

const SNAP = `JSON.stringify({
  char: Boolean(window.__dbg?.character),
  open: window.__dbg?.clearanceOpen ?? null,
  cleared: window.__campaign?.cleared ?? null,
  el: Boolean(document.getElementById("clearance")),
  on: document.getElementById("clearance")?.classList.contains("on") ?? null,
  bodyCls: document.body.classList.contains("clearance-open"),
  style: (() => {
    const e = document.getElementById("clearance");
    if (!e) return null;
    const s = getComputedStyle(e);
    return s.display + " op=" + s.opacity + " z=" + s.zIndex + " vis=" + s.visibility;
  })(),
  rect: (() => {
    const e = document.getElementById("clearance");
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return Math.round(r.width) + "x" + Math.round(r.height);
  })(),
  score: document.querySelector("#clearance [data-score]")?.textContent ?? null,
  report: (() => { try { return JSON.stringify(window.__dbg?.clearance ?? null); } catch (e) { return "ERR " + e.message; } })(),
})`;

let last = null;
for (let i = 0; i < 70; i += 1) {
  await sleep(1000);
  const s = await ev(SNAP);
  last = s;
  if (i % 5 === 0) console.log(`${i}s`, s);
  const p = typeof s === "string" && s.startsWith("{") ? JSON.parse(s) : null;
  if (p?.char && i >= 12) break;
}
console.log("最终:", last);
console.log("异常:", errs.slice(0, 6));
done(0);
