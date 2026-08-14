/**
 * 校验幽灵行者跑酷关（src/parkour/）。
 *
 * ── 为什么这个脚本不起浏览器 ──
 * 其他几个验证脚本（verify-campaign、verify-director）必须起 Chrome，
 * 因为它们验的是"主循环跑起来之后的状态"。这一关不一样：**判定是纯逻辑**，
 * 输入是"在第几米按了什么键"，输出是"评级"，中间没有渲染的份。
 * 所以状态机从一开始就设计成能脱离 character 跑（见 runner.js 的
 * #characterProxy）—— 那不是为了测试方便，是为了让判据能直接算。
 *
 * 起浏览器的代价不只是慢：它会把"判定错了"和"渲染错了"混在一起，
 * 而这两种错的排查路径完全不同。
 *
 * ── 判据分五组 ──
 *   ① 谱面：障碍不重叠、三种都在、间距够反应、总长合理
 *   ② 几何：坑只在墙段下、墙的碰撞体和红块对齐、装饰不压障碍
 *   ③ 判定：按对了过、没按撞、提前按有效、按错不吞
 *   ④ 全程模拟：一个"完美玩家"必须能全过，一个"什么都不按的玩家"必须全挂
 *      —— **两头都要验**。只验前者的话，一个"永远判过"的 bug 会静默通过
 *   ⑤ 反证：故意破坏输入，判据必须失败（否则判据本身没有分辨力）
 *
 * 用法: node scripts/verify-parkour.mjs
 */

import {
  buildCourse, courseLength, courseStats, pitsOf,
  PARKOUR_CHART, PARKOUR_SWING_CHART, TRACK, OBSTACLE,
  PARKOUR_ENDLESS_CHART, createEndlessGenerator,
  endlessSpeed, endlessRest, endlessRank,
  ENDLESS_REACT_FLOOR,
  PARKOUR_MAX_HP, PARKOUR_DMG_GOOD, PARKOUR_DMG_MISS, PARKOUR_DMG_FALL,
  PARKOUR_INVINCIBLE, ENDLESS_WIN_DISTANCE,
  ENDLESS_WALL_RECOVERY_SECONDS,
} from "../src/parkour/chart.js";
import {
  ParkourRunner, JUDGE_WINDOW, WALL_FIRE_LEAD, CLIMB_FIRE_LEAD,
  PARKOUR_WALLRUN, VAULT_VISUAL_LIFT,
  CLIMB_VISUAL_LIFT,
  CLIMB_TIME, DASH_TIME,
  PARKOUR_RUN_CLIP, PARKOUR_RUN_RATE, PARKOUR_RUN_SOURCE_DURATION,
} from "../src/parkour/runner.js";
import {
  ParkourCamera, WALL_CAMERA_FX, WALL_CAMERA_INSET, WALL_EXIT_CAMERA, HERO_WALL_CAMERA,
  CLIMB_CAMERA_FX, VAULT_CAMERA_FX, RUN_STEP_CAMERA, HERO_EXIT_RECOVERY,
} from "../src/parkour/camera.js";
import {
  ELEVATED_MASSES, OVERHEAD_SLABS, INTERACTIVE_CHAIN_FX,
  CHAIN_THICKNESS_SCALE, LOW_GATE_BODY_COLOR, LOW_GATE_WARNING_FACE, PALETTE,
  VAULT_WARNING_FACE, WALL_FOOT_OFFSET,
  interactiveChainPose, pivotChainGeometry,
} from "../src/parkour/track.js";
import { routePoint, sampleRoute } from "../src/parkour/route.js";
import { ParkourRush, RUSH_VISUALS } from "../src/parkour/rush.js";
import { colliderSurface, findWall, WALLRUN_DEFAULTS } from "../src/wallrun.js";
import * as THREE from "three";

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};
const section = (t) => console.log(`\n── ${t} ──`);

const course = buildCourse();
const total = courseLength(course);
const stats = courseStats(course);
const swingCourse = buildCourse(PARKOUR_SWING_CHART);
const swingStats = courseStats(swingCourse);

/* ═══════════════════════════════════════════════════ ① 谱面 */
section("① 谱面");

ok(stats.total >= 10 && stats.total <= 16, "障碍数量贴近 19 秒参考片", `${stats.total} 个`);
ok(
  stats.byType.wall > 0 && stats.byType.low > 0 && stats.byType.block > 0,
  "参考谱面的墙跑、滑铲、翻越都在",
  JSON.stringify(stats.byType)
);
ok(stats.byType.swing === 0,
  "默认参考谱面不再用荡链替换 13.7 秒贴地爆发段");
ok(swingStats.byType.swing === 1
    && Math.abs(courseLength(swingCourse, PARKOUR_SWING_CHART) - total) < 0.5,
  "荡链保留在等长独立变体，不污染参考盲测",
  `${swingStats.byType.swing} 段 · ${courseLength(swingCourse, PARKOUR_SWING_CHART).toFixed(1)}m`);

let overlaps = 0;
let minGap = Infinity;
let minGapAt = null;
for (let i = 1; i < course.length; i += 1) {
  if (course[i].start < course[i - 1].end - 1e-9) overlaps += 1;
  const gap = course[i].start - course[i - 1].end;
  if (gap < minGap) { minGap = gap; minGapAt = course[i]; }
}
ok(overlaps === 0, "障碍互不重叠", `${overlaps} 处重叠`);

const sameSideWallPairs = [];
for (let i = 1; i < course.length; i += 1) {
  const previous = course[i - 1];
  const current = course[i];
  if (previous.type === "wall" && current.type === "wall" && previous.side === current.side) {
    sameSideWallPairs.push({ previous, current, gap: current.start - previous.end });
  }
}
const minSameSideWallGap = Math.min(...sameSideWallPairs.map((pair) => pair.gap));
const wallExitRecoveryDistance = PARKOUR_WALLRUN.dropTime * PARKOUR_CHART.speed;
ok(minSameSideWallGap >= wallExitRecoveryDistance,
  "连续同侧墙之间留得出完整离墙落地动作",
  `${minSameSideWallGap.toFixed(1)}m / 需要至少 ${wallExitRecoveryDistance.toFixed(1)}m`);

/* 最紧的间距要留够反应时间。人的视觉反应约 0.2~0.3 秒，
   低于 0.35 秒的间距就是"看到也来不及"，那不是难度是设计错误。 */
const speed = PARKOUR_CHART.speed;
const minReact = minGap / speed;
ok(
  minReact >= 0.25,
  "最紧的间距仍留得出反应时间",
  `${minGap.toFixed(1)}m ÷ ${speed}m/s = ${minReact.toFixed(2)}s（在 ${minGapAt?.phrase}）`
);

const duration = total / speed;
ok(
  duration >= 18.8 && duration <= 19.8,
  "关卡总时长贴近 19.3 秒参考片",
  `${total.toFixed(0)}m = ${duration.toFixed(2)}s`
);
const terminalWalls = course.filter((o) => o.phrase === "参考片·末段双墙");
ok(terminalWalls.length === 2
    && terminalWalls[0].start / speed >= 17.4
    && terminalWalls[0].start / speed <= 17.55,
  "第 6 面墙后移，缩短与第 7 面墙的空档",
  terminalWalls[0] ? `${(terminalWalls[0].start / speed).toFixed(2)}s` : "缺失");
ok(terminalWalls.length === 2
    && terminalWalls[1].start / speed >= 18.7
    && terminalWalls[1].start / speed <= 18.9,
  "末段第二面墙按参考约 18.8 秒进入",
  terminalWalls[1] ? `${(terminalWalls[1].start / speed).toFixed(2)}s` : "缺失");
ok(terminalWalls.length === 2 && Math.abs(terminalWalls[1].end - total) < 1e-6,
  "参考片在第二面末墙仍保持墙跑直至切镜",
  terminalWalls[1] ? `${terminalWalls[1].end.toFixed(1)}m / 终点 ${total.toFixed(1)}m` : "缺失");
const transferWalls = course.filter((o) => o.phrase === "参考片·三段墙转移");
const openingSingleWalls = course.filter((o) =>
  o.phrase === "参考片·屏幕左墙" || o.phrase === "参考片·屏幕右墙");
ok(openingSingleWalls.length === 2
    && openingSingleWalls[0].side === 1
    && openingSingleWalls[1].side === -1,
  "全局第二次单墙跑已从屏幕左墙改为屏幕右墙",
  openingSingleWalls.map((o) => o.side === 1 ? "左" : "右").join(" → "));
ok(openingSingleWalls.every((o) => o.exitStyle === "dismount"),
  "前两段单墙只做普通蹬离，不重复贴脸横翻");
const numberedWalls = course.filter((o) => o.type === "wall");
const thirdWall = numberedWalls[2];
const fourthWall = numberedWalls[3];
const sixthWall = numberedWalls[5];
const seventhWall = numberedWalls[6];
ok(thirdWall && fourthWall
    && Math.abs(fourthWall.start - thirdWall.start - 35) < 1e-6
    && Math.abs(fourthWall.start - thirdWall.end - 23) < 1e-6,
  "按七面墙编号，第 3→4 面墙触发点相距 35m",
  thirdWall && fourthWall
    ? `触发点 ${(fourthWall.start - thirdWall.start).toFixed(1)}m · 地面净空 ${(fourthWall.start - thirdWall.end).toFixed(1)}m`
    : "缺少墙段");
