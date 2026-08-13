/**
 * 探远景魔神在画面上到底读不读得出来。
 *
 * ── 为什么要单独探 ──
 * 贴片版的怪物用的是 monsterBone（骨白）角冠 + monsterRed（朱红）独眼，
 * 那两个颜色在纯黑天空前是**自带对比度**的。
 * 换成真模型之后主体是深灰黑漆 —— 在同样的黑天空前可能整个糊掉。
 *
 * 这件事**截图看不出来**：缩略图里"怪物在那儿但很暗"和"怪物没渲染出来"
 * 长得一模一样，而两者的处理完全不同（一个是调亮度，一个是查加载）。
 *
 * 所以量三个东西：
 *   1. 模型投影到屏幕的位置 —— 在不在视野里
 *   2. 模型占屏幕的比例 —— 够不够大
 *   3. 那块区域的实际像素亮度 —— 和周围黑天空比，对比度够不够
 *
 * 第 3 条必须从**真实截图**解码，不能在页面里 drawImage 读回来 ——
 * 渲染器没开 preserveDrawingBuffer，那样读永远是空图（见 lib/png.mjs 的教训）。
 *
 * 用法: node scripts/probe-monster-visibility.mjs
 */

import { writeFileSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "./lib/png.mjs";

const URL = "http://127.0.0.1:5197/?scene=highway";
const OUT = "tmp/boss/monster-visibility.png";
const PORT = 18897;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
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
    "--user-data-dir=" + join(tmpdir(), "mecha-vis"),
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
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return JSON.parse(r.result.value);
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
});

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: URL });
console.log("等 55s（软件光栅下预热就要 43s）…");
await sleep(55000);

/* ── 1 & 2. 投影位置和屏占比 ── */
const proj = await evaluate(`(() => {
  const scene = window.__scene;
  const model = scene && scene.getObjectByName("infernal-road-devourer-3d");
  const cam = window.__dbg?.camera?.camera;
  if (!model || !cam) return JSON.stringify({ error: !model ? "模型没到" : "取不到相机" });
  const T = window.__THREE;
  const box = new T.Box3().setFromObject(model);
  const c = box.getCenter(new T.Vector3());
  const size = box.getSize(new T.Vector3());
  cam.updateMatrixWorld();
  const ndc = c.clone().project(cam);
  // 上下边缘各投一次，量它在屏幕上有多高
  const top = new T.Vector3(c.x, box.max.y, c.z).project(cam);
  const bot = new T.Vector3(c.x, box.min.y, c.z).project(cam);
  return JSON.stringify({
    ndc: [+ndc.x.toFixed(3), +ndc.y.toFixed(3), +ndc.z.toFixed(3)],
    screenHeightPct: +(Math.abs(top.y - bot.y) * 50).toFixed(1),
    worldSize: [+size.x.toFixed(1), +size.y.toFixed(1), +size.z.toFixed(1)],
    distance: +c.distanceTo(cam.getWorldPosition(new T.Vector3())).toFixed(1),
    onScreen: Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z < 1,
  });
})()`);

