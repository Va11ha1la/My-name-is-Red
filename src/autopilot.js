import * as THREE from "three";

/**
 * Boss 战自动走位。
 *
 * ── 要解决的那件事 ──
 * 用户要求原话：「玩家移动要求是全自动的，当然可以操作左右方向，也可以做闪躲
 * 之类的操作，但是为了演出效果和各种东西玩家不需要一直按着方向」。
 *
 * 所以这一层把**前后**接管掉（自动维持交战距离），只把**左右**留给玩家。
 * 玩家松手时角色仍然在动 —— 绕着 Boss 走、贴上去、退开 —— 而这些正是
 * 分镜需要的相对位置变化。全手动的话，一个不按方向的玩家会站着不动，
 * 所有分镜都变成两个人杵在原地对视。
 *
 * ── 为什么是「前后自动、左右手动」而不是全自动 ──
 * 全自动等于过场动画，玩家会觉得自己没在玩。而**左右**恰好是这个游戏里
 * 唯一真正重要的走位方向：
 *   下劈 slam   窄扇形 → 站侧面能躲
 *   咬击 bite   一条直线 → 站侧面完全安全
 *   横扫 sweep  宽扇形 → 左右没用，只能后撤（而后撤是自动的）
 * 换句话说，「往哪边绕」是玩家要做的决策，「离多远」不是。
 * 把不构成决策的那一半交给系统，是这个设计的全部理由。
 *
 * ── 这一层不碰动画 ──
 * 输出的是一个移动意图向量，交给 character.setIntent()，和玩家自己按
 * 走的是同一条路径。所以 locomotion 混合、根位移、碰撞全部照常工作，
 * 一行都不用改。
 */

/**
 * 理想交战距离**占 Boss 起手距离的比例**。
 *
 * ── 为什么是比例不是绝对值 ──
 * 第一版写死 4.3 米。实测两个人稳定在 **9.5 米**外互相看着 ——
 * 因为 Boss 的起手距离是按它自己的锤长反推的（放大后约 7 米），
 * 它走到 7 米就停下站桩，而 autopilot 想去 4.3，两个各自持有一份
 * 「该站多远」的模块叠加出了一个谁也不动的平衡点。
 *
 * 根子在于**同一个事实存了两份**。现在只有一份：Boss 说了算
 * （`boss.engageRange`），autopilot 按比例贴上去。
 *
 * 0.82 = 站在起手距离**内侧一点**。刻意不是 1.0：
 * 正好卡在边缘的话，Boss 的转向和玩家的环绕会让距离反复穿过阈值，
 * 表现是它起手起到一半又改主意走两步 —— 读起来像犹豫，不像压迫。
 * 站进去一点，交战就是持续的。
 */
const IDEAL_RATIO = 0.82;
/** Boss 没给起手距离时的兜底（米）。 */
const IDEAL_FALLBACK = 4.3;
/** 距离容差。在 IDEAL ± 这个范围内就不推拉了，免得角色一直微微抖动。 */
const DEAD_ZONE = 0.55;

/** 玩家不按左右时的自动环绕速度（占满速的比例）。 */
const DRIFT = 0.34;
/** 自动环绕每隔多久换一次方向（秒）。 */
const DRIFT_FLIP = 3.6;

/**
 * 「太近」的判据：起手期间近于理想距离的这个比例，就坚决后撤。
 *
 * 系统帮玩家「本能地往后缩一下」，而不是让他眼睁睁被贴脸砸。
 * 这不是替玩家躲（躲还是要按闪避），只是不让自动走位把人送进嘴里。
 *
 * 和 IDEAL_RATIO 同理**按比例而不是绝对米数** —— Boss 放大之后
 * 绝对值会全部静默过期，而比例不会。
 */
const DANGER_RATIO = 0.72;

export class Autopilot {
  constructor() {
    this.enabled = false;
    /** 自动环绕的方向：+1 / −1。定时翻转，让走位有变化。 */
    this.drift = 1;
    this._flipTimer = DRIFT_FLIP;
    this._out = new THREE.Vector2();
    /** 上一帧算出来的意图，调试面板读它 */
    this.intent = new THREE.Vector2();
    /** 玩家有没有在手动干预（HUD 上要区分） */
    this.manual = false;
  }

  reset() {
    this.drift = 1;
    this._flipTimer = DRIFT_FLIP;
    this.intent.set(0, 0);
    this.manual = false;
  }

