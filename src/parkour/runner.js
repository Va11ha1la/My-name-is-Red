import * as THREE from "three";
import { WallRunner } from "../wallrun.js";
import {
  TRACK, endlessSpeed, endlessRank,
  PARKOUR_MAX_HP, PARKOUR_DMG_GOOD, PARKOUR_DMG_MISS, PARKOUR_DMG_FALL,
  PARKOUR_INVINCIBLE, ENDLESS_WIN_DISTANCE,
} from "./chart.js";

/* Parkour keeps the normal game's original locomotion clip. Only its playback
   rate changes to match the faster automatic travel speed; the skeleton pose
   itself is not replaced by a reference-authored sprint. */
export const PARKOUR_RUN_CLIP = "run";
export const PARKOUR_RUN_SOURCE_DURATION = 1.291667;
export const PARKOUR_RUN_RATE = 2.05;

/**
 * 墙跑的**触发提前量**（米）。0 = 跑到墙段起点那一刻才贴上去。
 *
 * ── 这个 0 是两次真实 bug 换来的，不是"还没调" ──
 *
 * 第一版在**按下键的那一刻**就贴墙。提前 3 米按的玩家会被瞬间挪到墙段
 * 起点，而 `distance` 还停在 3 米之前 —— 角色贴在墙上，判定却认为他还在
 * 坑口外。下一帧 hasFloorAt 判掉落。
 * 治法是把"判定"和"动作"分开：按下时判定（这是音游的语义 —— 踩没踩准
 * 取决于你什么时候按），跑到跟前时才做动作。
 *
 * 第二版有了提前量（0.45m），仍然每段墙都掉。因为提前量把上墙点推到了
 * 墙段的 z 范围**之外**（139.77 < 140），WallRunner 的 #pastEnd 判
 * 「跑过了这一面的尽头」当场成立，墙跑第一帧就结束。
 *
 * 所以正确的关系是：**上墙点必须落在墙段之内**，坑再比它晚一点开始。
 *
 *     o.start ≤ 上墙点 < o.start + TRACK.pitInset
 *
 * 留成一个具名常量而不是直接写死 0：这个约束需要一个能被断言的名字，
 * verify-parkour.mjs 拿它和 pitInset 比。
 */
export const WALL_FIRE_LEAD = 0;

/* 参考逐帧中，攀越动作在接触台沿约 0.2s 前已经明显抬身。14m/s 下取
   3m 提前量，接触台沿时动作约进行到 24%，根抬升约 0.9m；既不会像旧版
   3.92m 那样远离平台就漂起，也不会像 1m 版那样先钻进台沿再抬身。 */
export const CLIMB_FIRE_LEAD = 3.0;

/**
 * 跑者状态机：**这一关的全部玩法**。
 *
 * ── 输入模型：四个键，每个障碍只有一个正确答案 ──
 * 用户要的是"3D 版 muse dash"。Muse Dash 只有两个键（打上/打下），
 * 它的乐趣**不来自**操作复杂度，而来自"看到什么 → 按对应的键 → 踩在点上"。
 * 所以这里刻意不做成自由跑酷（那是另一种游戏，要求玩家自己规划路线）：
 *
 *   ↑ / W / 空格   跳     —— 过路障
 *   ↓ / S          滑铲   —— 过低梁
 *   ← / A          左墙跑 —— 过左侧红墙段
 *   → / D          右墙跑 —— 过右侧红墙段
 *
 * 左右分开而不是一个"墙跑键"：赛道两侧都有墙，一个键的话系统得**替玩家
 * 选边**，那就把这一关唯一的方向性判断拿掉了。分开之后 zigzag（左右交替）
 * 才真的是一段连招，而不是连按四次同一个键。
 *
 * ── 前进是自动的，玩家不控制速度也不控制横向 ──
 * 这是和主游戏最大的区别，也是"音游"三个字的实际含义：
 * 玩家唯一要做的决定是**什么时候按哪个键**。给了横向自由度的话，
 * "绕过去"永远比"按对键"省事，整关就散了（车道那一版已经犯过一次，
 * 见 chart.js 里 lane 被删掉的说明）。
 *
 * ── 判定读 course，不读几何 ──
 * 障碍清单是 chart.js 展开出来的那一份，赛道几何也读它。所以
 * "看到的"和"判定的"不可能漂移 —— 这条管线上最贵的坑全是两处实现。
 */

/* ── 判定窗口 ────────────────────────────────────────────────────
 *
 * 单位是**米**，不是秒 —— 整个玩法的轴是距离（见 chart.js 文件头）。
 * 14m/s 下换算成时间：
 *
 *   earlyWindow 18m  → 提前 1.29 秒就能按。**故意给得很宽**，
 *                      因为用户明确要"不要太难，主打爽"。按早了不惩罚，
 *                      系统记住这个意图，等玩家跑到障碍前自动生效
 *   lateGrace   1.2m → 撞上之后还有 0.086 秒的补救。这是"手慢了一点点"
 *                      和"根本没按"的分界线，没有它的话高速下会有大量
 *                      "我明明按了"的冤枉失败
 */
export const JUDGE_WINDOW = Object.freeze({
  earlyWindow: 18,
  lateGrace: 1.2,
  /* 评级按**触发点离障碍起点的距离**分档。近 = 踩得准。
     和 Boss 战的 JUDGE 一样是三档，但这里最宽的一档也算过关 ——
     跑酷关的失败只有"没按"和"按错键"两种，按对了就不该挂。 */
  perfect: 4.0,
  good: 9.0,
});

