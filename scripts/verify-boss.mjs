/**
 * 实机验证：Boss 站没站起来、骨头动没动、朝向对不对、体量够不够。
 *
 * ── 为什么必须有这个脚本 ──
 * 和 verify-enemy-motion.mjs 同样的理由：截图证明不了「动没动」。
 * 但 Boss 多两个只能实测的判据：
 *
 *  1. **体量**。HEIGHT = 3.6 是常量，但真正决定画面的是「缩放后的世界包围盒」。
 *     loadBoss 按实测包围盒缩放，如果资产重生过、包围盒变了，缩放会静默算出
 *     别的值 —— 常量还写着 3.6，Boss 却只有 2 米。所以要量**实际**高度。
 *
 *  2. **朝向**。Boss 和敌人是两次独立的自动绑定，forward 轴没有理由一致
 *     （敌人实测 −93.2/−99.4/−99.2，Boss −90.5，四个都不同）。
 *     判据用解剖学基准（脚趾必在脚前方）算实际面朝角，和「指向玩家」比 ——
 *     那才是 boss.js 里真正在做的事（chase/windup 都朝玩家阻尼转向）。
 *
 * 用法:
 *   npm run dev
 *   node scripts/verify-boss.mjs [url] [等待秒数]
 *
 * 默认直接进 altar（唯一的 grand 房），否则要打穿 5 层才见得到 Boss。
 *
 * A/B 用法（确认判据真能抓到 bug）：把 boss.js 的 yawOffset 临时改成 0，
 * 朝向应当报错（偏差 ~90°）；改回来应当过。
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const URL_ARG = process.argv[2] || "http://127.0.0.1:5173/?scene=altar";
const WAIT_MS = Number(process.argv[3] || 18) * 1000;

const PROFILE = join(tmpdir(), "mecha-verify-boss-profile");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 18881;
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
    "--user-data-dir=" + PROFILE,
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

/* 采样表达式。Boss 挂在 scene 根上、名字是 "boss"（不在 enemies 容器里，
   它的生命周期归 main.js 管）。

   探针取 R_Hand（远端骨骼，最能反映动作）+ 实际世界包围盒 + 解剖学面朝角。 */
