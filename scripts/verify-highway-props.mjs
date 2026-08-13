/**
 * 实机验证：机道上的实物件在不在、动不动。
 *
 * 和 verify-enemy-motion.mjs 同一个道理 —— **截图证明不了「动没动」**。
 * 一张静止的图里，摆动的钟和焊死的钟长得一模一样。所以隔一段时间采样两次
 * InstancedMesh 的实例矩阵，比对同一个实例的旋转分量有没有变。
 *
 * 三条判据：
 *   A. 件加载并挂上��      —— count > 0
 *   B. 挂点数没被容量截断  —— count < capacity（截断了远端就会凭空少装饰）
 *   C. 矩阵随时间变化      —— 两次采样的旋转不同
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-highway-props.mjs [url] [等待秒数]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5173/?scene=highway";
const WAIT_MS = Number(process.argv[3] || 15) * 1000;

const PROFILE = join(tmpdir(), "mecha-hwprops-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18881;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1600,900",
    "--no-first-run",
    "--user-data-dir=" + PROFILE,
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws = null;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}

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

/* 采样：把每层第 0 个实例的矩阵取出来。
   只看旋转的 9 个分量 —— 平移会因为「随玩家重排」而变，
   那不能证明件在摆；旋转变了才是动画在跑。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const hw = root.getObjectByName("infernal-highway");
  if (!hw) {
    // 报出实际有什么，别让调用方对着「没找到」猜
    const names = [];
    root.traverse((o) => { if (o.name) names.push(o.name); });
    return JSON.stringify({ error: "场景里没有 infernal-highway", names: names.slice(0, 40) });
  }
  const out = [];
  hw.traverse((o) => {
    if (!o.isInstancedMesh || !o.name.startsWith("highway-prop-")) return;
    const m = new window.__THREE.Matrix4();
    const rot = [];
    if (o.count > 0) {
      o.getMatrixAt(0, m);
      const e = m.elements;
      // 前三列去掉缩放就是旋转基；直接比原始分量足够，因为缩放不随时间变
      rot.push(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]);
    }
    out.push({
      name: o.name.replace("highway-prop-", ""),
      count: o.count,
      capacity: o.instanceMatrix.count,
      rot,
    });
  });
  return JSON.stringify(out);
})()`;

try {
  const wsUrl = await findPage();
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

  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s 让 GLB 加载并挂上…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const sample = async () => {
    const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
    return JSON.parse(r.result.value);
  };

  const a = await sample();
  if (a.error) {
    console.log("✗ " + a.error);
    if (a.names) console.log("  场景里实际有：" + a.names.join(", "));
    cleanup(1);
  }
  if (!a.length) {
    console.log("✗ 一个实物件层都没有 —— GLB 没加载成功");
    cleanup(1);
  }

  await sleep(700);
  const b = await sample();

  console.log("");
  let ok = true;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    const delta = x.rot.length && y.rot.length
      ? Math.max(...x.rot.map((v, k) => Math.abs(v - y.rot[k])))
      : NaN;

    const present = x.count > 0;
    const notClipped = x.count < x.capacity;
    const moving = delta > 1e-4;
    if (!present || !notClipped || !moving) ok = false;

    console.log(
      `  ${x.name.padEnd(8)} 实例 ${String(x.count).padStart(2)}/${String(x.capacity).padEnd(2)}` +
        `  旋转变化 ${Number.isNaN(delta) ? "—" : delta.toFixed(5)}` +
        `  ${present ? "✓在场" : "✗没挂上"}` +
        ` ${notClipped ? "✓未截断" : "✗到顶被截断"}` +
        ` ${moving ? "✓在动" : "✗静止"}`
    );
  }

  console.log("");
  console.log(ok ? "✓ 实物件全部在场且在动" : "✗ 有问题，见上表");
  cleanup(ok ? 0 : 1);
} catch (error) {
  console.error("✗ 验证失败：", error.message);
  cleanup(1);
}
