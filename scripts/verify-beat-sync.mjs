/**
 * 验证节拍系统：MikuTap 式 BGM（beatloop）+ 出招踩点 + 动作提速。
 *
 * ── 为什么不能靠截图 ──
 * 「音乐踩没踩上拍」是时间上的量，一张静止的图里，BGM 在放和没放长得一样。
 * 所以全用可采样的标志：
 *   scheduledCount  旧网格鼓点计数（已关掉，应为 0）
 *   conductor.beat  节拍时钟是否随音频时钟前进
 *   oneShot.timeScale  动作的实际播放速度（提速 + 踩点加成的合值）
 *   位移曲线         滑铲是不是真的更远
 *
 * 用法: node scripts/verify-beat-sync.mjs [url]
 *   url 默认 http://127.0.0.1:5178/?scene=arena&peace=1&nowarm=1
 *   peace 关敌人（测动作位移），nowarm 跳预热（软件光栅下预热要几分钟）。
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5178/?scene=arena&peace=1&nowarm=1";
const PROFILE = join(tmpdir(), "mecha-verify-beat");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18880;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 期望值 = 招式自己的 timeScale × 全局 PLAYER_ACTION_SPEED。
 *
 * ── 为什么从源码读，不写死数字 ──
 * 第一版把 roll 写死成 1.7×2.30，而工作区里 roll 后来被调成 1.0，
 * 于是验证报"失败"，但游戏其实没坏 —— 只是手感被调过。
 * 调手感是常事，一个会因为调手感就变红的断言只会被无视。
 * 现在解析源码取值：**验证的是"配置有没有被生效"**（招式表 → 实际
 * animator.timeScale 这条链路），而不是"某个具体数字"。 */
