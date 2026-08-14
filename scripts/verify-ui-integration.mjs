/**
 * HUD / 朱脉佛龛 / Boss 谱面头显的浏览器回归。
 *
 * 用法：先启动 5199 端口，再运行 `npm run ui`。
 * 截图写入 artifacts/，同时用 DOM 与运行时状态做硬判据。
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const OUT = resolve("artifacts");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
mkdirSync(OUT, { recursive: true });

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

const checks = [];
const errors = [];
const check = (name, pass, detail = "") => {
  checks.push(Boolean(pass));
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? `：${detail}` : ""}`);
};
const trackErrors = (page) => {
  page.on("pageerror", (error) => errors.push(String(error)));
};

async function waitReady(page) {
  await page.waitForFunction(
    () => document.getElementById("loading")?.classList.contains("done"),
    null,
    { timeout: 180000 },
  );
  await page.waitForFunction(() => Boolean(window.__dbg?.character), null, { timeout: 30000 });
  await page.waitForFunction(() => Boolean(window.__campaign?.tutorial), null, { timeout: 30000 });
  await page.waitForFunction(
    () => !document.body.classList.contains("in-cinematic"),
    null,
    { timeout: 60000 },
  );
  await page.waitForFunction(
    () => {
      const tutorial = window.__campaign?.tutorial;
      return !tutorial?.queued || tutorial.open;
    },
    null,
    { timeout: 5000 },
  );
  if (await page.evaluate(() => Boolean(window.__campaign?.tutorial?.open))) {
    await page.locator(".tutorial-backdrop").click({ position: { x: 8, y: 8 } });
    await page.waitForFunction(
      () => !window.__campaign?.tutorial?.open,
      null,
      { timeout: 5000 },
    );
  }
  await page.waitForTimeout(700);
}

function inViewport(box, width, height) {
  return Boolean(box)
    && box.left >= -1 && box.right <= width + 1
    && box.top >= -1 && box.bottom <= height + 1;
}

async function readLayout(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        left: value.left,
        top: value.top,
        right: value.right,
        bottom: value.bottom,
        width: value.width,
        height: value.height,
      };
    };
    return {
      width: innerWidth,
      height: innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      hud: rect("#hud"),
      beat: rect("#beat-guide"),
      center: rect("#hud-center"),
      movePanel: rect("#moves"),
    };
  });
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  trackErrors(page);
  await page.goto(`${BASE}/?god=1&nowarm=1`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await waitReady(page);

  const desktop = await readLayout(page);
  check("桌面 HUD 在画幅内", inViewport(desktop.hud, desktop.width, desktop.height), JSON.stringify(desktop.hud));
  check("桌面节律条在画幅内", inViewport(desktop.beat, desktop.width, desktop.height), JSON.stringify(desktop.beat));
  check("桌面无横向溢出", desktop.scrollWidth <= desktop.width + 1, `${desktop.scrollWidth}/${desktop.width}`);
  await page.screenshot({ path: resolve(OUT, "ui-hud-desktop.png") });

  await page.evaluate(() => window.__campaign?.forceClear?.());
  await page.waitForFunction(
    () => Boolean(window.__scene?.getObjectByName("upgrade-shrine")?.visible),
    null,
    { timeout: 30000 },
  );
  /* SwiftShader 低帧率下主循环把单帧 dt 限在 50ms，1.65s 的游戏内延迟
     会比墙钟更久；等真实出口对象出现，不用固定 sleep 猜时间。 */
  await page.waitForFunction(
    () => (window.__scene?.getObjectByName("gates")?.children?.length ?? 0) > 0,
    null,
    { timeout: 20000 },
  );
  const clearState = await page.evaluate(() => {
    const shrine = window.__scene?.getObjectByName("upgrade-shrine");
    const gates = window.__scene?.getObjectByName("gates");
    return {
      shrineVisible: Boolean(shrine?.visible),
      shrineY: shrine?.position?.y ?? null,
      gateCount: gates?.children?.length ?? -1,
      center: document.getElementById("hud-center")?.textContent ?? "",
    };
  });
  check("清场后佛龛升起", clearState.shrineVisible && Number.isFinite(clearState.shrineY), JSON.stringify(clearState));
  check("佛龛引导后出口解锁", clearState.gateCount > 0, `gateCount=${clearState.gateCount}`);

  await page.evaluate(() => {
    const shrine = window.__scene?.getObjectByName("upgrade-shrine");
    const character = window.__dbg?.character;
    if (!shrine || !character) return false;
    character.position.x = shrine.position.x;
    character.position.z = shrine.position.z;
    character.velocity?.set?.(0, 0, 0);
    return true;
  });
  await page.waitForFunction(
    () => document.getElementById("hud-center")?.textContent.includes("Tab"),
    null,
    { timeout: 10000 },
  );
  const prompt = await page.locator("#hud-center").innerText();
  check("靠近佛龛显示 Tab 共鸣", /Tab/.test(prompt), prompt.replace(/\s+/g, " "));

  await page.keyboard.press("Tab");
  await page.waitForFunction(
    () => document.getElementById("skill-tree")?.classList.contains("on"),
    null,
    { timeout: 5000 },
  );
  check("普通 Tab 打开朱脉树", await page.locator("#skill-tree").evaluate((el) => el.classList.contains("on")));
  await page.screenshot({ path: resolve(OUT, "ui-skilltree-desktop.png") });

  await page.keyboard.press("Tab");
  await page.waitForFunction(
    () => !document.getElementById("skill-tree")?.classList.contains("on"),
    null,
    { timeout: 5000 },
  );
  const isoBefore = await page.evaluate(() => Boolean(window.__dbg?.camera?.isometric));
  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await page.waitForFunction(
    (before) => Boolean(window.__dbg?.camera?.isometric) !== before,
    isoBefore,
    { timeout: 5000 },
  );
  check("Shift+Tab 独立切换视角", true, `${isoBefore} → ${!isoBefore}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/?god=1&nowarm=1`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await waitReady(page);
  const narrow = await readLayout(page);
  check("窄屏 HUD 在画幅内", inViewport(narrow.hud, narrow.width, narrow.height), JSON.stringify(narrow.hud));
  check("窄屏节律条在画幅内", inViewport(narrow.beat, narrow.width, narrow.height), JSON.stringify(narrow.beat));
  check("窄屏无横向溢出", narrow.scrollWidth <= narrow.width + 1, `${narrow.scrollWidth}/${narrow.width}`);
  await page.screenshot({ path: resolve(OUT, "ui-hud-narrow.png") });

  const bossPage = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  trackErrors(bossPage);
  await bossPage.goto(`${BASE}/?level=b2&god=1&nowarm=1`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await bossPage.waitForFunction(
    () => document.getElementById("loading")?.classList.contains("done")
      && Boolean(window.__dbg?.bossChart)
      && Boolean(window.__dbg?.boss?.alive),
    null,
    { timeout: 180000 },
  );
  await bossPage.waitForFunction(
    () => /命拍/.test(document.getElementById("boss-beat")?.textContent ?? "")
      && /s/.test(document.getElementById("boss-beat")?.textContent ?? ""),
    null,
    { timeout: 60000 },
  );
  const bossHud = await bossPage.evaluate(() => ({
    on: document.getElementById("boss-hud")?.classList.contains("on") ?? false,
    move: document.getElementById("boss-move")?.textContent ?? "",
    beat: document.getElementById("boss-beat")?.textContent ?? "",
    pendingMove: window.__dbg?.bossChart?.pending?.move ?? null,
    timeToHit: window.__dbg?.bossChart?.timeToHit ?? null,
  }));
  check("Boss HUD 显示谱面招式", bossHud.on && bossHud.pendingMove && bossHud.move !== "读招", JSON.stringify(bossHud));
  check("Boss HUD 显示命拍倒计时", /命拍 \d+\/\d+ · \d+\.\d{2}s/.test(bossHud.beat), bossHud.beat);
  await bossPage.screenshot({ path: resolve(OUT, "ui-boss-hud.png") });
  await bossPage.close();

  check("页面无运行时异常", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}

const failed = checks.filter((value) => !value).length;
console.log(`\n${checks.length - failed}/${checks.length} 通过`);
process.exit(failed ? 1 : 0);