/* ── 动作时长（秒）──
 * 从 COMBAT 表的 timeScale 和 clip 时长倒推的近似值。**判定不吃这些数**
 * （判定只看位置），它们只决定动画播多久、以及滑铲/跳跃的"低姿态窗口"
 * 有多长。写成常量而不是每帧查 clip：clip 时长是加载后才知道的，
 * 而状态机必须在无头环境下也能跑（verify-parkour.mjs 不起浏览器）。
 */
const SLIDE_TIME = 0.68;
/* 旧版 m_slide 全长 2.93s（滑行 + 起身），4.5× 下播完约 0.65s ——
   滑铲姿态时长与之对齐。用户实测：3.0× 前摇还是太慢，要"超级加速"。
   4.5× 下深蹲中段（clip 1.3~2.6s ≈ 姿态 0.29~0.58s）正好压在
   低梁通过窗口（触发 + 0.5s）上，前摇只剩约 0.29 秒。 */
const SLIDE_LEGACY_TIME = 0.72;
export const DASH_TIME = 0.90;
const JUMP_TIME = 0.68;
/* The 43-frame reference extraction shows readable climb motion from roughly
   frame 13 through frame 39: about 0.87s at 30fps. The previous 0.56s state
   crossed the ledge in three browser samples and hid the hand-plant entirely. */
export const CLIMB_TIME = 0.88;
const SWING_TIME = 1.10;
/* The authored vault already raises both feet relative to the hip. Reusing the
   full collision parabola as visual root motion double-counts that lift and
   makes the character float a body-height above the obstacle. */
export const VAULT_VISUAL_LIFT = 0.60;
/* 接触式攀越的双脚必须真正越过 1.05m 台沿。其专用骨骼已经收腿，但旧版
   仍乘 0.60，实拍只露出头肩、身体被墙沿吃掉；攀越单独保留更多根抬升。 */
export const CLIMB_VISUAL_LIFT = 1.08;

/* 角色在各姿态下的碰撞高度（米）。判定拿它和障碍的 clearance 比。
   站立 1.8 是 character.js 的 TARGET_HEIGHT；滑铲 0.7 和跳跃时的
   足底高度都是姿态的物理表达，不是拍脑袋 —— 它们必须分别小于/大于
   chart.js 里那两个 clearance，且留出余量（见那边的说明）。 */
const STAND_HEIGHT = 1.8;
const SLIDE_HEIGHT = 0.7;

/* 跑酷关的墙跑手感。位移/贴墙仍复用战斗关，只覆盖跑酷镜头需要的参数。
   理由写在 wallrun.js 的 WALLRUN_DEFAULTS 上。 */
export const PARKOUR_WALLRUN = Object.freeze({
  /* 一段墙 12~16m，速度 15.8m/s，跑完要 0.76~1.01 秒。战斗关的 1.15s
     会让最长那段墙**跑不到头**（掉进坑里），所以拉到 2.0。
     实际结束由"跑过这一面的尽头"决定，超时只是兜底。 */
  runTime: 1.4,
  /* 比赛道速度（14）略慢一点点。刻意的：贴墙时略微被拖慢，落地后
     "追回来"的那一下是墙跑段的爽点。差太多会读成卡顿，所以只差 2.5。 */
  runSpeed: 15.8,
  riseTime: 0.14,
  /* 墙跑倾斜角。用户拍板：按墙的类型（左/右）对模型**倾斜 30°**，
     WallRunner 用 side 符号自动选方向（左墙向左倾、右墙向右倾）。
     脚贴墙由 track.js 的 phantom 碰撞体补偿（WALL_FOOT_OFFSET）保证：
     中心比墙面多外退 r×sin30° ≈ 0.24m，30° 下脚底正好落在墙面上。 */
  rollAngle: THREE.MathUtils.degToRad(30),
  /* 离墙不是瞬间“吸回地面”。参考视频里会先蹬墙、横滚，再落地接跑。 */
  /* 16.4-19.3s synchronized capture: the isolated final transfer remains
     airborne for roughly 0.75s. The old 0.60s envelope showed only about
     0.4s of readable flip after camera/action blending and landed early. */
  dropTime: 0.76,
  /* 参考逐帧里横翻中段仍明显悬在平台沿上方，最后约 0.15s 才落地。
     线性下降会让倒置姿态的手提前碰地，读成手翻而不是离墙腾跃。 */
  dropExponent: 2.0,
  /* Reference wall exits push upward before rolling across the corridor.
     Without this impulse the inverted head grazes the deck and reads as a
     cartwheel even though the authored skeleton completes a full side flip. */
  exitLift: 0.45,
  /* 不拐。赛道是直的，战斗关那 26° 会把角色送到走廊另一侧去。 */
  exitTurn: 0,
});

/**
 * 一次判定的结果。
 *   grade   perfect / good / ok —— 过了
 *   miss    没按 / 按错键 —— 失败
 */
function grade(distance) {
  if (distance <= JUDGE_WINDOW.perfect) return "perfect";
  if (distance <= JUDGE_WINDOW.good) return "good";
  return "ok";
}

