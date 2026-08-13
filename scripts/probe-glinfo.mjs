/**
 * 报告无头 Chrome 拿到的是哪块 GPU，以及关键扩展在不在。
 *
 * 存在的理由：着色器编译慢到平均 695ms 一个时，第一件要排除的事是
 * **"这到底是不是真 GPU"**。软件光栅（SwiftShader）编译同样的着色器会慢一个
 * 数量级，把它当成真机数据去优化，改出来的东西在真机上可能毫无作用 ——
 * 前面已经在软件光栅的噪声上误判过一次（把基线波动当成"恶化到 27.7s"）。
 *
 * KHR_parallel_shader_compile 决定 renderer.compileAsync 是真异步还是
 * 退化成同步阻塞，直接影响预热策略是否有意义。
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18887;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--use-angle=default",
    "--enable-gpu",
    "--no-first-run",
    "--user-data-dir=" + join(tmpdir(), "mecha-glinfo"),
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
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res } = pending.get(m.id);
    pending.delete(m.id);
    res(m.result);
  }
});

await send("Runtime.enable");
const r = await send("Runtime.evaluate", {
  expression: `(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return "拿不到 webgl2";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    return JSON.stringify({
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      parallelCompile: !!gl.getExtension("KHR_parallel_shader_compile"),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    }, null, 2);
  })()`,
  returnByValue: true,
});
console.log(r.result.value);
try { ws.close(); } catch { /* 已关 */ }
chrome.kill();
