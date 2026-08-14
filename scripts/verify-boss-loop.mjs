/**
 * 参考视频式 Boss 战循环回归：玩家主动跑射 → 自然冲锋 → 近景镜头带动。
 *
 * 不截图，避免软件光栅下 Page.captureScreenshot 把 CDP 卡死；这里验证的是
 * 连续状态：左右输入符号、跑步权重、主动开火、自然冲锋和近景构图。
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.argv[2] || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18915;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-swiftshader", "--disable-gpu", "--hide-scrollbars",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows", "--no-first-run", "--mute-audio",
  "--window-size=960,540",
  "--user-data-dir=" + join(tmpdir(), "verify-boss-loop"),
  "about:blank",
], { stdio: "ignore" });

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`CDP 超时: ${method}`));
    }, 120000);
  });
};
const evaluate = async (expression) => {
  const response = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description
      ?? response.exceptionDetails.text ?? "页面脚本异常");
  }
  return response.result.value;
};

const SNAP = `JSON.stringify((() => {
  const d = window.__dbg;
  const b = d?.boss;
  const c = d?.character;
  const cam = d?.camera;
  if (!b || !c || !cam) return { pending: true };
  const runWeight = c.animator?.locomotion?.get("run")?.getEffectiveWeight?.() ?? 0;
  const walkWeight = c.animator?.locomotion?.get("walk")?.getEffectiveWeight?.() ?? 0;
  return {
    pending: false,
    loaded: !document.getElementById("loading") ||
      document.getElementById("loading").classList.contains("done"),
    alive: b.alive,
    hp: b.hp,
    maxHp: b.maxHp,
    state: b.state,
    move: b.move?.key ?? null,
    dist: Math.hypot(b.position.x - c.position.x, b.position.z - c.position.z),
    ideal: d.autopilot?.ideal ?? null,
    intentX: d.autopilot?.intent?.x ?? 0,
    manual: Boolean(d.autopilot?.manual),
    speed: c.speed ?? 0,
    runIntent: Boolean(c.intent?.run),
    runWeight,
    walkWeight,
    hand: d.rack?.handKey ?? null,
    rackBlend: Number(document.getElementById("stage")?.dataset.rackBlend
      ?? d.rack?.blend ?? 0),
    fov: cam.camera?.fov ?? null,
    cameraDistance: cam.camera?.position?.distanceTo?.(c.position) ?? null,
    cameraHeight: (cam.camera?.position?.y ?? 0) - (c.position?.y ?? 0),
    roll: cam._combatRoll ?? 0,
    kick: cam._combatKick ?? 0,
    rail: cam._combatRail ?? 0,
    attackShot: cam.attackShot ?? null,
    framePlayer: cam.frameGuard?.playerRatio ?? 99,
    frameBoss: cam.frameGuard?.bossRatio ?? 99,
    frameCorrected: Boolean(cam.frameGuard?.corrected),
    framePlayerSpan: cam.frameGuard?.playerSpan ?? 0,
    actualPlayerSpan: Number(document.getElementById("stage")?.dataset.actualPlayerSpan ?? 0),
    actualPlayerX: document.getElementById("stage")?.dataset.actualPlayerX ?? "",
    actualPlayerY: document.getElementById("stage")?.dataset.actualPlayerY ?? "",
    actualPlayerCoreSpan: Number(document.getElementById("stage")?.dataset.actualPlayerCoreSpan ?? 0),
    actualPlayerCoreX: document.getElementById("stage")?.dataset.actualPlayerCoreX ?? "",
    actualPlayerCoreY: document.getElementById("stage")?.dataset.actualPlayerCoreY ?? "",
    fireSerial: Number(document.getElementById("stage")?.dataset.fireSerial ?? 0),
    fireBurst: Number(document.getElementById("stage")?.dataset.fireBurst ?? 0),
    fireAimError: Number(document.getElementById("stage")?.dataset.fireAimError ?? NaN),
    rangedReady: document.getElementById("stage")?.dataset.rangedReady === "1",
    aiming: document.getElementById("stage")?.dataset.aiming === "1",
    projectileCount: Number(document.getElementById("stage")?.dataset.projectileCount ?? 0),
    projectileY: Number(document.getElementById("stage")?.dataset.projectileY ?? NaN),
    projectileDirY: Number(document.getElementById("stage")?.dataset.projectileDirY ?? NaN),
    muzzleY: Number(document.getElementById("stage")?.dataset.muzzleY ?? NaN),
    fireTargetY: Number(document.getElementById("stage")?.dataset.fireTargetY ?? NaN),
    gunScreenSpan: Number(document.getElementById("stage")?.dataset.gunScreenSpan ?? NaN),
    gunScreenAngle: Number(document.getElementById("stage")?.dataset.gunScreenAngle ?? NaN),
    bodyScreenSpan: Number(document.getElementById("stage")?.dataset.bodyScreenSpan ?? NaN),
    bodyScreenAngle: Number(document.getElementById("stage")?.dataset.bodyScreenAngle ?? NaN),
    telegraphVisible: document.getElementById("stage")?.dataset.telegraphVisible === "1",
    telegraphOpacity: Number(document.getElementById("stage")?.dataset.telegraphOpacity ?? 0),
    telegraphWidth: Number(document.getElementById("stage")?.dataset.telegraphWidth ?? 0),
    telegraphLength: Number(document.getElementById("stage")?.dataset.telegraphLength ?? 0),
    framePlayerClearance: cam.frameGuard?.playerClearance ?? 0,
    attackSerial: b.attackSerial ?? 0,
    combo: b.comboMove?.key ?? null,
    chargeAlong: (() => {
      const speed = Math.hypot(c.velocity?.x ?? 0, c.velocity?.z ?? 0) || 1;
      const axis = d.autopilot?._chargeAxis;
      return axis ? Math.abs((c.velocity.x * axis.x + c.velocity.z * axis.y) / speed) : 0;
    })(),
    chargeAcross: (() => {
      const speed = Math.hypot(c.velocity?.x ?? 0, c.velocity?.z ?? 0) || 1;
      const axis = d.autopilot?._chargeAxis;
      return axis ? Math.abs((-c.velocity.x * axis.y + c.velocity.z * axis.x) / speed) : 0;
    })(),
    lineOpacity: Number(document.getElementById("impact-lines")?.style.opacity ?? 0),
  };
})())`;
const snap = () => evaluate(SNAP).then(JSON.parse);
const stableSnap = async () => {
  for (let i = 0; i < 40; i += 1) {
    const value = await snap();
    if (!value.pending) return value;
    await sleep(100);
  }
  throw new Error("连续读取不到完整玩法状态");
};

const key = async (code, down) => {
  const letter = code.slice(-1).toLowerCase();
  await send("Input.dispatchKeyEvent", {
    type: down ? "rawKeyDown" : "keyUp",
    code,
    key: letter,
    windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
    nativeVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
  });
};

const fire = async (down) => {
  await send("Input.dispatchMouseEvent", {
    type: down ? "mousePressed" : "mouseReleased",
    x: 720,
    y: 270,
    button: "right",
    buttons: down ? 2 : 0,
    clickCount: 1,
  });
};

const checks = [];
const check = (name, pass, detail) => {
  checks.push(pass);
  console.log(`${pass ? "✓" : "✗"} ${name}：${detail}`);
};

try {
  for (let i = 0; i < 80; i += 1) {
    try {
      const pages = await fetch(`http://127.0.0.1:${PORT}/json/list`)
        .then((response) => response.json());
      const page = pages.find((target) => target.type === "page");
      if (page?.webSocketDebuggerUrl) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        break;
      }
    } catch {}
    await sleep(250);
  }
  if (!ws) throw new Error("Chrome 调试端口未就绪");
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    message.error ? reject(new Error(message.error.message)) : resolve(message.result);
  });
  await send("Page.enable");
  await send("Runtime.enable");

  const url = `${BASE}/?level=b2&god=1&nowarm=1`;
  console.log(`导航 ${url}`);
  await send("Page.navigate", { url });
  let ready = null;
  for (let i = 0; i < 300; i += 1) {
    await sleep(500);
    ready = await snap();
    if (ready.loaded && ready.alive && Number.isFinite(ready.ideal)) break;
    if (i % 40 === 39) console.log(`  等待资源 ${(i + 1) / 2}s`);
  }
  if (!ready?.alive) throw new Error(`没有等到 Boss：${JSON.stringify(ready)}`);
  console.log(`  就绪：HP ${ready.hp}/${ready.maxHp} · 理想距离 ${ready.ideal?.toFixed(2)}m`);
  const startHp = ready.hp;

  /* 左右各持有 1.5 秒。检查的是 autopilot 输出给 character 的相机相对 x，
     不是世界 x；世界 x 会随镜头转，不能拿固定正负判。 */
  await key("KeyA", true);
  await sleep(1500);
  const left = await stableSnap();
  await key("KeyA", false);
  await key("KeyD", true);
  await sleep(1500);
  const right = await stableSnap();
  await key("KeyD", false);

  check("A 向左", left.intentX < -0.15,
    `相机相对 x=${left.intentX.toFixed(2)}`);
  check("D 向右", right.intentX > 0.15,
    `相机相对 x=${right.intentX.toFixed(2)}`);
  const manualRun = left.runIntent && right.runIntent
    && Math.max(left.runWeight, right.runWeight) > Math.max(left.walkWeight, right.walkWeight);
  check("手动方向仍保持跑步", manualRun,
    `runIntent=${left.runIntent}/${right.runIntent}，run权重 ${left.runWeight.toFixed(2)}/${right.runWeight.toFixed(2)}`);

  /* 松开所有开火输入后观察一段完整冷却。Boss 血量必须纹丝不动；
     自动跑位、锁定和自动装备都不能再暗中替玩家扣扳机。 */
  const idleFireSamples = [await snap()];
  for (let i = 0; i < 16; i += 1) {
    await sleep(250);
    const sample = await snap();
    if (!sample.pending) idleFireSamples.push(sample);
  }
  const idleHpMin = Math.min(...idleFireSamples.map((sample) => sample.hp));
  check("不操作时绝不自动射击", idleHpMin === startHp,
    `Boss HP ${startHp} → ${idleHpMin}`);
  const idleSerials = new Set(idleFireSamples.map((sample) => sample.fireSerial));
  check("未扣扳机保持战备持枪但没有弹丸",
    idleFireSamples.filter((sample) => sample.rangedReady && sample.aiming
      && sample.rackBlend >= 0.9).length >= 12
      && idleFireSamples.every((sample) => sample.projectileCount === 0)
      && idleSerials.size === 1,
    `战备 ${idleFireSamples.filter((sample) => sample.rangedReady && sample.rackBlend >= 0.9).length}/${idleFireSamples.length} 帧 · 弹丸峰值 ${Math.max(...idleFireSamples.map((sample) => sample.projectileCount))}`);

  /* 面板按钮语义是“一次主动点击 = 一轮三连发”，不能拿 0.46 秒宽限跨过
     0.32 秒冷却又偷偷补一轮。 */
  const clickSerialBefore = (await stableSnap()).fireSerial;
  await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")]
      .find((node) => node.textContent.includes("开火（远程 / 车载）"));
    button?.click();
    return Boolean(button);
  })()`);
  const clickSamples = [];
  for (let i = 0; i < 8; i += 1) {
    await sleep(150);
    clickSamples.push(await stableSnap());
  }
  const clickSerialAfter = clickSamples.at(-1).fireSerial;
  check("面板单击只触发一轮三连发", clickSerialAfter === clickSerialBefore + 1,
    `射击序号 ${clickSerialBefore} → ${clickSerialAfter}`);

  /* 玩家按住右键后才允许按武器冷却连续发射。 */
  await fire(true);
  const manualFireSamples = [];
  for (let i = 0; i < 16; i += 1) {
    await sleep(250);
    const sample = await snap();
    if (!sample.pending) manualFireSamples.push(sample);
    if (!sample.alive) break;
  }
  await fire(false);
  const manualHpMin = Math.min(...manualFireSamples.map((sample) => sample.hp));
  check("按住开火后才造成伤害", manualHpMin < idleHpMin,
    `Boss HP ${idleHpMin} → ${manualHpMin}`);
  check("玩家主动射击期间仍保持横向疾跑",
    manualFireSamples.filter((sample) => sample.speed > 3.5).length >= 6
      && manualFireSamples.some((sample) => sample.runWeight > sample.walkWeight),
    `高速帧 ${manualFireSamples.filter((sample) => sample.speed > 3.5).length}/${manualFireSamples.length}`);
  const aimedFireSamples = manualFireSamples.filter((sample) => Number.isFinite(sample.fireAimError)
    && sample.rackBlend >= 0.9);
  check("枪管真实朝向与锁定弹道一致", aimedFireSamples.length >= 4
    && Math.max(...aimedFireSamples.map((sample) => sample.fireAimError)) <= 2.5,
  `${aimedFireSamples.length} 帧 · 最大误差 ${Math.max(0, ...aimedFireSamples.map((sample) => sample.fireAimError)).toFixed(2)}°`);
  const airborneShots = manualFireSamples.filter((sample) => sample.projectileCount > 0
    && Number.isFinite(sample.projectileDirY)
    && Number.isFinite(sample.muzzleY) && Number.isFinite(sample.fireTargetY));
  check("实际弹丸保留枪口到胸口的三维弹道",
    airborneShots.length >= 3
      && airborneShots.some((sample) => Math.abs(sample.projectileDirY) >= 0.006)
      && airborneShots.every((sample) => sample.fireTargetY > sample.muzzleY),
    `${airborneShots.length} 帧 · 最大竖直方向 ${Math.max(0, ...airborneShots.map((sample) => Math.abs(sample.projectileDirY))).toFixed(3)}`);
  const readableGunFrames = manualFireSamples.filter((sample) =>
    Number.isFinite(sample.gunScreenSpan) && Number.isFinite(sample.gunScreenAngle));
  check("持枪在画面里形成可读的横向前景线",
    readableGunFrames.length >= 4
      && Math.min(...readableGunFrames.map((sample) => sample.gunScreenSpan)) >= 0.22
      && Math.max(...readableGunFrames.map((sample) => sample.gunScreenAngle)) <= 55,
    `${readableGunFrames.length} 帧 · 最短 ${Math.min(Infinity, ...readableGunFrames.map((sample) => sample.gunScreenSpan)).toFixed(3)} NDC · 最大角 ${Math.max(0, ...readableGunFrames.map((sample) => sample.gunScreenAngle)).toFixed(1)}°`);

  const samples = [left, right, ...idleFireSamples, ...clickSamples, ...manualFireSamples];
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    const sample = await snap();
    if (!sample.pending) samples.push(sample);
    if (!sample.alive) break;
  }

  const alive = samples.filter((sample) => sample.alive);
  check("Boss 战自动装备远程武器", alive.some((sample) => sample.hand === "guanri"),
    `当前 ${alive.at(-1)?.hand}`);

  const naturalCharge = alive.some((sample) =>
    sample.move === "charge" && (sample.state === "windup" || sample.state === "strike"));
  check("自然状态机触发远距冲锋", naturalCharge,
    naturalCharge ? "已观察到 charge" : "样本内没有 charge");

  const chargeRun = alive.filter((sample) => sample.move === "charge"
    && (sample.state === "windup" || sample.state === "strike")
    && sample.speed > 1);
  const acrossAvg = chargeRun.length
    ? chargeRun.reduce((sum, sample) => sum + sample.chargeAcross, 0) / chargeRun.length
    : 0;
  const alongAvg = chargeRun.length
    ? chargeRun.reduce((sum, sample) => sum + sample.chargeAlong, 0) / chargeRun.length
    : 1;
  check("冲锋期间保持横切攻击轴", chargeRun.length >= 3 && acrossAvg > alongAvg,
    `横向 ${acrossAvg.toFixed(2)} / 纵向 ${alongAvg.toFixed(2)}（${chargeRun.length} 帧）`);

  const windupFrames = alive.filter((sample) => sample.state === "windup");
  const telegraphFrames = windupFrames.filter((sample) => sample.telegraphVisible
    && sample.telegraphOpacity > 0.045 && sample.telegraphLength >= 4.5);
  check("Boss 每次起手都有地面攻击预兆", windupFrames.length >= 3
    && telegraphFrames.length >= Math.max(2, windupFrames.length - 1),
  `预兆 ${telegraphFrames.length}/${windupFrames.length} 帧 · 最大不透明度 ${Math.max(0, ...telegraphFrames.map((sample) => sample.telegraphOpacity)).toFixed(2)}`);

  const chargeRecover = alive.findIndex((sample) =>
    sample.move === "charge" && sample.state === "recover");
  const followup = chargeRecover >= 0
    ? alive.slice(chargeRecover + 1).find((sample) =>
        sample.move && sample.move !== "charge"
        && (sample.state === "windup" || sample.state === "strike"))
    : null;
  check("冲锋收势后接近战追击", Boolean(followup),
    followup ? `${followup.state}/${followup.move}` : "样本内没有近战接续");

  const far = alive.filter((sample) => sample.state === "chase"
    || (sample.state === "windup" && sample.move === "charge"));
  const farDists = far.map((sample) => sample.dist);
  const farAvg = farDists.length
    ? farDists.reduce((sum, value) => sum + value, 0) / farDists.length
    : 0;
  check("常态距离给突进留空间", farAvg >= 12 && Math.max(0, ...farDists) >= 15,
    `远距阶段均值 ${farAvg.toFixed(2)}m，最远 ${Math.max(0, ...farDists).toFixed(2)}m`);
  check("理想交战距离已扩大", alive.some((sample) => sample.ideal >= 15),
    `ideal=${alive.find((sample) => sample.ideal)?.ideal?.toFixed(2)}m`);

  const fovs = alive.map((sample) => sample.fov).filter(Number.isFinite);
  const fovRange = Math.max(...fovs) - Math.min(...fovs);
  const maxRoll = Math.max(...alive.map((sample) => Math.abs(sample.roll)));
  const maxKick = Math.max(...alive.map((sample) => sample.kick));
  check("镜头随跑动/冲锋改变", fovRange >= 2 && maxRoll >= 0.015,
    `FOV变化 ${fovRange.toFixed(2)}°，侧倾 ${(maxRoll * 180 / Math.PI).toFixed(2)}°，冲锋kick ${maxKick.toFixed(2)}`);
  check("战斗镜头不再被保险拉成超广角",
    Math.max(...fovs) <= 60.05,
    `最大 FOV ${Math.max(...fovs).toFixed(2)}°`);
  const maxRail = Math.max(...alive.map((sample) => Math.abs(sample.rail)));
  check("攻击段镜头有真实横移机位", maxRail >= 0.75,
    `最大横向轨道 ${maxRail.toFixed(2)}m`);

  /* 同一招式状态里，镜头距离若连续大幅正负反转，就是两套相机逻辑在抢
     控制权，不是有意的推拉。250ms 采样下 0.18m 已经足够肉眼可见。 */
  const distanceSteps = [];
  let rapidReversals = 0;
  for (let i = 1; i < alive.length; i += 1) {
    if (alive[i].state !== alive[i - 1].state || alive[i].move !== alive[i - 1].move
        || alive[i].attackShot !== alive[i - 1].attackShot) {
      distanceSteps.push(0);
      continue;
    }
    const step = alive[i].cameraDistance - alive[i - 1].cameraDistance;
    const previous = distanceSteps.at(-1) ?? 0;
    if (Math.sign(step) !== Math.sign(previous)
        && Math.abs(step) > 0.18 && Math.abs(previous) > 0.18) rapidReversals += 1;
    distanceSteps.push(step);
  }
  const maxDistanceStep = Math.max(0, ...distanceSteps.map(Math.abs));
  check("镜头不再反复前后抽搐", rapidReversals <= 1,
    `快速反向 ${rapidReversals} 次 · 同状态最大步长 ${maxDistanceStep.toFixed(2)}m/250ms`);

  const quietFire = alive.filter((sample) => sample.state === "chase");
  check("普通跑射不触发整屏放射线",
    quietFire.every((sample) => sample.lineOpacity <= 0.01),
    `${quietFire.length} 个常态样本均无整屏线`);

  /* 这条是硬门槛，不再用“截图看起来大概还在”代替。frameGuard 独立投影
     玩家脚、头和左右轮廓；任何一个点越过安全框，比例就会 > 1。 */
  const framed = alive.filter((sample) => Number.isFinite(sample.framePlayer));
  const maxPlayerFrame = Math.max(0, ...framed.map((sample) => sample.framePlayer));
  const bossReadableFrames = framed.filter((sample) => sample.move !== "charge");
  const chargeWindupFrames = framed.filter((sample) =>
    sample.move === "charge" && sample.state === "windup");
  const maxBossFrame = Math.max(0, ...bossReadableFrames.map((sample) => sample.frameBoss));
  const correctedFrames = framed.filter((sample) => sample.frameCorrected).length;
  const outOfFrame = framed.filter((sample) => sample.framePlayer > 1.001)
    .sort((a, b) => b.framePlayer - a.framePlayer).slice(0, 8);
  const minPlayerSpan = Math.min(...framed.map((sample) => sample.framePlayerSpan));
  const normalFrames = framed.filter((sample) => sample.state === "chase"
    || (!sample.attackShot && sample.state === "recover"));
  const minNormalPlayerSpan = Math.min(
    ...normalFrames.map((sample) => sample.framePlayerSpan));
  const minActualPlayerSpan = Math.min(
    ...normalFrames.map((sample) => sample.actualPlayerSpan));
  const coreBottom = Math.min(...normalFrames.map((sample) => {
    const [yMin] = sample.actualPlayerCoreY.split(",").map(Number);
    return Number.isFinite(yMin) ? yMin : 99;
  }));
  const coreTop = Math.max(...normalFrames.map((sample) => {
    const [, yMax] = sample.actualPlayerCoreY.split(",").map(Number);
    return Number.isFinite(yMax) ? yMax : -99;
  }));
  const maxNormalDistance = Math.max(
    ...normalFrames.map((sample) => sample.cameraDistance));
  const maxNormalHeight = Math.max(
    ...normalFrames.map((sample) => sample.cameraHeight));
  const minPlayerClearance = Math.min(...framed.map((sample) => sample.framePlayerClearance));
  check("玩家全程留在安全画幅", framed.length > 20 && maxPlayerFrame <= 1.001,
    `峰值 ${maxPlayerFrame.toFixed(3)} · 纠正 ${correctedFrames}/${framed.length} 帧` +
      (outOfFrame.length ? ` · 越界 ${outOfFrame.map((sample) =>
        `${sample.state}/${sample.move}/${sample.attackShot ?? "follow"}` +
        `=${sample.framePlayer.toFixed(3)} coreX[${sample.actualPlayerCoreX}]` +
        ` coreY[${sample.actualPlayerCoreY}]`).join(" | ")}` : ""));
  check("常态与近战阶段 Boss 攻击核心保持可读",
    bossReadableFrames.length > 20 && maxBossFrame <= 1.20,
    `峰值 ${maxBossFrame.toFixed(3)}`);
  const maxChargeWindupBoss = Math.max(0,
    ...chargeWindupFrames.map((sample) => sample.frameBoss));
  check("冲锋起手保留 Boss 与攻击方向",
    chargeWindupFrames.length >= 3 && maxChargeWindupBoss <= 1.42,
    `起手峰值 ${maxChargeWindupBoss.toFixed(3)} · 穿身阶段允许巨物裁切`);
  check("常态玩家保持参考片近景尺寸",
    normalFrames.length > 8 && minActualPlayerSpan >= 0.80,
    `真实骨架最小 ${minActualPlayerSpan.toFixed(3)} NDC · 构图体 ${minNormalPlayerSpan.toFixed(3)}`);
  const readableBodyFrames = normalFrames.filter((sample) =>
    Number.isFinite(sample.bodyScreenSpan) && Number.isFinite(sample.bodyScreenAngle));
  check("跑射躯干形成横向前倾剪影",
    readableBodyFrames.length > 8
      && readableBodyFrames.filter((sample) => sample.bodyScreenAngle <= 58).length
        >= Math.floor(readableBodyFrames.length * 0.65),
    `${readableBodyFrames.filter((sample) => sample.bodyScreenAngle <= 58).length}/${readableBodyFrames.length} 帧 ≤58° · 中位附近 ${readableBodyFrames[Math.floor(readableBodyFrames.length / 2)]?.bodyScreenAngle?.toFixed(1) ?? "?"}°`);
  check("常态玩家核心留在画幅、四肢允许电影式裁切",
    normalFrames.length > 8 && coreTop <= 0.92 && coreBottom >= -0.92,
    `核心上沿 ${coreTop.toFixed(3)} · 核心下沿 ${coreBottom.toFixed(3)} NDC`);
  check("常态镜头不再随敌我距离后撤",
    normalFrames.length > 8 && maxNormalDistance <= 4.4,
    `离玩家最远 ${maxNormalDistance.toFixed(2)}m`);
  check("常态镜头保持低机位",
    normalFrames.length > 8 && maxNormalHeight <= 2.15,
    `相对玩家最高 ${maxNormalHeight.toFixed(2)}m`);
  check("玩家视线不被场景遮挡", framed.length > 20 && minPlayerClearance >= 0.999,
    `最差净空 ${minPlayerClearance.toFixed(3)}`);

  console.log(`样本 ${samples.length}，状态：${[...new Set(samples.map((sample) => `${sample.state}/${sample.move}`))].join(" · ")}`);
  if (checks.some((pass) => !pass)) process.exitCode = 1;
} catch (error) {
  console.error(`失败：${error.stack ?? error.message ?? error}`);
  process.exitCode = 1;
} finally {
  try { await key("KeyA", false); await key("KeyD", false); await fire(false); } catch {}
  ws?.close();
  chrome.kill();
}
