import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 18898;
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, "--enable-unsafe-swiftshader", "--disable-gpu", "--no-first-run", `--user-data-dir=${join(tmpdir(), "d4")}`, "about:blank"], { stdio: "ignore" });
let ws = null, id = 1;
const pend = new Map();
const send = (m, p = {}) => { const i = id++; ws.send(JSON.stringify({ id: i, method: m, params: p })); return new Promise((res, rej) => pend.set(i, { res, rej })); };
let page = null;
for (let i = 0; i < 40 && !page; i++) { try { const l = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()); page = l.find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {} await sleep(250); }
ws = new WebSocket(page);
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
await send("Page.enable"); await send("Runtime.enable");
const target = "http://127.0.0.1:5192/?scene=altar&nowarm=1";
await send("Page.navigate", { url: target });
await sleep(5000);
const r = await send("Runtime.evaluate", { expression: `JSON.stringify({ href: location.href, ready: document.readyState, html: document.documentElement.outerHTML.slice(0, 300) })`, returnByValue: true });
console.log(r.result.value);
chrome.kill();
