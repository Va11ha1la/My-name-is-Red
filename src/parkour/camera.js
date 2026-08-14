import * as THREE from "three";
import { PARKOUR_RUN_RATE, PARKOUR_RUN_SOURCE_DURATION } from "./runner.js";

/**
 * 跑酷关的追机位。
 *
 * ── 为什么不用 src/camera.js 的 FollowCamera ──
 * 那个是**越肩锁定**镜头：玩家用鼠标转视角、镜头绕着角色转、锁定时还要
 * 把 Boss 框进画面。这一关一样都不需要 —— 玩家不控制视角（他只按四个键），
 * 没有锁定目标，而且镜头必须**始终朝正前方**，因为这一关全部的信息
 * （下一个障碍是什么）都在正前方。
 *
 * 硬套 FollowCamera 的话，要把它的 yaw/pitch/lock/vehicle 四条分支全部
 * 旁路掉，剩下的代码比这个文件还长。形状不同就该分开写。
 *
 * ── 镜头语言：低、近、略仰 ──
 * 幽灵行者那种速度感来自**贴地**：机位越低，掠过的地面在画面里跑得越快。
 * 略微仰视让两侧墙向画面中心收拢，走廊读起来更窄、更压迫。
 * 这两条是这个玩法"帅"的主要来源，不是随手摆的。
 */

/* 基准机位（角色本地系：x 右、y 上、z 前）。z 为负 = 在角色身后。 */
const BASE = Object.freeze({
  /* Normalized frame measurements put the source runner at roughly 9-12% of
     the picture height before a hurdle; a 4.45m chase still rendered 20-23%.
     The long 7.4m chase matches that scale. Action-specific pushes below keep
     slide, burst and wall-exit shots deliberately close. */
  back: 7.4,
  height: 2.05,     // 离地多高。低于 1.8（角色高）时会仰视角色，压迫感来源
  lookAhead: 9.0,   // 注视点落在角色前方多远。**这是可读性的关键**：
                    // 看着角色本人的话，障碍进入视野时已经太近了
  lookHeight: 1.5,
});

/* 视频参考里的墙跑不是只把角色挪到墙上：镜头会顺着墙面侧倾，
   同时拉宽视野，把侧墙暂时读成一块可以踩的“地面”。这些数值导出，
   让无头校验可以直接验证左右方向、幅度和离墙后的回正。 */
export const WALL_CAMERA_FX = Object.freeze({
  /* 参考片 9.9–12.3s 的建筑主轴实测只偏约 0–3°；旋转感主要来自
     脱墙横翻与左右墙切换。持续 10° 会把整条走廊拍歪，反而不像参考。 */
  bankRadians: THREE.MathUtils.degToRad(1.25),
  fovBoost: 6,
  enterSpeed: 9.5,
  exitSpeed: 4.8,
  bankSpeed: 11,
});

/* Synchronized 8.8-13.4s comparison: the reference keeps the wall to one
   side of frame and preserves a readable strip of sky and landing route.
   A 2m inset left the lens inside the wall's near-field, letting it swallow
   70-90% of the image. Keep this named so the composition is testable. */
export const WALL_CAMERA_INSET = 3.05;

/* The isolated 17.5s transfer grows rapidly toward the lens in the source,
   then settles back before landing. This sine envelope reproduces that
   temporary close pass without leaving the normal run camera too close. */
export const WALL_EXIT_CAMERA = Object.freeze({
  duration: 0.76,
  rush: 1.35,
});

/* The 17.0s terminal wall is photographed nearly across the lane: the wall
   becomes the background instead of a thin strip at frame-right. Keep this
   as an explicit, terminal-only composition rather than changing every wall. */
export const HERO_WALL_CAMERA = Object.freeze({
  back: 0.62,
  lookAhead: 0.42,
  exitSideRelease: 1.0,
});

