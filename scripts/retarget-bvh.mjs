/**
 * 千面动捕 BVH → Tripo 骨架，烘成 GLB clip。
 *
 * ── 为什么不用「rest 到 rest」的旋转差值转移 ──
 * 千面 BVH 的 rest 是严格 T-pose（LeftShoulder/Elbow/Wrist 偏移纯 +X），
 * 我们的骨架是 A-pose。差值转移会把这 90° 的姿态差当成动作叠加上去，
 * 手臂直接压穿身体。
 *
 * 改用**世界空间骨骼朝向匹配**：逐帧算源骨骼的世界朝向，让目标骨骼瞄准
 * 同一方向。这个方法天然免疫 rest 姿态差异，而且「瞄准得准不准」可以
 * 用夹角量化 —— 盲改时这是唯一可信的判据。
 *
 * 朝向匹配丢失骨骼自转（roll）。有下游子骨的骨头，roll 会被子骨的瞄准
 * 间接约束；末端骨（手、头）没有子骨可用，改走相对父骨的差值转移。
 *
 * ── 坐标系 ──
 * BVH: 脚趾偏移 (0.135, -9.338, 13.883) → 前方 +Z；左臂沿 +X；上方 +Y。
 * 模型: 前方 +X，上方 +Y，右方 +Z。
 * 故 BVH→模型 = 绕 +Y 转 +90°（把 +Z 转到 +X，+X 转到 -Z）。
 *
 * ── 帧率 ──
 * BVH 头里的 Frame Time 不可信（实测写着 24fps，实际数据是 30fps）。
 * 用 --fps 显式指定，缺省 30。
 *
 * 用法:
 *   node scripts/retarget-bvh.mjs <bvh路径> [--fps 30] [--clip 名字=起,止] ...
 * 例:
 *   node scripts/retarget-bvh.mjs ../tools/mocap/out/ref-full.bvh --clip probe=2.0,3.0
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import {
  readGlb, writeGlb, appendFloats, buildRig, forwardKinematics, makePose,
  worldToLocal, twoBoneIK, UP,
} from "./lib/rig.mjs";
// BVH 解析/FK/朝向都在 lib/bvh.mjs —— 诊断脚本用的是同一份，避免两边漂移
import { parseBvh, bvhForward, bvhFacing, BVH_TO_MODEL } from "./lib/bvh.mjs";

/* ------------------------------------------------------------ 参数 */

const argv = process.argv.slice(2);
const bvhPath = argv.find((a) => !a.startsWith("--"));
if (!bvhPath) {
  console.error("用法: node scripts/retarget-bvh.mjs <bvh路径> [--fps 30] [--clip 名=起,止] [--target 角色|boss]");
  process.exit(1);
}
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

/**
 * --target：写进哪个 GLB。默认角色。
 *
 * Boss 和角色**骨骼名逐一相同**（都是 Tripo biped 自动绑定的 41 根），
 * 所以同一套重定向代码、同一张骨骼 MAP 对两者都成立，只是产物落到不同文件。
 *
 * ⚠️ 这个参数是补上去的。在它存在之前，脚本硬编码写 mecha.glb ——
 * 于是「给 Boss 烘一条动作」会静默把 clip 追加进**角色**的 GLB
 * （实测发生过：角色平白多出一条 b_slam，41 → 42 条）。
 * 产物路径写死而输入可变，是这类静默污染的通用形状。
 */
const TARGET = flag("target", "character");
const GLB_FLAG = flag("glb", "");
const MOTION_FLAG = flag("motion", "");
const TARGET_GLB = GLB_FLAG || {
  character: "../public/models/mecha.glb",
  boss: "../public/models/boss.glb",
}[TARGET];
if (!TARGET_GLB) {
  console.error(`--target 只能是 character 或 boss，或改用 --glb <路径>，收到 "${TARGET}"`);
  process.exit(1);
}
const GLB = resolve(import.meta.dirname, TARGET_GLB);
const FPS = Number(flag("fps", 30));
/**
 * --dir：把这段动作的**行进方向**对齐到角色本地的哪一侧。
 *
 * 关键教训：上一版把「旋正」只做在提取出来的位移曲线上，clip 里的四肢却还
 * 指着素材原来的世界方向 —— 于是腿往左前方迈、人往正前方飘，看起来就是
 * 「位移全都偏左」。旋转必须作用在**源朝向**上，让四肢、行进方向、位移曲线
 * 一起转，三者才可能自洽。
 *
 * 原地动作（净位移≈0）没有行进方向可对齐，退而用演员的解剖学身体朝向。
 */
const DIR_ANGLE = { forward: 0, left: Math.PI / 2, right: -Math.PI / 2, back: Math.PI };
const DIR = flag("dir", "forward");
/**
 * --yaw <度>：在自动对齐之上再手工旋一个角度。
 *
 * 存在的理由很具体：动捕对「行进方向」和「出招方向」的重建可以互相矛盾，
 * 而刚性旋转不可能同时对齐两者。实测 nv-thrust 的源数据里「肩→腕」比
 * 「髋部行进」偏了 33°，而视频里两者明明一致 —— 是单目深度在相机轴方向失准。
 * 这时唯一能做的是**把误差对半分**：--dir forward --yaw 17 让行进偏 -16°、
 * 出招偏 +16°，两个都小到读不出来。
 *
 * 这是个口味旋钮，不是修正 —— 它不能让数据变对，只能让错误分布得不显眼。
 */