  /**
   * 算出这一帧的移动意图。
   *
   * ── 输出的是**相机相对**的意图，和玩家按键同一个坐标系 ──
   * character.update(dt, follow.moveYaw) 会把它转到世界系。所以这里要
   * 先把「远离/靠近 Boss」这个世界方向投影到相机的前/右轴上。
   *
   * 少了这一步投影，自动前后会变成「往屏幕上方走」，而屏幕上方在锁定
   * 镜头下**恰好是 Boss 的方向**（碰巧对）—— 但玩家一转视角就全错了。
   *
   * @param player   玩家位置
   * @param target   Boss 位置（null = 没有目标，不接管）
   * @param moveYaw  相机的「屏幕前方」朝向（follow.moveYaw）
   * @param input    玩家的原始输入 {x, y}
   * @param dt
   * @param danger   Boss 是否在起手（起手时更倾向拉开距离）
   */
  compute(player, target, moveYaw, input, dt, danger = false, engageRange = 0) {
    this.manual = false;
    if (!this.enabled || !target) {
      this.intent.copy(input);
      return this.intent;
    }

    /* 理想距离**跟着 Boss 走**，不是常量。见 IDEAL_RATIO 的注释 ——
       两个模块各存一份「该站多远」会叠加出一个谁也不动的平衡点。 */
    const ideal = engageRange > 0 ? engageRange * IDEAL_RATIO : IDEAL_FALLBACK;
    this.ideal = ideal;

    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const dist = Math.hypot(dx, dz) || 1e-6;
    // 指向 Boss 的世界向量（单位）
    const toX = dx / dist;
    const toZ = dz / dist;
    // 环绕方向：指向 Boss 的向量转 90°
    const orbX = -toZ;
    const orbZ = toX;

    /* ── 径向分量：维持交战距离 ──
     * 死区内不动，免得角色围着理想距离来回抖。
     * 起手期间死区外的推拉更急（乘 1.6），那是「本能地往后缩」。 */
    let radial = 0;
    const err = dist - ideal;
    if (Math.abs(err) > DEAD_ZONE) {
      radial = THREE.MathUtils.clamp(err / 2.5, -1, 1);
    }
    if (danger && dist < ideal * DANGER_RATIO) {
      // 太近又在起手：无论死区，坚决后撤
      radial = Math.min(radial, -0.75);
    }

    /* ── 切向分量：玩家的左右输入，没输入就自动环绕 ──
     * 玩家一按左右就完全接管切向 —— 那是他的决策，系统不该抢。 */
    let tangent;
    if (Math.abs(input.x) > 0.08) {
      tangent = input.x;
      this.manual = true;
      /* 记住玩家选的方向。松手之后自动环绕接着往同一边走，
         而不是突然反向 —— 反向会让人以为自己按错了。 */
      this.drift = Math.sign(input.x);
      this._flipTimer = DRIFT_FLIP;
    } else {
      this._flipTimer -= dt;
      if (this._flipTimer <= 0) {
        this.drift *= -1;
        this._flipTimer = DRIFT_FLIP;
      }
      tangent = this.drift * DRIFT;
    }

    /* ── 玩家的前后输入仍然有效，但是**叠加**不是覆盖 ──
     * 按 W 会在自动距离维持之上再往前压一点。完全禁掉前后会让想贴脸
     * 打输出的玩家没法贴 —— 而那是这个游戏「主打爽」的一部分。 */
    if (Math.abs(input.y) > 0.08) {
      radial += input.y * 0.85;
      this.manual = true;
    }
    radial = THREE.MathUtils.clamp(radial, -1, 1);

    /* 合成世界向量：径向是「远离 Boss」为正（所以取负号朝向它），
       切向按环绕方向。 */
    const wx = -toX * radial + orbX * tangent;
    const wz = -toZ * radial + orbZ * tangent;

    /* ── 转回相机相对 ──
     * character.update 会用 moveYaw 把意图转到世界系，所以这里要做逆变换。
     * moveYaw 的惯例：意图 (0,1) = 屏幕前方 = 世界的
     * (sin moveYaw, cos moveYaw)。逆变换就是按 −moveYaw 旋转。 */
    const s = Math.sin(moveYaw);
    const c = Math.cos(moveYaw);
    const ix = wx * c - wz * s;
    const iy = wx * s + wz * c;

    this.intent.set(ix, iy);
    if (this.intent.lengthSq() > 1) this.intent.normalize();
    return this.intent;
  }

  /** 调试面板用的一行摘要。 */
  get label() {
    if (!this.enabled) return "手动";
    return `自动走位 ${this.manual ? "（玩家介入）" : `环绕${this.drift > 0 ? "→" : "←"}`}`;
  }
}
