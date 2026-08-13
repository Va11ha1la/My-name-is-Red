/**
 * 校验驾驶关的过关流程与离场演出（src/rideoutro.js + main.js 的 ride 分支）。
 *
 * ── 判据为什么不能只看截图 ──
 * 演出的三段（抬升 / 驶远 / 压黑）里，后两段在截图上越来越黑，而
 * 「演出在放」「演出放完了但场景还没换」「演出挂了画面停在上一帧」
 * 三种情况**截图完全一样**。所以主判据全部读 window.__campaign.outro
 * 的运行时状态，截图只作为人工复核的旁证。
 *
 * 量七件事：
 *   1. 驾驶关有目标里程，且开局里程为 0
 *   2. 跑起来之后里程真的在涨（不是永远 0）
 *   3. 里程跑满 → 演出起（playing 变 true）
 *   4. 演出期间镜头**抬高了**（y 明显高于车）
 *   5. 演出期间车**没有停**（速度仍然高）
 *   6. 演出末尾黑场压到接近全黑
 *   7. 演出放完 → 关序 +1，场景换成下一关的，且黑场揭幕
 *
 * 用法: node scripts/verify-ride-outro.mjs [baseUrl]
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18903;
const SHOTS = join(process.cwd(), "shots");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1280,720", "--no-first-run", "--mute-audio",
  "--user-data-dir=" + join(tmpdir(), "verify-ride-outro"), "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

/** 一份快照：战役进度 + 演出状态 + 车和镜头的位姿。 */
const SNAPSHOT = `JSON.stringify((() => {
  const c = window.__campaign, d = window.__dbg, root = window.__scene;
  if (!c || !d) return { pending: true };
  const cam = d.camera?.camera;
  const bike = root?.getObjectByName("mecha-root");
  return {
    index: c.index,
    levelId: c.level?.id ?? null,
    levelKind: c.level?.kind ?? null,
    wantScene: c.sceneId,
    dist: Math.round(c.rideDistance),
    goal: c.rideGoal,
    outro: c.outro,
    speed: Math.round(Math.abs(d.vehicle?.speed ?? 0) * 3.6),
    camY: cam ? Number(cam.position.y.toFixed(2)) : null,
    camFov: cam ? Number(cam.fov.toFixed(1)) : null,
    bikeY: bike ? Number(bike.position.y.toFixed(2)) : null,
    /* 车的世界坐标。**"车还在跑"不能用里程判** —— addRideDistance 跑满目标
       之后就不再累加了（那是设计如此，里程条不该超过 100%），
       于是演出期间 dist 恒定不变，拿它判会得出"车停了"的错误结论。 */
    bikeZ: bike ? Number(bike.position.z.toFixed(1)) : null,
    onBike: d.morph?.state === "bike",
    cinematic: document.body.classList.contains("in-cinematic"),
    /* 车离镜头多远。演出好不好看的核心判据：车必须在雾里（260m）之内
       才看得见，跑出去就只剩一片黑。 */
    camToBike: (cam && bike) ? Number(cam.position.distanceTo(bike.position).toFixed(1)) : null,
  };
})())`;

const snapshot = async () =>
  JSON.parse((await send("Runtime.evaluate", { expression: SNAPSHOT, returnByValue: true })).result.value);

const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