/* The source does not cut straight from the terminal flip to the long chase.
   It holds a medium landing shot, then breathes back before the final wall. */
export const HERO_EXIT_RECOVERY = Object.freeze({
  back: 2.65,
  lookAhead: 2.40,
  releaseRate: 2.8,
});

/* The reference climb is not photographed from a fixed rear tripod. After
   the hands meet the ledge the lens travels to the runner's left, aims a
   little farther left than the hips, and therefore lets the body drift into
   the right half of frame while the platform opens up behind it. */
export const CLIMB_CAMERA_FX = Object.freeze({
  orbitX: -1.45,
  /* Camera faces route-forward (+Z), so screen-right is local -X. A positive
     aim offset places the centred runner on the visual right after orbiting
     the lens to local -X; the opposite sign was caught by the NDC test. */
  lookX: 0.42,
  orbitStart: 0.22,
  orbitFull: 0.70,
  rush: 1.15,
});

/* Fast vaults in the source punch toward the hips during the hand-contact
   and knee-tuck, then release on landing. This is deliberately separate from
   the slower first climb, whose side orbit was calibrated independently. */
export const VAULT_CAMERA_FX = Object.freeze({
  duration: 0.68,
  rush: 1.35,
});

/* The normal scene's run clip lands on alternating feet once per half-cycle.
   Drive the chase camera from that same accelerated contact period:
   a very short landing dip followed by a smaller rebound reads as weight,
   while the low amplitudes keep a nineteen-second run comfortable to watch. */
export const RUN_STEP_CAMERA = Object.freeze({
  period: PARKOUR_RUN_SOURCE_DURATION / (PARKOUR_RUN_RATE * 2),
  dip: 0.028,
  rebound: 0.018,
  directImpact: 0.006,
});

function runStepEnvelope(time) {
  const phase = (((time % RUN_STEP_CAMERA.period) + RUN_STEP_CAMERA.period)
    % RUN_STEP_CAMERA.period) / RUN_STEP_CAMERA.period;
  const impact = Math.exp(-phase * 14);
  const reboundPhase = (phase - 0.22) / 0.15;
  const rebound = Math.exp(-(reboundPhase * reboundPhase));
  return {
    height: -RUN_STEP_CAMERA.dip * impact + RUN_STEP_CAMERA.rebound * rebound,
    impact,
  };
}

/* 各姿态的机位偏移。**镜头跟着动作走**是打击感的一半 ——
   滑铲时镜头压低，玩家能真切感到自己"矮下去了"。 */
