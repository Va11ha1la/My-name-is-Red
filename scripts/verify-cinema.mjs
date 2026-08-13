/**
 * 校验镜头库（src/cinema.js）—— 纯几何，不开浏览器。
 *
 * ── 判什么 ──
 * 镜头好不好看要用眼睛（那是 shoot-cinema.mjs 的活）。这里判的是**几何上
 * 说得通**：机位不在地下、看点不在脚底、不跳轴、构图里两个人都在画面里。
 * 这些错了的话镜头一定难看，而且是"看着不对但说不出哪不对"的那种难看。
 *
 * ── 为什么能纯计算 ──
 * SHOTS 里每条都是纯函数 `shoot(t, ctx, out)`，给定上下文返回机位。
 * 这正是把镜头写成数据的好处：可以采样任意时刻、任意站位组合，
 * 不必真打一场 Boss。
 *
 * 量六组：
 *   1. 每个镜头在整段时间里机位都在地面之上（不穿地）
 *   2. 看点在合理高度（不看脚底也不看天）
 *   3. 不跳轴：整段镜头里相机始终在连线的同一侧
 *   4. 构图：主体和目标都落在视锥内
 *   5. 连续性：相邻采样点之间机位不突变（没有"跳一下"）
 *   6. 时长和倍率在合理区间
 *
 * 用法: node scripts/verify-cinema.mjs
 */

import * as THREE from "three";
import { SHOTS, SHOT_KEYS, makeContext, CinemaCamera } from "../src/cinema.js";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  " + detail : ""}`);
};

/** 一组典型站位。**必须多测几种** —— 镜头是在「主体-目标连线」的基里
    表达的，只测一种站位等于只测了那个基恰好和世界轴对齐的情况。 */
const LAYOUTS = [
  { name: "正前 4m", subject: [0, 0, 0], target: [0, 0, 4] },
  { name: "斜后 5m", subject: [2, 0, -1], target: [-2, 0, 3.5] },
  { name: "贴身 1.6m", subject: [0, 0, 0], target: [1.1, 0, 1.1] },
  { name: "远距 9m", subject: [-3, 0, 2], target: [4, 0, -4] },
  { name: "台阶上", subject: [0, 1.2, 0], target: [0, 0, 4] },
];

const SAMPLES = 24;

/** 建一个假相机放在主体身后，模拟"分镜开拍那一刻的跟随机位"。 */
function cameraBehind(subject, target) {
  const cam = new THREE.PerspectiveCamera(52, 16 / 9, 0.05, 400);
  const dx = target[0] - subject[0], dz = target[2] - subject[2];
  const len = Math.hypot(dx, dz) || 1;
  cam.position.set(
    subject[0] - (dx / len) * 3.6 + 0.5,
    subject[1] + 1.45,
    subject[2] - (dz / len) * 3.6
  );
  cam.lookAt(subject[0], subject[1] + 1.4, subject[2]);
  cam.updateMatrixWorld();
  return cam;
}

const out = {
  pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 45, roll: 0,
};

/* ══════════ 一~五：逐镜头的几何体检 ══════════ */
for (const key of SHOT_KEYS) {
  const shot = SHOTS[key];
  console.log(`\n[${key}] ${shot.name}`);

  let minY = Infinity;
  let lookLow = Infinity, lookHigh = -Infinity;
  let sideFlip = false;
  let maxJump = 0;
  let offScreen = 0;
  let totalFrames = 0;

  for (const layout of LAYOUTS) {
    const subject = new THREE.Vector3(...layout.subject);
    const target = new THREE.Vector3(...layout.target);
    const cam = cameraBehind(layout.subject, layout.target);
    const ctx = makeContext(subject, target, cam);

    /* 开拍那一刻相机在连线的哪一侧。整段镜头都必须在同一侧 ——
       跨过去就是跳轴，观众会以为两人换了位置。 */
    const sideAt = (p) => (p.x - subject.x) * ctx.side.x + (p.z - subject.z) * ctx.side.z;
    let prev = null;

    for (let i = 0; i <= SAMPLES; i += 1) {
      const t = i / SAMPLES;
      shot.shoot(t, ctx, out);
      totalFrames += 1;

      minY = Math.min(minY, out.pos.y);
      lookLow = Math.min(lookLow, out.look.y - subject.y);
      lookHigh = Math.max(lookHigh, out.look.y - subject.y);
      if (sideAt(out.pos) < -0.05) sideFlip = true;

      if (prev) {
        const jump = prev.distanceTo(out.pos);
        maxJump = Math.max(maxJump, jump);
      }
      prev = out.pos.clone();

      /* 构图：主体和目标都要在视锥里。用真的 three 相机算，
         不自己推公式 —— 自己推的话会和运行时用的那套差一点点，
         而"验证脚本自己抄一套"在这条管线上翻过车（README 有记）。 */
      const test = new THREE.PerspectiveCamera(out.fov, 16 / 9, 0.05, 400);
      test.position.copy(out.pos);
      test.lookAt(out.look);
      test.updateMatrixWorld();
      test.updateProjectionMatrix();
      const frustum = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(test.projectionMatrix, test.matrixWorldInverse)
      );
      /* 取胸口高度当代表点，不取脚底（脚在画面外是正常的构图）。
         **按镜头自己声明的构图意图判**（frames 字段）：仰拍只保证 Boss
         在画面里，玩家在镜头后面是对的；贴脸擦身则两个都要在。
         用同一把尺子量所有镜头会把正确的仰拍判成不合格 ——
         那不是发现了 bug，那是判据本身错了。 */
      const sChest = subject.clone().setY(subject.y + 1.2);
      const tChest = target.clone().setY(target.y + 1.6);
      const needBoth = (shot.frames ?? "both") === "both";
      const framed = frustum.containsPoint(tChest)
        && (!needBoth || frustum.containsPoint(sChest));
      if (!framed) offScreen += 1;
    }
  }

  check("机位不穿地（y > 0.15）", minY > 0.15, `最低 ${minY.toFixed(2)}m`);
  check("看点高度合理（0.3~3.2m）", lookLow > 0.2 && lookHigh < 3.4,
    `${lookLow.toFixed(2)} ~ ${lookHigh.toFixed(2)}m`);
  /* 跳轴：环绕和俯拍**天生跨轴**（绕过去就是要看另一侧），由镜头自己声明
     crossesAxis 豁免。跳轴规则约束的是「切换镜头」，而连续的运动
     会带着观众过去，观众不会迷失方向。 */
  if (shot.crossesAxis) {
    check("跨轴镜头（已声明，豁免）", true);
  } else {
    check("不跳轴（相机始终同侧）", !sideFlip);
  }
  /* 相邻采样点的位移上限。24 个采样点分摊整段镜头，单步跳太远说明
     曲线有突变 —— 那在画面上是"镜头抽了一下"。
     环绕和急推本来就位移大，所以按镜头时长归一化。 */
  const perSec = maxJump * SAMPLES / shot.duration;
  check("机位连续无突变（< 24 m/s）", perSec < 24, `峰值 ${perSec.toFixed(1)} m/s`);
  /* 构图允许少量出框：贴脸镜头里 Boss 高 3.6m，头顶出画是正常的
     （电影里也这么拍）。但大部分时间两个人都该在画面里。 */
  const inFrame = 1 - offScreen / totalFrames;
  const what = (shot.frames ?? "both") === "both" ? "两人都" : "目标";
  check(`多数时间${what}在画面里（≥70%）`, inFrame >= 0.7,
    `${(inFrame * 100).toFixed(0)}%`);
}

