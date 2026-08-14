/**
 * 断城长台看片：开阔场 + Boss 机动性。
 *
 * ── 要看的是「有没有运动空间」，那是个**空间上**的量 ──
 * 单张截图看不出场地大不大（超广角下 R14 和 R48 都是"一片地"）。
 * 所以除了拍照，还连续采样两人的位置，量出：
 *   · 战斗实际覆盖了多大范围（包围盒）
 *   · Boss 有多少比例的时间在动（对照之前实测的 12%）
 *   · 两人距离的变化幅度（贴上去又拉开 = 有节奏，恒定 = 站桩）
 *
 * 用法: node scripts/shoot-expanse.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18911;
const OUT = join(process.cwd(), "shots", "expanse");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "shoot-expanse"), "about:blank",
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
async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}

const SNAP = `JSON.stringify((() => {
  const d = window.__dbg, c = window.__campaign;
  if (!d?.character) return { pending: true };
  const b = d.boss;
  return {
    loaded: !document.getElementById("loading") ||
      document.getElementById("loading").classList.contains("done"),
    scene: c?.sceneId ?? null,
    px: +d.character.position.x.toFixed(2), pz: +d.character.position.z.toFixed(2),
    bx: b ? +b.position.x.toFixed(2) : null, bz: b ? +b.position.z.toFixed(2) : null,
    bstate: b?.state ?? null,
    bname: b?.spec?.name ?? null,
    bmoving: b ? +(b.group.userData.motion ?? "").startsWith("walk") : 0,
    dist: b ? +Math.hypot(b.position.x - d.character.position.x,
                          b.position.z - d.character.position.z).toFixed(2) : null,
    stalk: b ? +(b.stalk ?? 0).toFixed(2) : null,
  };
})())`;
const snap = async () => JSON.parse(await evaluate(SNAP));

try {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const p = list.find((t) => t.type === "page");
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
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      console.log("  ⚠ " + (d?.exception?.description ?? d?.text ?? "").split("\n").slice(0, 3).join("\n     "));
    }
  });
  await send("Page.enable");
  await send("Runtime.enable");

  console.log(`导航 ${BASE}/?level=b2&god=1&nowarm=1`);
  await send("Page.navigate", { url: `${BASE}/?level=b2&god=1&nowarm=1` });

  let s = null;
  for (let i = 0; i < 300; i += 1) {
    await sleep(1000);
    s = await snap();
    if (s.loaded && s.bname) break;
    if (i % 20 === 19) console.log(`  ${i + 1}s ${JSON.stringify(s)}`);
  }
  if (!s?.bname) throw new Error(`没等到 Boss：${JSON.stringify(s)}`);
  console.log(`  就绪：${s.scene} · ${s.bname}`);
  await sleep(2500);
  await shoot("0-wide");

  console.log("\n[连续 40 秒 · 零输入]");
  const samples = [];
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000);
    const x = await snap();
    if (!x.pending && x.bname) samples.push(x);
    if (i === 12) await shoot("1-mid");
    if (i === 26) await shoot("2-late");
  }
  await shoot("3-end");

  const num = (f) => samples.map(f).filter((v) => v != null);
  const xs = [...num((s) => s.px), ...num((s) => s.bx)];
  const zs = [...num((s) => s.pz), ...num((s) => s.bz)];
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanZ = Math.max(...zs) - Math.min(...zs);
  const dists = num((s) => s.dist);
  const walking = samples.filter((s) => s.bmoving).length;
  const states = {};
  for (const x of samples) states[x.bstate] = (states[x.bstate] ?? 0) + 1;

  console.log(`\n战斗覆盖范围   ${spanX.toFixed(1)} × ${spanZ.toFixed(1)} m`);
  console.log(`两人距离       ${Math.min(...dists).toFixed(1)} ~ ${Math.max(...dists).toFixed(1)} m`
    + `（变化 ${(Math.max(...dists) - Math.min(...dists)).toFixed(1)}m）`);
  console.log(`Boss 在走       ${walking}/${samples.length} = ${(walking / samples.length * 100).toFixed(0)}%`);
  console.log(`Boss 状态分布   ${JSON.stringify(states)}`);
  console.log(`\n截图在 shots/expanse/`);
} catch (e) {
  console.error("失败：", e.message ?? e);
  process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
