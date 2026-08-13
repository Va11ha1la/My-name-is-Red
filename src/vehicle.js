import * as THREE from "three";

/**
 * 摩托车的街机式操控。
 *
 * 不是刚体物理（没有轮胎侧滑模型、没有悬挂），但把**摩托车和人不一样**的几件事
 * 都做了 —— 这才是「能开」和「一个会平移的方块」的区别：
 *
 *   1. 有惯性。松油门是滑行减速，不是立刻停。
 *   2. **停着不能转向**。转向率与车速成正比，速度为 0 时打把毫无作用 ——
 *      角色控制器可以原地转身，车不行，这一条是「像车」最关键的手感。
 *   3. 转弯半径随速度变化。高速时转向率还要收一档，否则高速一打把就原地掉头。
 *   4. 车身侧倾。倾角来自向心加速度，不是随便乘一个系数：
 *      tanθ = v·ω / g，和真实摩托压弯是同一个式子。
 *   5. 倒车时打把方向反过来（和真车一样）。
 *
 * 纯数据类，不碰任何 three.js 场景对象 —— 这样 scripts/verify-vehicle.mjs
 * 能拿它直接跑数值校验（转弯半径、极速、刹车距离），不需要浏览器。
 */

const MAX_SPEED = 15;          // m/s，约 54 km/h
const BOOST_MAX_SPEED = 22;    // m/s，约 79 km/h
const MAX_REVERSE = 4;
const ACCEL = 11;              // m/s²
const BOOST_ACCEL = 8;         // 抬头加速时叠加的推进力
const BRAKE = 22;              // 主动刹车
const DRAG = 2.4;              // 松油门的滑行阻力
const BOOST_RELEASE_DRAG = 6;  // 松开加速后回落到普通极速的阻力
const GRIP_YAW = 2.0;          // rad/s，参考速度下的最大转向率
const REF_SPEED = 5.5;         // 达到这个速度就有满转向率
const HIGH_SPEED_TAPER = 0.45; // 极速时转向率打的折扣
const LEAN_MAX = 0.62;         // rad，约 36°
const LEAN_DAMP = 7;
const WHEELIE_MIN_SPEED = 3.5; // 太慢时只加速，不突然抬头
const WHEELIE_DAMP = 5;
const GRAVITY = 9.81;

// 炼狱机道是独立的夸张速度标尺：房间战里的摩托仍保持原先的细腻低速操控。
const ROAD_MAX_SPEED = 200;            // 720 km/h
const ROAD_BOOST_MAX_SPEED = 1000 / 3.6; // 1000 km/h
const ROAD_ACCEL = 70;
const ROAD_BOOST_ACCEL = 55;
const ROAD_BRAKE = 150;
const ROAD_DRAG = 6;
const ROAD_BOOST_RELEASE_DRAG = 45;
const ROAD_AIR_GRAVITY = 30;
const ROAD_WHEELIE_MIN_SPEED = 900 / 3.6; // 900 km/h 以下 Shift 只增压，不抬头

export class BikeVehicle {
  constructor() {
    this.position = new THREE.Vector3();
    this.yaw = 0;              // 罗盘角，和 character.yaw 同一约定
    this.speed = 0;            // m/s，负数 = 倒车
    this.lean = 0;             // rad，正 = 向左压
    this.boosting = false;
    this.wheelie = 0;          // 0~1，给视觉层驱动抬头
    this.steerInput = 0;       // 实际交给车身/前轮的转向；抬头落地期间为 0
    this.yawRate = 0;
    this.wheelAngle = 0;       // 累计轮子转角（rad），留给轮子真能转的时候用
    this.wheelRadius = 0.45;
    this.roadMode = false;
    this.airborne = false;
    this.verticalSpeed = 0;
    this.impactRecovery = 0;
    this.impactRecoveryTotal = 0;
  }

  /** 公路只切换极速/加速/高速稳定性，房间内的原操控参数完全不变。 */
  setRoadMode(enabled) {
    this.roadMode = Boolean(enabled);
    return this;
  }

  reset(position, yaw) {
    this.position.copy(position);
    this.yaw = yaw;
    this.speed = 0;
    this.lean = 0;
    this.boosting = false;
    this.wheelie = 0;
    this.steerInput = 0;
    this.yawRate = 0;
    this.airborne = false;
    this.verticalSpeed = 0;
    this.impactRecovery = 0;
    this.impactRecoveryTotal = 0;
  }

