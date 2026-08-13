/**
 * 实机验证：后轮火痕在不在、会不会随行驶蔓延、停车后会不会自己烧完。
 *
 * 判据必须是**时间上**的（同敌人动画、场景摆动那两次）：
 * 一张静止的截图里，一条正在蔓延的痕迹和一条冻住的痕迹长得一模一样。
 *
 * 四条判据：
 *   A. 骑上车之后痕迹出现        —— visible && drawRange > 0
 *   B. 行驶时顶点在变            —— 两次采样的 position 缓冲不同
 *   C. 痕迹跟着后轮（不是车身）  —— 头部落点和后轮接地点的距离
 *   D. 停止落点后会自己熄灭      —— 放开油门若干秒后 visible 变 false
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-tiretrail.mjs [url]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { IN_FRAME_GAP } from "./lib/inframe-probe.mjs";

/* autoRide=1：角色加载完自动变形上车并自动驾驶。
   这是工程自带的公路压力测试入口 —— 比脚本自己按键可靠得多。
   （踩过的坑：Digit7 只在**已经在骑**时才响应，它是下车键；
     在人形态按它什么都不会发生，实测 morph 一直是 human。） */
const URL_ARG = process.argv[2] || "http://127.0.0.1:5173/?scene=highway&autoRide=1";
/* profile 和端口都带进程号：上一轮跑超时被杀掉时，残留的 chrome 会
   一直锁着固�� profile，之后每次新开都秒退，表现是「ws 是 null」。
   一次性目录 + 一次性端口，彻底避开这个坑。 */
const PROFILE = join(tmpdir(), `mecha-tiretrail-${process.pid}`);
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18900 + (process.pid % 90);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1400,800",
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

const KEY = {
  Digit7: { key: "7", vk: 55 },
  KeyW: { key: "w", vk: 87 },
  ShiftLeft: { key: "Shift", vk: 16 },
};

async function keyDown(code) {
  const k = KEY[code];
  await send("Input.dispatchKeyEvent", {
    type: "keyDown", code, key: k.key,
    windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, autoRepeat: false,
  });
}
async function keyUp(code) {
  const k = KEY[code];
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code, key: k.key,
    windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk,
  });
}

