import * as THREE from "three";

/**
 * 第三人称越肩跟随。
 *
 * 目标点跟随角色时用阻尼、镜头本身不用 —— 反过来会让高速移动时镜头
 * 落在角色身后甩来甩去。yaw/pitch 由输入直接驱动，无阻尼，保证跟手。
 */

const SHOULDER = 0.55;   // 向右偏移，越肩构图
const HEIGHT = 1.45;     // 注视点高度（米，约胸口）
const DISTANCE = 3.6;
const PITCH_MIN = -0.55;
const PITCH_MAX = 0.85;

/* Tab 斜俯视。仍用长焦 PerspectiveCamera，而不是运行时替换成 OrthographicCamera：
 * 角色描边、屏幕空间技能和鼠标射线继续共用同一台相机，但较远机位 + 较窄
 * FOV 会压平透视，得到《哈迪斯》那种广场式战斗阅读。 */
const ISOMETRIC_YAW = Math.PI * 0.75;
const ISOMETRIC_PITCH = 0.79;
const ISOMETRIC_DISTANCE = 20.5;
const ISOMETRIC_FOV = 38;
const ISOMETRIC_HEIGHT = 0.72;
const ISOMETRIC_TRANSITION = 0.64;

/* ⚠️ 这里曾有一条 DRIVE_PITCH_MIN = 0.42，说法是"驾驶场景镜头不许压太低，
 * 否则看不到天上的魔神"。**那条改动把 pitch 的语义搞反了，已删除**：
 *
 * pitch 越大 → 相机站得越高、**俯角越大**（往下看），天上的东西反而被
 * 推出画面顶。实测把默认 0.12 抬到 0.42 之后，魔神的 NDC 从 0.20~0.68
 * （整只在画面里）变成 0.86~1.46（**顶出画面**）—— 正好是它想解决的问题。
 *
 * 魔神看不见的真因在别处：它被沉得太浅（SINK_BELOW_ANCHOR 旧值 20），
 * 整只飘在视野上方。相机不需要为此改。 */
const SENSITIVITY = 0.0042;
const VEHICLE_TRANSITION_TIME = 0.9;

/* ── 锁定 ──
 *
 * Boss 战的镜头**常锁敌人**（用户要求原话："镜头也会一直瞄着敌人"）。
 * 锁定改的是三件事，缺一不可：
 *
 * 1. yaw 由「玩家 → 目标」的方位角驱动，不再由鼠标驱动。
 *    但**不是硬锁**：鼠标仍能在 ±LOCK_FREE 内偏移，那是玩家的余光。
 *    完全剥夺视角控制会让人晕，而且绕后时画面会疯狂旋转。
 * 2. 注视点从「玩家胸口」抬到「玩家和目标之间」，两个人才都在画面里。
 *    偏向谁由 LOCK_BIAS 定 —— 偏向目标一点点，因为玩家在画面下方
 *    是第三人称的常规构图，而 Boss 高 3.6m 需要更多上方空间。
 * 3. 距离随目标体量和间距拉开，否则贴身时 Boss 会顶爆画面。
 */
const LOCK_FREE = 0.55;        // 锁定时鼠标还能偏多少弧度（约 31°）
const LOCK_TURN = 8.0;         // 锁定转向的阻尼系数，越大越跟手
const FRAME_LOOK_LIFT = 0.30;   // 最终取景闸门也必须看向胸口上方，不能重新压成俯拍

/* 线段与水平碰撞体的首次相交参数 t（0=注视点，1=预定机位）。
   战斗镜头横移时，角色碰撞只能保证相机本身没在石头里，保证不了石头
   没夹在人物和镜头之间；所以这里测的是整条视线。 */
function segmentCircleT(from, to, collider, pad) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const fx = from.x - collider.x;
  const fz = from.z - collider.z;
  const r = collider.r + pad;
  const a = dx * dx + dz * dz;
  if (a < 1e-6) return 1;
  const b = 2 * (fx * dx + fz * dz);
  const cc = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return 1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : 1;
}

function segmentBoxT(from, to, collider, pad) {
  const c = Math.cos(-collider.yaw);
  const s = Math.sin(-collider.yaw);
  const ax = (from.x - collider.x) * c - (from.z - collider.z) * s;
  const az = (from.x - collider.x) * s + (from.z - collider.z) * c;
  const bx = (to.x - collider.x) * c - (to.z - collider.z) * s;
  const bz = (to.x - collider.x) * s + (to.z - collider.z) * c;
  const dx = bx - ax;
  const dz = bz - az;
  const hx = collider.hx + pad;
  const hz = collider.hz + pad;
  let enter = 0;
  let exit = 1;
  for (const [p, d, half] of [[ax, dx, hx], [az, dz, hz]]) {
    if (Math.abs(d) < 1e-6) {
      if (Math.abs(p) > half) return 1;
      continue;
    }
    let near = (-half - p) / d;
    let far = (half - p) / d;
    if (near > far) [near, far] = [far, near];
    enter = Math.max(enter, near);
    exit = Math.min(exit, far);
    if (enter > exit) return 1;
  }
  return enter >= 0 && enter <= 1 ? enter : 1;
}

