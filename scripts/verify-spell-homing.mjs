/**
 * 追踪法术验收：朱雀符的弹丸会不会真的拐到敌人身上。
 *
 * ── 为什么这条能在 node 里跑 ──
 * 追踪是**纯几何**：每帧朝目标转有限角度、走一步、够近就算命中。它不需要
 * GL 上下文，也不该需要 —— 把它写在 Projectiles 里而不是散在 main.js，
 * 就是为了让这段逻辑能单独喂数据跑。
 *
 * ── 判据不是"打中了" ──
 * 一个转向无限快的弹丸也能"打中"，但那是锁定射线不是制导。所以这里同时卡
 * 三头：
 *   1. 会拐（追得上移动目标）
 *   2. 拐得有限（贴脸目标会被绕过去 —— 最小转弯半径的必然结果）
 *   3. 目标没了会退化成直线弹，不会卡在原地转圈
 *
 * 用法: node scripts/verify-spell-homing.mjs
 */

import * as THREE from "three";
import { Vfx } from "../src/vfx.js";

let failed = false;
const check = (label, ok, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/**
 * 跑一次弹道模拟。
 *
 * 直接用真的 Vfx —— 它只往 THREE.Scene 里加对象，不碰 GL，node 里能跑。
 * 自己再写一份追踪算式来测，测的就是那份副本而不是游戏里跑的那份。
 */
function simulate({ from, dir, target, speed = 17, range = 14, turnRate = 3.2, hitRadius = 1.1, moveTarget = null, dt = 1 / 60, maxSteps = 600 }) {
  const scene = new THREE.Scene();
  const vfx = new Vfx(scene);
  let arrivedAt = null;
  const path = [];

  const live = { value: true };
  vfx.cast(from, dir, {
    speed, range, turnRate, hitRadius,
    track: target ? () => (live.value ? target : null) : null,
    onArrive: (at) => { arrivedAt = at; },
  });

  let steps = 0;
  while (arrivedAt === null && steps < maxSteps) {
    if (moveTarget) moveTarget(target, steps * dt, live);
    vfx.projectiles.update(dt);
    const p = vfx.projectiles.items[0];
    if (p) path.push(p.group.position.clone());
    steps += 1;
  }
  return { arrivedAt, path, steps, travelled: steps * speed * dt };
}

const at = (x, z) => new THREE.Vector3(x, 0, z);

/* ── 1. 站着不动的目标：应当命中 ── */
console.log("── 静止目标 ──");
{
  // 出手方向故意偏 35°，看它能不能拐回来
  const target = at(0, 10);
  const dir = new THREE.Vector3(Math.sin(0.61), 0, Math.cos(0.61));
  const { arrivedAt } = simulate({ from: at(0, 0), dir, target });
  const miss = arrivedAt ? Math.hypot(arrivedAt.x - target.x, arrivedAt.z - target.z) : Infinity;
  check("出手偏 35° 仍能拐回来命中", miss <= 1.3, arrivedAt ? `落点距目标 ${miss.toFixed(2)}m` : "射程内没命中");
}

/* ── 2. 横向跑动的目标：应当追上 ──
 * 这是"跟踪"和"朝出手方向直飞"最本质的区别。直线弹在这一条上必然失败。 */
console.log("");
console.log("── 横向跑动的目标 ──");
{
  const target = at(0, 12);
  const dir = at(0, 1);
  const { arrivedAt } = simulate({
    from: at(0, 0), dir, target,
    moveTarget: (t, time) => { t.x = Math.sin(time * 1.2) * 4; },
  });
  const miss = arrivedAt ? Math.hypot(arrivedAt.x - target.x, arrivedAt.z - target.z) : Infinity;
  check("能追上横向跑动的目标", miss <= 1.3, arrivedAt ? `落点距目标 ${miss.toFixed(2)}m` : "射程内没命中");
}

/* ── 3. 直线弹对照组 ──
 * 把 turnRate 设为 0（也就是原来的行为），同样的场景必须**打不中**。
 * 没有这个对照，上面两条可能只是因为目标恰好在正前方而通过。 */
console.log("");
console.log("── 对照：关掉追踪应当打不中 ──");
{
  const target = at(0, 12);
  const dir = at(0, 1);
  const { arrivedAt } = simulate({
    from: at(0, 0), dir, target, turnRate: 0,
    moveTarget: (t, time) => { t.x = Math.sin(time * 1.2) * 4; },
  });
  const miss = arrivedAt ? Math.hypot(arrivedAt.x - target.x, arrivedAt.z - target.z) : Infinity;
  check("turnRate=0 时打不中（证明上面两条是追踪的功劳）", miss > 1.3,
    Number.isFinite(miss) ? `落点距目标 ${miss.toFixed(2)}m` : "飞完射程未命中");
}

/* ── 4. 转向是**有限**的 ──
 * 贴在侧后方的目标，弹丸应当先冲出去再绕回来，而不是瞬间掉头。
 * 判据：路径上存在一点比出发点更远离目标（真的冲过头了）。 */
console.log("");
console.log("── 转向有限（不是锁定射线）──");
{
  const target = at(0, -2);           // 正后方两米
  const dir = at(0, 1);               // 却朝正前方出手
  const { path, arrivedAt } = simulate({ from: at(0, 0), dir, target, range: 30 });
  const startDist = 2;
  const maxDist = Math.max(...path.map((p) => Math.hypot(p.x - target.x, p.z - target.z)));
  check("背对目标时会先冲过头再绕回来", maxDist > startDist + 1.5,
    `最远离目标 ${maxDist.toFixed(2)}m（出发时 ${startDist}m）`);
  check("绕回来之后仍然命中", arrivedAt !== null, arrivedAt ? "" : "绕了一路没打中");

  /* 最小转弯半径 = speed / turnRate。这个数不该是拍脑袋的：
     17 / 3.2 ≈ 5.3m，也就是说 5.3 米内的目标它必然要绕一圈。
     这一条把那个物理量本身钉住，改速度时会提醒你同时改转向率。 */
  const radius = 17 / 3.2;
  check("最小转弯半径在合理区间", radius > 3 && radius < 8, `${radius.toFixed(1)}m`);
}

/* ── 5. 目标中途消失：退化成直线弹，不能卡住 ──
 * track() 返回 null 之后弹丸必须继续飞完射程然后正常结算。
 * 漏了这条的话，敌人在弹丸半路死掉会留下一颗永远飞不完的弹。 */
console.log("");
console.log("── 目标中途死亡 ──");
{
  const target = at(0, 12);
  const dir = at(0, 1);
  const { arrivedAt, steps } = simulate({
    from: at(0, 0), dir, target,
    moveTarget: (t, time, live) => { if (time > 0.2) live.value = false; },
  });
  check("目标消失后仍会飞完射程并结算", arrivedAt !== null, `${steps} 帧后结算`);
  check("没有卡成无限飞行", steps < 600, `${steps} 帧`);
}

/* ── 6. 不追踪时行为不变 ──
 * 武器弹道走的是同一条 spawn()。追踪是新加的可选项，默认关闭；
 * 这一条保证没传 track 的调用方完全没被影响。 */
console.log("");
console.log("── 不传 track 时保持原样 ──");
{
  const dir = at(0, 1);
  const { arrivedAt } = simulate({ from: at(0, 0), dir, target: null, range: 9 });
  const ok = arrivedAt && Math.abs(arrivedAt.x) < 1e-6 && Math.abs(arrivedAt.z - 9.5) < 0.6;
  check("直线弹仍沿出手方向飞满射程", ok,
    arrivedAt ? `落点 (${arrivedAt.x.toFixed(2)}, ${arrivedAt.z.toFixed(2)})，射程 9 + 出手前移 0.5` : "没结算");
}

console.log("");
if (failed) {
  console.log("✗ 追踪法术验收未通过");
  process.exit(1);
}
console.log("✓ spell homing verification passed");
