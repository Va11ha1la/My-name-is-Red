/**
 * 校验线性战役流程（src/campaign.js + main.js 的关卡跳转）。
 *
 * 判据是**运行时状态**而不是截图：关卡进度是逻辑量，截图只能看到 HUD 文字，
 * 而 HUD 文字对了不代表 loadScene 真的换了场景 —— 这条管线上「判据在说谎」
 * 已经翻过几次车。所以直接读 window.__campaign 暴露的状态。
 *
 * 量六件事：
 *   1. 开局落在第 1 关，场景是关卡表写的那个
 *   2. 杂鱼关**不刷 Boss**（战役流程只有 kind:"boss" 的三关有）
 *   3. Alt+` 强制清场 → 出口升起，且**只升一扇**（线性无分支）
 *   4. 走进出口 → 关序 +1，场景跟着换成下一关的
 *   5. ?scene=xxx 自由模式下 Boss 照刷（八个 Boss 仍然能单间查看）
 *   6. ?level=b1 能直接跳到第一场 Boss 战
 *
 * 用法: node scripts/verify-campaign.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18902;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-campaign"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

const ALT = 18;
/**
 * 按住 Alt 敲一个键再松开。调试键位全在 Alt 层（见 main.js 的 altLayer）。
 *
 * **每一步之间必须 sleep**：input.js 的 consume() 是在主循环里读的，
 * 一帧读一次。keyDown 和 keyUp 挤在同一帧发出去，keyup 会先把键从
 * this.keys 里删掉，主循环那一帧压根看不到它按下过 —— 表现是"按了没反应"。
 * 抄的是 verify-clear-boss.mjs 里实测有效的那一版。
 */
async function altPress(code, key) {
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 1,
  });
  await sleep(60);
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", code, key, modifiers: 1,
  });
  await sleep(120);
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code, key, modifiers: 1,
  });
  await sleep(60);
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 0,
  });
}

/** 读一份战役 + 场景快照。main.js 把 __campaign / __scene 挂在 window 上。 */
const SNAPSHOT = `JSON.stringify((() => {
  const c = window.__campaign;
  const root = window.__scene;
  if (!c) return { pending: true };
  return {
    index: c.index,
    levelId: c.level?.id ?? null,
    levelKind: c.level?.kind ?? null,
    wantScene: c.sceneId,
    freeRoam: c.freeRoam,
    hasBoss: Boolean(root?.getObjectByName("boss")),
    gateCount: root?.getObjectByName("gates")?.children.length ?? -1,
    enemies: root?.getObjectByName("enemies")?.children.length ?? -1,
  };
})())`;

const snapshot = async () =>
  JSON.parse((await send("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true })).result.value);

const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function waitFor(predicate, timeoutMs, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await snapshot();
    if (!last.pending && predicate(last)) return last;
    await sleep(400);
  }
  throw new Error(`等待超时（${label}）：${JSON.stringify(last)}`);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};

/** 导航到一个 URL 并等到场景装好。每一段测试都从干净的一页开始。 */
async function goto(url, label) {
  console.log(`\n[${label}] ${url}`);
  await send("Page.navigate", { url });
  await sleep(1500);
  return waitFor((s) => s.levelId !== undefined && s.enemies >= 0, 90000, label + " 装载");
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
  });

  await send("Page.enable");
  await send("Runtime.enable");
  /* 页面异常必须打出来。主循环若在渲染前抛异常，所有状态都会停在上一帧，
     此时任何「进度没推进」的结论都是假的 —— README 里记着这条教训。 */
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      console.log("    ⚠ 页面异常:", m.params.exceptionDetails?.text ?? "",
        m.params.exceptionDetails?.exception?.description ?? "");
    }
  });

  /* ── 一、战役流程 ── */
  let snap = await goto(`${BASE}/`, "战役");
  check("开局落在第 1 关", snap.index === 0 && snap.levelId === "l1",
    `index=${snap.index} level=${snap.levelId}`);
  check("第 1 关是杂鱼区", snap.levelKind === "mob", `kind=${snap.levelKind}`);
  check("不是自由模式", snap.freeRoam === false);

  // 杂鱼关不该有 Boss。多等一会儿，让 Boss 的异步加载有机会发生（如果它真会发生）
  await sleep(8000);
  snap = await snapshot();
  check("杂鱼关不刷 Boss", snap.hasBoss === false, `hasBoss=${snap.hasBoss}`);

  await altPress("Backquote", "`");
  snap = await waitFor((s) => s.gateCount > 0, 20000, "出口升起");
  check("清场后升起出口", snap.gateCount > 0, `gates=${snap.gateCount}`);
  check("只升一扇门（线性无分支）", snap.gateCount === 1, `gates=${snap.gateCount}`);

  /* 走进出口。**用传送而不是走过去** —— 走过去要模拟按键好几秒，中途会被
     敌人碰撞和地形推开，测出来的是"走路能不能到"而不是"进门会不会跳关"。 */
  const placed = await evaluate(`(() => {
    const gate = window.__scene?.getObjectByName("gates")?.children[0];
    if (!gate) return false;
    return window.__campaign.teleport(gate.position.x, gate.position.z);
  })()`);
  check("能定位到出口", placed === true);

  snap = await waitFor((s) => s.index === 1, 30000, "跳到第 2 关");
  check("走进出口 → 进入第 2 关", snap.levelId === "l2", `level=${snap.levelId}`);
  check("第 2 关的场景是 torii", snap.wantScene === "torii", `scene=${snap.wantScene}`);
  snap = await waitFor((s) => s.gateCount === 0, 30000, "旧门清掉");
  check("换关后旧出口清掉", snap.gateCount === 0);

  /* ── 二、自由模式：八个 Boss 仍然能单间看 ── */
  snap = await goto(`${BASE}/?scene=bones`, "自由模式");
  check("?scene= 进入自由模式", snap.freeRoam === true, `freeRoam=${snap.freeRoam}`);
  snap = await waitFor((s) => s.hasBoss, 90000, "Boss 入场");
  check("自由模式下 Boss 照刷", snap.hasBoss === true);

  /* ── 三、跳关入口 ── */
  snap = await goto(`${BASE}/?level=b1`, "跳关");
  check("?level=b1 落在第一场 Boss", snap.levelId === "b1" && snap.levelKind === "boss",
    `level=${snap.levelId} kind=${snap.levelKind}`);
  snap = await waitFor((s) => s.hasBoss, 90000, "b1 的 Boss 入场");
  check("Boss 关刷出 Boss", snap.hasBoss === true);
} catch (error) {
  check("执行", false, String(error.message ?? error));
} finally {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  ws?.close();
  chrome.kill();
  process.exit(bad.length ? 1 : 0);
}