const EXTRA_YAW = (Number(flag("yaw", 0)) * Math.PI) / 180;
if (DIR !== "none" && !(DIR in DIR_ANGLE)) {
  console.error(`--dir 只能是 ${Object.keys(DIR_ANGLE).join("/")}/none`);
  process.exit(1);
}
const clipSpecs = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] !== "--clip") continue;
  const [name, range] = String(argv[i + 1] ?? "").split("=");
  const [from, to] = String(range ?? "").split(",").map(Number);
  if (name && Number.isFinite(from) && Number.isFinite(to)) clipSpecs.push({ name, from, to });
}

/* ------------------------------------------------------- 映射表 */

// [目标骨, 目标子骨(用于确定朝向), 源骨, 源子骨]。子骨为 null = 末端，走差值转移。
const MAP = [
  ["Hip", "Waist", "hips", "Chest"],
  ["Waist", "Spine01", "Chest", "Chest2"],
  ["Spine01", "Spine02", "Chest2", "Chest3"],
  ["Spine02", "NeckTwist01", "Chest3", "Neck"],
  ["NeckTwist01", "Head", "Neck", "Head"],
  ["Head", null, "Head", null],
  ["L_Clavicle", "L_Upperarm", "LeftCollar", "LeftShoulder"],
  ["L_Upperarm", "L_Forearm", "LeftShoulder", "LeftElbow"],
  ["L_Forearm", "L_Hand", "LeftElbow", "LeftWrist"],
  ["L_Hand", null, "LeftWrist", null],
  ["R_Clavicle", "R_Upperarm", "RightCollar", "RightShoulder"],
  ["R_Upperarm", "R_Forearm", "RightShoulder", "RightElbow"],
  ["R_Forearm", "R_Hand", "RightElbow", "RightWrist"],
  ["R_Hand", null, "RightWrist", null],
  ["L_Thigh", "L_Calf", "LeftHip", "LeftKnee"],
  ["L_Calf", "L_Foot", "LeftKnee", "LeftAnkle"],
  ["L_Foot", "L_ToeBase", "LeftAnkle", "LeftToe"],
  ["R_Thigh", "R_Calf", "RightHip", "RightKnee"],
  ["R_Calf", "R_Foot", "RightKnee", "RightAnkle"],
  ["R_Foot", "R_ToeBase", "RightAnkle", "RightToe"],
];

/* --------------------------------------------------------- 主流程 */

const bvh = parseBvh(resolve(process.cwd(), bvhPath));
const state = readGlb(GLB);
const rig = buildRig(state.json);
const restFk = forwardKinematics(rig);

console.log(`BVH: ${bvh.joints.length} 关节 · ${bvh.frames.length} 帧 · 头里 FrameTime ${bvh.headerFrameTime}`);
console.log(`采用帧率 ${FPS}（头里的值不可信，实测偏差 25%）`);

const missing = MAP.filter(([t]) => !rig.byName.has(t)).map(([t]) => t);
if (missing.length) console.log(`⚠ 目标骨架缺少: ${missing.join(", ")}`);
const missingSrc = MAP.filter(([, , s]) => !bvh.joints.some((j) => j.name === s)).map(([, , s]) => s);
if (missingSrc.length) console.log(`⚠ BVH 缺少: ${missingSrc.join(", ")}`);

/** 源朝向（模型空间）：父→子的单位向量。srcToModel 含本段的对齐旋转 */
function sourceDirection(srcFk, from, to, srcToModel) {
  const a = srcFk.get(from);
  const b = srcFk.get(to);
  if (!a || !b) return null;
  const d = b.position.clone().sub(a.position);
  if (d.lengthSq() < 1e-10) return null;
  return d.normalize().applyQuaternion(srcToModel);
}

/**
 * 让 targetBone 的「指向 targetChild 的方向」对准 desired（世界/模型空间）。
 * 返回达成后的残余夹角。抽出来是因为贴脚 IK 之后必须重新瞄一次脚 ——
 * IK 转的是大腿和小腿，脚的局部旋转没变但父骨变了，脚掌会跟着歪。
 */
function aimTowards(pose, targetBone, targetChild, desired) {
  const fk = forwardKinematics(rig, pose);
  const current = fk.get(targetChild).position.clone().sub(fk.get(targetBone).position);
  if (current.lengthSq() < 1e-10) return 0;
  current.normalize();
  const delta = new THREE.Quaternion().setFromUnitVectors(current, desired);
  const desiredWorld = delta.multiply(fk.get(targetBone).quaternion).normalize();
  pose.q.set(targetBone, worldToLocal(rig, fk, targetBone, desiredWorld));
  const after = forwardKinematics(rig, pose);
  return after.get(targetChild).position.clone()
    .sub(after.get(targetBone).position).normalize().angleTo(desired);
}