export class ParkourRunner {
  /**
   * @param track  buildTrack() 的返回值
   * @param character 可为 null —— **状态机必须能脱离角色跑**，
   *                  这样 verify-parkour.mjs 不用起浏览器就能验判定
   */
  constructor(track, character = null) {
    this.track = track;
    this.character = character;
    this.wallRunner = new WallRunner(PARKOUR_WALLRUN);

    /* 玩法位置和渲染位置分离。body 永远活在直的 (x,distance) 判定空间，
       character 才经过 track.routePoint 弯到世界；曲线路线因此不会复制碰撞逻辑。 */
    this._body = {
      position: new THREE.Vector3(0, 0, 0),
      yaw: 0,
      modelScale: character?.modelScale || 1,
      airLift: 0,
      roll: 0,
      setRootLift(v) { this.airLift = Math.max(0, (v ?? 0) * this.modelScale); },
      setRoll(v) { this.roll = v ?? 0; },
    };
    /* 旧诊断脚本读过 _proxy；保留别名，但现在真机/无头共用同一个 body。 */
    this._proxy = this._body;
    this._worldPosition = new THREE.Vector3();
    this._routeFrame = {};

    /** 沿赛道的进度（米）。**这是这一关唯一的时间轴。** */
    this.distance = 0;
    this.speed = track.chart.speed;

    /* ── 无尽模式 ──
     * 血条规则（用户拍板）：**只扣不回** —— good 扣 3、miss/掉坑各扣 20、
     * perfect 不回血。受伤后 1.2s 无敌（期间不吃第二下）+ 角色闪烁。
     * HP 归零死亡重来，跑到 1.5km（ENDLESS_WIN_DISTANCE）过关。
     * 速度随里程递进（chart.endlessSpeed），WallRunner 的沿墙速度每帧同步，
     * 保证"贴墙略快于地面"的手感在 20m/s 时仍然成立。 */
    this.endless = !!track.chart.endless;
    this.hp = this.endless ? PARKOUR_MAX_HP : 0;
    this.invincible = 0;
    this.outReason = null;
    /* 掉坑去重的锚：掉坑永远发生在墙的**漏判之前**（坑的终点在墙段终点
       之前，先漏判再掉同一面墙的坑在物理上不存在）。所以掉坑计一次血，
       随后的漏判看到"已经掉过它的坑"就不再重复扣 ——
       一面没按的墙 = 扣一次血，不是两次。 */
    this.lastFallWall = null;
    /** 最近一次受伤（main.js 弹红闪/镜头打击用）。 */
    this.lastDamage = null;

    /* 姿态。'run' | 'slide' | 'jump' | 'swing' | 'wall' | 'fall' */
    this.pose = "run";
    this.poseTime = 0;
    this.slideMotion = "slide";
    this.slideDuration = SLIDE_TIME;
    this.jumpDuration = JUMP_TIME;
    this.jumpMotion = "vault";
    this.activeSwing = null;
    this.activeWall = null;
    /* camera.js 只在真正的换墙段做贴镜横翻；普通教学墙保持中景蹬离。 */
    this.wallExitCinematic = false;
    this.wallExitStartX = 0;

    /* 玩家按下但还没生效的意图。**这是"提前按"能 work 的全部机制**：
       按下时不立刻做动作，而是记下来；跑到障碍跟前再兑现。
       没有这个的话，玩家必须在障碍前 0 米那一瞬间按 —— 那不是爽，是刁难。 */
    this.intent = null;        // { action, at } —— at 是按下时的 distance

    /* 已经判过、但动作还没做的那一发。**判定和动作必须分开** ——
       见 WALL_FIRE_LEAD 的说明，合在一起会让每段墙都掉一次。 */
    this.armed = null;         // { obstacle, grade }

    /* 每个障碍的判定状态。用下标而不是 Set：course 是排好序的，
       播放头单调前进，下标查是 O(1)。 */
    this.cursor = 0;
    this.results = [];         // { obstacle, grade } | { obstacle, miss }

    this.combo = 0;
    this.bestCombo = 0;
    this.perfect = 0;
    this.good = 0;
    this.missed = 0;
    this.finished = false;
    this.failed = false;

    /* 掉进坑里之后的复位。**不做"读档重来"** —— 用户明确要"主打爽"，
       一个 800 米的关卡让人从头再跑一遍是最快的劝退方式。
       掉下去 = 扣一次连击、原地拉回赛道继续跑。 */
    this.fallTime = 0;

    /* 截图/像素校验时置 true，update 直接返回。见 update() 里的说明。 */
    this.paused = false;

    this._vec = new THREE.Vector3();
    /** 最近一次判定，给 HUD 弹字用。消费一次就清掉。 */
    this.lastJudge = null;
  }

  /** 当前正在逼近、还没判定的那个障碍。null = 前面暂时没东西。 */
  get pending() {
    return this.track.course[this.cursor] ?? null;
  }

  /** 离下一个障碍还有多少米。没有障碍时 Infinity。 */
  get distanceToNext() {
    const o = this.pending;
    return o ? o.start - this.distance : Infinity;
  }

  /** 进度 0~1，给 HUD 的进度条。无尽模式没有终点，返回 null（HUD 显示距离）。 */
  get progress() {
    if (this.endless) return null;
    return THREE.MathUtils.clamp(this.distance / this.track.total, 0, 1);
  }

