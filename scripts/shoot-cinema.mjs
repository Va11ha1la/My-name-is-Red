/**
 * 分镜看片：把每个镜头在真实场景里逐帧拍下来。
 *
 * ── 这是调镜头语言的主要工具 ──
 * verify-cinema.mjs 判的是几何（不穿地、不跳轴、构图在框内），那些**只能
 * 排除明显错误**，判不出好不好看。好不好看要用眼睛，而用眼睛就得有图。
 *
 * 每个镜头拍 4 张（进、中前、中后、出），拼成一条。改一个数、重跑、
 * 对比前后 —— 这是唯一能真正把镜头调好的循环。
 *
 * ── 为什么在 Boss 关拍 ──
 * 镜头是在「主体-目标连线」的基里表达的，所以必须有一个真目标才看得出
 * 构图。用 ?level=b1 进第一场 Boss 战，等 Boss 入场再拍。
 *
 * 用法: node scripts/shoot-cinema.mjs [baseUrl] [shot1,shot2,...]
 *       不给镜头名就拍全部。
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const ONLY = process.argv[3] ? process.argv[3].split(",") : null;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18906;
const OUT = join(process.cwd(), "shots", "cinema");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "shoot-cinema"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}

try {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch {}
    await sleep(250);
  }
  if (!ws) throw new Error("连不上 Chrome 调试端口");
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
      /* 打**前五行**堆栈，不是只打第一行。ReferenceError 的第一行只有
         "X is not defined"，说明不了它从哪来 —— 而这类错误几乎总是
         循环导入或时序问题，只有调用链能分辨。 */
      const d = m.params.exceptionDetails;
      const text = d?.exception?.description ?? d?.text ?? "";
      console.log("  ⚠ " + text.split("\n").slice(0, 5).join("\n       "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  console.log(`导航 ${BASE}/?level=b1`);
  await send("Page.navigate", { url: `${BASE}/?level=b1` });

  /* 等**加载画面揭幕** + Boss 入场。
   *
   * ── 两个都要等，少一个就白拍 ──
   * 只等 Boss 的话，会在 `#loading` 还盖着的时候开拍 —— 那块是不透明的
   * 墨色板子，拍出来 22 张全是「准备技能特效…」几个字（第一次跑就是这样）。
   * 而 Boss 对象在 preload 完成之前就已经挂进场景了，所以它先就绪，
   * 判据只看它必然踩空。
   *
   * 只等揭幕的话，Boss 可能还没到，镜头会用「玩家前方 4 米」那个假目标，
   * 构图看着对但和真打起来不一样。
   *
   * 软件光栅下 preload 实测要 40~90 秒（着色器编译 + 贴图上传），
   * 所以超时给到 5 分钟。 */
  console.log("等加载揭幕 + Boss 入场…");
  const READY = `JSON.stringify({
    loaded: Boolean(document.getElementById("loading")?.classList.contains("done")),
    boss: Boolean(window.__scene?.getObjectByName("boss")),
    char: Boolean(window.__dbg?.character),
  })`;
  let ready = null;
  for (let i = 0; i < 300; i += 1) {
    ready = JSON.parse(await evaluate(READY));
    if (ready.loaded && ready.boss && ready.char) break;
    if (i % 15 === 14) console.log(`  ${i + 1}s ${JSON.stringify(ready)}`);
    await sleep(1000);
  }
  if (!ready?.loaded || !ready?.boss) {
    throw new Error(`没等到就绪：${JSON.stringify(ready)}`);
  }
  /* 把所有浮层藏掉。**不藏的话每张图有一半被调试面板和招式面板占着** ——
     看片是要看构图的，而构图的判断依赖画面边缘（人物离画框多远）。
     复用 in-cinematic 那条 CSS（演出期间本来就要藏 HUD），
     再额外藏掉 #debug 和 #hint —— 那两个平时按 H 藏，这里直接盖掉。 */
  await evaluate(`(() => {
    /* 逐个 display:none。**不能只加 in-cinematic 类** —— 那条 CSS 用的是
       opacity:0 + transition，而主循环每帧都在写 HUD 的内容和类，
       实拍出来血条和关卡名照样在（第一版就是这样）。直接摘掉最省事。
       boss-hud 是运行时建的，所以用 querySelector 不是 getElementById 列表。 */
    for (const id of ["debug", "hint", "moves", "hud", "hud-center", "ride-hud", "boss-hud"]) {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    }
    for (const el of document.querySelectorAll("#tell-ring, #touch")) {
      el.style.display = "none";
    }
    return true;
  })()`);
  await sleep(2000);

  const keys = ONLY ?? await evaluate(`Object.keys(window.__cinema.SHOTS)`);
  console.log(`拍 ${keys.length} 个镜头：${keys.join(", ")}\n`);

  for (const key of keys) {
    const name = await evaluate(`window.__cinema.SHOTS[${JSON.stringify(key)}]?.name ?? null`);
    if (!name) { console.log(`  ✗ 没有这个镜头：${key}`); continue; }
    console.log(`[${key}] ${name}`);

    /* 逐帧拍。**用 seek 而不是等** —— 软件光栅下帧率个位数，
       等到某个进度会等出一个别的进度（rideoutro 那次就是栽在这）。
       seek 直接把镜头的时间指针放到目标位置，再渲一帧，
       拍到的一定是那个进度。 */
    for (const p of [0.15, 0.4, 0.65, 0.9]) {
      await evaluate(`window.__cinema.seek(${JSON.stringify(key)}, ${p})`);
      await sleep(900);          // 给渲染留几帧
      const got = await evaluate(`window.__cinema.progress()`);
      await shoot(`${key}-${String(Math.round(p * 100)).padStart(2, "0")}`);
      console.log(`  ${(p * 100).toFixed(0)}% → 实际 ${(got * 100).toFixed(0)}%`);
    }
    await evaluate(`window.__cinema.stop()`);
    await sleep(400);
  }

  console.log(`\n截图在 shots/cinema/`);
} catch (error) {
  console.error("失败：", error.message ?? error);
  process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
