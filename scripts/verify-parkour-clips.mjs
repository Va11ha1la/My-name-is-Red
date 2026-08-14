/** 验证跑酷专用骨骼动作的物理姿态，不把“clip 存在”当作通过。 */
import { resolve } from "node:path";
import { readGlb, buildRig, forwardKinematics } from "./lib/rig.mjs";
import { clipTimes, poseAt } from "./lib/clips.mjs";

const target = resolve(import.meta.dirname, "../public/models/mecha.glb");
const state = readGlb(target);
const rig = buildRig(state.json);
const nameOf = (index) => state.json.nodes[index]?.name ?? `#${index}`;
let failures = 0;
const check = (ok, label, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

function clip(name) {
  const animation = state.json.animations.find((item) => item.name === name);
  check(Boolean(animation), `${name} 已烘进 GLB`);
  if (!animation) return null;
  const times = clipTimes(state.json, state.bin, animation);
  return { animation, duration: times.at(-1), frames: times.length };
}

function fkAt(info, fraction) {
  return forwardKinematics(rig, poseAt(
    state.json, state.bin, info.animation, info.duration * fraction, nameOf
  ));
}

console.log("\n── 跑酷骨骼动作 ──\n");
const run = clip("pk_run");
/* 墙跑已按用户要求改回**通用 m_wallrun**（runner.js #applyAction，
   2.5× 循环播放）。左右倾斜是运行时 WallRunner 的 rollAngle(30°)
   按墙侧给的，不再靠两条分开烘的 clip。 */
const wallrun = clip("m_wallrun");
/* 滑铲已按用户要求改回**旧版动捕 m_slide**（runner.js #enterSlide，
   3.0× 播放）。物理姿态判据因此跟着验 m_slide —— 玩法真正播放的那一份。 */
const slide = clip("m_slide");
const dash = clip("pk_dash");
const climb = clip("pk_climb");
const vault = clip("pk_vault");
const swing = clip("pk_swing");
const exitLeft = clip("pk_wall_exit_left");
const exitRight = clip("pk_wall_exit_right");
const dismountLeft = clip("pk_wall_dismount_left");
const dismountRight = clip("pk_wall_dismount_right");

if (run) {
  check(run.duration >= 0.56 && run.duration <= 0.64,
    "parkour sprint keeps the reference full-cycle cadence", `${run.duration.toFixed(2)}s`);
  check(run.frames >= 18, "parkour sprint has enough contact samples", `${run.frames} frames`);
  const rest = forwardKinematics(rig);
  const contactR = fkAt(run, 0.00);
  const contactL = fkAt(run, 0.50);
  /* The re-authored sprint reaches its airborne recovery early in each
     half-step, then holds it before accelerating into contact. */
  const flight = fkAt(run, 0.18);
  const strideR = contactR.get("R_Foot").position.x - contactR.get("L_Foot").position.x;
  const strideL = contactL.get("L_Foot").position.x - contactL.get("R_Foot").position.x;
  const hip = contactR.get("Hip").position;
  const head = contactR.get("Head").position;
  const restFootY = Math.min(rest.get("L_Foot").position.y, rest.get("R_Foot").position.y);
  const flightFootY = Math.min(flight.get("L_Foot").position.y, flight.get("R_Foot").position.y);
  check(strideR >= 0.48 && strideL >= 0.48,
    "parkour sprint alternates long left/right drive steps",
    `${strideR.toFixed(3)} / ${strideL.toFixed(3)}`);
  check(head.x - hip.x >= 0.12,
    "parkour sprint keeps an aggressive forward torso", `lean ${(head.x - hip.x).toFixed(3)}`);
  check(rest.get("Hip").position.y - hip.y >= 0.09,
    "parkour sprint compresses the contact instead of running upright",
    `hip drop ${(rest.get("Hip").position.y - hip.y).toFixed(3)}`);
  check(flightFootY >= restFootY + 0.10,
    "parkour sprint has a readable airborne recovery",
    `flight lift ${(flightFootY - restFootY).toFixed(3)}`);
}

if (wallrun) {
  check(wallrun.duration >= 1.4 && wallrun.duration <= 1.6,
    "m_wallrun 保留通用墙跑原长，2.5× 下循环在 0.6s 内换步",
    `${wallrun.duration.toFixed(2)}s`);
  check(wallrun.frames >= 18, "m_wallrun 有足够的蹬踏采样", `${wallrun.frames} 帧`);
  /* 步幅按**全周期最大**取：0.5 相是两脚交叉的过渡帧（0.139），
     峰值出现在前后蹬踏相。 */
  let maxStride = 0;
  let minFootY = Infinity;
  for (let f = 0; f < 1; f += 0.05) {
    const fk = fkAt(wallrun, f);
    const lf = fk.get("L_Foot").position;
    const rf = fk.get("R_Foot").position;
    maxStride = Math.max(maxStride, Math.abs(lf.x - rf.x));
    minFootY = Math.min(minFootY, lf.y, rf.y);
  }
  check(maxStride >= 0.55, "m_wallrun 蹬踏相两脚形成长前后步幅",
    `峰值 ${maxStride.toFixed(3)} 模型单位`);
  /* 烘焙落地锁定：脚底贴 y=0。墙跑时由 WallRunner 把整身滚转 30°，
     脚底才落到墙面上 —— clip 本身必须保证"脚是朝下的"。 */
  check(minFootY <= 0.08,
    "m_wallrun 脚底贴地烘焙（落地锁定），滚转后脚面即墙面",
    `最低脚高 ${minFootY.toFixed(3)}`);
}

if (slide) {
  check(slide.duration >= 2.6 && slide.duration <= 3.2,
    "旧版 m_slide 保留动捕原长（滑行 + 起身），未被人为裁短",
    `${slide.duration.toFixed(2)}s`);
  const fk = fkAt(slide, 0.5);
  const hip = fk.get("Hip").position;
  const head = fk.get("Head").position;
  const lf = fk.get("L_Foot").position;
  const rf = fk.get("R_Foot").position;
  const silhouette = head.y - Math.min(lf.y, rf.y);
  check(hip.y <= 0.30, "旧版滑铲最深处重心确实降到地面附近", `Hip.y ${hip.y.toFixed(3)}`);
  check(silhouette <= 0.46, "旧版滑铲最深处总高度足以钻过低梁", `骨骼高 ${silhouette.toFixed(3)}`);
  /* 旧版动捕滑铲的姿态特征和 pk_slide 不同：躯干略后仰、双脚并拢前伸 ——
     这正是用户点名要回的样子。这里只验它在真的**向前滑**：双脚都在髋前。 */
  check(lf.x >= hip.x - 0.05 && rf.x >= hip.x - 0.05,
    "旧版滑铲双脚前伸贴地滑行而不是原地蹲", `脚前伸 ${lf.x - hip.x >= -0.05 && rf.x - hip.x >= -0.05}`);
}

if (dash) {
  check(dash.duration >= 0.85 && dash.duration <= 0.95,
    "dash matches the sustained reference knee-slide window", `${dash.duration.toFixed(2)}s`);
  const middle = fkAt(dash, 0.48);
  const hip = middle.get("Hip").position;
  const head = middle.get("Head").position;
  const lf = middle.get("L_Foot").position;
  const rf = middle.get("R_Foot").position;
  const lowHand = Math.min(
    middle.get("L_Hand").position.y, middle.get("R_Hand").position.y
  );
  const handHeightSplit = Math.abs(
    middle.get("L_Hand").position.y - middle.get("R_Hand").position.y
  );
  const shoulderHeightSplit = Math.abs(
    middle.get("L_Upperarm").position.y - middle.get("R_Upperarm").position.y
  );
  const torsoAngle = Math.atan2(head.y - hip.y, head.x - hip.x) * 180 / Math.PI;
  check(hip.y >= 0.28 && hip.y <= 0.48,
    "dash rides on a bent rear knee instead of lying prone", `Hip.y ${hip.y.toFixed(3)}`);
  check(torsoAngle >= 10 && torsoAngle <= 28,
    "dash holds the reference's low forward torso instead of squatting upright",
    `torso ${torsoAngle.toFixed(1)}°`);
  check(Math.abs(lf.x - rf.x) >= 0.34,
    "dash keeps one leg long and one knee folded", `leg split ${Math.abs(lf.x - rf.x).toFixed(3)}`);
  check(lowHand <= hip.y + 0.02,
    "dash skims one hand near the floor", `hand y ${lowHand.toFixed(3)}`);
  check(handHeightSplit >= 0.18,
    "dash braces on one hand while the opposite arm stays high",
    `hand height split ${handHeightSplit.toFixed(3)}`);
  check(shoulderHeightSplit >= 0.08,
    "dash commits the torso onto one shoulder instead of crawling symmetrically",
    `shoulder height split ${shoulderHeightSplit.toFixed(3)}`);
}

if (slide) {
  // A low static squat can pass every clearance check above while still looking
  // lifeless in motion. Sample the contact phase and require visible weight
  // transfer through the hands, feet, head and hip.
  const early = fkAt(slide, 0.18);
  const middle = fkAt(slide, 0.42);
  const late = fkAt(slide, 0.68);
  const dynamicBones = ["L_Hand", "R_Hand", "L_Foot", "R_Foot", "Head", "Hip"];
  const poseDelta = (a, b) => dynamicBones.reduce(
    (sum, bone) => sum + a.get(bone).position.distanceTo(b.get(bone).position),
    0
  );
  const enterTransfer = poseDelta(early, middle);
  const holdTransfer = poseDelta(middle, late);
  const handSweep = Math.max(
    early.get("L_Hand").position.distanceTo(late.get("L_Hand").position),
    early.get("R_Hand").position.distanceTo(late.get("R_Hand").position)
  );
  check(enterTransfer >= 0.28,
    "slide visibly transfers weight after entering", `pose delta ${enterTransfer.toFixed(3)}`);
  check(holdTransfer >= 0.14,
    "slide keeps moving through the hold instead of freezing", `pose delta ${holdTransfer.toFixed(3)}`);
  check(handSweep >= 0.12,
    "slide includes a readable dragging-arm sweep", `hand sweep ${handSweep.toFixed(3)}`);
}

if (vault) {
  check(vault.duration >= 0.62 && vault.duration <= 0.74,
    "vault matches the short hurdle window", `${vault.duration.toFixed(2)}s`);
  const rise = fkAt(vault, 0.30);
  const open = fkAt(vault, 0.56);
  const tuck = fkAt(vault, 0.78);
  const land = fkAt(vault, 0.96);
  const rest = forwardKinematics(rig);
  const leadKnee = rise.get("R_Foot").position.y - rise.get("L_Foot").position.y;
  const riseHands = rise.get("L_Hand").position.distanceTo(rise.get("R_Hand").position);
  const openHands = open.get("L_Hand").position.distanceTo(open.get("R_Hand").position);
  const tuckedFeet = Math.min(tuck.get("L_Foot").position.y, tuck.get("R_Foot").position.y);
  const lateralLegSplit = Math.abs(
    tuck.get("L_Foot").position.z - tuck.get("R_Foot").position.z
  );
  const landingDrop = rest.get("Hip").position.y - land.get("Hip").position.y;
  check(leadKnee >= 0.20,
    "vault clearly leads with one raised knee", `foot-height split ${leadKnee.toFixed(3)}`);
  check(riseHands <= 0.42,
    "vault keeps the arms compact during the take-off", `hand span ${riseHands.toFixed(3)}`);
  check(openHands >= 0.55,
    "vault opens both arms over the ledge", `hand span ${openHands.toFixed(3)}`);
  check(tuckedFeet >= 0.20, "vault compresses both knees after clearing", `min foot y ${tuckedFeet.toFixed(3)}`);
  check(lateralLegSplit <= 0.14,
    "vault keeps the tucked knees centred instead of splitting sideways",
    `lateral split ${lateralLegSplit.toFixed(3)}`);
  check(landingDrop >= 0.12,
    "vault lands in a visibly compressed crouch", `hip drop ${landingDrop.toFixed(3)}`);
}

if (climb) {
  check(climb.duration >= 0.84 && climb.duration <= 0.92,
    "climb matches the reference's readable hand-plant window", `${climb.duration.toFixed(2)}s`);
  /* The extended clip deliberately holds a symmetric two-knee press in its
     middle. Sample the early lead-knee take-off and the later post-ledge open. */
  const takeoff = fkAt(climb, 0.12);
  const compact = fkAt(climb, 0.30);
  const open = fkAt(climb, 0.76);
  const rest = forwardKinematics(rig);
  const restFoot = Math.min(rest.get("L_Foot").position.y, rest.get("R_Foot").position.y);
  const compactFeet = Math.min(compact.get("L_Foot").position.y, compact.get("R_Foot").position.y);
  const leadKneeSplit = Math.abs(
    takeoff.get("L_Foot").position.y - takeoff.get("R_Foot").position.y
  );
  const compactHands = compact.get("L_Hand").position.distanceTo(compact.get("R_Hand").position);
  const compactLegSpan = Math.abs(
    compact.get("L_Foot").position.z - compact.get("R_Foot").position.z
  );
  const openHands = open.get("L_Hand").position.distanceTo(open.get("R_Hand").position);
  check(compactFeet >= restFoot + 0.18,
    "climb clears both feet above the ledge", `min foot y ${compactFeet.toFixed(3)}`);
  check(leadKneeSplit >= 0.10,
    "climb leads with one knee instead of a symmetric bunny-hop",
    `foot-height split ${leadKneeSplit.toFixed(3)}`);
  check(compactHands <= 0.38,
    "climb keeps the arms compact during ascent", `hand span ${compactHands.toFixed(3)}`);
  check(compactLegSpan <= 0.12,
    "climb pulls both knees toward the centre instead of splitting",
    `leg span ${compactLegSpan.toFixed(3)}`);
  check(openHands >= 0.55 && openHands >= compactHands + 0.30,
    "climb opens the arms only after clearing the ledge", `span ${compactHands.toFixed(3)} → ${openHands.toFixed(3)}`);
}

if (swing) {
  check(swing.duration >= 1.04 && swing.duration <= 1.16,
    "swing duration matches the gameplay pendulum", `${swing.duration.toFixed(2)}s`);
  const hang = fkAt(swing, 0.30);
  const tuck = fkAt(swing, 0.48);
  const lh = hang.get("L_Hand").position;
  const rh = hang.get("R_Hand").position;
  const head = hang.get("Head").position;
  const handGap = lh.distanceTo(rh);
  const handHeight = Math.min(lh.y, rh.y) - head.y;
  const tuckedFeet = Math.min(tuck.get("L_Foot").position.y, tuck.get("R_Foot").position.y);
  check(handGap <= 0.20, "swing keeps both hands on the same chain", `gap ${handGap.toFixed(3)}`);
  check(handHeight >= 0.08, "swing hands stay visibly above the head", `height ${handHeight.toFixed(3)}`);
  check(tuckedFeet >= 0.18, "swing tucks both legs through the fast middle", `min foot y ${tuckedFeet.toFixed(3)}`);
}

for (const [label, info] of [["left wall exit", exitLeft], ["right wall exit", exitRight]]) {
  if (!info) continue;
  check(info.duration >= 0.72 && info.duration <= 0.80,
    `${label} duration matches the physical drop envelope`, `${info.duration.toFixed(2)}s`);
  const tuck = fkAt(info, 0.46);
  const inverted = fkAt(info, 0.37);
  const open = fkAt(info, 0.66);
  const landed = fkAt(info, 0.96);
  const tuckFeet = Math.min(tuck.get("L_Foot").position.y, tuck.get("R_Foot").position.y);
  const openSpan = open.get("L_Hand").position.distanceTo(open.get("R_Hand").position);
  const invertedHeadDrop = inverted.get("Hip").position.y - inverted.get("Head").position.y;
  const landedHeadRise = landed.get("Head").position.y - landed.get("Hip").position.y;
  check(tuckFeet >= 0.18, `${label} visibly tucks both feet`, `min foot y ${tuckFeet.toFixed(3)}`);
  check(invertedHeadDrop >= 0.12, `${label} turns the whole body upside down`,
    `Hip.y - Head.y ${invertedHeadDrop.toFixed(3)}`);
  check(openSpan >= 0.42, `${label} opens the arms before landing`, `hand span ${openSpan.toFixed(3)}`);
  check(landedHeadRise >= 0.22, `${label} completes the full roll before landing`,
    `Head.y - Hip.y ${landedHeadRise.toFixed(3)}`);
}

if (exitLeft && exitRight) {
  const leftQuarter = fkAt(exitLeft, 0.20);
  const rightQuarter = fkAt(exitRight, 0.20);
  const leftOffset = leftQuarter.get("Head").position.z - leftQuarter.get("Hip").position.z;
  const rightOffset = rightQuarter.get("Head").position.z - rightQuarter.get("Hip").position.z;
  check(leftOffset * rightOffset < 0,
    "left/right wall exits roll in mirrored directions",
    `head lateral ${leftOffset.toFixed(3)} / ${rightOffset.toFixed(3)}`);
}

for (const [label, info] of [["left wall dismount", dismountLeft], ["right wall dismount", dismountRight]]) {
  if (!info) continue;
  check(info.duration >= 0.72 && info.duration <= 0.80,
    `${label} matches the physical drop envelope`, `${info.duration.toFixed(2)}s`);
  const middle = fkAt(info, 0.45);
  const hip = middle.get("Hip").position;
  const head = middle.get("Head").position;
  const feet = Math.min(middle.get("L_Foot").position.y, middle.get("R_Foot").position.y);
  check(head.y - hip.y >= 0.20, `${label} keeps the torso upright instead of flipping`,
    `Head.y - Hip.y ${(head.y - hip.y).toFixed(3)}`);
  check(feet >= 0.10, `${label} keeps a readable airborne knee drive`, `min foot y ${feet.toFixed(3)}`);
}

console.log("");
if (failures) {
  console.error(`✗ 跑酷骨骼动作 ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 跑酷骨骼动作的时长、抓链、低姿、前倾、步幅和左右镜像全部通过");