  /**
   * 玩家按了一个键。
   *
   * **不在这里做判定** —— 只记录意图。真正的判定发生在 update() 里，
   * 当玩家跑到障碍跟前时。这样"提前 1.3 秒按"和"卡着点按"效果一样，
   * 区别只在评级。
   *
   * @param action "jump" | "slide" | "wallLeft" | "wallRight"
   */
  press(action) {
    if (this.finished || this.failed) return;

    /* ── 空中取消：按 ↓（滑铲）直接落地 ──
     * 跳跃 / 荡链 / 离墙横翻中按滑铲 = 立刻放弃滞空、落地进滑铲，
     * 没有后摇（用户原话"可以直接落地去除后摇"）。下降走 pk_vault 的
     * 收腿姿态，落地瞬间接 m_slide 深蹲。 */
    if (action === "slide" && ["jump", "swing", "wallExit"].includes(this.pose)) {
      if (this.pose === "wallExit") this.wallRunner.cancel(this.#characterProxy());
      this.activeSwing = null;
      this.activeWall = null;
      this.wallExitCinematic = false;
      this.#enterSlide(null);
      /* 意图照常记录：离低梁够近的话，这一按仍然算那个低梁的输入。
         按 ↓ 是唯一的滞空取消出口 —— 快速落地技巧（用户点名）。 */
    }
    /* 滞空锁定（用户：跳起来落地前不能切换动作）：**跳跃姿态**中
       再按 ↑/←/→ 会被吞掉 —— 否则角色会在空中突然变招，读起来像抽帧。
       ↓ 已在上面处理，不在锁定范围。
       离墙横翻（wallExit）和荡链（swing）**不锁**：末段双墙 12m 净距
       （视频锁定量）和墙→荡链连招本来就要在滞空中预按下一发。 */
    if (this.pose === "jump" && action !== "slide") return;

    /* 空按（前面没有障碍、或者太远）也要让动作播出来 —— 这一关的
       手感有一半来自"我按了它就动"。判定该扣的照扣，但不能吞掉动作。 */
    this.intent = { action, at: this.distance };

    const o = this.pending;
    const gap = o ? o.start - this.distance : Infinity;
    // 太远就只是个空动作，立刻播、不占用意图（避免它一直挂到下一个障碍）
    if (gap > JUDGE_WINDOW.earlyWindow) {
      this.#playIdleAction(action);
      this.intent = null;
    }
  }

  /** 前面没障碍时的空按。播动作但不判定。 */
  #playIdleAction(action) {
    if (action === "jump" && this.pose === "run") this.#enterJump(null);
    else if (action === "slide" && this.pose === "run") this.#enterSlide();
    // 空按墙跑什么都不做：没有墙时贴不上去，硬播会让角色横着飘一段
  }

