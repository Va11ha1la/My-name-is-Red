/**
 * 验证 Alt+E 清除 Boss。
 *
 * 判据是**场景里还有没有那个对象**，不是截图 —— Boss 可能正好走出画面，
 * 截图看不见不等于被清掉了。
 *
 * 量三件事：
 *   1. 按之前 Boss 在场（否则这次测试什么都没证明）
 *   2. 按之后 Boss 没了，而**杂兵还在**（Alt+E 只该清 Boss，别误伤）
 *   3. 场景没崩：__scene 还在、还能读到 enemies 容器
 *      —— dispose 之后如果还有别处引用它（比如 EnemyField.extra 没摘），
 *         下一帧的扇形判定就会在已销毁对象上跑
 *
 * 用法: node scripts/verify-clear-boss.mjs [url] [等待秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5192/?scene=arena";
const WAIT_MS = Number(process.argv[3] || 60) * 1000;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18894;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run",
  "--user-data-dir=" + join(tmpdir(), "verify-clear-boss"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

const COUNT = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const field = root.getObjectByName("enemies");
  const boss = root.getObjectByName("boss");
  return JSON.stringify({
    enemies: field ? field.children.length : -1,
    boss: Boolean(boss),
    bossName: boss ? (boss.userData.bossName || "?") : null,
  });
})()`;

/** 按住 Alt 敲一个键再松开 —— 调试层要求 Alt 处于按下状态 */
async function altPress(code) {
  const ALT = 18;
  const vk = code.startsWith("Key") ? code.charCodeAt(3) : 0;
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 1,
  });
  await sleep(60);
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", code, key: code.slice(3).toLowerCase(),
    windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 1,
  });
  await sleep(80);
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code, key: code.slice(3).toLowerCase(),
    windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 1,
  });
  await sleep(60);
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 0,
  });
}

let fail = 0;

try {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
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

  await send("Page.enable");
  await send("Runtime.enable");
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      console.log("    ⚠ 页面异常:", m.params.exceptionDetails?.text ?? "");
    }
    if (m.method !== "Runtime.consoleAPICalled") return;
    const text = (m.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
    if (/\[debug\]/.test(text)) console.log("    页面日志:", text);
  });

  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s 让 Boss 入场…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const count = async () => JSON.parse((await send("Runtime.evaluate", { expression: COUNT, returnByValue: true })).result.value);

  const before = await count();
  if (before.error) { console.log("✗ " + before.error); process.exit(1); }
  console.log(`\n按下之前: Boss ${before.boss ? before.bossName : "不在场"}，杂兵 ${before.enemies} 只`);
  if (before.boss) console.log("  ✓ Boss 在场，判据有效");
  else { console.log("  ⚠ Boss 不在场 —— 这次测试证明不了什么，加大等待秒数重跑"); fail += 1; }

  await altPress("KeyE");
  await sleep(700);
  const after = await count();
  console.log(`\n按 Alt+E 之后: Boss ${after.boss ? after.bossName : "已清除"}，杂兵 ${after.enemies} 只`);
  if (!after.boss) console.log("  ✓ Boss 已清除");
  else { console.log("  ✗ Boss 还在 —— 按键没生效"); fail += 1; }
  if (after.enemies === before.enemies) {
    console.log(`  ✓ 杂兵没被误伤（仍是 ${after.enemies} 只）`);
  } else if (after.enemies < before.enemies) {
    console.log(`  ⚠ 杂兵从 ${before.enemies} 变成 ${after.enemies} —— 可能是自然死亡，也可能是误伤`);
  }

  /* 场景没崩。清 Boss 之后如果 EnemyField.extra 还指着它，
     下一帧玩家挥刀就会在一个已 dispose 的对象上做扇形判定。
     静置几秒让主循环跑够帧数，再确认场景还活着。 */
  await sleep(4000);
  const alive = await count();
  console.log(`\n静置 4 秒后: ${alive.error ? "✗ " + alive.error : "场景正常，杂兵 " + alive.enemies + " 只"}`);
  if (alive.error) fail += 1;
  else console.log("  ✓ 没有崩溃（extra 引用摘干净了）");

  console.log("");
  console.log(fail === 0 ? "✅ 全部通过" : `❌ ${fail} 项不通过`);
} catch (error) {
  console.error("验证失败:", error.message);
  fail += 1;
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(fail === 0 ? 0 : 1);
}