export class FollowCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(52, aspect, 0.05, 400);
    this.yaw = Math.PI;
    this.pitch = 0.12;
    this.target = new THREE.Vector3();
    this.distance = DISTANCE;

    this.isometric = false;
    this._isometricBlend = 0;
    this._isometricFromYaw = this.yaw;
    this._isometricFromPitch = this.pitch;
    this._isometricFromDistance = this.distance;
    this._isometricFromFov = this.camera.fov;
    this._isometricFocus = new THREE.Vector3();
    this._isometricTransitionDuration = ISOMETRIC_TRANSITION;
    this._guideTarget = new THREE.Vector3();
    this._guideActive = false;

    this._focus = new THREE.Vector3();
    this._offset = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._rideForward = new THREE.Vector3();
    this._rideDesired = new THREE.Vector3();
    this._rideFocus = new THREE.Vector3();
    this._impactOffset = new THREE.Vector3();
    this._impactRight = new THREE.Vector3();
    this._impactTime = 0;
    this._impactDuration = 0.42;
    this._impactStrength = 0;
    this._impactSide = 0;
    this._vehicleTransition = 1;
    this._vehicleTransitionDuration = VEHICLE_TRANSITION_TIME;
    this._vehicleFromPosition = new THREE.Vector3();
    this._vehicleFromQuaternion = new THREE.Quaternion();
    this._vehicleFromFov = 52;
    this._vehicleDesiredQuaternion = new THREE.Quaternion();
    this._vehicleLookMatrix = new THREE.Matrix4();

    /** 锁定目标的世界坐标（活引用，每帧读）。null = 不锁。 */
    this.lockTarget = null;
    this.lockHeight = 2;
    /* 中键索敌只接管朝向。进入锁定那一帧的距离、俯仰和 FOV 原样保存，
       后续锁定跟随不得再把镜头推到贴脸机位。 */
    this._lockDistance = DISTANCE;
    this._lockPitch = this.pitch;
    this._lockFov = this.camera.fov;
    /** 锁定时鼠标能偏出去的量（余光）。解锁时并回 yaw。 */
    this._freeYaw = 0;
    /* Boss 战的连续镜头动势。不是分镜夺权：这里只在普通跟随镜头上做
       跑动侧倾和冲锋瞬间的机位弹性，真正的慢镜头仍由 CinemaCamera 管。 */
    this._combatRoll = 0;
    this._combatKick = 0;
    this._combatSide = 1;
    this._lockBeat = "";
    this._attackYaw = this.yaw;
    this._attackMove = "";
    this._combatRail = 0;
    /* 弹簧咬击只保留起手与迎面突刺。突刺读完立即交还普通跟随，不再照搬
       参考视频追加“展示敌人与玩家”的侧切和脱离镜头。 */
    this._combatStateTime = 0;
    this._attackShot = "";
    this._attackCues = [];
    this._biteStage = "";
    this._biteAxis = new THREE.Vector3(0, 0, 1);
    this._biteSide = new THREE.Vector3(1, 0, 0);
    this._bitePlayerOrigin = new THREE.Vector3();
    this._shotFromPosition = new THREE.Vector3();
    this._shotFromQuaternion = new THREE.Quaternion();
    this._shotFromFov = 52;
    this._shotPosition = new THREE.Vector3();
    this._shotLook = new THREE.Vector3();
    this._shotMid = new THREE.Vector3();
    this._shotOffset = new THREE.Vector3();
    this._shotQuaternion = new THREE.Quaternion();
    this._shotMatrix = new THREE.Matrix4();
    /* 专属突刺镜头结束后的连续交接。attackShot 会立即清空（语义上已经回到
       普通跟随），但位姿用短混合接回侧后方常态，避免一帧横跳一米。 */
    this._attackReturn = 1;
    this._attackReturnDuration = 0.22;
    this._attackReturnFromPosition = new THREE.Vector3();
    this._attackReturnFromQuaternion = new THREE.Quaternion();
    this._attackReturnFromFov = 52;
    this._attackReturnDesiredPosition = new THREE.Vector3();
    this._attackReturnDesiredQuaternion = new THREE.Quaternion();
    /* 最终画幅保险。镜头设计可以自由推拉和切机位，但玩家是可操作主体，
       任何时候都不能被“设计”推出屏幕。这里存的是投影采样临时量，避免
       每帧创建 Vector3。 */
    this._frameLook = new THREE.Vector3();
    this._frameSubjectCenter = new THREE.Vector3();
    this._frameTargetCenter = new THREE.Vector3();
    this._frameOffset = new THREE.Vector3();
    this._frameRight = new THREE.Vector3();
    this._frameLocal = new THREE.Vector3();
    this._frameNdc = new THREE.Vector3();
    this._framePoints = Array.from({ length: 8 }, () => new THREE.Vector3());
    this._frameAimWeight = 0.10;
    this._frameFovFloor = 0;
    this._frameSafeTime = 0;
    this._frameInitialized = false;
    /* Boss 战使用贴身、近水平的专用机位。解锁后不能把它的距离和俯仰
       永久遗留给普通玩法；保存解锁那一帧，再连续归位到常规越肩视角。 */
    this._normalReturn = 1;
    this._normalReturnDuration = 0.82;
    this._normalReturnFromDistance = DISTANCE;
    this._normalReturnFromPitch = 0.12;
    this._normalReturnFromPosition = new THREE.Vector3();
    this._normalReturnFromQuaternion = new THREE.Quaternion();
    this._normalReturnFromFov = 52;
    this._normalReturnDesiredPosition = new THREE.Vector3();
    this._normalReturnDesiredQuaternion = new THREE.Quaternion();
    this.frameGuard = {
      corrected: false, playerRatio: 0, bossRatio: 0,
      playerSpan: 0, playerClearance: 1,
    };
  }

  get locked() {
    return Boolean(this.lockTarget);
  }

  get cameraMode() {
    return this.isometric ? "isometric" : "follow";
  }

  get isometricTransitioning() {
    const target = this.isometric ? 1 : 0;
    return Math.abs(this._isometricBlend - target) > 0.001;
  }

  get portalGuideActive() {
    return this._guideActive;
  }

  setIsometric(enabled, { duration = ISOMETRIC_TRANSITION, instant = false } = {}) {
    const next = Boolean(enabled);
    this._isometricTransitionDuration = Math.max(0.08, duration);
    if (next && !this.isometric) {
      this._guideActive = false;
      /* 清场回拉尚未结束时允许 Shift+Tab 反向切回俯视。此时沿用同一条
         插值曲线的越肩端点才能无缝倒放；已经完全落地后才采当前自由机位。 */
      if (this._isometricBlend <= 0.001) {
        this._isometricFromYaw = this.yaw;
        this._isometricFromPitch = this.pitch;
        this._isometricFromDistance = this.distance;
        this._isometricFromFov = this.camera.fov;
      }
    }
    this.isometric = next;
    if (instant) {
      this._isometricBlend = next ? 1 : 0;
      this.yaw = next ? ISOMETRIC_YAW : this._isometricFromYaw;
      this.pitch = next ? ISOMETRIC_PITCH : this._isometricFromPitch;
      this.distance = next ? ISOMETRIC_DISTANCE : this._isometricFromDistance;
      this.camera.fov = next ? ISOMETRIC_FOV : this._isometricFromFov;
      this.camera.updateProjectionMatrix();
    }
    return this.isometric;
  }

  toggleIsometric() {
    return this.setIsometric(!this.isometric);
  }

  clearGuide() {
    this._guideActive = false;
  }

  beginPortalGuide(subjectPosition, portalPosition, { duration = 1.3 } = {}) {
    if (!subjectPosition || !portalPosition) return false;
    this._guideTarget.copy(portalPosition);
    this._guideActive = true;
    const dx = this._guideTarget.x - subjectPosition.x;
    const dz = this._guideTarget.z - subjectPosition.z;
    const guideYaw = Math.hypot(dx, dz) > 1e-4
      ? Math.atan2(-dx, -dz)
      : this.yaw;
    this.setIsometric(false, { duration });
    /* 斜俯视退出时，blend=1 仍保持原来的哈迪斯构图；随着 blend 降到 0，
       这组“起点”才逐渐成为真实越肩机位，因此不会在清场帧硬切。 */
    this._isometricFromYaw = guideYaw;
    this._isometricFromPitch = 0.12;
    this._isometricFromDistance = DISTANCE;
    this._isometricFromFov = 52;
    /* Boss 解锁会登记一条“从战斗机位回常态”的旧归位轨迹；这里已经由
       哈迪斯→出口越肩这条新轨迹完整接管，旧轨迹若继续跑会在落地后一帧
       又把镜头弹回高空。 */
    this._normalReturn = 1;
    this._attackReturn = 1;
    this._attackShot = "";
    return true;
  }

  /**
   * 给关卡建立镜头准备一个和正式玩法完全一致的落点。
   *
   * 建立镜头自己控制 camera，但收尾不能凭感觉写一组“差不多”的第三人称
   * 坐标，否则交还 update() 的下一帧一定会跳。这里先让真实 FollowCamera
   * 算一次最终位姿；建立镜头只保存结果并从远景飞到它。
   */
  snapForArrival(subjectPosition, preferredYaw = Math.PI) {
    this.clearGuide();
    if (!this.lockTarget) this.yaw = preferredYaw;
    this.pitch = 0.12;
    this.distance = DISTANCE;
    this._freeYaw = 0;
    this._normalReturn = 1;
    this._attackReturn = 1;
    this._attackShot = "";
    this._combatRoll = 0;
    this._combatKick = 0;
    this.target.set(subjectPosition.x, subjectPosition.y + HEIGHT, subjectPosition.z);
    this.update(subjectPosition, 1);
    this.camera.updateMatrixWorld(true);
    return this.camera;
  }

  look(delta) {
    /* 斜俯视是固定舞台轴，不让拖拽悄悄把它变回普通自由环绕。退出后仍回到
       开启前保存的越肩方向。 */
    if (this.isometric) return;
    const manualLook = Math.abs(delta.x) + Math.abs(delta.y) > 0.01;
    if (this._isometricBlend > 0.001) {
      /* 清场后的越肩回拉不是锁镜头。玩家一拖鼠标就接管最终朝向，
         相机仍把尚未完成的高位→越肩位移连续做完。 */
      if (manualLook) {
        this.clearGuide();
        this._isometricFromYaw -= delta.x * SENSITIVITY;
        this._isometricFromPitch = THREE.MathUtils.clamp(
          this._isometricFromPitch + delta.y * SENSITIVITY,
          PITCH_MIN,
          PITCH_MAX
        );
      }
      return;
    }
    /* 锁定时鼠标只在有限范围内偏移（余光），不再自由转 ——
       所以存进 _freeYaw 而不是直接改 yaw。解锁时把它并回 yaw。 */
    if (this.lockTarget) {
      this._freeYaw = THREE.MathUtils.clamp(
        this._freeYaw - delta.x * SENSITIVITY, -LOCK_FREE, LOCK_FREE
      );
      this.pitch = THREE.MathUtils.clamp(this.pitch + delta.y * SENSITIVITY, PITCH_MIN, PITCH_MAX);
      return;
    }
    /* takeLook() 每帧都会调用本方法，绝大多数帧传进来的是 (0, 0)。
       只有真的发生鼠标/触摸位移时才算玩家接管；否则会在解锁后的第一帧
       把归位进度误置为 1，造成一次明显的镜头跳变。 */
    if (manualLook) {
      this.clearGuide();
      this._normalReturn = 1;
    }
    this.yaw -= delta.x * SENSITIVITY;
    this.pitch = THREE.MathUtils.clamp(this.pitch + delta.y * SENSITIVITY, PITCH_MIN, PITCH_MAX);
  }

  /**
   * 设定锁定目标。传 null 解锁。
   *
   * @param position 目标的世界坐标（**活引用**，每帧读，不是快照）
   * @param height   目标高度（米）。构图要按它留出上方空间 ——
   *                 4.5m 的 Boss 和 1.8m 的杂兵不该用同一个取景
   */
  setLock(position, height = 2) {
    const had = Boolean(this.lockTarget);
    this.lockTarget = position ?? null;
    this.lockHeight = height;
    if (!this.lockTarget && had) {
      /* 解锁：把余光偏移并回 yaw，镜头不跳。
         不并的话下一帧 yaw 会突然回到最后一次锁定算出来的值。 */
      this.yaw += this._freeYaw;
      this._freeYaw = 0;
      this._normalReturn = 0;
      this._normalReturnFromDistance = this.distance;
      this._normalReturnFromPitch = this.pitch;
      this._normalReturnFromPosition.copy(this.camera.position);
      this._normalReturnFromQuaternion.copy(this.camera.quaternion);
      this._normalReturnFromFov = this.camera.fov;
      this._combatRoll = 0;
      this._combatKick = 0;
      this._combatRail = 0;
      this._attackShot = "";
      this._attackReturn = 1;
      this._biteStage = "";
      this._frameFovFloor = 0;
      this._frameSafeTime = 0;
      this._frameInitialized = false;
    }
    if (this.lockTarget && !had) {
      this._lockDistance = this.isometric
        ? this._isometricFromDistance : this.distance;
      this._lockPitch = this.isometric
        ? this._isometricFromPitch : this.pitch;
      this._lockFov = this.isometric
        ? this._isometricFromFov : this.camera.fov;
      this._normalReturn = 1;
      this._freeYaw = 0;
      this._combatRoll = 0;
      this._combatKick = 0;
      this._lockBeat = "";
      this._attackYaw = this.yaw;
      this._attackMove = "";
      this._combatRail = 0;
      this._combatStateTime = 0;
      this._attackShot = "";
      this._attackReturn = 1;
      this._attackCues.length = 0;
      this._biteStage = "";
      this._frameAimWeight = 0.10;
      this._frameFovFloor = 0;
      this._frameSafeTime = 0;
      this._frameInitialized = false;
    }
  }

  /** 当前招式分镜阶段。验证脚本和调试面板只读。 */
  get attackShot() {
    return this._attackShot || null;
  }

  /**
   * 取走一条镜头重音。画面特效由 main.js 决定，相机只负责报
   * “弹射/切侧面/脱离”这些时间点，避免把 DOM 特效耦进镜头类。
   */
  consumeAttackCue() {
    return this._attackCues.shift() ?? null;
  }

  /**
   * Boss 战最终画幅硬约束。
   *
   * 这一步放在普通跟随或 CinemaCamera 都写完机位之后，因此它不是另一套
   * “镜头风格”，只是验收闸门：玩家完整轮廓必须留在内框，Boss 的攻击
   * 核心至少留在外框。Boss 可以像参考片一样被局部裁切，不能为了塞下整只
   * 巨物把玩家缩成小点。先扩 FOV，仍不够才重新对准并后撤。
   */
  keepCombatantsInFrame(subjectPosition, targetPosition, {
    subjectHeight = 2.15,
    subjectPoints = null,
    targetHeight = this.lockHeight || 4,
    colliders = null,
    dt = 1 / 60,
  } = {}) {
    if (!subjectPosition || !targetPosition) return this.frameGuard;

    const camera = this.camera;
    const frameDt = THREE.MathUtils.clamp(dt, 1 / 240, 0.05);
    const playerH = Math.max(1.5, subjectHeight);
    const bossH = Math.max(2.2, targetHeight);
    this._frameSubjectCenter.copy(subjectPosition).addScaledVector(camera.up, playerH * 0.5);
    if (subjectPoints?.length) {
      const hasCorePoints = subjectPoints.some((point) => point.userData?.combatFrameCore);
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (const point of subjectPoints) {
        if (hasCorePoints && !point.userData?.combatFrameCore) continue;
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        minZ = Math.min(minZ, point.z);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
        maxZ = Math.max(maxZ, point.z);
      }
      /* spawn 动画会让模型根骨短暂偏离角色的逻辑脚点。若只拿 subjectPosition
         当中心，安全闸门会以为空画面中央，真实胸腰却已经贴到边缘。核心骨骼
         的包围中心才是玩家此刻真正看见、也必须保护的可操作主体。 */
      if (maxX > minX && maxY > minY && maxZ > minZ) {
        this._frameSubjectCenter.set(
          (minX + maxX) * 0.5,
          (minY + maxY) * 0.5,
          (minZ + maxZ) * 0.5
        );
      }
    }
    this._frameTargetCenter.copy(targetPosition).addScaledVector(camera.up, bossH * 0.5);

    const sample = () => this.#sampleCombatFrame(
      subjectPosition, targetPosition, playerH, bossH, subjectPoints);
    let status = sample();

    /* 锁定刚建立的第一帧，相机仍可能停在加载前的原点，甚至穿进玩家身体。
       只允许在首次锁定时建立一次安全机位；上一版漏了这个“一次性”条件，
       于是普通跟随和安全闸门每帧争夺距离，形成前后抽搐。 */
    const firstLockedFrame = !this._frameInitialized;
    const initializeFrame = firstLockedFrame
      && (camera.position.distanceTo(this._frameSubjectCenter) < 2.8
        || status.playerSpan > 1.20 || status.playerBehind);
    if (initializeFrame) {
      this._frameOffset.copy(this._frameTargetCenter).sub(this._frameSubjectCenter);
      this._frameOffset.y = 0;
      if (this._frameOffset.lengthSq() < 0.01) this._frameOffset.set(0, 0, -1);
      else this._frameOffset.normalize();
      this._frameRight.set(-this._frameOffset.z, 0, this._frameOffset.x);
      this._frameLocal.copy(camera.position).sub(this._frameSubjectCenter);
      const side = Math.sign(this._frameLocal.dot(this._frameRight)) || 1;
      camera.position.copy(this._frameSubjectCenter)
        .addScaledVector(this._frameOffset, -3.25)
        .addScaledVector(this._frameRight, side * 0.65)
        .addScaledVector(camera.up, 0.52);
      camera.fov = Math.max(camera.fov, 52);
      camera.updateProjectionMatrix();
      /* 把一次性机位写回普通跟随的状态，下一帧就从这里继续，不会弹回旧距离。 */
      this._frameLook.copy(this._frameSubjectCenter).lerp(this._frameTargetCenter, 0.05);
      this.target.copy(this._frameLook);
      this._frameLocal.copy(camera.position).sub(this.target);
      this.distance = Math.max(3.2, this._frameLocal.length());
      this.yaw = Math.atan2(this._frameLocal.x, this._frameLocal.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(
        this._frameLocal.y / this.distance, -0.95, 0.95));
      this._combatRail = 0;
    }
    this._frameInitialized = true;

    /* 构图只调整注视方向，不再逐帧改相机位置。优化权重带阻尼，避免离散
       取景点在相邻帧来回切换。 */
    const chargeFrame = this._lockBeat.startsWith("charge:");
    /* 不能等核心已经越过内框才开始追。咬击专属机位交还后，真实骨骼会在
       7 帧内横穿边缘；0.96 起就提高注视阻尼，能连续把它接回而不靠扩 FOV。 */
    const urgentAim = status.playerBehind || status.playerRatio > 0.96
      || (!chargeFrame && (status.bossBehind || status.bossRatio > 1.02))
      || chargeFrame;
    status = this.#aimCombatFrame(
      sample, frameDt, firstLockedFrame ? true : urgentAim ? "fast" : false);

    /* 用带迟滞的 FOV 下限兜底。需要扩视野时立即扩；连续安全 0.65 秒后才
       缓慢释放。普通跟随下一帧也会尊重该下限，因此不会一缩一放。 */
    /* Boss 可以像参考片一样局部裁切；为了把巨物核心也硬塞进来扩到 72°，
       会在普通状态同样把玩家缩成小人。FOV 闸门永远只保护可操作玩家；
       Boss 的可读性由上面的注视点优化负责，不再靠后撤/广角作弊。 */
    const frameRatio = status.playerRatio;
    if (!status.playerBehind && !status.bossBehind && frameRatio > 1.00) {
      const half = THREE.MathUtils.degToRad(camera.fov * 0.5);
      const needed = THREE.MathUtils.radToDeg(
        2 * Math.atan(Math.tan(half) * frameRatio / 0.96));
      this._frameFovFloor = Math.max(this._frameFovFloor, Math.min(60, needed));
      this._frameSafeTime = 0;
    } else if (frameRatio < 0.92 && status.playerSpan > 0.32) {
      this._frameSafeTime += frameDt;
      if (this._frameSafeTime > 0.18) {
        this._frameFovFloor = Math.max(0, this._frameFovFloor - 28 * frameDt);
      }
    } else {
      this._frameSafeTime = 0;
    }

    if (this._frameFovFloor > camera.fov) {
      camera.fov = this._frameFovFloor;
      camera.updateProjectionMatrix();
      status = sample();
    }

    /* 只有真正穿到相机背后才允许紧急换位；普通超框绝不再推拉相机。 */
    if (status.playerBehind) {
      this._frameOffset.copy(this._frameTargetCenter).sub(this._frameSubjectCenter);
      this._frameOffset.y = 0;
      if (this._frameOffset.lengthSq() < 0.01) this._frameOffset.set(0, 0, -1);
      else this._frameOffset.normalize();
      this._frameRight.set(-this._frameOffset.z, 0, this._frameOffset.x);
      camera.position.copy(this._frameSubjectCenter)
        .addScaledVector(this._frameOffset, -3.25)
        .addScaledVector(this._frameRight, 0.65)
        .addScaledVector(camera.up, 0.52);
      status = this.#aimCombatFrame(sample, frameDt, true);
    }

    const playerClearance = this.#shotClearance(
      this._frameSubjectCenter, camera.position, colliders);
    this.frameGuard.corrected = initializeFrame || frameRatio > 1.00
      || status.playerBehind || playerClearance < 0.999;

    this.frameGuard.playerRatio = status.playerRatio;
    this.frameGuard.bossRatio = status.bossRatio;
    this.frameGuard.playerSpan = status.playerSpan;
    this.frameGuard.playerClearance = this.#shotClearance(
      this._frameSubjectCenter, camera.position, colliders);
    return this.frameGuard;
  }

  /** 沿玩家-Boss 连线试取注视点，以实际屏幕投影选择最稳的构图。 */
  #aimCombatFrame(sample, dt = 1 / 60, immediate = false) {
    let bestWeight = 0.10;
    let bestScore = Infinity;
    const dedicatedAttackShot = Boolean(this._attackShot);
    /* 负权重代表轻微看向玩家身后。专属突刺机位刚交还时，人物可能已经
       横穿到画面外侧；搜索只从 0.04 开始会无解，只能靠广角兜底。 */
    for (let weight = -0.08; weight <= 0.62; weight += 0.02) {
      this._frameLook.copy(this._frameSubjectCenter)
        .lerp(this._frameTargetCenter, weight);
      if (!dedicatedAttackShot) {
        /* 水平构图可以在玩家与 Boss 之间搜索；垂直构图不能跟 Boss 身高一起
           插值，否则 Boss 一靠近，注视点就被抬高、玩家被压到底部，随后
           FOV 保险又把整幅画面缩远。 */
        this._frameLook.y = this._frameSubjectCenter.y + FRAME_LOOK_LIFT;
      }
      this.camera.lookAt(this._frameLook);
      this.camera.updateMatrixWorld(true);
      const status = sample();
      const chargeFrame = this._lockBeat.startsWith("charge:");
      /* 玩家是可操作主体：任何越过安全内框的候选都必须输给可行的安全候选，
         不能为了多保留一点 Boss 肢体拿玩家出界做交换。 */
      const score = Math.max(0, status.playerRatio - 0.96) * 400
        + Math.min(status.bossRatio, 3) * (chargeFrame ? 0.9 : 1.05)
        + status.playerRatio * 0.08
        + (status.playerBehind ? 20 : 0)
        + (status.bossBehind && !chargeFrame ? 5 : 0)
        + Math.abs(weight - 0.10) * 0.002;
      if (score < bestScore) {
        bestScore = score;
        bestWeight = weight;
      }
    }
    const k = immediate === true ? 1
      : 1 - Math.exp(-(immediate === "fast" ? 18 : 5.5) * dt);
    this._frameAimWeight += (bestWeight - this._frameAimWeight) * k;
    this._frameLook.copy(this._frameSubjectCenter)
      .lerp(this._frameTargetCenter, this._frameAimWeight);
    if (!dedicatedAttackShot) {
      this._frameLook.y = this._frameSubjectCenter.y + FRAME_LOOK_LIFT;
    }
    this.camera.lookAt(this._frameLook);
    this.camera.rotateZ(this._combatRoll);
    this.camera.updateMatrixWorld(true);
    let finalStatus = sample();

    /* 敌我连线搜索解决“看谁多一点”，但它并不等于屏幕横轴。近身突刺交还后，
       玩家可能沿画面右侧越界，此时继续改连线权重几乎不动其屏幕 x。保持机位、
       距离与 FOV 不变，只沿真实屏幕横/纵轴微调注视点，把胸腰核心接回内框。 */
    for (let pass = 0; pass < 1 && finalStatus.playerRatio > 0.98; pass += 1) {
      const xError = finalStatus.playerCoreXMax > 0.88
        ? finalStatus.playerCoreXMax - 0.86
        : finalStatus.playerCoreXMin < -0.88
          ? finalStatus.playerCoreXMin + 0.86 : 0;
      const yError = finalStatus.playerCoreYMax > 0.90
        ? finalStatus.playerCoreYMax - 0.88
        : finalStatus.playerCoreYMin < -0.90
          ? finalStatus.playerCoreYMin + 0.88 : 0;
      if (Math.abs(xError) + Math.abs(yError) < 1e-4) break;

      const viewDistance = Math.max(1, this.camera.position.distanceTo(this._frameLook));
      const halfHeight = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5))
        * viewDistance;
      this._frameRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
      this._frameLocal.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
      this._frameLook
        .addScaledVector(this._frameRight, xError * halfHeight * this.camera.aspect)
        .addScaledVector(this._frameLocal, yError * halfHeight);
      this.camera.lookAt(this._frameLook);
      this.camera.rotateZ(this._combatRoll);
      this.camera.updateMatrixWorld(true);
      finalStatus = sample();
    }
    return finalStatus;
  }

  /** 把玩家/Boss 的脚、头和左右轮廓投到屏幕，返回相对安全框的超界比例。 */
  #sampleCombatFrame(subject, target, subjectHeight, targetHeight, subjectPoints = null) {
    const camera = this.camera;
    camera.updateMatrixWorld(true);
    this._frameRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    const playerR = Math.max(0.62, subjectHeight * 0.30);
    const bossR = Math.max(1.05, targetHeight * 0.34);
    const points = this._framePoints;

    points[0].copy(subject).addScaledVector(camera.up, 0.08);
    points[1].copy(subject).addScaledVector(camera.up, subjectHeight * 1.02);
    points[2].copy(subject).addScaledVector(camera.up, subjectHeight * 0.52)
      .addScaledVector(this._frameRight, playerR);
    points[3].copy(subject).addScaledVector(camera.up, subjectHeight * 0.52)
      .addScaledVector(this._frameRight, -playerR);
    /* Boss 只约束攻击核心，不约束完整轮廓。参考镜头里 Boss 的手臂、轮胎
       可以切出画面，强行把宽达数米的整只怪物塞进来只会让玩家变成小点。 */
    points[4].copy(target).addScaledVector(camera.up, targetHeight * 0.32);
    points[5].copy(target).addScaledVector(camera.up, targetHeight * 0.66);
    points[6].copy(target).addScaledVector(camera.up, targetHeight * 0.50)
      .addScaledVector(this._frameRight, bossR * 0.22);
    points[7].copy(target).addScaledVector(camera.up, targetHeight * 0.50)
      .addScaledVector(this._frameRight, -bossR * 0.22);

    let playerRatio = 0;
    let bossRatio = 0;
    let playerBehind = false;
    let bossBehind = false;
    let playerXMin = Infinity;
    let playerXMax = -Infinity;
    let playerYMin = Infinity;
    let playerYMax = -Infinity;
    let playerCoreXMin = Infinity;
    let playerCoreXMax = -Infinity;
    let playerCoreYMin = Infinity;
    let playerCoreYMax = -Infinity;

    /* 运行时优先验收动画后的真实骨架。直立 2.15m 包围体在深俯身跑姿里会把
       实际人物尺寸高估近一倍，镜头因此被错误地扩到远景。安全约束只管
       头、胸、腰、骨盆这些“身份核心”；手脚和长武器允许像参考片一样越出边缘。
       如果把每根手脚骨也当硬约束，保险系统必然把近景重新扩成 60° 小人。 */
    if (subjectPoints?.length) {
      for (const point of subjectPoints) {
        this._frameNdc.copy(point).project(camera);
        playerXMin = Math.min(playerXMin, this._frameNdc.x);
        playerXMax = Math.max(playerXMax, this._frameNdc.x);
        playerYMin = Math.min(playerYMin, this._frameNdc.y);
        playerYMax = Math.max(playerYMax, this._frameNdc.y);
      }
      const corePoints = subjectPoints.filter((point) => point.userData?.combatFrameCore);
      const guarded = corePoints.length >= 3 ? corePoints : subjectPoints;
      for (const point of guarded) {
        this._frameLocal.copy(point).applyMatrix4(camera.matrixWorldInverse);
        const behind = this._frameLocal.z >= -camera.near;
        this._frameNdc.copy(point).project(camera);
        const ratio = Math.max(
          Math.abs(this._frameNdc.x) / 0.90,
          Math.abs(this._frameNdc.y) / 0.92,
          this._frameNdc.z < -1 || this._frameNdc.z > 1 ? 2 : 0);
        playerRatio = Math.max(playerRatio, ratio);
        playerBehind ||= behind;
        playerCoreXMin = Math.min(playerCoreXMin, this._frameNdc.x);
        playerCoreXMax = Math.max(playerCoreXMax, this._frameNdc.x);
        playerCoreYMin = Math.min(playerCoreYMin, this._frameNdc.y);
        playerCoreYMax = Math.max(playerCoreYMax, this._frameNdc.y);
      }
    }

    for (let i = subjectPoints?.length ? 4 : 0; i < points.length; i += 1) {
      this._frameLocal.copy(points[i]).applyMatrix4(camera.matrixWorldInverse);
      const behind = this._frameLocal.z >= -camera.near;
      this._frameNdc.copy(points[i]).project(camera);
      if (!subjectPoints?.length && i < 4) {
        playerXMin = Math.min(playerXMin, this._frameNdc.x);
        playerXMax = Math.max(playerXMax, this._frameNdc.x);
        playerYMin = Math.min(playerYMin, this._frameNdc.y);
        playerYMax = Math.max(playerYMax, this._frameNdc.y);
      }
      /* 玩家使用更紧的安全内框：为镜头抖动、武器摆幅和屏幕 UI 预留余量。 */
      const bx = i < 4 ? 0.64 : 0.91;
      const by = i < 4 ? 0.70 : 0.91;
      const ratio = Math.max(
        Math.abs(this._frameNdc.x) / bx,
        Math.abs(this._frameNdc.y) / by,
        this._frameNdc.z < -1 || this._frameNdc.z > 1 ? 2 : 0);
      if (i < 4) {
        playerRatio = Math.max(playerRatio, ratio);
        playerBehind ||= behind;
        if (!subjectPoints?.length) {
          playerCoreXMin = Math.min(playerCoreXMin, this._frameNdc.x);
          playerCoreXMax = Math.max(playerCoreXMax, this._frameNdc.x);
          playerCoreYMin = Math.min(playerCoreYMin, this._frameNdc.y);
          playerCoreYMax = Math.max(playerCoreYMax, this._frameNdc.y);
        }
      } else {
        bossRatio = Math.max(bossRatio, ratio);
        bossBehind ||= behind;
      }
    }
    const playerSpan = playerYMax > playerYMin ? playerYMax - playerYMin : 0;
    return {
      playerRatio, bossRatio, playerBehind, bossBehind, playerSpan,
      playerCoreXMin, playerCoreXMax, playerCoreYMin, playerCoreYMax,
    };
  }

  update(subjectPosition, dt, combat = null) {
    this._vehicleTransition = 1;
    this._impactOffset.set(0, 0, 0);
    this._impactTime = 0;

    if (this.isometric || this._isometricBlend > 0.001) {
      this.#updateIsometric(subjectPosition, dt);
      return;
    }

    if (this.lockTarget) {
      this.#updateLocked(subjectPosition, dt, combat);
      return;
    }

    if (this._guideActive) {
      const dx = this._guideTarget.x - subjectPosition.x;
      const dz = this._guideTarget.z - subjectPosition.z;
      if (Math.hypot(dx, dz) > 1e-4) {
        const desiredYaw = Math.atan2(-dx, -dz);
        const yawDelta = Math.atan2(
          Math.sin(desiredYaw - this.yaw),
          Math.cos(desiredYaw - this.yaw)
        );
        this.yaw += yawDelta * (1 - Math.exp(-3.4 * Math.max(0, dt)));
      }
      this.pitch += (0.12 - this.pitch) * (1 - Math.exp(-5 * Math.max(0, dt)));
    }

    /* 从死亡/解锁那一帧连续交回普通越肩视角。没有新的展示镜头，
       也不会从一个早先保存的旧机位硬切回来。 */
    let normalReturnBlend = 1;
    if (this._normalReturn < 1) {
      this._normalReturn = Math.min(
        1,
        this._normalReturn + Math.max(0, dt) / this._normalReturnDuration
      );
      const t = this._normalReturn * this._normalReturn
        * (3 - 2 * this._normalReturn);
      normalReturnBlend = t;
      this.distance = THREE.MathUtils.lerp(
        this._normalReturnFromDistance, DISTANCE, t);
      this.pitch = THREE.MathUtils.lerp(
        this._normalReturnFromPitch, 0.12, t);
    } else {
      this.distance += (DISTANCE - this.distance) * (1 - Math.exp(-8 * dt));
    }

    // 注视点：角色胸口高度，带阻尼消掉走路的上下颠动
    this._focus.set(subjectPosition.x, subjectPosition.y + HEIGHT, subjectPosition.z);
    const k = 1 - Math.exp(-14 * dt);
    this.target.lerp(this._focus, k);

    const cosPitch = Math.cos(this.pitch);
    this._offset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).multiplyScalar(this.distance);

    // 越肩：沿镜头右向平移
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).multiplyScalar(SHOULDER);

    this.camera.position.copy(this.target).add(this._offset).add(this._right);
    if (this.camera.position.y < 0.25) this.camera.position.y = 0.25;
    this.camera.lookAt(this.target.x + this._right.x, this.target.y, this.target.z + this._right.z);
    if (normalReturnBlend < 1) {
      /* 距离/俯仰连续还不够：专属机位的 target 与普通胸口 target 不同，
         直接重算 camera.position 仍会在第一帧横跳。保存完整位姿后向本帧
         的普通机位插值，保证死亡发生在任何专属镜头阶段都能连续交接。 */
      this._normalReturnDesiredPosition.copy(this.camera.position);
      this._normalReturnDesiredQuaternion.copy(this.camera.quaternion);
      this.camera.position.lerpVectors(
        this._normalReturnFromPosition,
        this._normalReturnDesiredPosition,
        normalReturnBlend
      );
      this.camera.quaternion.slerpQuaternions(
        this._normalReturnFromQuaternion,
        this._normalReturnDesiredQuaternion,
        normalReturnBlend
      );
      this.camera.fov = THREE.MathUtils.lerp(
        this._normalReturnFromFov, 52, normalReturnBlend);
    } else {
      this.camera.fov += (52 - this.camera.fov) * (1 - Math.exp(-7 * dt));
    }
    this.camera.updateProjectionMatrix();
  }

  #updateIsometric(subjectPosition, dt) {
    const blendTarget = this.isometric ? 1 : 0;
    const frameDt = Math.max(0, dt);
    const blendStep = 1 - Math.exp(
      -frameDt * (6 / Math.max(0.08, this._isometricTransitionDuration))
    );
    this._isometricBlend += (blendTarget - this._isometricBlend) * blendStep;
    if (Math.abs(this._isometricBlend - blendTarget) < 0.001) {
      this._isometricBlend = blendTarget;
    }
    const b = this._isometricBlend;
    const eased = b * b * (3 - 2 * b);

    this._isometricFocus.set(
      subjectPosition.x,
      subjectPosition.y + THREE.MathUtils.lerp(HEIGHT, ISOMETRIC_HEIGHT, eased),
      subjectPosition.z
    );
    /* 斜俯视下索敌不旋转舞台轴，也不缩放；只把视线轻轻领向敌人，让目标和
       玩家共享画面。偏移封顶 2.8m，Boss 跑远时玩家仍留在主要阅读区。 */
    if (this.lockTarget && eased > 0.001) {
      const dx = this.lockTarget.x - subjectPosition.x;
      const dz = this.lockTarget.z - subjectPosition.z;
      const flat = Math.hypot(dx, dz);
      if (flat > 1e-4) {
        const lead = Math.min(2.8, flat * 0.22) * eased;
        this._isometricFocus.x += dx / flat * lead;
        this._isometricFocus.z += dz / flat * lead;
      }
    }
    this.target.lerp(this._isometricFocus, 1 - Math.exp(-12 * frameDt));

    if (!this.isometric && this._guideActive) {
      const dx = this._guideTarget.x - subjectPosition.x;
      const dz = this._guideTarget.z - subjectPosition.z;
      if (Math.hypot(dx, dz) > 1e-4) {
        this._isometricFromYaw = Math.atan2(-dx, -dz);
      }
    }
    const yawDelta = Math.atan2(
      Math.sin(ISOMETRIC_YAW - this._isometricFromYaw),
      Math.cos(ISOMETRIC_YAW - this._isometricFromYaw)
    );
    this.yaw = this._isometricFromYaw + yawDelta * eased;
    this.pitch = THREE.MathUtils.lerp(
      this._isometricFromPitch, ISOMETRIC_PITCH, eased);
    this.distance = THREE.MathUtils.lerp(
      this._isometricFromDistance, ISOMETRIC_DISTANCE, eased);

    const cosPitch = Math.cos(this.pitch);
    this._offset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).multiplyScalar(this.distance);
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw))
      .multiplyScalar(SHOULDER * (1 - eased));
    this.camera.position.copy(this.target).add(this._offset).add(this._right);
    this.camera.lookAt(
      this.target.x + this._right.x,
      this.target.y,
      this.target.z + this._right.z
    );
    this.camera.fov = THREE.MathUtils.lerp(
      this._isometricFromFov, ISOMETRIC_FOV, eased);
    this.camera.updateProjectionMatrix();
  }

  /**
   * 锁定模式。镜头站在**玩家背后、朝着目标**，两个人都在画面里。
   *
   * ── 为什么注视点不是目标本身 ──
   * 对准目标的话玩家会被推到画面边缘甚至出画（Boss 越高越严重）。
   * 对准连线上的一点，两个人才都在框内 —— 和 cinema.js 的构图是
   * 同一条道理，区别是这里要每帧跟随，那边是固定机位。
   */
  #updateLocked(subjectPosition, dt, combat = null) {
    const tx = this.lockTarget.x - subjectPosition.x;
    const tz = this.lockTarget.z - subjectPosition.z;

    const moveKey = combat?.bossMove ?? "";
    const bossState = combat?.bossState ?? "";
    const beat = `${moveKey}:${bossState}`;
    const windup = bossState === "windup";
    const strike = bossState === "strike";
    const recover = bossState === "recover";
    const enteringWindup = windup && beat !== this._lockBeat;
    const enteringStrike = strike && beat !== this._lockBeat;
    if (beat !== this._lockBeat) this._combatStateTime = 0;
    else this._combatStateTime += dt;
    /* 起手时冻结攻击轴。冲锋穿过玩家后，两人实时连线会翻面；镜头若跟着
       翻 180°，角色就从横跑突然变成朝镜头跑。移动层锁同一条轴。 */
    if (enteringWindup) {
      this._frameFovFloor = 0;
      this._frameSafeTime = 0;
      this._attackYaw = Math.atan2(-tx, -tz);
      this._attackMove = moveKey;
      /* 一整套攻击组合共用同一侧前景。以前每次 windup 都翻边，冲锋刚收势
         接 bite/sweep 时镜头又跨轴一次，读成一次多余切镜。只在新一轮远距
         冲锋起手时换边；后续近战沿用这一侧，交还常态也不会突然回中央。 */
      if (moveKey === "charge") this._combatSide *= -1;
      if (moveKey === "bite") this.#beginBiteShot(subjectPosition, tx, tz);
    }
    /* 冲锋从起手跨进 strike 的**那一帧**给镜头一次侧向弹开。
       它不是震屏：震屏是高频抖，这里是有方向的一次机位运动。每次换边，
       连续两次冲锋不会像重复播放同一个镜头。 */
    if (enteringStrike) {
      this._frameFovFloor = 0;
      this._frameSafeTime = 0;
      this._combatKick = moveKey === "charge" ? 1 : 0.72;
      if (moveKey === "bite") {
        /* Boss 在 1.25 秒蓄力里仍会慢慢朝玩家转。正面特写需要保持稳定，
           但真正弹出的轴必须以“挥出这一帧”为准，否则玩家横跑六米后，
           镜头拍的还是旧方向，弹簧会斜着飞出画面。 */
        this.#lockBiteStrikeAxis(subjectPosition);
      }
    }
    this._lockBeat = beat;
    this._combatKick *= Math.exp(-4.6 * dt);

    /* 只拍蓄力与突刺最初 0.18 秒；攻击展示完立刻恢复正常跟随。 */
    if (moveKey === "bite" && (windup || (strike && this._combatStateTime < 0.18))) {
      this.#updateBiteShot(subjectPosition, bossState, dt);
      return;
    }
    if (this._attackShot.startsWith("bite-")) {
      /* 专属镜头可能短暂建立了 FOV 下限；交还普通跟随时必须一起清掉，
         否则收招会顶着 60°~72° 广角慢慢缩回，读起来仍是一段残留切镜。 */
      this._frameFovFloor = 0;
      this._frameSafeTime = 0;
      this._attackReturn = 0;
      this._attackReturnFromPosition.copy(this.camera.position);
      this._attackReturnFromQuaternion.copy(this.camera.quaternion);
      this._attackReturnFromFov = this.camera.fov;
    }
    this._attackShot = "";

    /* 目标方位角 + 侧后方构图 + 玩家的余光偏移。
       完全沿玩家→Boss 轴拍会把枪管和弹道压成一个点，也把敌我叠在中央；
       参考片始终留出一段侧角，让奔跑仍是横向、枪和目标又能横跨画面。 */
    const holdChargeAxis = moveKey === "charge"
      && (windup || strike || (recover && this._combatKick > 0.14));
    /* 冲锋从攻击轴侧面拍：Boss 穿过玩家时不会继续冲到镜头背后，同时玩家
       的跑动仍横向铺在画面里。偏移连续阻尼，不是瞬间翻到另一侧。 */
    const want = (holdChargeAxis ? this._attackYaw : Math.atan2(-tx, -tz))
      + this._freeYaw;
    /* 阻尼转向，不是硬跟。硬跟的话 Boss 冲锋绕过玩家时镜头会瞬间甩半圈。
       用最短弧插值，否则跨 ±π 时会绕远路转一整圈。 */
    const delta = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));

    /* ── 转向速度**随偏差放大** ──
     *
     * 固定阻尼在一种情况下会彻底失效：**Boss 冲锋穿过玩家**。
     * 那一瞬间「玩家→Boss」的方向翻转 180°，而固定阻尼要花
     * ln(large)/LOCK_TURN 秒才追得上 —— 期间镜头**正对着反方向**。
     * 实测峰值 172.9°，也就是完全背对着 Boss，而它就在你脸上。
     *
     * 偏差越大转得越快（最多 4 倍），大角度追赶变成两三帧的事，
     * 小角度仍然是柔和跟随（那才是构图稳不稳的关键）。 */
    const urgency = 1 + 3 * Math.min(1, Math.abs(delta) / (Math.PI * 0.5));
    this.yaw += delta * (1 - Math.exp(-LOCK_TURN * urgency * dt));

    /* 俯仰只保留一点点。参考视频的地平线长期落在上半屏，玩家是近景侧身，
       不是从三楼往下看敌我脚下的圆。Boss 变高也不再抬高相机；它只影响
       最终取景闸门对 Boss 核心的采样高度。 */
    /* 索敌不接管俯仰。攻击分镜仍可在自己接管期间改变机位，但普通锁定帧始终
       回到玩家按下中键前的俯仰。 */
    const basePitch = this._lockPitch;
    this.pitch += (basePitch - this.pitch) * (1 - Math.exp(-5.2 * dt));

    /* ── 玩家是镜头锚点，Boss 只是纵深目标 ──
       旧实现把 focus 放在敌我中点；两人隔 16m 时镜头盯着玩家前方 5~8m，
       为了同时收进两人又被迫后撤，于是玩家缩成远景小人。参考视频恰好
       相反：玩家身体持续占半屏以上，Boss 留在中远景。这里把注视点固定在
       玩家胸口前 0.72m，只给极轻的横向速度预判。 */
    this._focus.set(
      subjectPosition.x,
      subjectPosition.y + HEIGHT,
      subjectPosition.z
    );
    this.target.lerp(
      this._focus,
      1 - Math.exp(-(windup || strike ? 12 : recover ? 14 : 8.5) * dt)
    );

    /* 中键前有多远，锁上后仍有多远。这里只消化专属分镜交还时可能留下的
       瞬时距离，不再按招式做“呼吸式推近”。 */
    this.distance += (this._lockDistance - this.distance)
      * (1 - Math.exp(-8 * dt));

    const cosPitch = Math.cos(this.pitch);
    this._offset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).multiplyScalar(this.distance);
    /* 越肩偏移**减半**：锁定时构图本来就偏向目标，再加满偏移
       会把玩家挤到画面外。 */
    /* 外侧跟拍：玩家横跑时镜头落在运动外侧，冲锋瞬间再侧弹一米。
       这会产生明确的前景/背景视差，而不是靠震屏假装镜头在动。 */
    /* 参考片不是把玩家钉在中央的“安全第三人称”，而是让身体持续形成一侧
       的贴身前景。combatSide 是这一整套攻防的构图侧，玩家的横跑只在该侧
       内制造呼吸，不能每次换步就把前景拉回中央。 */
    this._combatRail *= Math.exp(-10 * dt);
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).multiplyScalar(SHOULDER);

    this.camera.position.copy(this.target).add(this._offset).add(this._right);
    if (this.camera.position.y < 0.35) this.camera.position.y = 0.35;
    this.camera.lookAt(
      this.target.x + this._right.x,
      this.target.y,
      this.target.z + this._right.z
    );
    this._combatRoll *= Math.exp(-10 * dt);
    let wantFov = this._lockFov;
    if (this._frameFovFloor > 0) wantFov = Math.max(wantFov, this._frameFovFloor);
    this.camera.fov += (wantFov - this.camera.fov)
      * (1 - Math.exp(-(recover ? 12 : 6) * dt));
    if (this._attackReturn < 1) {
      this._attackReturn = Math.min(
        1, this._attackReturn + Math.max(0, dt) / this._attackReturnDuration);
      const t = this._attackReturn * this._attackReturn
        * (3 - 2 * this._attackReturn);
      this._attackReturnDesiredPosition.copy(this.camera.position);
      this._attackReturnDesiredQuaternion.copy(this.camera.quaternion);
      this.camera.position.lerpVectors(
        this._attackReturnFromPosition, this._attackReturnDesiredPosition, t);
      this.camera.quaternion.slerpQuaternions(
        this._attackReturnFromQuaternion, this._attackReturnDesiredQuaternion, t);
      this.camera.fov = THREE.MathUtils.lerp(
        this._attackReturnFromFov, this.camera.fov, t);
    }
    this.camera.updateProjectionMatrix();
  }

  /** 记录咬击起手那一刻的轴和机位。之后玩家横跑也不能把攻击轴拧弯。 */
  #beginBiteShot(subjectPosition, tx, tz) {
    const flat = Math.hypot(tx, tz) || 1;
    this._biteAxis.set(tx / flat, 0, tz / flat);
    this._biteSide.set(-this._biteAxis.z, 0, this._biteAxis.x);
    /* 侧切选当前相机所在的一边，避免跨越动作轴造成左右翻转。 */
    this._shotMid.copy(subjectPosition).add(this.lockTarget).multiplyScalar(0.5);
    this._shotOffset.copy(this.camera.position).sub(this._shotMid);
    if (this._shotOffset.dot(this._biteSide) < 0) this._biteSide.negate();
    this._bitePlayerOrigin.copy(subjectPosition);
    this._shotFromPosition.copy(this.camera.position);
    this._shotFromQuaternion.copy(this.camera.quaternion);
    this._shotFromFov = this.camera.fov;
    this._biteStage = "portrait";
    this._attackShot = "bite-portrait";
  }

  /** 蓄力结束时按玩家的最新位置锁住真正的弹射轴。 */
  #lockBiteStrikeAxis(subjectPosition) {
    this._shotOffset.copy(this.lockTarget).sub(subjectPosition);
    this._shotOffset.y = 0;
    if (this._shotOffset.lengthSq() > 1e-6) this._biteAxis.copy(this._shotOffset).normalize();
    this._biteSide.set(-this._biteAxis.z, 0, this._biteAxis.x);
    this._shotMid.copy(subjectPosition).add(this.lockTarget).multiplyScalar(0.5);
    this._shotOffset.copy(this.camera.position).sub(this._shotMid);
    if (this._shotOffset.dot(this._biteSide) < 0) this._biteSide.negate();
    this._bitePlayerOrigin.copy(subjectPosition);
  }

  /** 0=注视点就被挡，1=整条视线干净。只用于一招一次的机位选边。 */
  #shotClearance(from, to, colliders) {
    let hit = 1;
    for (const collider of colliders ?? []) {
      const t = collider.kind === "cylinder"
        ? segmentCircleT(from, to, collider, 0.45)
        : segmentBoxT(from, to, collider, 0.45);
      hit = Math.min(hit, t);
    }
    return hit;
  }

  /** 弹簧咬击只保留蓄力 portrait 与突刺 depth 两段。 */
  #updateBiteShot(subjectPosition, state, dt) {
    const t = this._combatStateTime;
    const boss = this.lockTarget;
    const axis = this._biteAxis;
    const side = this._biteSide;
    let fov = 44;
    let blend = 1;

    if (state === "windup") {
      this._attackShot = "bite-portrait";
      this._biteStage = "portrait";
      /* 玩家近景、Boss 远景。镜头随玩家的横跑位置平移，但攻击轴与构图
         不转，因此角色保持侧身穿过画面，而不是跑出画面后再靠广角救回来。 */
      this._shotPosition.copy(subjectPosition)
        .addScaledVector(axis, -4.4)
        .addScaledVector(side, 1.55);
      this._shotPosition.y = subjectPosition.y + 1.82;
      this._shotLook.copy(subjectPosition).lerp(boss, 0.46);
      this._shotLook.y = subjectPosition.y + 1.72;
      fov = 51;
      blend = THREE.MathUtils.smoothstep(t, 0, 0.18);
    } else {
      this._attackShot = "bite-depth";
      if (this._biteStage !== "depth") this._biteStage = "depth";
      const push = THREE.MathUtils.smoothstep(t, 0, 0.15);
      this._shotPosition.copy(this._bitePlayerOrigin)
        .addScaledVector(axis, THREE.MathUtils.lerp(-4.2, -2.7, push))
        .addScaledVector(side, THREE.MathUtils.lerp(1.35, 0.45, push));
      this._shotPosition.y = this._bitePlayerOrigin.y + 1.68;
      this._shotLook.copy(this._bitePlayerOrigin).lerp(boss, 0.58);
      this._shotLook.y = this._bitePlayerOrigin.y + 1.78;
      fov = THREE.MathUtils.lerp(52, 59, push);
    }

    this.target.copy(this._shotLook);
    /* 分镜算出的机位必须至少离玩家一个可读距离。场景碰撞是二维近似，不能
       再用它把镜头沿视线硬推到角色脸前；前景遮挡交给现有淡出系统处理。 */
    this._shotOffset.copy(this._shotPosition).sub(subjectPosition);
    const shotDistance = this._shotOffset.length();
    if (shotDistance < 4.45) {
      if (shotDistance < 0.01) this._shotOffset.set(0, 0.25, 1);
      this._shotOffset.setLength(4.45);
      this._shotPosition.copy(subjectPosition).add(this._shotOffset);
    }
    if (blend < 1) {
      this.camera.position.lerpVectors(this._shotFromPosition, this._shotPosition, blend);
      this._shotMatrix.lookAt(this._shotPosition, this._shotLook, this.camera.up);
      this._shotQuaternion.setFromRotationMatrix(this._shotMatrix);
      this.camera.quaternion.slerpQuaternions(
        this._shotFromQuaternion, this._shotQuaternion, blend);
      this.camera.fov = THREE.MathUtils.lerp(this._shotFromFov, fov, blend);
    } else {
      this.camera.position.copy(this._shotPosition);
      this.camera.lookAt(this._shotLook);
      this.camera.fov = fov;
    }
    this.camera.updateProjectionMatrix();

    /* 把跟随镜头的内部极坐标同步到当前机位。专属镜头交还控制权时，
       普通镜头从这里接着走，不会跳回一秒前保存的 yaw/distance。 */
    this._shotOffset.copy(this.camera.position).sub(this.target);
    this.distance = Math.max(0.01, this._shotOffset.length());
    this.pitch = Math.asin(THREE.MathUtils.clamp(
      this._shotOffset.y / this.distance, -1, 1));
    this.yaw = Math.atan2(this._shotOffset.x, this._shotOffset.z);
    this._combatRoll = 0;
    this._combatRail = 0;
  }

  /** 视线撞到场景道具时，把机位沿视线推到遮挡物前方。 */
  #avoidOcclusion(colliders) {
    this.#avoidOcclusionFrom(this.target, colliders);
  }

  /** 从指定人物/注视点到机位做遮挡检测。 */
  #avoidOcclusionFrom(from, colliders) {
    if (!colliders?.length) return;
    let hit = 1;
    for (const collider of colliders) {
      const t = collider.kind === "cylinder"
        ? segmentCircleT(from, this.camera.position, collider, 0.45)
        : segmentBoxT(from, this.camera.position, collider, 0.45);
      hit = Math.min(hit, t);
    }
    if (hit >= 1) return;
    /* 留出镜头半径，避免刚好贴着网格表面闪烁。下限防止注视点本身
       靠近道具时把相机直接塞进角色身体。 */
    const safe = Math.max(0.16, hit - 0.055);
    this.camera.position.lerpVectors(from, this.camera.position, safe);
    if (this.camera.position.y < 0.35) this.camera.position.y = 0.35;
  }

  /**
   * 从变形演出的当前镜头平滑归正到车后机位。
   * 必须在变形真正完成时调用，才能把最后一帧的位置、朝向和 FOV 原样接住。
   */
  beginVehicleTransition(duration = VEHICLE_TRANSITION_TIME) {
    this._vehicleTransition = 0;
    this._vehicleTransitionDuration = Math.max(0.1, duration);
    this._vehicleFromPosition.copy(this.camera.position);
    this._vehicleFromQuaternion.copy(this.camera.quaternion);
    this._vehicleFromFov = this.camera.fov;
    this._impactOffset.set(0, 0, 0);
    this._impactTime = 0;
  }

  /**
   * 摩托高速追尾镜头。速度越高，后移、升高、前看和 FOV 同时增加：
   * 低速保留贴地压迫感，极速时抬到俯视构图，给换线躲炮弹留出可读空间。
   */
  updateVehicle(subjectPosition, yaw, speed, dt, visualDt = dt) {
    // 上一帧的撞击偏移不是镜头的真实跟随位置，先拿掉再做本帧阻尼，避免累积漂移。
    this.camera.position.sub(this._impactOffset);
    this._impactOffset.set(0, 0, 0);
    const speed01 = THREE.MathUtils.clamp(Math.abs(speed) / (1000 / 3.6), 0, 1);
    this._rideForward.set(Math.sin(yaw), 0, Math.cos(yaw));
    this._rideFocus.copy(subjectPosition)
      .addScaledVector(this._rideForward, 1.35 + speed01 * 3.45);
    this._rideFocus.y += 1.0 + speed01 * 0.34;

    this._rideDesired.copy(subjectPosition)
      .addScaledVector(this._rideForward, -(4.65 + speed01 * 2.05));
    this._rideDesired.y += 2.02 + speed01 * 2.28;

    const targetFov = 52 + speed01 * 12;
    if (this._vehicleTransition < 1) {
      this._vehicleTransition = Math.min(
        1,
        this._vehicleTransition + visualDt / this._vehicleTransitionDuration
      );
      // smootherstep 的一阶、二阶导数在两端都为 0：起步、收尾都不会突然抽一下。
      const eased = THREE.MathUtils.smootherstep(this._vehicleTransition, 0, 1);
      this.camera.position.copy(this._vehicleFromPosition).lerp(this._rideDesired, eased);
      // 中段略微上扬，形成“抽离机甲演出 → 落到追尾机位”的镜头弧线。
      this.camera.position.y += Math.sin(Math.PI * eased) * 0.22;
      this.target.copy(this._rideFocus);
      this._vehicleLookMatrix.lookAt(this.camera.position, this._rideFocus, this.camera.up);
      this._vehicleDesiredQuaternion.setFromRotationMatrix(this._vehicleLookMatrix);
      this.camera.quaternion.slerpQuaternions(
        this._vehicleFromQuaternion,
        this._vehicleDesiredQuaternion,
        eased
      );
      this.camera.fov = THREE.MathUtils.lerp(this._vehicleFromFov, targetFov, eased);
    } else {
      // 不能用固定的柔和阻尼：1000 km/h 时摩托每帧前进近 4.7m，镜头会被甩到几十米后。
      // 速度越高追随越硬，低速仍有平滑感，极速时稳定保持上面的构图距离。
      const k = 1 - Math.exp(-(16 + speed01 * 120) * dt);
      this.camera.position.lerp(this._rideDesired, k);
      this.target.lerp(this._rideFocus, 1 - Math.exp(-(18 + speed01 * 100) * dt));
      this.camera.lookAt(this.target);
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-5 * dt));
    }
    this.#updateImpact(visualDt);
    this.camera.updateProjectionMatrix();
  }

  /** 触发一次高速撞击镜头：前冲、横摆、轻微滚转和瞬时收窄 FOV。 */
  impact(strength = 1, side = 0) {
    this._impactDuration = 0.42;
    this._impactTime = this._impactDuration;
    this._impactStrength = Math.max(this._impactStrength, strength);
    this._impactSide = THREE.MathUtils.clamp(side, -1, 1);
    this.camera.fov = Math.max(44, this.camera.fov - 3.8 * strength);
  }

  /** 玩家枪械后坐：只做一次极短的镜头收紧，不叠位置噪声。 */
  kick(strength = 0.16) {
    if (!this.lockTarget) return;
    this.camera.fov = Math.max(41, this.camera.fov - strength);
    this._combatKick = Math.max(this._combatKick, strength * 0.16);
  }

  #updateImpact(dt) {
    if (this._impactTime <= 0) {
      this._impactStrength = 0;
      return;
    }
    this._impactTime = Math.max(0, this._impactTime - dt);
    const age = this._impactDuration - this._impactTime;
    const envelope = this._impactTime / this._impactDuration;
    const rattle = Math.sin(age * 58) * envelope;
    const slam = this._impactStrength * (0.9 * envelope + 0.18 * rattle);
    this._impactRight.set(this._rideForward.z, 0, -this._rideForward.x);
    this._impactOffset.copy(this._rideForward).multiplyScalar(slam);
    this._impactOffset.addScaledVector(
      this._impactRight,
      this._impactStrength * (this._impactSide * 0.3 + rattle * 0.09)
    );
    this._impactOffset.y = Math.abs(rattle) * 0.16 * this._impactStrength;
    this.camera.position.add(this._impactOffset);
    this.camera.lookAt(this.target);
    this.camera.rotateZ((this._impactSide * 0.035 + rattle * 0.018) * envelope * this._impactStrength);
  }

  /**
   * 普通场景里的摩托环绕镜头：仍保留速度感，但观察方向完全由玩家控制。
   * 炼狱机道使用上面的 updateVehicle，确保高速行驶时镜头始终锁住道路前方。
   */
  updateVehicleOrbit(subjectPosition, yaw, speed, dt) {
    this._impactOffset.set(0, 0, 0);
    this._impactTime = 0;
    const speed01 = THREE.MathUtils.clamp(Math.abs(speed) / 45, 0, 1);
    this._rideForward.set(Math.sin(yaw), 0, Math.cos(yaw));
    this._rideFocus.copy(subjectPosition)
      .addScaledVector(this._rideForward, speed01 * 1.8);
    this._rideFocus.y += 1.05 + speed01 * 0.12;

    const cosPitch = Math.cos(this.pitch);
    this._offset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).multiplyScalar(4.2 + speed01 * 1.0);
    this._rideDesired.copy(this._rideFocus).add(this._offset);
    if (this._rideDesired.y < 0.35) this._rideDesired.y = 0.35;

    const k = 1 - Math.exp(-(9 - speed01 * 2) * dt);
    this.camera.position.lerp(this._rideDesired, k);
    this.target.lerp(this._rideFocus, 1 - Math.exp(-11 * dt));
    this.camera.lookAt(this.target);
    this.camera.fov += (52 + speed01 * 8 - this.camera.fov) * (1 - Math.exp(-5 * dt));
    this.camera.updateProjectionMatrix();
  }

  /** 角色移动用的「屏幕前方」朝向 */
  get moveYaw() {
    return this.yaw + Math.PI;
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
