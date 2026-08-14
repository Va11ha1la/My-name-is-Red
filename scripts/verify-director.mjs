/**
 * 校验 Boss 战分镜导演（src/director.js）。
 *
 * ── 为什么纯计算能测大半 ──
 * Director 只在 `update(realDt, camera)` 里碰 three.js 的相机，其余全是
 * 状态机和算术。而**演出是时间上的量** —— 一张静止的图里「慢镜头正在放」
 * 和「游戏卡住了」长得一模一样（README 里为这条浪费过一轮）。
 * 所以判据只能是隔帧采样，那正好可以在 node 里跑。
 *
 * 量七组：
 *   1. 窗口开关与倒计时
 *   2. 判定分档：贴着命中按 = perfect，早按 = good，不按 = miss
 *   3. 一发只能判一次（连按不能刷演出）
 *   4. dodged 跨演出存活 —— good 档演出短，挥出发生在演出之后，
 *      拿 playing 当"躲开了"会让玩家看到自己躲开又被打中
 *   5. 时间倍率：慢放 → 尾段回速 → 复位，且窗口期只有极轻减速
 *   6. 预警曲线单调增、后段陡
 *   7. reset 清干净（换关不残留 0.82 倍速）
 *
 * 用法: node scripts/verify-director.mjs
 */

import * as THREE from "three";
import { Director, GRADE, WINDOW_OPEN } from "../src/director.js";

/* 真的 PerspectiveCamera。three 在 node 里跑得好好的（不碰 WebGL 的部分），
   而**必须给真相机** —— perfect 档的慢放倍率来自镜头自己
   （cinema.js 的 SHOTS.brush.timeScale），没相机就起不了镜头，
   于是退到 good 档的倍率。拿 null 测会验出一个不存在的行为。 */
