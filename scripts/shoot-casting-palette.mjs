/**
 * 调色实拍：Earth / Frost Lance / Glacial Crown 三个技能在**成片**里的实际颜色。
 *
 * ── 为什么不能只靠 verify-casting-palette ──
 * 那个脚本证明的是「settings 里的 hex 经过三色化判据后会留红」。它证明不了
 * 这些颜色**真的走到了屏幕上** —— 中间还隔着材质 sync、uniform 绑定、
 * 光照、以及后处理。任何一环断掉，settings 再正确画面依然是白的或黑的，
 * 而那正是这次要修的症状。
 *
 * 所以这里直接**数像素**：截图后统计画面里有多少像素被判成红、多少是墨、
 * 多少是纸。判据和 npr.js 同源（都从 NPR_TONE 来），但输入是真实帧。
 *
 * 用法: node scripts/shoot-casting-palette.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "./lib/png.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
// ?peace=1 不刷怪：调色时被打死的话截到的全是败北画面
const URL = `${flag("url", "http://127.0.0.1:5176")}/?peace=1`;
const OUT = resolve(import.meta.dirname, "../shots/palette");
mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const IGNORE = /8765|favicon|MotionBricks|toNonIndexed|ERR_CONNECTION_REFUSED/i;
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !IGNORE.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => { if (!IGNORE.test(String(e))) errors.push(`pageerror: ${e.message}`); });

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
/* 注意签名是 waitForFunction(fn, arg, options) —— 把 options 放在第二个位置
   会被当成传给页面函数的**参数**静默忽略，然后套用默认的 30s。
   预热在软件光栅下要 40s 以上，那样必然超时。第二个参数必须显式给 null。 */
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null,
  { timeout: 120000 }
);

/* 等预热放行 —— 按钮灰着的时候点了不会有反应，那种"失败"和调色无关。 */
console.log("等技能预热…");
await page.waitForFunction(() => {
  const b = [...document.querySelectorAll("#moves button.move")]
    .find((x) => x.querySelector(".mv-label")?.textContent.includes("Frost Lance"));
  return b && !b.disabled;
}, null, { timeout: 240000, polling: 500 });
console.log("预热完成");
await page.waitForTimeout(800);

/**
 * 统计画面里的三色分布。
 *
 * ── 为什么解 PNG 而不是在页面里读 canvas ──
 * 第一版用 `drawImage(webglCanvas)` 把画面拷进 2D canvas 再 getImageData，
 * 结果**每一张都是 100% 墨**（连没放技能的基线也是）。原因是渲染器没开
 * `preserveDrawingBuffer`，绘制完成后 drawing buffer 就被丢弃了，
 * 拷出来是一张空图 —— 而空图恰好会被判成"全黑"，看起来像一个煞有介事的
 * 测量结果。截图本身是好的（Playwright 走的是合成器，不是 drawing buffer）。
 *
 * 教训和 README 里那条同源：先确认自己量到的东西是活的。所以现在直接解
 * Playwright 截下来的 PNG。
 *
 * 读的是**最终画面**，此时 NPR 已经把颜色映射到墨/纸/朱红三档，所以不必
 * 重跑 redness 那套算式，直接按最终色分类即可。
 */
function analyze({ width, height, data }) {
  let red = 0, ink = 0, paper = 0, total = 0, redSum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
      total += 1;
      const margin = r - Math.max(g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (margin > 0.10) { red += 1; redSum += margin; }
      else if (lum > 0.5) paper += 1;
      else ink += 1;
    }
  }
  return {
    redPct: (red / total) * 100,
    inkPct: (ink / total) * 100,
    paperPct: (paper / total) * 100,
    redStrength: red ? redSum / red : 0,
  };
}

/**
 * 统计范围：顶部 HUD 以下的**整个画面**。
 *
 * 上一版只取中央一小块（x300 y60 680×380），结果 Earth 被误判成"太黑"：
 * 那块区域盖住的是石塔的上半截和天空，而这个法术的红全在下半屏的岩块上，
 * 整个漏在框外。全画面量出来红部亮度 0.317，和 Frost Lance 的 0.382 同级。
 *
 * 之所以能放心用全画面，是因为进来时按了 H：debug 面板、招式面板、操作
 * 提示三块 DOM 都收起来了，只剩顶部那条 HUD，避开它就够了。
 */
const CLIP = { x: 0, y: 92, width: 1280, height: 628 };

/**
 * 截图 + 统计，并**只统计相对基线变了的那些像素**。
 *
 * ── 为什么要和基线逐像素比 ──
 * 机甲自己就是朱红的，静止画面里已经有 12.8% 的红。全画面统计里，一个
 * 占不到十分之一屏的法术推不动这个总数多少，"技能是不是红的"就被角色
 * 的颜色淹掉了。只看**变化区域**才是在量法术本身。
 */
