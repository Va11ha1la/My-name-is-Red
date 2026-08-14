/**
 * 校验「没接住就挨打」这条链路。
 *
 * ── 为什么必须单独验 ──
 * `TEMP_PLAYER_INVINCIBLE` 一直开着，所以这条链路**从来没被真正跑通过**。
 * verify-director 验的是 `consumeDodge()` 的返回值 —— 那只证明状态机对，
 * 不证明伤害真的落到血条上。中间还隔着 hurtPlayer、run.hurt、HUD 三层，
 * 任何一层断了单测都看不见。
 *
 * ── 判据 ──
 * 直接调 Boss 的 onStrike 回调不行（那是闭包里的）。改成**真的挨打**：
 * 把玩家传送到 Boss 面前站着不动，等它出手，看血条掉没掉。
 *
 * 量四件事：
 *   1. 默认不再无敌（这正是这次改动的意义）
 *   2. 站着不动会掉血 —— 链路通了
 *   3. 血掉光会死，并进入败北态
 *   4. ?god=1 仍然能开无敌（调分镜时要用）
 *
 * 用法: node scripts/verify-damage.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18909;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-damage"), "about:blank",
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
  const c = window.__campaign, d = window.__dbg;
  if (!c || !d) return { pending: true };
  const boss = d.boss;
  return {
    loaded: !document.getElementById("loading") ||
      document.getElementById("loading").classList.contains("done"),
    hp: c.hp, maxHp: c.maxHp, dead: c.dead, invincible: c.invincible,
    hasBoss: Boolean(boss), bossState: boss?.state ?? null,
    bossAlive: Boolean(boss?.alive),
    dist: boss && d.character
      ? +Math.hypot(boss.position.x - d.character.position.x,
                    boss.position.z - d.character.position.z).toFixed(2)
      : null,
    stats: d.director ? { ...d.director.stats } : null,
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
    await sleep(300);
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
      const d = m.params.exceptionDetails;
      pageError = d?.exception?.description ?? d?.text ?? "";
      console.log("    ⚠ " + pageError.split("\n").slice(0, 3).join("\n       "));
    }
  });

  /* ── 一、默认不无敌 ── */
  console.log(`\n[挨打链路] ${BASE}/?level=b2&nowarm=1`);
  await send("Page.navigate", { url: `${BASE}/?level=b2&nowarm=1` });
  await sleep(2000);
  let snap = await waitFor((s) => s.hasBoss && s.loaded, 180000, "b2 就绪");
  check("默认不再无敌", snap.invincible === false, `invincible=${snap.invincible}`);
  check("开局满血", snap.hp === snap.maxHp, `${snap.hp}/${snap.maxHp}`);

  /* ── 二、站着挨打会掉血 ──
   * **关掉自动走位**再传送过去：不关的话 autopilot 会立刻把玩家推开到
   * 理想距离，测出来的是"自动走位有没有效"而不是"挨打掉不掉血"。 */
  const hp0 = snap.hp;
  await evaluate(`(() => {
    const d = window.__dbg;
    d.autopilot.enabled = false;          // 别让它把人推开
    const b = d.boss, c = d.character;
    // 挪到 Boss 正前方 2.5 米 —— 比任何招式的 reach 都近，必被打中
    c.position.set(b.position.x + Math.sin(b.yaw) * 2.5, b.position.y,
                   b.position.z + Math.cos(b.yaw) * 2.5);
    c.velocity?.set(0, 0, 0);
    return true;
  })()`);
  console.log("  站到 Boss 面前 2.5m，不按任何键，等它出手…");

  let hurt = null;
  for (let i = 0; i < 90; i += 1) {
    await sleep(1000);
    const s = await snapshot();
    if (s.hp < hp0) { hurt = s; break; }
    /* 玩家被击退/Boss 走开都会让距离拉大，重新贴回去 ——
       测的是"挨打掉不掉血"，不是"能不能站稳"。 */
    if (i % 4 === 3) {
      await evaluate(`(() => {
        const d = window.__dbg, b = d.boss, c = d.character;
        if (!b?.alive) return false;
        c.position.set(b.position.x + Math.sin(b.yaw) * 2.5, b.position.y,
                       b.position.z + Math.cos(b.yaw) * 2.5);
        return true;
      })()`);
    }
    if (i % 15 === 14) console.log(`    ${i + 1}s  hp=${s.hp} 距离=${s.dist} boss=${s.bossState}`);
  }
  check("站着不动会掉血（链路通了）", hurt !== null,
    hurt ? `${hp0} → ${hurt.hp}` : "90 秒没掉血 —— 链路可能断了");
  if (hurt) {
    check("miss 计入统计（没接住）", (hurt.stats?.miss ?? 0) > 0,
      JSON.stringify(hurt.stats));
  }

  /* ── 三、血掉光会死 ──
   * 直接把血打到 1 点，再等下一下 —— 等它自然打死要好几分钟。 */
  if (hurt) {
    await evaluate(`window.__dbg.hurtTo(1)`);
    const died = await waitFor((s) => s.dead, 120000, "败北").catch(() => null);
    check("血掉光进入败北态", died?.dead === true, died ? `hp=${died.hp}` : "没等到");
  }

  /* ── 四、?god=1 仍然能开无敌 ── */
  console.log(`\n[无敌开关] ${BASE}/?level=b2&nowarm=1&god=1`);
  await send("Page.navigate", { url: `${BASE}/?level=b2&nowarm=1&god=1` });
  await sleep(2000);
  snap = await waitFor((s) => s.hasBoss, 180000, "god 模式就绪");
  check("?god=1 打开无敌（调分镜用）", snap.invincible === true,
    `invincible=${snap.invincible}`);

  check("整段无页面异常", pageError === null, pageError ?? "");
} catch (error) {
  check("执行", false, String(error.message ?? error));
} finally {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  ws?.close();
  chrome.kill();
  process.exit(bad.length ? 1 : 0);
}
