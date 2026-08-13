/**
 * 齿轮佝弹簧头看片：把咬击的压缩 → 弹出 → 回弹逐帧拍下来。
 *
 * ── 为什么必须拍 ──
 * verify-springhead.mjs 判的是曲线和骨骼数值，那些**只能排除明显错误**。
 * 「弹簧读不读得出来」是视觉问题：圈会不会糊成一根管、头弹出去有没有
 * 穿进胸腔、压缩时看不看得见 —— 全都要用眼睛。
 *
 * 直接驱动弹簧的伸长值（`__spring.set()`），不等 Boss 自己起手 ——
 * 软件光栅下要等好几分钟才撞上一次咬击，而且撞不准阶段。
 *
 * 用法: node scripts/shoot-spring.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18907;
const OUT = join(process.cwd(), "shots", "spring");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "shoot-spring"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}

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
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      console.log("  ⚠ " + (d?.exception?.description ?? d?.text ?? "").split("\n").slice(0, 4).join("\n       "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  console.log(`导航 ${BASE}/?level=b2   （齿轮佝）`);
  await send("Page.navigate", { url: `${BASE}/?level=b2` });

  console.log("等加载揭幕 + Boss 入场…");
  const READY = `JSON.stringify({
    loaded: Boolean(document.getElementById("loading")?.classList.contains("done")),
    boss: Boolean(window.__dbg?.boss),
    spring: Boolean(window.__dbg?.boss?.spring?.ok),
  })`;
  let ready = null;
  for (let i = 0; i < 300; i += 1) {
    ready = JSON.parse(await evaluate(READY));
    if (ready.loaded && ready.boss) break;
    if (i % 15 === 14) console.log(`  ${i + 1}s ${JSON.stringify(ready)}`);
    await sleep(1000);
  }
  if (!ready?.boss) throw new Error(`没等到 Boss：${JSON.stringify(ready)}`);
  console.log(`  就绪 ${JSON.stringify(ready)}`);
  if (!ready.spring) {
    console.log("  ⚠ 弹簧未就绪 —— 骨骼没认出来，后面拍的都是静态的");
  }

  // 藏掉浮层，理由同 shoot-cinema
  await evaluate(`(() => {
    for (const id of ["debug", "hint", "moves", "hud", "hud-center", "ride-hud", "boss-hud"]) {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    }
    for (const el of document.querySelectorAll("#tell-ring, #touch")) el.style.display = "none";
    return true;
  })()`);
  await sleep(1500);

  /* ── 把玩家挪到 Boss 面前，再拍 ──
   * **不这么做的话 Boss 根本不在画面里**（实拍：整张只有玩家一个人）。
   * 原因是分镜的机位建在「玩家-Boss 连线」的基里，而 Boss 刚入场时
   * 站在 z=−8，玩家在场心 —— 两人相距 8 米，仰拍机位贴着 Boss 算，
   * 却把玩家和镜头都甩在了几米之外，构图里只剩地面。
   *
   * 传送到 Boss 前方 3.5 米（正是 ATTACK_RANGE 的距离，也就是真打起来时
   * 两人的实际间距）。看片要看的是**战斗中的构图**，不是入场时的。 */
  const placed = await evaluate(`(() => {
    const b = window.__dbg?.boss, c = window.__dbg?.character;
    if (!b || !c) return null;
    const yaw = b.yaw;
    c.position.set(
      b.position.x + Math.sin(yaw) * 3.5,
      b.position.y,
      b.position.z + Math.cos(yaw) * 3.5
    );
    c.velocity?.set(0, 0, 0);
    return { bx: +b.position.x.toFixed(2), bz: +b.position.z.toFixed(2),
             cx: +c.position.x.toFixed(2), cz: +c.position.z.toFixed(2) };
  })()`);
  console.log(`  玩家挪到 Boss 前 3.5m：${JSON.stringify(placed)}`);
  await sleep(800);

  /* 用低角仰拍看弹簧 —— 那颗头在 3.3 米高的 Boss 胸前，
     默认的越肩跟随镜头里只有指甲盖大小。 */
  console.log("\n切到低角仰拍…");
  await evaluate(`window.__cinema.seek("lowAngle", 0.55)`);
  await sleep(1200);

  /* 逐个伸长量拍一张。**直接驱动**而不是等 Boss 起手：
     软件光栅下要等好几分钟才撞上一次咬击，而且撞不准阶段。 */
  const STEPS = [
    { v: 0, tag: "0-rest", desc: "静止" },
    { v: -0.5, tag: "1-squash-half", desc: "压缩一半" },
    { v: -1, tag: "2-squash-full", desc: "压到底（预警最强）" },
    { v: 0, tag: "3-mid", desc: "弹出中途" },
    { v: 1, tag: "4-extend-full", desc: "全伸（咬击命中）" },
    { v: -0.29, tag: "5-recoil", desc: "回弹过冲" },
  ];
  for (const s of STEPS) {
    const got = await evaluate(`window.__spring.set(${s.v})`);
    /* 每一步都**重新起镜头** —— 头的位置变了，机位要跟着重算。
       不重起的话后面几张用的是第一张的机位，弹出去的头会飞出画面。 */
    await evaluate(`window.__cinema.seek("lowAngle", 0.55)`);
    await sleep(900);
    await shoot(s.tag);
    /* 顺便量一下头**朝哪**。前倾的符号没法从 rest pose 推出来
       （rest 是纯 +Y，绕 X 正负转出来的两个方向对称），只能实测：
       头相对颈根的水平偏移，投影到 Boss 的前向上。
       正 = 朝前（对），负 = 朝后（PITCH_AXIS 符号要反）。 */
    const aim = await evaluate(`(() => {
      const b = window.__dbg?.boss;
      const sp = b?.spring;
      if (!sp?.ok) return null;
      const T = window.__THREE;
      const head = new T.Vector3(), rootB = new T.Vector3();
      sp.headPosition(head);
      sp.bones[0].updateWorldMatrix(true, false);
      rootB.setFromMatrixPosition(sp.bones[0].matrixWorld);
      const d = head.clone().sub(rootB);
      const fwd = new T.Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw));
      return {
        up: +d.y.toFixed(3),
        fwd: +d.clone().setY(0).dot(fwd).toFixed(3),
        len: +d.length().toFixed(3),
      };
    })()`);
    console.log(`  ${s.desc.padEnd(18)} extend=${s.v}  → 实际 ${got}  ` +
      `头相对颈根: 前 ${aim?.fwd ?? "?"} 上 ${aim?.up ?? "?"} 长 ${aim?.len ?? "?"}`);
  }

  await evaluate(`window.__spring.release()`);
  console.log(`\n截图在 shots/spring/`);
} catch (error) {
  console.error("失败：", error.message ?? error);
  process.exitCode = 1;
} finally {
  ws?.close();
  chrome.kill();
}
