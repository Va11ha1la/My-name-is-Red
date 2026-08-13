/**
 * 校验 Boss 战演出的**接线**（boss.js → director.js → main.js）。
 *
 * ── 和 verify-director.mjs 的分工 ──
 * 那个测的是导演自己的状态机（纯计算，48 条）。这个测的是**它有没有真的
 * 接上** —— Boss 起手时窗口开了吗、按防御能触发演出吗、演出期间时间真的
 * 慢了吗、接住了就不挨打吗。这些全是跨模块的，只能在浏览器里测。
 *
 * ── 判据全部是运行时状态，不是截图 ──
 * 「慢镜头正在放」和「游戏卡住了」在截图里长得一模一样（README 里为这条
 * 浪费过一轮）。所以读 __dbg.director 的 timeScale / playing / stats。
 * 截图只作为人工复核的旁证。
 *
 * 量八件事：
 *   1. Boss 关**没有杂兵**（用户要求）
 *   2. Boss 关的门在 Boss 死前不开
 *   3. Boss 起手时防御窗口自动打开
 *   4. 窗口期时间轻微变慢（预警的一部分，但不能太重）
 *   5. 窗口期按防御 → 判定 + 演出起来 + 时间大幅变慢
 *   6. 演出期间镜头被接管（perfect 档）
 *   7. 接住了就不掉血
 *   8. 演出结束后时间倍率回到 1（不残留慢放）
 *
 * 用法: node scripts/verify-boss-showcase.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18905;
const SHOTS = join(process.cwd(), "shots");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-boss-showcase"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

const SNAPSHOT = `JSON.stringify((() => {
  const c = window.__campaign, d = window.__dbg, root = window.__scene;
  if (!c || !d) return { pending: true };
  const dir = d.director;
  const boss = d.boss;
  const cam = d.camera?.camera;
  return {
    levelId: c.level?.id ?? null,
    levelKind: c.level?.kind ?? null,
    hp: Math.round(c.hp ?? 0),
    hasBoss: Boolean(root?.getObjectByName("boss")),
    bossState: boss?.state ?? null,
    bossAlive: Boolean(boss?.alive),
    enemies: root?.getObjectByName("enemies")?.children.length ?? -1,
    gateCount: root?.getObjectByName("gates")?.children.length ?? -1,
    win: Boolean(dir?.windowOpen),
    winLeft: dir ? Number(dir.windowLeft.toFixed(3)) : null,
    winMove: dir?.windowMove ?? null,
    tell: dir ? Number(dir.tell.toFixed(3)) : null,
    playing: Boolean(dir?.playing),
    grade: dir?.grade ?? null,
    ownsCam: Boolean(dir?.ownsCamera),
    scale: dir ? Number(dir.timeScale.toFixed(3)) : null,
    stats: dir ? { ...dir.stats } : null,
    camFov: cam ? Number(cam.fov.toFixed(1)) : null,
  };
})())`;

const snapshot = async () =>
  JSON.parse((await send("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true })).result.value);

const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `boss-${name}.png`), Buffer.from(data, "base64"));
}

async function waitFor(predicate, timeoutMs, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await snapshot();
    if (!last.pending && predicate(last)) return last;
    await sleep(120);       // 采样要密：窗口只有 0.3~0.4 秒
  }
  throw new Error(`等待超时（${label}）：${JSON.stringify(last)}`);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};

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
  let pageError = null;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      const text = m.params.exceptionDetails?.exception?.description
        ?? m.params.exceptionDetails?.text ?? "";
      pageError = text;
      console.log("    ⚠ 页面异常:", text.split("\n")[0]);
    }
  });

  console.log(`\n[Boss 关] ${BASE}/?level=b1`);
  await send("Page.navigate", { url: `${BASE}/?level=b1` });
  await sleep(2000);

  let snap = await waitFor((s) => s.levelId === "b1", 90000, "b1 装载");
  check("落在 Boss 关", snap.levelKind === "boss", `kind=${snap.levelKind}`);

  /* ── 一、Boss 关没有杂兵 ── */
  snap = await waitFor((s) => s.hasBoss, 120000, "Boss 入场");
  check("Boss 入场了", snap.hasBoss === true, `state=${snap.bossState}`);
  await sleep(3000);
  snap = await snapshot();
  check("Boss 关没有杂兵", snap.enemies === 0, `杂兵 ${snap.enemies} 只`);
  check("Boss 没死之前不开门", snap.gateCount === 0, `gates=${snap.gateCount}`);
  await shoot("1-solo");

  /* ── 二、起手 → 窗口自动打开 ──
     Boss 要先走到攻击距离才起手。玩家不动（默认站在场心），
     Boss 自己会追过来 —— 所以只要等就行。 */
  snap = await waitFor((s) => s.win, 120000, "防御窗口打开");
  check("Boss 起手时窗口自动打开", snap.win === true,
    `招式=${snap.winMove} 剩余=${snap.winLeft}s`);
  check("窗口带招式信息", ["slam", "sweep", "charge"].includes(snap.winMove),
    `${snap.winMove}`);
  check("Boss 处于起手态", snap.bossState === "windup", `state=${snap.bossState}`);
  /* 窗口期的轻微减速是预警的一部分。**不能太重** ——
     重了就变成明示的 QTE 提示，而要的是"敌人招式预警的感觉"。 */
  check("窗口期时间轻微变慢", snap.scale < 1 && snap.scale >= 0.75, `×${snap.scale}`);
  await shoot("2-window");

  /* ── 三、按防御 → 判定 + 演出 ──
     按空格（闪避）。**不能用 sleep 等窗口中段** —— 软件光栅下帧率极低，
     sleep 的时间和游戏内时间对不上（rideoutro 那次就是栽在这）。
     直接在窗口开着时立刻按，拿到 good 或 perfect 都算通过。 */
  const hpBefore = snap.hp;
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", code: "Space", key: " " });
  await sleep(90);
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " " });

  snap = await waitFor((s) => s.playing || s.stats.perfect + s.stats.good > 0, 20000, "演出触发");
  check("按防御触发了判定",
    snap.stats.perfect + snap.stats.good > 0, JSON.stringify(snap.stats));
  check("演出起来了", snap.playing === true, `grade=${snap.grade}`);
  check("演出期间大幅慢放", snap.scale <= 0.4, `×${snap.scale}`);
  if (snap.grade === "perfect") {
    check("perfect 档接管镜头", snap.ownsCam === true);
  } else {
    check("good 档不接管镜头", snap.ownsCam === false, `grade=${snap.grade}`);
  }
  await shoot("3-cinematic");

  /* ── 四、接住了不挨打 ──
     等 Boss 挥出完（strike → recover），血量不该掉。 */
  snap = await waitFor((s) => !s.playing, 30000, "演出结束");
  check("演出结束后倍率回 1", snap.scale === 1, `×${snap.scale}`);
  check("演出结束后不再接管镜头", snap.ownsCam === false);

  snap = await waitFor((s) => s.bossState === "recover" || s.bossState === "chase", 30000, "挥出完毕");
  check("接住的那一发没掉血", snap.hp >= hpBefore,
    `${hpBefore} → ${snap.hp}`);
  await shoot("4-after");

  /* ── 五、不按 → 什么都不发生 ──
     等下一次窗口，这次不按，确认 miss 计数涨了而且没有演出。 */
  const missBefore = snap.stats.miss;
  snap = await waitFor((s) => s.win, 120000, "第二次窗口");
  check("第二次窗口也开了", snap.win === true, `招式=${snap.winMove}`);
  snap = await waitFor((s) => s.stats.miss > missBefore, 30000, "窗口过期");
  check("不按则记 miss", snap.stats.miss > missBefore,
    `miss ${missBefore} → ${snap.stats.miss}`);
  check("不按则没有演出", snap.playing === false);
  check("不按则倍率回 1", snap.scale === 1, `×${snap.scale}`);

  check("整段无页面异常", pageError === null, pageError ? pageError.split("\n")[0] : "");
} catch (error) {
  check("执行", false, String(error.message ?? error));
} finally {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  console.log("截图在 shots/boss-*.png");
  ws?.close();
  chrome.kill();
  process.exit(bad.length ? 1 : 0);
}
