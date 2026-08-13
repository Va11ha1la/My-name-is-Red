/**
 * 读 three.js 自己的程序缓存，看 99 个着色器程序到底是什么。
 *
 * ── 为什么不用调用栈 ──
 * 上一版在 linkProgram 里抓 JS 栈，想知道"谁在建这些程序"。但 three.js 的
 * 程序创建全部发生在 renderer 内部的同一个函数里，栈顶永远是同一处 ——
 * 栈能回答"哪个模块调的"，回答不了**"为什么有这么多"**。
 *
 * 真正的答案在 renderer.info.programs：每个条目带 cacheKey，那串东西就是
 * 材质类型 + 全部 defines 的拼接。按它归类就能看出是
 *   材质种类真的多（几十种不同的 shader）
 * 还是
 *   同一材质被 defines 拆成几十个变体（比如 shadowmap / 骨骼数 / 贴图组合）
 * 这两种情况的修法完全不同。
 *
 * 用法: node scripts/probe-programs.mjs [url] [秒数]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5179/";
const WATCH_S = Number(process.argv[3] || 24);
const PROFILE = join(tmpdir(), "mecha-prog-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18889;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--use-angle=default",
    "--enable-gpu",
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
  await send("Page.navigate", { url: URL_ARG });
  console.log(`等 ${WATCH_S}s…`);
  await sleep(WATCH_S * 1000);

  /* renderer 没有直接暴露在 window 上，但 __scene 有（main.js 的 dev 抓手）。
   * 从场景反查不到 renderer，所以退一步：遍历所有材质，按「类型 + 关键开关」
   * 归类。这已经足够区分"种类多"和"变体多"了。 */
  const r = await send("Runtime.evaluate", {
    expression: `(() => {
      const scene = window.__scene;
      if (!scene) return JSON.stringify({ error: "没有 window.__scene" });
      const kinds = new Map();
      const seen = new Set();
      let meshes = 0;
      let skinned = 0;
      scene.traverse((o) => {
        if (!o.isMesh && !o.isPoints && !o.isLine) return;
        meshes += 1;
        if (o.isSkinnedMesh) skinned += 1;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m || seen.has(m.uuid)) continue;
          seen.add(m.uuid);
          // 影响 program 的关键开关（不是全部，但覆盖最常见的变体来源）
          const key = [
            m.type,
            o.isSkinnedMesh ? "skin" : "",
            m.map ? "map" : "",
            m.normalMap ? "norm" : "",
            m.emissiveMap ? "emis" : "",
            m.alphaMap ? "alpha" : "",
            m.transparent ? "transp" : "",
            m.vertexColors ? "vcol" : "",
            m.side === 2 ? "double" : "",
            m.blending === 2 ? "additive" : "",
            m.fog === false ? "nofog" : "",
          ].filter(Boolean).join("+");
          kinds.set(key, (kinds.get(key) ?? 0) + 1);
        }
      });
      return JSON.stringify({
        meshes, skinned,
        materials: seen.size,
        kinds: [...kinds.entries()].sort((a, b) => b[1] - a[1]),
      });
    })()`,
    returnByValue: true,
  });

  const data = JSON.parse(r.result.value);
  if (data.error) {
    console.log("✗", data.error);
    cleanup(1);
  }
  console.log(`\n场景里 ${data.meshes} 个可渲染对象（${data.skinned} 个蒙皮）· ${data.materials} 个不同材质实例\n`);
  console.log("按「材质类型 + 关键开关」归类（每一类至少一个 program）");
  for (const [key, n] of data.kinds) {
    console.log(`  ${String(n).padStart(3)} 个实例  ${key}`);
  }
  console.log(`\n共 ${data.kinds.length} 类。`);
  console.log(
    data.materials > data.kinds.length * 2
      ? `→ 材质实例(${data.materials}) 远多于类别(${data.kinds.length})：同类材质没共享，` +
        `但 three.js 按 program 去重，所以真正编译的接近类别数`
      : "→ 材质实例和类别数接近：每个材质基本都是独一份"
  );
  cleanup(0);
}

main().catch((e) => { console.error("失败：", e.message); cleanup(1); });