/** 解一帧，返回 { pose, worstAngle } */
function solveFrame(srcFk, srcToModel) {
  const pose = makePose();
  let worstAngle = 0;

  for (const [targetBone, targetChild, srcBone, srcChild] of MAP) {
    if (!rig.byName.has(targetBone)) continue;

    if (targetChild && srcChild) {
      const desired = sourceDirection(srcFk, srcBone, srcChild, srcToModel);
      if (!desired) continue;
      // 当前朝向 → 目标朝向，用方向对齐（与骨骼自身轴约定无关）
      worstAngle = Math.max(worstAngle, aimTowards(pose, targetBone, targetChild, desired));
    } else {
      // 末端骨（手、头）没有下游子骨可用来定朝向。这里保持 rest 局部旋转，
      // 让它跟着父骨走 —— 代价是**丢失腕部自转**，剑的朝向不会跟着转。
      // 要补回来需要从源骨架搬绝对朝向，但那会把 T-pose 的绝对姿态一起带进来，
      // 反而更糟。等确认整体动作可用之后再单独处理腕部。
      pose.q.set(targetBone, rig.byName.get(targetBone).restQ.clone());
    }
  }
  return { pose, worstAngle };
}

/* --------------------------------------------------- 分析模式
 * --analyze：不产 clip，只输出手腕速度曲线并自动找命中帧。
 * 挥击的瞬间就是腕速峰值 —— 用它定裁剪窗口，比按视频时间轴猜准得多，
 * 也是我看不到画面时唯一可靠的定位手段。
 */
if (argv.includes("--analyze")) {
  const wrist = [];
  for (const row of bvh.frames) {
    const fk = bvhForward(bvh, row);
    const w = fk.get("RightWrist") ?? fk.get("RightElbow");
    wrist.push(w ? w.position.clone() : new THREE.Vector3());
  }
  const speed = wrist.map((p, i) => (i === 0 ? 0 : p.distanceTo(wrist[i - 1]) * FPS));
  // 平滑，避免单帧噪声被当成峰值
  const win = 3;
  const smooth = speed.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let k = -win; k <= win; k += 1) {
      const j = i + k;
      if (j >= 0 && j < speed.length) { sum += speed[j]; n += 1; }
    }
    return sum / n;
  });
  const peak = Math.max(...smooth);

  console.log(`手腕速度峰值 ${peak.toFixed(1)} cm/s`);
  console.log("");
  console.log("时间轴（每 0.2s 一格，█ = 腕速）:");
  const step = Math.max(1, Math.round(FPS * 0.2));
  for (let i = 0; i < smooth.length; i += step) {
    const v = smooth[i] / peak;
    const bar = "█".repeat(Math.round(v * 34));
    console.log(`  ${(i / FPS).toFixed(1).padStart(5)}s ${(smooth[i]).toFixed(0).padStart(5)} ${bar}`);
  }

  // 自动找局部峰值：高于 35% 峰值、且是 0.4s 邻域内最大
  const guard = Math.round(FPS * 0.2);
  const strikes = [];
  for (let i = guard; i < smooth.length - guard; i += 1) {
    if (smooth[i] < peak * 0.35) continue;
    let isMax = true;
    for (let k = -guard; k <= guard; k += 1) if (smooth[i + k] > smooth[i]) { isMax = false; break; }
    if (isMax && (!strikes.length || i - strikes[strikes.length - 1] > FPS * 0.5)) strikes.push(i);
  }
  console.log("");
  console.log("自动识别的命中帧（腕速局部峰值）与建议裁剪窗口:");
  strikes.forEach((i, n) => {
    const t = i / FPS;
    const from = Math.max(0, t - 0.30);
    const to = Math.min(bvh.frames.length / FPS, t + 0.40);
    console.log(
      `  命中${n + 1}  t=${t.toFixed(2)}s  腕速 ${smooth[i].toFixed(0)}` +
        `  →  --clip 名字=${from.toFixed(2)},${to.toFixed(2)}`
    );
  });
  process.exit(0);
}

/* --------------------------------------------- 根位移提取
 * 冲刺、跃击、翻滚这类动作，位移本身就是动作的一部分，剥掉就变成原地抽搐。
 * 但也不能把位移烘进 clip —— 那会和代码驱动的移动叠加。
 *
 * 所以提取成一条曲线：以 clip 首帧为原点，逐帧记录髋部位移（前/侧/上）。
 * 运行时用它驱动 character.position，位移就是真的，而且和移动系统不冲突。
 *
 * 用的是和四肢**完全同一个** srcToModel 旋转 —— 曲线和 clip 同源，是它俩
 * 方向一致的唯一保证。上一版给曲线单独做了一次 forwardize 旋转，结果两边
 * 各指一个方向，正是「位移偏左」的根因。
 */
function extractRootMotion(bvh, first, count, scale, srcToModel) {
  const originFk = bvhForward(bvh, bvh.frames[first]);
  const hips = originFk.get("hips");
  if (!hips) return null;
  const origin = hips.position.clone();

  const samples = [];
  let maxForward = 0;
  let maxLateral = 0;
  let maxUp = 0;
  for (let f = 0; f < count; f += 1) {
    const fk = bvhForward(bvh, bvh.frames[first + f]);
    const p = fk.get("hips").position.clone().sub(origin).multiplyScalar(scale)
      .applyQuaternion(srcToModel);
    // 模型系 forward=+X right=+Z up=+Y
    const s = { forward: p.x, lateral: p.z, up: p.y };
    samples.push(s);
    maxForward = Math.max(maxForward, Math.abs(s.forward));
    maxLateral = Math.max(maxLateral, Math.abs(s.lateral));
    maxUp = Math.max(maxUp, Math.abs(s.up));
  }
  const last = samples[samples.length - 1];
  return {
    samples, maxForward, maxLateral, maxUp,
    netLen: Math.hypot(last.forward, last.lateral),
    netAngle: Math.atan2(-last.lateral, last.forward),
  };
}

