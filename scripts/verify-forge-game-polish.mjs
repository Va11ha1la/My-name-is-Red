import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const URL = process.env.MECHA_URL
  ?? "http://127.0.0.1:5199/?scene=altar&peace=1&nowarm=1";
const PRELOAD_TIMEOUT = URL.includes("nowarm=1") ? 120_000 : 420_000;
const TEST_WARMUP = process.env.TEST_FORGE_POLISH_WARMUP === "1";
const CAPTURE_SHOTS = process.env.CAPTURE_FORGE_POLISH_SHOTS === "1";
const SHOT_DIR = resolve(import.meta.dirname, "../artifacts/forge-game-polish");
if (CAPTURE_SHOTS) mkdirSync(SHOT_DIR, { recursive: true });
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: ["--enable-unsafe-swiftshader", "--disable-gpu"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
/* 验证期间保留 Vite client 的模块导出（CSS 模块需要它），但不给 HMR 建立
   真 WebSocket。否则其它任务写入构建/截图文件时会整页刷新，摧毁长预热。 */
await page.addInitScript(() => {
  class QuietWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url, protocols) {
      super();
      this.url = String(url);
      this.protocol = Array.isArray(protocols) ? protocols[0] ?? "" : protocols ?? "";
      this.readyState = QuietWebSocket.CONNECTING;
      this.bufferedAmount = 0;
      this.extensions = "";
      this.binaryType = "blob";
      setTimeout(() => {
        if (this.readyState !== QuietWebSocket.CONNECTING) return;
        this.readyState = QuietWebSocket.OPEN;
        const event = new Event("open");
        this.onopen?.(event);
        this.dispatchEvent(event);
      }, 0);
    }
    send() {}
    close() {
      if (this.readyState === QuietWebSocket.CLOSED) return;
      this.readyState = QuietWebSocket.CLOSED;
      const event = new CloseEvent("close", { code: 1000, wasClean: true });
      this.onclose?.(event);
      this.dispatchEvent(event);
    }
  }
  Object.defineProperty(window, "WebSocket", {
    configurable: true,
    writable: true,
    value: QuietWebSocket,
  });
});
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  const value = message.text();
  const localMotionBridgeCors = value.includes("127.0.0.1:8765/motion")
    && value.includes("CORS policy");
  if (message.type() === "error"
      && !value.includes("Failed to load resource")
      && !localMotionBridgeCors) {
    errors.push(`console: ${value}`);
  }
});

