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

/* ── 远距交战，而不是贴着起手圈绕 ──
 *
 * 参考视频里常态构图始终留着一整段「Boss 可以跨过去」的纵深：玩家在前景
 * 持续跑射，Boss 在中远景蓄势；真正贴脸只发生在突进和命中演出里。
 * 旧值 0.82 把玩家钉在 Boss 的普通起手距离**里面**（约 5~6m），所以：
 *   · 画面只有两个人绕一个小圆；
 *   · Boss 没有可冲的距离；
 *   · 镜头也只能一直拍同一种中近景。
 *
 * 2.6 倍会把常态距离放到约 15~19m，正好落在程序化冲锋的 17m 上限内。
 * clamp 防止某个武器尺寸异常时把理想距离一起带飞。 */
const IDEAL_RATIO = 2.6;
const IDEAL_MIN = 15;
const IDEAL_MAX = 19;
/** Boss 没给起手距离时的兜底（米）。 */
const IDEAL_FALLBACK = 16;
/** 远距跑位不需要在几十厘米内反复纠正，给 1.4m 的呼吸区。 */
const DEAD_ZONE = 1.4;

/* ── 零输入也保持疾跑，但不替玩家掉头 ──
 *
 * 实测在 R48 开阔场上，战斗覆盖范围是 **5.5 × 18.2m** —— 一条直线，
 * 不是一个圆。原因是速度比：
 *   Boss 追击 2.65 m/s，玩家环绕 0.55×1.9 = 1.04 m/s
 *   玩家慢 2.5 倍 ⇒ 根本绕不动，只能被推着直线后退
 *
 * 参考视频（游戏参考/1.mp4）里两人是**同速横向拉扯**的，那个左右
 * 拉开又贴近的节奏正是"帅"的来源。所以环绕速度必须够得上 Boss 的追击。
 * 1.0 会落进 locomotion 的疾跑档（>1.9m/s 起混 run），角色是跑着绕的，
 * 而不是慢悠悠踱步 —— 这也和视频里的姿态一致。 */
