/**
 * 无头截图，用来肉眼验收场景。
 *
 * 为什么不用 chrome 的 `--screenshot`：那个开关在 load 事件就拍，
 * GLB 还没加载完；配 `--virtual-time-budget` 又会被 requestAnimationFrame
 * 的死循环卡住不返回（实测挂死两分钟）。所以直接走 CDP：
 * 自己控制「导航 → 等够时间让资产加载和渲染 → 抓帧」。
 *
 * 镜头初始 yaw = π（贴在角色背后看向场地正面），而正面扇区是**故意留空**的
 * 战斗面，所以不转镜头就只能拍到空台面 —— 拍出来「什么都没有」不等于
 * 场景件没加载。要看场景件必须拖镜头：SENSITIVITY 0.0042，
 * 拖 dx=748px 正好转 180°。
 *
 * 用法:
 *   npm run dev              # 另一个终端里先跑起来
 *   node scripts/shoot-stage.mjs [url] [输出文件] [等待秒数] [拖dx] [拖dy] [按键]
 *
 * 按键是逗号分隔的 KeyboardEvent.code（如 `Backquote,KeyJ`），在等待之后、
 * 拖镜头之前依次按下。玩法层的东西（清场开门、受击、败北）没法靠 URL 参数
 * 摆出来，只能真的按一下 —— 为此往产品代码里塞测试用的 query 开关不值得。
 */

import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5174/";
const OUT = resolve(process.argv[3] || "arena-check.png");
const WAIT_MS = Number(process.argv[4] || 12) * 1000;
const DRAG_X = Number(process.argv[5] || 0);
const DRAG_Y = Number(process.argv[6] || 0);
/**
 * 按键序列，逗号分隔，按顺序执行。两种写法：
 *   `Backquote`              点一下
 *   `KeyW+ShiftLeft:4000`    这一组同时按住 4000ms 再一起松开
 * 按住是必须的：走进门要跑十几米，点一下 W 只挪一帧。
 * controller.js 把按下的 code 存在 Set 里、等 keyup 才删，所以
 * keyDown → sleep → keyUp 就是真正的「按住」。
 */
const KEYS = (process.argv[7] || "").split(",").map((s) => s.trim()).filter(Boolean);

/* code → { key, 虚拟键码 }。只列用得到的几个：CDP 不认 code 单独发事件，
   windowsVirtualKeyCode 缺了的话 Chrome 合成不出 keydown。 */
const KEY_TABLE = {
  Backquote: { key: "`", vk: 192 },
  Enter: { key: "Enter", vk: 13 },
  Comma: { key: ",", vk: 188 },
  Period: { key: ".", vk: 190 },
  Slash: { key: "/", vk: 191 },
  KeyJ: { key: "j", vk: 74 },
  KeyK: { key: "k", vk: 75 },
  KeyN: { key: "n", vk: 78 },
  // 空中三招（B 空中连斩 / N 纵跃 / M 高跃下砸）和 G 前冲斩：
  // 用 `KeyM:1600` 这种「按住到某个时刻」的写法就能把镜头停在招式中段抓帧
  KeyB: { key: "b", vk: 66 },
  KeyM: { key: "m", vk: 77 },
  KeyG: { key: "g", vk: 71 },
  KeyP: { key: "p", vk: 80 },
  KeyU: { key: "u", vk: 85 },
  KeyW: { key: "w", vk: 87 },
  KeyA: { key: "a", vk: 65 },
  KeyS: { key: "s", vk: 83 },
  KeyD: { key: "d", vk: 68 },
  ShiftLeft: { key: "Shift", vk: 16 },
};

/* Chrome 的一次性 profile **必须放在工程外**。
   放进工程里 vite 的文件监视器会撞上被 Chrome 锁住的 GPU 缓存库，
   报 EBUSY 直接起不来 —— 症状是「截图全空、canvas:false」，
   很容易误判成场景代码坏了。 */
const PROFILE = join(tmpdir(), "mecha-shoot-profile");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18877;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    // SwiftShader 软件光栅：无头环境没有 GPU，不开 WebGL 直接拿不到画面
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1600,900",
    "--no-first-run",
    "--user-data-dir=" + PROFILE,
    "about:blank",
  ],
  { stdio: "ignore", detached: false }
);

let ws = null;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}

async function findPageTarget() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* 端口还没起来，继续等 */
    }
    await sleep(250);
  }
  throw new Error("等不到 CDP 端口");
}