/* --------------------------------------------- 支撑脚锁定
 * 单目动捕的**全局位移是独立估计**出来的，和它自己的关节角并不自洽 ——
 * 实测髋部位移比腿真正迈出的步幅大了约一倍（最小二乘反求倍率 0.5）。
 * 直接拿髋部曲线驱动角色，支撑脚就会在地上滑，一步滑几十厘米。
 * 这才是「前冲斩太丑」的主因：动作本身没问题，是脚在打滑。
 *
 * 所以位移改由**支撑脚**反推：同一只脚连续着地期间，它的世界位置必须不动，
 * 于是根位移增量 = 该脚本地位移的相反数。腾空/换脚这些没有支撑的帧没有
 * 这个约束，退回髋部曲线，但要先乘上由支撑帧反求出来的倍率，两段才接得上。
 *
 * 但**只取一个整体倍率**，不逐帧改写曲线。逐帧锁定试过，代价太大：
 *   - 落地锁定让每一帧都有脚贴着地面，分不出腾空相，换脚尖峰只能靠平滑硬抹；
 *   - 原地动作更糟 —— 回旋踢的支撑脚是**转**的，逐帧锁定把这段旋转读成位移，
 *     踢一脚人往前飘 1 米（实测净移动 0.539 模型单位，而髋部位移是 0）。
 * 整体倍率保留髋部曲线平滑单调的形状，又修掉量级错误，原地动作乘任何倍率
 * 都还是 0。这是「改对一半也不能引入新抖动」的取舍。
 */
function footLockRatio(toes, hipsSamples, groundY, band = 0.03) {
  const n = toes.length;
  // 支撑脚 = 较低那只脚趾，且在接触带内。落地锁定保证了几乎每帧都有一只在带内
  const support = toes.map(({ L, R }) => {
    const lo = L.y <= R.y ? "L" : "R";
    return (lo === "L" ? L.y : R.y) - groundY <= band ? lo : null;
  });

  let num = 0;
  let den = 0;
  let supported = 0;
  for (let f = 1; f < n; f += 1) {
    const foot = support[f];
    if (foot) supported += 1;
    if (!foot || support[f - 1] !== foot) continue;   // 换脚/腾空帧没有约束
    const a = toes[f - 1][foot];
    const b = toes[f][foot];
    // 这一帧脚要求根位移走多少（本地位移的相反数）
    const want = { forward: -(b.x - a.x), lateral: -(b.z - a.z) };
    const have = {
      forward: hipsSamples[f].forward - hipsSamples[f - 1].forward,
      lateral: hipsSamples[f].lateral - hipsSamples[f - 1].lateral,
    };
    num += want.forward * have.forward + want.lateral * have.lateral;
    den += have.forward ** 2 + have.lateral ** 2;
  }
  const raw = den > 1e-12 ? num / den : 1;
  /* 两道护栏：
   * 1. 支撑帧不到半程的动作（翻滚只有 23/62，脚基本朝天）本来就没几帧约束，
   *    这时的估计是噪声，宁可不校准也不要被它带跑；
   * 2. 其余情况夹到 [0.6,1.4]，防止个别帧的动捕抖动放大成整体位移错误。 */
  const coverage = supported / Math.max(1, n - 1);
  if (coverage < 0.5) return { ratio: 1, raw, supported, coverage, trusted: false };
  return { ratio: Math.max(0.6, Math.min(1.4, raw)), raw, supported, coverage, trusted: true };
}

/* ------------------------------------------------- 生成 clip */

const TRACKED = [...new Set(MAP.map(([t]) => t))].filter((n) => rig.byName.has(n));

/* ── 落地 ──
 * 只转旋转不动髋，会让角色悬空：动捕一屈膝，髋固定在原高度，脚就只能往上抬
 * （实测最多抬到 0.200，站立是 0.055，约 26 厘米的悬空）。
 * 逐帧算最低点的高度，反向平移髋部把它压回地面。副产品是髋随屈膝自然
 * 起伏 —— 真实运动本来就该这样，比锁死髋高好看。
 *
 * 「最低点」必须是**全身骨骼**，不能只看两只脚。前滚翻里脚是朝天的，只看脚
 * 就会把脚钉在地面、把躯干和手按到地板以下 —— 实测 m_roll 的 R_Hand 深到
 * -0.368（约 66 厘米），这就是玩家看到的穿模。
 * 站立时最低点本来就是脚趾，所以这条规则在普通动作上和旧行为等价。
 */
const GROUND_JOINTS = state.json.skins[0].joints
  .map((i) => state.json.nodes[i]?.name)
  .filter((n) => n && n !== "Root" && rig.byName.has(n));