const PROBE = `(() => {
  const root = window.__scene;
  if (!root) return JSON.stringify({ error: "window.__scene 没挂上" });
  const boss = root.getObjectByName("boss");
  if (!boss) return JSON.stringify({ error: "场景里没有 boss —— 它可能还在加载，或这一间不是 grand 房" });
  const V = window.__THREE.Vector3;
  const Box = window.__THREE.Box3;

  /* 采样**多根**远端骨骼，判据取其中位移最大的一根。
     第一版只取 R_Hand，于是 garden(石胎) 稳定误报「静止，动画没在播」——
     它播的僵直 walk 里手臂几乎不摆，采样点又恰好落在停顿处，
     读数就是 0.0000。但专门写探针逐骨量过：同一时刻 R_Foot 走了 0.277、
     Head 0.086、R_Hand 其实也有 0.120 —— 全身都在动，是**判据只看一根骨**
     而那根骨恰好不动。
     取最大值之后，「动画在不在播」这个问题才被真正回答：
     只要有任何一根远端骨在动，mixer 就在跑。 */
  const TRACK = ["R_Hand", "L_Hand", "R_Foot", "L_Foot", "Head", "R_Upperarm"];
  const tracked = {};
  let foot = null, toe = null, bones = 0, skinned = 0;
  boss.traverse((o) => {
    if (o.isBone) {
      bones++;
      if (TRACK.includes(o.name) && !tracked[o.name]) tracked[o.name] = o;
      if (o.name === "L_Foot") foot = o;
      if (o.name === "L_ToeBase") toe = o;
    }
    if (o.isSkinnedMesh) skinned++;
  });

  const points = {};
  for (const [name, bone] of Object.entries(tracked)) {
    const w = bone.getWorldPosition(new V());
    points[name] = [w.x, w.y, w.z];
  }
  const hand = tracked.R_Hand ?? null;
  const p = hand ? hand.getWorldPosition(new V()) : null;

  /* 体量要量**两个**盒子，不能只量一个：
       bodySize —— 只含蒙皮网格（SkinnedMesh），检验 loadBoss 的缩放算对没有
       fullSize —— 含外挂件，那才是玩家看到的剪影体量
     混成一个量会出错：重塑之后背碑合法地把总高撑到 4.13m，
     拿它跟 HEIGHT=3.6 比就会误报「缩放没生效」——
     判据本身过时了，而不是代码坏了。 */
  const full = new Box().setFromObject(boss);
  const size = full.getSize(new V());

  const bodyBox = new Box();
  boss.traverse((o) => { if (o.isSkinnedMesh) bodyBox.expandByObject(o); });
  const bodySize = bodyBox.isEmpty() ? null : bodyBox.getSize(new V());

  /* 实际面朝方向（世界系，水平分量）。
     **用髋部左右向，不用脚趾。** 脚趾在 rest 姿态下确实指向正前，
     但运行时 Boss 在播 walk —— 跨步中脚趾摆动 ±60°，拿它当朝向基准
     等于把噪声当信号（04-重定向.md 记过这个坑，第一版用脚趾量出的
     clip 朝向 15~40° 全是噪声）。
     髋部左右向（L_Thigh → R_Thigh）在行走中稳定得多：
     forward = up × right，水平面上就是把 right 转 −90°。 */
  let facing = null;
  let lt = null, rt = null;
  boss.traverse((o) => {
    if (!o.isBone) return;
    if (o.name === "L_Thigh") lt = o;
    if (o.name === "R_Thigh") rt = o;
  });
  if (lt && rt) {
    const a = lt.getWorldPosition(new V());
    const b = rt.getWorldPosition(new V());
    const rx = b.x - a.x, rz = b.z - a.z;
    // right 绕 +Y 转 −90° 得 forward：(rx,rz) → (rz,−rx)
    facing = Math.atan2(rz, -rx);
  }

  /* 重塑判据：骨架指纹必须没被动过。
     「不影响骨骼的重塑」的定义就是这个 —— 骨骼名、层级、rest 平移
     全部不变，只有 scale 和挂上去的子 Mesh 变了。
     指纹变了就意味着重定向出来的 clip 会对不上，动作全废。 */
  let plates = 0, scaled = 0, boneNames = [];
  boss.traverse((o) => {
    if (o.isBone) {
      boneNames.push(o.name);
      const s = o.scale;
      if (Math.abs(s.x - 1) > 1e-4 || Math.abs(s.y - 1) > 1e-4 || Math.abs(s.z - 1) > 1e-4) scaled++;
      // 挂在骨骼下的非骨骼 Mesh 就是外挂件
      for (const c of o.children) if (c.isMesh && !c.isBone) plates++;
    }
  });

  const player = root.getObjectByName("mecha-root");
  return JSON.stringify({
    bones, skinned, plates, scaled,
    boneList: boneNames.join(","),
    probe: hand ? hand.name : null,
    pos: p ? [p.x, p.y, p.z] : null,
    points,
    worldSize: [size.x, size.y, size.z],
    bodySize: bodySize ? [bodySize.x, bodySize.y, bodySize.z] : null,
    at: [boss.position.x, boss.position.y, boss.position.z],
    targetHeight: boss.userData.targetHeight ?? null,
    bossName: boss.userData.bossName ?? null,
    state: boss.userData.state ?? null,
    motion: boss.userData.motion ?? null,
    hpRatio: boss.userData.hpRatio ?? null,
    facing,
    /* 判据自检：Boss 自己认为的朝向（rotation.y 扣掉 yawOffset）。
       解剖学量出来的 facing 应当和它一致 —— 不一致说明**判据**错了，
       而不是 Boss 错了。没有这一条就会像上一版那样，
       拿摆动中的脚趾量出 161° 偏差，然后跑去"修"一个没坏的 yawOffset。 */
    selfYaw: boss.rotation.y - (window.__dbg?.bossYawOffset ?? 0),
    rotY: boss.rotation.y,
    player: player ? [player.position.x, player.position.z] : null,
  });
})()`;

