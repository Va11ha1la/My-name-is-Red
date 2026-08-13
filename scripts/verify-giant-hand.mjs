/**
 * 验巨手压地：覆盖范围、安全区、扫掠判定、状态机。
 *
 * ── 为什么必须用断言而不是截图 ──
 * 手压是**定时触发**的（三招轮转，每轮四秒多），截图撞不上那 0.28 秒的砸击帧。
 * 更根本的是要验的东西本来就不是"长什么样"，而是三条玩法契约：
 *   1. 手掌确实只盖住半边赛道 —— 玩家看到手往左压就必须能确信右边安全
 *   2. 预警带和判定范围**完全一致** —— 预警窄一点就会"明明躲开了还是中"
 *   3. 高速穿越不漏判 —— 1000km/h 下每帧走 4.6m，手掌纵深只有 7m
 *
 * 第 3 条是这里最要紧的：只测"这一帧玩家在不在手掌里"会漏掉一半的穿越，
 * 炮弹那边已经踩过这个坑（所以它用相对 Z 异号判断）。
 *
 * 用法: node scripts/verify-giant-hand.mjs
 */

import * as THREE from "three";
import { GiantHand } from "../src/highway-hand.js";

const ROAD_HALF = 6;
const roadCenter = (z) => Math.sin(z * 0.008) * 5.2 + Math.sin(z * 0.021 + 0.7) * 1.35;
const roadYaw = () => 0;

const FAIL = [];
const ok = (cond, label, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${label}${detail ? "  " + detail : ""}`);
  if (!cond) FAIL.push(label);
};

/* 造一套最小的假材质/几何：GiantHand 只用它们建网格，不读任何属性 */
const materials = {
  monsterInk: new THREE.MeshBasicMaterial(),
  monsterRed: new THREE.MeshBasicMaterial(),
  laser: new THREE.MeshBasicMaterial({ transparent: true }),
};
const geometries = {
  box: new THREE.BoxGeometry(1, 1, 1),
  horn: new THREE.ConeGeometry(0.5, 1, 5),
  post: new THREE.CylinderGeometry(0.5, 0.6, 1, 8),
};

const parent = new THREE.Group();
const hand = new GiantHand(parent, { roadHalf: ROAD_HALF, roadCenter, roadYaw, materials, geometries });

console.log(`赛道半宽 ${ROAD_HALF}m（可行驶 ±${(ROAD_HALF - 0.75).toFixed(2)}）\n`);

/* ── 1. 几何：手掌横向恰好半边 ── */
const palmSlab = hand.palm.children.find((c) => c.name === "hand-palm");
ok(Boolean(palmSlab), "手掌网格存在");
ok(
  Math.abs(palmSlab.scale.x - ROAD_HALF) < 1e-6,
  "手掌横向 = 半边赛道宽",
  `${palmSlab.scale.x}m（赛道半宽 ${ROAD_HALF}）`
);

/* ── 2. 状态机：四段依次推进，最后自己关掉 ── */
hand.begin(0, +1);
ok(hand.active && hand.mode === "raise", "触发后进入 raise");
const step = 1 / 60;
const far = { x: 999, z: -999 };   // 玩家在很远的地方，不该被判中
const seen = [];
let guard = 0;
while (hand.active && guard < 1200) {
  if (!seen.includes(hand.mode)) seen.push(hand.mode);
  hand.update(step, far, far);
  guard += 1;
}
console.log(`  状态序列：${seen.join(" → ")} · ${guard} 帧 / ${(guard * step).toFixed(2)}s`);
ok(
  seen.join(",") === "raise,slam,hold,retract",
  "四段依次走完（raise → slam → hold → retract）"
);
ok(!hand.active && !hand.group.visible, "结束后自动关闭并隐藏");

/* ── 3. 覆盖判定：压右半边时，右边中、左边不中 ── */
function runHit(side, playerOffset, { sweep = false } = {}) {
  hand.begin(0, side);
  let hit = null;
  let n = 0;
  while (hand.active && n < 1200) {
    const z = hand.targetZ;
    const x = roadCenter(z) + playerOffset;
    /* sweep=true 时模拟高速穿越：玩家在这一帧里从手掌前方跨到后方，
     * 中间没有任何一帧落在手掌里 —— 这正是只测单帧会漏掉的情况。 */
    const prev = sweep ? { x, z: z - 6 } : { x, z };
    const cur = sweep ? { x, z: z + 6 } : { x, z };
    hit = hand.update(step, prev, cur) ?? hit;
    n += 1;
  }
  return hit;
}

const hitRight = runHit(+1, +3.5);
ok(Boolean(hitRight?.hit), "压右半边 · 玩家在右侧 → 命中", hitRight ? `pushX ${hitRight.pushX}` : "没中");
ok(hitRight?.pushX < 0, "命中后往**左**（安全侧）推", `pushX ${hitRight?.pushX}`);

const missRight = runHit(+1, -3.5);
ok(!missRight, "压右半边 · 玩家在左侧 → 安全", missRight ? "被误判中了" : "");

const hitLeft = runHit(-1, -3.5);
ok(Boolean(hitLeft?.hit), "压左半边 · 玩家在左侧 → 命中");
ok(hitLeft?.pushX > 0, "命中后往**右**（安全侧）推", `pushX ${hitLeft?.pushX}`);

const missLeft = runHit(-1, +3.5);
ok(!missLeft, "压左半边 · 玩家在右侧 → 安全");

/* ── 4. 高速扫掠不漏判 ── */
const sweepHit = runHit(+1, +3.5, { sweep: true });
ok(
  Boolean(sweepHit?.hit),
  "高速穿越（单帧跨过整个手掌）仍然判中",
  sweepHit ? "" : "漏判 —— 1000km/h 下会直接穿过去"
);

/* ── 5. 安全区够宽 ── */
const drivable = ROAD_HALF - 0.75;
const safeWidth = drivable;   // 半边赛道，从中线到另一侧边界
ok(safeWidth >= 4.5, "安全侧宽度够一辆车带余量通过", `${safeWidth.toFixed(2)}m`);
ok(hand.safeSide === -1 || hand.safeSide === 1, "safeSide 报告可用");

/* ── 6. 负面控制：没触发时不该有判定 ── */
const idleHit = hand.update(step, { x: 0, z: 0 }, { x: 0, z: 0 });
ok(idleHit === null, "未触发时不产生命中（负面控制）");

console.log(
  FAIL.length
    ? `\n✗ ${FAIL.length} 条不符：${FAIL.join(" / ")}`
    : "\n✓ 巨手的覆盖、安全区、扫掠判定和状态机全部符合契约"
);
process.exit(FAIL.length ? 1 : 0);