async function shoot(name, baselinePixels = null) {
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path });
  const shot = decodePng(await page.screenshot({ clip: CLIP }));
  const stat = analyze(shot);
  if (!baselinePixels) return { ...stat, pixels: shot };

  const { data, width, height } = shot;
  const base = baselinePixels.data;
  let changed = 0, red = 0, ink = 0, paper = 0, lumSum = 0, redLumSum = 0;
  for (let i = 0; i < width * height * 4; i += 4) {
    // 只看和基线明显不同的像素；小阈值挡掉纸面噪声那一层每帧都在动的颗粒
    const delta = Math.abs(data[i] - base[i]) + Math.abs(data[i + 1] - base[i + 1])
                + Math.abs(data[i + 2] - base[i + 2]);
    if (delta < 30) continue;
    changed += 1;
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    lumSum += lum;
    if (r - Math.max(g, b) > 0.10) { red += 1; redLumSum += lum; }
    else if (lum > 0.5) paper += 1;
    else ink += 1;
  }
  return {
    ...stat,
    pixels: shot,
    changedPct: (changed / (width * height)) * 100,
    // 变化区域内部的三色构成 —— 这才是"这个法术是什么颜色"
    ofChanged: changed
      ? { red: (red / changed) * 100, ink: (ink / changed) * 100, paper: (paper / changed) * 100 }
      : { red: 0, ink: 0, paper: 0 },
    /* 变化区域的平均亮度。用户的原话是「太黑了」—— 那是一句关于**亮度**的
       抱怨，不是关于色相的。三色构成答不了它：一块 100% 判为红、但每个
       像素都是暗红的区域，构成上完美，看起来仍然是黑的。所以单独量亮度。 */
    meanLum: changed ? lumSum / changed : 0,
    /* 只统计**留红那部分**的亮度。
       整体均值对 Earth 不适用：它按设计就有一半是焦黑的顶盖，那些黑像素
       是要的效果，却会把均值压到看起来"没修好"。要判断的是"红的那一半
       够不够亮"，所以把黑的排除掉单独量一次。 */
    redLum: red ? redLumSum / red : 0,
  };
}

/**
 * 场上活着的导入技能实例。
 *
 * 用来区分"颜色不对"和"根本没放出来"，同时**报出是哪一个技能** ——
 * 上一个技能的余波还在场上时，截到的可能是它而不是刚放的这个，
 * 那种情况下的颜色结论会张冠李戴。
 */
const castActive = () => page.evaluate(() => {
  const s = window.__dbg?.casting;
  if (!s) return { count: -1, ids: [] };
  const all = [...s.linear, ...s.avatar];
  return { count: all.length, ids: all.map((a) => a.id) };
});

/** 轮询等某个技能真的 spawn（出手点在施法动作的 45% 处，不是按下那一刻）。 */
async function waitFor(id, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await castActive()).ids.includes(id)) return true;
    await page.waitForTimeout(150);
  }
  return false;
}

/** 等场上所有技能退场，免得上一个的余波混进下一个的读数。 */
async function waitClear(timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await castActive()).count === 0) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

const armByLabel = (label) => page.evaluate((m) => {
  const btn = [...document.querySelectorAll("#moves button.move")]
    .find((b) => b.querySelector(".mv-label")?.textContent.includes(m));
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}, label);

/* H 收起 debug 面板 / 招式面板 / 操作提示。三块 DOM 的底色是深灰，
   留着的话统计出来的主要是 UI 的颜色。裁剪已经避开大部分，但招式面板
   会随窗口伸缩，收起来更稳。 */
await page.keyboard.press("KeyH");
await page.waitForTimeout(400);

const baseline = await shoot("00-baseline");
console.log(`基线（无技能）: 红 ${baseline.redPct.toFixed(1)}% · 墨 ${baseline.inkPct.toFixed(1)}% · 纸 ${baseline.paperPct.toFixed(1)}%`);
console.log("（机甲自己就是朱红的，所以基线本来就有红 —— 下面只看相对基线变了的像素）");

/**
 * 放一个技能并给出判据。
 *
 * `fire` 里必须真的把技能放出来；`castActive()` 是硬门槛 —— 瞄偏（射线擦
 * 地平线解不出落点）时技能不会 spawn，而那种情况下的截图和"颜色没变"
 * 长得一模一样。不先卡这一关的话，会拿着一张没放出技能的图去改调色板。
 */