function lowestPoint(fk) {
  let y = Infinity;
  let who = "";
  for (const name of GROUND_JOINTS) {
    const p = fk.get(name);
    if (p && p.position.y < y) { y = p.position.y; who = name; }
  }
  return { y, who };
}
const GROUND_Y = lowestPoint(restFk).y;
const HIP_REST_T = rig.byName.get("Hip").restT.clone();
// 髋位移的竖直分量：rest 平移里绝对值最大的那个（实测局部 Z 对应世界 Y）
const HIP_UP_AXIS = (() => {
  const abs = [Math.abs(HIP_REST_T.x), Math.abs(HIP_REST_T.y), Math.abs(HIP_REST_T.z)];
  return abs.indexOf(Math.max(...abs));
})();

/**
 * 把姿态压回地面。**必须幂等** —— 落地、贴脚、再落地要反复调用。
 *
 * 坑：第一版是 `hipT = HIP_REST_T + lift`，而 lift 是相对**当前**姿态量的。
 * 于是第二次调用时姿态已经落好了、lift 算出 0，髋又被写回 rest 高度，
 * 第一次的修正凭空消失 —— 实测 m_lunge 前 8 帧整个人悬空 7~12 厘米。
 * 改成在当前髋位上叠加增量，重复调用就自然收敛。
 */
function groundPose(pose) {
  const fk = forwardKinematics(rig, pose);
  const low = lowestPoint(fk);
  const lift = GROUND_Y - low.y;
  const hipT = (pose.t.get("Hip") ?? HIP_REST_T).clone();
  hipT.setComponent(HIP_UP_AXIS, hipT.getComponent(HIP_UP_AXIS) + lift);
  pose.t.set("Hip", hipT);
  return { hipT, lift, who: low.who, total: hipT.getComponent(HIP_UP_AXIS) - HIP_REST_T.getComponent(HIP_UP_AXIS) };
}
/* ── 贴脚 ──
 * 单目动捕重建腿的伸展量常常不够，尤其是动作朝相机轴方向做的时候：
 * 实测 mv-lunge 的前脚在整个突刺过程中悬空 28~30 厘米，而视频里它明明踩在地上。
 * physicType:2（官方的「修脚滑与穿地」）重跑一遍，关节角一模一样，救不了。
 *
 * 判定一只脚**本该踩地**的信号不是「源数据说它低」（源数据就是错的），而是
 * **它悬在一个高度长时间不动**。真在空中的脚要么在移动、要么只在顶点停一瞬；
 * 悬着 0.8 秒不动的只能是重建失败。所以规则是：离地不高 + 竖直方向稳定 +
 * 连续够久 → 用两骨 IK 把它按到地面。
 *
 * 这条规则对其它动作是安全的（实测跃击的脚离地 0.38~0.50、回旋踢 0.89，
 * 都在带宽外；跑动的摆动脚穿过带宽时竖直速度很大）。
 */
const PLANT_BAND = 0.25;      // 离地多少以内才考虑（模型单位）
const PLANT_STILL = 0.004;    // 竖直方向每帧变化小于这个算「不动」
const PLANT_MIN_RUN = 8;      // 连续帧数下限（30fps → 0.27s）

function plantMask(toeHeights) {
  const n = toeHeights.length;
  const still = new Array(n).fill(false);
  for (let f = 0; f < n; f += 1) {
    const a = toeHeights[Math.max(0, f - 1)];
    const b = toeHeights[Math.min(n - 1, f + 1)];
    still[f] = toeHeights[f] - GROUND_Y < PLANT_BAND && Math.abs(b - a) / 2 < PLANT_STILL;
  }
  // 只保留够长的连续段
  const mask = new Array(n).fill(false);
  let run = 0;
  for (let f = 0; f <= n; f += 1) {
    if (f < n && still[f]) { run += 1; continue; }
    if (run >= PLANT_MIN_RUN) for (let k = f - run; k < f; k += 1) mask[k] = true;
    run = 0;
  }
  return mask;
}

/** 把一条腿的脚趾按到地面。返回残余误差（模型单位） */
function plantFoot(pose, side) {
  const fk = forwardKinematics(rig, pose);
  const toe = fk.get(`${side}_ToeBase`).position;
  const drop = toe.y - GROUND_Y;
  if (drop <= 0.002) return 0;
  const thigh = fk.get(`${side}_Thigh`).position.clone();
  const knee = fk.get(`${side}_Calf`).position.clone();
  const foot = fk.get(`${side}_Foot`).position.clone();
  const target = foot.clone();
  target.y -= drop;
  // pole 用**当前**的膝盖方向，保住原来的弯曲平面；写死朝前会把外八的腿拧回来
  const axis = target.clone().sub(thigh).normalize();
  const pole = knee.clone().sub(thigh);
  pole.sub(axis.clone().multiplyScalar(pole.dot(axis)));
  if (pole.lengthSq() < 1e-8) pole.copy(FORWARD_AXIS);
  const err = twoBoneIK(rig, pose, `${side}_Thigh`, `${side}_Calf`, `${side}_Foot`, target, pole);
  return err;
}
const FORWARD_AXIS = new THREE.Vector3(1, 0, 0);

const totalSeconds = bvh.frames.length / FPS;
const specs = clipSpecs.length ? clipSpecs : [{ name: "mocap", from: 0, to: totalSeconds }];

