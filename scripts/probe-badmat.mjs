/**
 * 找出场景里 material 为 undefined 的对象。
 *
 * three.js 的 compileAsync（着色器预热）会遍历所有材质，遇到 undefined 就抛
 * `Cannot read properties of undefined (reading 'isReady')` —— 堆栈全在
 * three 内部，指不出是**谁**的材质坏了。所以直接在运行时遍历场景反查。
 *
 * 用法: node scripts/probe-badmat.mjs [url] [等待秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5182/?scene=altar";
const WAIT_MS = Number(process.argv[3] || 24) * 1000;

const PROFILE = join(tmpdir(), "mecha-probe-badmat");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18884;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run",
  "--user-data-dir=" + PROFILE, "about:blank",
], { stdio: "ignore" });

let ws = null, nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

async function findPage() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error("等不到 CDP 端口");
}

const cleanup = (code) => {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(code);
};

/* 遍历整个场景，报告 material 缺失或数组里含空洞的对象。
   同时打印它的祖先链 —— 光有对象名往往认不出是谁建的。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const bad = [];
  let meshes = 0;
  root.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
    meshes += 1;
    const m = o.material;
    let why = null;
    if (m === undefined || m === null) why = "material 是 " + String(m);
    else if (Array.isArray(m)) {
      const holes = m.filter((x) => !x).length;
      if (holes) why = \`material 数组有 \${holes}/\${m.length} 个空洞\`;
    }
    if (!why) return;
    const chain = [];
    let p = o;
    while (p) { chain.push(p.name || p.type); p = p.parent; }
    bad.push({ name: o.name || "(无名)", type: o.type, why, chain: chain.reverse().join(" > "), visible: o.visible });
  });
  return JSON.stringify({ meshes, bad });
})()`;

try {
  const wsUrl = await findPage();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
  const out = JSON.parse(r.result.value);
  if (out.error) { console.log("✗ " + out.error); cleanup(1); }

  console.log(`\n场景里可绘制对象 ${out.meshes} 个`);
  if (!out.bad.length) {
    console.log("✓ 没有材质缺失的对象");
    cleanup(0);
  }
  console.log(`\n❌ ${out.bad.length} 个对象材质有问题：\n`);
  for (const b of out.bad) {
    console.log(`  ${b.type} "${b.name}"  visible=${b.visible}`);
    console.log(`    ${b.why}`);
    console.log(`    路径: ${b.chain}\n`);
  }
  cleanup(1);
} catch (error) {
  console.error("探测失败：", error.message);
  cleanup(1);
}
