/**
 * 回归：移动中施法，技能起点必须跟着角色，落点必须不动。
 *
 * ── 这个 bug 为什么一直没被发现 ──
 * 站着不动施法时偏移是**精确的 0**。所有站桩测试都通不过这一条，
 * 因为根本没有可测的量。它只在「确认 → 出手」那 0.4 秒里玩家在移动时出现，
 * 实测偏移 0.89~2.44 m —— 屏幕上就是技能从背后飘出来。
 *
 * 所以这个脚本的核心是**必须按着 W 跑**。少了这一条，它会变成一个
 * 永远通过、永远发现不了问题的脚本，比没有更糟。
 *
 * 判据两条，缺一不可：
 *   1. 起点跟人  ability.origin 到**出手时**角色位置 < 0.35 m
 *   2. 落点不动  ability 落点到确认时锁定的落点 < 0.5 m
 *
 * 只测第 1 条的话，"出手时重新瞄一遍"也能通过 —— 但那会无视玩家瞄的点，
 * 是另一个更隐蔽的 bug。两条一起测才锁得住正确行为。
 *
 * 用法: node scripts/verify-cast-origin.mjs [--url http://127.0.0.1:5176]
 */

import { chromium } from "playwright";

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const URL = `${flag("url", "http://127.0.0.1:5176")}/?peace=1`;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
const IGNORE = /8765|favicon|MotionBricks|ERR_CONNECTION_REFUSED/i;
page.on("console", (m) => { if (m.type() === "error" && !IGNORE.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => { if (!IGNORE.test(e.message)) errors.push(`pageerror: ${e.message}`); });

console.log(`打开 ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForFunction(
  () => document.getElementById("loading")?.classList.contains("done"),
  null, { timeout: 340000, polling: 1000 }
);
await page.keyboard.press("KeyH");
await page.waitForTimeout(700);
console.log("揭幕完成\n");

const readState = () => page.evaluate(() => {
  const d = window.__dbg ?? {};
  const raw = d.castingRaw ?? null;
  const ch = d.character ?? null;
  const aim = raw?.aim ?? null;
  const v = (o) => (o ? { x: o.x, y: o.y, z: o.z } : null);
  return {
    character: v(ch?.position),
    aimOrigin: v(aim?.origin), aimDirection: v(aim?.direction),
    aimDistance: aim?.distance, aimValid: aim?.valid,
    abilities: (raw?.linear?.active ?? []).map((a) => ({
      element: a.element,
      origin: v(a.origin), direction: v(a.direction), length: a.length,
    })),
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

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const impactOf = (o, d, len) => ({ x: o.x + d.x * len, y: 0, z: o.z + d.z * len });

/* 三个技能覆盖两种形状：ice/beam 是 LINE，glacier 是 ZONE。
   ZONE 必须一起测 —— 它的"落点"就是效果本身的位置，
   起点跟人的同时落点跑掉的话，玩家会看到冰冠长在别的地方。 */
const SKILLS = [
  { label: "Frost Lance", aim: [900, 470] },
  { label: "Nova Beam", aim: [640, 430] },
  { label: "Glacial Crown", aim: [820, 500] },
];

for (const skill of SKILLS) {
  console.log(`── ${skill.label}（跑动中施法）──`);
  const armed = await armByLabel(skill.label);
  if (armed !== "ok") { check(`${skill.label} 可武装`, false, armed); continue; }

  await page.keyboard.down("KeyW");
  await page.waitForTimeout(700);                 // 跑起来，避开起步加速段
  await page.mouse.move(skill.aim[0], skill.aim[1], { steps: 6 });
  await page.waitForTimeout(220);

  const aimed = await readState();
  if (!aimed.aimValid) {
    await page.keyboard.up("KeyW");
    check(`${skill.label} 瞄准有效`, false, "aim.valid=false");
    continue;
  }
  const wantImpact = impactOf(aimed.aimOrigin, aimed.aimDirection, aimed.aimDistance);

  await page.mouse.click(skill.aim[0], skill.aim[1]);

  // 轮询到 spawn，同时抓住**出手那一帧**的角色位置
  let fired = null;
  for (let i = 0; i < 60; i += 1) {
    const s = await readState();
    if (s.abilities.length) { fired = s; break; }
    await page.waitForTimeout(60);
  }
  await page.keyboard.up("KeyW");
  if (!fired) { check(`${skill.label} 放得出来`, false, "没等到 ability"); continue; }

  const a = fired.abilities[0];
  const moved = flat(aimed.character, fired.character);
  const originGap = flat(a.origin, fired.character);
  const impactGap = flat(impactOf(a.origin, a.direction, a.length), wantImpact);

  console.log(`   确认→出手 角色移动 ${moved.toFixed(2)} m`);
  check(`${skill.label} 起点跟着角色`, originGap < 0.35, `差 ${originGap.toFixed(3)} m`);
  check(`${skill.label} 落点没有跑掉`, impactGap < 0.5, `差 ${impactGap.toFixed(3)} m`);
  /* 移动量本身也要检查：如果角色其实没动，上面两条是白过的。
     这条防的是"测试环境里 W 没生效"这种沉默失效。 */
  check(`${skill.label} 确实在移动中施法`, moved > 0.4, `移动 ${moved.toFixed(2)} m`);
  console.log("");

  for (let i = 0; i < 60; i += 1) {
    if ((await readState()).abilities.length === 0) break;
    await page.waitForTimeout(200);
  }
}

check("零控制台错误", errors.length === 0, errors.slice(0, 3).join(" | "));

await browser.close();
if (failures) {
  console.log(`\n✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("\n✓ 施法起点跟随验证通过");
