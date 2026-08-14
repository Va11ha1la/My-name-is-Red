/**
 * 第一关入场教程弹窗回归。
 *
 * 用法：先启动 Vite，再运行 `npm run tutorial -- http://127.0.0.1:5199`。
 */
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
  ],
});

let failures = 0;
const check = (label, pass, detail = "") => {
  if (!pass) failures += 1;
  console.log(`${pass ? "✓" : "✗"} ${label}${detail ? `：${detail}` : ""}`);
};

async function waitLoaded(page) {
  await page.waitForFunction(
    () => document.getElementById("loading")?.classList.contains("done"),
    null,
    { timeout: 180000 },
  );
  await page.waitForFunction(() => Boolean(window.__campaign), null, { timeout: 30000 });
}

async function openFirstLevel(page, query = "?god=1&nowarm=1") {
  await page.goto(`${BASE}/${query}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitLoaded(page);
  await page.waitForFunction(() => window.__campaign?.tutorial?.open, null, { timeout: 60000 });
  await page.waitForFunction(
    () => (document.querySelector(".tutorial-card img")?.naturalWidth ?? 0) > 0,
    null,
    { timeout: 10000 },
  );
}

try {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (error) => errors.push(String(error)));
  await openFirstLevel(page);

  const opened = await page.evaluate(() => {
    const image = document.querySelector(".tutorial-card img");
    const p = window.__dbg?.character?.position;
    return {
      state: window.__campaign.tutorial,
      popup: document.getElementById("tutorial-popup")?.classList.contains("is-open"),
      hidden: document.getElementById("tutorial-popup")?.getAttribute("aria-hidden"),
      body: document.body.classList.contains("tutorial-open"),
      naturalWidth: image?.naturalWidth ?? 0,
      player: p ? [p.x, p.z] : null,
    };
  });
  check("第一关入场结束后教程打开", opened.state.open && opened.popup && opened.body);
  check("抠图 PNG 已加载", opened.naturalWidth > 0, `naturalWidth=${opened.naturalWidth}`);
  check("弹窗 aria 状态正确", opened.hidden === "false", String(opened.hidden));

  await page.waitForTimeout(500);
  const still = await page.evaluate((before) => {
    const p = window.__dbg?.character?.position;
    return p && before ? Math.hypot(p.x - before[0], p.z - before[1]) : null;
  }, opened.player);
  check("教程打开时玩家冻结", still !== null && still < 0.001, `位移=${still}`);

  await page.locator(".tutorial-card").click({ position: { x: 20, y: 20 } });
  await page.waitForTimeout(100);
  check("点击教程图不关闭", await page.evaluate(() => window.__campaign.tutorial.open));

  await page.locator(".tutorial-backdrop").click({ position: { x: 8, y: 8 } });
  await page.waitForFunction(() => !window.__campaign?.tutorial?.open, null, { timeout: 5000 });
  const closed = await page.evaluate(() => ({
    state: window.__campaign.tutorial,
    popup: document.getElementById("tutorial-popup")?.classList.contains("is-open"),
    hidden: document.getElementById("tutorial-popup")?.getAttribute("aria-hidden"),
  }));
  check("点击黑色空白处关闭", !closed.state.open && !closed.popup);
  check("关闭后记录已展示", closed.state.shown && closed.hidden === "true");

  await page.waitForTimeout(250);
  const beforeMove = await page.evaluate(() => {
    const p = window.__dbg?.character?.position;
    return p ? [p.x, p.z] : null;
  });
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(650);
  await page.keyboard.up("KeyW");
  const moved = await page.evaluate((before) => {
    const p = window.__dbg?.character?.position;
    return p && before ? Math.hypot(p.x - before[0], p.z - before[1]) : 0;
  }, beforeMove);
  check("关闭后恢复玩家控制", moved > 0.03, `位移=${moved.toFixed(3)}`);
  await page.waitForTimeout(450);
  check("教程不会重复弹出", !(await page.evaluate(() => window.__campaign.tutorial.open)));
  check("桌面页面无异常", errors.length === 0, errors.slice(0, 3).join(" | "));

  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await openFirstLevel(narrow);
  const narrowBox = await narrow.evaluate(() => {
    const r = document.querySelector(".tutorial-card")?.getBoundingClientRect();
    return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
  });
  check(
    "窄屏教程图在画幅内",
    narrowBox && narrowBox.left >= -1 && narrowBox.right <= 391
      && narrowBox.top >= -1 && narrowBox.bottom <= 845,
    JSON.stringify(narrowBox),
  );
  await narrow.locator(".tutorial-backdrop").click({ position: { x: 8, y: 8 } });
  await narrow.close();

  const later = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await later.goto(`${BASE}/?level=l2&god=1&nowarm=1`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitLoaded(later);
  await later.waitForTimeout(3000);
  check("后续关卡不弹教程", !(await later.evaluate(() => window.__campaign.tutorial.open)));

  const free = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await free.goto(`${BASE}/?scene=arena&god=1&nowarm=1`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitLoaded(free);
  await free.waitForTimeout(3000);
  check("自由模式不弹教程", !(await free.evaluate(() => window.__campaign.tutorial.open)));
} finally {
  await browser.close();
}

if (failures) {
  console.error(`\n✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("\n✓ 第一关教程弹窗回归通过");