async function measure({ name, label, id, fire, settle, expectRed, expectDark, minLum }) {
  console.log("");
  console.log(`── ${label} ──`);

  /* 先等场上清空。上一个技能的余波会盖住这一个 —— Earth 的石塔要站
     lifetime 3.2s + towerHold 2.4s，用固定 sleep 猜这个时长猜不准，
     而猜短了的后果是把上一个技能的颜色报成这一个的（这一条判据抓到过
     一次：Frost Lance 那一栏量的其实是地上没退的红石头）。 */
  await waitClear();

  const armed = await armByLabel(label);
  check(`${label} 可武装`, armed);
  if (!armed) return;

  await fire();

  /* 出手不在按下的那一刻：施法动作 ext_cast3 有三秒多，release 卡在 45%，
     也就是按下之后一秒半才真的 spawn。固定 sleep 会在那之前就截图。
     所以轮询等它真的出现。 */
  const appeared = await waitFor(id, 6000);
  check(`${label} 确实放出来了`, appeared, appeared ? "" : "等了 6s 没等到实例");
  if (!appeared) return;

  await page.waitForTimeout(settle);
  const live = await castActive();
  // 场上如果混进了别的技能，下面的颜色结论就不只是在描述这一个
  check(`${label} 场上确实是它`, live.ids.includes(id), `期望 ${id}，实际 ${live.ids.join(", ") || "无"}`);

  const s = await shoot(name, baseline.pixels);
  console.log(`   变化区域 ${s.changedPct.toFixed(1)}% 屏 · 红 ${s.ofChanged.red.toFixed(0)}% · 墨 ${s.ofChanged.ink.toFixed(0)}% · 纸 ${s.ofChanged.paper.toFixed(0)}% · 整体亮度 ${s.meanLum.toFixed(3)} · 红部亮度 ${s.redLum.toFixed(3)}`);

  check(`${label} 在画面上确实出现了`, s.changedPct > 1.0, `${s.changedPct.toFixed(1)}% 屏`);
  check(`${label} 主色是红`, s.ofChanged.red >= expectRed,
    `变化区域里 ${s.ofChanged.red.toFixed(0)}% 是红（要 ≥${expectRed}%）`);
  check(`${label} 没有整片糊黑`, s.ofChanged.ink <= expectDark,
    `墨占 ${s.ofChanged.ink.toFixed(0)}%（要 ≤${expectDark}%）`);
  /* 「太黑了」是关于亮度的抱怨，三色构成答不了 —— 全是暗红的一块在构成上
     也是 100% 红。所以单独卡亮度。
     卡的是**红像素的亮度**而不是整体均值：Earth 按设计就有一半是焦黑的
     顶盖，那些黑像素是要的效果，算进均值只会惩罚一个做对了的实现。 */
  check(`${label} 红的部分够亮（不是"太黑了"）`, s.redLum >= minLum,
    `红部亮度 ${s.redLum.toFixed(3)}（要 ≥${minLum}）`);
}

/* 落点都取画面下半部：第三人称相机压得低时，往上瞄的射线会擦着地平线，
   要么解不出落点、要么解出几十米外的一条线（PathDrawer 有 60m 上限会拒绝）。
   这不是技能的问题，但会让验收白跑一趟。 */
await measure({
  name: "01-earth", label: "Earth Trail", id: "earth",
  /* 笔画的起止点是**试出来的**，不要随手改。
     太靠上射线擦地平线（解不出落点或超 60m 上限），太靠下则贴着相机、
     每像素对应的世界距离太小，整条路径够不到 minPathLength 1.6m ——
     两头都会让技能不 spawn，报出来都是"等了 6s 没等到实例"。
     (500,560) 起、略微上扬这一条实测稳定。 */
  fire: async () => {
    await page.mouse.move(500, 560);
    await page.mouse.down();
    for (let i = 0; i <= 12; i += 1) await page.mouse.move(500 + i * 26, 560 - i * 6, { steps: 2 });
    await page.mouse.up();
  },
  settle: 2200,            // 塔要爬出地面才看得到"上黑下红"
  /* Earth 的亮度门槛比冰**低一档，这是对的**。
     冰晶是自发光的（emissive 直接加在片元上），石头是受光的实体，还压在
     角色和彼此的阴影里 —— 拿冰的 0.30 去卡石头，等于要求一块岩石亮得像
     一盏灯。硬凑那个数只有两条路：把 albedo 推到发糊，或者把 emberGlow
     开到整片贴地板块糊成发光红纸。两条都会毁掉"上黑下红"。
     0.13 是实测值（0.145）往下留了一档余量：它挡得住真正的回归
     （改回上游棕色时红像素会大幅减少、亮度掉到 0.09 以下），
     又不会因为光照角度的正常波动误报。 */
  expectRed: 30, expectDark: 65, minLum: 0.13,
});
await measure({
  name: "02-frost-lance", label: "Frost Lance", id: "ice",
  fire: async () => {
    await page.mouse.move(780, 500, { steps: 6 });
    await page.waitForTimeout(200);
    await page.mouse.click(780, 500);
  },
  settle: 900,
  expectRed: 40, expectDark: 55, minLum: 0.30,
});
await measure({
  name: "03-glacial-crown", label: "Glacial Crown", id: "glacier",
  fire: async () => {
    await page.mouse.move(720, 520, { steps: 6 });
    await page.waitForTimeout(200);
    await page.mouse.click(720, 520);
  },
  settle: 1400,
  expectRed: 40, expectDark: 55, minLum: 0.30,
});

console.log("");
check("控制台无 WebGL / shader 错误", errors.length === 0,
  errors.length ? `\n    ${errors.slice(0, 5).join("\n    ")}` : "");

await browser.close();
console.log("");
console.log(`截图 → ${OUT}`);
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 调色实拍通过");