state.json.animations ??= [];
const names = new Set(specs.map((s) => s.name));
state.json.animations = state.json.animations.filter((a) => !names.has(a.name));

const nodeIndexByName = new Map();
state.json.nodes.forEach((node, index) => {
  if (node.name !== undefined) nodeIndexByName.set(node.name, index);
});

console.log(`BVH 总长 ${totalSeconds.toFixed(2)}s`);
console.log("");

const rootMotion = {};

for (const spec of specs) {
  const first = Math.max(0, Math.round(spec.from * FPS));
  const last = Math.min(bvh.frames.length - 1, Math.round(spec.to * FPS));
  const count = last - first + 1;
  if (count < 2) { console.log(`✗ ${spec.name}: 区间太短`); continue; }

  /* ── 本段的对齐旋转 ──
   * 素材是演员在镜头前横向跑过画面拍的，所以他的行进方向和游戏里的「前」
   * 毫无关系。这里量出这一段的净行进方向，把它整体旋到 --dir 指定的一侧；
   * 四肢朝向、髋部位移曲线全部走同一个旋转，三者才自洽。
   * 原地动作（净位移 < 10cm）没有行进方向，退用解剖学身体朝向当基准。
   */
  const travel = bvhForward(bvh, bvh.frames[last]).get("hips").position.clone()
    .sub(bvhForward(bvh, bvh.frames[first]).get("hips").position)
    .applyQuaternion(BVH_TO_MODEL);
  travel.y = 0;
  const travelLen = travel.length();
  const phiTravel = Math.atan2(-travel.z, travel.x);
  /** 窗口内某段帧的平均解剖学朝向 */
  const meanFacing = (from, to) => {
    let sx = 0;
    let sz = 0;
    for (let f = from; f <= to; f += 1) {
      if (f < 0 || f >= count) continue;
      const a = bvhFacing(bvhForward(bvh, bvh.frames[first + f]));
      if (a === null) continue;
      sx += Math.cos(a);
      sz += Math.sin(a);
    }
    return Math.atan2(sz, sx);
  };
  /* 原地动作的朝向基准取**出手瞬间**（右腕速度峰值附近），不取起手姿势。
   * 起手往往是拧身蓄力，那一刻的身体朝向不是他要打的方向；出手瞬间才是。
   * 实测两者能差 20~40°，突刺这种方向感强的招式差这么多一眼就看出来。 */
  const strikeFrame = (() => {
    let bestF = 0;
    let bestV = -1;
    let prev = null;
    for (let f = 0; f < count; f += 1) {
      const w = bvhForward(bvh, bvh.frames[first + f]).get("RightWrist");
      if (prev && w) {
        const v = w.position.distanceTo(prev);
        if (v > bestV) { bestV = v; bestF = f; }
      }
      if (w) prev = w.position.clone();
    }
    return bestF;
  })();
  const phiStart = meanFacing(0, Math.min(4, count - 1));
  const phiStrike = meanFacing(strikeFrame - 2, strikeFrame + 2);
  const phiWhole = meanFacing(0, count - 1);
  /* 三个候选基准，取**起手**。三个都试过，数字摆在一起就能看出为什么：
   *
   *              起手    出手    整段     选出手/整段的后果
   *   m_lunge     58°     72°     76°     都行，突刺三个数一致
   *   m_spin      30°    115°     90°     起手会先向右猛拐 60~85°
   *   m_parry      0°      4°     30°     本来就是正的，按整段反而拐歪 30°
   *   m_slash_h  -70°     44°     28°     起手拐 98°
   *
   * 「按下键的那一刻角色不能突然扭一下」是硬要求 —— 那是肉眼直接看得见的缺陷；
   * 而出手方向偏一点只是没那么精准，何况一段表演里身体本来就在转。
   * 所以用起手对齐：触发无跳变，突刺的出手也顺带落到 14°（≈正前）。
   */
  const phiFacing = phiStart;
  void phiWhole;
  void phiStrike;
  const usesTravel = travelLen > 10;      // BVH 单位是厘米
  const phiRef = usesTravel ? phiTravel : phiFacing;
  const align = (DIR === "none" ? 0 : DIR_ANGLE[DIR] - phiRef) + EXTRA_YAW;
  const srcToModel = new THREE.Quaternion().setFromAxisAngle(UP, align).multiply(BVH_TO_MODEL);
  const rad2deg = (r) => (r * 180) / Math.PI;
  console.log(
    `  ${spec.name}: 行进 ${travelLen.toFixed(0)}cm @ ${rad2deg(phiTravel).toFixed(0)}°` +
      `  身体朝向 起手 ${rad2deg(phiStart).toFixed(0)}° / 出手 ${rad2deg(phiStrike).toFixed(0)}°(t=${(strikeFrame / FPS).toFixed(2)}s) / 整段 ${rad2deg(phiWhole).toFixed(0)}°` +
      `  β ${rad2deg(Math.atan2(Math.sin(phiTravel - phiFacing), Math.cos(phiTravel - phiFacing))).toFixed(0)}°` +
      `  → 对齐基准 ${usesTravel ? "行进" : "身体"}，整体旋转 ${rad2deg(align).toFixed(0)}° 到 --dir ${DIR}` +
      (EXTRA_YAW ? `（含手工 --yaw ${rad2deg(EXTRA_YAW).toFixed(0)}°）` : "")
  );

  const times = new Float32Array(count);
  const tracks = new Map(TRACKED.map((n) => [n, new Float32Array(count * 4)]));
  const hipTranslation = new Float32Array(count * 3);

  let worstAngle = 0;
  const handPath = [];
  const toePath = [];
  let footMin = Infinity;
  let footMax = -Infinity;
  let liftMin = Infinity;
  let liftMax = -Infinity;
  let liftWho = "";

  /* ── 第一遍：解姿态 + 落地 ── */
  const poses = [];
  const srcDirs = [];
  for (let f = 0; f < count; f += 1) {
    times[f] = f / FPS;
    const srcFk = bvhForward(bvh, bvh.frames[first + f]);
    const { pose, worstAngle: angle } = solveFrame(srcFk, srcToModel);
    worstAngle = Math.max(worstAngle, angle);
    groundPose(pose);
    poses.push(pose);
    // 贴脚之后要重新瞄脚掌，把这一帧的源方向留着
    srcDirs.push({
      L: sourceDirection(srcFk, "LeftAnkle", "LeftToe", srcToModel),
      R: sourceDirection(srcFk, "RightAnkle", "RightToe", srcToModel),
    });
  }

  /* ── 第二遍：贴脚（需要看整段的脚高曲线才能判断哪几帧本该踩地）── */
  const heightOf = (side) => poses.map((pose) =>
    forwardKinematics(rig, pose).get(`${side}_ToeBase`).position.y);
  const masks = { L: plantMask(heightOf("L")), R: plantMask(heightOf("R")) };
  let plantedFrames = 0;
  let plantErr = 0;
  for (let f = 0; f < count; f += 1) {
    let touched = false;
    for (const side of ["L", "R"]) {
      if (!masks[side][f]) continue;
      const err = plantFoot(poses[f], side);
      if (err > 0) {
        plantErr = Math.max(plantErr, err);
        touched = true;
        // IK 转的是大腿小腿，脚掌会跟着歪，重新瞄一次
        if (srcDirs[f][side]) {
          aimTowards(poses[f], `${side}_Foot`, `${side}_ToeBase`, srcDirs[f][side]);
        }
      }
    }
    if (touched) { plantedFrames += 1; groundPose(poses[f]); }
  }

  /* ── 第三遍：度量 + 写轨道 ── */
  for (let f = 0; f < count; f += 1) {
    const pose = poses[f];
    const { hipT, total, who } = groundPose(pose);
    if (total > liftMax) liftWho = who;
    liftMin = Math.min(liftMin, total);
    liftMax = Math.max(liftMax, total);
    hipTranslation[f * 3] = hipT.x;
    hipTranslation[f * 3 + 1] = hipT.y;
    hipTranslation[f * 3 + 2] = hipT.z;

    const fk = forwardKinematics(rig, pose);
    handPath.push(fk.get("R_Hand").position.clone());
    toePath.push({
      L: fk.get("L_ToeBase").position.clone(),
      R: fk.get("R_ToeBase").position.clone(),
    });
    for (const name of ["L_Foot", "R_Foot"]) {
      const y = fk.get(name).position.y;
      footMin = Math.min(footMin, y);
      footMax = Math.max(footMax, y);
    }

    for (const name of TRACKED) {
      const q = pose.q.get(name) ?? rig.byName.get(name).restQ;
      const data = tracks.get(name);
      data[f * 4] = q.x;
      data[f * 4 + 1] = q.y;
      data[f * 4 + 2] = q.z;
      data[f * 4 + 3] = q.w;
    }
  }
  if (plantedFrames) {
    console.log(`           贴脚 ${plantedFrames}/${count} 帧（IK 残余 ≤ ${plantErr.toFixed(4)}）`);
  }

  const timeAccessor = appendFloats(state, times, "SCALAR");
  state.json.accessors[timeAccessor].min = [times[0]];
  state.json.accessors[timeAccessor].max = [times[count - 1]];

  const samplers = [];
  const channels = [];
  const addTrack = (name, data, type, path) => {
    const node = nodeIndexByName.get(name);
    if (node === undefined) return;
    samplers.push({ input: timeAccessor, output: appendFloats(state, data, type), interpolation: "LINEAR" });
    channels.push({ sampler: samplers.length - 1, target: { node, path } });
  };
  for (const [name, data] of tracks) addTrack(name, data, "VEC4", "rotation");
  addTrack("Hip", hipTranslation, "VEC3", "translation");
  state.json.animations.push({ name: spec.name, samplers, channels });

  // 盲改用的客观指标：看不到画面时只能靠这些数字判断动作幅度对不对
  let pathLength = 0;
  let peakSpeed = 0;
  const box = new THREE.Box3();
  for (let i = 0; i < handPath.length; i += 1) {
    box.expandByPoint(handPath[i]);
    if (i > 0) {
      const step = handPath[i].distanceTo(handPath[i - 1]);
      pathLength += step;
      peakSpeed = Math.max(peakSpeed, step * FPS);
    }
  }
  const size = box.getSize(new THREE.Vector3());

  console.log(
    `+ ${spec.name.padEnd(8)} ${(count / FPS).toFixed(2)}s  ${count} 帧  ${channels.length} 通道` +
      `  朝向误差 ≤ ${THREE.MathUtils.radToDeg(worstAngle).toFixed(2)}°`
  );
  console.log(
    `           右手轨迹 长度 ${pathLength.toFixed(3)}  峰值速度 ${peakSpeed.toFixed(2)}/s` +
      `  包围盒 ${size.toArray().map((v) => v.toFixed(2)).join("×")}`
  );
  console.log(
    `           脚高 ${footMin.toFixed(3)} ~ ${footMax.toFixed(3)}  地面基准 ${GROUND_Y.toFixed(3)}` +
      `  髋部升降 ${liftMin.toFixed(3)} ~ ${liftMax.toFixed(3)}` +
      (liftWho ? `（抬得最多是为了让 ${liftWho} 不穿地）` : "")
  );

  // 根位移：BVH 是厘米，用腿长比例换算到模型单位
  const bvhLeg = (() => {
    const byName = new Map(bvh.joints.map((j) => [j.name, j]));
    const knee = byName.get("LeftKnee");
    const ankle = byName.get("LeftAnkle");
    return knee && ankle ? knee.offset.length() + ankle.offset.length() : 80;
  })();
  const modelLeg =
    restFk.get("L_Calf").position.distanceTo(restFk.get("L_Thigh").position) +
    restFk.get("L_Foot").position.distanceTo(restFk.get("L_Calf").position);
  const motion = extractRootMotion(bvh, first, count, modelLeg / bvhLeg, srcToModel);
  if (motion) {
    const fit = footLockRatio(toePath, motion.samples, GROUND_Y);
    /* 平滑：翻滚腾空段的原始曲线有单帧尖峰（实测瞬时速度冲到 13 m/s），
     * 玩起来是一下卡顿。对累计曲线做 [1,2,1] 三点平滑，首末帧固定不动 ——
     * 总位移量分毫不变，只削掉毛刺。 */
    const scaled = motion.samples.map((v) => ({
      forward: v.forward * fit.ratio,
      lateral: v.lateral * fit.ratio,
      up: v.up * fit.ratio,
    }));
    for (let pass = 0; pass < 2; pass += 1) {
      const src = scaled.map((v) => ({ ...v }));
      for (let i = 1; i < scaled.length - 1; i += 1) {
        scaled[i].forward = (src[i - 1].forward + 2 * src[i].forward + src[i + 1].forward) / 4;
        scaled[i].lateral = (src[i - 1].lateral + 2 * src[i].lateral + src[i + 1].lateral) / 4;
        scaled[i].up = (src[i - 1].up + 2 * src[i].up + src[i + 1].up) / 4;
      }
    }
    rootMotion[spec.name] = { fps: FPS, samples: scaled };
    const last = scaled[scaled.length - 1];
    console.log(
      `           支撑脚校准 ${fit.supported}/${count} 帧有支撑` +
        `  倍率 ×${fit.ratio.toFixed(2)}（原始 ${fit.raw.toFixed(2)}${fit.trusted ? "" : "，支撑帧不足半程，不采用"}）` +
        `  → 净移动 ${Math.hypot(last.forward, last.lateral).toFixed(3)}`
    );
    console.log(
      `           根位移 前 ${motion.maxForward.toFixed(3)} 侧 ${motion.maxLateral.toFixed(3)}` +
        ` 上 ${motion.maxUp.toFixed(3)}  净移动 ${motion.netLen.toFixed(3)}` +
        `  净方向 ${((motion.netAngle * 180) / Math.PI).toFixed(1)}°（0=正前，应≈ --dir）`
    );
  }
}

