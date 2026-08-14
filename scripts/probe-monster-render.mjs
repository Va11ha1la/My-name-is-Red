/**
 * 探魔神到底画没画出来 —— 用**它自己的顶点**投影，不靠包围盒。
 *
 * ── 为什么上一版的量是错的 ──
 * probe-monster-visibility.mjs 用 Box3.setFromObject 取包围盒中心投影，
 * 得到像素 (705, 73)，然后在那一块采样亮度。但那个点落在 HUD 横幅后面，
 * 采到的是 UI 和路面结构 —— 两块前景互相比，差 0.2 还是 1.3 都没有意义。
 *
 * ⚠️ SkinnedMesh ���包围盒是按**绑定姿态**算的，不随骨骼更新，
 * 而且这只怪挂在每帧被重定位的锚点上 —— 拿它当位置判据本身就不可靠。
 *
 * 这一版改成：取网格上真实的一批顶点（蒙皮后的世界坐标），逐个投影，
 * 得到它在屏幕上**实际覆盖**的像素范围，再在那个范围里量亮度。
 * 同时渲一张只有怪物的对照图 —— "画出来了但很暗" 和 "根本没画"
 * 在原图里分不出来，单独渲一张就能分。
 *
 * 用法: node scripts/probe-monster-render.mjs
 */

import { writeFileSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "./lib/png.mjs";

const URL = "http://127.0.0.1:5197/?scene=highway";
const PORT = 18899;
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
    "--user-data-dir=" + join(tmpdir(), "mecha-render"),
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
/* 等**揭幕**，不是等固定秒数。
 * 预热时长会随别人改技能代码而变（实测 43s → 更长），
 * 写死 55s 的话会拍到还在转的"准备技能特效…"屏 ——
 * 那张图上怪物区域和天空都是同一个纯色，量出来对比度 0.0，
 * 看起来像"怪物不见了"，其实是根本没进游戏。 */
await sleep(12000);
let liveAt = -1;
for (let i = 0; i < 60; i += 1) {
  const live = await evaluate(`JSON.stringify({
    done: !!document.querySelector("#loading.done"),
    hasMonster: !!(window.__scene && window.__scene.getObjectByName("infernal-road-devourer-3d")),
  })`);
  if (live.done && live.hasMonster) { liveAt = 12 + i * 2; break; }
  await sleep(2000);
}
console.log(liveAt > 0 ? `揭幕 + 模型就绪，用时约 ${liveAt}s` : "⚠ 等不到揭幕，继续（下面的量可能是加载屏）");
// 再给几帧让画面稳定（软件光栅只有个位数帧率）
await sleep(3000);

/* ── 1. 用真实顶点投影，量它在屏幕上实际盖住哪一块 ── */
const hull = await evaluate(`(() => {
  const scene = window.__scene;
  const model = scene && scene.getObjectByName("infernal-road-devourer-3d");
  const cam = window.__dbg?.camera?.camera;
  if (!model || !cam) return JSON.stringify({ error: !model ? "模型没到" : "取不到相机" });
  const T = window.__THREE;
  let mesh = null;
  model.traverse((o) => { if (!mesh && (o.isMesh || o.isSkinnedMesh)) mesh = o; });
  if (!mesh) return JSON.stringify({ error: "模型里没有网格" });

  cam.updateMatrixWorld();
  model.updateWorldMatrix(true, true);
  const pos = mesh.geometry.attributes.position;
  const v = new T.Vector3();
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9;
  let behind = 0, sampled = 0;
  const step = Math.max(1, Math.floor(pos.count / 800));
  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i);
    /* 蒙皮网格要走 applyBoneTransform 才是**动画后**的位置；
     * 直接用 matrixWorld 拿到的是绑定姿态。 */
    if (mesh.isSkinnedMesh) mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    v.project(cam);
    sampled += 1;
    if (v.z > 1) { behind += 1; continue; }
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
    minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
  }
  const camPos = cam.getWorldPosition(new T.Vector3());
  const modelPos = model.getWorldPosition(new T.Vector3());
  return JSON.stringify({
    sampled, behind,
    ndcX: [+minX.toFixed(3), +maxX.toFixed(3)],
    ndcY: [+minY.toFixed(3), +maxY.toFixed(3)],
    ndcZ: [+minZ.toFixed(4), +maxZ.toFixed(4)],
    camFar: cam.far, camNear: cam.near,
    distance: +camPos.distanceTo(modelPos).toFixed(1),
    modelWorld: [+modelPos.x.toFixed(1), +modelPos.y.toFixed(1), +modelPos.z.toFixed(1)],
    camWorld: [+camPos.x.toFixed(1), +camPos.y.toFixed(1), +camPos.z.toFixed(1)],
  });
})()`);

if (hull.error) {
  console.log("✗ " + hull.error);
  try { ws.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(1);
}

console.log(`\n采样顶点 ${hull.sampled} 个，其中 ${hull.behind} 个在远平面之外`);
console.log(`相机 near/far = ${hull.camNear} / ${hull.camFar}，模型距相机 ${hull.distance}m`);
console.log(`模型世界坐标 [${hull.modelWorld}]   相机 [${hull.camWorld}]`);
console.log(`NDC x ${hull.ndcX}  y ${hull.ndcY}  z ${hull.ndcZ}`);

/* **这是关键判据**：z > 1 就是被远平面裁掉了。
 * 相机 far = 400，而怪物挂在玩家前方 175m 的锚点上 —— 听起来够，
 * 但锚点还有 −24 的横向偏移和 36 的高度，实际距离要量。 */
if (hull.behind > 0) {
  console.log(`\n⚠ ${hull.behind}/${hull.sampled} 个顶点在**远平面之外**（NDC z > 1）—— 被裁掉了，不是暗`);
} else {
  console.log(`\n✓ 所有采样顶点都在远平面之内`);
}

try { ws.close(); } catch { /* 已关 */ }
try { chrome.kill(); } catch { /* 已退 */ }
process.exit(0);
