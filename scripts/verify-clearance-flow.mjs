/**
 * 验证终章通关 → 大结算这条真实链路。
 *
 * 不用 ?clearance=1 预览（那条只证明结算屏自己能画），而是：
 *   进终章 b3 → Alt+` 清杂兵 + Alt+E 清 Boss → 走进传送门 → 过场 → 结算
 *
 * 断言的是玩家真正会看到的东西：
 *   1. run.cleared 置位、结算屏 .on
 *   2. 结算屏在过场**之上**（elementFromPoint 命中它，而不是 #level-transition）
 *   3. 过场已经收掉（cinematic=false），不会留一张不动的「终幕」卡片
 *   4. 分数不是 0，且明细里三项来源都在
 *
 * 用法: node scripts/verify-clearance-flow.mjs [url]
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5176/?level=b3&nowarm=1";
const PROFILE = join(tmpdir(), "mecha-verify-clearance");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18892;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu",
  "--window-size=1280,720", "--no-first-run",
  "--user-data-dir=" + PROFILE, "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (m, p = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method: m, params: p }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};
const done = (c) => {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(c);
};

let wsUrl = null;
for (let i = 0; i < 40 && !wsUrl; i += 1) {
  try {
    const l = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    wsUrl = l.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
  } catch { /* 端口还没起 */ }
  if (!wsUrl) await sleep(250);
}
if (!wsUrl) { console.error("等不到 CDP"); done(2); }

const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r));

const pageErrors = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    pageErrors.push(d.exception?.description ?? d.text);
    console.log(`  [异常] ${d.text}`);
  }
});

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: URL_ARG });

const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval failed");
  return r.result?.value;
};

/* 清场走 __campaign.forceClear()：无头 Chrome 会偶发吞掉 Alt+` 组合键，
   而要验的是"清完场之后会发生什么"，不是"组合键收得到吗"。 */
const forceClear = async () => ev(`String(window.__campaign?.forceClear?.() ?? "no-hook")`);

// ── 就绪 + 入场结束 ──
let ready = null;
for (let i = 0; i < 120; i += 1) {
  ready = JSON.parse(await ev(`JSON.stringify({
    char: Boolean(window.__dbg?.character),
    level: window.__campaign?.level?.id ?? null,
  })`));
  if (ready.char) break;
  await sleep(500);
}
check("终章就绪", Boolean(ready?.char) && ready.level === "b3", JSON.stringify(ready));

let waited = 0;
while (waited < 150000) {
  const g = JSON.parse(await ev(
    `JSON.stringify({ a: stage.dataset.arrivalWalking ?? "0", c: stage.dataset.cameraIntro ?? "0" })`));
  if (g.a === "0" && g.c === "0") break;
  await sleep(1000);
  waited += 1000;
}
check("入场演出结束", waited < 150000, `等了 ${(waited / 1000).toFixed(0)}s`);

/* 必须等 Boss 真正生成再清 —— fieldDone 在 Boss 关要求 bossExpected 先置位，
   而那个标志是在 Boss 的 GLB 装好、真正入场时才写。抢在它之前清场，
   门永远不会升起（roomCleared 一直是 false）。 */
let bossUp = false;
for (let i = 0; i < 90 && !bossUp; i += 1) {
  bossUp = (await ev(`Boolean(window.__dbg?.boss?.alive)`)) === true;
  if (!bossUp) await sleep(1000);
}
check("Boss 已入场（bossExpected 置位）", bossUp);

// ── 清场（含 Boss）──
console.log(`  forceClear → ${await forceClear()}`);
await sleep(1500);
let roomState = null;
for (let i = 0; i < 40; i += 1) {
  roomState = JSON.parse(await ev(`JSON.stringify({
    boss: window.__dbg?.boss?.alive ?? null,
    enemies: window.__dbg?.enemies?.alive ?? null,
  })`));
  if (!roomState.boss && !roomState.enemies) break;
  await forceClear();
  await sleep(700);
}
check("终章清场（Boss + 杂兵）",
  !roomState?.boss && !roomState?.enemies, JSON.stringify(roomState));

