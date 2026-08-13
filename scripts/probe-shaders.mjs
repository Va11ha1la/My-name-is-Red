/**
 * 统计开局到底编译了多少个着色器程序，以及它们属于谁。
 *
 * ── 为什么还要这一步 ──
 * profile 已经指到 onFirstUse（three.js 里"程序首次使用时编译"的钩子）在
 * npr.js:157 的 render 里花了 8 秒。但那只回答了"在哪一帧"，没回答
 * **"编译的是哪些材质、有多少个"** —— 而修法完全取决于后者：
 *   少数几个巨型 shader   → 预热它们
 *   几百个各不相同的材质  → 合并材质、共享 program
 * 猜错方向就会像上一轮那样，把编译成本换成渲染成本、越改越糟。
 *
 * 做法：拦 renderer.info.programs（three.js 自己维护的程序缓存），
 * 每 200ms 采一次数量，并在最后按 cacheKey 归类打印。
 *
 * 用法: node scripts/probe-shaders.mjs [url] [秒数] [--gpu]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5179/";
const WATCH_S = Number(process.argv[3] || 26);
const GPU = process.argv.includes("--gpu");
const PROFILE = join(tmpdir(), "mecha-shader-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18885;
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

  await send("Runtime.enable");
  await send("Page.enable");

  /* 挂钩必须在页面脚本之前 —— WebGLProgram 的构造要在第一个程序编译前就被包上。
   * 记录每个程序的编译**耗时**和它的 cacheKey 片段（材质类型 + defines）。 */
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__shaders = { list: [], patched: false };
      // three.js 的 WebGLProgram 是模块内部类，钩不到构造函数。
      // 改钩 WebGL 上下文的 linkProgram —— 那是每个 program 必经的一步。
      const patch = (proto) => {
        if (!proto || proto.__patched) return;
        proto.__patched = true;
        /* 只记**数量和时刻**，不量单个耗时。
         *
         * 第一版在 linkProgram 之后调 getProgramParameter(LINK_STATUS) 来
         * "量真实耗时" —— 那个调用会强制同步等待链接完成，于是把本来能并行
         * 编译的 66 个程序全部串行化，测出平均 695ms/个、累计 45.9s。
         * **测量手段污染了被测对象**：这台机器是 RTX 3070 且支持
         * KHR_parallel_shader_compile，真实编译是异步的，根本不长这样。
         *
         * 真正要回答的问题是"编译了多少个、挤在什么时候"，那两个不需要
         * 同步等待就能记。单个耗时交给 profile 的 onFirstUse 自采样。 */
        const orig = proto.linkProgram;
        proto.linkProgram = function (program) {
          /* 记 JS 调用栈：99 个程序对一个场景来说太多了，而"多"的成因只有
             两种 —— 材质种类真的多，或者同一材质被 defines 拆成了很多变体。
             栈能直接指出是谁在建它们。 */
          const stack = (new Error().stack || "").split("\\n").slice(1, 14)
            .map((l) => l.trim()).filter((l) => l.includes("/src/") || l.includes("three"))
            .slice(0, 4).join(" <- ");
          window.__shaders.list.push({ at: performance.now(), stack });
          return orig.call(this, program);
        };
      };
      patch(WebGL2RenderingContext.prototype);
      patch(WebGLRenderingContext.prototype);
    `,
  });

  await send("Page.navigate", { url: URL_ARG });
  console.log(`观察 ${WATCH_S}s…`);
  await sleep(WATCH_S * 1000);

  const r = await send("Runtime.evaluate", {
    expression: "JSON.stringify(window.__shaders.list)",
    returnByValue: true,
  });
  const list = JSON.parse(r.result.value ?? "[]");

  if (!list.length) {
    console.log("✗ 一个都没记到 —— 钩子可能没生效");
    cleanup(1);
  }

  console.log(`\n共编译 ${list.length} 个着色器程序（单个耗时看 profile 的 onFirstUse）\n`);

  // 按秒分桶，看编译集中在什么时候
  const buckets = new Map();
  for (const p of list) {
    const s = Math.floor(p.at / 1000);
    buckets.set(s, (buckets.get(s) ?? 0) + 1);
  }
  console.log("逐秒编译量（看它们挤在哪一段）");
  for (const [s, n] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    console.log(`  ${String(s).padStart(2)}s  ${String(n).padStart(3)} 个 ${"█".repeat(Math.min(50, n))}`);
  }
  const byStack = new Map();
  for (const p of list) byStack.set(p.stack || "(无栈)", (byStack.get(p.stack || "(无栈)") ?? 0) + 1);
  console.log("\n按创建位置归类（同一处建出很多个 = defines 变体爆炸）");
  for (const [stack, n] of [...byStack.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`  ${String(n).padStart(3)} 个  ${stack.slice(0, 150)}`);
  }

  const last = list[list.length - 1].at / 1000;
  console.log(
    `\n最后一个程序在 ${last.toFixed(1)}s 才编译` +
      ` —— 这个数越大，"跑一会又卡一下"就拖得越久`
  );
  cleanup(0);
}

main().catch((e) => { console.error("失败：", e.message); cleanup(1); });
