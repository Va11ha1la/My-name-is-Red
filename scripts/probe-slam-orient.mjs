/**
 * 实机采样：下劈时锤柄到底朝哪。
 *
 * 用户反馈「下砸的时候锤子应该是垂直往下的，你现在这个是水平的」。
 * 修完之后用它量：在 b_slam 的 strike 段，锤柄（weapon 局部 +X 的世界方向）
 * 的竖直分量 dir.y 应该是**明显为负**（锤头朝下）。
 *
 * 用法: node scripts/probe-slam-orient.mjs [url] [采样秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://localhost:5192/?scene=altar";
const TOTAL_S = Number(process.argv[3] ?? 40);

const PROFILE = join(tmpdir(), "probe-slam-orient");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18895;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu",
  "--window-size=1600,900", "--no-first-run",
  `--user-data-dir=${PROFILE}`, "about:blank",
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

const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "no scene" });
  const boss = root.getObjectByName("boss");
  if (!boss) return JSON.stringify({ error: "no boss" });
  const weapon = boss.getObjectByName("boss-weapon");
  if (!weapon) return JSON.stringify({ error: "no weapon" });
  const V = window.__THREE.Vector3;
  boss.updateWorldMatrix(true, true);
  // 柄的世界方向 = weapon 局部 +X
  const d = new V(1, 0, 0).applyQuaternion(weapon.getWorldQuaternion(new window.__THREE.Quaternion()));
  let rp = null;
  boss.traverse((o) => { if (o.isBone && o.name === "R_Hand") rp = o; });
  const h = rp ? rp.getWorldPosition(new V()) : null;
  return JSON.stringify({
    state: boss.userData.state,
    motion: boss.userData.motion,
    dirY: d.y,
    dirLen: Math.hypot(d.x, d.z),
    handY: h ? h.y : null,
    weaponY: weapon.getWorldPosition(new V()).y,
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
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_ARG });
  console.log(`等待 Boss 加载并入场…`);
  await sleep(105_000);

  console.log("时刻   状态   动作     dir.y   (负=锤头朝下)   手高    武器高");
  let strikeFrames = 0;
  let strikeDirYSum = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < TOTAL_S * 1000) {
    const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
    let d = {};
    try { d = JSON.parse(r.result.value); } catch {}
    if (d.error) {
      console.log(`  ${d.error}`);
      break;
    }
    const sec = Math.round((Date.now() - t0) / 1000);
    const mark = d.state === "strike" ? " ← strike" : "";
    if (d.state === "strike" && d.motion === "b_slam") {
      strikeFrames += 1;
      strikeDirYSum += d.dirY;
    }
    console.log(
      `${String(sec).padStart(4)}s ${(d.state ?? "?").padEnd(7)} ${(d.motion ?? "-").padEnd(11)}` +
      ` dir.y=${d.dirY.toFixed(2)}${mark}` +
      `  手 ${(d.handY ?? 0).toFixed(2)} 武器 ${(d.weaponY ?? 0).toFixed(2)}`
    );
    await sleep(100);
  }

  if (strikeFrames > 0) {
    const avg = strikeDirYSum / strikeFrames;
    console.log(
      `\nb_slam strike 帧 ${strikeFrames} 个，dir.y 平均 ${avg.toFixed(2)}` +
      `  → ${avg < -0.5 ? "✅ 锤头明显朝下（垂直下砸）" : avg < -0.15 ? "⚠ 偏下但不够垂直" : "❌ 锤头没有朝下"}`
    );
  } else {
    console.log("\n没采到 b_slam 的 strike 帧（Boss 没打出来？换个距离/等更久）");
  }
  cleanup(0);
})().catch((e) => { console.error(e.message); cleanup(2); });