try {
  const wsUrl = await findPage();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");

  console.log(`导航到 ${URL_ARG}，等 ${WAIT_MS / 1000}s 让 Boss 加载并入场…`);
  await send("Page.navigate", { url: URL_ARG });
  await sleep(WAIT_MS);

  const sample = async () => {
    const r = await send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
    return JSON.parse(r.result.value);
  };

  const a = await sample();
  if (a.error) {
    console.log("✗ " + a.error);
    cleanup(1);
  }

  await sleep(900);
  const b = await sample();

  const deg = (r) => ((r * 180) / Math.PI);
  let fail = 0;

  console.log("");
  console.log(`骨骼 ${a.bones} 根 · 蒙皮网格 ${a.skinned} 个`);

  /* ── 判据 1：骨架完整 ──
     41 根是这条管线上所有 Tripo biped 绑定的产物（角色、三敌人、Boss 全一致）。 */
  if (a.bones === 41) {
    console.log(`  ✓ 骨架完整（41 根，与角色/敌人同构 → retarget MAP 可直接复用）`);
  } else {
    console.log(`  ✗ 骨骼 ${a.bones} 根，期望 41 —— 绑定产物不对`);
    fail += 1;
  }

  /* ── 判据 1b：重塑没破坏骨架 ──
     这是「不影响骨骼的重塑」的硬闸门。骨骼数不变 + 骨骼名序列不变
     = 骨架指纹恒定 = 重定向的 clip 仍然对得上。
     缩放和挂件的数量单独报，确认重塑真的生效了（不是没跑）。 */
  /* 比的是**骨骼名集合**，不是顺序。
     第一版比 boneList 的开头前缀，于是七个用 Blender 迁移骨架的 Boss
     全部误报「重塑破坏了骨架」—— 它们的骨骼一根不多一根不少、
     父子关系和 rest 平移逐骨相同，只是 glTF `joints` 数组的**排列顺序**
     和 Tripo 出的不一样（Blender 按自己的遍历序导出）。
     而 glTF 的蒙皮是按**节点索引**绑定的，顺序根本不参与语义。
     判据说谎比没有判据更糟：它会让人去"修"一个没坏的东西。 */
  const EXPECT_BONES = [
    "Root", "Hip", "Pelvis", "L_Thigh", "L_Calf", "L_Foot", "L_ToeBase",
    "Waist", "Spine01", "Spine02", "Head", "L_Clavicle", "L_Upperarm", "L_Hand",
    "R_Thigh", "R_Calf", "R_Foot", "R_ToeBase", "R_Clavicle", "R_Upperarm", "R_Hand",
  ];
  const have = new Set(a.boneList.split(","));
  const missing = EXPECT_BONES.filter((b) => !have.has(b));
  if (missing.length === 0) {
    console.log(`  ✓ 关键骨骼齐全（${have.size} 根，含全部四肢与脊椎）`);
  } else {
    console.log(`  ✗ 缺少关键骨骼: ${missing.join(", ")} —— 重定向的 clip 会对不上`);
    fail += 1;
  }
  /* 重塑判据只看**骨骼缩放**。
     外挂件已停用（见 boss.js 文件头：程序化盒子在实拍里读成方块穿模），
     所以 plates 期望是 0；把它留在判据里只报数，不参与通过与否 ——
     将来挂真实建模的配件时这个数会自然变正，那时再收紧。 */
  if (a.scaled > 0) {
    console.log(`  ✓ 重塑生效：${a.scaled} 根骨骼被非等比缩放（外挂件 ${a.plates} 个，已停用）`);
  } else {
    console.log(`  ✗ 重塑没生效：一根缩放骨骼都没有`);
    fail += 1;
  }
  if (a.plates > 0) {
    console.log(`  ⚠ 检测到 ${a.plates} 个挂在骨骼下的 Mesh —— 外挂件本该已停用，确认是不是又挂回去了`);
  }

  /* ── 判据 2：骨头在动 ──
     隔 0.9 秒采样 R_Hand 世界坐标。静止 = mixer 没跑或没播 clip，
     表现就是「一尊会平移的雕像」。 */
  /* 取**所有**被跟踪骨骼里位移最大的那根。见探针里 TRACK 的注释：
     只看一根骨会因为「那根骨恰好在停顿处」而误报静止。 */
  let moved = NaN;
  let movedBone = "—";
  if (a.points && b.points) {
    moved = 0;
    for (const name of Object.keys(a.points)) {
      const p1 = a.points[name];
      const p2 = b.points[name];
      if (!p1 || !p2) continue;
      const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
      if (d > moved) { moved = d; movedBone = name; }
    }
  }
  console.log("");
  console.log(`动作  clip=${a.motion} → ${b.motion}   state=${a.state} → ${b.state}`);
  if (moved > 0.002) {
    console.log(`  ✓ 最大骨骼位移 ${moved.toFixed(4)}（${movedBone}）—— 骨头在动`);
  } else if (a.state === "spawn" && b.state === "spawn") {
    /* ── spawn 段不判「在动」 ──
       入场演出（T_SPAWN 1.6s）设计上就是站定不动的，拿它当「动画没在播」
       的证据是**判据看错了时机**，不是 Boss 坏了。
       实测同一份代码采样到 chase/walk 时位移 0.29~0.39，一路通过；
       只有恰好落进 spawn 窗口才报错 —— 那种会随采样时刻变结论的判据
       比没有判据更危险，它会让人去修一个没坏的东西。
       这里降级为提示，并告诉使用者该怎么拿到有效读数。 */
    console.log(`  ⚠ 位移 ${moved.toFixed(4)}，但此刻是入场演出（spawn 段本就静止）`);
    console.log(`     判据未生效 —— 加大等待秒数让它进 chase 再跑`);
  } else {
    console.log(`  ✗ 所有跟踪骨骼位移都 < 0.002（最大 ${Number.isNaN(moved) ? "—" : moved.toFixed(4)}）—— 静止，动画没在播`);
    fail += 1;
  }

  /* ── 判据 3：体量 ──
     量**实际**世界包围盒，不信 HEIGHT 常量。玩家 1.8m，Boss 该是它的两倍。
     容差给 ±12%：蒙皮姿态（idle 屈膝、手臂摆动）会让包围盒随帧波动。 */
  /* 目标高度从 Boss 自己的图鉴条目读，**不写死**。
     八个 Boss 的 height 是 3.3~4.1 各不相同，硬写 3.6 会把
     arena(3.4)、belfry(3.3) 误判成「缩放没生效」。 */
  const TARGET_H = a.targetHeight ?? 3.6;
  const full = a.worldSize[1];
  const body = a.bodySize?.[1] ?? null;
  console.log("");
  console.log(`体量  含挂件 X ${a.worldSize[0].toFixed(2)} / Y ${full.toFixed(2)} / Z ${a.worldSize[2].toFixed(2)}` +
    (a.bodySize ? `    裸身 Y ${body.toFixed(2)}` : ""));

  /* 判据 3a：**裸身**高度对上 HEIGHT 常量。量的是 SkinnedMesh 的盒子 ——
     外挂件不参与，所以加多少挂件都不会让这条失效。
     容差 ±12%：蒙皮姿态（屈膝、摆臂）会让包围盒随帧波动。 */
  if (body != null) {
    const r = body / TARGET_H;
    if (r > 0.88 && r < 1.12) {
      console.log(`  ✓ 裸身高 ${body.toFixed(2)}m ≈ HEIGHT ${TARGET_H}m —— loadBoss 的缩放算对了`);
    } else {
      console.log(`  ✗ 裸身高 ${body.toFixed(2)}m ≠ HEIGHT ${TARGET_H}m —— 缩放没生效或资产包围盒变了`);
      fail += 1;
    }
  }

  /* 判据 3b：**剪影**体量。这才是玩家实际看到的大小。
     外挂件（背碑、肩石板）会合法地把它撑高，所以只要求「显著大于玩家」，
     不跟 HEIGHT 比 —— 拿总高跟 HEIGHT 比正是上一版误报的原因。 */
  /* 门槛 1.8 倍而不是 1.9：八个 Boss 里最矮的 belfry 目标高 3.3m，
     3.3/1.8 = 1.83 —— 拿 1.9 当门槛会把一个**按设计就该这么高**的 Boss
     判成不合格。判据要跟着图鉴走，不是反过来逼图鉴迁就判据。 */
  const times = full / 1.8;
  if (times >= 1.8) {
    console.log(`  ✓ 剪影总高 ${full.toFixed(2)}m = 玩家(1.8m)的 ${times.toFixed(2)} 倍` +
      (body != null ? `（外挂件贡献 ${(full - body).toFixed(2)}m）` : ""));
  } else {
    console.log(`  ✗ 剪影总高 ${full.toFixed(2)}m 只有玩家的 ${times.toFixed(2)} 倍 —— 压迫感不够`);
    fail += 1;
  }
  // 宽高比：巨物感来自比例失衡，细高个子读不出体量
  const aspect = a.worldSize[0] / full;
  console.log(`      宽高比 ${aspect.toFixed(2)}${aspect > 0.55 ? "（宽厚，读得出体量）" : "（偏瘦高）"}`);

  /* ── 判据 4：朝向 ──
     boss.js 每帧朝玩家阻尼转向，所以不变量是「面朝 ≈ 指向玩家」。
     **不能**用「面朝 ≈ 行进方向」—— Boss 在 windup/strike/recover 段是站着
     不动的，那时行进方向没有定义。 */
  console.log("");
  /* ⚠️ spawn 段**按设计不转向**（T_SPAWN 1.6s 的入场演出），
     在那一段量朝向必然读到出生朝向而不是追击朝向。
     上一版没排除它，于是把「入场演出还没结束」误报成「forward 轴认错」——
     判据说谎比没有判据更糟，因为它会让你去修一个没坏的东西。
     用第二次采样（隔了 0.9s，且要求已进 chase）来判。 */
  const s = b.state === "spawn" ? null : b;   // 用第二次采样，且必须已出 spawn
  if (!s) {
    console.log(`朝向  ⚠ 还在入场演出（state=${b.state}），按设计此时不转向 —— 等久一点再跑`);
  } else if (s.facing != null && s.player && s.at) {
    // at 是 [x,y,z]，player 是 [x,z] —— 索引不对称，各取各的
    const toPlayer = Math.atan2(s.player[0] - s.at[0], s.player[1] - s.at[2]);
    let d = deg(s.facing) - deg(toPlayer);
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    const off = Math.abs(d);
    console.log(`朝向  面朝 ${deg(s.facing).toFixed(0)}°  指向玩家 ${deg(toPlayer).toFixed(0)}°  偏差 ${off.toFixed(0)}°`);
    // 判据自检：解剖学量出的面朝，应当和 Boss 自认的 yaw 一致
    if (s.selfYaw != null) {
      let sd = deg(s.facing) - deg(s.selfYaw);
      while (sd > 180) sd -= 360;
      while (sd < -180) sd += 360;
      console.log(`      自检：Boss 自认 yaw ${deg(s.selfYaw).toFixed(0)}°，与解剖学量值差 ${Math.abs(sd).toFixed(0)}°` +
        `${Math.abs(sd) < 20 ? "（判据可信）" : "  ⚠ 判据本身可能有问题，先查判据再查代码"}`);
    }
    /* 容差 35°：Boss 转向有速度上限（dt*2.2），玩家在动时它会一直落后一点，
       那是设计而不是 bug。真出错时偏差是 90° 量级（forward 轴认错）或
       180° 量级（出生朝向写反，实测踩过），和 35° 差得很开，不会混淆。 */
    if (off < 35) {
      console.log(`  ✓ 面朝玩家（yawOffset 正确）`);
    } else {
      console.log(`  ✗ 偏差 ${off.toFixed(0)}° —— ${off > 140 ? "出生朝向或前向符号反了" : "forward 轴认错了"}`);
      fail += 1;
    }
  } else {
    console.log("朝向  ⚠ 缺 L_Thigh/R_Thigh 或玩家位置，跳过");
  }

  console.log("");
  console.log(fail === 0 ? "✅ 全部通过" : `❌ ${fail} 项不通过`);
  cleanup(fail === 0 ? 0 : 1);
} catch (error) {
  console.error("验证失败：", error.message);
  cleanup(1);
}
