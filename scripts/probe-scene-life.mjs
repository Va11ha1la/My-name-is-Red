/**
 * 探 window.__scene 什么时候消失。
 *
 * verify-monster-model.mjs 的激光判据三次里挂了两次，报
 * `Cannot read properties of undefined (reading 'getObjectByName')` ——
 * 也就是取值那一刻 window.__scene 是 undefined。
 *
 * 间歇性失败有两类完全不同的成因，而它们在报错里长得一模一样：
 *   1. 页面重新导航 / 执行上下文被销毁 → 全局对象整个没了
 *   2. 代码里某处把 __scene 清了 / 场景切换时重建
 * 判据必须能把两者分开，所以这里同时订阅 Page.frameNavigated、
 * Runtime.executionContextDestroyed，和每秒采一次 typeof window.__scene。
 *
 * 用法: node scripts/probe-scene-life.mjs
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 18895;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1200,700",
    "--no-first-run",
    "--user-data-dir=" + join(tmpdir(), "mecha-life"),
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

let wsUrl = null;
for (let i = 0; i < 40 && !wsUrl; i += 1) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
  } catch { /* 端口还没起 */ }
  if (!wsUrl) await sleep(250);
}

const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r));
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
  if (msg.method === "Page.frameNavigated") console.log("  [导航]", msg.params.frame.url);
  if (msg.method === "Page.loadEventFired") console.log("  [load 事件]");
  if (msg.method === "Runtime.executionContextDestroyed") console.log("  [执行上下文销毁]", JSON.stringify(msg.params));
  if (msg.method === "Runtime.executionContextCreated") {
    console.log("  [执行上下文创建]", msg.params.context.origin, msg.params.context.name);
  }
  if (msg.method === "Runtime.exceptionThrown") {
    console.log("  [异常]", (msg.params.exceptionDetails.text ?? "").slice(0, 110));
  }
});

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: "http://127.0.0.1:5197/?scene=highway" });
await new Promise(r=>setTimeout(r,16000));
console.log("--- 直接问 morph 的状态 ---");
const r=await send("Runtime.evaluate",{expression:'(async()=>{const m=window.__dbg?.morph;if(!m)return JSON.stringify({no:"morph"});const before={state:m.state,loaded:m.loaded,playing:m.playing,straighten:m.straighten};const ok=await m.load();return JSON.stringify({before,loadOk:ok,after:{state:m.state,loaded:m.loaded,playing:m.playing,straighten:m.straighten}})})()',returnByValue:true,awaitPromise:true});
console.log("  morph:", r.result.value);
const t=await send("Runtime.evaluate",{expression:'(()=>{const m=window.__dbg?.morph;const c=window.__dbg?.character;if(!m||!c)return JSON.stringify({no:1});const ok=m.trigger(c,"toBike");return JSON.stringify({triggerOk:ok,state:m.state,playing:m.playing})})()',returnByValue:true});
console.log("  trigger:", t.result.value);
await new Promise(r=>setTimeout(r,60));
await send("Input.dispatchKeyEvent",{type:"keyUp",code:"Digit7",key:"7",windowsVirtualKeyCode:55,nativeVirtualKeyCode:55});

for (let i = 0; i < 40; i += 1) {
  await sleep(1000);
  try {
    const r = await send("Runtime.evaluate", {
      expression: `JSON.stringify({s: typeof window.__scene, morph: window.__dbg?.morph?.state ?? "no-morph", keys: (window.__keyseen||[]).join("/"), veh: window.__dbg?.vehicle ? +window.__dbg.vehicle.speed.toFixed(1) : null, beam: !!window.__scene?.getObjectByName("monster-laser-beam")?.visible, hand: !!window.__scene?.getObjectByName("monster-giant-hand")?.visible, t: Math.round(performance.now()/1000)})`,
      returnByValue: true,
    });
    const v = JSON.parse(r.result.value);
    console.log(`${i}s  scene=${v.s} morph=${v.morph} 收到按键=[${v.keys}] speed=${v.veh} beam=${v.beam} hand=${v.hand}`);
  } catch (error) {
    console.log(`${i}s  evaluate 失败: ${error.message.slice(0, 100)}`);
  }
}

try { ws.close(); } catch { /* 已关 */ }
try { chrome.kill(); } catch { /* 已退 */ }
process.exit(0);
