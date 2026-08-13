/**
 * 探"放法术会卡死"到底卡在哪一层。
 *
 * ── 为什么不能靠截图 ──
 * 「卡死」有四种完全不同的成因，截图全都长一样（画面不动）：
 *   1. 渲染循环挂了     → requestAnimationFrame 不再触发
 *   2. 动画卡住         → mixer 的 time 不再前进
 *   3. 位移被锁         → 位置不变但动画在走
 *   4. 输入被吞         → 一切正常但按键没反应
 * 判据必须能把这四种分开，否则修错层。
 *
 * 做法：在页面里挂一个采样器，按下法术键之后连续记录
 *   rAF 帧序号 / 角色位置 / 当前 oneShot 动画和它的时间 / 各种状态标志
 * 然后看**哪一个先停住**。
 *
 * 用法: node scripts/probe-spell.mjs [url] [键]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5178/";
const KEY = process.argv[3] || "Comma";
const PROFILE = join(tmpdir(), "mecha-probe-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18879;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY_TABLE = {
  Comma: { key: ",", vk: 188 },
  Period: { key: ".", vk: 190 },
  Slash: { key: "/", vk: 191 },
  KeyJ: { key: "j", vk: 74 },
  KeyW: { key: "w", vk: 87 },
  KeyR: { key: "r", vk: 82 },
  KeyG: { key: "g", vk: 71 },
  KeyI: { key: "i", vk: 73 },
  Space: { key: " ", vk: 32 },
  ShiftLeft: { key: "Shift", vk: 16 },
};

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1200,700",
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

function cleanup(code) {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(code);
}

async function main() {
  let wsUrl = null;
  for (let i = 0; i < 40 && !wsUrl; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
    } catch { /* 端口还没起 */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error("等不到 CDP");

  const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
  ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      console.log(`  [异常] ${d.text} ${d.exception?.description ?? ""}`);
    }
    /* 也订阅 console：招式分类是在**加载期**打的日志，
     * 只订阅异常的话看不到它，而那正是要确认的东西。 */
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = (msg.params.args ?? [])
        .map((a) => a.value ?? a.description ?? "")
        .join(" ");
      if (/原地招式|根位移曲线/.test(text)) console.log(`  [页面] ${text}`);
    }
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ARG });
  console.log("等 14s 加载…");
  await sleep(14000);

  /* 采样器：每个 rAF 记一条。**必须在页面自己的 rAF 里记**，
   * 用 setInterval 记的话测不出"渲染循环挂了"这种情况 —— 那正是要区分的一层。 */
  await send("Runtime.evaluate", {
    expression: `
      window.__probe = { frames: 0, log: [] };
      (function tick() {
        window.__probe.frames += 1;
        requestAnimationFrame(tick);
      })();
      true;
    `,
  });

  const snapshot = async (tag) => {
    const r = await send("Runtime.evaluate", {
      expression: `JSON.stringify({
        tag: ${JSON.stringify(tag)},
        rafFrames: window.__probe.frames,
        pos: window.__dbg?.character
          ? [+window.__dbg.character.position.x.toFixed(3), +window.__dbg.character.position.y.toFixed(3), +window.__dbg.character.position.z.toFixed(3)]
          : null,
        shot: window.__dbg?.character?.animator?.oneShotInfo?.() ?? null,
        rootMotionActive: window.__dbg?.character?.rootMotionActive ?? null,
        showMove: window.__dbg?.show?.move?.clip ?? null,
        showStop: window.__dbg?.show?.stop ?? null,
        invuln: window.__dbg?.invuln ?? null,
        speed: +(window.__dbg?.character?.speed ?? -1).toFixed(3),
      })`,
      returnByValue: true,
    });
    return JSON.parse(r.result.value);
  };

  /* 在**源头**计数：包一层 applyRootMotion。
   * 第一版用 rAF 轮询 rootMotionActive 标志，三招全测出 0 帧 —— 因为那个标志
   * 在 character.update 里当帧自清，轮询几乎不可能抓到它为 true 的瞬间。
   * 采样一个「瞬时置位、当帧清零」的标志本来就测不准，改成拦调用。 */
  await send("Runtime.evaluate", { expression: `
    window.__rmaSeen = 0;
    (function hook() {
      const c = window.__dbg?.character;
      if (!c) { requestAnimationFrame(hook); return; }
      const orig = c.applyRootMotion.bind(c);
      c.applyRootMotion = (d) => { window.__rmaSeen += 1; return orig(d); };
    })(); true;`});

  const before = await snapshot("按键前");
  console.log(JSON.stringify(before));

  /* --run：先按住 W + Shift 跑起来，再按目标键。
     滑铲的触发条件是**当前速度**（runDodge 里判 SLIDE_MIN_SPEED），
     站着按空格只会闪避 —— 不先跑起来根本测不到滑铲。 */
  if (process.argv.includes("--run")) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", code: "KeyW", key: "w", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
    await send("Input.dispatchKeyEvent", { type: "keyDown", code: "ShiftLeft", key: "Shift", windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16 });
    await sleep(1500);
    const sp = await snapshot("跑起来");
    console.log("起跑后 speed =", sp.speed);
  }

  const k = KEY_TABLE[KEY];
  await send("Input.dispatchKeyEvent", { type: "keyDown", code: KEY, key: k.key, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk });
  await sleep(40);
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: KEY, key: k.key, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk });
  console.log(`按下 ${KEY}`);

  /* 关键一问：**施法进行中**能不能动。
   *
   * 第一版是等法术播完再按 W —— 那测的是"播完之后能不能动"，
   * 而用户说的"卡死"发生在施法**期间**（clip 长 1.8s，那 1.8 秒推不动
   * 才是手感上的卡死）。按键时机错了，判据就测不到目标现象。
   * 所以现在紧接着按键就按住 W，覆盖整段施法。 */
  console.log("\n施法进行中按住 W 2s（覆盖整段施法）…");
  const posBefore = (await snapshot("W前")).pos;
  await send("Input.dispatchKeyEvent", { type: "keyDown", code: "KeyW", key: "w", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
  await sleep(2000);
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: "KeyW", key: "w", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
  const after = await snapshot("W后");
  console.log(JSON.stringify(after));
  const moved = posBefore && after.pos
    ? Math.hypot(after.pos[0] - posBefore[0], after.pos[2] - posBefore[2])
    : -1;
  const rafGain = after.rafFrames - before.rafFrames;
  const rma = JSON.parse((await send("Runtime.evaluate", { expression: "JSON.stringify(window.__rmaSeen)", returnByValue: true })).result.value);
  console.log(`rootMotionActive 命中 ${rma} 帧（>0 = 该招式压制了移动输入）`);
  console.log(`\n施法中按 W 移动了 ${moved.toFixed(3)}m`);
  console.log(`rAF 帧数 ${before.rafFrames} → ${after.rafFrames}（涨了 ${rafGain}）`);
  /* 判据要能把四种"卡死"分开（见文件头）。**rAF 先看** ——
   * 渲染循环挂了的话位移当然也是 0，先判位移会把成因搞反。
   * 无头软件光栅只有 5~8fps，所以门槛按"每秒至少 2 帧"给，
   * 而不是按真机帧率。 */
  if (rafGain < 5) {
    console.log("→ **渲染循环挂了**（rAF 不再触发）");
  } else if (moved < 0.3) {
    console.log("→ **施法期间位移被锁死**（rAF 在转但人推不动）");
  } else {
    console.log(`→ ✓ 施法期间可以自由移动（${moved.toFixed(2)}m）`);
  }
  cleanup(rafGain >= 5 && moved >= 0.3 ? 0 : 1);
}

main().catch((error) => {
  console.error("探测失败：", error.message);
  cleanup(1);
});
