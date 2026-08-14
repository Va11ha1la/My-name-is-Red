/**
 * 校验 Boss 战的锁定镜头与自动走位（camera.js 的 setLock + autopilot.js）。
 *
 * ── 判据必须是**时间上**的 ──
 * 单帧截图里，「镜头锁着 Boss」和「玩家碰巧正对着 Boss」长得一模一样。
 * 要分开只能连续采样：Boss 在动、玩家在动，而镜头**始终**把它保持在
 * 画面里 —— 那才叫锁定。
 *
 * 同理，「自动走位」不能只看角色有没有位移（被 Boss 撞开也会位移），
 * 要看**玩家零输入时角色是否仍在维持交战距离**。
 *
 * 量七组：
 *   1. Boss 关自动开启锁定 + 自动走位（杂鱼关不开）
 *   2. 镜头始终把 Boss 保持在画面里（连续采样 15 秒）
 *   3. 玩家零输入时角色仍在动（自动走位真的在跑）
 *   4. 自动走位维持在理想交战距离附近，不贴脸也不脱战
 *   5. Boss 放大后判定距离跟着长（视觉和判定不脱节）
 *   6. Boss 死后自动解锁（尸体不该把镜头拽住）
 *   7. 自由模式不锁（看资产用的）
 *
 * 用法: node scripts/verify-lockon.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18908;
const SHOTS = join(process.cwd(), "shots");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-lockon"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

/**
 * 快照。核心是 `inFrame` —— 用**真的视锥**判 Boss 在不在画面里，
 * 不自己推公式。自己推的话会和运行时那套差一点点，
 * 而「验证脚本自己抄一套」在这条管线上翻过车。
 */
const SNAPSHOT = `JSON.stringify((() => {
  const c = window.__campaign, d = window.__dbg, T = window.__THREE;
  if (!c || !d || !T) return { pending: true };
  const boss = d.boss, cam = d.camera?.camera, ch = d.character;
  if (!ch) return { pending: true };
  let inFrame = null, angle = null, dist = null;
  if (boss?.alive && cam) {
    cam.updateMatrixWorld();
    const f = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    // 取胸口高度当代表点（脚在画面外是正常构图）
    const chest = boss.position.clone();
    chest.y += (boss.spec?.height ?? 4) * 0.45;
    inFrame = f.containsPoint(chest);
    // 镜头朝向和「镜头→Boss」的夹角。锁定时它应当一直很小
    const fwd = new T.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).setY(0).normalize();
    const to = chest.clone().sub(cam.position).setY(0).normalize();
    angle = T.MathUtils.radToDeg(Math.acos(T.MathUtils.clamp(fwd.dot(to), -1, 1)));
    dist = Math.hypot(boss.position.x - ch.position.x, boss.position.z - ch.position.z);
  }
  return {
    levelId: c.level?.id ?? null, freeRoam: c.freeRoam,
    /* ── 加载画面揭幕了没有 ──
     * **不等它就采样，量到的是一个还没开始跑的世界**。实测：截图拍到的是
     * 「准备战斗特效…」那张黑屏，而那一帧 Boss 已经在场、锁定也已经打开，
     * 所以所有断言都"通过"了 —— 一份 20/20 的假报告。
     * 加载期间主循环虽然在跑，但预热会占满帧、自动走位几乎推不动，
     * 位置跨度自然接近 0。 */
    loaded: !document.getElementById("loading") ||
      document.getElementById("loading").classList.contains("done"),
    hasBoss: Boolean(boss), bossAlive: Boolean(boss?.alive),
    bossHeight: boss?.spec?.height ?? null,
    locked: Boolean(d.camera?.locked),
    auto: Boolean(d.autopilot?.enabled),
    manual: Boolean(d.autopilot?.manual),
    /* 这一帧镜头归谁管。**判据必须区分** ——
       分镜（入场 lowAngle / 击杀 arc / 贴脸 brush）期间镜头本来就在别处，
       那是它的职责，拿「有没有对着 Boss」去要求它是个错的判据。
       实测：不区分的话入场分镜那几帧会把峰值顶到 79.5°，而均值只有 7.1°。 */
    cinema: Boolean(d.director?.ownsCamera),
    /* Boss 在干什么。**判据要区分** —— 冲锋（charge）会把它推过玩家身边，
       那一下镜头跟着甩是**对的**（锁定的是位置，不是"永远在正前方"）。
       拿静止对峙的标准去要求冲锋帧，量到的是攻击动作不是锁定质量。 */
    bossState: boss?.state ?? null,
    inFrame, angle: angle == null ? null : +angle.toFixed(1),
    dist: dist == null ? null : +dist.toFixed(2),
    px: +ch.position.x.toFixed(2), pz: +ch.position.z.toFixed(2),
    speed: +(ch.speed ?? 0).toFixed(2),
    /* Boss 自己的起手距离，以及 autopilot 据此算出的理想距离。
       **判据要按它比**，不能拿一个常量去量 —— Boss 放大之后
       写死的米数会全部静默过期。 */
    engage: boss ? +boss.engageRange.toFixed(2) : null,
    ideal: d.autopilot?.ideal ? +d.autopilot.ideal.toFixed(2) : null,
  };
})())`;