async function shoot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `outro-${name}.png`), Buffer.from(data, "base64"));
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
  /* 页面异常必须打出来。主循环若在渲染前抛异常，画面会停在上一帧 ——
     此时所有"演出没起来"的结论都是假的。README 里记着这条教训。 */
  let pageError = null;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      const text = m.params.exceptionDetails?.exception?.description
        ?? m.params.exceptionDetails?.text ?? "";
      pageError = text;
      console.log("    ⚠ 页面异常:", text.split("\n")[0]);
    }
  });

  /* ?level=l3 直接进第一段驾驶关，?autoRide=1 自动变形并全速跑 ——
     否则要模拟按 7 再按住 W，测的就变成了输入而不是过关流程。 */
  const url = `${BASE}/?level=l3&autoRide=1`;
  console.log(`\n[驾驶关] ${url}`);
  await send("Page.navigate", { url });
  await sleep(2000);

  let snap = await waitFor((s) => s.levelId === "l3", 90000, "l3 装载");
  check("?level=l3 落在驾驶关", snap.levelKind === "ride", `kind=${snap.levelKind}`);
  check("有目标里程", snap.goal === 3000, `goal=${snap.goal}`);
  check("开局里程为 0", snap.dist === 0, `dist=${snap.dist}`);

  /* 等自动变形上车并跑起来。
     **超时给到 3 分钟**：变形动画本身 12 秒，但软件光栅（--disable-gpu +
     swiftshader）下实测要 60~90 秒才播完 —— 这是无头环境的固有开销，
     不是卡住了。第一版给 90 秒，测出来是"跑起来超时"，
     而基线（?scene=highway&autoRide=1，改动之前就有的路径）同样慢，
     说明超时值本身才是错的判据。 */
  snap = await waitFor((s) => s.onBike && s.dist > 20, 180000, "跑起来");
  check("里程随行驶累加", snap.dist > 20, `dist=${snap.dist}m`);
  await shoot("1-riding");

  /* 把里程推到差 200m。**不真跑 3 公里** —— 软件光栅下要好几分钟，
     而要测的是"跑满之后会发生什么"，不是"跑得动吗"（上一条已经测过了）。 */
  await evaluate(`window.__campaign.skipRideTo(${3000 - 200})`);
  snap = await waitFor((s) => s.outro.playing, 60000, "演出起");
  check("里程跑满 → 离场演出起", snap.outro.playing === true);

  const bikeY = snap.bikeY ?? 0;
  /* ── 等的是**演出自己的时间**，不是墙上时钟 ──
   * 软件光栅下这个场景只有 2~4 fps，而主循环把 dt 夹在 0.05 上限
   * （见 frame() 的 Math.min(clock.getDelta(), 0.05)）—— 一帧最多推进
   * 50ms 演出时间，于是 5.6 秒的演出要跑几十秒墙上时间。
   * 第一版用 sleep(1400) 等抬升段，测出来 camY=4.16（抬升才走了个开头），
   * 而演出本身是好的：同一次运行的末尾快照已经是 camY=26 / fov=34。
   * 判据错了，不是功能错了。 */
  snap = await waitFor((s) => s.outro.time >= 1.5, 120000, "抬升段走完");
  check("演出中镜头抬高", snap.camY > bikeY + 12, `camY=${snap.camY} bikeY=${bikeY}`);
  check("演出中 FOV 收窄（长焦）", snap.camFov < 40, `fov=${snap.camFov}`);
  check("演出中 HUD 藏起来", snap.cinematic === true);
  /* **抬升结束时车必须还看得见。** 这是这段演出最容易翻的车：
     第一版把机位在 begin() 就算死了，1.5 秒抬升期间车跑出 417 米，
     远超机道 260 米的雾 —— 抬完一看是一片纯黑，而所有状态判据都是绿的。
     判据必须包含"画面里有没有东西"，否则测的只是"代码有没有跑"。 */
  check("抬升结束时车还在雾内（看得见）", snap.camToBike < 260,
    `距离 ${snap.camToBike}m / 雾 260m`);
  await shoot("2-lifted");

  /* 驶远段：车必须还在跑。停下来的话"驶远"就变成了"停车"。
     用**车的世界坐标**而不是里程 —— 里程跑满目标就不再累加了。 */
  const zAtLift = snap.bikeZ;
  const speedAtLift = snap.speed;
  /* 驶远段中点（T_LIFT 1.5 + T_RECEDE 1.1 的一半 ≈ 2.05s）。
     取中点而不是末尾：末尾车已经该融进雾里了，那时截图看不见车是**对的**。 */
  snap = await waitFor((s) => s.outro.time >= 2.0, 120000, "驶远段");
  check("演出中车没有停", Math.abs(snap.bikeZ - zAtLift) > 100,
    `z ${zAtLift} → ${snap.bikeZ}`);
  check("演出中仍是高速", snap.speed > 300, `${speedAtLift} → ${snap.speed} km/h`);
  await shoot("3-receding");

  // 压黑段
  snap = await waitFor((s) => s.outro.fade > 0.9, 120000, "压黑");
  check("末尾压到接近全黑", snap.outro.fade > 0.9, `fade=${snap.outro.fade.toFixed(2)}`);
  await shoot("4-fade");

  // 演出放完 → 进下一关
  snap = await waitFor((s) => s.levelId !== "l3", 120000, "进下一关");
  check("演出结束 → 进入下一关", snap.levelId === "l4", `level=${snap.levelId}`);
  check("场景换成 bridge", snap.wantScene === "bridge", `scene=${snap.wantScene}`);

  // 揭幕：黑场要撤掉，否则玩家进了新关卡还是一片黑
  snap = await waitFor((s) => !s.outro.visible || s.outro.fade < 0.05, 120000, "揭幕");
  check("下一关装好后黑场揭幕",
    !snap.outro.visible || snap.outro.fade < 0.05,
    `visible=${snap.outro.visible} fade=${snap.outro.fade}`);
  await sleep(1500);
  await shoot("5-next-level");

  check("整段无页面异常", pageError === null, pageError ? pageError.split("\n")[0] : "");
} catch (error) {
  check("执行", false, String(error.message ?? error));
} finally {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  console.log(`截图在 shots/outro-*.png`);
  ws?.close();
  chrome.kill();
  process.exit(bad.length ? 1 : 0);
}
