/**
 * 探针：Boss 在运行时的骨骼缩放到底生效了没有。
 *
 * verify-boss.mjs 报「重塑没生效：一根缩放骨骼都没有」，但 Node 里查过
 * reshape 里的骨骼名在 GLB 中全部存在 —— 两边说法矛盾，必须直接看运行时。
 *
 * 用法: node scripts/probe-boss-bones.mjs [url] [等待秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5182/?scene=arena";
const WAIT_MS = Number(process.argv[3] || 50) * 1000;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18890;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu",
  "--window-size=1280,720", "--no-first-run",
  "--user-data-dir=" + join(tmpdir(), "probe-boss-bones"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

const PROBE = `(() => {
  const NAMES=["R_Hand","L_Hand","R_Foot","L_Foot","Head","Hip","R_Upperarm"];
  const b = window.__scene && window.__scene.getObjectByName("boss");
  if (!b) return JSON.stringify({ error: "场景里没有 boss" });
  let bones = 0, objs = 0;
  const types = {};
  const scaled = [];
  const sample = [];
  b.traverse((o) => {
    objs++;
    types[o.type] = (types[o.type] || 0) + 1;
    if (!o.isBone) return;
    bones++;
    const s = o.scale;
    if (sample.length < 6) sample.push(o.name + " = " + [s.x, s.y, s.z].map((v) => v.toFixed(3)).join("/"));
    if (Math.abs(s.x - 1) > 1e-4 || Math.abs(s.y - 1) > 1e-4 || Math.abs(s.z - 1) > 1e-4) {
      scaled.push(o.name + " = " + [s.x, s.y, s.z].map((v) => v.toFixed(2)).join("/"));
    }
  });
  return JSON.stringify({
    bones, objs, types,
    scaledCount: scaled.length,
    scaled: scaled.slice(0, 10),
    sample,
    specName: b.userData.bossName || null,
    targetHeight: b.userData.targetHeight || null,
    motion: b.userData.motion || null,
    pos: (()=>{const out={};b.traverse(o=>{if(o.isBone&&NAMES.includes(o.name)){const w=o.getWorldPosition(new window.__THREE.Vector3());out[o.name]=[w.x,w.y,w.z].map(v=>v.toFixed(4)).join(",");}});return out;})(),
  });
})()`;

try {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch {}
    await sleep(250);
  }
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const sample = async () => JSON.parse((await send("Runtime.evaluate", { expression: PROBE, returnByValue: true })).result.value);
  const a = await sample();
  await sleep(900);
  const b = await sample();
  if (a.error) { console.log(a.error); }
  else {
    console.log(`Boss: ${a.specName}  motion ${a.motion} -> ${b.motion}  缩放骨骼 ${a.scaledCount}`);
    console.log("骨骼 0.9 秒内的世界位移：");
    for (const k of Object.keys(a.pos || {})) {
      const p1 = (a.pos[k] || "").split(",").map(Number);
      const p2 = (b.pos[k] || "").split(",").map(Number);
      const d = Math.hypot(p2[0]-p1[0], p2[1]-p1[1], p2[2]-p1[2]);
      console.log(`  ${k.padEnd(12)} ${d.toFixed(5)}  ${d > 0.002 ? "在动" : "静止"}`);
    }
  }
} catch (error) {
  console.error("探测失败:", error.message);
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(0);
}