  #enterSlide(obstacle = null) {
    this.pose = "slide";
    this.poseTime = 0;
    const wantsDash = obstacle?.motion === "dash";
    this.slideMotion = wantsDash ? "dash" : "slide";
    this.slideDuration = wantsDash ? DASH_TIME : SLIDE_LEGACY_TIME;
    const animator = this.character?.animator;
    /* 普通滑铲固定用**旧版 m_slide**（动捕原版，用户点名要回）。
       4.5× 是用户实测后的速度（3.0× 前摇仍太慢，要"超级加速"）：
       深蹲中段压到姿态 0.29~0.58s，前摇约 0.29 秒，正好盖住低梁通过窗口。
       膝滑爆发（dash）仍用 pk_dash：那是逐帧还原参考片的镜头动作。 */
    const clip = wantsDash
      ? (animator?.has?.("pk_dash") ? "pk_dash" : "m_slide")
      : "m_slide";
    animator?.play?.(clip, { fade: 0.045, timeScale: clip === "pk_dash" ? 1 : 4.5 });
  }

  #enterJump(obstacle = null) {
    this.pose = "jump";
    this.poseTime = 0;
    const wantsClimb = obstacle?.motion === "climb";
    this.jumpMotion = wantsClimb ? "climb" : "vault";
    this.jumpDuration = wantsClimb ? CLIMB_TIME : JUMP_TIME;
    const animator = this.character?.animator;
    const authored = wantsClimb ? "pk_climb" : "pk_vault";
    const clip = animator?.has?.(authored) ? authored : "m_jump";
    animator?.play?.(clip, { fade: 0.045, timeScale: clip === authored ? 1 : 2.15 });
  }

  #enterSwing(obstacle) {
    this.pose = "swing";
    this.poseTime = 0;
    this.activeSwing = obstacle;
    const animator = this.character?.animator;
    const clip = animator?.has?.("pk_swing") ? "pk_swing" : "m_jump";
    animator?.play?.(clip, { fade: 0.035, timeScale: clip === "pk_swing" ? 1 : 1.35 });
  }

  /** 角色当前的碰撞高度（米）。判定拿它和 clearance 比。 */
  get poseHeight() {
    if (this.pose === "slide") return SLIDE_HEIGHT;
    return STAND_HEIGHT;
  }

  /**
   * 角色在直线判定空间里的横向位置。墙间翻身时它会从一侧墙面穿过走廊；
   * 镜头必须跟这条真实轨迹，而不能把角色仍然当作位于 x=0。
   */
  get lateralPosition() {
    return this._body.position.x;
  }

  /**
   * 跳跃的足底高度（米）。用抛物线算 —— **不读动捕曲线**：
   * 那条曲线要加载 root-motion.json，而状态机必须能脱离资源跑。
   * 峰值 1.6m 和 COMBAT.jump 的实测峰值一致（见 main.js 的 liftScale 说明）。
   */
  get footHeight() {
    if (this.pose !== "jump") return 0;
    const t = THREE.MathUtils.clamp(this.poseTime / this.jumpDuration, 0, 1);
    return 4 * 1.30 * t * (1 - t);     // 快速贴障翻越，避免普通跳跃那种悬浮感
  }

  /** 抓链阶段的规范化进度和足底离桥面高度，镜头与链体也读同一条包络。 */
  get swingProgress() {
    if (this.pose !== "swing") return 0;
    return THREE.MathUtils.clamp(this.poseTime / SWING_TIME, 0, 1);
  }

  get swingLift() {
    const t = this.swingProgress;
    return this.pose === "swing" ? Math.sin(Math.PI * t) * 2.45 : 0;
  }

  /**
   * 每帧推进。
   *
   * @param dt 秒
   * @returns 这一帧发生的事件（给演出层用）：
   *          { judged? , missed? , fell? , finished? }
   */
  update(dt) {
    if (this.finished || this.failed) return {};

    /* 暂停。截图/像素校验脚本用：跳 distance 之后要停住等镜头跟到位，
       不停的话角色在等待的 1 秒里又跑出十几米（实测踩过 ——
       "墙段近景"拍到的是墙**中间**甚至坑里）。 */
    if (this.paused) return {};

    const events = {};

    /* 无敌窗口衰减：受伤后 1.2s 内不吃第二下。 */
    this.invincible = Math.max(0, this.invincible - dt);

    /* 速度随里程递进（无尽模式）。墙跑速度每帧同步 —— WallRunner 每帧读
       tuning.runSpeed，"贴墙略快于地面"的手感在所有速度档都成立。 */
    this.speed = this.endless ? endlessSpeed(this.distance) : this.track.chart.speed;
    this.wallRunner.tuning.runSpeed = this.speed + 1.8;

    this.poseTime += dt;

    /* ── 1. 前进 ──
     * **distance 只能有一个主人。** 墙跑期间由 WallRunner 接管（它按自己的
     * 速度沿墙推进，还要绕过盒子的几何），这里就不能再加一次 ——
     * 两个都加是双倍速度，而且表现为"墙跑时莫名其妙冲得特别快"，
     * 很难联想到是两处各推进了一次。掉落段同理，它自己管推进（见第 5 步）。 */
    if (this.pose === "wall") {
      const proxy = this.#characterProxy();
      const before = proxy.position.z;
      const state = this.wallRunner.update(dt, proxy);
      this.distance += proxy.position.z - before;
      if (state === "exit") {
        this.pose = "wallExit";
        this.poseTime = 0;
        this.wallExitCinematic = this.activeWall?.exitStyle === "flip";
        this.wallExitStartX = proxy.position.x;
        const animator = this.character?.animator;
        const prefix = this.wallExitCinematic ? "pk_wall_exit" : "pk_wall_dismount";
        const authored = this.wallRunner.side > 0
          ? `${prefix}_left` : `${prefix}_right`;
        if (animator?.has?.(authored)) {
          animator.play(authored, { fade: 0.035, timeScale: 1 });
        } else if (animator?.has?.("m_sideflip")) {
          animator.play("m_sideflip", { fade: 0.035, timeScale: 1.65 });
        } else {
          animator?.stopOneShot?.(0.06);
        }
      } else if (state === "idle") {
        this.pose = "run";
        this.poseTime = 0;
        this.character?.animator?.stopOneShot?.(0.08);
      }
    } else if (this.pose === "wallExit") {
      const proxy = this.#characterProxy();
      this.distance += this.speed * dt;
      proxy.position.z = this.distance;
      const state = this.wallRunner.update(dt, proxy);
      if (state === "idle") {
        this.pose = "run";
        this.poseTime = 0;
        this.activeWall = null;
        this.wallExitCinematic = false;
        this.character?.animator?.stopOneShot?.(0.07);
      }
    } else if (this.pose !== "fall") {
      this.distance += this.speed * dt;
    }

    /* ── 2. 姿态收尾 ── */
    if (this.pose === "slide" && this.poseTime >= this.slideDuration) {
      this.pose = "run";
      this.poseTime = 0;
    }
    if (this.pose === "jump" && this.poseTime >= this.jumpDuration) {
      this.pose = "run";
      this.poseTime = 0;
    }
    if (this.pose === "swing"
      && (this.poseTime >= SWING_TIME || this.distance >= (this.activeSwing?.end ?? Infinity))) {
      this.pose = "run";
      this.poseTime = 0;
      this.activeSwing = null;
      this.character?.animator?.stopOneShot?.(0.06);
    }

    /* ── 3. 兑现意图：判定 ──
     * 玩家按下的键，在进入判定窗口时结算。**这一步只判，不做动作** ——
     * 动作在第 3b 步、真的跑到障碍跟前时才做。分开的理由见 WALL_FIRE_LEAD。 */
    const o = this.pending;
    if (o && this.intent) {
      const gap = o.start - this.distance;
      if (gap <= JUDGE_WINDOW.earlyWindow) {
        const want = this.#actionFor(o);
        if (this.intent.action === want) {
          /* 按对了。**评级按"按下时离障碍多远"**，不是按现在多远 ——
             后者会让所有人都拿 perfect（因为兑现总是发生在障碍跟前）。 */
          const pressGap = o.start - this.intent.at;
          const g = grade(Math.abs(pressGap));
          this.#resolve(o, g);
          events.judged = { obstacle: o, grade: g };
          this.armed = { obstacle: o, grade: g };
          this.intent = null;
        } else {
          /* 按错键。**不立刻判失败** —— 玩家还有时间改按正确的那个，
             而且错按也该把动作播出来（按了没反应比按错更难受）。
             先把动作播掉，再清意图；顺序反了就读不到 action 了。 */
          const wrong = this.intent.action;
          this.intent = null;
          this.#playIdleAction(wrong);
        }
      }
    }

    /* ── 3b. 兑现意图：做动作 ──
     *
     * 每种障碍的触发点不同，因为**它们要覆盖的区间不同**：
     *
     *   墙跑  离起点 WALL_FIRE_LEAD(0m) 时贴上去。早了会踩空坑口，
     *         晚了会贴到墙段中间（前半段白白掉下去）
     *   滑铲  提前 SLIDE_TIME×speed×0.5 触发，让**低姿态的中段**压在梁上。
     *         贴着梁才铲的话，起铲的前几帧人还站着，照样撞
     *   跳跃  同理，提前半个跳跃行程，让**抛物线的顶点**落在路障上
     */
    if (this.armed) {
      const a = this.armed.obstacle;
      const gap = a.start - this.distance;
      let fireAt;
      if (a.type === "wall") fireAt = WALL_FIRE_LEAD;
      else if (a.type === "swing") fireAt = 0.25;
      else if (a.type === "low") {
        const duration = a.motion === "dash" ? DASH_TIME : SLIDE_LEGACY_TIME;
        fireAt = duration * this.speed * 0.5;
      }
      /* 首段是接触式攀越：先缓存输入，到台沿前 3m 开始抬身。1m 版接触时
         只有约 0.36m 根抬升，角色会被 1.05m 台沿整段吞掉；旧版 3.92m
         又会在离墙很远时凭空起跳。 */
      else fireAt = a.motion === "climb" ? CLIMB_FIRE_LEAD : JUMP_TIME * this.speed * 0.5;

      if (gap <= fireAt) {
        this.#applyAction(a);
        this.armed = null;
      }
    }

    /* ── 4. 兜底判定：跑到跟前了还没结算 ──
     *
     * 第 3 步只处理"玩家按了键"。这里处理另外两种情况：
     *
     *   a) 没按键，但姿态碰巧对（比如上一个障碍的滑铲还没收完，
     *      正好铲过了这个低梁）。**这要算过** —— 物理上他确实过去了，
     *      判他失败会让玩家觉得系统在耍赖。评级给最低档 ok。
     *   b) 没按键，姿态也不对 = 撞上了。
     *
     * 墙段的失败判在第 5 步（掉进坑里），不在这里 —— 它的门槛是
     * **跑完整段**：中途才上墙也还有救，跑过 end 都没上去才算漏。
     */
    const cur = this.pending;
    if (cur) {
      const late = this.distance > cur.start + JUDGE_WINDOW.lateGrace;
      if (late && this.#poseClears(cur)) {
        this.#resolve(cur, "ok");
        events.judged = { obstacle: cur, grade: "ok" };
      } else if (cur.type === "wall") {
        if (this.distance > cur.end) {
          events.missed = cur;
          if (this.#miss(cur)) events.finished = true;
        }
      } else if (late) {
        events.missed = cur;
        if (this.#miss(cur)) events.finished = true;
      }
    }

    /* ── 5. 脚下有没有地板 ──
     * 墙跑段下面是坑。没在墙上又跑到坑上方 = 掉下去。 */
    if (this.pose !== "wall" && this.pose !== "wallExit" && this.pose !== "swing" && this.pose !== "fall"
      && !this.track.hasFloorAt(this.distance)) {
      /* 跳跃中可以短暂越过坑口（那是玩家在起跳上墙的那一瞬间），
         所以只在足底贴地时才算掉。 */
      if (this.footHeight < 0.25) {
        this.pose = "fall";
        this.poseTime = 0;
        this.combo = 0;
        events.fell = true;
        /* 下落动作用 pk_vault（用户点名）：收腿 + 落地下蹲，替换掉
           旧版"一边跑循环一边掉进坑里"的错位观感。 */
        const animator = this.character?.animator;
        const fallClip = animator?.has?.("pk_vault") ? "pk_vault" : "m_jump";
        animator?.play?.(fallClip, { fade: 0.06, timeScale: 1.4 });
        if (this.#damageForFall()) events.finished = true;
      }
    }

    /* 掉落复位：不重来，拉回赛道继续跑（见构造函数里的说明）。 */
    if (this.pose === "fall") {
      this.fallTime += dt;
      // 一直往前推，直到脚下重新有地板
      this.distance += this.speed * dt;
      if (this.track.hasFloorAt(this.distance) && this.fallTime > 0.35) {
        this.pose = "run";
        this.poseTime = 0;
        this.fallTime = 0;
      }
    }

    /* ── 6. 冲线 ──
     * 有限赛道：跑完总长冲线。
     * 无尽模式：跑到 ENDLESS_WIN_DISTANCE（1.5km）过关；HP 归零死亡
     * （见 #damage）。 */
    if (!this.endless && this.distance >= this.track.total) {
      this.distance = this.track.total;
      this.finished = true;
      events.finished = true;
    } else if (this.endless && this.distance >= ENDLESS_WIN_DISTANCE) {
      this.distance = ENDLESS_WIN_DISTANCE;
      this.finished = true;
      this.outReason = "win";
      events.finished = true;
    }

    this.#syncCharacter(dt);
    /* 本帧的受伤事件（main.js 弹红闪 / 镜头打击用），消费一次就清。 */
    if (this.lastDamage) {
      events.damaged = this.lastDamage;
      this.lastDamage = null;
    }
    return events;
  }

  /** 这个障碍要求按什么键。 */
  #actionFor(o) {
    if (o.type === "low") return "slide";
    if (o.type === "block" || o.type === "swing") return "jump";
    /* 赛道沿世界 +Z 前进。THREE 相机看向 +Z 时，世界 −X 投到屏幕右侧、
       世界 +X 投到屏幕左侧；`o.side` 是世界侧，输入说的是玩家看到的屏幕侧。
       之前把两者直接等同，结果就是用户看到右墙却必须按左。 */
    return o.side < 0 ? "wallRight" : "wallLeft";
  }

  /** 当前姿态能不能过这个障碍（不看有没有按，只看物理）。 */
  #poseClears(o) {
    if (o.type === "low") return this.poseHeight < o.clearance;
    if (o.type === "block") return this.footHeight > o.clearance;
    if (o.type === "swing") return this.pose === "swing";
    return this.pose === "wall";
  }

  /** 判定过了、也跑到跟前了，真的做动作。 */
  #applyAction(o) {
    if (o.type === "low") { this.#enterSlide(o); return; }
    if (o.type === "block") { this.#enterJump(o); return; }
    if (o.type === "swing") { this.#enterSwing(o); return; }

    /* 墙跑。**必须先把角色放到墙边** —— WallRunner.findWall 是按
       "角色附近有没有墙"找的，而玩家一直跑在走廊中间，
       离墙 4.5m 远，找不到任何墙。
       这不是作弊：这一关的横向位置本来就不由玩家控制（见文件头），
       按下墙跑键的语义就是"过去贴住那面墙"。

       **z 用当前 distance，不用 o.start。** 用 o.start 会把角色往前挪一段，
       而 distance 留在原地 —— 于是判定认为他还站在坑口外的地板上，
       角色却已经贴在墙上了。那正是第一版每段墙都掉一次的成因。
       现在触发点由 WALL_FIRE_LEAD 保证已经贴到墙段跟前，不需要再挪。

       **x 要离墙够近**：findWall 的 reach 是 1.25m，而碰撞面现在沉到
       墙面之后 0.28m（见 track.js 的 phantom 碰撞体说明），离走廊中心
       4.78m。起点必须落在 (面 − 1.25) 之内 —— side×(4.5 − 0.7) = ±3.8
       距离 0.98m，在 reach 内。第一版用 −3.5（1.28m）会找不到墙。 */
    const proxy = this.#characterProxy();
    proxy.position.x = o.side * (TRACK.width / 2 - 0.7);
    proxy.position.z = this.distance;
    proxy.position.y = 0;
    proxy.yaw = 0;                       // 赛道朝 +Z，yaw=0 就是朝前

    const info = this.wallRunner.start(proxy, this.track.colliders);
    if (!info) {
      /* 找不到墙 —— 说明几何和 course 对不上。这是**几何 bug**，
         不是玩家的问题，所以不记 miss，只报警。
         verify-parkour.mjs 会把这条当硬性判据（一次都不许出现）。 */
      console.warn(`[parkour] 墙段 z=${o.start.toFixed(1)} 找不到碰撞体`);
      return;
    }
    this.pose = "wall";
    this.poseTime = 0;
    this.activeWall = o;
    this.wallExitCinematic = false;
    const animator = this.character?.animator;
    /* 墙跑固定用 m_wallrun（用户点名）：6.25× 播放、循环。
       6.25 = 2.5 × 2.5：用户实测 2.5× 下"慢到爆炸"，要求至少再快 2.5 倍。
       1.5s 一个循环 × 6.25 ≈ 0.24s/步幅，贴墙 15.8~21.8m/s 下脚步
       正好跟上墙速（约 8 步/秒），不会读成贴墙滑行。
       倾斜由 WallRunner 的 rollAngle（30°）按墙的类型自动分左右 ——
       左墙向左倾 30°、右墙向右倾 30°，脚贴墙见 track.js 的 WALL_FOOT_OFFSET。 */
    animator?.play?.("m_wallrun", { fade: 0.045, timeScale: 6.25, loop: true });
  }

  /**
   * 喂给 WallRunner 的角色接口。
   *
   * 真有 character 时直接用它；**没有时给一个假的** —— 状态机要能在
   * 无头环境下跑完整关（verify-parkour.mjs 不起浏览器）。WallRunner
   * 只用到 position / yaw / modelScale / setRootLift / setRoll 这五样，
   * 假对象实现这五样就够。
   */
  #characterProxy() {
    return this._body;
  }

  #resolve(o, g) {
    this.results.push({ obstacle: o, grade: g });
    this.cursor += 1;
    this.combo += 1;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    if (g === "perfect") this.perfect += 1;
    else if (g === "good") this.good += 1;
    this.lastJudge = { grade: g, combo: this.combo };
    /* 血条：**只扣不回**（用户：perfect 不会回血）。good 小扣 3。 */
    if (this.endless && g === "good") this.#damage(PARKOUR_DMG_GOOD, null);
  }

  #miss(o) {
    this.results.push({ obstacle: o, miss: true });
    this.cursor += 1;
    this.missed += 1;
    this.combo = 0;
    this.intent = null;
    this.lastJudge = { grade: "miss", combo: 0 };
    /* 漏判扣血。**不失败**（有限赛道）——用户明确要"主打爽、不要类魂"，
       撞了就撞了，连击断掉已经是足够的惩罚。
       同一面墙的掉坑 + 漏判只扣一次血（去重见 #damageForFall）。 */
    if (o.type === "wall" && this.lastFallWall === o) return false;
    return this.#damage(PARKOUR_DMG_MISS, o);
  }

  /**
   * 扣血。无尽模式专用；受伤后进无敌窗口，期间不吃第二下。
   * @returns true = HP 归零出局（死亡重来）
   */
  #damage(amount, obstacle) {
    if (!this.endless || this.finished) return false;
    if (this.invincible > 0) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.invincible = PARKOUR_INVINCIBLE;
    this.lastDamage = { amount, hp: this.hp, obstacle };
    if (this.hp <= 0) {
      this.outReason = "hp";
      this.finished = true;
      this.intent = null;
      this.armed = null;
      return true;
    }
    return false;
  }

  /** 掉坑扣血。掉坑本身**永远**计一次，并记下它属于哪面墙 ——
   *  那面墙随后的漏判会被 #miss 去重（一面没按的墙 = 扣一次血）。 */
  #damageForFall() {
    const wall = this.pending?.type === "wall" ? this.pending : null;
    if (wall) this.lastFallWall = wall;
    return this.#damage(PARKOUR_DMG_FALL, wall);
  }

  /** 把状态机的结果写回角色（有角色时）。 */
  #syncCharacter(dt) {
    const body = this.#characterProxy();
    const c = this.character;
    if (this.pose !== "wall" && this.pose !== "wallExit") {
      body.position.z = this.distance;
      /* 横向归位发生在逻辑空间；映射到弯道后仍然沿跑道法线回中。 */
      body.position.x += (0 - body.position.x) * (1 - Math.exp(-8 * dt));
      body.yaw = 0;
      body.setRoll(0);

      if (this.pose === "jump") body.airLift = this.footHeight
        * (this.jumpMotion === "climb" ? CLIMB_VISUAL_LIFT : VAULT_VISUAL_LIFT);
      else if (this.pose === "swing") body.airLift = this.swingLift;
      else body.airLift = 0;

      if (this.pose === "fall") body.position.y = Math.max(-6, body.position.y - 16 * dt);
      else body.position.y += (0 - body.position.y) * (1 - Math.exp(-20 * dt));
    } else if (this.pose === "wallExit") {
      /* WallRunner 继续拥有 lift / roll；这里只把横向位置柔和拉回跑道中心。 */
      body.position.z = this.distance;
      const transfer = this.armed?.obstacle?.type === "wall" ? this.armed.obstacle : null;
      const targetX = transfer ? transfer.side * (TRACK.width / 2 - 0.7) : 0;
      if (this.activeWall?.cameraStyle === "heroSide") {
        /* In the source the body stays close to the wall through the inverted
           peak, then crosses the lane during the landing. An exponential
           pull moved 88% of the width in the first 0.38s, throwing away the
           wall background before the flip was readable. */
        const raw = THREE.MathUtils.clamp(
          (this.poseTime / PARKOUR_WALLRUN.dropTime - 0.18) / 0.82, 0, 1
        );
        const release = raw * raw * (3 - 2 * raw);
        body.position.x = THREE.MathUtils.lerp(this.wallExitStartX, targetX, release);
      } else {
        const lateralRate = transfer ? 10 : 5.5;
        body.position.x += (targetX - body.position.x) * (1 - Math.exp(-lateralRate * dt));
      }
      body.position.y += (0 - body.position.y) * (1 - Math.exp(-20 * dt));
    }
    this.track.clampLateral(body.position);

    if (!c) return;

    /* 逻辑空间 → 弯曲世界。地面高度和腾空仍走 Character 的两个绝对通道，
       避免 route 高度、跳跃高度和掉落高度互相覆盖。 */
    this.track.sampleRoute?.(body.position.z, this._routeFrame);
    this.track.routePoint?.(body.position.x, 0, body.position.z,
      this._worldPosition, this._routeFrame)
      ?? this._worldPosition.set(body.position.x, 0, body.position.z);
    c.position.x = this._worldPosition.x;
    c.position.z = this._worldPosition.z;
    c.setGroundHeight?.((this._routeFrame.y ?? 0) + body.position.y);
    c.setRootLift?.(body.airLift / (c.modelScale || 1));
    c.setRoll?.(body.roll);
    c.yaw = (this._routeFrame.yaw ?? 0) + body.yaw;

    /* 姿态动画由 animator 自己播；locomotion 恒定为疾跑档 ——
       这一关的角色**一直在全速跑**，速度混合没有意义。 */
    /* Reuse the normal scene's run animation. Its 1.291667s source cycle is
       sampled faster here because this mode advances at 14m/s. */
    /* 前进速度随里程递进，脚步采样率同步放大 —— 位移和步频同一倍率
       （character.js 的同一条规矩），否则 20m/s 时脚步在冰上划。 */
    c.animator?.setLocomotionRate?.(PARKOUR_RUN_RATE * (this.speed / 14));
    if (this.pose === "wall" || this.pose === "wallExit") c.updateFrozen?.(dt);
    else {
      c.animator?.setLocomotion?.(1);
      c.animator?.update?.(dt);
    }
    c.root.rotation.y = c.yaw + c.modelYawOffset;
  }

  /** 通关统计。HUD 和结算界面读它。 */
  get summary() {
    const total = this.track.course.length;
    const base = {
      total,
      cleared: total - this.missed,
      perfect: this.perfect,
      good: this.good,
      missed: this.missed,
      bestCombo: this.bestCombo,
    };
    if (this.endless) {
      /* 无尽结算：胜利（1.5km 过关）还是 HP 归零死亡，评级按距离。 */
      return {
        ...base,
        distance: this.distance,
        hp: this.hp,
        victory: this.outReason === "win",
        rank: this.outReason === "win" ? endlessRank(this.distance) : "C",
      };
    }
    return {
      ...base,
      /* 评价。**没有 F** —— 见 #miss 里的说明，这一关不惩罚。 */
      rank: this.missed === 0 ? (this.perfect >= total * 0.7 ? "S" : "A")
        : this.missed <= total * 0.15 ? "B" : "C",
    };
  }
}
