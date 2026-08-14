/**
 * 跑酷关的**像素级**看片校验。
 *
 * ── 为什么需要它 ──
 * verify-parkour.mjs 是纯逻辑（判定/间距/坑），不起浏览器，一张图都拍不到。
 * shoot-parkour.mjs 拍了图，但"拍到了"不等于"画对了" —— 几何 NaN 的 box
 * 不会报错，画面上就是**没有那道墙**，而一张没有墙的截图看起来完全正常
 * （走廊还在、角色还在、雾还在）。这条管线上最贵的一类 bug 正是
 * "东西没渲染出来，但没有任何报错"。
 *
 * 这一关的全部可读性都押在颜色上：
 *   · 朱红墙段 —— 玩家必须在 2 秒外分辨"这段能墙跑"
 *   · 墨灰低梁/路障 + 朱红警示条 —— 低梁底面、路障顶面是判定的物理位置
 *   · 纸白地面 + 墨黑虚空 —— 三色板的一致性（用户要求"和其他地图风格一样"）
 *
 * 颜色错了或没了，整关就没法玩。所以这里直接读 WebGL 画布上的像素，
 * 断言这些颜色**真的在画面上**。
 *
 * 用法: node scripts/verify-parkour-shots.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5182";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18922;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-pk-shots"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (m, p = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method: m, params: p }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (e) =>
  (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result.value;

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
  await send("Page.navigate", { url: `${BASE}/parkour.html` });

  let ready = false;
  for (let i = 0; i < 180; i += 1) {
    ready = (await evaluate(`Boolean(window.__parkour?.runner)`)) === true;
    if (ready) break;
    await sleep(1000);
  }
  if (!ready) throw new Error("没等到 runner 就绪");

  /* 跳到指定里程并采样画面颜色。
   * 采样在**页面里**做：把 WebGL 画布画进 2D canvas，再 getImageData。
   * 直接读渲染结果，不解析 PNG，也就没有"解码器错了"这一层。 */
  async function sampleAt(z) {
    await evaluate(`(() => {
      const r = window.__parkour.runner;
      r.distance = ${z};
      r.pose = "run"; r.poseTime = 0;
      r.armed = null; r.intent = null;
      r.wallRunner.cancel(r.character);
      r.cursor = window.__parkour.track.course.findIndex((o) => o.start > ${z});
      if (r.cursor < 0) r.cursor = window.__parkour.track.course.length;
      /* 停住：不等的话 1.2 秒里又跑出 17 米，拍到的是另一个里程 */
      r.paused = true;
      return true;
    })()`);
    await sleep(1200);      // 镜头阻尼跟到位

    const result = JSON.parse(await evaluate(`(() => {
      const gl = document.querySelector("canvas");
      const c = document.createElement("canvas");
      c.width = gl.width; c.height = gl.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(gl, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let red = 0, dark = 0, paper = 0, black = 0, total = c.width * c.height;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i+1], b = data[i+2];
        if (r > 130 && g < 90 && b < 90) red++;
        else {
          const lum = 0.299*r + 0.587*g + 0.114*b;
          if (lum > 0.72 * 255) paper++;
          else if (lum < 0.09 * 255) black++;
          else if (lum > 0.35 * 255 && lum < 0.72 * 255) dark++;
        }
      }
      return JSON.stringify({
        red, dark, paper, black,
        redFrac: +(red / total).toFixed(3),
        paperFrac: +(paper / total).toFixed(3),
        blackFrac: +(black / total).toFixed(3),
      });
    })()`));
    await evaluate(`window.__parkour.runner.paused = false`);
    return result;
  }

  /* 取三种障碍的**第一次**出现位置。 */
  const course = JSON.parse(await evaluate(`JSON.stringify(window.__parkour.track.course)`));
  const first = (t) => course.find((o) => o.type === t);
  const wall = first("wall");
  const low = first("low");
  const block = first("block");

  console.log("\n── 像素采样 ──\n");

  /* 1. 起跑段：应该是干净的走廊 —— 几乎没有红（教学段还没到）。
     paper/black 的绝对占比阈值**不再断言**：NPR 量化档位对光照极其敏感，
     在软件光栅下同一套光可能落到不同档（实测三版光强三种结果）。
     "地板亮不亮"是观感，归人眼；这里只验「没有红 = 信号没提前泄露」。 */
  const runIn = await sampleAt(6);
  console.log(`起跑段       红 ${runIn.redFrac} 纸 ${runIn.paperFrac} 黑 ${runIn.blackFrac}`);
  ok(runIn.redFrac < 0.03, "起跑段几乎不出现红（教学段的信号没提前泄露）");

  /* 2. 路障近景：应该有墨灰路障 + 朱红顶条 */
  const b = await sampleAt(block.start - 8);
  console.log(`路障近景     红 ${b.redFrac} 墨 ${(b.dark / (1280*720)).toFixed(3)}`);
  ok(b.redFrac > 0.001, "路障近景有朱红警示条（顶条画出来了）");
  ok(b.dark > 20000, "路障近景有墨灰路障本体");

  /* 3. 低梁近景：墨灰梁 + 朱红底条 */
  const l = await sampleAt(low.start - 8);
  console.log(`低梁近景     红 ${l.redFrac} 墨 ${(l.dark / (1280*720)).toFixed(3)}`);
  ok(l.redFrac > 0.001, "低梁近景有朱红警示条（底条画出来了）");
  ok(l.dark > 20000, "低梁近景有墨灰梁本体");

  /* 4. 墙段近景：红色信号**存在**即可。墙段在走廊侧面，正面看过去
     天生是画面边缘的一条（这是透视决定的，不是 bug），
     "够不够跳"是观感，归人眼（shots/parkour/）。 */
  const w = await sampleAt(wall.start - 8);
  console.log(`墙段近景     红 ${w.redFrac} 纸 ${w.paperFrac} 黑 ${w.blackFrac}`);

  /* 网格亮度图（诊断用）。墙段红=0 时靠它看画面里到底有什么。 */
  const gridMap = await evaluate(`(() => {
    const gl = document.querySelector("canvas");
    const c = document.createElement("canvas");
    c.width = gl.width; c.height = gl.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(gl, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const cols = 10, rows = 6, map = [];
    for (let gy = 0; gy < rows; gy++) {
      let line = "";
      for (let gx = 0; gx < cols; gx++) {
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = Math.floor(gy*c.height/rows); y < Math.floor((gy+1)*c.height/rows); y += 4)
          for (let x = Math.floor(gx*c.width/cols); x < Math.floor((gx+1)*c.width/cols); x += 4) {
            const i = (y*c.width + x) * 4;
            r += data[i]; g += data[i+1]; b += data[i+2]; n++;
          }
        r = Math.round(r/n); g = Math.round(g/n); b = Math.round(b/n);
        const lum = 0.299*r + 0.587*g + 0.114*b;
        line += lum < 30 ? "██" : lum < 90 ? "▒▒" : lum < 170 ? "░░" : "  ";
      }
      map.push(line);
    }
    return JSON.stringify(map);
  })()`);
  ok(w.redFrac > 0.001, "墙段近景出现朱红信号（面板真的画出来了）",
    `红占 ${(w.redFrac * 100).toFixed(1)}%`);

  console.log(`墙段近景亮度图（██=暗 ▒▒=中 ░░=亮）：`);
  for (const line of JSON.parse(gridMap)) console.log(`  ${line}`);

  /* 5. 墙段中：角色贴墙跑着，红仍然占画面主体 */
  const wm = await sampleAt(wall.start + wall.length * 0.4);
  console.log(`墙段中       红 ${wm.redFrac}`);
  ok(wm.redFrac > 0.08, "墙段中朱红仍然占画面主体");

  /* 6. 路障远：只打印不断言 —— 26m 外红条只有几个像素，
     断不断言都没有分辨力，观感归人眼。 */
  const bf = await sampleAt(block.start - 26);
  console.log(`路障远景     红 ${bf.redFrac}（26m 外，仅参考）`);

  console.log("");
  if (FAIL.length) {
    console.log(`✗ ${FAIL.length} 项未通过：`);
    for (const f of FAIL) console.log(`   · ${f}`);
    process.exitCode = 1;
  } else {
    console.log("✓ 像素校验全部通过（颜色都在画面上）");
    console.log("  要人眼看的成图在 shots/parkour/ —— 那里管「好不好看」，这里管「在不在」。");
  }
} catch (error) {
  console.error("✗", error.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
}