const snapshot = async () =>
  JSON.parse((await send("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true })).result.value);
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `lock-${name}.png`), Buffer.from(data, "base64"));
}

async function waitFor(predicate, timeoutMs, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await snapshot();
    if (!last.pending && predicate(last)) return last;
    await sleep(300);
  }
  throw new Error(`等待超时（${label}）：${JSON.stringify(last)}`);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};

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
  let pageError = null;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      pageError = d?.exception?.description ?? d?.text ?? "";
      console.log("    ⚠ " + pageError.split("\n").slice(0, 3).join("\n       "));
    }
  });

  /* ── 一、Boss 关：锁定 + 自动走位自动开 ── */
  console.log(`\n[Boss 关] ${BASE}/?level=b2`);
  await send("Page.navigate", { url: `${BASE}/?level=b2&nowarm=1&god=1` });
  await sleep(2000);
  let snap = await waitFor((s) => s.levelId === "b2", 90000, "b2 装载");
  snap = await waitFor((s) => s.hasBoss, 180000, "Boss 入场");
  check("Boss 入场", snap.hasBoss === true);

  /* ── 必须等揭幕 ──
   * 上一版漏了这一步，量到的是加载画面背后那个还没开始跑的世界：
   * Boss 在场、锁定已开，所有断言都"通过"，而截图是一张
   * 「准备战斗特效…」的黑屏。加载期间预热占满帧，自动走位推不动，
   * 位置跨度自然接近 0 —— 一份 20/20 的假报告。 */
  snap = await waitFor((s) => s.loaded, 240000, "加载画面揭幕");
  check("加载画面已揭幕（后面的采样才作数）", snap.loaded === true);
  await sleep(2000);   // 揭幕后让主循环跑顺一拍再开始采样
  check("Boss 放大了（≥4.2m）", snap.bossHeight >= 4.2, `${snap.bossHeight}m`);

  snap = await waitFor((s) => s.locked, 30000, "锁定开启");
  check("Boss 关自动锁定", snap.locked === true);
  check("Boss 关自动走位开启", snap.auto === true);
  await shoot("1-locked");

  /* ── 二、连续采样：镜头始终把 Boss 保持在画面里 ──
     **零输入** —— 不按任何键，看角色和镜头自己怎么走。 */
  console.log("\n[连续 15 秒 · 零输入]");
  const samples = [];
  for (let i = 0; i < 30; i += 1) {
    await sleep(500);
    const s = await snapshot();
    if (!s.pending && s.bossAlive) samples.push(s);
  }
  check("采到足够样本", samples.length >= 20, `${samples.length} 个`);

  /* ── 只对**跟随帧**下判据 ──
   * 分镜期间镜头本来就该在别处（入场仰拍、击杀环绕、贴脸擦身），
   * 那是分镜的职责，不是锁定失灵。混在一起量的结果：峰值 79.5°、
   * 均值 7.1° —— 一个被个别帧带偏的假失败。
   * 分镜自己的构图由 verify-cinema 保证，两边各管各的。 */
  /* 只留**跟随 + 未交战**的帧。两类帧被排除，各有理由：
       cinema  分镜接管期间镜头本来就在别处（见上）
       strike  冲锋/挥出会把 Boss 推过玩家身边，镜头跟着甩是对的 */
  const busy = new Set(["strike", "recover"]);
  const follow = samples.filter((s) => !s.cinema && !busy.has(s.bossState));
  const cine = samples.filter((s) => s.cinema).length;
  const acting = samples.length - follow.length - cine;
  check("采到足够的跟随帧", follow.length >= 8,
    `${follow.length} 跟随 + ${cine} 分镜 + ${acting} 出招`);

  const framed = follow.filter((s) => s.inFrame).length;
  const frameRate = framed / Math.max(1, follow.length);
  check("镜头始终把 Boss 保持在画面里（≥90%）", frameRate >= 0.9,
    `${(frameRate * 100).toFixed(0)}%（${framed}/${follow.length}）`);

  const angles = follow.map((s) => s.angle).filter((a) => a != null);
  const maxAngle = Math.max(...angles);
  const avgAngle = angles.reduce((a, b) => a + b, 0) / angles.length;
  /* 锁定时镜头朝向和「镜头→Boss」的夹角应当一直很小。
     40° 是宽松上限：余光偏移允许 ±31°，加上阻尼追赶的滞后。 */
  check("镜头朝向始终对着 Boss（峰值 ≤40°）", maxAngle <= 40,
    `峰值 ${maxAngle.toFixed(1)}° 均值 ${avgAngle.toFixed(1)}°`);

  /* 分镜结束后镜头要能**交还**给锁定跟随。
     交不回来的话表现是"放完演出镜头就飘了"，而那一帧看起来和卡顿一样。 */
  if (cine > 0) {
    const lastCine = samples.map((s) => s.cinema).lastIndexOf(true);
    const after = samples.slice(lastCine + 1).filter((s) => !s.cinema);
    check("分镜结束后镜头交还给锁定", after.length === 0 || after.every((s) => s.angle <= 40),
      after.length ? `之后 ${after.length} 帧峰值 ${Math.max(...after.map((s) => s.angle)).toFixed(1)}°` : "本轮无分镜收尾");
  }

  /* ── 三、自动走位真的在跑 ──
     零输入时角色仍在移动，而且位置在变（不是原地抖）。 */
  const moved = samples.filter((s) => s.speed > 0.3).length;
  check("零输入时角色仍在移动（自动走位）", moved / samples.length >= 0.5,
    `${moved}/${samples.length} 帧在动`);
  /* ── 累计路程而不是包围盒跨度 ──
   * 跨度量的是"跑得多散"，而环绕是**绕圈**：绕满一圈跨度回到 0，
   * 但角色一刻没停。实测同一份代码跨度在 1.9~4.4m 之间跳，
   * 完全取决于采样那 15 秒撞上环绕的哪一段 —— 一个测不稳的判据
   * 比没有判据更糟，它会让人去"修"没坏的东西。
   *
   * 累计路程是单调的。当前零输入使用疾跑档持续环绕；给 4m 的宽松下限，
   * 留出被击退、突进镜头和分镜冻结的余量。 */
  let path = 0;
  for (let i = 1; i < samples.length; i += 1) {
    path += Math.hypot(samples[i].px - samples[i - 1].px, samples[i].pz - samples[i - 1].pz);
  }
  check("走位有真实位移（不是原地抖）", path > 4, `累计路程 ${path.toFixed(2)}m`);
  check("零输入时不算玩家介入", samples.every((s) => !s.manual));

  /* ── 四、维持远距跑射区 ──
     同样只看跟随帧：冲锋贴身阶段由上面的 busy 过滤掉；常态应给 Boss
     留下跨场突进空间，而不是重新贴回普通攻击的起手圈。 */
  const dists = follow.map((s) => s.dist).filter((d) => d != null);
  const avgDist = dists.reduce((a, b) => a + b, 0) / dists.length;
  const minDist = Math.min(...dists);
  const maxDist = Math.max(...dists);
  /* ── 判据按 Boss 自己的起手距离比，不拿单一场景的常量量 ── */
  const engage = samples[0]?.engage ?? 0;
  const ideal = samples[0]?.ideal ?? 0;
  check("autopilot 读到了 Boss 的起手距离", engage > 0 && ideal > 0,
    `起手 ${engage}m → 理想 ${ideal}m`);
  const ratio = avgDist / (engage || 1);
  /* 常态在起手距离约 2.6 倍处跑射；Boss 靠 charge 主动压缩距离。 */
  check("维持在 Boss 的远距跑射区（2.0~3.1 倍）", ratio >= 2.0 && ratio <= 3.1,
    `均值 ${avgDist.toFixed(2)}m = 起手距离的 ${ratio.toFixed(2)} 倍` +
    `（${minDist.toFixed(1)}~${maxDist.toFixed(1)}）`);
  /* 不该贴脸站进 Boss 的碰撞体里（BODY_RADIUS 1.75）。 */
  check("不贴脸（最近 ≥1.75m）", minDist >= 1.75, `最近 ${minDist.toFixed(2)}m`);
  check("没有跑出跨场突进上限（最远 ≤ 起手距离 ×3.2）", maxDist <= engage * 3.2,
    `最远 ${maxDist.toFixed(2)}m / 上限 ${(engage * 3.2).toFixed(1)}m`);
  await shoot("2-orbit");

  /* ── 五、放大后判定距离跟着长 ──
   * 从**采样里**读，不现场问一次。玩家默认不再无敌（见 campaign.js），
   * 15 秒站桩挨打足够让这一局结束 —— 那时现场问会拿到 null，
   * 判据报"高度不对"，而真正的原因是玩家已经死了、Boss 已经卸载。
   * 采样期间它是活的，那份数据才是这一条要验的东西。 */
  const heights = samples.map((s) => s.bossHeight).filter((h) => h != null);
  const h = heights[0];
  check("Boss 高度来自图鉴", h >= 4.2, `${h}m（${heights.length} 帧一致）`);
  check("采样期间高度不变", heights.every((v) => v === h),
    "变了说明读的不是图鉴而是某个运行时算出来的量");

  /* ── 六、Boss 死后解锁 ── */
  console.log("\n[击杀后]");
  await evaluate(`(() => { const b = window.__dbg?.boss; if (b) b.hp = 1; return true; })()`);
  // Alt+E 清 Boss（调试键），比打死它快得多
  const ALT = 18;
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 1,
  });
  await sleep(60);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", code: "KeyE", key: "e", modifiers: 1 });
  await sleep(120);
  await send("Input.dispatchKeyEvent", { type: "keyUp", code: "KeyE", key: "e", modifiers: 1 });
  await sleep(60);
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", code: "AltLeft", key: "Alt",
    windowsVirtualKeyCode: ALT, nativeVirtualKeyCode: ALT, modifiers: 0,
  });
  snap = await waitFor((s) => !s.locked, 30000, "解锁");
  check("Boss 没了自动解锁", snap.locked === false);
  check("自动走位跟着关", snap.auto === false);

  /* ── 七、自由模式不锁 ── */
  console.log(`\n[自由模式] ${BASE}/?scene=belfry`);
  await send("Page.navigate", { url: `${BASE}/?scene=belfry&nowarm=1` });
  await sleep(2000);
  snap = await waitFor((s) => s.freeRoam, 90000, "自由模式装载");
  snap = await waitFor((s) => s.hasBoss, 180000, "自由模式 Boss");
  await sleep(4000);
  snap = await snapshot();
  check("自由模式不锁定（看资产用的）", snap.locked === false);
  check("自由模式不自动走位", snap.auto === false);

  check("整段无页面异常", pageError === null, pageError ? pageError.split("\n")[0] : "");
} catch (error) {
  check("执行", false, String(error.message ?? error));
} finally {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  console.log("截图在 shots/lock-*.png");
  ws?.close();
  chrome.kill();
  process.exit(bad.length ? 1 : 0);
}