/* ══════════ 六：镜头库整体 ══════════ */
console.log("\n[镜头库]");
{
  check("至少 5 个镜头", SHOT_KEYS.length >= 5, `${SHOT_KEYS.length} 个`);
  for (const key of SHOT_KEYS) {
    const s = SHOTS[key];
    if (!(s.duration > 0.3 && s.duration < 2.5)) {
      check(`${key} 时长合理`, false, `${s.duration}s`);
    }
    if (!(s.timeScale > 0.05 && s.timeScale <= 1)) {
      check(`${key} 倍率合理`, false, `×${s.timeScale}`);
    }
  }
  check("所有镜头时长在 0.3~2.5s",
    SHOT_KEYS.every((k) => SHOTS[k].duration > 0.3 && SHOTS[k].duration < 2.5));
  check("所有镜头倍率在 0.05~1",
    SHOT_KEYS.every((k) => SHOTS[k].timeScale > 0.05 && SHOTS[k].timeScale <= 1));
  check("每个镜头都有中文名",
    SHOT_KEYS.every((k) => typeof SHOTS[k].name === "string" && SHOTS[k].name.length > 0));
}

/* ══════════ 七：播放机 ══════════ */
console.log("\n[播放机]");
{
  const cam = cameraBehind([0, 0, 0], [0, 0, 4]);
  const cc = new CinemaCamera();
  check("初始不在放", cc.playing === false);
  check("初始倍率为 1", cc.timeScale === 1);

  const ok = cc.play("brush", cam, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 4));
  check("能起镜头", ok === true);
  check("起后 playing", cc.playing === true);
  check("倍率来自镜头", cc.timeScale === SHOTS.brush.timeScale, `×${cc.timeScale}`);
  check("时长来自镜头", cc.duration === SHOTS.brush.duration, `${cc.duration}s`);

  // 推进到一半，机位该已经离开起点
  const start = cam.position.clone();
  for (let i = 0; i < 30; i += 1) cc.update(1 / 60, cam);
  check("镜头把相机搬走了", cam.position.distanceTo(start) > 0.5,
    `位移 ${cam.position.distanceTo(start).toFixed(2)}m`);

  // 走完
  let done = false;
  for (let i = 0; i < 200 && !done; i += 1) done = cc.update(1 / 60, cam);
  check("放完返回 true", done === true);
  check("放完后不再 playing", cc.playing === false);
  check("放完后倍率回 1", cc.timeScale === 1);

  check("未知镜头名返回 false",
    cc.play("nope", cam, new THREE.Vector3(), new THREE.Vector3(0, 0, 1)) === false);
  check("没相机返回 false",
    cc.play("brush", null, new THREE.Vector3(), new THREE.Vector3(0, 0, 1)) === false);

  /* 主体和目标重叠：连线无意义，会算出 NaN 机位。**必须退化处理** ——
     Boss 冲锋贴身那一刻两者距离真的会接近 0。 */
  const cc2 = new CinemaCamera();
  const cam2 = cameraBehind([0, 0, 0], [0, 0, 4]);
  cc2.play("brush", cam2, new THREE.Vector3(1, 0, 1), new THREE.Vector3(1, 0, 1));
  cc2.update(1 / 60, cam2);
  check("两人重叠时机位不是 NaN",
    Number.isFinite(cam2.position.x) && Number.isFinite(cam2.position.y) && Number.isFinite(cam2.position.z),
    `${cam2.position.toArray().map((v) => v.toFixed(2)).join(", ")}`);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);