const POSE = {
  // The low beam bottoms out at 0.95m. The camera must physically duck below
  // it as well as the character; otherwise the beam occludes the whole frame.
  /* 参考 14.3–14.7s 是贴近肩后的极近低机位，角色占半屏以上。旧版虽然
     降低了镜头，却仍在 3.15m 外并注视前方 9m，所以动作像远处蹲了一下。 */
  slide: { height: -1.30, back: -2.25, lookHeight: -0.90, lookAhead: -8.35 },
  /* Reference burst: shoulder-close but not below a low beam. Camera and
     target offsets were calibrated in the rendered curved route rather than
     inferred from world axes; that route projection flips the intuitive sign. */
  dash: {
    /* BASE is now a 7.4m chase. Preserve the reference's deliberate near-lens
       pass: with the 1.45m burst push this leaves roughly 0.57m at peak, so
       the torso fills the left foreground instead of staying a distant dot. */
    /* Keep the aim several metres down-route. Aiming only 0.6m ahead turns
       the lens back toward the hips and re-centres them; the reference keeps
       the route visible while the near body crosses the frame edge. */
    height: -0.82, back: -5.38, lookHeight: -0.50, lookAhead: -4.50,
    /* Rendered v96–v101 calibration is authoritative here: +local-X kept the
       avatar centred/right on this curved segment; -local-X sends the low
       torso through the reference's screen-left foreground. */
    camX: -1.30, lookX: -0.25, fov: -10,
  },
  /* 参考片的翻越镜头仍在角色正后方，只略微抬高以看见台面和撑手。
     旧版前冲 0.55m 又横甩 1.5m，结果窄台在一帧内膨胀成整块前景，
     手撑阶段反而被遮住。这里保持纵向距离，只做很轻的肩位偏移。 */
  /* 跨台发生在弯道上时，普通 9m 预瞄会让镜头朝弯心看、把角色挤到屏幕
     边缘。动作期间直接注视角色所在里程；相机仍在人物身后，所以台后路线
     依然进入视野，但三次越障都能稳定压回中线。 */
  /* The first climb hugs the ledge instead of floating over it. Keep its
     camera 0.28m lower than the two fast vaults so the ledge stays high in
     frame during the hand-plant phase. */
  climb: { height: 0.0, back: -0.55, lookHeight: 0.04, lookAhead: -9.0 },
  /* Fast vaults need a little more separation than the climb: in the source
     the hurdle never fills the lower half of frame at hand-plant contact. */
  jump: { height: 0.22, back: -0.50, lookHeight: 0.16, lookAhead: -9.0 },
  /* 墙跑：镜头往墙的**反方向**偏，把角色和墙一起框进画面。
     不偏的话角色贴在画面边缘，看不出他是贴着墙在跑。
     这个偏移由 side 决定，所以写成系数不是常量。 */
  /* 参考视频在贴墙时反而把角色收得更近；拉远会让 FOV 扩张和距离后退互相
     抵消，看不出速度变化。4.6-0.35=4.25m，仍给巨型骨架留出构图余量。 */
  /* The 7.4m run chase must not carry onto the wall. Reference wall frames
     enlarge the runner again (roughly a 4.2m camera-to-hips separation). */
  wall: { height: 0.4, back: -3.20, lookHeight: 0.3, lookAhead: -3.6 },
  heroWall: {
    height: 0.48,
    back: HERO_WALL_CAMERA.back - BASE.back,
    lookHeight: 0.26,
    lookAhead: HERO_WALL_CAMERA.lookAhead - BASE.lookAhead,
  },
  /* Reference transfers turn the leaving body into the whole shot: the camera
     rushes in and looks near the hips instead of retaining the normal 9m
     route preview. The old generic look-ahead made a correct flip read as a
     tiny speck between the walls. */
  wallExit: {
    /* Preserve the previously frame-matched 1.8m mid-flip close pass after
       moving the normal chase back to 7.4m. */
    height: 0.35, back: -4.26, lookHeight: -0.65, lookAhead: -7.20,
  },
  swing: { height: 0.72, back: -0.72, lookHeight: 0.55 },
  fall: { height: 1.2, back: 1.4, lookHeight: -1.5 },
};

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth01 = (v) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};

/* 第 7 段右墙拉长后，低梁与膝滑整体后移 6m；爆发掠镜的释放端同步
   延到 218m，保证新位置仍能完整进入贴肩构图。 */
function burstEnvelope(distance) {
  return Math.min(
    smooth01((distance - 190) / 5),
    smooth01((218 - distance) / 5)
  );
}

/* 参考片前两次单墙跑几乎保持水平，只有 9.4 秒后的墙间连续转移和末段
   才明显滚转。不能把同一个 10° 套到所有墙段，否则教学墙也像高潮甩镜。 */
function transferWallIntensity(distance) {
  if (distance < 120) return 0.35;
  if (distance < 185) return 1;
  if (distance < 225) return 0.35;
  return 1;
}