const makeCamera = () => {
  const c = new THREE.PerspectiveCamera(52, 16 / 9, 0.05, 400);
  c.position.set(0, 1.6, -3.5);
  return c;
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

/** 推进 n 秒，每帧 1/60。演出和窗口都走真实时间，所以直接喂 realDt。 */
function advance(d, seconds, camera = null) {
  const step = 1 / 60;
  let finished = false;
  for (let t = 0; t < seconds - 1e-9; t += step) {
    if (d.update(step, camera)) finished = true;
  }
  return finished;
}

/* ══════════════════ 一、窗口开关 ══════════════════ */
console.log("\n[窗口]");
{
  const d = new Director();
  check("初始窗口关着", d.windowOpen === false);
  check("初始无演出", d.playing === false);
  check("初始时间倍率为 1", d.timeScale === 1);

  d.openWindow("slam", 0.5);
  check("开窗后 windowOpen", d.windowOpen === true);
  check("记下了招式", d.windowMove === "slam");
  check("倒计时 = 传入的提前量", near(d.windowLeft, 0.5));

  advance(d, 0.25);
  check("倒计时随真实时间递减", d.windowLeft < 0.3 && d.windowLeft > 0.2,
    `left=${d.windowLeft.toFixed(3)}`);

  advance(d, 0.35);
  check("过期自动关窗", d.windowOpen === false);
  check("过期记一次 miss", d.stats.miss === 1, JSON.stringify(d.stats));
}

/* ══════════════════ 二、判定分档 ══════════════════ */
console.log("\n[判定分档]");
{
  // 贴着命中按 —— 这才是"贴着攻击躲过去"的字面意思
  const a = new Director();
  a.openWindow("slam", 0.5);
  advance(a, 0.4);                    // 剩 0.1s / 0.5s = 20%
  check("贴着命中按 = perfect", a.press() === GRADE.perfect,
    `剩余比例 ${(a.windowLeft / a.windowSpan).toFixed(2)}`);

  // 窗口刚开就按 —— 躲开了，但不帅
  const b = new Director();
  b.openWindow("slam", 0.5);
  advance(b, 0.05);                   // 剩 0.45s / 0.5s = 90%
  check("窗口刚开就按 = good", b.press() === GRADE.good,
    `剩余比例 ${(b.windowLeft / b.windowSpan).toFixed(2)}`);

  // 窗口没开时按 —— 不算数（杂鱼关按防御不该触发任何东西）
  const c = new Director();
  check("窗口没开时按 = null", c.press() === null);
  check("空按不计入统计", c.stats.perfect === 0 && c.stats.good === 0);

  // 统计累加
  const e = new Director();
  e.openWindow("slam", 0.5); advance(e, 0.45); e.press();
  e.openWindow("sweep", 0.5); advance(e, 0.05); e.press();
  e.openWindow("charge", 0.5); advance(e, 0.6);   // 让它过期
  check("统计三档都对", e.stats.perfect === 1 && e.stats.good === 1 && e.stats.miss === 1,
    JSON.stringify(e.stats));
}

/* ══════════════════ 三、一发只判一次 ══════════════════ */
console.log("\n[一发只判一次]");
{
  const d = new Director();
  d.openWindow("slam", 0.5);
  advance(d, 0.4);
  const first = d.press();
  const second = d.press();
  const third = d.press();
  check("首次按有判定", first === GRADE.perfect);
  check("连按第二次无效", second === null);
  check("连按第三次无效", third === null);
  check("统计只记一次", d.stats.perfect === 1 && d.stats.good === 0,
    JSON.stringify(d.stats));
  /* 连按刷不出演出很重要：不然玩家发现"疯狂按空格"能一直触发慢镜头，
     整场 Boss 战会变成慢动作幻灯片。 */
}

/* ══════════ 四、dodged 必须跨过演出存活 ══════════ */
console.log("\n[躲开状态]");
{
  /* good 档演出只有 0.42 秒，而挥出发生在窗口结束之后（窗口开在起手 62%，
     还要等剩下 38% + 挥出段）。拿 `playing` 当"躲开了"的判据，
     good 档会出现"演出放完了但还是挨打"—— 玩家看到自己躲开又被打中。 */
  const d = new Director();
  d.openWindow("slam", 0.5);
  advance(d, 0.1);
  const grade = d.press();
  check("拿到 good", grade === GRADE.good);
  check("按下即标记躲开", d.dodged === true);

  const cam = makeCamera();
  d.begin(grade, cam, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  advance(d, 1.2, cam);                    // 远超 good 的 0.42s
  check("演出已结束", d.playing === false);
  check("躲开状态仍然存活", d.dodged === true, "这一条错了会让玩家躲开还挨打");

  check("consumeDodge 取到 true", d.consumeDodge() === true);
  check("取走后清零", d.dodged === false);
  check("再取是 false", d.consumeDodge() === false,
    "不清零的话按对一次就永远免疫");

  // 没按的那一发不该继承上一发的躲开
  const e = new Director();
  e.openWindow("slam", 0.5);
  advance(e, 0.4); e.press();
  e.consumeDodge();
  e.openWindow("sweep", 0.5);
  advance(e, 0.6);                    // 过期，没按
  check("下一发不继承躲开", e.consumeDodge() === false);
}

/* ══════════════════ 五、时间倍率 ══════════════════ */
console.log("\n[时间倍率]");
{
  const d = new Director();
  check("平时是 1", d.timeScale === 1);

  d.openWindow("slam", 0.5);
  const hint = d.timeScale;
  check("窗口期有减速", hint < 1, `×${hint}`);
  /* **必须极轻**。重了就变成明示的 QTE 提示，而用户要的是
     "敌人招式预警的感觉"，不是屏幕告诉你该按了。 */
  check("窗口期减速极轻（≥0.75）", hint >= 0.75, `×${hint}`);

  advance(d, 0.4);
  const grade = d.press();
  const cam = makeCamera();
  d.begin(grade, cam, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  check("perfect 档", grade === GRADE.perfect);
  check("演出中大幅慢放（≤0.2）", d.timeScale <= 0.2, `×${d.timeScale}`);

  // 尾段回速：最后 30% 从慢速滑回 1，不是突然弹回
  advance(d, 1.15 * 0.85, cam);       // 推到 85% 处
  const tail = d.timeScale;
  check("尾段开始回速", tail > 0.2 && tail < 1, `×${tail.toFixed(2)}`);

  advance(d, 1.15 * 0.3, cam);        // 走完
  check("演出结束", d.playing === false);
  check("倍率复位到 1", d.timeScale === 1, `×${d.timeScale}`);

  // good 档的慢放要比 perfect 轻 —— 两档必须看起来不一样
  const g = new Director();
  g.openWindow("slam", 0.5);
  advance(g, 0.05);
  g.begin(g.press(), makeCamera(), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  check("good 档慢放比 perfect 轻", g.timeScale > 0.2, `×${g.timeScale}`);
  check("good 不接管镜头", g.ownsCamera === false,
    "两档演出必须看起来不一样，否则判定分档没有意义");
}

/* ══════════════════ 六、预警曲线 ══════════════════ */
console.log("\n[预警曲线]");
{
  const d = new Director();
  check("无窗口时预警为 0", d.tell === 0);

  d.openWindow("slam", 0.6);
  const samples = [];
  for (let i = 0; i < 6; i += 1) {
    samples.push(d.tell);
    advance(d, 0.1);
  }
  const rising = samples.every((v, i) => i === 0 || v >= samples[i - 1]);
  check("预警单调增强", rising, samples.map((v) => v.toFixed(2)).join(" → "));
  /* 二次曲线：过半时**还不到一半亮度**，最后 30% 才陡然亮起。
     线性的话玩家读到"有攻击"，读不到"就是现在"。 */
  check("过半时亮度 < 0.5（后段陡）", samples[3] < 0.5, `${samples[3].toFixed(2)}`);
  check("接近命中时接近满", samples[5] > 0.6, `${samples[5].toFixed(2)}`);
}

/* ══════════════════ 七、reset ══════════════════ */
console.log("\n[reset]");
{
  const d = new Director();
  d.openWindow("slam", 0.5);
  advance(d, 0.4);
  d.begin(d.press(), makeCamera(), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  advance(d, 0.2);
  check("演出进行中", d.playing === true);

  d.reset();
  check("reset 后无演出", d.playing === false);
  check("reset 后无窗口", d.windowOpen === false);
  check("reset 后躲开状态清零", d.dodged === false);
  /* **这一条最重要**：不清的话换关之后整局游戏都是 0.82 倍速，
     而且没人会想到去查 director。 */
  check("reset 后倍率回 1", d.timeScale === 1, `×${d.timeScale}`);
  check("reset 不清统计", d.stats.perfect === 1,
    "统计是整场的，不该被换关清掉");
}

/* ══════════════════ 八、常量体检 ══════════════════ */
console.log("\n[常量]");
{
  /* 窗口开在起手多少处。太早的话"读招"不存在（看见动就按即可），
     太晚的话来不及反应（人的视觉反应约 0.25s，Boss 起手 0.7~1.05s，
     所以剩余时间要 ≥0.25s ⇒ WINDOW_OPEN ≤ 1 − 0.25/0.7 ≈ 0.64）。 */
  check("WINDOW_OPEN 在合理区间 (0.5~0.7)", WINDOW_OPEN >= 0.5 && WINDOW_OPEN <= 0.7,
    `${WINDOW_OPEN}`);
  const shortest = 0.7;               // MOVES.charge 的起手，三招里最短
  const react = shortest * (1 - WINDOW_OPEN);
  check("最短起手也留够反应时间（≥0.25s）", react >= 0.25,
    `charge 起手 ${shortest}s → 窗口 ${react.toFixed(2)}s`);
}

/* ══════════════ 九、招式专属分镜 ══════════════ */
console.log("\n[招式专属分镜]");
{
  const { MOVES } = await import("../src/boss.js");

  check("招式带自己的 key", MOVES.bite.key === "bite" && MOVES.sweep.key === "sweep",
    "director 按招式挑分镜要靠它，没有的话只能另维护一张反查表");

  /* 弹簧咬击用专属镜头：它的看点是一颗头沿 2.2 米弹簧飞过来，
     那是一条直线，通用的 brush（对准两人中点）会把它压成一个点。 */
  const a = new Director();
  a.openWindow(MOVES.bite, 0.5);
  advance(a, 0.4);
  const camA = makeCamera();
  a.begin(a.press(), camA, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  check("咬击只保留战斗相机的第一次突刺镜头", !a.cinema.playing,
    a.cinema.lastShot ?? "follow");

  // 别的招式退回通用镜头
  const b = new Director();
  b.openWindow(MOVES.sweep, 0.5);
  advance(b, 0.4);
  b.begin(b.press(), makeCamera(), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  check("横扫判定也不再补拍敌我同框", !b.cinema.playing,
    b.cinema.lastShot ?? "follow");

  /* good 档**不吃**招式专属镜头 —— 那一档要的正是"什么都没切"。
     两档必须看起来不一样，否则判定分档没有意义。 */
  const c = new Director();
  c.openWindow(MOVES.bite, 0.5);
  advance(c, 0.05);                      // 窗口刚开就按 = good
  const gradeC = c.press();
  c.begin(gradeC, makeCamera(), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 });
  check("good 档咬击也不切镜头", gradeC === GRADE.good && !c.cinema.playing,
    `grade=${gradeC} shot=${c.cinema.lastShot}`);

  check("label 不印 [object Object]", (() => {
    const d = new Director();
    d.openWindow(MOVES.bite, 0.5);
    return d.label.includes("bite") && !d.label.includes("object");
  })());
}

/* ══════════════ 十、事件分镜（只保留入场） ══════════════ */
console.log("\n[事件分镜]");
{
  const { EVENT_SHOTS } = await import("../src/director.js");
  const { MOVES: MOVESB } = await import("../src/boss.js");
  const P = { x: 0, y: 0, z: 0 };
  const B = { x: 0, y: 0, z: 5 };

  check("只保留入场事件镜头",
    Boolean(EVENT_SHOTS.spawn?.shot) && !EVENT_SHOTS.kill,
    `${EVENT_SHOTS.spawn?.shot} / kill=${EVENT_SHOTS.kill?.shot ?? "none"}`);
  /* 入场不该慢放 —— 那一眼要的是压迫感（一个大东西站起来），
     不是特写。慢下来反而像在展示模型。 */
  check("入场不慢放", EVENT_SHOTS.spawn.slow === 1, `×${EVENT_SHOTS.spawn.slow}`);

  const a = new Director();
  const okSpawn = a.playEvent("spawn", makeCamera(), P, B);
  check("入场演出起得来", okSpawn === true);
  check("入场用 lowAngle", a.cinema.lastShot === "lowAngle", `${a.cinema.lastShot}`);
  check("事件演出接管镜头", a.ownsCamera === true);
  check("入场期间时间不慢", Math.abs(a.timeScale - 1) < 1e-6, `×${a.timeScale}`);
  /* 事件演出期间窗口必须关掉：入场镜头里 Boss 还没起手。 */
  check("事件演出关掉窗口", a.windowOpen === false);

  /* ── 不抢玩家挣来的演出 ──
   * 判定演出是玩家按对了才有的奖励，凭什么被系统的入场镜头抢掉。 */
  const b = new Director();
  b.openWindow(MOVESB.slam, 0.5);
  advance(b, 0.4);
  b.begin(b.press(), makeCamera(), P, B);
  const before = b.cinema.lastShot;
  const stolen = b.playEvent("spawn", makeCamera(), P, B);
  check("入场不打断正在放的判定演出", stolen === false && b.cinema.lastShot === before,
    `${before} → ${b.cinema.lastShot}`);

  /* 战斗结束不再允许事件系统追加一个击杀展示镜头。 */
  const c = new Director();
  c.openWindow(MOVESB.slam, 0.5);
  advance(c, 0.4);
  c.begin(c.press(), makeCamera(), P, B);
  const beforeKill = c.cinema.lastShot;
  const killed = c.playEvent("kill", makeCamera(), P, B);
  check("击杀不会追加敌我展示镜头",
    killed === false && c.cinema.lastShot === beforeKill,
    `${beforeKill} → ${c.cinema.lastShot}`);

  /* 冲锋逼近由 FollowCamera 按真实位移连续拍摄；判定成功后不能再追加 crash，
     否则第一次正常突刺后又会出现一次突兀的敌我展示。 */
  const d = new Director();
  d.openWindow(MOVESB.charge, 0.5);
  advance(d, 0.4);
  d.begin(d.press(), makeCamera(), P, B);
  check("冲锋判定不再追加 crash 镜头", !d.cinema.playing,
    d.cinema.lastShot ?? "follow");

  // 事件演出放完要能干净收场
  const e = new Director();
  e.playEvent("spawn", makeCamera(), P, B);
  advance(e, e.duration + 0.2, makeCamera());
  check("事件演出结束后复位", e.playing === false && e.timeScale === 1,
    `playing=${e.playing} ×${e.timeScale}`);
  check("未知事件名不炸", e.playEvent("nope", makeCamera(), P, B) === false);
  check("没有相机时不起演出", e.playEvent("spawn", null, P, B) === false);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);