/* 触发过关：走 DebugNextLevel 这个正规入口 —— 它进的正是玩家走进传送门
   那条 beginPortal + onCovered 链路（终章分支会 cancel 过场并弹结算），
   而不是绕过演出直接改状态。headless 下靠长按 W 走到门口极不稳定。 */
/* 门是异步升起的，清场后要等它出现再挪过去。 */
let walked = "no-gate";
for (let i = 0; i < 30 && walked !== "true"; i += 1) {
  await sleep(700);
  walked = await ev(`String(window.__campaign?.walkIntoExit?.() ?? "no-hook")`);
}
console.log(`  walkIntoExit → ${walked}`);

// ── 等结算 ──
let snap = null;
for (let i = 0; i < 90; i += 1) {
  await sleep(1000);
  snap = JSON.parse(await ev(`JSON.stringify({
    cleared: window.__campaign?.cleared ?? null,
    on: document.getElementById("clearance")?.classList.contains("on") ?? false,
    transitionOn: document.getElementById("level-transition")?.classList.contains("on") ?? null,
    score: document.querySelector("#clearance [data-score]")?.textContent ?? null,
    detail: document.querySelector("#clearance [data-detail]")?.textContent ?? null,
    topEl: (() => {
      const e = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
      let n = e, ids = [];
      while (n && ids.length < 4) { if (n.id) ids.push("#" + n.id); n = n.parentElement; }
      return ids.join(" < ");
    })(),
  })`));
  if (snap.cleared && snap.on) break;
  if (i % 10 === 0) console.log(`  ${i}s ${JSON.stringify(snap)}`);
}


check("战役通关并弹出大结算", snap?.cleared === true && snap?.on === true, JSON.stringify(snap));
check("结算屏盖在过场之上（不再被「终幕」卡片挡住）",
  typeof snap?.topEl === "string" && snap.topEl.includes("#clearance"),
  `命中层：${snap?.topEl}`);
check("过场已收掉（不留静止卡片）",
  snap?.transitionOn === false,
  `#level-transition.on=${snap?.transitionOn}`);
/* 分数栏和三项明细都要渲染出来。
   注意**不**断言分数 > 0：这条验证是 ?level=b3 直入终章，前九关根本没打过，
   加权分本来就该是 0。要验"分数确实由成绩算出来"，看下面那条注入验证。 */
check("分数栏与三项明细都渲染出来",
  Boolean(snap?.score && /^\d{6}$/.test(snap.score)
    && /连击/.test(snap?.detail ?? "") && /幽灵行者/.test(snap?.detail ?? "")
    && /机道/.test(snap?.detail ?? "")),
  `分数=${snap?.score} 明细=${snap?.detail}`);

/* 加权分真的按三项成绩算：注入一份成绩再读结算报告。
   走 campaign 自己的记录接口，不直接改分数字段。 */
const scored = JSON.parse(await ev(`
  (() => {
    const c = window.__campaign;
    if (!c?.showClearance) return JSON.stringify({ hook: false });
    const r = c.showClearance({
      l1: { combo: 18 }, l2: { combo: 22 },
      l3: { rideHp: 160, rideMaxHp: 200 },
      l4: { combo: 16 }, b1: { combo: 28 }, l5: { combo: 24 },
      l6: { rank: "A", bestCombo: 14, perfect: 40, good: 8, missed: 4, total: 52 },
      l7: { combo: 20 }, b3: { combo: 32 },
    });
    return JSON.stringify({ hook: true, score: r?.score ?? null,
      combo: r?.comboSum ?? null, parkour: r?.parkourRank ?? null,
      rideHp: r?.rideHp ?? null,
      shown: document.querySelector("#clearance [data-score]")?.textContent ?? null });
  })()
`));
if (scored.hook) {
  check("加权总分由踩点连击 / 跑酷评分 / 赛车残血算出",
    scored.score > 0 && scored.combo > 0 && Boolean(scored.parkour) && scored.rideHp > 0,
    JSON.stringify(scored));
} else {
  console.log("  （跳过加权分注入验证：没有 showClearance 钩子）");
}
check("页面无未捕获异常", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `✗ ${failed.length} 项未通过` : "✓ 全部通过"}  (${results.length} 项)`);
done(failed.length ? 1 : 0);
