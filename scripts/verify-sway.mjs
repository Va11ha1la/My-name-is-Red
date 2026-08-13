/**
 * 实机验证：普通场景里的悬挂件（钟 / 铁链 / 布幔 / 破旗 / 枯枝）在不在摆。
 *
 * 判据同 verify-enemy-motion.mjs：**截图分不出「在摆」和「焊死」**。
 * 隔一段时间采样两次，比对旋转有没有变。
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-sway.mjs [场景id...]     # 默认 belfry bridge bones
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const SCENES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["belfry", "bridge", "bones", "snowfield", "garden"];
const BASE = "http://127.0.0.1:5173/?scene=";
const WAIT_MS = 13000;

const PROFILE = join(tmpdir(), "mecha-sway-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18885;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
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

/* 采样：遍历 stage 组里所有 Group（模板实例都是 Group），
   记录带旋转的那些。sway 改的是 rotation.x / rotation.z。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "no __scene" });
  let stage = null;
  root.traverse((o) => { if (!stage && o.name?.startsWith("stage:")) stage = o; });
  if (!stage) return JSON.stringify({ error: "no stage group" });
  const out = [];
  for (const child of stage.children) {
    if (!child.isGroup) continue;
    out.push([Number(child.rotation.x.toFixed(6)), Number(child.rotation.z.toFixed(6))]);
  }
  return JSON.stringify({ name: stage.name, rots: out });
})()`;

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

const sample = async () => {
  const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
  return JSON.parse(r.result.value);
};

let allOk = true;
for (const scene of SCENES) {
  await send("Page.navigate", { url: BASE + scene });
  await sleep(WAIT_MS);

  const a = await sample();
  if (a.error) {
    console.log(`  ${scene.padEnd(10)} ✗ ${a.error}`);
    allOk = false;
    continue;
  }
  await sleep(650);
  const b = await sample();

  let moved = 0;
  for (let i = 0; i < Math.min(a.rots.length, b.rots.length); i += 1) {
    const dx = Math.abs(a.rots[i][0] - b.rots[i][0]);
    const dz = Math.abs(a.rots[i][1] - b.rots[i][1]);
    if (Math.max(dx, dz) > 1e-5) moved += 1;
  }
  const ok = moved > 0;
  if (!ok) allOk = false;
  console.log(
    `  ${scene.padEnd(10)} ${a.name.padEnd(16)} 件 ${String(a.rots.length).padStart(2)}` +
      `  在摆 ${String(moved).padStart(2)}  ${ok ? "✓" : "✗ 一个都没动"}`
  );
}

console.log("");
console.log(allOk ? "✓ 每个场景都有件在摆" : "✗ 有场景的件是静止的");
try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
process.exit(allOk ? 0 : 1);