/* 采样火痕的状态。
   position 缓冲取前 24 个分量的和当指纹 —— 不需要逐点比，
   只要证明"顶点在变"。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "no __scene" });
  const trail = root.getObjectByName("tire-trail");
  if (!trail) return JSON.stringify({ error: "场景里没有 tire-trail" });
  const g = trail.geometry;
  const pos = g.attributes.position.array;
  let fingerprint = 0;
  for (let i = 0; i < 24 && i < pos.length; i++) fingerprint += pos[i];
  // 头部 = 最新落点（build 的最后一对顶点）
  const range = g.drawRange.count;
  const verts = range > 0 ? (range / 6) * 2 + 2 : 0;
  const headIdx = Math.max(0, (verts - 2)) * 3;
  const player = root.getObjectByName("mecha-root");
  const dbg = window.__dbg ?? {};
  /* 头部与后轮必须在**同一次 evaluate** 里取。
     分两次取的话，40 m/s 下两次采样之间车已经跑了几米，
     量出来的"偏差"全是采样延迟，不是真实误差 —— 判据会冤枉正确的代码。 */
  return JSON.stringify({
    visible: trail.visible,
    drawCount: range,
    fingerprint: Number(fingerprint.toFixed(4)),
    head: verts > 0 ? [pos[headIdx], pos[headIdx + 1], pos[headIdx + 2]] : null,
    first: verts > 0 ? [pos[0], pos[1], pos[2]] : null,
    player: player ? [player.position.x, player.position.y, player.position.z] : null,
    morphState: dbg.morph?.state ?? null,
    morphPlaying: dbg.morph?.playing ?? null,
    hasRearWheel: !!dbg.morph?.rearWheel,
    rearContact: (() => {
      const v = new window.__THREE.Vector3();
      const r = dbg.morph?.rearContact?.(v);
      return r ? [r.x, r.y, r.z] : null;
    })(),
  });
})()`;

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

const sample = async () => {
  const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
  return JSON.parse(r.result.value);
};

/* 在页面的 rAF 回调里量「同一帧」的头部与后轮距离。
   从外面用两次 evaluate 量是不行的：CDP 在帧与帧之间执行，
   40 m/s 下光是这点延迟就有好几米 —— 那是**测量方法**的误差，
   不是代码的误差，拿它当判据会去改一个没坏的东西。 */
const sampleInFrame = async () => {
  const r = await send("Runtime.evaluate", {
    expression: IN_FRAME_GAP,
    awaitPromise: true,
    returnByValue: true,
  });
  return JSON.parse(r.result.value);
};

console.log(`导航到 ${URL_ARG}…`);
await send("Page.navigate", { url: URL_ARG });
await sleep(16000);

/* **轮询等待，不用固定 sleep。**
   变形要懒加载 5.5MB 的模型再播一段动画，耗时随磁盘缓存和机器状态波动 ——
   实测同一条命令 20s 有时够、有时不够。固定等待会让判据时灵时不灵，
   那种脚本比没有脚本更糟：它会让你以为功能坏了，去改一个没坏的东西。 */
console.log("等自动巡行上车…");
let ready = false;
for (let i = 0; i < 60; i += 1) {
  const s = await sample();
  if (i % 5 === 0) console.log(`    [${i}s] morph=${s.morphState} playing=${s.morphPlaying} err=${s.error ?? "-"}`);
  if (s.morphState === "bike" && !s.morphPlaying) { ready = true; break; }
  await sleep(1000);
}
if (!ready) {
  console.log("✗ 等不到摩托形态（60s）");
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(1);
}
console.log("已上车，再跑 3s 让痕迹铺开…");
await sleep(3000);

const a = await sample();
if (a.error) { console.log("✗ " + a.error); try { ws.close(); } catch {} try { chrome.kill(); } catch {} process.exit(1); }
await sleep(900);
const b = await sample();

console.log("");
if (a.first && a.rearContact) {
  const d0 = Math.hypot(a.first[0]-a.rearContact[0], a.first[2]-a.rearContact[2]);
  const d1 = Math.hypot(a.head[0]-a.rearContact[0], a.head[2]-a.rearContact[2]);
  console.log(`  两端离后轮: 缓冲首 ${d0.toFixed(2)}m  缓冲尾 ${d1.toFixed(2)}m`);
}
console.log("  诊断: morph=" + a.morphState + " playing=" + a.morphPlaying +
  " 后轮节点=" + a.hasRearWheel + " 接地点=" + JSON.stringify(a.rearContact) +
  " 角色=" + JSON.stringify(a.player?.map(v=>Number(v.toFixed(2)))));
console.log("");
const present = a.visible && a.drawCount > 0;
const spreading = a.fingerprint !== b.fingerprint;
/* 判据是「头部落点 ≈ 后轮接地点」，不是「≈ 角色位置」——
   后者把车身到后轮的约 1m 偏移也算进误差里，判据本身就是错的。
   容差 1.5m：落点按 0.55m 间距离散化，再加高速下最多一帧的滞后。 */
const inFrame = await sampleInFrame();
const nearBike = inFrame.gap ?? NaN;
const attached = nearBike < 1.5;
// 火痕贴地：y 应该很小（落点抬了 0.035m）
const onGround = a.head ? Math.abs(a.head[1]) < 1.2 : false;

console.log(`  A 出现      visible=${a.visible} drawCount=${a.drawCount}   ${present ? "✓" : "✗"}`);
console.log(`  B 在蔓延    指纹 ${a.fingerprint} → ${b.fingerprint}   ${spreading ? "✓" : "✗ 顶点没变"}`);
console.log(`  C 跟着后轮  头部离后轮接地点 ${Number.isNaN(nearBike) ? "—" : nearBike.toFixed(2)}m   ${attached ? "✓" : "✗ 没跟上"}`);
console.log(`  D 贴地      头部 y=${a.head ? a.head[1].toFixed(3) : "—"}   ${onGround ? "✓" : "✗ 浮空"}`);

/* 自动巡行不会松油门，所以「会不会熄灭」改成直接验老化：
   把落点停掉（切回人形）之后痕迹应当自己烧完。
   Digit7 在骑乘状态下就是下车键。 */
console.log("");
/* 下车动画本身要播几秒，**期间车还在骑、还在落点**。
   直接等 5s 会量到「还在变多」，那是判据太急，不是代码冻住了。
   所以先轮询等回到人形，再等一个完整的 LIFETIME(2.6s) 看它烧完。 */
console.log("按 7 下车…");
await keyDown("Digit7"); await keyUp("Digit7");
let human = false;
for (let i = 0; i < 20; i += 1) {
  const s = await sample();
  if (s.morphState === "human" && !s.morphPlaying) { human = true; break; }
  await sleep(1000);
}
console.log(human ? "  已回到人形，等 4s 看痕迹烧完…" : "  ⚠ 没等到人形态");
const peak = (await sample()).drawCount;
await sleep(4000);
const c = await sample();
console.log("  下车后 morph=" + c.morphState + " playing=" + c.morphPlaying);
// 车还在滑行，所以只要求「点数在减少或已隐藏」
const fading = !c.visible || c.drawCount < peak;
console.log(`  E 会熄灭    visible=${c.visible} drawCount=${peak} → ${c.drawCount}   ${fading ? "✓" : "✗ 冻住了"}`);

const ok = present && spreading && attached && onGround && fading;
console.log("");
console.log(ok ? "✓ 火痕全部判据通过" : "✗ 有判据没过，见上表");
try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
process.exit(ok ? 0 : 1);
