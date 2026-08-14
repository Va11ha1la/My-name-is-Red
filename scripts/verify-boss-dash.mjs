/**
 * Boss 程序化冲锋回归测试。
 *
 * 这条测试刻意不截图：开阔场在软件渲染下截图可能卡住 CDP 两分钟，
 * 而冲锋是否成立是坐标、状态和游戏时间上的事实。测试把齿轮佝放到玩家
 * 16 米外，强制走一遍真实的 windup → strike → recover 状态机，然后逐帧量：
 *   · 起手结束时锁定了多长的冲刺；
 *   · Boss 实际移动了多远；
 *   · 峰值速度是否真的明显快于步行；
 *   · 是否在 dashDone 之前错误进入 recover。
 *
 * 用法：node scripts/verify-boss-dash.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18914;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows", "--no-first-run", "--mute-audio",
  "--window-size=960,540",
  "--user-data-dir=" + join(tmpdir(), "verify-boss-dash"),
  "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();

const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`CDP 超时: ${method}`));
    }, 120000);
  });
};

const evaluate = async (expression, awaitPromise = false) => {
  const response = await send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description
      ?? response.exceptionDetails.text
      ?? "页面脚本异常");
  }
  return response.result.value;
};

const readState = () => evaluate(`JSON.stringify((() => {
  const d = window.__dbg;
  const b = d?.boss;
  if (!d?.character || !b) return { pending: true };
  return {
    pending: false,
    loaded: !document.getElementById("loading") ||
      document.getElementById("loading").classList.contains("done"),
    boss: b.spec?.name ?? null,
    state: b.state,
    move: b.move?.key ?? null,
    dashDone: Boolean(b.dashDone),
    samples: window.__dashSamples?.length ?? 0,
  };
})())`).then(JSON.parse);

try {
  for (let i = 0; i < 80; i += 1) {
    try {
      const pages = await fetch(`http://127.0.0.1:${PORT}/json/list`)
        .then((response) => response.json());
      const page = pages.find((target) => target.type === "page");
      if (page?.webSocketDebuggerUrl) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        break;
      }
    } catch {}
    await sleep(250);
  }
  if (!ws) throw new Error("Chrome 调试端口未就绪");

  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    message.error ? reject(new Error(message.error.message)) : resolve(message.result);
  });

  await send("Page.enable");
  await send("Runtime.enable");
  const url = `${BASE}/?level=b2&god=1&nowarm=1`;
  console.log(`导航 ${url}`);
  await send("Page.navigate", { url });

  let ready = null;
  for (let i = 0; i < 240; i += 1) {
    await sleep(500);
    ready = await readState();
    if (ready.loaded && ready.boss) break;
    if (i % 40 === 39) console.log(`  等待资源 ${(i + 1) / 2}s`);
  }
  if (!ready?.boss) throw new Error(`没有等到 Boss：${JSON.stringify(ready)}`);
  console.log(`  就绪：${ready.boss}`);

  /* MOVES 是模块导出，不另造一份测试参数。这样改了真实冲锋数值但忘记改
     测试时，测试仍然测的是真代码，而不是一份已经过期的副本。 */
  await evaluate(`import("/src/boss.js").then(({ MOVES }) => {
    window.__dashMove = MOVES.charge;
    return true;
  })`, true);

  const setup = JSON.parse(await evaluate(`JSON.stringify((() => {
    const d = window.__dbg;
    const b = d.boss;
    const p = d.character;
    const move = window.__dashMove;
    d.autopilot.enabled = false;

    /* 放到一条没有场景障碍的直线上。16m 会锁成 12.8m：
       16m 初距 - 3.2m 收尾间距。 */
    b.position.set(p.position.x, 0, p.position.z - 16);
    b.group.position.copy(b.position);
    b.yaw = Math.atan2(p.position.x - b.position.x,
                       p.position.z - b.position.z);
    b.move = move;
    b.state = "windup";
    b.timer = move.windup;
    b.windowOpened = false;
    b.struck = false;
    b.moveOrigin.copy(b.position);
    b.moveYaw = b.yaw;
    b.moveTime = 0;
    b.dashLen = 0;
    b.dashDone = false;
    b.dashHit = false;
    b.play(move.clip);

    window.__dashSamples = [];
    window.__dashRecording = true;
    const record = () => {
      if (!window.__dashRecording) return;
      const boss = window.__dbg?.boss;
      if (!boss) return requestAnimationFrame(record);
      window.__dashSamples.push({
        wall: performance.now(),
        state: boss.state,
        move: boss.move?.key ?? null,
        x: boss.position.x,
        z: boss.position.z,
        moveTime: boss.moveTime,
        dashLen: boss.dashLen,
        dashDone: Boolean(boss.dashDone),
      });
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
    return {
      initialDistance: Math.hypot(b.position.x - p.position.x,
                                  b.position.z - p.position.z),
      windup: move.windup,
      speed: move.dash.speed,
    };
  })())`));
  console.log(`  触发：初距 ${setup.initialDistance.toFixed(1)}m · 目标巡航 ${setup.speed}m/s`);

  let completed = false;
  for (let i = 0; i < 180; i += 1) {
    await sleep(500);
    const state = await readState();
    if (state.move === "charge" && state.state === "recover" && state.dashDone) {
      completed = true;
      break;
    }
  }
  await evaluate("window.__dashRecording = false");
  if (!completed) throw new Error(`90 秒内冲锋没有完成：${JSON.stringify(await readState())}`);

  const samples = JSON.parse(await evaluate("JSON.stringify(window.__dashSamples)"));
  const strike = samples.filter((sample) => sample.state === "strike");
  const locked = strike.find((sample) => sample.dashLen > 0);
  const finished = [...strike].reverse().find((sample) => sample.dashDone) ?? strike.at(-1);
  if (!locked || !finished) throw new Error("没有采到完整 strike 段");

  const displacement = Math.hypot(finished.x - locked.x, finished.z - locked.z);
  let peakSpeed = 0;
  for (let i = 1; i < strike.length; i += 1) {
    const a = strike[i - 1];
    const b = strike[i];
    const dt = b.moveTime - a.moveTime;
    if (dt <= 1e-5) continue;
    peakSpeed = Math.max(peakSpeed, Math.hypot(b.x - a.x, b.z - a.z) / dt);
  }
  const prematureRecover = samples.some((sample) =>
    sample.move === "charge" && sample.state === "recover" && !sample.dashDone);

  const checks = [
    ["锁定距离", locked.dashLen >= 12.4 && locked.dashLen <= 13.2,
      `${locked.dashLen.toFixed(2)}m（预期约 12.8m）`],
    ["实际位移", displacement >= 12.0,
      `${displacement.toFixed(2)}m`],
    ["冲刺速度", peakSpeed >= 12.0,
      `峰值 ${peakSpeed.toFixed(2)}m/s`],
    ["状态完整", !prematureRecover,
      prematureRecover ? "dashDone 前进入 recover" : "跑完后才收招"],
  ];
  for (const [name, pass, detail] of checks) {
    console.log(`${pass ? "✓" : "✗"} ${name}：${detail}`);
  }
  console.log(`  逐帧样本 ${samples.length}，strike 样本 ${strike.length}`);
  if (checks.some(([, pass]) => !pass)) process.exitCode = 1;
} catch (error) {
  console.error(`失败：${error.message ?? error}`);
  process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
