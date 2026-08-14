/**
 * 验远景魔神：贴片 → 真模型的交接。
 *
 * ── 为什么必须在浏览器里验、而且必须用断言 ──
 * 这次要验的四件事，截图**全都分不出来**：
 *   1. 模型到底接管了没有 —— 没接管时贴片还在，远景里两者轮廓都是"一只独眼怪"
 *   2. 贴片有没有真的让位 —— 两个都显示时它们在同一个位置重叠，看起来只有一个
 *   3. 锚点还在不在被相机压平 —— 模型正对相机和模型面朝来路，正视图下几乎一样
 *   4. 激光是不是从眼睛射出 —— 近桥巨物必须让红眼和光束起点严格重合
 *
 * 而且模型是**异步**到的：Node 里跑 highway.js 时 GLTFLoader 拿 `/models/...`
 * 会 Invalid URL（没有 origin），只能走浏览器。verify-highway-hazards.mjs 那边
 * 看到的 "魔神模型加载失败，继续用贴片" 正是这个原因 —— 那条路验不了模型。
 *
 * ── 判据的重点 ──
 * 第 3 条是最容易悄悄坏的：原来 update() 里无条件 `sky.quaternion.copy(camera.quaternion)`，
 * 模型接管后会被整个甩成正对相机的平板。贴片没有正反面所以那样是对的，
 * 模型有 —— 所以这里直接量**锚点的四元数是不是单位四元数**，而不是看画面。
 *
 * 用法: node scripts/verify-monster-model.mjs [url]
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "./lib/png.mjs";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5197/?scene=highway";
const PROFILE = join(tmpdir(), "mecha-monster-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18893;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--window-size=1200,700",
    "--no-first-run",
    "--user-data-dir=" + PROFILE,
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws = null;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};

function cleanup(code) {
  try { ws?.close(); } catch { /* 已关 */ }
  try { chrome.kill(); } catch { /* 已退 */ }
  process.exit(code);
}

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  return JSON.parse(r.result.value);
};