function cleanup(code) {
  try {
    ws?.close();
  } catch {}
  try {
    chrome.kill();
  } catch {}
  process.exit(code);
}

try {
  const wsUrl = await findPageTarget();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");        // 模块加载失败走 Log.entryAdded，不走 exceptionThrown

  // 把页面 console 里的错误捞出来 —— 截图黑屏时这是唯一线索
  const logs = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
      logs.push(`[${msg.params.type}] ${text}`);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      logs.push(`[exception] ${msg.params.exceptionDetails?.text} ${msg.params.exceptionDetails?.exception?.description ?? ""}`);
    }
    if (msg.method === "Log.entryAdded") {
      const e = msg.params.entry;
      logs.push(`[${e.source}/${e.level}] ${e.text}${e.url ? ` (${e.url})` : ""}`);
    }
  });

  console.log(`导航到 ${URL_ARG}`);
  await send("Page.navigate", { url: URL_ARG });

  console.log(`等 ${WAIT_MS / 1000}s 让 GLB 加载并渲染几帧…`);
  await sleep(WAIT_MS);

  /* 黑屏/白屏时先问清是「JS 没跑」还是「WebGL 起不来」，别对着截图猜 */
  const probe = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      canvas: !!document.querySelector('#stage canvas'),
      loading: document.getElementById('loading')?.textContent ?? null,
      loadingClass: document.getElementById('loading')?.className ?? null,
      styled: getComputedStyle(document.body).margin,
      webgl2: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (e) { return 'throw: ' + e.message; } })(),
    })`,
    returnByValue: true,
  });
  console.log("探针：" + probe.result.value);

  /* 按键。controller.js 在 window 上听 keydown 并读 e.code，
     所以 code 必须给对；key 和 windowsVirtualKeyCode 缺一个 Chrome 就不合成事件。 */
  const dispatchKey = async (type, code) => {
    const info = KEY_TABLE[code];
    if (!info) {
      console.log(`⚠ 按键 ${code} 不在 KEY_TABLE 里，跳过`);
      return false;
    }
    await send("Input.dispatchKeyEvent", {
      type,
      code,
      key: info.key,
      windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk,
      // 按住方向键时 Chrome 不会自动补 autoRepeat，controller.js 也不需要
      autoRepeat: false,
    });
    return true;
  };

  for (const entry of KEYS) {
    const [combo, holdMs] = entry.split(":");
    const codes = combo.split("+").filter(Boolean);
    const hold = Number(holdMs || 0);

    const pressed = [];
    for (const code of codes) {
      if (await dispatchKey("keyDown", code)) pressed.push(code);
    }
    if (!pressed.length) continue;

    console.log(hold ? `按住 ${pressed.join("+")} ${hold}ms` : `按下 ${pressed.join("+")}`);
    await sleep(hold || 60);
    for (const code of pressed) await dispatchKey("keyUp", code);
    // 留出升门/换场/演出的时间
    await sleep(1400);
  }

  /* 转镜头。controller.js 听 pointerdown/pointermove/pointerup，
     CDP 的 mouse 事件会被 Chrome 映射成 pointer 事件，所以能驱动。
     必须分多步 move —— lookDelta 是按「与上一次的差」累加的。 */
  if (DRAG_X || DRAG_Y) {
    const x0 = 800;
    const y0 = 450;
    const steps = 24;
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed", x: x0, y: y0, button: "left", buttons: 1, clickCount: 1,
    });
    for (let i = 1; i <= steps; i += 1) {
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: x0 + (DRAG_X * i) / steps,
        y: y0 + (DRAG_Y * i) / steps,
        button: "left",
        buttons: 1,
      });
    }
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: x0 + DRAG_X, y: y0 + DRAG_Y, button: "left", buttons: 0, clickCount: 1,
    });
    console.log(`拖镜头 dx=${DRAG_X} dy=${DRAG_Y}（yaw 变化 ${(-DRAG_X * 0.0042).toFixed(2)} rad）`);
    await sleep(1500);   // 等几帧，让相机跟到位
  }

  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(OUT, Buffer.from(shot.data, "base64"));
  console.log(`✓ 截图写到 ${OUT}`);

  if (logs.length) {
    console.log("");
    console.log("页面日志：");
    for (const line of logs) console.log("  " + line);
  }

  cleanup(0);
} catch (error) {
  console.error("✗ 截图失败：", error.message);
  cleanup(1);
}