try {
  await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => (
    document.querySelector("#loading")?.classList.contains("done")
      && window.__dbg?.castingRaw
      && window.__dbg?.forgeRaw
      && window.__dbg?.forgePolish
      && window.__dbg?.vfxRaw
  ), null, { timeout: PRELOAD_TIMEOUT });

  /* 揭幕后第一段正是用户看到残留的“走路过渡”。这个分支会在技能 update
     之前 return，所以任何漏出来的 active/网格都会整段冻在画面上。不要等
     演出结束再检查；那样只能证明之后清掉了，证明不了玩家没有看见。 */
  const arrivalLeak = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const samples = [];
    const snapshot = () => {
      const casting = window.__dbg.castingRaw;
      const forge = window.__dbg.forgeRaw;
      const polish = window.__dbg.forgePolish;
      const vfx = window.__dbg.vfxRaw;
      const poolBursts = polish?.pool?.bursts?.slots ?? [];
      const extraBursts = polish?.extraBursts?.slots ?? [];
      const row = {
        progress: window.__campaign?.arrival?.progress ?? 1,
        importedLinear: casting?.linear?.active?.length ?? 0,
        importedAvatar: casting?.avatar?.active?.length ?? 0,
        importedActive: Boolean(casting?.active),
        forgeActive: forge
          ? [...forge.abilities.values()].filter((ability) => ability.isActive).length
          : 0,
        polishRunning: polish?._running?.size ?? 0,
        polishFieldVisible: Boolean(polish?.pool?.field?.visible),
        polishBurstsVisible: [...poolBursts, ...extraBursts]
          .filter((slot) => slot.active || slot.mesh?.visible).length,
        vfxBursts: vfx?.burst?.items?.length ?? 0,
        vfxProjectiles: vfx?.projectiles?.items?.length ?? 0,
        vfxTrailVisible: Boolean(vfx?.trail?.mesh?.visible),
        vfxChargeVisible: Boolean(vfx?.charge?.visible),
        vfxGhostsVisible: (vfx?.afterimage?.ghosts ?? []).reduce(
          (sum, slot) => sum + (slot.parts ?? []).filter((part) => part.ghost?.visible).length,
          0,
        ),
      };
      row.leaked = row.importedLinear > 0 || row.importedAvatar > 0
        || row.importedActive || row.forgeActive > 0 || row.polishRunning > 0
        || row.polishFieldVisible || row.polishBurstsVisible > 0
        || row.vfxBursts > 0 || row.vfxProjectiles > 0 || row.vfxTrailVisible
        || row.vfxChargeVisible || row.vfxGhostsVisible > 0;
      return row;
    };

    const started = performance.now();
    do {
      samples.push(snapshot());
      await wait(50);
    } while (window.__campaign?.arrival?.playing && performance.now() - started < 20_000);
    return {
      leaked: samples.some((sample) => sample.leaked),
      samples,
    };
  });
  await page.waitForFunction(() => window.__campaign?.arrival?.playing === false,
    null, { timeout: 30_000 });
  await page.waitForFunction(() => !document.body.classList.contains("in-cinematic"),
    null, { timeout: URL.includes("nowarm=1") ? 30_000 : 180_000 });
  /* Vite 可能因为刚编辑过验证脚本而在这一段触发一次整页热重载。
     arrival 的默认 false 会先出现，不能把它误当成游戏已经重新就绪。 */
  await page.waitForFunction(() => (
    document.querySelector("#loading")?.classList.contains("done")
      && window.__dbg?.castingRaw
      && window.__dbg?.forgeRaw
      && window.__dbg?.forgePolish
      && window.__dbg?.vfxRaw
  ), null, { timeout: PRELOAD_TIMEOUT });

  const abortProbe = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const renderer = window.__renderer;
    const camera = window.__dbg.camera.camera;
    const THREE = window.__THREE;
    const casting = window.__dbg.castingRaw;
    const forge = window.__dbg.forgeRaw;
    const polish = window.__dbg.forgePolish;
    const vfx = window.__dbg.vfxRaw;
    const origin = new THREE.Vector3(0, 0, 4);
    const direction = new THREE.Vector3(0, 0, 1);

    const blockedRenderer = () => {
      let release;
      const blocked = new Promise((resolve) => { release = resolve; });
      return {
        renderer: {
          getRenderTarget: renderer.getRenderTarget.bind(renderer),
          setRenderTarget: renderer.setRenderTarget.bind(renderer),
          render: renderer.render.bind(renderer),
          compileAsync: () => blocked,
        },
        release,
      };
    };

    const forgeBlocked = blockedRenderer();
    const forgeController = new AbortController();
    const forgePending = forge.warmup(
      forgeBlocked.renderer, camera, null, { signal: forgeController.signal });
    await wait(30);
    forgeController.abort();
    await wait(0);
    const forgeClearedOnAbort = [...forge.abilities.values()]
      .every((ability) => !ability.isActive);
    const realForge = forge.cast("arc", origin, direction, 10);
    forgeBlocked.release();
    await forgePending;
    const forgeLateResolvePreserved = Boolean(realForge?.isActive);
    forge.clear();

    const importedBlocked = blockedRenderer();
    const importedController = new AbortController();
    const importedPending = casting.warmup(
      importedBlocked.renderer, camera, null, { signal: importedController.signal });
    await wait(30);
    importedController.abort();
    await wait(0);
    const importedClearedOnAbort = casting.linear.active.length === 0
      && casting.avatar.active.length === 0 && !casting.active;
    const realImported = casting.castLinear(origin, direction, 8, "ice");
    importedBlocked.release();
    await importedPending;
    const importedLateResolvePreserved = Boolean(realImported?.group?.visible)
      && casting.linear.active.includes(realImported);
    casting.clear();

    const polishBlocked = blockedRenderer();
    const polishController = new AbortController();
    const polishPending = polish.warmup(
      polishBlocked.renderer, camera, null, { signal: polishController.signal });
    await wait(30);
    polishController.abort();
    await wait(0);
    const polishClearedOnAbort = polish._running.size === 0
      && !polish.pool.field.visible
      && [...forge.abilities.values()].every((ability) => !ability.isActive);
    const realPolish = forge.cast("arc", origin, direction, 10);
    const polishTime = forge.elapsed + 0.1;
    forge.update(0.1, { time: polishTime });
    polish.update(0.1, { time: polishTime });
    polishBlocked.release();
    await polishPending;
    const polishLateResolvePreserved = Boolean(realPolish?.isActive)
      && polish._running.has("arc");
    polish.clear();
    forge.clear();

    const vfxBlocked = blockedRenderer();
    const vfxController = new AbortController();
    const vfxPending = vfx.warmup(
      vfxBlocked.renderer, camera, null, { signal: vfxController.signal });
    await wait(30);
    vfxController.abort();
    await wait(0);
    const vfxClearedOnAbort = vfx.burst.items.length === 0
      && !vfx.trail.mesh.visible && !vfx.charge.visible && !vfx.burst.frozen;
    vfx.impact(origin, 1);
    const realVfxCount = vfx.burst.items.length;
    vfxBlocked.release();
    await vfxPending;
    const vfxLateResolvePreserved = realVfxCount > 0
      && vfx.burst.items.length === realVfxCount;
    vfx.clear();

    return {
      forgeClearedOnAbort,
      forgeLateResolvePreserved,
      importedClearedOnAbort,
      importedLateResolvePreserved,
      polishClearedOnAbort,
      polishLateResolvePreserved,
      vfxClearedOnAbort,
      vfxLateResolvePreserved,
    };
  });

  let warmupProbe = null;
  if (TEST_WARMUP) {
    /* 武器和场景都含 Standard/Physical 材质；必须等它们挂进场景后再测，
       否则测到的只是“空场预热通过”，第一次实战仍会为动态点光编译新变体。 */
    await page.waitForFunction(() => window.__dbg?.rack?.ready && window.__dbg?.stage,
      null, { timeout: 60_000 });
    warmupProbe = await page.evaluate(async () => {
      const renderer = window.__renderer;
      const THREE = window.__THREE;
      const target = new THREE.WebGLRenderTarget(64, 64);
      const before = renderer.info.programs.length;
      try {
        await window.__dbg.forgeRaw.warmup(
          renderer,
          window.__dbg.camera.camera,
          target,
        );
        const afterForge = renderer.info.programs.length;
        await window.__dbg.forgePolish.warmup(
          renderer,
          window.__dbg.camera.camera,
          target,
        );
        return {
          before,
          afterForge,
          afterPolish: renderer.info.programs.length,
        };
      } finally {
        target.dispose();
      }
    });
  }

  const report = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const ids = [
      "pool", "arc", "lumen", "molten", "star",
      "bloom", "surge", "tide", "prison",
    ];
    const forge = window.__dbg.forgeRaw;
    const polish = window.__dbg.forgePolish;
    const V = window.__THREE.Vector3;
    const direction = new V(0, 0, 1);

    const runtimeFor = (id) => id === "pool" ? polish.pool : polish.extras.get(id);
    const snapshot = (id) => {
      const runtime = runtimeFor(id);
      const ability = forge.abilities.get(id);
      return {
        id,
        abilityActive: Boolean(ability?.isActive),
        running: polish._running.has(id),
        runtimeActive: Boolean(id === "pool" ? runtime?._active : runtime?._activeId === id),
        liveParticles: runtime?.stats?.().liveParticles ?? 0,
        light: runtime?.stats?.().lightIntensity ?? 0,
      };
    };

    const solo = [];
    for (let i = 0; i < ids.length; i += 1) {
      polish.clear();
      forge.clear();
      forge.cast(ids[i], new V(i * 1.5 - 3, 0, 2), direction, 10);
      await wait(240);
      solo.push(snapshot(ids[i]));
    }

    const timeline = {};
    for (const [id, rawAt, event] of [
      ["molten", 0.25, "impact"],
      ["star", 0.40, "impact"],
    ]) {
      polish.clear();
      forge.clear();
      const ability = forge.cast(id, new V(0, 0, 4), direction, 10);
      const dt = ability.duration * rawAt;
      const nextTime = forge.elapsed + dt;
      forge.update(dt, { time: nextTime });
      polish.update(dt, { time: nextTime });
      const runtime = polish.extras.get(id);
      timeline[id] = {
        rawU: ability.rawU,
        u: ability.u,
        eventTriggered: Boolean(runtime._events[event]),
        retime: runtime.retime,
      };
    }

    const sharing = {
      particles: [...polish.extras.values()].every((runtime) => (
        runtime.particles === polish.extraParticles
      )),
      decals: [...polish.extras.values()].every((runtime) => (
        runtime.decals === polish.extraDecals
      )),
      bursts: [...polish.extras.values()].every((runtime) => (
        runtime.bursts === polish.extraBursts
      )),
      particleSets: polish.extraParticles.sets.size,
      particleCapacity: [...polish.extraParticles.sets.values()]
        .reduce((sum, set) => sum + set.capacity, 0),
      lightBudget: polish._lightPads.length,
      skillCount: ids.length,
    };

    const visibleParticleMeshes = () => [...polish.extraParticles.sets.values()]
      .filter((set) => set.mesh.visible).length;
    const visibleDecalMeshes = () => [...polish.extraDecals.pools.values()]
      .filter((pool) => pool.mesh.visible).length;
    const visibleSurfaceRoots = () => {
      let count = 0;
      for (const runtime of polish.extras.values()) {
        for (const entry of runtime.surfaceRoots?.values() ?? []) {
          if (entry.root.visible) count += 1;
        }
      }
      return count;
    };

    polish.clear();
    forge.clear();
    const idleAbility = forge.cast("tide", new V(0, 0, 4), direction, 10);
    const activeDt = idleAbility.duration * 0.45;
    let idleTime = forge.elapsed + activeDt;
    forge.update(activeDt, { time: idleTime });
    polish.update(activeDt, { time: idleTime });
    const lifecycle = {
      activeParticleMeshes: visibleParticleMeshes(),
      activeDecalMeshes: visibleDecalMeshes(),
      activeSurfaceRoots: visibleSurfaceRoots(),
    };
    const drainDt = idleAbility.duration + 6;
    idleTime += drainDt;
    forge.update(drainDt, { time: idleTime });
    polish.update(drainDt, { time: idleTime });
    Object.assign(lifecycle, {
      idleParticleMeshes: visibleParticleMeshes(),
      idleDecalMeshes: visibleDecalMeshes(),
      idleSurfaceRoots: visibleSurfaceRoots(),
    });

    polish.clear();
    forge.clear();
    ids.forEach((id, i) => {
      forge.cast(id, new V((i - 2) * 2.2, 0, 4 + (i % 2) * 2), direction, 10);
    });
    await wait(280);
    const concurrent = ids.map(snapshot);
    const concurrentVisibleLights = [
      ...polish._lights,
      ...polish._lightPads,
    ].filter((light) => light.visible).length;

    const arc = forge.abilities.get("arc");
    const ageBeforeRecast = arc.age;
    forge.cast("arc", new V(7, 0, 3), direction, 10);
    const ageAtRecast = arc.age;
    await wait(100);
    const recast = {
      ageBeforeRecast,
      ageAtRecast,
      ageAfterRecast: arc.age,
      originX: arc.origin.x,
      runtimeActive: polish.extras.get("arc")._activeId === "arc",
      running: polish._running.has("arc"),
    };

    polish.clear();
    forge.clear();
    await wait(40);
    const cleared = {
      running: polish._running.size,
      poolActive: polish.pool._active,
      poolFieldVisible: polish.pool.field.visible,
      poolLight: polish.pool.light.intensity,
      lightPadsVisible: polish._lightPads.filter((light) => light.visible).length,
      particleMeshesVisible: visibleParticleMeshes(),
      decalMeshesVisible: visibleDecalMeshes(),
      surfaceRootsVisible: visibleSurfaceRoots(),
      extras: [...polish.extras.entries()].map(([id, runtime]) => ({
        id,
        active: runtime._activeId,
        light: runtime.lights.reduce((sum, item) => sum + item.intensity, 0),
        visibleLights: runtime.lights.filter((item) => item.visible).length,
      })),
    };

    return {
      solo, timeline, sharing, lifecycle, concurrent, concurrentVisibleLights, recast, cleared,
    };
  });

  const warmupProfile = TEST_WARMUP ? await page.evaluate(async () => {
    const ids = [
      ["pool", 0.12],
      ["arc", 0.22],
      ["lumen", 0.08],
      ["molten", 0.60],
      ["star", 0.76],
      ["bloom", 0.36],
      ["surge", 0.48],
      ["tide", 0.42],
      ["prison", 0.45],
    ];
    const forge = window.__dbg.forgeRaw;
    const polish = window.__dbg.forgePolish;
    const THREE = window.__THREE;
    const direction = new THREE.Vector3(0, 0, 1);

    const frameWindow = (count = 5) => new Promise((resolve) => {
      const gaps = [];
      let previous = performance.now();
      const step = (now) => {
        gaps.push(now - previous);
        previous = now;
        if (gaps.length >= count) resolve(gaps);
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });

    const run = async () => {
      const rows = [];
      for (const [id, targetU] of ids) {
        polish.clear();
        forge.clear();
        const before = window.__renderer.info.programs.length;
        const ability = forge.cast(id, new THREE.Vector3(0, 0, 4), direction, 10);
        let guard = 0;
        while (ability?.isActive && ability.u + 1e-4 < targetU && guard < 240) {
          const dt = Math.min(1 / 30, Math.max(0.001, ability.duration - ability.age));
          const time = forge.elapsed + dt;
          forge.update(dt, { time });
          polish.update(dt, { time });
          guard += 1;
        }
        const gaps = await frameWindow();
        const after = window.__renderer.info.programs.length;
        rows.push({
          id,
          before,
          after,
          added: after - before,
          maxGap: Math.max(...gaps),
        });
      }
      polish.clear();
      forge.clear();
      return rows;
    };

    return { first: await run(), second: await run() };
  }) : null;

  if (CAPTURE_SHOTS) {
    for (const [id, waitMs] of [
      ["pool", 500], ["arc", 260], ["lumen", 320], ["molten", 650], ["star", 950],
      ["bloom", 720], ["surge", 620], ["tide", 680], ["prison", 1050],
    ]) {
      await page.evaluate((skillId) => {
        const forge = window.__dbg.forgeRaw;
        const polish = window.__dbg.forgePolish;
        const V = window.__THREE.Vector3;
        polish.clear();
        forge.clear();
        forge.cast(skillId, new V(0, 0, 5), new V(0, 0, 1), 10);
      }, id);
      await page.waitForTimeout(waitMs);
      await page.screenshot({ path: resolve(SHOT_DIR, `${id}.png`) });
    }
    await page.evaluate(() => {
      window.__dbg.forgePolish.clear();
      window.__dbg.forgeRaw.clear();
    });
  }

  await page.setViewportSize({ width: 960, height: 640 });
  await page.waitForTimeout(120);

  const soloOk = report.solo.every((item) => (
    item.abilityActive && item.running && item.runtimeActive && item.light > 0
  ));
  const concurrentOk = report.concurrent.every((item) => (
    item.abilityActive && item.running && item.runtimeActive && item.light > 0
  ));
  const timelineOk = Object.values(report.timeline).every((item) => (
    item.rawU < 0.5 && item.u > 0.5 && item.eventTriggered && !item.retime
  ));
  const sharingOk = report.sharing.particles
    && report.sharing.decals
    && report.sharing.bursts
    && report.sharing.particleSets === 32
    && report.sharing.particleCapacity <= 22_000
    && report.sharing.skillCount === 9
    && report.sharing.lightBudget === 3;
  const lifecycleOk = report.lifecycle.activeParticleMeshes > 0
    && report.lifecycle.activeDecalMeshes > 0
    && report.lifecycle.activeSurfaceRoots > 0
    && report.lifecycle.idleParticleMeshes === 0
    && report.lifecycle.idleDecalMeshes === 0
    && report.lifecycle.idleSurfaceRoots === 0;
  const lightBudgetOk = report.concurrentVisibleLights === report.sharing.lightBudget;
  const recastOk = report.recast.ageBeforeRecast > 0
    && report.recast.ageAtRecast === 0
    && report.recast.ageAfterRecast > 0
    && Math.abs(report.recast.originX - 7) < 0.01
    && report.recast.runtimeActive
    && report.recast.running;
  const clearOk = report.cleared.running === 0
    && !report.cleared.poolActive
    && !report.cleared.poolFieldVisible
    && report.cleared.poolLight === 0
    && report.cleared.lightPadsVisible === report.sharing.lightBudget
    && report.cleared.particleMeshesVisible === 0
    && report.cleared.decalMeshesVisible === 0
    && report.cleared.surfaceRootsVisible === 0
    && report.cleared.extras.every((item) => (
      !item.active && item.light === 0 && item.visibleLights === 0
    ));
  const warmupProgramsOk = !warmupProfile
    || warmupProfile.first.every((item) => item.added === 0);
  const warmupFramesOk = !warmupProfile
    || warmupProfile.first.every((item, index) => {
      const second = warmupProfile.second[index];
      return item.maxGap <= Math.max(second.maxGap * 2.5, second.maxGap + 250);
    });
  const arrivalCleanOk = !arrivalLeak.leaked && arrivalLeak.samples.length > 0;
  const abortOk = Object.values(abortProbe).every(Boolean);

  console.log(JSON.stringify({
    ok: soloOk && timelineOk && sharingOk && lifecycleOk && concurrentOk && lightBudgetOk
      && recastOk && clearOk && warmupProgramsOk && warmupFramesOk
      && arrivalCleanOk && abortOk && errors.length === 0,
    warmupTested: TEST_WARMUP,
    warmupProbe,
    warmupProfile,
    warmupProgramsOk,
    warmupFramesOk,
    arrivalCleanOk,
    arrivalLeak,
    abortOk,
    abortProbe,
    shotsCaptured: CAPTURE_SHOTS,
    soloOk,
    timelineOk,
    sharingOk,
    lifecycleOk,
    concurrentOk,
    lightBudgetOk,
    recastOk,
    clearOk,
    errors,
    report,
  }, null, 2));

  if (!soloOk || !timelineOk || !sharingOk || !lifecycleOk || !concurrentOk || !lightBudgetOk
      || !recastOk || !clearOk || !warmupProgramsOk || !warmupFramesOk
      || !arrivalCleanOk || !abortOk || errors.length) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
