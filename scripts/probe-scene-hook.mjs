/**
 * 一次性诊断：页面上到底有没有 window.__scene，以及有没有抛异常。
 *
 * 「验证脚本报找不到抓手」有两种成因：抓手真没挂上，或者页面根本没跑起来
 * （import 报错、模块 404）。两者在验证脚本里长得一模一样，
 * 所以要一个只回答「页面现在什么状态」的探针，不做任何判定。
 *
 * 用法: node scripts/probe-scene-hook.mjs <url> [等待秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5173/";
const WAIT_MS = Number(process.argv[3] || 16) * 1000;
const PORT = 18883;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1200,700",
    "--no-first-run",
    "--user-data-dir=" + join(tmpdir(), "mecha-probe-scene"),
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

for (let i = 0; i < 40; i += 1) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === "page");
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl);
      break;
    }
  } catch {}
  await sleep(250);
}

await new Promise((res, rej) => {
  ws.addEventListener("open", res, { once: true });
  ws.addEventListener("error", rej, { once: true });
});

const logs = [];
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    return;
  }
  if (msg.method === "Runtime.exceptionThrown") {
    logs.push("[exception] " + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
  }
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    logs.push("[console.error] " + (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
  }
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
    logs.push("[log] " + msg.params.entry.text);
  }
});

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Page.navigate", { url: URL_ARG });
await sleep(WAIT_MS);

const r = await send("Runtime.evaluate", {
  expression: `JSON.stringify({
    hasScene: typeof window.__scene,
    hasTHREE: typeof window.__THREE,
    hooks: Object.keys(window).filter((k) => k.startsWith("__")),
    loading: document.getElementById("loading")?.textContent ?? null,
    canvas: !!document.querySelector("#stage canvas"),
  })`,
  returnByValue: true,
});
console.log("探针: " + r.result.value);
if (logs.length) {
  console.log("错误:");
  for (const l of logs.slice(0, 10)) console.log("  " + l);
} else {
  console.log("错误: 无");
}

try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
process.exit(0);
