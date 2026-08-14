/**
 * 探魔神模型在画面上的投影位置 + 相机状态。
 *
 * 用途：确认"魔神渲染了但天上看不到"到底是
 *   a. 模型在镜头外（相机没看它）
 *   b. 模型被路侧东西挡住
 *   c. 模型渲染了但被雾/深度吃掉
 * 从 NDC 投影 + 相机 FOV + 各节点可见性一次问出来。
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 18891;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL_ARG = process.argv[2] || "http://127.0.0.1:5197/?scene=highway&nowarm=1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1280,720",
    "--no-first-run",
    "--user-data-dir=" + join(tmpdir(), "mecha-proj"),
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
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ARG });
  console.log("等 22s…");
  await sleep(22000);

  const r = await send("Runtime.evaluate", {
    expression: `(() => {
      const scene = window.__scene, cam = window.__dbg?.camera?.camera;
      if (!scene || !cam) return JSON.stringify({ err: "no hooks" });
      const T = window.__THREE;
      const model = scene.getObjectByName("infernal-road-devourer-3d");
      const eye = scene.getObjectByName("road-devourer-eye-emitter");
      const sky = scene.getObjectByName("highway-sky-anchor");
      const bill = scene.getObjectByName("infernal-road-devourer");
      cam.updateMatrixWorld();
      /* ⚠️ **先判在不在相机前方，再看 NDC**。
       *
       * Vector3.project() 对相机背后的点（w<0）返回镜像后的垃圾值。
       * 我因此把"魔神在相机背后 178m"读成了「NDC 0.49 画面正中」，
       * 据此把魔神挪到了真正的背后。判据不设这道闸就会为背后的东西背书。
       *
       * 前后由**视线方向的点积**判定，不靠 rotation 的分量猜 ——
       * 这个相机 rotation.y=0 但 rotation.z=π，看的是 +z 不是 −z。 */
      const camDir = cam.getWorldDirection(new T.Vector3());
      const camPos = cam.getWorldPosition(new T.Vector3());
      function proj(o) {
        const box = new T.Box3().setFromObject(o);
        const c = box.getCenter(new T.Vector3());
        const toObj = c.clone().sub(camPos);
        const ahead = toObj.dot(camDir);          // >0 = 在相机前方
        const p = c.clone().project(cam);
        return {
          ahead: +ahead.toFixed(1),
          inFront: ahead > 0,
          // 背后的点 NDC 无意义，明确标出来而不是照单全收
          ndc: ahead > 0 ? [+p.x.toFixed(2), +p.y.toFixed(2)] : "背后(NDC无效)",
          y: [+box.min.y.toFixed(1), +box.max.y.toFixed(1)],
        };
      }
      return JSON.stringify({
        camPos: [+cam.position.x.toFixed(1), +cam.position.y.toFixed(1), +cam.position.z.toFixed(1)],
        // 视线方向本身。别再从 rotation 的分量去推朝向 —— 这相机 rotation.z=π
        camDir: [+camDir.x.toFixed(2), +camDir.y.toFixed(2), +camDir.z.toFixed(2)],
        camRot: [+cam.rotation.x.toFixed(2), +cam.rotation.y.toFixed(2), +cam.rotation.z.toFixed(2)],
        camFov: cam.fov,
        skyPos: sky ? [+sky.position.x.toFixed(1), +sky.position.y.toFixed(1), +sky.position.z.toFixed(1)] : null,
        skyVisible: sky ? sky.visible : null,
        model: model ? { ...proj(model), visible: model.visible } : null,
        eye: eye ? { ...proj(eye), visible: eye.visible } : null,
        bill: bill ? { ...proj(bill), visible: bill.visible } : null,
      });
    })()`,
    returnByValue: true,
  });
  console.log("相机/模型投影:", r.result.value);
  try { ws.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(0);
}

main().catch((error) => {
  console.error("探测失败：", error.message);
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(1);
});