export class ParkourCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(74, aspect, 0.05, 400);
    /* FOV 74 是实测逼出来的：第一版 58°，墙跑段在走廊侧面 4.5m 处，
       从正面看它的近端在 8m 外就**出画**（ndc ≈ −1.02），玩家要跑到
       14m 内才见到红，反应时间不到 1 秒。74° 让红区在 8m 外完整进画，
       同时高速下更宽的 FOV 放大边缘掠过，速度感更强。 */
    this.baseFov = 74;

    this._pos = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._desired = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._localDesired = new THREE.Vector3();
    this._localLook = new THREE.Vector3();
    this._routeFrame = {};

    this.shake = 0;
    this._shakeOffset = new THREE.Vector3();
    /** 0~1。速度线和画面暗角也读它，所有墙跑演出共用一个包络。 */
    this.wallBlend = 0;
    this.bank = 0;
    this._wallSide = 0;
    this.surge = 0;
    this.burstBlend = 0;
    this.heroExitRecovery = 0;
    this._wasHeroWallExit = false;
    /* 首帧不插值：构造之后第一次 update 要直接落到位，
       否则镜头会从原点飞过来（那一下在录像里非常难看）。 */
    this._primed = false;
  }

  /** 重跑时清掉上一次墙跑留下的插值状态，避免镜头从终点斜着飞回起点。 */
  reset() {
    this._primed = false;
    this.wallBlend = 0;
    this.bank = 0;
    this._wallSide = 0;
    this.shake = 0;
    this.surge = 0;
    this.burstBlend = 0;
    this.heroExitRecovery = 0;
    this._wasHeroWallExit = false;
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  /** 撞击/掉落时抖一下。强度会指数衰减。 */
  punch(strength = 1) {
    this.shake = Math.min(1.6, this.shake + strength);
  }

  /** 正确动作/落地的短促前冲。和失误抖动分开，成功反馈不能像受伤。 */
  kick(strength = 1) {
    this.surge = Math.min(1.5, this.surge + strength);
  }

  /**
   * @param runner ParkourRunner
   * @param dt     秒
   * @param time   秒（抖动用，必须外面传 —— 无头脚本要能驱动到确定时刻）
   */
  update(runner, dt, time = 0) {
    const poseName = runner.pose === "jump" && runner.jumpMotion === "climb"
      ? "climb"
      : runner.pose === "slide" && runner.slideMotion === "dash"
        ? "dash" : runner.pose;
    /* 普通单墙结束保持墙跑中景；只有谱面标出的换墙横翻才切贴镜机位。 */
    const cinematicWallExit = poseName === "wallExit" && runner.wallExitCinematic !== false;
    const heroWallCamera = runner.activeWall?.cameraStyle === "heroSide"
      && (poseName === "wall" || poseName === "wallExit");
    if (poseName === "run" && this._wasHeroWallExit) this.heroExitRecovery = 1;
    else if (poseName !== "run") this.heroExitRecovery = 0;
    const heroExitRecovery = poseName === "run" ? this.heroExitRecovery : 0;
    this._wasHeroWallExit = poseName === "wallExit" && heroWallCamera;
    this.heroExitRecovery *= Math.exp(-HERO_EXIT_RECOVERY.releaseRate * dt);
    const poseKey = poseName === "wall" && heroWallCamera
      ? "heroWall"
      : poseName === "wallExit" && !cinematicWallExit ? "wall" : poseName;
    const pose = POSE[poseKey] ?? null;
    const z = runner.distance;
    const burst = burstEnvelope(z);
    this.burstBlend += (burst - this.burstBlend) * (1 - Math.exp(-10 * dt));
    /* The reference camera is already offset before the knee touches down and
       lets the runner pass through the screen-left foreground. Drive that
       lateral composition from distance, not from the keypress, so the first
       readable action frame cannot flash on the mirrored side. */
    const dashFrameBlend = poseName === "dash" ? 1 : this.burstBlend;
    const dashCamX = POSE.dash.camX * dashFrameBlend;
    const dashLookX = POSE.dash.lookX * dashFrameBlend;
    const climbProgress = poseName === "climb"
      ? clamp01((runner.poseTime ?? 0) / (runner.jumpDuration ?? 0.88))
      : 0;
    const climbOrbit = poseName === "climb"
      ? smooth01((climbProgress - CLIMB_CAMERA_FX.orbitStart)
        / (CLIMB_CAMERA_FX.orbitFull - CLIMB_CAMERA_FX.orbitStart))
      : 0;
    const climbCamX = CLIMB_CAMERA_FX.orbitX * climbOrbit;
    const climbLookX = CLIMB_CAMERA_FX.lookX * climbOrbit;
    const climbRush = poseName === "climb"
      ? Math.sin(Math.PI * climbProgress) * CLIMB_CAMERA_FX.rush
      : 0;
    const vaultProgress = poseName === "jump"
      ? clamp01((runner.poseTime ?? 0) / (runner.jumpDuration ?? VAULT_CAMERA_FX.duration))
      : 0;
    const vaultRush = poseName === "jump"
      ? Math.sin(Math.PI * vaultProgress) * VAULT_CAMERA_FX.rush
      : 0;

    /* 角色的横向位置。墙跑时贴在墙边，其余在中间。
       **从 runner 读而不是从 character 读** —— 没有 character 时
       （无头验证）镜头逻辑也要能跑。 */
    /* 墙跑构图（实测两版才定对）：
       - 相机跟在角色**正后方**（偏回走廊中心 0.9m），
       - 注视点**落在角色身上**（charX 全权重）。
       第一版相机偏了 2.2m 又看向 -0.59，角色被推到屏幕右缘
       （NDC 0.86），红墙整体出画 —— 玩家按 ← 却看到角色在右、
       墙在画外，正是"左右相反"的观感来源。 */
    const onWall = runner.pose === "wall";
    const onWallExit = poseName === "wallExit";
    const wallExitProgress = onWallExit && cinematicWallExit
      ? THREE.MathUtils.clamp((runner.poseTime ?? 0) / WALL_EXIT_CAMERA.duration, 0, 1)
      : 0;
    const heroSideBlend = heroWallCamera
      ? (onWall ? 1 : 1 - smooth01(wallExitProgress / HERO_WALL_CAMERA.exitSideRelease))
      : 0;
    const wallStage = transferWallIntensity(z);
    const onJump = runner.pose === "jump";
    const onSwing = runner.pose === "swing";
    const swingProgress = onSwing ? (runner.swingProgress ?? 0) : 0;
    const swingArc = onSwing ? Math.sin(Math.PI * swingProgress) : 0;
    let charX = 0;
    // The reference holds the hurdle actions on the centre line. Earlier
    // alternating shoulder offsets made the avatar arrive left/right of the
    // obstacle even though the source silhouette stays centred throughout.
    let camLateral = 0;
    if (onWall) {
      /* side 的符号约定：**法线方向**。法线从墙指向角色 ——
         角色贴左墙（x<0）时法线朝 +X（n>0），贴右墙时法线朝 −X（n<0）。
         所以 side = −n：n=+1（左墙）→ side=−1。 */
      const side = -Math.sign(runner.wallRunner.normal.x || 1);
      this._wallSide = side;
      charX = side * 4.5;                 // 角色实际贴在墙面上（±4.5）
      /* 同步盲测显示参考中的墙只占一侧，天空和前方落点始终可读；
         镜头内收约 3m，同时继续盯住角色，避免近墙吞掉大半画面。 */
      camLateral = -side * WALL_CAMERA_INSET;
    } else if (onWallExit) {
      /* 离墙翻身不是原地侧空翻：Runner 正把角色从当前墙面送向中线/下一面墙。
         旧镜头仍盯着 x=0，动作虽然放大了，人却始终贴在画面边缘。直接跟随逻辑
         横向位置，让转移中的髋部成为画面中心，同时保留身体横穿走廊的背景动势。 */
      charX = Number.isFinite(runner.lateralPosition) ? runner.lateralPosition : 0;
      /* Hold a trace of the across-lane setup during the first half of the
         hero flip, then release to the centred rear chase for the landing. */
      camLateral = -this._wallSide * WALL_CAMERA_INSET * heroSideBlend;
    }
    const wallExitRush = Math.sin(Math.PI * wallExitProgress) * WALL_EXIT_CAMERA.rush;
    const normalBack = BASE.back + (pose?.back ?? 0) - this.surge * 0.55
      - this.burstBlend * 1.45;
    const heroExitRelease = onWallExit && heroWallCamera ? 1 - heroSideBlend : 1;
    /* Do not teleport from the 0.62m-across-wall setup to the 3.14m rear
       setup on the first flip frame. Release both the base distance and the
       rush together; this keeps the wall behind the body through the peak. */
    const back = (onWallExit && heroWallCamera
      ? THREE.MathUtils.lerp(HERO_WALL_CAMERA.back, normalBack, heroExitRelease)
        - wallExitRush * heroExitRelease
      : normalBack - wallExitRush) - vaultRush
      - climbRush
      - heroExitRecovery * HERO_EXIT_RECOVERY.back;
    /* 高频幅度极小的跑步呼吸，给地面接触以节拍；墙跑时关闭，避免侧倾叠抖。 */
    /* Only ordinary locomotion gets the step pulse. Action poses have their
       own camera language and must not inherit a hidden run oscillation. */
    const runStep = poseName === "run" ? runStepEnvelope(time) : null;
    const runBob = runStep?.height ?? 0;
    /* The source climb camera rises with the hips as they clear the ledge. A
       fixed 2m camera is swallowed by the 1.05m-deep platform in the middle of
       the move, making the avatar disappear even when its root motion is right. */
    const climbCameraLift = poseName === "climb" ? (runner.footHeight ?? 0) * 0.82 : 0;
    const actionLift = onSwing ? (runner.swingLift ?? 0) * 0.62 : climbCameraLift;
    const height = BASE.height + (pose?.height ?? 0) + actionLift
      + runBob - this.burstBlend * 0.22;

    this._localDesired.set(charX + camLateral + dashCamX + climbCamX, height, z - back);
    const normalLookAhead = BASE.lookAhead + (pose?.lookAhead ?? 0) + this.surge * 1.8
      - heroExitRecovery * HERO_EXIT_RECOVERY.lookAhead;
    const actionLookAhead = onWallExit && heroWallCamera
      ? THREE.MathUtils.lerp(HERO_WALL_CAMERA.lookAhead, normalLookAhead, heroExitRelease)
      : normalLookAhead;
    this._localLook.set(
      charX + (poseName === "dash" ? dashLookX : (pose?.lookX ?? 0) + dashLookX)
        + climbLookX,
      BASE.lookHeight + (pose?.lookHeight ?? 0) + actionLift * 0.72,
      z + actionLookAhead
    );
    if (runner.track?.routePoint) {
      runner.track.routePoint(this._localDesired.x, this._localDesired.y,
        this._localDesired.z, this._desired);
      runner.track.routePoint(this._localLook.x, this._localLook.y,
        this._localLook.z, this._desiredLook);
    } else {
      this._desired.copy(this._localDesired);
      this._desiredLook.copy(this._localLook);
    }

    if (!this._primed) {
      this._pos.copy(this._desired);
      this._look.copy(this._desiredLook);
      this._primed = true;
    } else {
      /* 阻尼跟随。**纵向要比横向硬得多**：镜头在 z 上落后于角色的话，
         角色会在画面里前后漂移，那是最晕的一种镜头。
         横向反过来要软，墙跑切换时才有"甩过去"的动感。 */
      const kz = 1 - Math.exp(-26 * dt);
      /* 越障窗口不到一秒，不能沿用普通跟随的慢横移；否则起跑弯道留下的
         旧朝向会吃掉半条动作。只在 jump 期提高横向收敛，离开后仍然柔和。 */
      const actionReframe = onJump || onWallExit;
      const kxy = 1 - Math.exp(-(actionReframe ? 18 : 7) * dt);
      this._pos.z += (this._desired.z - this._pos.z) * kz;
      this._pos.x += (this._desired.x - this._pos.x) * kxy;
      this._pos.y += (this._desired.y - this._pos.y) * kxy;
      this._look.lerp(this._desiredLook, 1 - Math.exp(-(actionReframe ? 26 : 14) * dt));
    }

    /* 抖动。衰减放在赋值之后 —— 先用当前强度抖这一帧，再衰减，
       否则 punch 的第一帧会被打折。 */
    this._shakeOffset.set(0, 0, 0);
    if (this.shake > 0.001) {
      const s = this.shake;
      this._shakeOffset.set(
        Math.sin(time * 47) * 0.16 * s,
        Math.sin(time * 61 + 1.3) * 0.13 * s,
        0
      );
      this.shake *= Math.exp(-7 * dt);
    }
    if (this.burstBlend > 0.001) {
      this._shakeOffset.x += Math.sin(time * 31) * 0.025 * this.burstBlend;
      this._shakeOffset.y += Math.sin(time * 37 + 0.8) * 0.018 * this.burstBlend;
    }
    /* Keep a few millimetres of the contact impulse outside the damped follow
       rig. The larger component above is smoothed; this edge is what makes a
       footfall feel immediate without turning the camera into handheld shake. */
    if (runStep) this._shakeOffset.y -= runStep.impact * RUN_STEP_CAMERA.directImpact;

    this.camera.position.copy(this._pos).add(this._shakeOffset);
    this.camera.lookAt(this._look);

    /* ── 墙跑侧倾 ──
     * 左墙 side=-1 → 负侧倾；右墙 side=+1 → 正侧倾。镜头不是瞬间掰过去，
     * 而是先用 wallBlend 做一次进入/退出包络，再对 bank 自身阻尼。
     * 两层的区别很重要：wallBlend 还会同时驱动速度线和暗角，而 bank 的
     * 单独阻尼让左右墙快速切换时有参考视频里那一下“甩镜”的惯性。 */
    const blendSpeed = onWall ? WALL_CAMERA_FX.enterSpeed : WALL_CAMERA_FX.exitSpeed;
    this.wallBlend += ((onWall ? 1 : 0) - this.wallBlend)
      * (1 - Math.exp(-blendSpeed * dt));
    const route = runner.track?.sampleRoute?.(z, this._routeFrame);
    const routeBank = route ? -route.turn * THREE.MathUtils.degToRad(11) * (1 - this.wallBlend) : 0;
    const swingBank = onSwing
      ? Math.sin((swingProgress - 0.5) * Math.PI) * THREE.MathUtils.degToRad(7)
      : 0;
    const wantBank = this._wallSide * WALL_CAMERA_FX.bankRadians * wallStage * this.wallBlend
      + routeBank + swingBank;
    this.bank += (wantBank - this.bank)
      * (1 - Math.exp(-WALL_CAMERA_FX.bankSpeed * dt));
    this.camera.rotateZ(this.bank);

    /* FOV 和侧倾共用同一条包络：进入墙面时像吸气一样拉开，离墙后慢慢收回。
       12° 是参考视频中能明显看出速度变化、又不会把 9m 走廊拉成鱼眼的上限。 */
    const wallFovScale = 0.55 + 0.45 * wallStage;
    const wantFov = this.baseFov + WALL_CAMERA_FX.fovBoost * wallFovScale * this.wallBlend
      + 8 * this.burstBlend + POSE.dash.fov * dashFrameBlend + 6 * swingArc;
    this.camera.fov += (wantFov - this.camera.fov) * (1 - Math.exp(-8 * dt));
    this.camera.updateProjectionMatrix();
    this.surge *= Math.exp(-7.5 * dt);
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