ok(sixthWall && seventhWall
    && Math.abs(seventhWall.start - sixthWall.start - 19) < 1e-6
    && Math.abs(seventhWall.start - sixthWall.end - 12) < 1e-6,
  "按七面墙编号，第 6→7 面墙缩短为 19m 触发间距",
  sixthWall && seventhWall
    ? `触发点 ${(seventhWall.start - sixthWall.start).toFixed(1)}m · 地面净空 ${(seventhWall.start - sixthWall.end).toFixed(1)}m`
    : "缺少墙段");
ok(transferWalls.length === 3 && transferWalls.every((o) => o.exitStyle === "flip")
    && terminalWalls[0]?.exitStyle === "flip",
  "连续换墙和末段转移才使用横翻特写");
ok(terminalWalls[0]?.cameraStyle === "heroSide"
    && terminalWalls.slice(1).every((o) => o.cameraStyle == null)
    && transferWalls.every((o) => o.cameraStyle == null),
  "仅末段第一墙使用侧向英雄镜头，前段连续换墙不受影响");

/* 教学段必须在最前面：三种障碍各自的**第一次**出现，之间要有足够间隔，
   否则玩家还没学会第一个就撞上第二种。 */
const firstOf = {};
for (const o of course) if (!(o.type in firstOf)) firstOf[o.type] = o.start;
const teachOrder = Object.entries(firstOf).sort((a, b) => a[1] - b[1]);
const firstTimes = Object.fromEntries(Object.entries(firstOf).map(([type, z]) => [type, z / speed]));
ok(
  firstTimes.block >= 0.95 && firstTimes.block <= 1.05
  && firstTimes.wall >= 2.7 && firstTimes.wall <= 2.9
  && firstTimes.low >= 15.0 && firstTimes.low <= 15.25,
  "首轮越障、墙跑、滑铲落在参考时间点",
  `block ${firstTimes.block.toFixed(2)}s · wall ${firstTimes.wall.toFixed(2)}s · low ${firstTimes.low.toFixed(2)}s`
);
const blockMotions = course.filter((o) => o.type === "block").map((o) => o.motion ?? "vault");
ok(blockMotions[0] === "climb" && blockMotions.slice(1).every((m) => m === "vault"),
  "首处使用接触式攀越，后两处保留快速翻台",
  blockMotions.join(" → "));
ok(CLIMB_TIME >= 0.84 && CLIMB_TIME <= 0.92,
  "首段攀越按参考在约 0.9 秒内完成接触和落地", `${CLIMB_TIME.toFixed(2)}s`);
ok(CLIMB_FIRE_LEAD >= 2.8 && CLIMB_FIRE_LEAD <= 3.2,
  "首段攀越在接触台沿约 0.2 秒前开始抬身",
  `${CLIMB_FIRE_LEAD.toFixed(1)}m / ${(CLIMB_FIRE_LEAD / speed).toFixed(2)}s`);
const climbObstacle = course.find((o) => o.motion === "climb");
ok(climbObstacle?.depth >= 5.8 && climbObstacle?.depth <= 6.8,
  "首段是可完整踩上的宽平台而不是遮住角色的薄墙",
  climbObstacle ? `${climbObstacle.depth.toFixed(1)}m` : "缺失");
const dashObstacle = course.find((o) => o.type === "low");
ok(dashObstacle?.motion === "dash" && DASH_TIME >= 0.85 && DASH_TIME <= 0.95,
  "倒数第四个低梁使用持续膝滑爆发动作",
  `${dashObstacle?.motion ?? "none"} · ${DASH_TIME.toFixed(2)}s`);
const blockTimes = course.filter((o) => o.type === "block").map((o) => o.start / speed);
const blockActionWindows = blockTimes.map((t, i) => i === 0
  ? [t - CLIMB_FIRE_LEAD / speed, t - CLIMB_FIRE_LEAD / speed + CLIMB_TIME]
  : [t - 0.68 / 2, t + 0.68 / 2]);
