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
const LOCK_BIAS = 0.34;        // 注视点在连线上的位置：0=玩家，1=目标
const LOCK_TURN = 8.0;         // 锁定转向的阻尼系数，越大越跟手
const LOCK_PITCH = 0.06;       // 锁定时的基准俯仰（略微俯视，看得见地面走位）

export class FollowCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(52, aspect, 0.05, 400);
    this.yaw = Math.PI;
    this.pitch = 0.12;
    this.target = new THREE.Vector3();
    this.distance = DISTANCE;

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
    /** 锁定时鼠标能偏出去的量（余光）。解锁时并回 yaw。 */
    this._freeYaw = 0;
  }

  get locked() {
    return Boolean(this.lockTarget);
  }

  look(delta) {
    /* 锁定时鼠标只在有限范围内偏移（余光），不再自由转 ——
       所以存进 _freeYaw 而不是直接改 yaw。解锁时把它并回 yaw。 */
    if (this.lockTarget) {
      this._freeYaw = THREE.MathUtils.clamp(
        this._freeYaw - delta.x * SENSITIVITY, -LOCK_FREE, LOCK_FREE
      );
      this.pitch = THREE.MathUtils.clamp(this.pitch + delta.y * SENSITIVITY, PITCH_MIN, PITCH_MAX);
      return;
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
    }
    if (this.lockTarget && !had) this._freeYaw = 0;
  }

  update(subjectPosition, dt) {
    this._vehicleTransition = 1;
    this._impactOffset.set(0, 0, 0);
    this._impactTime = 0;

    if (this.lockTarget) {
      this.#updateLocked(subjectPosition, dt);
      return;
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
    this.camera.fov += (52 - this.camera.fov) * (1 - Math.exp(-7 * dt));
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
  #updateLocked(subjectPosition, dt) {
    const tx = this.lockTarget.x - subjectPosition.x;
    const tz = this.lockTarget.z - subjectPosition.z;
    const flat = Math.hypot(tx, tz);

    /* 目标方位角 + 玩家的余光偏移。
       yaw 的惯例是「镜头在目标的哪个方位」，所以要的是**反方向** ——
       镜头站在玩家背后看向目标，也就是 atan2 加 π。 */
    const want = Math.atan2(-tx, -tz) + this._freeYaw;
    /* 阻尼转向，不是硬跟。硬跟的话 Boss 冲锋绕过玩家时镜头会瞬间甩半圈。
       用最短弧插值，否则跨 ±π 时会绕远路转一整圈。 */
    const delta = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    this.yaw += delta * (1 - Math.exp(-LOCK_TURN * dt));

    /* 俯仰：基准略微俯视，玩家的鼠标仍能上下看。
       高个子目标要更平的角度（不然只能看见它的脚）。 */
    const tall = THREE.MathUtils.clamp((this.lockHeight - 1.8) / 2.7, 0, 1);
    const basePitch = LOCK_PITCH + tall * 0.12;
    this.pitch += (basePitch - this.pitch) * (1 - Math.exp(-3 * dt)) * 0.35;

    /* 注视点落在连线上，偏向目标一点（LOCK_BIAS）。
       高度取两人的加权中点再抬一点 —— 高个子目标的头要留在框内。 */
    this._focus.set(
      subjectPosition.x + tx * LOCK_BIAS,
      subjectPosition.y + HEIGHT + tall * 0.75,
      subjectPosition.z + tz * LOCK_BIAS
    );
    this.target.lerp(this._focus, 1 - Math.exp(-12 * dt));

    /* 距离：随两人间距和目标体量拉开。
       贴身时（flat≈0）退到基准，拉开时跟着退一部分 ——
       全跟的话镜头会被拽到很远，玩家变成小点；不跟的话 Boss 会顶爆画面。 */
    const want2 = DISTANCE + tall * 1.6 + Math.min(flat * 0.22, 2.4);
    this.distance += (want2 - this.distance) * (1 - Math.exp(-4 * dt));

    const cosPitch = Math.cos(this.pitch);
    this._offset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).multiplyScalar(this.distance);
    /* 越肩偏移**减半**：锁定时构图本来就偏向目标，再加满偏移
       会把玩家挤到画面外。 */
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).multiplyScalar(SHOULDER * 0.5);

    this.camera.position.copy(this.target).add(this._offset).add(this._right);
    if (this.camera.position.y < 0.35) this.camera.position.y = 0.35;
    this.camera.lookAt(this.target);
    this.camera.fov += (52 - this.camera.fov) * (1 - Math.exp(-7 * dt));
    this.camera.updateProjectionMatrix();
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
