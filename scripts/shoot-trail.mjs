/**
 * 专门给火痕拍照：**等到真的骑上车并跑起来**再抓帧。
 *
 * 为什么不用 shoot-stage.mjs：那个是固定等待秒数。摩托要懒加载 5.5MB
 * 再播一段变形动画，耗时随磁盘缓存波动 —— 实测同一条命令有时 26s 够、
 * 有时 40s 还在变形中，拍出来是一堆散件。固定等待在这里只会浪费轮次，
 * 而且容易让人误判成「火痕没做出来」。
 *
 * 所以轮询 morph 状态，到 bike 之后再跑几秒让痕迹铺开，然后才拍。
 *
 * 用法: node scripts/shoot-trail.mjs [输出文件] [骑行秒数]
 */

import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";

const OUT = resolve(process.argv[2] || "shot-trail.png");
const RIDE_SEC = Number(process.argv[3] || 6);
const URL = "http://127.0.0.1:5173/?scene=highway&autoRide=1";

const PROFILE = join(tmpdir(), `mecha-shoot-trail-${process.pid}`);
const PORT = 19000 + (process.pid % 90);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1600,900",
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

for (let i = 0; i < 40; i += 1) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === "page");
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
  } catch {}
  await sleep(250);
}
await new Promise((res, rej) => {
  ws.addEventListener("open", res, { once: true });
  ws.addEventListener("error", rej, { once: true });
});
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
  }
});

await send("Page.enable");
await send("Runtime.enable");
console.log(`导航到 ${URL}`);
await send("Page.navigate", { url: URL });

const state = async () => {
  const r = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      morph: window.__dbg?.morph?.state ?? null,
      playing: window.__dbg?.morph?.playing ?? null,
      trail: window.__scene?.getObjectByName("tire-trail")?.geometry?.drawRange?.count ?? 0,
    })`,
    returnByValue: true,
  });
  return JSON.parse(r.result.value);
};

console.log("等变形完成…");
let ok = false;
for (let i = 0; i < 90; i += 1) {
  const s = await state();
  if (i % 10 === 0) console.log(`  [${i}s] morph=${s.morph} playing=${s.playing} trail=${s.trail}`);
  if (s.morph === "bike" && !s.playing) { ok = true; break; }
  await sleep(1000);
}
if (!ok) {
  console.log("✗ 等不到摩托形态");
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(1);
}

console.log(`已上车，跑 ${RIDE_SEC}s 让火痕铺开…`);
await sleep(RIDE_SEC * 1000);
const final = await state();
console.log(`火痕索引数 ${final.trail}`);

/* 把镜头往后拉一点：默认越肩视角看不到车屁股后面的痕迹。
   拖鼠标 = 转视角（controller.js 听 pointer 事件）。 */
const x0 = 800;
const y0 = 450;
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y: y0, button: "left", buttons: 1, clickCount: 1 });
for (let i = 1; i <= 20; i += 1) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0 + (Number(process.argv[4] || 0) * i) / 20, y: y0 + 60 * i / 20, button: "left", buttons: 1 });
}
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x0, y: y0 + 60, button: "left", buttons: 0, clickCount: 1 });
await sleep(800);

const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(OUT, Buffer.from(shot.data, "base64"));
console.log(`✓ 截图写到 ${OUT}`);

try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
process.exit(0);