const DRIFT = 1.0;
/* 不再定时自动换向。
 * 左右方向由玩家决定；松手后沿玩家最后选择的方向继续跑，满足“不用一直按”，
 * 但系统不能自己每隔几秒掉头。那种掉头既违背控制权，也会把镜头来回甩。 */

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
    /** 自动环绕方向：+1 / −1。只由玩家最近一次左右输入改变。 */
    this.drift = 1;
    this._out = new THREE.Vector2();
    /** 上一帧算出来的意图，调试面板读它 */
    this.intent = new THREE.Vector2();
    /** 玩家有没有在手动干预（HUD 上要区分） */
    this.manual = false;
    /* 冲锋一旦起手，就把「玩家→Boss」这一条轴锁到挥出结束。
       Boss 穿过玩家时实时连线会瞬间翻转 180°；继续拿它算切向，角色就会
       从横跑突然拐成朝镜头跑。镜头也锁同一条轴，二者才是同一个镜头语言。 */
    this._chargeAxis = new THREE.Vector2(0, 1);
    this._chargeActive = false;
  }

  reset() {
    this.drift = 1;
    this.intent.set(0, 0);
    this.manual = false;
    this._chargeAxis.set(0, 1);
    this._chargeActive = false;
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
  compute(player, target, moveYaw, input, dt, danger = false, engageRange = 0, combat = null) {
    this.manual = false;
    if (!this.enabled || !target) {
      this.intent.copy(input);
      return this.intent;
    }

    /* 理想距离**跟着 Boss 走**，不是常量。见 IDEAL_RATIO 的注释 ——
       两个模块各存一份「该站多远」会叠加出一个谁也不动的平衡点。 */
    const ideal = engageRange > 0
      ? THREE.MathUtils.clamp(engageRange * IDEAL_RATIO, IDEAL_MIN, IDEAL_MAX)
      : IDEAL_FALLBACK;
    this.ideal = ideal;

    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const dist = Math.hypot(dx, dz) || 1e-6;
    // 指向 Boss 的世界向量（单位）
    const toX = dx / dist;
    const toZ = dz / dist;
    const chargePhase = combat?.bossMove === "charge"
      && (combat?.bossState === "windup" || combat?.bossState === "strike");
    if (chargePhase && !this._chargeActive) {
      this._chargeAxis.set(toX, toZ);
      this._chargeActive = true;
    } else if (!chargePhase) {
      this._chargeActive = false;
    }
    /* 环绕方向：普通阶段跟实时连线；冲锋阶段跟起手时锁定的攻击轴。
       这样玩家始终横切冲锋线，不会在 Boss 穿身后突然掉头。 */
    const tangentX = this._chargeActive ? this._chargeAxis.x : toX;
    const tangentZ = this._chargeActive ? this._chargeAxis.y : toZ;
    const orbX = -tangentZ;
    const orbZ = tangentX;

    /* ── 径向分量：维持交战距离 ──
     * 死区内不动，免得角色围着理想距离来回抖。
     * 起手期间死区外的推拉更急（乘 1.6），那是「本能地往后缩」。 */
    let radial = 0;
    const err = dist - ideal;
    if (Math.abs(err) > DEAD_ZONE) {
      radial = THREE.MathUtils.clamp(err / 2.5, -1, 1);
    }
    if (danger && dist < ideal * DANGER_RATIO) {
      /* 太近又在起手：无论死区，坚决后撤。
         radial 负 = 后退（正是「太近」的自然读数），所以取更负的那个。 */
      radial = Math.min(radial, -0.75);
    }
    /* 冲锋段只允许横切攻击线。此时自动后撤不仅会把角色拧向镜头纵深，
       也会替玩家把直线扑击躲掉；距离维持等收招后再接管。 */
    if (this._chargeActive) radial = 0;

    /* ── 切向分量：玩家的左右输入，没输入就自动环绕 ──
     * 玩家一按左右就完全接管切向 —— 那是他的决策，系统不该抢。 */
    let tangent;
    if (Math.abs(input.x) > 0.08) {
      tangent = input.x;
      this.manual = true;
      /* 记住玩家选的方向。松手之后自动环绕接着往同一边走，
         而不是突然反向 —— 反向会让人以为自己按错了。 */
      this.drift = Math.sign(input.x);
    } else {
      /* 松手后延续玩家最后一次选择，不替玩家擅自反向。 */
      tangent = this.drift * DRIFT;
    }

    /* ── 玩家的前后输入仍然有效，但是**叠加**不是覆盖 ──
     * 按 W 会在自动距离维持之上再往前压一点。完全禁掉前后会让想贴脸
     * 打输出的玩家没法贴 —— 而那是这个游戏「主打爽」的一部分。
     *
     * input.y 正 = 屏幕前方 = 锁定镜头下的 Boss 方向 = 靠近，
     * 和 radial 的正号（太远该靠近）同向，所以直接加。 */
    if (Math.abs(input.y) > 0.08) {
      radial += input.y * 0.85;
      this.manual = true;
    }
    radial = THREE.MathUtils.clamp(radial, -1, 1);

    /* ── 合成世界向量 ──
     *
     * radial 的语义是**「差多远」**：正 = 太远（该靠近），负 = 太近（该后退）。
     * 所以「太远」时要朝 `to`（指向 Boss）走，直接乘正号。
     *
     * ⚠️ 第一版写的是 `-toX * radial`，符号反了。实测结果是玩家一路
     * **倒退着走**（z 从 2.6 退到 4.8），而 Boss 在追 —— 两人距离从
     * 10 米慢慢收到 8.9，全靠 Boss 走得比玩家退得快，永远到不了理想距离。
     * 手算复核：dist=10、ideal=5.76 ⇒ radial=+1，而 `-to` 指向背离方向。
     *
     * 这类符号错误在画面上**不像 bug**（角色确实在动、镜头确实锁着），
     * 只有把数字打出来逐帧看才会暴露。 */
    const wx = toX * radial + orbX * tangent;
    const wz = toZ * radial + orbZ * tangent;

    /* ── 转回相机相对 ──
     * character.update 会用 moveYaw 把意图转到世界系，所以这里要做逆变换。
     * moveYaw 的惯例：意图 (0,1) = 屏幕前方 = 世界的
     * (sin moveYaw, cos moveYaw)。逆变换就是按 −moveYaw 旋转。 */
    const s = Math.sin(moveYaw);
    const c = Math.cos(moveYaw);
    /* character.update 的右轴是 (-cos, sin)，所以逆变换的 x 必须是
       dot(world, right) = -wx*cos + wz*sin。
       旧式少了这个负号：按 A 得到的世界方向经过这里翻成 D，正是
       “按左反而往右”的根因。 */
    const ix = -wx * c + wz * s;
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