  /**
   * throttle: +1 前进 / −1 倒车或刹车
   * steer:    +1 右 / −1 左
   * boost:    按住 Shift；只在前进油门时生效
   */
  update(dt, throttle = 0, steer = 0, boost = false) {
    const maxSpeed = this.roadMode ? ROAD_MAX_SPEED : MAX_SPEED;
    const boostMaxSpeed = this.roadMode ? ROAD_BOOST_MAX_SPEED : BOOST_MAX_SPEED;
    const accel = this.roadMode ? ROAD_ACCEL : ACCEL;
    const boostAccel = this.roadMode ? ROAD_BOOST_ACCEL : BOOST_ACCEL;
    const brake = this.roadMode ? ROAD_BRAKE : BRAKE;
    const drag = this.roadMode ? ROAD_DRAG : DRAG;
    const releaseDrag = this.roadMode ? ROAD_BOOST_RELEASE_DRAG : BOOST_RELEASE_DRAG;
    const gripYaw = this.roadMode ? 0.85 : GRIP_YAW;
    const refSpeed = this.roadMode ? 25 : REF_SPEED;
    const highSpeedTaper = this.roadMode ? 0.58 : HIGH_SPEED_TAPER;
    this.impactRecovery = Math.max(0, this.impactRecovery - dt);
    const driveAuthority = this.impactRecovery > 0
      ? 1 - this.impactRecovery / Math.max(1e-6, this.impactRecoveryTotal)
      : 1;
    this.boosting = Boolean(boost) && throttle > 0.01 && this.speed >= 0;
    const coastingFromBoost = !this.boosting && this.speed > maxSpeed;

    // ── 纵向 ──
    if (throttle > 0.01) {
      // 超过普通极速后松开 Shift，普通油门只维持姿态，不再抵消超速回落阻力。
      if (!coastingFromBoost) {
        this.speed += (accel + (this.boosting ? boostAccel : 0)) * throttle * driveAuthority * dt;
      }
    } else if (throttle < -0.01) {
      // 前进中按后退键 = 刹车（BRAKE 比 ACCEL 大得多）；停住之后才变成倒车
      this.speed += (this.speed > 0.2 ? brake : accel * 0.6) * throttle * dt;
    } else {
      // 滑行：阻力总是指向速度的反方向
      const drop = drag * dt;
      this.speed = Math.abs(this.speed) <= drop ? 0 : this.speed - Math.sign(this.speed) * drop;
    }
    // 松开 Shift 后不瞬间砍掉超出的速度，而是用更强风阻平滑回到普通极速
    if (!this.boosting && this.speed > maxSpeed) {
      this.speed = Math.max(maxSpeed, this.speed - releaseDrag * dt);
    }
    const maxForwardSpeed = this.boosting || coastingFromBoost ? boostMaxSpeed : maxSpeed;
    this.speed = THREE.MathUtils.clamp(this.speed, -MAX_REVERSE, maxForwardSpeed);

    // ── 抬头 ──
    // 抬头与转向相互独立：打方向不会把前轮压回地面，保持街机式高机动。
    // 炼狱机道在 900 km/h 前只有增压；900→1000 km/h 才逐步抬至完整角度。
    const wheelieMinSpeed = this.roadMode ? ROAD_WHEELIE_MIN_SPEED : WHEELIE_MIN_SPEED;
    const wheelieFullSpeed = this.roadMode ? ROAD_BOOST_MAX_SPEED : maxSpeed;
    const speedFactor = THREE.MathUtils.clamp(
      (this.speed - wheelieMinSpeed) / Math.max(1e-6, wheelieFullSpeed - wheelieMinSpeed),
      0,
      1
    );
    const wheelieTarget = this.boosting ? speedFactor : 0;
    this.wheelie += (wheelieTarget - this.wheelie) * (1 - Math.exp(-WHEELIE_DAMP * dt));
    this.steerInput = steer;

    // ── 转向 ──
    // 速度因子：0 速时为 0（停着打把没用），到 REF_SPEED 满值，
    // 再往上按 HIGH_SPEED_TAPER 收一档（高速稳定性）
    const speedAbs = Math.abs(this.speed);
    const rise = THREE.MathUtils.clamp(speedAbs / refSpeed, 0, 1);
    const steerSpeedLimit = this.boosting ? boostMaxSpeed : maxSpeed;
    const taper = 1 - highSpeedTaper * THREE.MathUtils.clamp(speedAbs / steerSpeedLimit, 0, 1);
    // 倒车时打把方向反过来，和真车一致
    const direction = this.speed < 0 ? -1 : 1;
    this.yawRate = this.steerInput * gripYaw * rise * taper * direction;
    this.yaw -= this.yawRate * dt;   // 罗盘角：向右打把 = yaw 减小

    // ── 位移 ──
    this.position.x += Math.sin(this.yaw) * this.speed * dt;
    this.position.z += Math.cos(this.yaw) * this.speed * dt;

    // 公路跳台使用一条轻量抛物线。横向驾驶仍由街机控制器负责，不引入整套刚体物理。
    if (this.roadMode && this.airborne) {
      this.verticalSpeed -= ROAD_AIR_GRAVITY * dt;
      this.position.y += this.verticalSpeed * dt;
      if (this.position.y <= 0) {
        this.position.y = 0;
        this.verticalSpeed = 0;
        this.airborne = false;
      }
    } else if (this.roadMode) {
      this.position.y = 0;
    }

    // ── 侧倾 ──
    // 落地时按向心加速度正常压弯；一进入抬头状态就把车身锁正。
    // 航向仍由 yawRate 改变，锁掉的只是视觉侧斜。
    // 视觉坐标里 yawRate 为负表示向左转，因此这里取反，让左转得到正 lean；
    // 使用 |speed| 可只修正前进时的反向问题，同时保持已经正确的倒车压弯方向。
    const centripetal = -Math.abs(this.speed) * this.yawRate;
    if (this.wheelie > 0.001) {
      this.lean = 0;
    } else {
      const target = THREE.MathUtils.clamp(Math.atan2(centripetal, GRAVITY), -LEAN_MAX, LEAN_MAX);
      this.lean += (target - this.lean) * (1 - Math.exp(-LEAN_DAMP * dt));
    }

    // ── 轮子 ──
    this.wheelAngle += (this.speed * dt) / this.wheelRadius;
    return this;
  }