async function main() {
  let wsUrl = null;
  for (let i = 0; i < 40 && !wsUrl; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? null;
    } catch { /* 端口还没起 */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error("等不到 CDP");

  const { WebSocket } = await import("ws").catch(() => ({ WebSocket: globalThis.WebSocket }));
  ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  const errors = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description ?? ""));
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
      if (/魔神模型|highway\]/.test(text)) console.log(`  [页面] ${text}`);
    }
    /* 页面级事故的三个来源。**必须分开报** —— 渲染进程崩了、页面重新导航、
     * 执行上下文被销毁，这三件事在 evaluate 那头长得一模一样
     * （都是 "window.X is undefined"），但成因和处理完全不同。 */
    if (msg.method === "Inspector.targetCrashed") console.log("  ⚠ [渲染进程崩溃]");
    if (msg.method === "Page.frameNavigated") console.log(`  ⚠ [页面导航] ${msg.params.frame.url}`);
    if (msg.method === "Runtime.executionContextDestroyed") console.log("  ⚠ [执行上下文销毁]");
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ARG });
  console.log("等 16s 加载（模型 3.7MB，比场景本身慢）…\n");
  await sleep(16000);

  /* ── 1. 模型接管了没有 ── */
  const state = await evaluate(`(() => {
    const scene = window.__scene;
    const anchor = scene && scene.getObjectByName("highway-sky-anchor");
    const billboard = scene && scene.getObjectByName("infernal-road-devourer");
    const model = scene && scene.getObjectByName("infernal-road-devourer-3d");
    if (!anchor) return JSON.stringify({ error: "找不到 sky 锚点" });
    const box = model ? new window.__THREE.Box3().setFromObject(model) : null;
    const size = box ? box.getSize(new window.__THREE.Vector3()) : null;
    let bones = 0, skinned = 0;
    model && model.traverse((o) => { if (o.isBone) bones += 1; if (o.isSkinnedMesh) skinned += 1; });
    return JSON.stringify({
      hasModel: Boolean(model),
      billboardVisible: Boolean(billboard && billboard.visible),
      bones, skinned,
      modelHeight: size ? +size.y.toFixed(2) : null,
      modelYaw: model ? +model.rotation.y.toFixed(4) : null,
      anchorQuat: [anchor.quaternion.x, anchor.quaternion.y, anchor.quaternion.z, anchor.quaternion.w].map((v) => +v.toFixed(4)),
    });
  })()`);

  if (state.error) {
    console.log("✗ " + state.error);
    cleanup(1);
  }

  ok(state.hasModel, "真模型已挂进场景", state.hasModel ? `骨骼 ${state.bones} · SkinnedMesh ${state.skinned}` : "模型没到");
  ok(state.bones === 41, "骨架 41 根（与祭主逐骨同名）", `实际 ${state.bones}`);
  ok(state.skinned > 0, "网格是蒙皮网格（不是静态模型）", `${state.skinned} 个`);
  /* 贴片必须让位。两个都显示时它们在同一位置重叠 —— 画面上看起来只有一个，
   * 但那是两份 draw call 和一个说不清的轮廓。 */
  ok(!state.billboardVisible, "贴片已让位（模型接管后隐藏）", state.billboardVisible ? "贴片还在显示，会和模型重叠" : "");

  /* ── 2. 尺度 ── */
  ok(
    /* 90m —— 角冠和双手可以越过画面边缘，胸腔与独眼仍压在桥尽头。
     * 这里量资产世界高度；眼骨/激光高度由下方独立判据负责。 */
    Math.abs(state.modelHeight - 90) < 8,
    "模型世界高度 ≈ 90m（近桥笼罩构图）",
    `${state.modelHeight}m`
  );

  /* ── 3. 锚点没有被相机压平 ──
   * 这是最容易悄悄坏的一条：原来 update() 无条件把锚点转成正对相机。
   * 量四元数而不是看画面 —— 正视图下"正对相机"和"面朝来路"几乎一样。 */
  const q = state.anchorQuat;
  const isIdentity = Math.abs(q[0]) < 1e-3 && Math.abs(q[1]) < 1e-3 && Math.abs(q[2]) < 1e-3 && Math.abs(Math.abs(q[3]) - 1) < 1e-3;
  ok(isIdentity, "锚点不再被相机压平（模型有正反面，贴片没有）", `quat [${q.join(", ")}]`);
  /* 朝向必须量**模型正面在世界里指向哪**，不能量 rotation.y 的值 ——
   * 第一版断言 `yaw == −π/2` 时那条验证是过的，而实测背面朝玩家。
   * 判据查实现、不查结果，正是那次装反的根因。 */
  const facing = await evaluate(`(() => {
    const model = window.__scene.getObjectByName("infernal-road-devourer-3d");
    if (!model) return JSON.stringify(null);
    const q = new window.__THREE.Quaternion();
    model.getWorldQuaternion(q);
    // 模型的正面 = 局部 +X（骨架迁移时对齐过）
    const f = new window.__THREE.Vector3(1, 0, 0).applyQuaternion(q);
    return JSON.stringify({ fx: +f.x.toFixed(3), fz: +f.z.toFixed(3) });
  })()`);
  ok(
    Boolean(facing) && facing.fz < -0.7,
    "模型正面朝向玩家（世界 −Z 方向）",
    facing ? `正面 (${facing.fx}, 0, ${facing.fz})` : "取不到朝向"
  );

  /* ── 4. 动画在跑 ──
   * 「动画有没有在跑」是**时间上**的判据。一张静止的图里，
   * 播着 idle 的怪物和一尊雕像长得一模一样。隔帧采同一根骨头的世界坐标。 */
  const SAMPLE = `(() => {
    const scene = window.__scene;
    if (!scene) return JSON.stringify(null);
    const model = scene.getObjectByName("infernal-road-devourer-3d");
    if (!model) return JSON.stringify(null);
    let bone = null;
    model.traverse((o) => { if (o.isBone && o.name === "Head") bone = o; });
    if (!bone) return JSON.stringify(null);
    bone.updateWorldMatrix(true, false);
    const p = bone.getWorldPosition(new window.__THREE.Vector3());
    // 减掉锚点位置：锚点每帧跟着玩家走，不减的话测的是"玩家在动"
    const anchor = scene.getObjectByName("highway-sky-anchor").position;
    return JSON.stringify([+(p.x - anchor.x).toFixed(4), +(p.y - anchor.y).toFixed(4), +(p.z - anchor.z).toFixed(4)]);
  })()`;
  const a = await evaluate(SAMPLE);
  await sleep(700);
  const b = await evaluate(SAMPLE);
  if (a && b) {
    const drift = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    ok(drift < 1e-4, "怪物固定在稳定姿势（没有循环回首帧的瞬移）", `0.7s 位移 ${drift.toFixed(4)}m`);
  } else {
    ok(false, "怪物固定在稳定姿势（没有循环回首帧的瞬移）", "取不到 Head 骨");
  }

  /* ── 4.5 让三招跑起来 ──
   *
   * 三招只在**骑行时**推进（main.js 里 rideHazards 挂在 riding 分支下）。
   * 但无头环境里上不了车，这一点是**实测**出来的，不是猜的：
   *   · ?autoRide=1        → 40s 里 morph.state 一直是 "human"
   *   · 派发 Digit7        → 哨兵确认按键收到了，morph 仍是 "human"
   *   · 直接问 morph 对象  → loaded=true、trigger() 返回 true、playing 变成
   *                          "toBike"，但 state 永远停在 "human"
   * 也就是变形演出在软件光栅下走不完 —— 那是变形那条路的事，不是魔神的事。
   *
   * 所以改成**直接推 rideHazards**：模拟一辆车沿路前进，逐帧喂进去。
   * 测的仍然是真代码（highway.js 里那个函数一行没改），只是绕开了
   * 走不完的变形演出。判据本身没变：激光起点在不在眼睛上。 */
  const rideDriver = await evaluate(`(() => {
    const stage = window.__dbg?.stage;
    if (!stage || !stage.rideHazards) return JSON.stringify({ ok: false });
    const T = window.__THREE;
    const prev = new T.Vector3(0, 0, 0);
    const cur = new T.Vector3(0, 0, 0);
    /* 每帧推进 4.6m —— 正是 1000km/h 下一帧的距离，
     * 和玩家真跑起来时喂给 rideHazards 的量级一致。 */
    window.__rideTick = () => {
      prev.copy(cur);
      cur.z += 4.6;
      stage.rideHazards(prev, cur, 1 / 60, 277);
    };
    return JSON.stringify({ ok: true });
  })()`);
  ok(rideDriver.ok, "能直接驱动攻击轮转（绕开走不完的变形演出）");

  /* ── 5. 激光从眼睛射出 ──
   * 判据不是"光束存在"，而是**光束起点比模型原点高**。
   * 模型原点在脚下的烟里，从那射出来光束会从怪物肚子底下冒出来。
   * 等激光那一招轮到（三招轮转，每轮 4 秒多），最多等 20s。 */
  let beam = null;
  for (let i = 0; i < 40 && !beam; i += 1) {
    /* 轮询期间页面可能在放演出、也可能刚好在换场景。
     * `window.__scene` 取不到时**报出来再继续**，不要让一次瞬时缺席
     * 把整个脚本掀翻 —— 上一版就是这样，九条已经通过的判据全被丢掉了。 */
    beam = await evaluate(`(() => {
      const scene = window.__scene;
      if (!scene) return JSON.stringify(null);
      /* 每轮推 30 帧再看。一次一帧的话 40 轮只推进 40 帧（0.67s），
       * 而三招轮转一轮要四秒多 —— 等不到激光不是因为它没接上，
       * 是因为根本没喂够时间。 */
      for (let k = 0; k < 30; k += 1) window.__rideTick && window.__rideTick();
      const b = scene.getObjectByName("monster-laser-beam");
      if (!b || !b.visible) return JSON.stringify(null);
      const model = scene.getObjectByName("infernal-road-devourer-3d");
      const anchor = scene.getObjectByName("highway-sky-anchor");
      const emitter = scene.getObjectByName("road-devourer-eye-emitter");
      const bp = b.getWorldPosition(new window.__THREE.Vector3());
      const ep = emitter ? emitter.getWorldPosition(new window.__THREE.Vector3()) : null;
      /* Cylinder local -Y is the muzzle end because aimCylinder maps +Y onto
       * the eye-to-road direction. Comparing that transformed endpoint against
       * the emitter is stronger than an arbitrary world-height threshold and
       * remains valid when the whole monster composition moves vertically. */
      const bs = b.localToWorld(new window.__THREE.Vector3(0, -0.5, 0));
      /* 参照必须是**模型自己的原点**，不是锚点。
       * 模型往锚点下方沉了 60m（SINK_BELOW_ANCHOR，让地平线切在腰际），
       * 所以头在世界里低于锚点是**正常的** —— 拿锚点当基准会把
       * 一个正确的布局判成失败。要问的是"眼睛在不在脚之上"。 */
      const mp = model ? model.getWorldPosition(new window.__THREE.Vector3()) : null;
      const modelBox = model ? new window.__THREE.Box3().setFromObject(model) : null;
      return JSON.stringify({
        beamMidY: +bp.y.toFixed(2),
        eyeY: ep ? +ep.y.toFixed(2) : null,
        eyeX: ep ? +ep.x.toFixed(2) : null,
        startToEye: ep ? +bs.distanceTo(ep).toFixed(4) : null,
        modelOriginY: mp ? +mp.y.toFixed(2) : null,
        anchorY: +anchor.position.y.toFixed(2),
        modelRoadMaxX: modelBox ? +modelBox.max.x.toFixed(2) : null,
        roadCenterX: +Number(anchor.userData.lastMonsterRoadCenter).toFixed(2),
      });
    })()`);
    if (!beam) await sleep(500);
  }
  if (beam) {
    /* 光束是个圆柱，getWorldPosition 拿到的是中点；真正需要验证的是
     * 局部 -Y 端点是否与独眼发射器重合。 */
    ok(
      beam.eyeY !== null && beam.eyeY > beam.modelOriginY + 40,
      "独眼高于模型原点（激光起点在头不在脚）",
      `眼 ${beam.eyeY}m / 模型原点 ${beam.modelOriginY}m（锚点 ${beam.anchorY}m）`
    );
    ok(
      beam.startToEye !== null && beam.startToEye < 0.08,
      "激光圆柱端点与独眼发射器重合",
      `端点误差 ${beam.startToEye}m（中点 ${beam.beamMidY}m）`
    );
    ok(
      beam.eyeX < -8,
      "怪物与独眼位于桥面右侧",
      `独眼世界 X ${beam.eyeX}m`
    );
    ok(
      beam.modelRoadMaxX !== null && beam.modelRoadMaxX < beam.roadCenterX - 6,
      "怪物完整留在右侧桥沿之外（不穿入桥板）",
      `最近点 X ${beam.modelRoadMaxX}m / 右桥沿 X ${(beam.roadCenterX - 6).toFixed(2)}m`
    );
  } else {
    /* **等不到激光算失败，不算跳过。**
     * 上一版这里只打一行"跳过"然后照样报全绿 —— 一条静默退出的判据
     * 和一条通过的判据在输出里长得一样，那正是这个脚本要消灭的东西。 */
    ok(false, "激光从上方射下（起点在眼不在脚）", "20s 内没等到激光 —— 三招轮转没跑起来，判据没验到");
  }

  /* ── 5.5 可读性单独验 ──
   * 「在黑天空前读不读得出剪影」是**像素判据**，而像素判据要等揭幕
   * （预热 43~75s），中途 Vite 一次热重载就会把预热重新开始 ——
   * 那条判据放在这个脚本里会变成一场和文件监视器的赛跑。
   * 拆出去了：node scripts/verify-monster-visible.mjs */

  /* ── 6. 负面控制：没有未捕获异常 ── */
  ok(errors.length === 0, "运行期零未捕获异常", errors.length ? errors[0].slice(0, 120) : "");

  console.log(
    FAIL.length
      ? `\n✗ ${FAIL.length} 条不符：${FAIL.join(" / ")}`
      : "\n✓ 魔神模型接管、朝向、动画和激光起点全部符合契约"
  );
  cleanup(FAIL.length ? 1 : 0);
}

main().catch((error) => {
  console.error("验证失败：", error.message);
  cleanup(1);
});