/* 根位移写成独立 JSON，运行时按 clip 名查。
   不塞进 GLB —— 位移不是给 AnimationMixer 用的，它要驱动角色控制器。
   合并式写入：保留其它 clip 已有的曲线，只覆盖本次产出的。 */
/* 位移曲线也按 target 分文件。共用一份会让 Boss 的曲线混进角色的表里 ——
   两者的模型单位换算不同（角色 modelScale 1.804，Boss 3.607），
   混在一起读出来的位移量会差整整一倍。 */
const MOTION_JSON = resolve(
  import.meta.dirname,
  MOTION_FLAG || (TARGET === "boss" ? "../public/models/boss-root-motion.json" : "../public/models/root-motion.json")
);
let existing = {};
try {
  existing = JSON.parse(readFileSync(MOTION_JSON, "utf8"));
} catch {
  existing = {};
}
writeFileSync(MOTION_JSON, JSON.stringify({ ...existing, ...rootMotion }));
console.log("");
console.log(`根位移曲线 → ${MOTION_JSON}（本次 ${Object.keys(rootMotion).length} 条，累计 ${Object.keys({ ...existing, ...rootMotion }).length} 条）`);

state.json.buffers = [{ byteLength: state.bin.length }];
const total = writeGlb(GLB, state.json, state.bin);
console.log("");
console.log(`写回 ${GLB}`);
console.log(`clip: ${state.json.animations.map((a) => a.name).join(", ")}`);
console.log(`大小: ${(total / 1024 / 1024).toFixed(2)} MB`);
