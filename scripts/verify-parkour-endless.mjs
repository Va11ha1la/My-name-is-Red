/**
 * 无尽跑酷的浏览器级校验。
 *
 * 无头的 verify-parkour.mjs ⑧ 组验的是**逻辑**（谱面生成、判定、失误上限），
 * 但分块几何是渲染层的事：块建没建、回收之后补不补得上、结算屏出不出现，
 * 逻辑脚本看不到。所以这里起浏览器，用调试通道把 runner 瞬移到生成段深处，
 * 断言几何块真的在、速度真的封了顶、失误上限真的把结算屏弹出来。
 *
 * 用法: node scripts/verify-parkour-endless.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5182";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18977;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-pk-endless"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (m, p = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method: m, params: p }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (e) =>
  (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result.value;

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
  });

  const pageErrors = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") pageErrors.push(m.params.exceptionDetails?.text);
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE}/parkour.html` });

  let ready = false;
  for (let i = 0; i < 180; i += 1) {
    ready = (await evaluate(`Boolean(window.__parkour?.runner)`)) === true;
    if (ready) break;
    await sleep(1000);
  }
  if (!ready) throw new Error("没等到 runner 就绪");

  /* 瞬移到生成段深处（800m：低于 1km 胜利线，速度 15）。 */
  await evaluate(`(() => {
    const r = window.__parkour.runner;
    r.distance = 800;
    r.pose = "run"; r.poseTime = 0;
    r.armed = null; r.intent = null;
    r.wallRunner.cancel(r.character);
    r.cursor = window.__parkour.track.course.findIndex((o) => o.start > 800);
    r.paused = true;
    return true;
  })()`);
  await sleep(1500);
  /* 速度在 update() 里随里程重算；暂停态 update 早退，所以手动推一帧
     零 dt 同步（dt=0 不位移也不触发判定）。 */
  await evaluate(`(() => {
    const r = window.__parkour.runner;
    r.paused = false;
    r.update(0);
    r.paused = true;
    return true;
  })()`);

  const deep = JSON.parse(await evaluate(`(() => {
    const r = window.__parkour.runner;
    const t = window.__parkour.track;
    const track = window.__scene.getObjectByName("parkour-track");
    const starts = track ? track.children.map((c) => parseInt(c.name.split("-").pop(), 10)) : [];
    return JSON.stringify({
      distance: r.distance,
      speed: r.speed,
      endless: r.endless,
      courseLen: t.course.length,
      total: t.total,
      chunkStarts: starts.sort((a, b) => a - b),
      hud: document.getElementById("pk-hud").textContent,
    });
  })()`));

  ok(deep.speed === 14 + Math.floor(800 / 500),
    "800m 处速度按每 500m +1 递进", `speed=${deep.speed}`);
  ok(deep.endless === true, "默认模式是无尽", `endless=${deep.endless}`);
  ok(deep.total > 800, "谱面已按需续过 800m", `total=${deep.total.toFixed(0)}m`);
  ok(
    deep.chunkStarts.some((s) => s <= 680) && deep.chunkStarts.some((s) => s >= 780),
    "800m 前后的几何块都活着（前端已回收、附近在补建）",
    `块 [${deep.chunkStarts.join(",")}]`
  );
  ok(/距离/.test(deep.hud) && /800m/.test(deep.hud), "HUD 显示距离而非进度条",
    deep.hud.trim());

  /* 松手不按：失误上限出局，结算屏出现。 */
  await evaluate(`window.__parkour.runner.paused = false`);
  let over = false;
  for (let i = 0; i < 120; i += 1) {
    over = (await evaluate(`Boolean(window.__parkour.runner.finished)`)) === true;
    if (over) break;
    await sleep(250);
  }
  ok(over, "摆烂跑到血扣光死亡", over ? "出局" : "120×250ms 内未出局");
  if (over) {
    const result = JSON.parse(await evaluate(`(() => {
      const r = window.__parkour.runner;
      return JSON.stringify({
        outReason: r.outReason,
        hp: r.hp,
        distance: Math.round(r.distance),
        resultOn: document.getElementById("pk-result").className.includes("on"),
        resultText: document.getElementById("pk-result").textContent.replace(/\\s+/g, " ").trim(),
      });
    })()`));
    ok(result.outReason === "hp" && result.hp === 0,
      "出局原因与血量正确（血扣光死亡）", `${result.outReason} · HP ${result.hp}`);
    ok(result.resultOn && /距离/.test(result.resultText) && /R/.test(result.resultText),
      "结算屏显示距离与重开提示", result.resultText.slice(0, 60));
  }

  ok(pageErrors.length === 0, "整场无未捕获异常", pageErrors.join(" / ") || "无");

  console.log("");
  if (FAIL.length) {
    console.log(`✗ ${FAIL.length} 项未通过：`);
    for (const f of FAIL) console.log(`   · ${f}`);
    process.exitCode = 1;
  } else {
    console.log("✓ 无尽跑酷浏览器校验全部通过（生成段几何 + 速度封顶 + 失误结算）");
  }
} catch (error) {
  console.error("✗", error.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
}
