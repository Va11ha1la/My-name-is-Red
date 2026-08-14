/** 诊断：页面到底起没起来。看 window.__scene、loading 元素、控制台异常。 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = join(tmpdir(), "diag-slam2");
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 18896;
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, "--enable-unsafe-swiftshader", "--disable-gpu", "--no-first-run", `--user-data-dir=${PROFILE}`, "about:blank"], { stdio: "ignore" });
let ws = null, id = 1;
const pend = new Map();
const send = (m, p = {}) => {
  const i = id++;
  ws.send(JSON.stringify({ id: i, method: m, params: p }));
  return new Promise((res, rej) => pend.set(i, { res, rej }));
};
let page = null;
for (let i = 0; i < 40 && !page; i++) {
  try { const l = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()); page = l.find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {}
  await sleep(250);
}
ws = new WebSocket(page);
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    const { res, rej } = pend.get(m.id);
    pend.delete(m.id);
    m.error ? rej(new Error(m.error.message)) : res(m.result);
  } else if (m.method === "Runtime.exceptionThrown") {
    console.log("!! EXCEPTION:", (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 400));
  } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    console.log("!! CONSOLE ERROR:", m.params.args.map((a) => a.value || a.description).join(" ").slice(0, 400));
  }
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
await send("Page.enable");
await send("Runtime.enable");
await send("Page.navigate", { url: "http://127.0.0.1:5192/?scene=altar&nowarm=1" });
for (const t of [10, 30, 60]) {
  await sleep(t * 1000);
  const r = await send("Runtime.evaluate", {
    expression: `JSON.stringify({ scene: typeof window.__scene, loading: document.querySelector('#loading')?.textContent ?? null, title: document.title, bodyLen: document.body?.innerHTML.length ?? 0 })`,
    returnByValue: true,
  });
  console.log(`t=${t}s`, r.result.value);
  const r2 = await send("Runtime.evaluate", {
    expression: `window.__scene ? JSON.stringify({ boss: window.__scene.getObjectByName('boss') !== null, objs: window.__scene.children.length }) : 'no scene'`,
    returnByValue: true,
  });
  console.log("   ", r2.result.value);
}
chrome.kill();
