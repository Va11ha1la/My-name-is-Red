/**
 * 实机验证：敌人的骨头在不在动、朝向对不对。
 *
 * ── 为什么必须有这个脚本 ──
 * 截图证明不了「动没动」：一张静止的图里，播着 idle 的敌人和一尊雕像长得
 * 一模一样。用户报「敌人没绑上骨骼」正是因为这个 —— 资产是好的、mixer 也在跑，
 * 但我只播了 idle，敌人滑行时腿不动，看起来就是雕像。
 * 所以判据必须是**时间上的**：隔 0.9 秒采样同一根骨头的世界坐标。
 *
 * 朝向同理。「斜着走、右边朝前」也是肉眼看单张截图很难确认的 —— 敌人本来就
 * 从各个角度走过来。用解剖学基准（脚趾必在脚前方）算出实际面朝角，和判据比。
 *
 * ── 判据自己也要先验证 ──
 * 朝向判据我第一版写成「面朝 ≈ 行进方向」，实测把外圈绕行的敌人误报成 bug
 * （它侧身绕圈盯着你，行进和面朝本来就差 90°，那是对的）。
 * 正确的不变量是「面朝 ≈ 指向玩家」—— 那才是 enemy.js 里真正在做的事。
 * 判据说谎比没有判据更糟，因为它会让你去"修"一个没坏的东西。
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-enemy-motion.mjs [url] [等待秒数]
 *
 * A/B 用法（确认判据真的能抓到 bug）：把 enemy.js 里的 yawOffset 临时改成 0，
 * 应当报 3/3 朝向错（偏差 111~138°）；改回来应当全过（偏差 3~7°）。
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5173/";
const WAIT_MS = Number(process.argv[3] || 16) * 1000;

const PROFILE = join(tmpdir(), "mecha-verify-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18879;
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

/* 采样表达式。走 scene 里名为 "enemies" 的容器 —— EnemyField 就叫这个名字。
   探针取每只敌人的 L_Hand（远端骨骼，最能反映动作）。

   除了「动没动」，还要量**朝向对不对**：用解剖学基准（脚趾必在脚前方）
   求出这只敌人在世界里实际面朝哪，再和它移动的方向比。
   两者差太多就是「斜着走」—— 这个 bug 靠肉眼看截图很容易漏掉，
   因为敌人本来就是从各个角度走过来的。 */
const PROBE = `(() => {
  const out = [];
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const field = root.getObjectByName("enemies");
  if (!field) return JSON.stringify({ error: "场景里没有 enemies 容器" });
  const V = window.__THREE.Vector3;
  for (const child of field.children) {
    let bone = null, foot = null, toe = null;
    child.traverse((o) => {
      if (!o.isBone) return;
      if (!bone && /Hand/.test(o.name)) bone = o;
      if (o.name === "L_Foot") foot = o;
      if (o.name === "L_ToeBase") toe = o;
    });
    let bones = 0, skinned = 0;
    child.traverse((o) => { if (o.isBone) bones++; if (o.isSkinnedMesh) skinned++; });
    const p = bone ? bone.getWorldPosition(new V()) : null;

    // 实际面朝方向（世界系，取水平分量）
    let facing = null;
    if (foot && toe) {
      const a = foot.getWorldPosition(new V());
      const b = toe.getWorldPosition(new V());
      facing = Math.atan2(b.x - a.x, b.z - a.z);
    }
    out.push({
      bones, skinned,
      probe: bone?.name ?? null,
      pos: p ? [p.x, p.y, p.z] : null,
      motion: child.userData.motion ?? null,
      engaged: child.userData.engaged ?? null,
      facing,
      at: [child.position.x, child.position.z],
    });
  }
  // 玩家位置：Character 的根容器叫 mecha-root
  const player = root.getObjectByName("mecha-root");
  return JSON.stringify({
    player: player ? [player.position.x, player.position.z] : null,
    list: out,
  });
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

  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s 让资产加载并涌出第一波…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const sample = async () => {
    const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
    return JSON.parse(r.result.value);
  };

  const sa = await sample();
  if (sa.error) {
    console.log("✗ " + sa.error);
    cleanup(1);
  }
  const a = sa.list;
  console.log(`场上敌人 ${a.length} 只`);
  if (!a.length) {
    console.log("⚠ 一只都没有 —— 等久一点，或者这一间还没涌怪");
    cleanup(1);
  }

  await sleep(900);
  const sb = await sample();
  const b = sb.list;

  const deg = (r) => ((r * 180) / Math.PI).toFixed(0).padStart(4);

  console.log("");
  let moving = 0;
  let facingOk = 0;
  let facingChecked = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const x = a[i];
    const y = b[i];
    const d = x.pos && y.pos
      ? Math.hypot(y.pos[0] - x.pos[0], y.pos[1] - x.pos[1], y.pos[2] - x.pos[2])
      : NaN;
    const ok = d > 0.002;
    if (ok) moving += 1;
    console.log(
      `  #${i}  骨骼 ${String(x.bones).padStart(2)}  蒙皮 ${x.skinned}  ` +
        `clip=${String(x.motion).padEnd(5)} → ${String(y.motion).padEnd(5)}  ` +
        `${x.probe ?? "无探针"} 位移 ${Number.isNaN(d) ? "—" : d.toFixed(4)}  ${ok ? "✓ 在动" : "✗ 静止"}`
    );

    /* ── 朝向判据 ──
     * 设计上敌人**永远面朝玩家**（enemy.js 里每帧朝玩家阻尼转向），
     * 所以正确的不变量是「面朝 ≈ 指向玩家」，不是「面朝 ≈ 行进方向」。
     *
     * 这两者大多数时候一致（径直冲过来），但**外圈绕行时故意不一致**：
     * 拿不到攻击名额的敌人沿切向漂移，此时行进方向和面朝差 90° 是对的，
     * 那正是「侧身绕圈盯着你」。拿行进方向当判据会把这种正常行为
     * 误报成 bug —— 判据本身在说谎，比没有判据更糟。
     */
    const mx = y.at[0] - x.at[0];
    const mz = y.at[1] - x.at[1];
    const travelled = Math.hypot(mx, mz);
    if (travelled > 0.05 && y.facing !== null && sb.player) {
      facingChecked += 1;
      const toPlayer = Math.atan2(sb.player[0] - y.at[0], sb.player[1] - y.at[1]);
      let diff = ((y.facing - toPlayer + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      const good = Math.abs(diff) < Math.PI / 4;   // 45° 内算「面朝玩家」
      if (good) facingOk += 1;

      const heading = Math.atan2(mx, mz);
      console.log(
        `       行进 ${deg(heading)}°  面朝 ${deg(y.facing)}°  ` +
          `朝玩家 ${deg(toPlayer)}°  偏差 ${deg(diff)}°  ${good ? "✓ 面朝玩家" : "✗ 朝向错"}`
      );
    }
  }

  console.log("");
  console.log(moving === a.length ? "✓ 全部敌人的骨骼都在动" : `✗ ${a.length - moving}/${a.length} 只静止`);
  if (facingChecked === 0) console.log("… 没有敌人移动足够距离，朝向未判定");
  else console.log(facingOk === facingChecked ? "✓ 朝向全部正确（面朝玩家）" : `✗ ${facingChecked - facingOk}/${facingChecked} 只朝向错`);

  const pass = moving === a.length && (facingChecked === 0 || facingOk === facingChecked);
  cleanup(pass ? 0 : 1);
} catch (error) {
  console.error("✗ 验证失败：", error.message);
  cleanup(1);
}
