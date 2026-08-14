/**
 * 实机验证：巨锤真的握在 Boss 手里，而不是浮在旁边。
 *
 * ── 为什么不能靠看截图 ──
 * 同一个 Boss 的朝向我用肉眼判错过两次（面甲 + 对称装甲 + npr 三色量化，
 * 正背面几乎一样）。锤子更糟：它挥动时穿过屏幕，任何一帧的"看起来还行"
 * 都可能是巧合。而"握在手里"恰恰是**可以量的**：
 *
 * ── 判据 ──
 * 把手的世界坐标投影到柄的轴线（柄尾 → 锤头），得到参数 t：
 * 0 = 柄尾，1 = 锤头。锤头在**左手**外侧，所以左手 t 大、右手 t 小。要求三条：
 *   1. **左手** t ∈ [0.10, 1.05]。左手是自由变量（右手是锚点，见下），
 *      它更靠近锤头；滑到锤头附近可以接受，但不能掉到柄尾那一侧去。
 *   2. **锤头不入地** head.y > 0.05。整个位姿算错时两个 t 都可能正常，
 *      只有这条能抓到 —— 它是唯一不依赖柄自身坐标系的判据。
 *   3. **锤长在身高的 [0.4, 1.3] 倍之间**。一把 6.5m 的锤（比 Boss 还高）
 *      两个 t 都是正常值，得单独卡。这一条真的抓到过 bug。
 *
 * ── ⚠️ 这套判据抓不到"锤子装反了" ──
 * 血的教训：锤头装在错误的一端时，上面三条**全部通过** ——
 * 因为它们量的都是"手和柄的相对关系"，而柄反过来之后这个关系依然成立
 * （只是 t 的大小对调）。用户看到的是"用手柄那一段砸地"，判据一无所知。
 * 管这件事的是 **scripts/probe-slam-offline.mjs**：下砸的终点是把锤头
 * 砸进地面，所以冲击帧最低的那一端就是锤头。改了挂载逻辑要**两个都跑**。
 *
 * ── ⚠️ 两个假判据，别加回来 ──
 * 都是"拿被测对象自己的定义去测它自己"，恒真：
 *
 *   a) **手到轴线的垂距** —— 恒等于 0.000。柄轴就是两手连线定义的，
 *      手当然落在自己定义的那条线上。
 *   b) **右手的 t** —— 恒等于 1 − GRIP_ANCHOR（0.38）。bossweapon.js 就是
 *      按"右手落在从柄尾数 38% 处"反推柄尾位置的。
 *
 * 一个永远通过的判据比没有判据更坏：它让人以为验过了。
 * 右手 t 仍然打印出来，但当**自检**用 —— 它必须恒等于 0.38，
 * 偏了说明挂载逻辑本身被改坏了。
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-boss-weapon.mjs [url] [等待秒数]
 *   node scripts/verify-boss-weapon.mjs --all [等待秒数]   # 八个场景挨个跑
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ALL = process.argv.includes("--all");
const args = process.argv.slice(2).filter((a) => a !== "--all");
/* 本项目的 5192 开发服务当前绑定 localhost/::1；写死 127.0.0.1 会直接
   导航到 chrome-error://chromewebdata/，随后被误报成“场景没加载”。 */
const BASE = "http://localhost:5192";
const URL_ARG = args[0]?.startsWith("http") ? args[0] : `${BASE}/?scene=altar`;
const WAIT_MS = Number(args.find((a) => !a.startsWith("http")) ?? 95) * 1000;

/* arena / garden 的 Boss 已按用户要求从运行时图鉴移除。武器资产仍保留，
   但 --all 只应验证实际会生成 Boss 的场景，不能把“按设计没有 Boss”报成失败。 */
const SCENES = ["altar", "belfry", "torii", "bridge", "snowfield", "bones"];

const PROFILE = join(tmpdir(), "mecha-verify-bossweapon");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18893;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--enable-unsafe-swiftshader",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1600,900",
    "--no-first-run",
    `--user-data-dir=${PROFILE}`,
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws = null;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}

async function findPage() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error("等不到 CDP 端口");
}

