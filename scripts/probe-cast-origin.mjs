/**
 * 直线技能起点偏移：把三个"起点"同时量出来，看是谁在漂。
 *
 * ── 为什么要三个一起量 ──
 * 玩家看到的"起点偏了"可能来自三处完全不同的地方，而截图上长得一模一样：
 *
 *   A. 瞄准指示器的 origin ≠ 角色脚下   → 输入层的问题（setOrigin 喂错了）
 *   B. 技能 spawn 的 origin ≠ 瞄准 origin → 锁参数那一步的问题
 *   C. 技能自己的视觉 ≠ 它的 origin      → 上游 Ability 的问题
 *
 * 只截图的话三种都表现为"效果没长在脚下"。所以这里在**同一帧**里
 * 读四个值：角色 position、aim.origin、ability.origin、ability.group 的世界坐标。
 * 差在哪一段，答案就在哪一段。
 *
 * 用法: node scripts/probe-cast-origin.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const URL = `${flag("url", "http://127.0.0.1:5176")}/?peace=1`;

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [err]", m.text()); });
page.on("pageerror", (e) => console.log("  [pageerror]", e.message));

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null, { timeout: 340000, polling: 1000 }
);
console.log("揭幕完成\n");
await page.keyboard.press("KeyH");
await page.waitForTimeout(600);

/* 探针要拿到 casting 内部对象，靠 __dbg 暴露的 getter 不够（那只给了快照）。
   这里改从 window.__dbg.castingRaw 取；没有就退回快照，至少能看 A 和 B。 */
const readState = () => page.evaluate(() => {
  const d = window.__dbg ?? {};
  const raw = d.castingRaw ?? null;
  const ch = d.character ?? null;
  const aim = raw?.aim ?? null;
  const v = (o) => (o ? { x: +o.x.toFixed(3), y: +o.y.toFixed(3), z: +o.z.toFixed(3) } : null);
  const abilities = (raw?.linear?.active ?? []).map((a) => {
    /* 直接从 matrixWorld 抠平移列。getWorldPosition 要一个真的 Vector3，
       而 evaluate 里没有 THREE —— 传字面量对象会在 setFromMatrixPosition 上炸。 */
    const e = a.group?.matrixWorld?.elements;
    const wp = e ? { x: e[12], y: e[13], z: e[14] } : null;
    return {
      element: a.element, phase: a.phase, u: +(a.u ?? 0).toFixed(3),
      origin: v(a.origin), position: v(a.position),
      groupWorld: v(wp),
      groupMatrixPos: a.group ? v({
        x: a.group.matrix.elements[12],
        y: a.group.matrix.elements[13],
        z: a.group.matrix.elements[14],
      }) : null,
      direction: v(a.direction), length: +(a.length ?? 0).toFixed(3),
    };
  });
  return {
    character: v(ch?.position),
    characterYaw: ch ? +ch.yaw.toFixed(3) : null,
    aimOrigin: v(aim?.origin), aimDistance: aim ? +aim.distance.toFixed(3) : null,
    aimDirection: v(aim?.direction), aimValid: aim?.valid, aimArmed: aim?.isArmed,
    abilities,
  };
});

const armByLabel = (label) => page.evaluate((m) => {
  const btn = [...document.querySelectorAll("#moves button.move")]
    .find((b) => b.querySelector(".mv-label")?.textContent.includes(m));
  if (!btn) return "missing";
  if (btn.disabled) return "disabled";
  btn.click();
  return "ok";
}, label);

const dist = (a, b) => (a && b
  ? Math.hypot(a.x - b.x, a.z - b.z) : NaN);

/**
 * 一轮测量。
 * @param moving 施法**期间**是否按着 W 往前跑 —— 这是关键变量：
 *   位置在"确认那一刻"锁定，而出手在施法动作 45% 处，中间隔着约 0.4 秒。
 *   站着不动量不出任何东西（三段全 0），跑动中才暴露。
 */
async function probe(skill, moving) {
  const tag = moving ? "跑动中" : "站立";
  console.log(`── ${skill.label}（${tag}）──`);
  const armed = await armByLabel(skill.label);
  if (armed !== "ok") { console.log(`  跳过：${armed}\n`); return; }

  if (moving) {
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(700);           // 先跑起来，避开起步加速段
  }

  await page.mouse.move(skill.aim[0], skill.aim[1], { steps: 6 });
  await page.waitForTimeout(220);

  const aimed = await readState();
  console.log(`  确认时角色 ${JSON.stringify(aimed.character)}`);
  console.log(`  瞄准 origin ${JSON.stringify(aimed.aimOrigin)}  dist ${aimed.aimDistance}  valid ${aimed.aimValid}`);
  console.log(`  A. 瞄准 origin vs 角色位置：${dist(aimed.aimOrigin, aimed.character).toFixed(3)} m`);

  await page.mouse.click(skill.aim[0], skill.aim[1]);

  // 等 spawn（出手在动作 45% 处），并记录**出手那一帧**的角色位置
  let spawned = null;
  for (let i = 0; i < 60; i += 1) {
    const s = await readState();
    if (s.abilities.length) { spawned = s; break; }
    await page.waitForTimeout(60);            // 收密一点，尽量贴住出手帧
  }
  if (moving) await page.keyboard.up("KeyW");
  if (!spawned) { console.log("  ✗ 没等到 ability\n"); return; }

  const a = spawned.abilities[0];
  console.log(`  出手时角色 ${JSON.stringify(spawned.character)}`);
  console.log(`  技能 ${a.element} phase=${a.phase} u=${a.u} len=${a.length}`);
  console.log(`       origin ${JSON.stringify(a.origin)}   group世界 ${JSON.stringify(a.groupWorld)}`);
  console.log(`  B. ability.origin vs 确认时角色位置：${dist(a.origin, aimed.character).toFixed(3)} m`);
  console.log(`  D. ability.origin vs **出手时**角色位置：${dist(a.origin, spawned.character).toFixed(3)} m  ← 玩家看到的偏移`);
  console.log(`  C. group 世界坐标 vs ability.origin：${dist(a.groupWorld, a.origin).toFixed(3)} m`);
  console.log("");

  for (let i = 0; i < 60; i += 1) {
    if ((await readState()).abilities.length === 0) break;
    await page.waitForTimeout(200);
  }
}

for (const skill of [
  { label: "Frost Lance", aim: [900, 470] },
  { label: "Storm Lance", aim: [420, 460] },
  { label: "Nova Beam", aim: [640, 430] },
]) {
  await probe(skill, false);
  await probe(skill, true);
}

await browser.close();
