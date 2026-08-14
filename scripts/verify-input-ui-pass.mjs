/**
 * 验证 2026-08-15 这一轮的六点改动。
 *
 * 全部走可采样的标志，不靠截图：
 *   1. 空格前滚翻     —— 正式战斗里按空格必须真的播 m_roll
 *   2. VV / JVM 已删  —— 搓招表里不该再有这两条
 *   3. 按键逐键弹出   —— #combo-sequence 里按一个键多一个 .combo-key，
 *                        且 data-step 递增；冷却时容器带 .cooldown
 *   4. 字号 >= 22px   —— 采样玩家可见 HUD 的 computedStyle
 *   5. 光矛/疫种贯穿  —— fullRange 标记 + 实际 cast 的 distance == 满射程
 *   6. 地面按法提示   —— ComboGroundHints 会往场景里加贴地 mesh
 *
 * 用法: node scripts/verify-input-ui-pass.mjs [url]
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5174/?scene=arena&nowarm=1";
const PROFILE = join(tmpdir(), "mecha-verify-inputui");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18884;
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

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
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

  const pageErrors = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      pageErrors.push(d.exception?.description ?? d.text);
      console.log(`  [异常] ${d.text} ${d.exception?.description ?? ""}`);
    }
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ARG });

  const evalJson = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval failed");
    return r.result?.value;
  };

  // ── 就绪 ──
  let st = null;
  for (let i = 0; i < 120; i += 1) {
    st = JSON.parse(await evalJson(
      `JSON.stringify({ char: Boolean(window.__dbg?.character) })`
    ));
    if (st.char) break;
    await sleep(500);
  }
  check("角色就绪（启动无致命错）", Boolean(st?.char), JSON.stringify(st));

  // 等入场演出结束，否则输入被整段冻结
  let waited = 0;
  let gates = null;
  while (waited < 150000) {
    gates = JSON.parse(await evalJson(
      `JSON.stringify({ arrival: stage.dataset.arrivalWalking ?? "0", cam: stage.dataset.cameraIntro ?? "0" })`
    ));
    if (gates.arrival === "0" && gates.cam === "0") break;
    await sleep(1000);
    waited += 1000;
  }
  check("入场结束（输入解冻）", waited < 150000, `等了 ${(waited / 1000).toFixed(0)}s`);

  // ── ② 搓招表里不再有 VV / JVM ──
  const table = JSON.parse(await evalJson(`
    (() => {
      const rows = [...document.querySelectorAll("#combo-list .combo-row")].map(r => ({
        keys: r.querySelector("kbd").textContent,
        group: r.closest(".combo-group")?.querySelector("h3")?.textContent ?? "",
      }));
      const keys = rows.map(r => r.keys);
      return JSON.stringify({
        n: rows.length,
        hasVV: keys.includes("VV"), hasJVM: keys.includes("JVM"),
        single: keys.filter(k => k.length === 1),
        two: keys.filter(k => k.length === 2),
        three: keys.filter(k => k.length === 3).length,
        // 导入（舶来）与自制（自研）技能：必须全是三键
        skills: rows.filter(r => /舶来|自研/.test(r.group)).map(r => r.keys),
        dup: keys.length !== new Set(keys).size,
      });
    })()
  `));
  check("VV / JVM 已从搓招表移除",
    table.n > 0 && !table.hasVV && !table.hasJVM,
    `共 ${table.n} 条 · VV=${table.hasVV} JVM=${table.hasJVM}`);

  /* ── 单键判定：12 基础 + 7 身法 = 19 个单键，J/K 仍是轻击/重击 ── */
  check("19 个基础动作 / 身法改成单键",
    table.single.length === 19 && table.single.includes("J") && table.single.includes("K"),
    `${table.single.length} 个：${table.single.join(" ")}`);
  /* H 让给疾横斩（指令谱挪去了反引号），X 因此回到前缀池。 */
  check("H 已成为单键动作（指令谱不再占字母）",
    table.single.includes("H"),
    `单键含 H=${table.single.includes("H")} · 含 X=${table.single.includes("X")}`);
  check("导入与自制技能全部是三键",
    table.skills.length === 32 && table.skills.every((k) => k.length === 3),
    `${table.skills.length} 条 · 非三键：${table.skills.filter((k) => k.length !== 3).join(" ") || "无"}`);
  check("搓招键位无重复", table.dup === false,
    `两键 ${table.two.length} 条（${table.two.join(" ")}）· 三键 ${table.three} 条`);

  // ── ⑤ 光矛 / 疫种 / 新星光束：fullRange 标记 + 满射程 ──
  const pierce = JSON.parse(await evalJson(`
    (() => {
      const g = window.__dbg?.skillGameplay;
      return JSON.stringify({
        lumen: g?.lumen?.fullRange ?? null,
        blight: g?.blight?.fullRange ?? null,
        beam: g?.beam?.fullRange ?? null,
      });
    })()
  `));
  check("光矛 / 疫种 / 新星光束标记为满射程贯穿",
    pierce.lumen === true && pierce.blight === true && pierce.beam === true,
    JSON.stringify(pierce));

  /* 光标记还不够 —— 真正要验的是**出手那一刻**线段有没有被夹短。
     逐条派发，读 releaseImportedCast 记下的真实长度。
     第一关入场后还有教程弹窗那段演出，comboBlockedReason 会以
     "演出进行中" 拒掉施法 —— 先重试到它真的放出去为止。 */
  const fireAndMeasure = async (combo, id) => {
    let shot = null;
    let why = "";
    for (let attempt = 0; attempt < 40 && !shot; attempt += 1) {
      await evalJson(`window.__dbg.dispatchPerformance(${JSON.stringify(combo)})`);
      why = await evalJson(`document.getElementById("combo-readout")?.textContent ?? ""`);
      for (let i = 0; i < 10 && !shot; i += 1) {
        await sleep(150);
        const raw = await evalJson(`JSON.stringify(window.__dbg?.lastLineCast ?? null)`);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed?.id === id) shot = parsed;
      }
    }
    if (!shot) console.log(`  ${id} 始终没出手 · 最后回显「${why}」`);
    return shot;
  };

  for (const [combo, id, label] of [
    ["ZXL", "lumen", "光矛"],
    ["QXN", "beam", "新星光束"],
  ]) {
    const shot = await fireAndMeasure(combo, id);
    check(`${label}（${combo}）出手时射程打满（不被最近目标夹短）`,
      Boolean(shot && shot.range > 0 && Math.abs(shot.distance - shot.range) < 0.01),
      JSON.stringify(shot));
  }

  // ── ④ 字号下限 22px（技能树不算） ──
  const fonts = JSON.parse(await evalJson(`
    (() => {
      const ids = ["hud-scene","hud-hp","hud-level","combo-readout","hud-meta"];
      const out = {};
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el) out[id] = parseFloat(getComputedStyle(el).fontSize);
      }
      const small = Object.entries(out).filter(([, v]) => v < 22);
      return JSON.stringify({ out, small });
    })()
  `));
  check("玩家可见 HUD 字号 >= 22px",
    fonts.small.length === 0,
    JSON.stringify(fonts.out));

  // ── ① 空格 = 前滚翻 ──
  const pressSpace = async () => evalJson(`
    (() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true }));
      setTimeout(() => window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", bubbles: true })), 60);
      return "1";
    })()
  `);
  const currentClip = async () => JSON.parse(await evalJson(
    `JSON.stringify({ clip: window.__dbg?.character?.animator?.oneShotInfo?.()?.name ?? null })`
  )).clip;

  let rolled = null;
  for (let i = 0; i < 8 && !rolled; i += 1) {
    /* 先等身上没有任何 oneShot 再按 —— 否则读到的可能是上一发施法动作
       （ext_cast3）的残留，那既不是空格触发的，也证明不了滚没滚。 */
    for (let w = 0; w < 40 && await currentClip(); w += 1) await sleep(100);
    await pressSpace();
    for (let f = 0; f < 20; f += 1) {
      await sleep(60);
      const clip = await currentClip();
      if (clip) { rolled = clip; break; }
    }
  }
  check("空格触发前滚翻", Boolean(rolled && /roll/i.test(rolled)), `clip=${rolled}`);

  // ── ③ 逐键弹出：按 J、再按 K，键块应从 1 个变 2 个且 data-step 递增 ──
  const tapKey = async (code) => evalJson(`
    (() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: ${JSON.stringify(code)}, bubbles: true }));
      setTimeout(() => window.dispatchEvent(new KeyboardEvent("keyup", { code: ${JSON.stringify(code)}, bubbles: true })), 40);
      return "1";
    })()
  `);
  const readKeys = async () => JSON.parse(await evalJson(`
    (() => {
      const box = document.getElementById("combo-sequence");
      const keys = [...(box?.children ?? [])];
      return JSON.stringify({
        n: keys.length,
        text: keys.map(k => k.textContent).join(""),
        steps: keys.map(k => k.dataset.step),
        cooldown: document.getElementById("combo-input")?.classList.contains("cooldown") ?? null,
        tracking: document.getElementById("combo-input")?.classList.contains("tracking") ?? null,
        top: Math.round(document.getElementById("combo-input")?.getBoundingClientRect().top ?? -1),
        vh: window.innerHeight,
        // main.js 每帧写下的头顶锚点屏幕坐标 "x,y"
        anchor: stage.dataset.comboAnchor ?? null,
      });
    })()
  `));

  const perf = JSON.parse(await evalJson(
    `JSON.stringify({ mode: window.__dbg?.performance?.enabled ?? null })`
  ));
  console.log(`  演奏模式: ${JSON.stringify(perf)}`);

  /* 逐键弹出用三键技能验：单键动作（J/K）现在按下就立刻出手并清空缓冲，
     停不到"屏幕上留着一个键"的状态。ZXL（光矛）是三键，能完整走完
     1→2→3 三级，正好把"越往后越炫"这条一次验到顶。 */
  await tapKey("KeyZ");
  await sleep(200);
  const after1 = await readKeys();
  await tapKey("KeyX");
  await sleep(200);
  const after2 = await readKeys();
  await tapKey("KeyL");            // ZXL = 光矛
  await sleep(200);
  const after3 = await readKeys();

  check("按键逐个弹出（1 → 2 → 3 键）",
    after1.n === 1 && after2.n === 2 && after3.n === 3,
    `${after1.n} → ${after2.n} → ${after3.n}（${after3.text}）`);
  check("越靠后的键 data-step 越大（越炫）",
    after3.steps.join("") === "123",
    JSON.stringify(after3.steps));
  /* 回显跟随角色头顶：tracking 类要挂上，且元素底边落在锚点上
     （CSS 用 translate(-50%,-100%) 把锚点对到底边中点）。
     锚点和 bottom 必须在**同一次求值**里读 —— 角色一直在动，分两次读会
     隔着几帧的位移，差值就成了"跟丢了"的假象。 */
  const follow = JSON.parse(await evalJson(`
    (() => {
      const el = document.getElementById("combo-input");
      const r = el.getBoundingClientRect();
      const a = (stage.dataset.comboAnchor ?? "").split(",");
      return JSON.stringify({
        tracking: el.classList.contains("tracking"),
        bottom: Math.round(r.bottom), centerX: Math.round(r.left + r.width / 2),
        ax: Number(a[0]), ay: Number(a[1]),
      });
    })()
  `));
  check("回显跟随角色头顶",
    follow.tracking === true
      && Math.abs(follow.bottom - follow.ay) <= 2
      && Math.abs(follow.centerX - follow.ax) <= 2,
    `锚点=(${follow.ax},${follow.ay}) 回显底边中点=(${follow.centerX},${follow.bottom})`);

  /* 冷却变灰：先现放一发光矛把它打进冷却（前面那几发早就转好了），
     紧接着完整搓一次 ZXL —— releasePerformanceCommand 会以"冷却中"
     拒绝并把回显转灰。 */
  await evalJson(`window.__dbg.dispatchPerformance("ZXL")`);
  await sleep(250);
  for (const code of ["KeyZ", "KeyX", "KeyL"]) {
    await tapKey(code);
    await sleep(110);
  }
  await sleep(200);
  const cold = await readKeys();
  const coldWhy = await evalJson(`document.getElementById("combo-readout")?.textContent ?? ""`);
  check("冷却中的搓招回显转灰",
    cold.cooldown === true,
    `${JSON.stringify(cold)} · 回显「${coldWhy}」`);

  /* ── 单键即时出手 ──
     按一下 R（前滚翻）必须当场进动作：不能等第二个键，也不能被当成前缀。
     这是"单键判定"真正要保证的东西，光看表里长度=1 证明不了。 */
  for (let w = 0; w < 40 && await currentClip(); w += 1) await sleep(100);
  let singleClip = null;
  for (let i = 0; i < 6 && !singleClip; i += 1) {
    for (let w = 0; w < 30 && await currentClip(); w += 1) await sleep(100);
    await tapKey("KeyR");
    for (let f = 0; f < 8; f += 1) {      // 0.5s 内必须起来，否则就是在等第二键
      await sleep(60);
      const clip = await currentClip();
      if (clip) { singleClip = clip; break; }
    }
  }
  check("单键按下即时出手（R = 前滚翻）",
    Boolean(singleClip && /roll/i.test(singleClip)), `clip=${singleClip}`);

  /* ── 指令谱开关 = `（反引号）──
     按一下要开、再按一下要关；期间不能有 Alt。 */
  const tapBackquote = async () => evalJson(`
    (() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Backquote", bubbles: true }));
      setTimeout(() => window.dispatchEvent(new KeyboardEvent("keyup", { code: "Backquote", bubbles: true })), 40);
      return "1";
    })()
  `);
  const guideOpen = async () => evalJson(
    `document.getElementById("combo-guide")?.classList.contains("hidden") === false`);
  const guideBefore = await guideOpen();
  await tapBackquote();
  await sleep(250);
  const guideAfter = await guideOpen();
  await tapBackquote();                  // 关回去，别影响后面的地面提示（开谱时不冒）
  await sleep(250);
  const guideBack = await guideOpen();
  check("指令谱开关改成 `（反引号）",
    guideBefore === false && guideAfter === true && guideBack === false,
    `开谱前=${guideBefore} 按一下=${guideAfter} 再按=${guideBack}`);

  /* ── 节奏倍率 = 1（可触发频率减半）──
     倍率是纯常量，直接读源码断言；顺带确认指引条的提前量没跟着翻倍。 */
  const rhythmSrc = readFileSync(new URL("../src/rhythmchain.js", import.meta.url), "utf8");
  const rate = Number(/export const RHYTHM_RATE = ([\d.]+)/.exec(rhythmSrc)?.[1] ?? NaN);
  const guideSrc = readFileSync(new URL("../src/beatguide.js", import.meta.url), "utf8");
  const leadDerived = /const LEAD_STEPS = Math\.max\(1, Math\.round\(4 \/ RHYTHM_RATE\)\)/.test(guideSrc);
  check("节奏条频率减半（RHYTHM_RATE = 1）", rate === 1 && leadDerived,
    `RHYTHM_RATE=${rate} · 指引条提前量随倍率推导=${leadDerived}`);

  // ── 玩家血量 200 ──
  // 血量挂在 window.__campaign（RunState 那一组），不在 __dbg 下
  const vitals = JSON.parse(await evalJson(
    `JSON.stringify({ maxHp: window.__campaign?.maxHp ?? null, hp: Math.round(window.__campaign?.hp ?? -1) })`
  ));
  check("玩家血量上限 200", vitals.maxHp === 200, JSON.stringify(vitals));

  // ── 技能树右侧档案栏字号 ──
  const treeFonts = JSON.parse(await evalJson(`
    (() => {
      const tree = document.getElementById("skill-tree");
      const open = tree?.classList.contains("on") ?? false;
      if (!open) tree?.classList.add("on");
      const pick = (sel) => {
        const el = tree?.querySelector(sel);
        return el ? parseFloat(getComputedStyle(el).fontSize) : null;
      };
      const out = {
        desc: pick(".st-card p"),
        statLabel: pick(".st-stats dt"),
        statValue: pick(".st-stats dd"),
        meta: pick(".st-meta"),
        kicker: pick(".st-card-kicker"),
      };
      if (!open) tree?.classList.remove("on");
      return JSON.stringify(out);
    })()
  `));
  const treeSmall = Object.entries(treeFonts).filter(([, v]) => v != null && v < 15);
  check("技能树右侧档案栏字号已放大",
    treeSmall.length === 0 && (treeFonts.desc ?? 0) >= 18,
    JSON.stringify(treeFonts));

  // ── ⑥ 地面提示：等它自然冒一条 ──
  const hintCount = async () => JSON.parse(await evalJson(
    `JSON.stringify({ active: window.__dbg?.comboHints?.active?.length ?? null,
                      used: window.__dbg?.comboHints?.used?.size ?? null })`
  ));
  let hint = await hintCount();
  for (let i = 0; i < 60 && !(hint.active > 0); i += 1) {
    await sleep(1000);
    hint = await hintCount();
  }
  check("地面浮现未用过的按法提示", hint.active > 0, JSON.stringify(hint));

  /* 亮度：峰值不透明度必须明显高于旧的 0.34。采样在场那条的 material，
     刚淡入/正在淡出时会偏低，所以取几帧里的最大值。 */
  let peak = 0;
  for (let i = 0; i < 24; i += 1) {
    const raw = await evalJson(`
      (() => {
        const list = window.__dbg?.comboHints?.active ?? [];
        const add = list.length ? list[0].material.blending === 2 : null;
        return JSON.stringify({ op: list.length ? list[0].material.opacity : null, add });
      })()
    `);
    const s = JSON.parse(raw);
    if (typeof s.op === "number") peak = Math.max(peak, s.op);
    if (peak > 0.7) break;
    await sleep(120);
  }
  const additive = JSON.parse(await evalJson(`
    (() => {
      const list = window.__dbg?.comboHints?.active ?? [];
      return JSON.stringify({ add: list.length ? list[0].material.blending : null });
    })()
  `));
  check("地面提示比原先更亮", peak > 0.6,
    `峰值不透明度 ${peak.toFixed(2)}（旧版 0.34）· blending=${additive.add}（2=Additive）`);

  /* 攻击音效 ×0.8。无头环境里 AudioContext 常被挂起、量不到真实增益，
     所以断言的是"这条衰减确实接在 play() 的两条分支上"这个结构事实。 */
  const sfxSrc = readFileSync(new URL("../src/sfx.js", import.meta.url), "utf8");
  const level = Number(/const ATTACK_GAIN = ([\d.]+)/.exec(sfxSrc)?.[1] ?? NaN);
  const wired = /const level = isAttackCue\(cueName\) \? gain \* ATTACK_GAIN : gain;/.test(sfxSrc)
    && (sfxSrc.match(/gain: level/g) ?? []).length === 2;
  check("攻击音效缩到 80%", level === 0.8 && wired,
    `ATTACK_GAIN=${level} · 接入 play() 两条分支=${wired}`);

  check("页面无未捕获异常", pageErrors.length === 0,
    pageErrors.length ? pageErrors.slice(0, 3).join(" | ") : "");

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? `✗ ${failed.length} 项未通过` : "✓ 全部通过"}  (${results.length} 项)`);
  cleanup(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error("验证脚本出错:", error.message);
  cleanup(2);
});