if (proj.error) {
  console.log("✗ " + proj.error);
  /* 报"模型没到"之前先分清是**真没到**还是**取不到相机** ——
   * 两者在这一行输出里长得一样，但一个是加载问题、一个是探��写错了。 */
  const why = await evaluate(`(() => {
    const scene = window.__scene;
    const names = [];
    scene && scene.traverse((o) => { if (/devourer|sky-anchor/.test(o.name)) names.push(o.name + (o.visible ? "" : "(隐藏)")); });
    return JSON.stringify({
      hasScene: Boolean(scene),
      found: names,
      dbgKeys: Object.keys(window.__dbg || {}),
      camType: window.__dbg?.camera ? Object.keys(window.__dbg.camera).slice(0, 12) : null,
    });
  })()`);
  console.log("  场景里的相关节点:", why.found.join(", ") || "(一个都没有)");
  console.log("  __scene 存在:", why.hasScene, " __dbg 字段数:", why.dbgKeys.length);
  const pageState = await evaluate(`JSON.stringify({
    url: location.href,
    loadingText: (document.getElementById("loading")||{}).textContent || null,
    loadingDone: (document.getElementById("loading")||{}).className || null,
    sceneChildren: window.__scene ? window.__scene.children.length : -1,
  })`);
  console.log("  页面状态:", JSON.stringify(pageState));
  console.log("  __dbg.camera 的字段:", why.camType ? why.camType.join(",") : "取不到");
  try { ws.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(1);
}

console.log(`\n模型世界尺寸 ${proj.worldSize.join(" × ")}m · 距相机 ${proj.distance}m`);
console.log(`屏幕 NDC [${proj.ndc.join(", ")}]  ${proj.onScreen ? "在视野内" : "✗ 在视野外"}`);
console.log(`占屏幕高度 ${proj.screenHeightPct}%`);

/* ── 2.5 材质状态 ──
 * 对比度为 0 有两种完全不同的成因，而截图里长得一样：
 *   a. 模型渲染了但太暗（材质/光照问题）
 *   b. 模型根本没画（被剔除 / 被雾吞 / 深度裁掉）
 * 量材质和可见性能把两者分开。 */
const mat = await evaluate(`(() => {
  const model = window.__scene.getObjectByName("infernal-road-devourer-3d");
  const out = [];
  model.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    const m = o.material;
    out.push({
      type: m.type,
      color: "#" + m.color.getHexString(),
      emissive: m.emissive ? "#" + m.emissive.getHexString() : null,
      hasMap: Boolean(m.map),
      fog: m.fog,
      visible: o.visible,
      frustumCulled: o.frustumCulled,
      inFrustum: true,
      metalness: m.metalness, roughness: m.roughness,
      opacity: m.opacity, transparent: m.transparent,
    });
  });
  return JSON.stringify({ meshes: out, modelVisible: model.visible, parentVisible: model.parent ? model.parent.visible : null });
})()`);
console.log("\n材质状态：");
console.log("  模型 visible=" + mat.modelVisible + " 父节点 visible=" + mat.parentVisible);
for (const m of mat.meshes) {
  console.log(`  ${m.type} color=${m.color} emissive=${m.emissive} map=${m.hasMap} fog=${m.fog} metal=${m.metalness} rough=${m.roughness} visible=${m.visible} culled=${m.frustumCulled}`);
}

/* ── 3. 实际像素亮度 ── */
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(OUT, Buffer.from(shot.data, "base64"));
const png = decodePng(readFileSync(OUT));
const W = png.width, H = png.height;
// NDC → 像素。NDC 的 y 朝上，像素的 y 朝下
const cx = Math.round((proj.ndc[0] * 0.5 + 0.5) * W);
const cy = Math.round((1 - (proj.ndc[1] * 0.5 + 0.5)) * H);
const halfBox = Math.max(8, Math.round((proj.screenHeightPct / 100) * H * 0.35));

function regionStats(x0, y0, x1, y1) {
  let sum = 0, max = 0, n = 0;
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y += 1) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x += 1) {
      // decodePng 统一输出 RGBA，步长恒为 4（不是源图的通道数）
      const i = (y * W + x) * 4;
      const lum = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
      sum += lum;
      if (lum > max) max = lum;
      n += 1;
    }
  }
  return { mean: n ? sum / n : 0, max, n };
}

const on = regionStats(cx - halfBox, cy - halfBox, cx + halfBox, cy + halfBox);
// 参照：怪物左边同样大小的一块天空
const off = regionStats(cx - halfBox * 4, cy - halfBox, cx - halfBox * 2, cy + halfBox);

console.log(`\n像素中心 (${cx}, ${cy}) · 采样半边 ${halfBox}px`);
console.log(`怪物区域   亮度均值 ${on.mean.toFixed(1)}  峰值 ${on.max.toFixed(0)}`);
console.log(`旁边天空   亮度均值 ${off.mean.toFixed(1)}  峰值 ${off.max.toFixed(0)}`);
console.log(`对比度差   ${(on.mean - off.mean).toFixed(1)}`);
console.log(`\n截图 ${OUT}`);

try { ws.close(); } catch { /* 已关 */ }
try { chrome.kill(); } catch { /* 已退 */ }
process.exit(0);