ok(
  blockActionWindows[0][0] >= 0.75 && blockActionWindows[0][1] <= 1.75
    && blockActionWindows[1][0] >= 7.35 && blockActionWindows[1][1] <= 8.25
    && blockActionWindows[2][0] >= 15.40 && blockActionWindows[2][1] <= 16.20,
  "三次攀越/翻台在新版墙距下仍保留完整动作窗口",
  blockActionWindows.map(([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)}s`).join(" · ")
);

/* clearance 必须让姿态真的能过，且留有余量。
   这两个数是判定的物理基础，写错了整关都不成立。 */
ok(
  OBSTACLE.low.clearance > 0.7 + 0.15 && OBSTACLE.low.clearance < 1.8,
  "低梁高度：滑铲(0.7m)过得去、站立(1.8m)过不去",
  `${OBSTACLE.low.clearance}m`
);
ok(
  OBSTACLE.block.clearance < 1.30 - 0.2 && OBSTACLE.block.clearance > 0.7,
  "路障高度：翻越峰值(1.3m)过得去、滑铲(0.7m)过不去",
  `${OBSTACLE.block.clearance}m`
);
const thirdLastTrigger = course.at(-3);
ok(thirdLastTrigger?.type === "block" && thirdLastTrigger?.action === "jump",
  "倒数第三个触发点明确是跳跃翻台",
  thirdLastTrigger
    ? `${thirdLastTrigger.start.toFixed(1)}m · ${thirdLastTrigger.action}`
    : "缺失");
ok(VAULT_WARNING_FACE.height >= 0.5
    && VAULT_WARNING_FACE.height < OBSTACLE.block.clearance
    && VAULT_WARNING_FACE.depth >= 0.05,
  "翻台障碍有正对玩家的高可见朱红警示面",
  `${VAULT_WARNING_FACE.height.toFixed(2)}m 高 · ${VAULT_WARNING_FACE.depth.toFixed(2)}m 厚`);
const fourthLastTrigger = course.at(-4);
ok(fourthLastTrigger?.type === "low"
    && fourthLastTrigger?.action === "slide"
    && fourthLastTrigger?.clearance === OBSTACLE.low.clearance,
  "倒数第四个触发点是有实体低梁的滑铲",
  fourthLastTrigger
    ? `${fourthLastTrigger.start.toFixed(1)}m · 净高 ${fourthLastTrigger.clearance.toFixed(2)}m`
    : "缺失");
ok(LOW_GATE_WARNING_FACE.height >= 0.6 && LOW_GATE_WARNING_FACE.depth >= 0.05,
  "低梁有正对玩家的厚朱红横梁提示面",
  `${LOW_GATE_WARNING_FACE.height.toFixed(2)}m 高 · ${LOW_GATE_WARNING_FACE.depth.toFixed(2)}m 厚`);
ok(LOW_GATE_BODY_COLOR === PALETTE.BONE,
  "滑铲低梁主体使用骨白色，不再融进黑色背景");
ok(TRACK.visualWidth >= TRACK.width + 3 && TRACK.visualWidth <= TRACK.width + 6,
  "普通跑段的可见屋顶明显宽于 9m 玩法走廊，但仍保持可读尺度",
  `${TRACK.visualWidth.toFixed(1)}m visual / ${TRACK.width.toFixed(1)}m gameplay`);
ok(
  VAULT_VISUAL_LIFT >= 0.5 && VAULT_VISUAL_LIFT <= 0.7,
  "翻越画面根位移不会与骨骼抬腿重复叠加",
  `视觉系数 ${VAULT_VISUAL_LIFT.toFixed(2)}`
);
ok(CLIMB_VISUAL_LIFT >= 1.02 && CLIMB_VISUAL_LIFT <= 1.12,
  "接触式攀越根抬升足以让双脚越过台沿",
  `视觉系数 ${CLIMB_VISUAL_LIFT.toFixed(2)}`);

/* ═══════════════════════════════════════════════════ ② 几何 */
section("② 几何");

/* 装配 track 需要 three.js 场景和 GLB 加载 —— GLB 在 node 里加载不了
   （GLTFLoader 要 fetch）。所以这里**只验不依赖资源的那部分几何**：
   坑的位置和墙的碰撞体，两者都是纯算术，由 course 派生。
   装饰件的摆放依赖 GLB，交给截图脚本，不在这里假装能验。 */

const pits = pitsOf(course);

ok(pits.length === stats.byType.wall + stats.byType.swing,
  "每段墙跑和荡链下面都有坑（不然可以贴地跑过去）",
  `${pits.length} 个坑 / ${stats.byType.wall + stats.byType.swing} 段必过断口`);

/* ── 上墙点、墙段、坑三者的约束链 ──
 *
 *     o.start ≤ 上墙点 < 坑起点 = o.start + pitInset
 *
 * 数分散在两个文件里，靠人记住关系迟早出事 —— 已经出过一次：
 * 提前量把上墙点推到墙段之外，WallRunner 的 #pastEnd 当场成立，
 * 墙跑第一帧就结束，**每段墙都掉一次**。所以直接断言。 */
ok(WALL_FIRE_LEAD >= 0,
  "上墙点不早于墙段起点（早了会当场判「跑过尽头」，第一帧就掉）",
  `fireLead ${WALL_FIRE_LEAD}`);
ok(WALL_FIRE_LEAD < TRACK.pitInset,
  "上墙点早于坑的前缘（晚了会在贴上墙之前先踩空）",
  `fireLead ${WALL_FIRE_LEAD} < pitInset ${TRACK.pitInset}`);

/* ── 碰撞体表面必须让玩家脚落在红面上 ──
 * WallRunner 把角色推到 (碰撞体表面 + standoff)。红片贴墙（内表面 ±4.5），
 * 要脚落在墙上，表面就得是 ±(4.5 − standoff)。standoff 读 wallrun 的默认值
 * 而不是这里写死 —— 两处漂移的话玩家会跑进墙里，看起来完全正常。 */
ok(
  Math.abs(WALLRUN_DEFAULTS.standoff - 0.28) < 1e-9,
  "墙跑 standoff 仍是战斗关实测值 0.28m",
  `standoff ${WALLRUN_DEFAULTS.standoff}`
);
ok(
  PARKOUR_WALLRUN.rollAngle >= THREE.MathUtils.degToRad(28)
    && PARKOUR_WALLRUN.rollAngle <= THREE.MathUtils.degToRad(32),
  "墙跑按用户要求倾斜 30°（左墙左倾 / 右墙右倾），脚贴墙由 WALL_FOOT_OFFSET 补偿",
  `${THREE.MathUtils.radToDeg(PARKOUR_WALLRUN.rollAngle).toFixed(1)}°`
);
ok(PARKOUR_WALLRUN.dropExponent >= 1.8 && PARKOUR_WALLRUN.dropExponent <= 2.2,
  "离墙横翻先保持滞空再快速落地，不会在倒置中段变成手翻",
  `下降指数 ${PARKOUR_WALLRUN.dropExponent.toFixed(1)}`);
ok(PARKOUR_WALLRUN.dropTime >= 0.72 && PARKOUR_WALLRUN.dropTime <= 0.80,
  "末段离墙横翻保持约四分之三秒，不会过早落地多跑几步",
  `滞空 ${PARKOUR_WALLRUN.dropTime.toFixed(2)}s`);
ok(PARKOUR_WALLRUN.exitLift >= 0.35 && PARKOUR_WALLRUN.exitLift <= 0.55,
  "离墙先上冲再横翻，倒置头部不会擦地读成侧手翻",
  `上冲 ${PARKOUR_WALLRUN.exitLift.toFixed(2)}m`);

/* 坑必须比墙段短（两头留地板给上墙/落地），但不能短到能跳过去。 */
for (const p of pits.slice(0, 1)) {
  const len = p.end - p.start;
  ok(len > 12, "坑足够长，跳跃(12m 行程)跨不过去 —— 墙跑不是可选项",
    `坑长 ${len.toFixed(1)}m`);
}

/* 坑不能压到别的障碍：低梁和路障是站在地板上的，
   地板被挖掉的话它们会浮在空中。 */
let pitClash = 0;
for (const o of course) {
  if (o.type === "wall" || o.type === "swing") continue;
  for (const p of pits) {
    if (o.start < p.end && o.end > p.start) pitClash += 1;
  }
}
ok(pitClash === 0, "坑不压到低梁/路障（否则它们会浮在虚空里）", `${pitClash} 处`);

/* 墙的碰撞体：按 track.js 的同一个公式算，然后验 WallRunner 真的能找到它，
   而且贴上去之后玩家落在墙面内表面（红片的位置）处。
   **这是几何和玩法的接缝**，也是最容易错的地方（见 wallrun.js 的旋转约定）。 */
const wallFace = TRACK.width / 2;
const colliders = course
  .filter((o) => o.type === "wall")
  .map((o) => {
    /* 和 track.js 同一个公式：面向走廊的面沉到墙面之后 standoff，
       角色（始终在走廊中心侧）贴着它跑 = 站在墙面上。 */
    const faceX = o.side * (wallFace + WALLRUN_DEFAULTS.standoff + WALL_FOOT_OFFSET);
    return {
      kind: "box",
      x: faceX + o.side * 0.05,
      z: o.start + o.length / 2,
      hx: 0.05,
      hz: o.length / 2,
      yaw: 0,
    };
  });

let foundAll = 0;
let worstStart = 0;
for (let i = 0; i < colliders.length; i += 1) {
  const o = course.filter((x) => x.type === "wall")[i];
  const c = colliders[i];
  /* 模拟 runner 的做法：把角色放到 (side × (width/2 − 0.7), 墙段起点) */
  const pos = new THREE.Vector3(o.side * (TRACK.width / 2 - 0.7), 0, o.start + 0.1);
  const facing = new THREE.Vector3(0, 0, 1);      // 赛道朝 +Z
  const wall = findWall(colliders, pos, facing);
  if (wall) foundAll += 1;

  // 起跑点离碰撞面必须够近（findWall 的 reach 是 1.25m）
  const s = colliderSurface(c, pos.x, pos.z);
  worstStart = Math.max(worstStart, Math.abs(s.dist));
}
ok(foundAll === colliders.length,
  "每段墙都能被 findWall 找到（找不到 = 墙跑按了没反应）",
  `${foundAll}/${colliders.length}`);
ok(worstStart < 1.25,
  "起跑点离碰撞面在 reach(1.25m) 之内",
  `最远 ${worstStart.toFixed(2)}m`);

/* 墙跑时玩家中心的 x = 面向走廊的面 − side×standoff = 墙面内表面 ±4.5。
   和 chart.js 声明的 TRACK.wallX 一致（±4.22 是墙面 − 0.28 的近似）。 */
ok(
  Math.abs(Math.abs(TRACK.wallX[1]) - wallFace) < 0.6,
  "贴墙位置和 TRACK.wallX 声明的一致",
  `声明 ${Math.abs(TRACK.wallX[1])}m vs 墙面 ${wallFace}m`
);

/* ── 模拟一次真实的墙跑：屏幕右墙必须由 wallRight 触发 ──
   赛道朝 +Z，因此世界 −X 会投到屏幕右侧。以前错误地把世界侧当屏幕侧，
   用户看到右墙却必须按左；这里直接用屏幕语义抓这个回归。 */
{
  const r = new ParkourRunner(fakeTrack(), null);
  const rightWall = course.find((o) => o.type === "wall" && o.side < 0);
  r.distance = rightWall.start - 2.0;
  let guard = 0;
  let gluedX = null;
  while (guard < 300) {
    guard += 1;
    const o = r.pending;
    if (o?.type === "wall" && r.distanceToNext < 18) r.press("wallRight");
    r.update(1 / 60);
    if (r.pose === "wall" && gluedX === null) gluedX = r.character?.position.x ?? r._proxy?.position.x;
    if (gluedX !== null) break;
  }
  ok(gluedX !== null, "按 → 后真的进入屏幕右墙跑状态");
  ok(
    gluedX !== null && Math.abs(Math.abs(gluedX) - (wallFace + WALL_FOOT_OFFSET)) < 0.15,
    "屏幕右墙按 → 实贴位置 = 墙面 + 脚贴墙补偿（30° 倾斜下脚底踩在墙上）",
    gluedX !== null ? `实贴 ${gluedX.toFixed(2)}m（墙面 ${wallFace} + 补偿 ${WALL_FOOT_OFFSET}）` : "未进入墙跑"
  );
}

/* ═══════════════════════════════════════════════════ ③ 判定 */
{
  const chainGeometry = new THREE.BoxGeometry(0.1, 1, 0.1);
  chainGeometry.translate(0, 0.5, 0); // bakeGeometry convention: y=0..1
  pivotChainGeometry({ geometry: chainGeometry });
  const box = chainGeometry.boundingBox;
  ok(Math.abs(box.max.y) < 1e-6 && Math.abs(box.min.y + 1) < 1e-6,
    "悬挂链以顶环为枢轴并向下延伸，不会从天花板继续朝上生长",
    `局部 y ${box.min.y.toFixed(1)}..${box.max.y.toFixed(1)}`);

  const swingAnchor = {
    start: 182.4,
    end: 197.8,
    z: 182.4 + 15.4 * 0.5,
    y: TRACK.wallHeight + 0.9,
  };
  const swingDistances = [swingAnchor.start, (swingAnchor.start + swingAnchor.end) / 2,
    swingAnchor.end];
  const swingPoses = swingDistances.map((distance) => interactiveChainPose(swingAnchor, distance));
  const contactErrors = swingPoses.map((pose) => Math.abs(
    -pose.vertical * Math.tan(pose.angle) - pose.longitudinal
  ));
  ok(Math.max(...contactErrors) < 1e-6,
    "互动链摆角由人物真实里程与手高反解，三阶段都穿过抓握点",
    `最大世界接触误差 ${Math.max(...contactErrors).toExponential(1)}m`);
  ok(Math.max(...swingPoses.map((pose) => pose.reach)) <= INTERACTIVE_CHAIN_FX.length,
    "互动链长度足以覆盖起抓、中点和脱手，不会出现手在链尾之外",
    `最远抓点 ${Math.max(...swingPoses.map((pose) => pose.reach)).toFixed(2)}m / 链长 ${INTERACTIVE_CHAIN_FX.length.toFixed(2)}m`);
  ok(CHAIN_THICKNESS_SCALE >= 0.32 && CHAIN_THICKNESS_SCALE <= 0.44,
    "长链截面独立收窄，不会因为接触距离变长而膨胀成前景巨环",
    `截面比例 ${CHAIN_THICKNESS_SCALE.toFixed(2)}`);
  ok(swingPoses[0].angle > 0.75 && swingPoses[2].angle < -0.75,
    "互动链从人物后方起抓并越过垂直中点，不再与人物反向摆动",
    `${THREE.MathUtils.radToDeg(swingPoses[0].angle).toFixed(1)}° → ${THREE.MathUtils.radToDeg(swingPoses[2].angle).toFixed(1)}°`);
}

section("③ 判定");

/**
 * 造一个假 track，喂给 ParkourRunner。只提供它真正用到的那几样。
 *
 * 坑和碰撞体都走**和 track.js 同一个公式**（pitsOf / standoff 偏移）——
 * 这里另写一份的话，测的就不是游戏里那条赛道了，而这种"测试和实现
 * 各自正确但互不相干"的假通过最难发现。
 */
function fakeTrack(courseArg = course, chartArg = PARKOUR_CHART) {
  const pitList = pitsOf(courseArg);
  const cols = courseArg
    .filter((o) => o.type === "wall")
    .map((o) => {
      const faceX = o.side * (TRACK.width / 2 + WALLRUN_DEFAULTS.standoff + WALL_FOOT_OFFSET);
      return {
        kind: "box",
        x: faceX + o.side * 0.05,
        z: o.start + o.length / 2,
        hx: 0.05,
        hz: o.length / 2,
        yaw: 0,
      };
    });
  return {
    course: courseArg,
    colliders: cols,
    total: courseLength(courseArg, chartArg),
    chart: chartArg,
    hasFloorAt: (z) => !pitList.some((p) => z >= p.start && z <= p.end),
    clampLateral: () => {},
  };
}

const DT = 1 / 60;

/**
 * 跑一遍全程。
 * @param policy (runner, obstacle) => 在离障碍多远时按什么键；返回 null = 不按
 */
function simulate(policy, courseArg = course, trace = null) {
  const runner = new ParkourRunner(fakeTrack(courseArg), null);
  const pressed = new Set();
  let guard = 0;
  let previousPose = runner.pose;
  while (!runner.finished && !runner.failed && guard < 200000) {
    guard += 1;
    const o = runner.pending;
    if (o && !pressed.has(o)) {
      const plan = policy(runner, o);
      if (plan && runner.distanceToNext <= plan.at) {
        runner.press(plan.action);
        pressed.add(o);
      }
    }
    runner.update(DT);
    if (trace && runner.pose !== previousPose) {
      trace.push({ from: previousPose, to: runner.pose, time: guard * DT, distance: runner.distance });
      previousPose = runner.pose;
    }
  }
  return runner;
}

/**
 * 无尽版模拟：跑到目标里程为止（无尽没有终点线，出局靠失误上限）。
 */
function simulateTo(policy, courseArg, targetDistance) {
  const runner = new ParkourRunner(fakeTrack(courseArg, PARKOUR_ENDLESS_CHART), null);
  const pressed = new Set();
  let guard = 0;
  while (runner.distance < targetDistance && !runner.finished && guard < 400000) {
    guard += 1;
    const o = runner.pending;
    if (o && !pressed.has(o)) {
      const plan = policy(runner, o);
      if (plan && runner.distanceToNext <= plan.at) {
        runner.press(plan.action);
        pressed.add(o);
      }
    }
    runner.update(DT);
  }
  return runner;
}

/** 该按什么键（和 runner 内部的 #actionFor 是同一条规则，这里独立写一遍
    —— 判据不该复用被测代码的实现，否则规则错了两边一起错） */
const wantKey = (o) =>
  o.type === "low" ? "slide"
    : (o.type === "block" || o.type === "swing") ? "jump"
      : (o.side < 0 ? "wallRight" : "wallLeft");

/* ── 完美玩家：每个障碍都在 3 米处按对键 ── */
const perfectTrace = [];
const perfectRun = simulate((r, o) => ({ action: wantKey(o), at: 3.0 }), course, perfectTrace);
ok(perfectRun.finished, "完美玩家能跑完全程", `${perfectRun.distance.toFixed(0)}m`);
ok(perfectRun.missed === 0, "完美玩家一个都不漏", `漏 ${perfectRun.missed} 个`);
ok(perfectRun.results.length === course.length,
  "每个障碍都被结算过一次（不多不少）",
  `${perfectRun.results.length}/${course.length}`);
ok(perfectRun.bestCombo === course.length,
  "连击不断",
  `最高 ${perfectRun.bestCombo}`);
ok(perfectRun.perfect > 0, "近距离按有 perfect 评级", `${perfectRun.perfect} 个 perfect`);

const slideEnter = perfectTrace.find((event) => event.to === "slide");
const slideExit = perfectTrace.find((event) => event.from === "slide");
ok(slideEnter && slideExit
    && slideEnter.time >= 14.25 && slideEnter.time <= 14.50
    && slideExit.time >= 14.95 && slideExit.time <= 15.15,
  "第 7 段右墙恢复后再进入完整膝滑窗口",
  slideEnter && slideExit ? `${slideEnter.time.toFixed(3)}–${slideExit.time.toFixed(3)}s` : "未进入 slide");

const swingRun = simulate((r, o) => ({ action: wantKey(o), at: 3.0 }), swingCourse);
ok(swingRun.finished && swingRun.missed === 0,
  "?swing=1 变体的抓链、断口和落地仍可完整通过",
  `漏 ${swingRun.missed}/${swingCourse.length}`);

/* ── 摆烂玩家：一个键都不按 ──
 * **这一条比上一条重要**：只验"完美玩家全过"的话，一个"永远判过"的 bug
 * 会完全静默地通过。必须有一头是失败的，判据才有分辨力。 */
const idleRun = simulate(() => null);
ok(idleRun.finished, "摆烂玩家也能跑到终点（这一关不惩罚，见 runner 的说明）");
ok(idleRun.missed > course.length * 0.8,
  "摆烂玩家几乎全漏（判定没有在放水）",
  `漏 ${idleRun.missed}/${course.length}`);
ok(idleRun.bestCombo <= 2, "摆烂玩家攒不出连击", `最高 ${idleRun.bestCombo}`);

/* ── 提前按必须有效 ──
 * 这是"不要太难"那条要求的机制保证。在窗口边缘按下，仍然要算过。
 * 跳跃姿态中的按会被滞空锁定吞掉（见 runner.press 的说明），所以
 * 策略在滞空时忍住、落地立刻补按 —— 补按点仍在 18m 窗口内，算"提前"。 */
const earlyRun = simulate((r, o) => (
  r.pose === "jump" ? null : { action: wantKey(o), at: JUDGE_WINDOW.earlyWindow - 0.5 }
));
ok(earlyRun.missed === 0,
  `提前 ${JUDGE_WINDOW.earlyWindow}m 按下仍然算过`,
  `漏 ${earlyRun.missed} 个`);
ok(earlyRun.perfect < perfectRun.perfect,
  "但提前按的评级更低（踩得准才有 perfect）",
  `早按 ${earlyRun.perfect} perfect vs 准按 ${perfectRun.perfect}`);

/* ── 按错键不该算过 ──
 * 全程按同一个键（跳），只有 block 类障碍会过。 */
const wrongRun = simulate((r, o) => ({ action: "jump", at: 3.0 }));
const jumpActionCount = stats.byType.block + stats.byType.swing;
ok(wrongRun.missed >= course.length - jumpActionCount - 2,
  "全程只按跳跃时，非路障的障碍基本都漏",
  `漏 ${wrongRun.missed}，跳跃/抓链点共 ${jumpActionCount}`);

/* ── 墙跑真的把角色送过了坑 ──
 * 单独拎出来验：这是唯一一处"判定过了但角色可能还是掉下去"的地方。 */
const wallOnly = course.filter((o) => o.type === "wall");
ok(wallOnly.length > 0, "有墙段可验");
{
  const r = new ParkourRunner(fakeTrack(), null);
  let fellCount = 0;
  const pressedSet = new Set();
  let guard = 0;
  while (!r.finished && guard < 200000) {
    guard += 1;
    const o = r.pending;
    if (o && !pressedSet.has(o) && r.distanceToNext <= 3.0) {
      r.press(wantKey(o));
      pressedSet.add(o);
    }
    const ev = r.update(DT);
    if (ev.fell) fellCount += 1;
  }
  ok(fellCount === 0, "按对键时一次都不会掉进坑里", `掉了 ${fellCount} 次`);
}

/* 反过来：不按墙跑键，必须掉下去。**这条证明坑是真的存在的** */
{
  const r = new ParkourRunner(fakeTrack(), null);
  let fellCount = 0;
  const pressedSet = new Set();
  let guard = 0;
  while (!r.finished && guard < 200000) {
    guard += 1;
    const o = r.pending;
    // 只按非墙的键
    if (o && !pressedSet.has(o) && r.distanceToNext <= 3.0 && o.type !== "wall") {
      r.press(wantKey(o));
      pressedSet.add(o);
    }
    const ev = r.update(DT);
    if (ev.fell) fellCount += 1;
  }
  ok(fellCount > 0, "反证：不按墙跑就会掉进坑（坑确实拦住了贴地跑）",
    `掉了 ${fellCount} 次`);
}

/* ═══════════════════════════════════════════════════ ④ 全程一致性 */
section("④ 全程一致性");

ok(perfectRun.distance <= perfectRun.track.total + 1e-6,
  "终点不会跑过头", `${perfectRun.distance.toFixed(1)} / ${perfectRun.track.total.toFixed(1)}`);

/* 结算里的每一项加起来必须等于障碍总数 —— 少了说明有障碍没被结算，
   多了说明有障碍被结算了两次（游标回退的经典 bug）。 */
const tally = perfectRun.perfect + perfectRun.good
  + perfectRun.results.filter((r) => r.grade === "ok").length + perfectRun.missed;
ok(tally === course.length,
  "评级计数加起来等于障碍总数（没有重复或遗漏结算）",
  `${tally} vs ${course.length}`);

ok(perfectRun.summary.rank === "S" || perfectRun.summary.rank === "A",
  "完美通关拿到 S 或 A", perfectRun.summary.rank);
ok(idleRun.summary.rank === "C", "摆烂通关拿 C", idleRun.summary.rank);

/* ═══════════════════════════════════════════════════ ⑤ 曲线路线 */
section("⑤ 曲线路线");

const minimumSkyGap = Math.min(...OVERHEAD_SLABS.map(
  (slab) => Math.abs(slab.x) - slab.width * 0.5
));
const minimumSlabUnderside = Math.min(...OVERHEAD_SLABS.map(
  (slab) => slab.y - slab.height * 0.5
));
ok(OVERHEAD_SLABS.length >= 8 && minimumSkyGap >= 3.9,
  "悬空楼板保持错层密度但不会跨中线封成连续顶棚",
  `${OVERHEAD_SLABS.length} 块 · 最窄中央天缝半宽 ${minimumSkyGap.toFixed(2)}m`);
ok(minimumSlabUnderside >= 7.8,
  "悬空楼板保持高架，不会在透视中压成连续低顶棚",
  `最低板底 ${minimumSlabUnderside.toFixed(2)}m`);
const minimumMassClearance = Math.min(...ELEVATED_MASSES.map(
  (mass) => mass.inset
));
const elevatedMinY = Math.min(...ELEVATED_MASSES.map((mass) => mass.y));
const elevatedMaxY = Math.max(...ELEVATED_MASSES.map((mass) => mass.y));
ok(ELEVATED_MASSES.length >= 14 && minimumMassClearance >= 0.75,
  "多层高架全部位于可见平台外侧，不会压进跑线",
  `${ELEVATED_MASSES.length} 段 · 最小外退 ${minimumMassClearance.toFixed(2)}m`);
ok(elevatedMinY <= 4.0 && elevatedMaxY >= 10.5,
  "侧向高架覆盖低、中、高三层，形成连续远近视差",
  `高度 ${elevatedMinY.toFixed(1)}–${elevatedMaxY.toFixed(1)}m`);

{
  let maxX = 0;
  let maxY = 0;
  let maxYaw = 0;
  for (let z = 0; z <= total; z += 2) {
    const f = sampleRoute(z);
    maxX = Math.max(maxX, Math.abs(f.x));
    maxY = Math.max(maxY, Math.abs(f.y));
    maxYaw = Math.max(maxYaw, Math.abs(f.yaw));
  }
  ok(maxX >= 8, "路线有明显左右弯折", `最大横移 ${maxX.toFixed(1)}m`);
  ok(maxY >= 2.4, "路线有明显高低变化", `最大高差 ${maxY.toFixed(1)}m`);
  ok(maxYaw >= THREE.MathUtils.degToRad(10),
    "弯道转向足够被镜头读出来", `最大转角 ${THREE.MathUtils.radToDeg(maxYaw).toFixed(1)}°`);

  const left = routePoint(-TRACK.width / 2, 0, 400);
  const right = routePoint(TRACK.width / 2, 0, 400);
  ok(Math.abs(left.distanceTo(right) - TRACK.width) < 1e-6,
    "弯道横截面仍保持 9m 跑道宽度", `${left.distanceTo(right).toFixed(2)}m`);
}

/* ═══════════════════════════════════════════════════ ⑥ 墙跑镜头 */
section("⑤b 速度层");

{
  const rushScene = new THREE.Scene();
  const rushTrack = {
    total,
    routePoint(x, y, z, out) { return out.set(x, y, z); },
  };
  const rush = new ParkourRush(rushScene, rushTrack);
  const airVertices = rush.lines.geometry.getAttribute("position").count;
  const groundVertices = rush.groundLines.geometry.getAttribute("position").count;
  ok(airVertices >= 720 && groundVertices >= 380,
    "速度层同时覆盖半空透视线与贴地近景掠线",
    `半空 ${airVertices / 2} 条 / 贴地 ${groundVertices / 2} 条`);
  ok(rush.groundLines.material.depthTest === true,
    "贴地掠线遵守场景深度，不会穿过墙体画成屏幕贴纸");
  rush.update({ pose: "run" }, 1, { wallBlend: 0, burstBlend: 0 });
  const runGroundOpacity = rush.groundLines.material.opacity;
  ok(runGroundOpacity >= 0.15 && runGroundOpacity <= 0.20
      && Math.abs(rush.intensity - RUSH_VISUALS.runIntensity) < 0.001,
    "普通跑段已有可读的近地掠过反馈，但不会使用墙跑满强度",
    `强度 ${rush.intensity.toFixed(2)} / 贴地透明度 ${runGroundOpacity.toFixed(2)}`);
  for (let i = 0; i < 45; i += 1) {
    rush.update({ pose: "wall" }, 1 / 60, { wallBlend: 1, burstBlend: 0 });
  }
  ok(rush.groundLines.material.opacity > runGroundOpacity + 0.25
      && rush.lines.material.opacity > 0.75,
    "墙跑仍会把贴地与半空速度层一起推到高潮",
    `贴地 ${rush.groundLines.material.opacity.toFixed(2)} / 半空 ${rush.lines.material.opacity.toFixed(2)}`);
}

section("⑥ 墙跑镜头");

{
  ok(PARKOUR_RUN_CLIP === "run",
    "普通奔跑复用正常场景的原始 run 动画，而不是 pk_run");
  const expectedStepPeriod = PARKOUR_RUN_SOURCE_DURATION / (PARKOUR_RUN_RATE * 2);
  ok(Math.abs(RUN_STEP_CAMERA.period - expectedStepPeriod) < 1e-9,
    "脚步声与镜头落脚拍跟随正常 run 动画的加速周期",
    `${RUN_STEP_CAMERA.period.toFixed(3)}s`);
  const camera = new ParkourCamera(16 / 9);
  const cameraRunner = {
    pose: "run",
    distance: 100,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 10; i += 1) camera.update(cameraRunner, 1 / 60, i / 60);
  ok(Math.abs(camera.bank) < 1e-4, "普通奔跑时镜头保持水平");

  const runStepHeightAt = (time) => {
    const stepCamera = new ParkourCamera(16 / 9);
    stepCamera.update({
      pose: "run",
      distance: 100,
      wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
    }, 1 / 60, time);
    return stepCamera.camera.position.y;
  };
  const stepContactHeight = runStepHeightAt(0);
  const stepReboundHeight = runStepHeightAt(RUN_STEP_CAMERA.period * 0.22);
  const nextContactHeight = runStepHeightAt(RUN_STEP_CAMERA.period);
  ok(stepReboundHeight - stepContactHeight >= 0.040
      && stepReboundHeight - stepContactHeight <= 0.060,
    "普通跑镜头按落脚拍短促下沉后回弹，而不是匀速正弦漂浮",
    `接触→回弹 ${(stepReboundHeight - stepContactHeight).toFixed(3)}m`);
  ok(Math.abs(nextContactHeight - stepContactHeight) < 1e-6,
    "跑步镜头接触拍与正常 run 动画的交替落脚严格同步",
    `周期 ${RUN_STEP_CAMERA.period.toFixed(3)}s`);

  const jumpStepA = new ParkourCamera(16 / 9);
  const jumpStepB = new ParkourCamera(16 / 9);
  const jumpStepRunner = {
    pose: "jump",
    jumpMotion: "vault",
    poseTime: 0,
    jumpDuration: VAULT_CAMERA_FX.duration,
    distance: 100,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  jumpStepA.update(jumpStepRunner, 1 / 60, 0);
  jumpStepB.update(jumpStepRunner, 1 / 60, RUN_STEP_CAMERA.period * 0.22);
  ok(Math.abs(jumpStepA.camera.position.y - jumpStepB.camera.position.y) < 1e-6,
    "跳跃、滑铲与墙跑动作不会叠加普通跑步镜头脉冲");

  cameraRunner.pose = "wall"; // normal +X = 左墙；前段教学墙只轻微侧倾
  for (let i = 0; i < 90; i += 1) camera.update(cameraRunner, 1 / 60, i / 60);
  const teachingBank = camera.bank;
  const wallCharacterX = -Math.sign(cameraRunner.wallRunner.normal.x) * TRACK.width / 2;
  const settledWallInset = Math.abs(camera.camera.position.x - wallCharacterX);
  ok(settledWallInset >= 2.8 && settledWallInset <= 3.3
      && Math.abs(settledWallInset - WALL_CAMERA_INSET) < 0.05,
    "墙跑镜头离开近墙，保留天空和前方落点",
    `内收 ${settledWallInset.toFixed(2)}m`);
  ok(Math.abs(teachingBank) < WALL_CAMERA_FX.bankRadians * 0.5,
    "前段单墙跑只轻微侧倾", `${THREE.MathUtils.radToDeg(teachingBank).toFixed(1)}°`);

  cameraRunner.distance = 140; // 9.4 秒后的连续墙间转移才进入完整滚转
  for (let i = 0; i < 90; i += 1) camera.update(cameraRunner, 1 / 60, i / 60);
  const leftBank = camera.bank;
  ok(leftBank < -WALL_CAMERA_FX.bankRadians * 0.85,
    "连续左墙转移时镜头完整向左侧倾", `${THREE.MathUtils.radToDeg(leftBank).toFixed(1)}°`);
  ok(camera.camera.fov > camera.baseFov + WALL_CAMERA_FX.fovBoost * 0.85,
    "墙跑时 FOV 明显拉宽", `${camera.camera.fov.toFixed(1)}°`);

  cameraRunner.wallRunner.normal.x = -1; // normal -X = 右墙
  for (let i = 0; i < 90; i += 1) camera.update(cameraRunner, 1 / 60, i / 60);
  ok(camera.bank > WALL_CAMERA_FX.bankRadians * 0.85,
    "右墙跑时镜头向右侧倾", `${THREE.MathUtils.radToDeg(camera.bank).toFixed(1)}°`);

  cameraRunner.pose = "run";
  for (let i = 0; i < 150; i += 1) camera.update(cameraRunner, 1 / 60, i / 60);
  ok(Math.abs(camera.bank) < THREE.MathUtils.degToRad(0.2)
      && Math.abs(camera.camera.fov - camera.baseFov) < 0.2,
  "离墙后镜头和 FOV 平滑回正",
  `侧倾 ${THREE.MathUtils.radToDeg(camera.bank).toFixed(2)}° · FOV ${camera.camera.fov.toFixed(2)}°`);

  const slideCamera = new ParkourCamera(16 / 9);
  const slideRunner = {
    pose: "slide",
    distance: 185,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) slideCamera.update(slideRunner, 1 / 60, i / 60);
  ok(slideCamera.camera.position.y < 0.90,
    "滑铲镜头会降到 0.95m 低梁的底面以下",
    `镜头高 ${slideCamera.camera.position.y.toFixed(2)}m`);

  const dashCamera = new ParkourCamera(16 / 9);
  const dashRunner = {
    pose: "slide",
    slideMotion: "dash",
    distance: dashObstacle.start,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) dashCamera.update(dashRunner, 1 / 60, i / 60);
  ok(dashCamera.camera.position.y > slideCamera.camera.position.y + 0.20
      && dashCamera.camera.position.y < 1.35,
    "参考膝滑采用贴肩机位而不是贴地低梁机位",
    `膝滑 ${dashCamera.camera.position.y.toFixed(2)}m / 低梁 ${slideCamera.camera.position.y.toFixed(2)}m`);
  const dashBack = dashRunner.distance - dashCamera.camera.position.z;
  ok(dashBack >= 0.48 && dashBack <= 0.72,
    "膝滑贴肩镜头进入参考的半身近景，同时不穿进角色模型",
    `髋后 ${dashBack.toFixed(2)}m`);

  const dashLeadCamera = new ParkourCamera(16 / 9);
  const dashLeadRunner = {
    pose: "run",
    distance: dashObstacle.start,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) dashLeadCamera.update(dashLeadRunner, 1 / 60, i / 60);
  ok(dashLeadCamera.camera.position.x < -1.05,
    "膝滑镜头提前预压到参考侧，角色会穿过画面左前景而非镜像到右侧",
    `预压横移 ${dashLeadCamera.camera.position.x.toFixed(2)}m`);

  const heroWallCamera = new ParkourCamera(16 / 9);
  const heroWallRunner = {
    pose: "wall",
    distance: terminalWalls[0].start,
    activeWall: { cameraStyle: "heroSide" },
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) heroWallCamera.update(heroWallRunner, 1 / 60, i / 60);
  const heroLongitudinalGap = heroWallRunner.distance - heroWallCamera.camera.position.z;
  const heroForward = new THREE.Vector3();
  heroWallCamera.camera.getWorldDirection(heroForward);
  ok(Math.abs(heroLongitudinalGap - HERO_WALL_CAMERA.back) < 0.05
      && Math.abs(heroForward.x) > Math.abs(heroForward.z) * 2,
    "末段英雄镜头横向望向墙面，让墙成为背景而非画面边条",
    `纵向后置 ${heroLongitudinalGap.toFixed(2)}m / 朝向 x:z=${Math.abs(heroForward.x / heroForward.z).toFixed(1)}`);

  const wallExitCamera = new ParkourCamera(16 / 9);
  const wallExitRunner = {
    pose: "wallExit",
    poseTime: WALL_EXIT_CAMERA.duration * 0.5,
    distance: 150,
    lateralPosition: 3.2,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) wallExitCamera.update(wallExitRunner, 1 / 60, i / 60);
  const wallExitBack = wallExitRunner.distance - wallExitCamera.camera.position.z;
  ok(wallExitBack >= 1.50 && wallExitBack <= 1.80,
    "离墙横翻中段会扑近镜头放大主体，而非等距离平移",
    `角色后方 ${wallExitBack.toFixed(2)}m`);
  const exitHipNdc = new THREE.Vector3(wallExitRunner.lateralPosition, 1.8, wallExitRunner.distance)
    .project(wallExitCamera.camera);
  ok(Math.abs(exitHipNdc.x) <= 0.05,
    "离墙镜头跟随角色真实横移，翻身主体保持画面中央",
    `髋部 NDC x=${exitHipNdc.x.toFixed(3)}`);
  ok(exitHipNdc.y >= 0.08 && exitHipNdc.y <= 0.24,
    "离墙翻身主体位于画面中线上方，保留前方落点",
    `髋部 NDC y=${exitHipNdc.y.toFixed(3)}`);

  const heroRecoveryCamera = new ParkourCamera(16 / 9);
  const heroRecoveryRunner = {
    pose: "wallExit",
    poseTime: WALL_EXIT_CAMERA.duration,
    distance: 250,
    lateralPosition: 0,
    activeWall: { cameraStyle: "heroSide" },
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 30; i += 1) {
    heroRecoveryCamera.update(heroRecoveryRunner, 1 / 60, i / 60);
  }
  heroRecoveryRunner.pose = "run";
  heroRecoveryRunner.activeWall = null;
  heroRecoveryCamera.update(heroRecoveryRunner, 1 / 60, 0.5);
  const recoveryLandingBack = heroRecoveryRunner.distance
    - heroRecoveryCamera.camera.position.z;
  ok(recoveryLandingBack >= 3.35 && recoveryLandingBack <= 4.15,
    "末段横翻落地先保持中近景，不会一帧跳回普通远追",
    `落地髋后 ${recoveryLandingBack.toFixed(2)}m`);
  for (let i = 0; i < 36; i += 1) {
    heroRecoveryCamera.update(heroRecoveryRunner, 1 / 60, 0.5 + (i + 1) / 60);
  }
  const recoveryReleasedBack = heroRecoveryRunner.distance
    - heroRecoveryCamera.camera.position.z;
  ok(recoveryReleasedBack >= 6.55 && recoveryReleasedBack <= 7.15
      && recoveryReleasedBack > recoveryLandingBack + HERO_EXIT_RECOVERY.back * 0.9,
    "末段落地近景在约 0.6 秒内连续退回，不会撞上下一面墙的构图",
    `落地→退回 ${recoveryLandingBack.toFixed(2)}m → ${recoveryReleasedBack.toFixed(2)}m`);

  const vaultCamera = new ParkourCamera(16 / 9);
  const vaultRunner = {
    pose: "jump",
    jumpMotion: "vault",
    poseTime: 0,
    jumpDuration: VAULT_CAMERA_FX.duration,
    distance: 18,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) vaultCamera.update(vaultRunner, 1 / 60, i / 60);
  ok(Math.abs(vaultCamera.camera.position.x) <= 0.08,
    "跨台镜头保持中线，不再把角色甩到画面一侧",
    `横移 ${vaultCamera.camera.position.x.toFixed(2)}m`);
  ok(vaultCamera.camera.position.y > 2.20,
    "跨台镜头略抬高，台沿与收腿同时可见",
    `镜头高 ${vaultCamera.camera.position.y.toFixed(2)}m`);
  const vaultApproachBack = vaultRunner.distance - vaultCamera.camera.position.z;
  ok(vaultApproachBack >= 6.80 && vaultApproachBack <= 7.00,
    "快速翻台起手已从普通远景推进，但不会在接触前贴进障碍",
    `髋后 ${vaultApproachBack.toFixed(2)}m`);
  const vaultPeakCamera = new ParkourCamera(16 / 9);
  const vaultPeakRunner = { ...vaultRunner, poseTime: VAULT_CAMERA_FX.duration * 0.5 };
  for (let i = 0; i < 45; i += 1) vaultPeakCamera.update(vaultPeakRunner, 1 / 60, i / 60);
  const vaultPeakBack = vaultPeakRunner.distance - vaultPeakCamera.camera.position.z;
  ok(vaultPeakBack >= 5.45 && vaultPeakBack <= 5.65,
    "快速翻台手撑收膝阶段扑近镜头，人物不再缩成远处小点",
    `髋后 ${vaultPeakBack.toFixed(2)}m`);

  const climbCamera = new ParkourCamera(16 / 9);
  const climbRunner = {
    pose: "jump",
    jumpMotion: "climb",
    poseTime: 0,
    jumpDuration: CLIMB_TIME,
    distance: 18,
    footHeight: 0,
    wallRunner: { normal: new THREE.Vector3(1, 0, 0) },
  };
  for (let i = 0; i < 45; i += 1) climbCamera.update(climbRunner, 1 / 60, i / 60);
  const climbApproachBack = climbRunner.distance - climbCamera.camera.position.z;
  ok(climbApproachBack >= 6.80 && climbApproachBack <= 6.90,
    "首次攀越起手保留完整台沿与接触预备",
    `髋后 ${climbApproachBack.toFixed(2)}m`);
  ok(climbCamera.camera.position.y < vaultCamera.camera.position.y - 0.20,
    "首次攀越镜头低于快速跨台，台沿保持在画面高位",
    `攀越 ${climbCamera.camera.position.y.toFixed(2)}m / 跨台 ${vaultCamera.camera.position.y.toFixed(2)}m`);

  const climbPeakCamera = new ParkourCamera(16 / 9);
  const climbPeakRunner = {
    ...climbRunner,
    poseTime: CLIMB_TIME * 0.62,
    footHeight: 1.30,
  };
  for (let i = 0; i < 45; i += 1) climbPeakCamera.update(climbPeakRunner, 1 / 60, i / 60);
  const climbPeakBack = climbPeakRunner.distance - climbPeakCamera.camera.position.z;
  ok(climbPeakBack >= 5.70 && climbPeakBack <= 5.85,
    "首次攀越手撑收膝阶段向人物推进，主体不会缩在宽台后方",
    `髋后 ${climbPeakBack.toFixed(2)}m`);
  ok(climbPeakCamera.camera.position.y > climbCamera.camera.position.y + 0.90
      && climbPeakCamera.camera.position.y < 3.30,
    "攀越过沿时镜头随髋部抬升，宽台不会再吞掉角色",
    `接近 ${climbCamera.camera.position.y.toFixed(2)}m → 过沿 ${climbPeakCamera.camera.position.y.toFixed(2)}m`);
  const climbHipNdc = new THREE.Vector3(0, 1.5 + 1.30 * CLIMB_VISUAL_LIFT, climbPeakRunner.distance)
    .project(climbPeakCamera.camera);
  ok(climbPeakCamera.camera.position.x < CLIMB_CAMERA_FX.orbitX * 0.82
      && climbHipNdc.x >= 0.04 && climbHipNdc.x <= 0.28,
    "手撑过沿后镜头向左侧绕，角色进入画面右半而不是始终锁死正中",
    `镜头 x=${climbPeakCamera.camera.position.x.toFixed(2)}m / 髋部 NDC x=${climbHipNdc.x.toFixed(3)}`);
}

/* ═══════════════════════════════════════════════════ ⑦ 反证 */
section("⑦ 反证（判据自身的分辨力）");

/* 故意造一份"障碍重叠"的谱面，第 ① 组的重叠判据必须抓到它。
   不做这一步的话，一个恒为 0 的重叠计数会永远通过。 */
{
  const broken = [
    { type: "block", start: 10, end: 20, length: 10, side: 0, x: 0, clearance: 1, action: "jump", phrase: "假" },
    { type: "low", start: 15, end: 25, length: 10, side: 0, x: 0, clearance: 1, action: "slide", phrase: "假" },
  ];
  let detected = 0;
  for (let i = 1; i < broken.length; i += 1) {
    if (broken[i].start < broken[i - 1].end - 1e-9) detected += 1;
  }
  ok(detected === 1, "反证：重叠判据能抓到人为造的重叠", `抓到 ${detected} 处`);
}

/* 故意把墙的碰撞体挪到走廊外面，findWall 必须找不到。
   这一条防的是"判据其实什么都没在验"。 */
{
  const bad = [{ kind: "box", x: 40, z: 10, hx: 0.25, hz: 8, yaw: 0 }];
  const pos = new THREE.Vector3(-3.5, 0, 10);
  const found = findWall(bad, pos, new THREE.Vector3(0, 0, 1));
  ok(found === null, "反证：墙挪到 40m 外时 findWall 找不到它");
}

/* ═══════════════════════════════════════════════════ ⑧ 无尽 */
section("⑧ 无尽模式");

/* 开场一致性：无尽谱面与参考谱面逐障碍相等（开场 816m 逐米一致）。 */
const endlessBase = buildCourse(PARKOUR_ENDLESS_CHART);
ok(endlessBase.length === course.length
    && endlessBase.every((o, i) => JSON.stringify(o) === JSON.stringify(course[i])),
  "无尽谱面的开场与参考谱面（276m）逐障碍一致", `${endlessBase.length} 件`);

const genA = createEndlessGenerator();
const genB = createEndlessGenerator();
genA.ensureTo(3000);
genB.ensureTo(3000);
const genCourse = genA.course;
const generated = genCourse.slice(course.length);
ok(generated.length > 100,
  "生成器能按需续出长谱面",
  `生成段 ${generated.length} 件 / 已续到 ${genA.head.toFixed(0)}m`);
ok(genA.course.length === genB.course.length
    && genA.course.every((o, i) => JSON.stringify(o) === JSON.stringify(genB.course[i])),
  "同种子两次生成逐条相等（R 重开是同一条赛道）");

/* 接续：第一个生成障碍与参考赛道末墙（276m）之间留出反应距离。 */
const lastAuth = course[course.length - 1];
ok(generated.length && generated[0].start - lastAuth.end >= ENDLESS_REACT_FLOOR.meters,
  "生成段与参考段无缝接续且留出反应距离",
  `${(generated[0]?.start - lastAuth.end).toFixed(1)}m`);

/* 生成段不变量。 */
{
  let overlaps = 0;
  let minGap = Infinity;
  let minGapFloor = 0;
  let sameSidePairs = 0;
  for (let i = 1; i < generated.length; i += 1) {
    if (generated[i].start < generated[i - 1].end - 1e-9) overlaps += 1;
    const gap = generated[i].start - generated[i - 1].end;
    if (gap < minGap) {
      minGap = gap;
      minGapFloor = Math.max(
        ENDLESS_REACT_FLOOR.meters,
        ENDLESS_REACT_FLOOR.seconds * endlessSpeed(generated[i].start)
      );
    }
    if (generated[i].type === "wall" && generated[i - 1].type === "wall"
      && generated[i].side === generated[i - 1].side) sameSidePairs += 1;
  }
  ok(overlaps === 0, "生成段障碍互不重叠", `${overlaps} 处重叠`);
  ok(minGap >= minGapFloor,
    "生成段最紧间距满足随速度放大的反应底线",
    `${minGap.toFixed(1)}m / 底线 ${minGapFloor.toFixed(1)}m`);
  ok(sameSidePairs === 0,
    "生成段相邻墙永不同侧（镜像翻边生效）", `${sameSidePairs} 对`);
}

/* 生成段坑不压到低梁/路障（否则它们浮在虚空里）。 */
{
  let clash = 0;
  const genPits = pitsOf(genCourse);
  for (const o of genCourse) {
    if (o.type === "wall" || o.type === "swing") continue;
    for (const p of genPits) {
      if (o.start < p.end && o.end > p.start) clash += 1;
    }
  }
  ok(clash === 0, "生成段坑不压到低梁/路障", `${clash} 处`);
}

const genTypes = new Set(generated.map((o) => o.type));
ok(genTypes.has("wall") && genTypes.has("low") && genTypes.has("block"),
  "生成段三种障碍都在", [...genTypes].join(" / "));
ok(!genTypes.has("swing"), "生成段不含荡链（独立变体机制）");

/* 速度 / 休止 / 评级纯函数。 */
{
  let monotonic = true;
  let prev = endlessSpeed(0);
  for (let d = 100; d <= 4000; d += 100) {
    const v = endlessSpeed(d);
    if (v < prev) monotonic = false;
    prev = v;
  }
  ok(endlessSpeed(0) === 14 && endlessSpeed(499) === 14 && endlessSpeed(500) === 15
      && endlessSpeed(2500) === 19 && endlessSpeed(4000) === 20 && monotonic,
    "速度递进：14 起步、每 500m +1、封顶 20、单调不减",
    `0→${endlessSpeed(0)} 500→${endlessSpeed(500)} 2500→${endlessSpeed(2500)} 4000→${endlessSpeed(4000)}`);
  ok(endlessRest(276) === 20 && Math.abs(endlessRest(1800) - 10) < 1e-9
      && endlessRest(5000) === 10 && endlessRest(1000) < 20 && endlessRest(1000) > 10,
    "休止递进：276m 处 20m 收到 1800m 处 10m 并恒定",
    `276→${endlessRest(276)} 1000→${endlessRest(1000).toFixed(1)} 1800→${endlessRest(1800)}`);
  ok(endlessRank(300) === "C" && endlessRank(400) === "B"
      && endlessRank(700) === "A" && endlessRank(1000) === "S",
    "无尽评级档按距离划分（1km 即满分）", "C < 400 ≤ B < 700 ≤ A < 1000 ≤ S");
}

/* 完美玩家：0 漏满血一路跑到 1km 胜利线过关。 */
const endlessPerfect = simulateTo((r, o) => ({ action: wantKey(o), at: 3.0 }), genA.course, 1500);
ok(endlessPerfect.finished && endlessPerfect.outReason === "win"
    && Math.abs(endlessPerfect.distance - ENDLESS_WIN_DISTANCE) < 1e-6,
  "完美玩家跑到 1km 胜利线过关（不被血条打断）",
  `${endlessPerfect.distance.toFixed(0)}m · ${endlessPerfect.outReason}`);
ok(endlessPerfect.missed === 0 && endlessPerfect.hp === PARKOUR_MAX_HP,
  "完美玩家 0 漏满血（perfect 不回血也不扣血）",
  `漏 ${endlessPerfect.missed} · HP ${endlessPerfect.hp}`);

/* 摆烂玩家：漏判/掉坑把血扣光 → 死亡。 */
const endlessIdle = simulateTo(() => null, genA.course, 1500);
ok(endlessIdle.finished && endlessIdle.outReason === "hp" && endlessIdle.hp === 0,
  "摆烂玩家血扣光死亡出局", `HP ${endlessIdle.hp} · ${endlessIdle.outReason}`);
ok(endlessIdle.distance > 0 && endlessIdle.distance < 400,
  "死亡里程合理（一面墙的掉坑+漏判只扣一次血，不会双倍速死）",
  `${endlessIdle.distance.toFixed(0)}m`);

/* 胜利线精确性：完美玩家推过 1km + 60m，距离必须恰好夹在 1km。 */
const endlessWin = simulateTo((r, o) => ({ action: wantKey(o), at: 3.0 }), genA.course, ENDLESS_WIN_DISTANCE + 60);
ok(endlessWin.finished && endlessWin.outReason === "win"
    && Math.abs(endlessWin.distance - ENDLESS_WIN_DISTANCE) < 1e-6,
  "胜利距离恰好夹在 1km", `${endlessWin.distance.toFixed(0)}m · ${endlessWin.outReason}`);

/* 血条数值：good 扣 3、miss 扣 20、perfect 回 4、无敌期不吃第二下。 */
{
  /* 去重：一面没按的墙 = 掉坑扣 20 + 漏判去重，总扣 20。 */
  const wall = course.find((o) => o.type === "wall");
  const r = new ParkourRunner(fakeTrack(course, PARKOUR_ENDLESS_CHART), null);
  r.distance = wall.start - 5;
  r.cursor = course.indexOf(wall);
  let guard = 0;
  while (!r.finished && r.distance < wall.end + 20 && guard < 5000) {
    guard += 1;
    r.update(DT);
  }
  ok(r.results.filter((res) => res.miss).length === 1
      && r.hp === PARKOUR_MAX_HP - PARKOUR_DMG_FALL,
    "同一面墙的掉坑+漏判只扣一次血（20）",
    `HP ${r.hp} · 漏判 ${r.results.filter((res) => res.miss).length}`);

  /* 无敌窗口：连续两次快速扣血只吃第一下。生成段找一对非墙障碍
     （净距远小于 1.2s×速度），连续漏判两次 —— 第二次被无敌挡掉。 */
  let pairIndex = -1;
  for (let i = 0; i < genCourse.length - 1; i += 1) {
    const a = genCourse[i];
    const b = genCourse[i + 1];
    if (a.type !== "wall" && b.type !== "wall"
      && b.start - a.end < PARKOUR_INVINCIBLE * endlessSpeed(a.start) - 1) {
      pairIndex = i;
      break;
    }
  }
  ok(pairIndex >= 0, "生成段存在一对紧凑的非墙障碍可测无敌窗口");
  if (pairIndex >= 0) {
    const r2 = new ParkourRunner(fakeTrack(genA.course, PARKOUR_ENDLESS_CHART), null);
    r2.cursor = pairIndex;
    r2.distance = genCourse[pairIndex].start + 2.0;   // 漏判第一下：扣 20、进无敌
    r2.update(DT);
    const hpAfterFirst = r2.hp;
    r2.distance = genCourse[pairIndex + 1].start + 2.0; // 漏判第二下：无敌期内
    r2.update(DT);
    ok(hpAfterFirst === PARKOUR_MAX_HP - PARKOUR_DMG_MISS && r2.hp === hpAfterFirst,
      "无敌窗口内不吃第二次伤害", `HP ${hpAfterFirst} → ${r2.hp}`);
    ok(r2.invincible > 0 && r2.invincible <= PARKOUR_INVINCIBLE,
      "受伤后进入无敌窗口", `${r2.invincible.toFixed(2)}s`);
  }
}

/* 滞空锁定 + 空中按 ↓ 快速落地（用户实测：跳起来落地前不能切动作，
   除了 ↓；按 ↓ 是快速落地技巧）。 */
{
  const r = new ParkourRunner(fakeTrack(course, PARKOUR_ENDLESS_CHART), null);
  const block = course.find((o) => o.type === "block");
  r.distance = block.start - 2;
  r.cursor = course.indexOf(block);
  r.press("jump");
  for (let i = 0; i < 90 && r.pose !== "jump"; i += 1) r.update(DT);
  ok(r.pose === "jump", "按 ↑ 起跳进入滞空");
  r.press("jump");
  r.update(DT);
  r.press("wallLeft");
  r.update(DT);
  ok(r.pose === "jump" && r.intent === null,
    "滞空中再按 ↑/← 被吞掉（落地前不能切换动作）",
    `pose=${r.pose} · intent=${r.intent ?? "null"}`);
  r.press("slide");
  r.update(DT);
  ok(r.pose === "slide" && r.footHeight === 0,
    "空中按 ↓ 立即落地进滑铲（唯一滞空取消出口）",
    `pose=${r.pose} · footHeight=${r.footHeight.toFixed(2)}`);
}

/* 墙-墙净距下限与恢复时长同源。 */
ok(Math.abs(ENDLESS_WALL_RECOVERY_SECONDS - PARKOUR_WALLRUN.dropTime) < 1e-9,
  "生成器的离墙恢复时长与 WallRunner 的 dropTime 同源",
  `${ENDLESS_WALL_RECOVERY_SECONDS}s`);
{
  /* 只验**生成段**：参考段的 12m 末段墙距是逐帧还原视频的锁定量
     （verify ① 有专门断言），不适用落地规则。 */
  let worst = 0;
  let worstDetail = "";
  for (let i = course.length + 1; i < genCourse.length; i += 1) {
    const a = genCourse[i - 1];
    const b = genCourse[i];
    if (a.type !== "wall" || b.type !== "wall") continue;
    const gap = b.start - a.end;
    const floor = ENDLESS_WALL_RECOVERY_SECONDS * endlessSpeed(b.start) + 2;
    if (gap - floor < worst) { worst = gap - floor; worstDetail = `${gap.toFixed(1)}m / 下限 ${floor.toFixed(1)}m`; }
  }
  ok(worst >= -1e-6,
    "生成段每面墙的净距 ≥ 离墙落地距离 + 2m（先落地再进下一面墙）",
    `最紧 ${worstDetail}`);
}

/* 路线延伸：生成段有界、连续、可读。 */
{
  let maxX = 0;
  let maxY = 0;
  let maxYaw = 0;
  let maxPitch = 0;
  let maxYawStep = 0;
  let prevYaw = null;
  let finite = true;
  for (let z = 800; z <= 3000; z += 2) {
    const f = sampleRoute(z);
    if (!Number.isFinite(f.x + f.y + f.yaw + f.pitch)) finite = false;
    maxX = Math.max(maxX, Math.abs(f.x));
    maxY = Math.max(maxY, Math.abs(f.y));
    maxYaw = Math.max(maxYaw, Math.abs(f.yaw));
    maxPitch = Math.max(maxPitch, Math.abs(f.pitch));
    if (prevYaw !== null) maxYawStep = Math.max(maxYawStep, Math.abs(f.yaw - prevYaw));
    prevYaw = f.yaw;
  }
  ok(finite && maxX <= 12 && maxY <= 6,
    "无尽路线横向/纵向漂移有界（不会螺旋跑丢）",
    `|x|≤${maxX.toFixed(1)}m · |y|≤${maxY.toFixed(1)}m`);
  ok(maxYaw <= THREE.MathUtils.degToRad(26) && maxPitch <= THREE.MathUtils.degToRad(8),
    "无尽弯道/起伏幅度可读，不超过作者段上限",
    `转角 ${THREE.MathUtils.radToDeg(maxYaw).toFixed(1)}° · 俯仰 ${THREE.MathUtils.radToDeg(maxPitch).toFixed(1)}°`);
  ok(maxYawStep <= THREE.MathUtils.degToRad(8),
    "路线逐米连续（2m 采样间隔内转角不跳变）",
    `最大步进 ${THREE.MathUtils.radToDeg(maxYawStep).toFixed(2)}°`);
}

/* ═══════════════════════════════════════════════════ 结果 */
console.log("");
if (FAIL.length) {
  console.log(`✗ ${FAIL.length} 项未通过：`);
  for (const f of FAIL) console.log(`   · ${f}`);
  process.exit(1);
}
console.log("✓ 跑酷关全部通过（谱面 + 几何 + 判定 + 全程 + 曲线路线 + 墙跑镜头 + 无尽 + 2 组反证）");