const src = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
const globalSpeed = Number(/const PLAYER_ACTION_SPEED = ([\d.]+)/.exec(src)?.[1] ?? 1);
const moveTs = (key) => {
  const line = src.split("\n").find((row) => row.includes(`${key}: { clip:`));
  const inner = Number(/timeScale: ([\d.]+)/.exec(line ?? "")?.[1] ?? NaN);
  return inner * globalSpeed;
};
/* light 是数组（连段两下），单独抓那两条 */
const lightTs = [...src.matchAll(/\{ clip: "m_slash_[hd]", timeScale: ([\d.]+)/g)]
  .map((m) => Number(m[1]) * globalSpeed);
const TS = {
  light0: lightTs[0],
  light1: lightTs[1],
  roll: moveTs("roll"),
  slide: moveTs("slide"),
};
const BONUS_TRIES = 12;
const SLIDE_MIN_TRAVEL = 1.0;   // 米。滑铲位移 ×1.6 后至少要滑这么远

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1200,700",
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

  /* 等角色就绪 + BGM 起播 + 谱面解码完成 */
  const evalJson = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval failed");
    return r.result?.value;
  };
  const ready = async () => evalJson(
    `JSON.stringify({
       char: Boolean(window.__dbg?.character),
       playing: window.__dbg?.bgm?.playing ?? false,
       ready: window.__dbg?.bgm?.ready ?? false,
     })`
  ).then(JSON.parse);
  let st = null;
  for (let i = 0; i < 120; i += 1) {
    st = await ready();
    if (st.char && st.playing && st.ready) break;
    await sleep(500);
  }
  console.log(`就绪: ${JSON.stringify(st)}`);
  check("角色就绪 + BGM 起播 + 谱面解码", Boolean(st?.char && st?.playing && st?.ready), JSON.stringify(st));

  /* 入场建立镜头 + 定场镜头期间输入被整段冻结（main.js 里 input.endFrame +
     return，两道：levelArrival.walking 和 gameplayCameraIntro）。
     软件光栅下 dt 被夹在 0.05，这两段在墙上时间比正常慢几倍 ——
     不等到都结束就按键，全部白按。 */
  const unfrozen = async () => evalJson(
    `JSON.stringify({
       arrival: stage.dataset.arrivalWalking ?? "0",
       cam: stage.dataset.cameraIntro ?? null,
     })`
  ).then(JSON.parse);
  let waited = 0;
  let gates = null;
  while (waited < 120000) {
    gates = await unfrozen();
    if (gates.arrival === "0" && gates.cam === "0") break;
    await sleep(1000);
    waited += 1000;
  }
  console.log(`输入解冻（等了 ${(waited / 1000).toFixed(0)}s · ${JSON.stringify(gates)}）`);
  check("入场 + 定场镜头结束（输入解冻）", waited < 120000);

  const clock = await evalJson(
    `JSON.stringify({
       bpm: window.__dbg?.conductor?.bpm,
       beatsPerBar: window.__dbg?.conductor?.beatsPerBar,
       condPlaying: window.__dbg?.conductor?.playing,
       gapMs: window.__dbg?.bgm?.gapMs,
     })`
  ).then(JSON.parse);
  check("Conductor 接上网格（280BPM = 八分步 · 8 步一小节）",
    clock.bpm === 280 && clock.beatsPerBar === 8 && clock.condPlaying === true && clock.gapMs === 60000 / 280,
    JSON.stringify(clock));

  /* 第一次按键同时解锁 AudioContext（浏览器的用户手势要求） */
  const press = async (code, key, vk) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(50);
    await send("Input.dispatchKeyEvent", { type: "keyUp", code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };

  /* 采样招式状态：等 show.move 出现（踩点吸附可能把起手延到拍线） */
  const waitMove = async (timeoutMs = 500) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const s = await evalJson(
        `JSON.stringify({
           clip: window.__dbg?.show?.move?.clip ?? null,
           ts: window.__dbg?.character?.animator?.oneShot?.timeScale ?? null,
         })`
      ).then(JSON.parse);
      if (s.clip) return s;
      await sleep(60);
    }
    return { clip: null, ts: null };
  };

  /* 等当前招式整段播完。animator.play 对正在播的同一条 oneShot 不打断
     （连点不会卡在第一帧），前一段没完就按下一个键会读到残留的 clip ——
     滑铲那条断言就是这么误报成 m_roll 的。 */
  const waitIdle = async (timeoutMs = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const busy = await evalJson(`Boolean(window.__dbg?.show?.move)`);
      if (!busy) return true;
      await sleep(80);
    }
    return false;
  };

  /* ── 1) 平A 二连斩提速 ──
   * J 在 light[0]/light[1] 之间交替，两段的 base 不同，分别判。 */
  await press("KeyJ", "j", 74);
  const j0 = await waitMove();
  const light0Ok = j0.clip === "m_slash_h" && (j0.ts ?? 0) >= TS.light0 - 0.02;
  const light1Ok = j0.clip === "m_slash_d" && (j0.ts ?? 0) >= TS.light1 - 0.02;
  check("平A 第一下出招且提速达标（两段其一）", light0Ok || light1Ok, `${j0.clip} ×${j0.ts}`);
  await sleep(700);
  await press("KeyJ", "j", 74);
  const j = await waitMove();
  const l0b = j.clip === "m_slash_h" && (j.ts ?? 0) >= TS.light0 - 0.02;
  const l1b = j.clip === "m_slash_d" && (j.ts ?? 0) >= TS.light1 - 0.02;
  check("平A 第二下出招且提速达标（两段其一）", l0b || l1b, `${j.clip} ×${j.ts}`);
  await waitIdle(4000);

  /* ── 2) 空格 = 前滚翻；连按不能重播累计根运动 ── */
  const readPlayerXZ = async () => evalJson(
    `JSON.stringify([window.__dbg.character.position.x, window.__dbg.character.position.z])`
  ).then(JSON.parse);
  const rollStart = await readPlayerXZ();
  await press("Space", " ", 32);
  const sp = await waitMove();
  check(`空格 = 前滚翻 m_roll 且提速 ≥${TS.roll.toFixed(2)}×`, sp.clip === "m_roll" && (sp.ts ?? 0) >= TS.roll - 0.02,
    `${sp.clip} ×${sp.ts}`);

  let previousRollPos = await readPlayerXZ();
  let maxRollStep = 0;
  let maxRepeatStep = 0;
  let repeatedWhileActive = 0;
  for (let i = 0; i < 18; i += 1) {
    if (i === 2 || i === 5) {
      const active = await evalJson(`window.__dbg?.actionState?.clip === "m_roll"`);
      if (active) {
        repeatedWhileActive += 1;
        const beforeRepeat = await readPlayerXZ();
        await press("Space", " ", 32);
        const afterRepeat = await readPlayerXZ();
        maxRepeatStep = Math.max(maxRepeatStep, Math.hypot(
          afterRepeat[0] - beforeRepeat[0], afterRepeat[1] - beforeRepeat[1]
        ));
      }
    } else {
      await sleep(45);
    }
    const position = await readPlayerXZ();
    maxRollStep = Math.max(maxRollStep, Math.hypot(
      position[0] - previousRollPos[0], position[1] - previousRollPos[1]
    ));
    previousRollPos = position;
    const active = await evalJson(`window.__dbg?.actionState?.clip === "m_roll"`);
    if (!active && i > 6) break;
  }
  const rollEnd = await readPlayerXZ();
  const rollTravel = Math.hypot(rollEnd[0] - rollStart[0], rollEnd[1] - rollStart[1]);
  check(`连按空格仍只结算一次前滚（重复 ${repeatedWhileActive} 次 · ${rollTravel.toFixed(2)}m · 采样最大 ${maxRollStep.toFixed(2)}m）`,
    repeatedWhileActive >= 1 && rollTravel >= 3.4 && rollTravel <= 5.4);
  check(`连按空格没有额外跃迁（按键期间 ${maxRepeatStep.toFixed(2)}m < 1.4m）`,
    maxRepeatStep < 1.4);
  await waitIdle(4000);

  const sideStart = await readPlayerXZ();
  const sideYaw = await evalJson(`window.__dbg.character.yaw`);
  const sideStarted = await evalJson(`window.__dbg.tryMove("sideflip")`);
  await waitIdle(4000);
  const sideEnd = await readPlayerXZ();
  const sideDx = sideEnd[0] - sideStart[0];
  const sideDz = sideEnd[1] - sideStart[1];
  const sideForward = sideDx * Math.sin(sideYaw) + sideDz * Math.cos(sideYaw);
  const sideLateral = -sideDx * Math.cos(sideYaw) + sideDz * Math.sin(sideYaw);
  check(`侧空翻是大横移（横向 ${sideLateral.toFixed(2)}m · 前向 ${sideForward.toFixed(2)}m）`,
    sideStarted === true && sideLateral >= 4.7 && Math.abs(sideForward) < 0.8);

  /* ── 3) 攻击完整后摇锁；只有踩点攻击能在后摇取消 ──
   * 通过 DEV 调试入口显式传 beatHit，避免测试结果取决于启动时随机拍相位；
   * 入口内部仍走真实 playMove。 */
  const spellStarted = await evalJson(`window.__dbg.tryMove("spellCast")`);
  await sleep(40);
  const earlyBlocked = await evalJson(`window.__dbg.tryMove("dash", { beatHit: false })`);
  const earlyState = await evalJson(`JSON.stringify(window.__dbg.actionState)`).then(JSON.parse);
  check("攻击出手前不能被普通动作覆盖",
    spellStarted === true && earlyBlocked === false && earlyState.clip === "m_cast_push",
    JSON.stringify(earlyState));

  let recoveryState = null;
  for (let i = 0; i < 160; i += 1) {
    recoveryState = await evalJson(`JSON.stringify(window.__dbg.actionState)`).then(JSON.parse);
    if (recoveryState.recovery) break;
    await sleep(25);
  }
  check("攻击进入最后释放点之后的真实后摇", recoveryState?.recovery === true,
    JSON.stringify(recoveryState));
  const recoveryBlocked = await evalJson(`window.__dbg.tryMove("dash", { beatHit: false })`);
  const stillSpell = await evalJson(`window.__dbg.actionState.clip`);
  check("普通攻击不能取消后摇", recoveryBlocked === false && stillSpell === "m_cast_push");

  const dashStart = await readPlayerXZ();
  const beatAccepted = await evalJson(`window.__dbg.tryMove("dash", { beatHit: true })`);
  await sleep(40);
  const beatState = await evalJson(`JSON.stringify(window.__dbg.actionState)`).then(JSON.parse);
  check("踩点攻击可以取消后摇", beatAccepted === true && beatState.clip === "m_dash",
    JSON.stringify(beatState));
  await waitIdle(4000);
  const dashEnd = await readPlayerXZ();
  const dashTravel = Math.hypot(dashEnd[0] - dashStart[0], dashEnd[1] - dashStart[1]);
  check(`前冲斩加速后位移提高（实测 ${dashTravel.toFixed(2)}m）`,
    dashTravel >= 4.5 && dashTravel <= 6.8);

  /* ── 4) 滑铲：速度 ×2 + 位移 ×1.6 ──
   *
   * **不走空格。** runSpace 现在是无条件前滚翻（用户的选择），滑铲只挂
   * 面板按钮（MOVES 里 id="slide"、badge="点"）。所以这里直接点面板 ——
   * 那本来就是这条招式唯一的入口，测它才是测真实路径。
   * 面板按钮由 movepanel.js 从 MOVES 生成，data-move 是 id。 */
  await send("Input.dispatchKeyEvent", { type: "keyDown", code: "KeyW", key: "w", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", code: "ShiftLeft", key: "Shift", windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16 });
  await sleep(1200);
  const startPos = await evalJson(
    `JSON.stringify([...window.__dbg.character.position.x.toFixed(3), window.__dbg.character.position.z.toFixed(3)].map(Number))`
  ).then(JSON.parse);
  const clicked = await evalJson(`(() => {
    const btn = Array.from(document.querySelectorAll("#moves button"))
      .find((b) => /滑铲/.test(b.textContent || ""));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) console.log("  [警告] 面板上找不到滑铲按钮");
  const sl = await waitMove();
  let maxTravel = 0;
  for (let i = 0; i < 20; i += 1) {
    await sleep(80);
    const p = await evalJson(
      `JSON.stringify([...window.__dbg.character.position.x.toFixed(3), window.__dbg.character.position.z.toFixed(3)].map(Number))`
    ).then(JSON.parse);
    const d = Math.hypot(p[0] - startPos[0], p[1] - startPos[1]);
    if (d > maxTravel) maxTravel = d;
  }
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: "KeyW", key: "w", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: "ShiftLeft", key: "Shift", windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16 });
  check(`滑铲 m_slide 且提速 ≥${TS.slide.toFixed(2)}×（面板触发）`, sl.clip === "m_slide" && (sl.ts ?? 0) >= TS.slide - 0.02,
    `${sl.clip} ×${sl.ts}`);
  check(`滑铲位移更远（实测 ${maxTravel.toFixed(2)}m ≥ ${SLIDE_MIN_TRAVEL}m）`, maxTravel >= SLIDE_MIN_TRAVEL);
  await sleep(600);

  /* ── 4) 垫乐循环 + 节拍时钟在走（网格鼓点已关掉，不再看 scheduledCount） ── */
  const b1 = await evalJson(
    `JSON.stringify({ n: window.__dbg.bgm.scheduledCount, playing: window.__dbg.bgm.playing,
       beat: +window.__dbg.conductor.beat.toFixed(2) })`
  ).then(JSON.parse);
  await sleep(1500);
  const b2 = await evalJson(
    `JSON.stringify({ n: window.__dbg.bgm.scheduledCount, playing: window.__dbg.bgm.playing,
       beat: +window.__dbg.conductor.beat.toFixed(2) })`
  ).then(JSON.parse);
  const scheduleAdvanced = b2.n > b1.n;
  const loopStillPlaying = b1.n === 0 && b2.n === 0 && b1.playing && b2.playing && b2.beat > b1.beat;
  check("BGM 采样仍在排程/循环", scheduleAdvanced || loopStillPlaying,
    `${b1.n} → ${b2.n} · playing ${b1.playing}/${b2.playing}`);
  check("节拍时钟前进（beat 增长）", b2.beat > b1.beat, `${b1.beat} → ${b2.beat}`);

  /* ── 5) 踩点加成 + 朱红粒子反馈：多次按 J，至少一次撞进 ±90ms 完美窗
     （期望概率 42%，12 次全空 ≈ 0.1%）──
   * 连按会让第二段排队，base 按各自的 clip 判（light1 的 base 低一档）。
   * 粒子爆完回吸（寿命约 0.5s），每按一次后短间隔连采取峰值。 */
  let bonus = 0;
  let orbPeak = 0;
  for (let i = 0; i < BONUS_TRIES; i += 1) {
    await press("KeyJ", "j", 74);
    const m = await waitMove(450);
    const base = m.clip === "m_slash_d" ? TS.light1 : TS.light0;
    if (m.clip && (m.ts ?? 0) >= base * 1.12) bonus += 1;
    for (let k = 0; k < 6; k += 1) {
      const n = await evalJson(`window.__dbg?.vermilion?.items?.length ?? 0`);
      if (n > orbPeak) orbPeak = n;
      await sleep(70);
    }
    await sleep(180 + (i % 3) * 90);
  }
  check(`踩点加成出现（12 次中 ${bonus} 次 ≥ +12% 提速）`, bonus >= 1);
  check(`踩点朱红粒子爆出（12 轮峰值 ${orbPeak} 颗 > 0）`, orbPeak > 0);

  /* ── 6) 节奏指引条：可见、标记在动、位置和判定同源 ──
   * 标记的 transform 偏移必须随时间变化（每帧从 conductor.beat 算），
   * 静止就说明它没接上音频时钟 —— 那正是"看着压在环上却判不中"的成因。 */
  const guideState = await evalJson(
    `JSON.stringify({
       on: document.getElementById("beat-guide")?.classList.contains("on") ?? false,
       conductor: window.__dbg?.conductor?.playing ?? false,
     })`
  ).then(JSON.parse);
  check("节奏指引条显示状态与 Conductor 一致",
    guideState.on === guideState.conductor, JSON.stringify(guideState));

  const marksAt = async () => evalJson(
    `JSON.stringify(Array.from(document.querySelectorAll("#beat-track > .beat-mark"))
       .map((m) => m.style.transform))`
  ).then(JSON.parse);
  const m1 = await marksAt();
  await sleep(120);
  const m2 = await marksAt();
  check(`指引条标记状态正确（${m1.length} 个标记）`,
    !guideState.conductor || (m1.length > 0 && JSON.stringify(m1) !== JSON.stringify(m2)));

  /* 环大小 = 判定窗的可视化：标记压进环里应当等于系统判命中。
     ringRatio = 90ms / (每步秒数 × 4 步)，环半径占半程该是这个比例。 */
  const ringGeom = await evalJson(
    `JSON.stringify({
       trackW: document.getElementById("beat-track")?.clientWidth ?? 0,
       ringW: document.getElementById("beat-ring")?.getBoundingClientRect().width ?? 0,
       spb: window.__dbg?.conductor?.secondsPerBeat ?? 0,
     })`
  ).then(JSON.parse);
  const wantRatio = 0.09 / (ringGeom.spb * 4);
  const gotRatio = ringGeom.ringW / (ringGeom.trackW * 0.5);
  check(`判定环大小≈判定窗（期望 ${(wantRatio * 100).toFixed(1)}% · 实际 ${(gotRatio * 100).toFixed(1)}%）`,
    Math.abs(gotRatio - wantRatio) < 0.06);

  /* ── 7) 无页面异常 ── */
  check("无页面异常", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  cleanup(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  cleanup(1);
});
