/**
 * 无头跑一遍导入技能的完整生命周期。
 *
 * ── 为什么要它 ──
 * 十个技能的能力类、程序化几何、材质和粒子全部来自上游（Three.js 0.185），
 * 而本项目是 0.179。语法检查和 vite build 只能证明「能打包」，证明不了
 * 「构造得出来、跑得完、收得干净」。这三件事只有真正 spawn 一次才知道。
 *
 * 不需要 WebGL：three 的几何/材质构造和 Ability 的状态机都是纯 CPU 的，
 * 只有真正 render 才需要 GL 上下文。所以这个脚本在 node 里就能跑。
 *
 * 判据（全部是客观量，不靠肉眼）：
 *   1. 十个技能都能 spawn，不抛异常
 *   2. 每个都能在合理时间内走完 travel → impact → fade → done
 *   3. 走完之后活动数归零，灯池归还（否则连放几次就没灯了）
 *   4. clear() 之后场景里不留活动对象
 *
 * 用法: node scripts/verify-casting-runtime.mjs
 */

import * as THREE from "three";
import { ImportedCasting } from "../src/casting/bridge/ImportedCasting.js";
import { LINEAR_SKILLS, AVATAR_SKILLS } from "../src/casting/bridge/skills.js";

const DT = 1 / 60;
/** 单个技能最多跑多少秒还没结束就算它卡住了。Beam 的 charge+lifetime 最长。 */
const MAX_SECONDS = 30;

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 400);
camera.position.set(0, 6, 10);
camera.lookAt(0, 1, 0);

/* 深度贴图给一张真的：材质要 sampler2D，null 在构造期不报错但不真实。 */
const depthTexture = new THREE.DepthTexture(64, 64);

let casting;
try {
  casting = new ImportedCasting({ scene, camera, depthTexture });
  casting.setViewport(1280, 720, 1);
} catch (error) {
  console.error("✗ ImportedCasting 构造失败：", error);
  process.exit(1);
}
check("桥接层构造成功", true, `场景对象 ${scene.children.length} 个`);

/** 跑到这个 manager 的活动列表清空，返回用了多少秒 */
function runUntilIdle(manager, label) {
  let t = 0;
  while (manager.active.length > 0 && t < MAX_SECONDS) {
    casting.update(DT, { time: t });
    t += DT;
  }
  // 再多跑几帧，让贴花/爆发/粒子的收尾也走完
  for (let i = 0; i < 30; i += 1) {
    casting.update(DT, { time: t });
    t += DT;
  }
  const finished = manager.active.length === 0;
  check(`${label} 走完整个生命周期`, finished, `${t.toFixed(2)}s`);
  return t;
}

/* ── 1. 六个直线/区域技能 ── */
console.log("");
console.log("── Linear（origin, direction, distance）──");
const origin = new THREE.Vector3(0, 0, 0);
const direction = new THREE.Vector3(0, 0, 1);

for (const skill of LINEAR_SKILLS) {
  let ability = null;
  try {
    ability = casting.castLinear(origin, direction, Math.min(skill.range, 12), skill.id);
  } catch (error) {
    check(`${skill.id} spawn`, false, String(error?.message ?? error));
    continue;
  }
  check(
    `${skill.id.padEnd(8)} spawn`,
    Boolean(ability) && ability.element === skill.id,
    `${skill.label} · phase ${ability?.phase}`
  );
  runUntilIdle(casting.linear, `${skill.id.padEnd(8)}`);
}

/* ── 2. 四个轨迹技能 ── */
console.log("");
console.log("── Avatar（CatmullRomCurve3）──");
const curve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(2.5, 0, 3),
  new THREE.Vector3(1, 0, 6.5),
  new THREE.Vector3(-2, 0, 9),
]);
curve.arcLengthDivisions = 128;

for (const skill of AVATAR_SKILLS) {
  let ability = null;
  try {
    ability = casting.castPath(curve, skill.id);
  } catch (error) {
    check(`${skill.id} spawn`, false, String(error?.message ?? error));
    continue;
  }
  check(
    `${skill.id.padEnd(8)} spawn`,
    Boolean(ability) && ability.element === skill.id,
    `${skill.label} · 路径长 ${curve.getLength().toFixed(2)}m`
  );
  runUntilIdle(casting.avatar, `${skill.id.padEnd(8)}`);
}

/* ── 3. 灯池必须归还 ──
 * 每次 spawn 都 acquire 一盏，destroy 时 release。漏一盏，连放六次就没灯了，
 * 而症状是「后面的技能突然不发光」—— 非常难从画面上倒推。 */
console.log("");
const leakedLinear = casting.linearLights.lights.filter((e) => e.inUse).length;
const leakedAvatar = casting.avatarLights.lights.filter((e) => e.inUse).length;
check("Linear 灯池已全部归还", leakedLinear === 0, `占用 ${leakedLinear}/${casting.linearLights.lights.length}`);
check("Avatar 灯池已全部归还", leakedAvatar === 0, `占用 ${leakedAvatar}/${casting.avatarLights.lights.length}`);

/* ── 4. 并发上限 ──
 * 上游按类型池化，全局最多 4（linear）/ 8（avatar）个活动技能。
 * 连放 12 次必须被截住，否则场景会无界增长。 */
console.log("");
for (let i = 0; i < 12; i += 1) casting.castLinear(origin, direction, 10, "ice");
check("Linear 并发被上限截住", casting.linear.active.length <= 4, `活动 ${casting.linear.active.length}`);
for (let i = 0; i < 12; i += 1) casting.castPath(curve, "fire");
check("Avatar 并发被上限截住", casting.avatar.active.length <= 8, `活动 ${casting.avatar.active.length}`);

/* ── 5. clear() 收干净 ── */
casting.clear();
check("clear() 后无活动技能", casting.linear.active.length === 0 && casting.avatar.active.length === 0);
check(
  "clear() 后灯池归零",
  casting.linearLights.lights.every((e) => !e.inUse) && casting.avatarLights.lights.every((e) => !e.inUse)
);

/* ── 6. 事件桥：伤害层要靠它，不能是空的 ── */
console.log("");
const events = [];
events.push(...casting.update(DT, { time: 0 }));
casting.castLinear(origin, direction, 10, "thunder");
const castEvents = casting.update(DT, { time: DT });
check(
  "cast 会发出可供伤害层消费的事件",
  castEvents.length === 1 && castEvents[0].type === "cast" && Boolean(castEvents[0].castId),
  `${castEvents.length} 条 · castId ${castEvents[0]?.castId ?? "—"}`
);
casting.clear();

/* ── 7. dispose 不抛 ── */
try {
  casting.dispose();
  check("dispose() 干净退出", true);
} catch (error) {
  check("dispose() 干净退出", false, String(error?.message ?? error));
}

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 十个导入技能全部可 spawn、可跑完、可回收");