function cleanup(code) {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(code);
}

const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const boss = root.getObjectByName("boss");
  if (!boss) return JSON.stringify({ error: "场景里没有 boss（还在加载？）" });
  const V = window.__THREE.Vector3;
  const Box = window.__THREE.Box3;

  const weapon = boss.getObjectByName("boss-weapon");
  if (!weapon) return JSON.stringify({ error: "Boss 身上没有武器节点", bossName: boss.userData.bossName });

  let lh = null, rh = null;
  boss.traverse((o) => {
    if (!o.isBone) return;
    if (o.name === "L_Hand") lh = o;
    if (o.name === "R_Hand") rh = o;
  });
  if (!lh || !rh) return JSON.stringify({ error: "找不到手骨" });

  boss.updateWorldMatrix(true, true);

  /* 柄的轴线：武器摆正过（柄尾在原点、锤头指向局部 +X），
     所以柄尾 = weapon 原点，锤头 = 局部 (rawLength, 0, 0) 变换到世界。
     rawLength 拿不到就用世界包围盒的最长边兜底。 */
  const tail = weapon.getWorldPosition(new V());
  /* 柄长直接读运行时算好的值。
     **不要用世界包围盒的最长边** —— 锤子斜着挂的时候，AABB 是沿世界轴
     量的，比真实柄长大一截（实测偏大 5~13%）。那会让右手的 t 看起来
     在 0.54~0.61 之间飘，而它本该恒等于 GRIP_ANCHOR=0.62，
     于是自检天天报"锚点跑偏"——**判据自己不准，却去指控被测对象**。 */
  const wlen = weapon.userData.hammerLength ?? (() => {
    const s = new Box().setFromObject(weapon).getSize(new V());
    return Math.max(s.x, s.y, s.z);
  })();
  // 局部 +X 的世界方向
  const axis = new V(1, 0, 0).applyQuaternion(weapon.getWorldQuaternion(new window.__THREE.Quaternion())).normalize();
  const head = tail.clone().addScaledVector(axis, wlen);

  /* 只算 t（手落在柄的哪一段）。
     **不要加"手到轴线的垂距"** —— 柄轴就是两手连线定义的，垂距恒为 0，
     那是恒等式不是判据（见文件头）。 */
  const measure = (bone) => {
    const p = bone.getWorldPosition(new V());
    const t = p.clone().sub(tail).dot(axis) / Math.max(1e-6, wlen);
    return { t, pos: [p.x, p.y, p.z] };
  };

  return JSON.stringify({
    bossName: boss.userData.bossName ?? null,
    state: boss.userData.state ?? null,
    motion: boss.userData.motion ?? null,
    weaponLength: wlen,
    tail: [tail.x, tail.y, tail.z],
    head: [head.x, head.y, head.z],
    L: measure(lh),
    R: measure(rh),
    /* 锤头必须在地面之上 —— 沉到地里说明整个位姿算错了，
       而这一条是 t 查不出来的（它只管手和柄的相对关系）。 */
    headY: head.y,
    tailY: tail.y,
    // 锤长要和身高比，不能只看绝对值（八个 Boss 身高 3.3~4.1 各不同）
    bossHeight: boss.userData.targetHeight ?? null,
  });
})()`;

async function probeOnce(url, label) {
  await send("Page.navigate", { url });
  await sleep(WAIT_MS);
  const res = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
  let data;
  /* 探针里抛异常时 CDP 把它放在 exceptionDetails，而 result.value 是
     undefined —— 不看这个字段的话，下游会拿到 {} 然后在 data.L.perp 上
     报「Cannot read properties of undefined」，把「探针崩了」伪装成
     「数据形状不对」，很难查。 */
  /* CDP 的返回是 { result: { type, value }, exceptionDetails? } ——
     **不是** res.result.result.value，那一层是别的 CDP 方法的形状。 */
  if (res.exceptionDetails) {
    const e = res.exceptionDetails;
    data = { error: `探针抛异常：${e.exception?.description ?? e.text}` };
  } else {
    try {
      data = JSON.parse(res.result?.value ?? "{}");
    } catch {
      data = { error: `探针返回不是 JSON：${String(res.result?.value).slice(0, 120)}` };
    }
  }
  if (!data.error && (!data.L || !data.R)) {
    data = { error: `探针返回缺 L/R：${JSON.stringify(data).slice(0, 200)}` };
  }

  if (data.error) {
    console.log(`${label.padEnd(11)} ❌ ${data.error}`);
    return false;
  }

  /* 阈值见文件头。左手是唯一的自由变量；右手 t 恒为 0.38（自检用）。
     锤头翻到左手外侧之后，右手成了靠柄尾的那只 —— 它钉在从柄尾数
     1 − GRIP_ANCHOR = 0.38 处，左手在 0.62 附近、更靠近锤头。 */
  const okL = data.L.t >= 0.1 && data.L.t <= 1.05;
  const okGround = data.headY > 0.05;
  const ratio = data.bossHeight ? data.weaponLength / data.bossHeight : null;
  const okSize = ratio === null || (ratio >= 0.4 && ratio <= 1.3);
  // 自检：右手锚点没跑偏（不计入通过与否，跑偏了说明挂载逻辑改坏了）
  const anchorOk = Math.abs(data.R.t - 0.38) < 0.02;
  const ok = okL && okGround && okSize;

  console.log(
    `${label.padEnd(11)} ${(data.bossName ?? "?").padEnd(6)} ${(data.motion ?? "-").padEnd(11)}` +
      ` 锤长 ${data.weaponLength.toFixed(2)}m` +
      `${ratio === null ? "" : `(${ratio.toFixed(2)}×身高)`}${okSize ? " " : "✗"}` +
      `  左手 t=${data.L.t.toFixed(2)}${okL ? "  " : " ✗"}` +
      `  右手 t=${data.R.t.toFixed(2)}${anchorOk ? "" : " ⚠锚点跑偏"}` +
      `  锤头 y=${data.headY.toFixed(2)}${okGround ? "" : " ✗入地"}` +
      `  ${ok ? "✅" : "❌"}`
  );
  return ok;
}

(async () => {
  const wsUrl = await findPage();
  // node 自带 WebSocket（v22+），不要 import "ws" —— 那个包没装
  ws = new WebSocket(wsUrl);
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  });
  /* ⚠️ 连接断了必须**吵**。
     不加这个监听时，chrome 挂掉 → ws 静默关闭 → 所有 pending 永远不 resolve
     → node 的事件循环空了就直接退出，**exit code 0、什么都不打印**。
     表现是「跑了两个场景就结束了，而且报成功」—— 一个静默的假通过。
     软件光栅下连开八个场景，chrome 确实会被拖死，所以这条是必需的。 */
  const die = (why) => {
    for (const { rej } of pending.values()) rej(new Error(why));
    pending.clear();
    console.error(`\n❌ ${why} —— 结果不完整，不要当成通过`);
    cleanup(3);
  };
  ws.addEventListener("close", () => die("CDP 连接断开（chrome 多半崩了）"));
  ws.addEventListener("error", () => die("CDP 连接出错"));
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  await send("Page.enable");
  await send("Runtime.enable");

  console.log(`阈值：左手 t ∈ [0.10, 1.05] · 锤头不入地 · 锤长 0.4~1.3× 身高（右手 t 恒 0.38，锚点自检）\n`);
  console.log("场景        Boss   动作        锤长      左手               右手               锤头");

  let bad = 0;
  const targets = ALL ? SCENES.map((s) => [`${BASE}/?scene=${s}`, s]) : [[URL_ARG, new URL(URL_ARG).searchParams.get("scene") ?? "altar"]];
  for (const [url, label] of targets) {
    const ok = await probeOnce(url, label);
    if (!ok) bad += 1;
  }

  console.log("");
  console.log(
    `跑了 ${targets.length} 个场景，${targets.length - bad} 通过` +
      (bad ? ` · ❌ ${bad} 个没握住` : " · ✅ 全部握在手里")
  );
  cleanup(bad === 0 ? 0 : 1);
})().catch((error) => {
  console.error("验证失败：", error.message);
  cleanup(2);
});