  /**
   * 高速受击：立刻损失一大段速度，并让油门在短时间内逐步恢复抓地力。
   * 只改载具数值；镜头、闪白和粒子反馈由玩法层负责。
   */
  applyImpact({ retain = 0.32, minLoss = 42, recovery = 0.58 } = {}) {
    const sign = Math.sign(this.speed) || 1;
    const speedAbs = Math.abs(this.speed);
    const reduced = Math.min(speedAbs * retain, Math.max(0, speedAbs - minLoss));
    this.speed = sign * reduced;
    this.boosting = false;
    this.wheelie = 0;
    this.steerInput = 0;
    this.yawRate = 0;
    this.lean *= 0.35;
    const nextRecovery = Math.max(this.impactRecovery, recovery);
    this.impactRecovery = nextRecovery;
    this.impactRecoveryTotal = nextRecovery;
    return this;
  }

  /** 由炼狱机道跳台触发；已经在空中时不会重复叠加冲量。 */
  launch(verticalSpeed = 18) {
    if (!this.roadMode || this.airborne || this.speed < 8) return false;
    this.airborne = true;
    this.verticalSpeed = verticalSpeed;
    this.position.y = Math.max(this.position.y, 0.08);
    return true;
  }

  /** 0~1，给调试面板和引擎音效用 */
  get throttleRatio() {
    return THREE.MathUtils.clamp(
      Math.abs(this.speed) / (this.roadMode ? ROAD_BOOST_MAX_SPEED : BOOST_MAX_SPEED),
      0,
      1
    );
  }

  /** 当前的瞬时转弯半径（米）。速度为 0 或没打把时是 Infinity */
  get turnRadius() {
    return Math.abs(this.yawRate) < 1e-4 ? Infinity : Math.abs(this.speed / this.yawRate);
  }

  static get limits() {
    return {
      MAX_SPEED,
      BOOST_MAX_SPEED,
      MAX_REVERSE,
      ACCEL,
      BOOST_ACCEL,
      BRAKE,
      DRAG,
      BOOST_RELEASE_DRAG,
      GRIP_YAW,
      REF_SPEED,
      HIGH_SPEED_TAPER,
      LEAN_MAX,
      WHEELIE_MIN_SPEED,
      ROAD_WHEELIE_MIN_SPEED,
      ROAD_MAX_SPEED,
      ROAD_BOOST_MAX_SPEED,
      ROAD_ACCEL,
      ROAD_BOOST_ACCEL,
      ROAD_BRAKE,
    };
  }
}
