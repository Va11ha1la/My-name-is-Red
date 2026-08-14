/**
 * 跑酷关看片：在真实赛道上按里程逐点拍。
 *
 * ── verify-parkour 判不出的东西 ──
 * 那个脚本验的是**逻辑**（判定、间距、坑的位置），全部是纯算术，所以不起
 * 浏览器。但它一张图都拍不出来，于是这些完全判不了：
 *
 *   · 装饰件到底摆没摆出来（GLB 在 node 里加载不了，那边只能跳过）
 *   · 朱红墙段在墨黑背景前读不读得出来 —— 这一关**全部的可读性**都压在
 *     这一件事上（见 track.js 里 wallRun 材质的说明）
 *   · 镜头构图：下一个障碍进入视野时够不够远
 *   · NPR 三色化之后整条走廊是不是还和其他地图一个调子
 *
 * 这四样都只能用眼睛判，而用眼睛就得有图。
 *
 * ── 按里程拍，不按时间拍 ──
 * 直接 sleep 几秒再拍的话，拍到哪一段取决于机器快慢（软件光栅下慢十倍），
 * 同一个脚本在两台机器上拍出完全不同的画面，前后对比就无从谈起。
 * 所以直接写 __parkour.runner.distance 跳到指定里程 —— 这一关的
 * distance 本来就是唯一的时间轴（见 chart.js 文件头），跳过去是合法操作。
 *
 * 用法: node scripts/shoot-parkour.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5182";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18911;
const OUT = join(process.cwd(), "shots", "parkour");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "shoot-parkour"), "about:blank",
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
    /* 打前五行堆栈。ReferenceError 的第一行只有 "X is not defined"，
       说明不了它从哪来 —— 这类错误几乎总是循环导入或时序问题，
       只有调用链能分辨。（抄 shoot-cinema 的同一段。） */
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      const text = d?.exception?.description ?? d?.text ?? "";
      console.log("  ⚠ " + text.split("\n").slice(0, 5).join("\n       "));
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      console.log("  ⚠ console: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  console.log(`导航 ${BASE}/parkour.html`);
  await send("Page.navigate", { url: `${BASE}/parkour.html` });

  /* 等赛道和角色都就绪。**两个都要等** —— runner 在角色加载完才创建，
     所以等到 runner 存在就说明两者都好了。软件光栅下 GLB 解析很慢，
     超时给到 3 分钟。 */
  console.log("等赛道 + 角色…");
  const READY = `JSON.stringify({
    runner: Boolean(window.__parkour?.runner),
    track: Boolean(window.__parkour?.track),
    props: window.__parkour?.track ? window.__parkour.track.propCounts() : null,
  })`;
  let ready = null;
  for (let i = 0; i < 180; i += 1) {
    ready = JSON.parse((await evaluate(READY)) ?? "{}");
    if (ready.runner && ready.track) break;
    if (i % 10 === 9) console.log(`  ${i + 1}s ${JSON.stringify(ready)}`);
    await sleep(1000);
  }
  if (!ready?.runner) throw new Error(`没等到就绪：${JSON.stringify(ready)}`);

  console.log(`装饰件：${JSON.stringify(ready.props)}`);
  /* 装饰件一件都没摆出来 = GLB 全加载失败。这时候拍出来是一条光秃秃的
     走廊，而且**看起来完全正常**（几何还在），最容易被当成"就该这样"。
     所以直接报出来。 */
  const propTotal = Object.values(ready.props ?? {}).reduce((a, b) => a + b, 0);
  if (propTotal === 0) console.log("  ⚠ 装饰件一个都没有 —— props 的 GLB 可能全加载失败了");

  // 浮层藏掉：看片要看构图，而构图的判断依赖画面边缘
  await evaluate(`(() => {
    for (const id of ["pk-hud", "pk-keys", "pk-judge", "loading"]) {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    }
    return true;
  })()`);

  /* 拍点：每种障碍各拍一次「刚进视野」和「跟前」，再加起跑和交替墙跑。
     位置由 course 现算 —— 写死米数的话改一次谱面就全部对不上了。 */
  const PLAN = await evaluate(`(() => {
    const c = window.__parkour.track.course;
    const first = (t) => c.find((o) => o.type === t);
    const zig = c.filter((o) => o.type === "wall");
    const shots = [];
    shots.push({ name: "00-起跑", z: 6 });
    const b = first("block");
    if (b) { shots.push({ name: "01-路障-远", z: b.start - 26 }); shots.push({ name: "02-路障-近", z: b.start - 7 }); }
    const l = first("low");
    if (l) { shots.push({ name: "03-低梁-远", z: l.start - 26 }); shots.push({ name: "04-低梁-近", z: l.start - 7 }); }
    const w = first("wall");
    if (w) {
      shots.push({ name: "05-墙段-远", z: w.start - 32 });
      shots.push({ name: "06-墙段-近", z: w.start - 8 });
      shots.push({ name: "07-墙段-中", z: w.start + w.length * 0.4 });
    }
    // 交替墙跑那一句：找相邻两段 side 相反、间距很近的
    for (let i = 1; i < zig.length; i += 1) {
      if (zig[i].side !== zig[i-1].side && zig[i].start - zig[i-1].end < 8) {
        shots.push({ name: "08-交替墙跑", z: zig[i-1].end - 4 });
        break;
      }
    }
    // 三连那一句
    const tri = c.find((o) => o.phrase && o.phrase.indexOf("墙跑→滑铲→跳") === 0);
    if (tri) shots.push({ name: "09-三连", z: tri.start - 12 });
    return JSON.stringify(shots);
  })()`);

  const shots = JSON.parse(PLAN);
  console.log(`拍 ${shots.length} 张 →  shots/parkour/`);

  for (const s of shots) {
    /* 跳到指定里程。**同时要把 pose 复位** —— 上一张如果拍在墙上，
       角色的 roll 和 lift 还留着，下一张会歪着站。 */
    await evaluate(`(() => {
      const r = window.__parkour.runner;
      r.distance = ${s.z};
      r.pose = "run";
      r.poseTime = 0;
      r.armed = null;
      r.intent = null;
      r.wallRunner.cancel(window.__parkour.runner.character);
      // 游标也要跟着跳，否则判定会把跳过的障碍全部记成 miss
      r.cursor = window.__parkour.track.course.findIndex((o) => o.start > ${s.z});
      if (r.cursor < 0) r.cursor = window.__parkour.track.course.length;
      // 停住：不等的话 0.9 秒里又跑出 12 米，拍到的是另一个里程（实测踩过）
      r.paused = true;
      return true;
    })()`);
    // 等几帧让镜头阻尼跟到位（不等的话镜头还停在上一张的位置）
    await sleep(900);
    await shoot(s.name);
    await evaluate(`window.__parkour.runner.paused = false`);
    console.log(`  ✓ ${s.name}  z=${s.z.toFixed(0)}m`);
  }

  console.log("");
  console.log(`✓ 拍完，看图：shots/parkour/`);
} catch (error) {
  console.error("✗", error.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
}
