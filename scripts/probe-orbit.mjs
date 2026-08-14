/**
 * 诊断自动走位的意图分解：**切向到底有没有出力**。
 *
 * ── 为什么需要这个 ──
 * 实测战斗覆盖范围是 6.4 × 18.1m —— 一条直线，不是一个圆。
 * 但把环绕速度从 0.55 提到 1.0 之后**没有任何变化**，说明瓶颈不在
 * 那个常量上。而 `intent` 是一个相机相对的二维向量，光看它的 x/y
 * 分不出「在绕」还是「在退」—— 必须转回世界系再按径向/切向分解。
 *
 * 这正是那种「画面上不像 bug」的问题：角色确实在动、镜头确实锁着，
 * 只有把数字打出来才看得见切向恒为 0。
 *
 * 用法: node scripts/probe-orbit.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18913;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "probe-orbit"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    setTimeout(() => { if (pending.delete(id)) rej(new Error(`CDP 超时: ${method}`)); }, 120000);
  });
};
const evaluate = async (e) =>
  (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result.value;

/* 把 intent（相机相对）转回世界系，再分解成径向 / 切向。
   径向 = 沿「玩家→Boss」，正 = 在靠近
   切向 = 垂直于连线，非 0 = 真的在绕 */
const PROBE = `JSON.stringify((() => {
  const d = window.__dbg;
  const a = d.autopilot, b = d.boss, c = d.character;
  if (!a || !b || !c) return { pending: true };
  const dx = b.position.x - c.position.x, dz = b.position.z - c.position.z;
  const dist = Math.hypot(dx, dz) || 1e-6;
  const toX = dx / dist, toZ = dz / dist;
  const orbX = -toZ, orbZ = toX;
  /* intent 是相机相对的：character.update 用 moveYaw 把它转到世界。
     这里做同一个正变换，才能和 Boss 的方位比较。 */
  const my = d.camera.moveYaw, s = Math.sin(my), co = Math.cos(my);
  const ix = a.intent.x, iy = a.intent.y;
  const wx = ix * co + iy * s;
  const wz = -ix * s + iy * co;
  return {
    ix: +ix.toFixed(2), iy: +iy.toFixed(2), len: +Math.hypot(ix, iy).toFixed(2),
    tan: +(wx * orbX + wz * orbZ).toFixed(2),
    rad: +(wx * toX + wz * toZ).toFixed(2),
    dist: +dist.toFixed(1), spd: +(c.speed ?? 0).toFixed(2),
    bs: b.state, ideal: +(a.ideal ?? 0).toFixed(1), drift: a.drift,
  };
})())`;

try {
  for (let i = 0; i < 40; i += 1) {
    try {
      const l = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const p = l.find((t) => t.type === "page");
      if (p?.webSocketDebuggerUrl) { ws = new WebSocket(p.webSocketDebuggerUrl); break; }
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
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE}/?level=b2&god=1&nowarm=1` });

  for (let i = 0; i < 300; i += 1) {
    await sleep(1000);
    const ok = await evaluate(
      `Boolean(window.__dbg?.boss && (!document.getElementById("loading")
        || document.getElementById("loading").classList.contains("done")))`);
    if (ok) break;
  }
  await sleep(2500);

  console.log("  #   意图x  意图y   模长   切向   径向   距离   速度  drift  Boss状态");
  console.log("  " + "─".repeat(72));
  const tans = [];
  for (let i = 0; i < 26; i += 1) {
    await sleep(700);
    const o = JSON.parse(await evaluate(PROBE));
    if (o.pending) continue;
    tans.push(Math.abs(o.tan));
    const f = (v, w = 6) => String(v).padStart(w);
    console.log(`  ${f(i, 2)} ${f(o.ix)} ${f(o.iy)} ${f(o.len)} ${f(o.tan)} ${f(o.rad)} `
      + `${f(o.dist)} ${f(o.spd)} ${f(o.drift)}  ${o.bs} (ideal ${o.ideal})`);
  }
  const avgTan = tans.reduce((a, b) => a + b, 0) / Math.max(1, tans.length);
  console.log("  " + "─".repeat(72));
  console.log(`  切向平均出力 ${avgTan.toFixed(3)}`);
  console.log(avgTan < 0.15
    ? "  → 切向几乎为 0：**没有在绕**，覆盖范围是直线就是这个原因"
    : "  → 切向有出力，环绕成立");
} catch (e) {
  console.error("失败：", e.message ?? e);
  process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
