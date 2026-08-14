/**
 * 判据：下砸时**锤头一定是最低的那一端**（它砸向地面）。
 *
 * ── 为什么需要它 ──
 * 用户报「他怎么握着石锤的那一段、用手柄的那一段砸」—— 锤子装反了。
 * 而我原来判「锤头在哪一端」用的是「离胸口更远」，那条判据在 idle_hunch
 * 上给出了**相反**的票（左手外侧），b_slam 和 walk_stiff 报「不定」，
 * 我却当成"两条 clip 100% 一致"就采信了。那是挑了顺眼的证据。
 *
 * 这条判据不一样：下砸的终点就是把锤头砸进地面，所以**冲击帧最低的那一端
 * 就是锤头**。它直接对应用户看到的现象，不依赖任何轴约定或身体姿态。
 *
 * 同时量两件事：
 *   1. 两手连线（L→R）本身的竖直分量 —— 用来判断「下砸看起来水平」
 *      到底是不是连线的锅。如果冲击帧连线已经朝下，那当初就不该
 *      加速度跟随（那正是抽搐的来源）。
 *   2. 两个候选锤头位置的高度差 —— 决定该不该翻。
 *
 * 用法: node scripts/probe-hammer-end.mjs [url] [采样秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://localhost:5192/?scene=altar&nowarm=1";
const TOTAL_S = Number(process.argv[3] ?? 120);

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 18899;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu",
  "--window-size=1280,720", "--no-first-run",
  `--user-data-dir=${join(tmpdir(), "probe-hammer-end")}`, "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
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

function cleanup(code) {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(code);
}

/* 探针完全从**骨骼**算，不读武器节点 —— 这样结论不受当前挂载逻辑影响，
   否则就是拿被测对象自己的定义去测它自己（之前踩过两次）。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "no scene" });
  const boss = root.getObjectByName("boss");
  if (!boss) return JSON.stringify({ error: "no boss" });
  const V = window.__THREE.Vector3;
  boss.updateWorldMatrix(true, true);

  let lh = null, rh = null;
  boss.traverse((o) => {
    if (!o.isBone) return;
    if (o.name === "L_Hand") lh = o;
    if (o.name === "R_Hand") rh = o;
  });
  if (!lh || !rh) return JSON.stringify({ error: "no hands" });

  const L = lh.getWorldPosition(new V());
  const R = rh.getWorldPosition(new V());
  const w = boss.getObjectByName("boss-weapon");
  const len = w ? (w.userData.hammerLength ?? 0) : 0;

  // 两手连线方向（L→R）
  const dLR = new V().subVectors(R, L);
  const span = dLR.length();
  if (span < 1e-5) return JSON.stringify({ skip: true });
  dLR.divideScalar(span);

  /* 两个候选锤头位置。
     当前实现：锤头在 L→R 那一端，从右手再往外 0.38 个柄长
     翻过来：  锤头在 R→L 那一端，从左手再往外 0.38 个柄长 */
  const OUT = 0.38;
  const headNow = R.clone().addScaledVector(dLR, OUT * len);
  const headFlip = L.clone().addScaledVector(dLR, -OUT * len);

  return JSON.stringify({
    state: boss.userData.state,
    motion: boss.userData.motion,
    lineY: dLR.y,            // 两手连线的竖直分量
    headNowY: headNow.y,     // 当前朝向下锤头的高度
    headFlipY: headFlip.y,   // 翻转后锤头的高度
    handL: L.y, handR: R.y,
    len,
  });
})()`;

(async () => {
  const wsUrl = await findPage();
  ws = new WebSocket(wsUrl);
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  });
  ws.addEventListener("close", () => { console.error("CDP 断开"); cleanup(3); });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_ARG });
  console.log("等 Boss 入场…");
  await sleep(28_000);

  const slam = [];
  const t0 = Date.now();
  while (Date.now() - t0 < TOTAL_S * 1000) {
    const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
    let d = {};
    try { d = JSON.parse(r.result.value); } catch {}
    if (d.error) { console.log("  " + d.error); break; }
    if (!d.skip) {
      slam.push(d);
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(
        `${sec.padStart(6)}s ${(d.state ?? "?").padEnd(7)}` +
        ` 连线y=${d.lineY.toFixed(2).padStart(5)}` +
        ` | 当前锤头 y=${d.headNowY.toFixed(2).padStart(5)}` +
        ` 翻转锤头 y=${d.headFlipY.toFixed(2).padStart(5)}` +
        ` | 手 L${d.handL.toFixed(1)} R${d.handR.toFixed(1)}`
      );
    }
    await sleep(100);
  }

  if (!slam.length) {
    console.log("\n没采到 b_slam");
    cleanup(1);
  }

  /* 冲击帧 = 两手最低的那几帧（下砸的终点）。用手的高度定位，
     不用 state —— 无头只有 ~2fps，0.34s 的 strike 段经常整段漏掉。 */
  const slamOnly = slam.filter((d) => d.motion === "b_slam"); const pool = slamOnly.length ? slamOnly : slam; console.log(`
采到 ${slam.length} 帧，其中 b_slam ${slamOnly.length} 帧`); const sorted = [...pool].sort((a, b) => (a.handL + a.handR) - (b.handL + b.handR));
  const impact = sorted.slice(0, Math.max(3, Math.round(pool.length * 0.15)));
  const avg = (xs, f) => xs.reduce((s, x) => s + f(x), 0) / xs.length;

  const nowY = avg(impact, (d) => d.headNowY);
  const flipY = avg(impact, (d) => d.headFlipY);
  const lineY = avg(impact, (d) => d.lineY);

  console.log(`\n──── 冲击帧（两手最低的 ${impact.length} 帧）────`);
  console.log(`两手连线竖直分量  ${lineY.toFixed(3)}   ${Math.abs(lineY) > 0.45 ? "（连线本身就够陡，速度跟随是多余的）" : "（连线接近水平）"}`);
  console.log(`当前朝向锤头高度  ${nowY.toFixed(2)}m`);
  console.log(`翻转之后锤头高度  ${flipY.toFixed(2)}m`);
  console.log("");
  console.log(
    flipY < nowY - 0.3
      ? `❌ 锤子装反了 —— 翻转后锤头低 ${(nowY - flipY).toFixed(2)}m，那一端才是砸向地面的`
      : nowY < flipY - 0.3
      ? `✅ 当前朝向正确 —— 锤头比另一端低 ${(flipY - nowY).toFixed(2)}m`
      : `⚠ 两端高度差只有 ${Math.abs(nowY - flipY).toFixed(2)}m，判不出（换个采样窗口）`
  );
  cleanup(0);
})().catch((e) => { console.error(e.message); cleanup(2); });
