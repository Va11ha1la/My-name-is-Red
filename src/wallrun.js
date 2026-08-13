import * as THREE from "three";

/**
 * 墙跑。
 *
 * ── 为什么动作不是「墙跑的动捕」而是普通冲刺 ──
 * 这条管线在烘制时会**逐帧把最低骨骼压到 y=0**（落地锁定），那是让所有动作
 * 不穿地的根本手段。但墙跑时脚在**侧面**不在下面，压下去人就躺到地板上了 ——
 * 真拍一段墙跑素材，烘出来必然是废的。
 *
 * 所以反过来做：动作按普通冲刺烘（脚在地上，落地锁定成立），运行时把角色
 * **滚转到「墙空间」** —— 脚朝墙、头朝外、前方沿墙面。在墙的坐标系里，
 * 墙跑本来就是一次普通的跑，这不是取巧，是选对了参考系。
 *
 * ── 三件必须由这里接管的事 ──
 * 1. 位置：每帧把角色吸附在墙面外侧固定距离上，并沿切线推进。
 * 2. 碰撞：墙跑期间**必须跳过 stage.resolve** —— 它的职责就是把角色推离碰撞体，
 *    不关掉的话角色会被自己贴着的墙弹开。
 * 3. 姿态：绕角色自身前向滚转约 78°，脚才朝墙。
 *
 * ── 落地 ──
 * 结束后立刻接前滚翻（和二段跳落地同一条规矩：冲量太大站不住只能卸掉），
 * 同时在 0.22 秒内把腾空高度降到 0。没有重力，这段"掉下来"是算术做的。
 */

const UP = new THREE.Vector3(0, 1, 0);

/**
 * 碰撞体的**表面几何**：最近表面点的外法线、到表面的距离、沿面的可走范围。
 *
 * ── 这里的旋转约定必须和 stage.js 的 resolve() 完全一致 ──
 * resolve 把世界增量转进局部用 cos(−yaw)/sin(−yaw)，把局部推出量转回世界用
 * (px·cos yaw − pz·sin yaw, px·sin yaw + pz·cos yaw)。抄错一个符号，墙跑会
 * 贴到墙的**里面**去，而且只在 yaw≠0 的那几面墙上出错 —— 是最难查的那种。
 * 所以 verify-wallrun.mjs 会验：p − n·dist 必须精确落在碰撞体边界上。
 *
 * @returns { nx, nz, dist, span, kind } dist>0 表示在体外；span 是该面沿切线的半长
 *          （圆柱返回 Infinity —— 绕着柱子跑没有尽头）
 */
export function colliderSurface(c, x, z) {
  if (c.kind === "cylinder") {
    const dx = x - c.x;
    const dz = z - c.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) return { nx: 1, nz: 0, dist: -c.r, span: Infinity, kind: "cylinder" };
    return { nx: dx / d, nz: dz / d, dist: d - c.r, span: Infinity, kind: "cylinder" };
  }

  const cos = Math.cos(-c.yaw);
  const sin = Math.sin(-c.yaw);
  const dx = x - c.x;
  const dz = z - c.z;
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;

  // 到两组面的**有符号**外侧距离；取大的那个 = 最近的面（体内两个都是负数，
  // 取大的等于取穿透最浅的轴，和 resolve 选轴的结果一致）
  const ox = Math.abs(lx) - c.hx;
  const oz = Math.abs(lz) - c.hz;
  let nlx = 0;
  let nlz = 0;
  let dist;
  let span;
  if (ox >= oz) {
    nlx = Math.sign(lx) || 1;
    dist = ox;
    span = c.hz;          // 法线在局部 X → 沿局部 Z 走
  } else {
    nlz = Math.sign(lz) || 1;
    dist = oz;
    span = c.hx;
  }
  const bx = Math.cos(c.yaw);
  const bz = Math.sin(c.yaw);
  return {
    nx: nlx * bx - nlz * bz,
    nz: nlx * bz + nlz * bx,
    dist,
    span,
    kind: "box",
  };
}

/**
 * 找一面能跑的墙。
 *
 * @param facing 角色正前方（世界系单位向量），用来决定沿墙往哪个方向跑，
 *               以及排除「正对着墙冲」的情况 —— 正撞上去不是墙跑是撞墙。
 */
export function findWall(colliders, position, facing, { reach = 1.25, maxFaceAngle = 0.82 } = {}) {
  let best = null;
  for (const c of colliders ?? []) {
    const s = colliderSurface(c, position.x, position.z);
    if (s.dist > reach) continue;
    // 法线和前进方向的夹角：|cos| 太大说明在正面撞墙，不给墙跑
    const facingDotNormal = facing.x * s.nx + facing.z * s.nz;
    if (Math.abs(facingDotNormal) > maxFaceAngle) continue;
    if (!best || s.dist < best.surface.dist) best = { collider: c, surface: s };
  }
  if (!best) return null;

  const { surface } = best;
  const normal = new THREE.Vector3(surface.nx, 0, surface.nz);
  // 切线两个方向都合法，取和当前朝向同向的那个
  const tangent = new THREE.Vector3().crossVectors(UP, normal).normalize();
  if (tangent.x * facing.x + tangent.z * facing.z < 0) tangent.negate();
  return { collider: best.collider, normal, tangent, surface };
}

const RUN_TIME = 1.15;        // 最长贴墙时间（秒）。再长会从"帅"变成"挂在墙上"
const RUN_SPEED = 8.2;        // 沿墙速度（m/s），比地面疾跑（5.4）明显快
const STANDOFF = 0.28;        // 脚底到墙面的距离（米）
const RISE = 1.35;            // 贴墙时抬升到的高度（米）
const RISE_TIME = 0.22;
const DROP_TIME = 0.22;       // 脱离后降回地面的时间
const ROLL_ANGLE = 1.36;      // 滚转 ≈78°，脚朝墙

export class WallRunner {
  constructor() {
    this.phase = "idle";      // 'idle' | 'run' | 'drop'
    this.time = 0;
    this.normal = new THREE.Vector3();
    this.tangent = new THREE.Vector3();
    this.collider = null;
    this.side = 1;            // +1 = 墙在角色左侧，−1 = 右侧（见 start 里的推导说明）
    this.lift = 0;
    this.baseLift = 0;
    this._v = new THREE.Vector3();
  }

  get active() {
    return this.phase !== "idle";
  }

  /** 贴墙阶段（会接管位移）。drop 阶段只管高度，位移交给翻滚的曲线 */
  get gluing() {
    return this.phase === "run";
  }

  /**
   * 起跑。找不到墙返回 null；成功返回描述给调用方打日志。
   * facing 用角色当前朝向（不是速度）—— 站着靠墙也该能起跳上墙。
   */
  start(character, colliders) {
    const facing = this._v.set(Math.sin(character.yaw), 0, Math.cos(character.yaw));
    const wall = findWall(colliders, character.position, facing);
    if (!wall) return null;

    this.phase = "run";
    this.time = 0;
    this.collider = wall.collider;
    this.normal.copy(wall.normal);
    this.tangent.copy(wall.tangent);
    /* 墙在左边还是右边，决定滚转的正负。
     *
     * ── 这里的左右**很容易搞反**，我第一版就反了 ──
     * 右手系里 right = forward × up，朝向 +Z 时 right 是 **−X**（不是 +X）。
     * character.js 里 applyRootMotion 用的 lateral 方向正是 (−cos yaw, 0, sin yaw)，
     * 那才是"右"；(cos yaw, 0, −sin yaw) 是**左**。
     * 第一版把后者当成右，同时滚转符号也反了一次，两个错刚好互相抵消 ——
     * 跑起来是对的，但注释在骗人，谁哪天只修对一个就会炸。
     *
     * 现在写清楚：normal 由墙指向角色，−normal 是"朝墙"；它和**左向**同号
     * 就说明墙在左边，此时取 side = +1，对应正的滚转。
     * 「正滚转 ⇒ 脚朝墙」不是推导出来的，是 verify-wallrun.mjs 用
     * R_y(yaw+offset)·R_x(roll)·(0,−1,0) 算出来并且左右两侧都验过的（各 1.000）。 */
    const leftX = Math.cos(character.yaw);
    const leftZ = -Math.sin(character.yaw);
    this.side = -(this.normal.x * leftX + this.normal.z * leftZ) >= 0 ? 1 : -1;
    this.baseLift = character.airLift;
    this.lift = this.baseLift;
    // 立刻对齐：朝向切线，吸附到墙面外侧
    character.yaw = Math.atan2(this.tangent.x, this.tangent.z);
    this.#stick(character);
    return {
      kind: wall.surface.kind,
      side: this.side > 0 ? "左" : "右",
      dist: wall.surface.dist,
    };
  }

  /** 把角色贴到墙面外侧 STANDOFF 处（保持切线方向上的位置不变） */
  #stick(character) {
    const s = colliderSurface(this.collider, character.position.x, character.position.z);
    const push = STANDOFF - s.dist;
    character.position.x += s.nx * push;
    character.position.z += s.nz * push;
    // 法线要跟着更新：绕圆柱跑时它每帧都在变
    this.normal.set(s.nx, 0, s.nz);
    const tangent = this._v.copy(this.tangent);
    this.tangent.crossVectors(UP, this.normal).normalize();
    if (this.tangent.dot(tangent) < 0) this.tangent.negate();
    return s;
  }

  /**
   * 推进。返回：
   *   'run'  贴墙中（调用方要跳过 resolve 和地面吸附）
   *   'exit' 这一帧脱离墙面 —— 调用方接前滚翻
   *   'drop' 下落中（翻滚已经在播，这里只压高度）
   *   'idle' 已结束
   */
  update(dt, character) {
    if (this.phase === "idle") return "idle";

    if (this.phase === "drop") {
      this.time += dt;
      const t = Math.min(1, this.time / DROP_TIME);
      this.lift = this.baseLift * (1 - t);
      character.setRootLift(this.lift / character.modelScale);
      character.setRoll(ROLL_ANGLE * this.side * (1 - t));
      if (t >= 1) {
        this.phase = "idle";
        character.setRoll(0);
        character.setRootLift(0);
        return "idle";
      }
      return "drop";
    }

    this.time += dt;
    // 沿切线推进，再重新吸附（圆柱上这一步就变成了绕柱子的圆弧）
    character.position.x += this.tangent.x * RUN_SPEED * dt;
    character.position.z += this.tangent.z * RUN_SPEED * dt;
    const s = this.#stick(character);
    character.yaw = Math.atan2(this.tangent.x, this.tangent.z);

    // 抬升 + 滚转
    const rise = Math.min(1, this.time / RISE_TIME);
    this.lift = this.baseLift + (RISE - this.baseLift) * rise;
    character.setRootLift(this.lift / character.modelScale);
    character.setRoll(ROLL_ANGLE * this.side * rise);

    /* 结束条件。跑完面的尽头也算 —— 盒子墙有限长，跑过头会挂在空气里。
     * 圆柱的 span 是 Infinity，所以只会因为超时结束。 */
    const overrun = Number.isFinite(s.span) && this.#pastEnd(character, s);
    if (this.time >= RUN_TIME || overrun) return this.#leave(character);
    return "run";
  }

  /** 判断是否跑过了这一面的尽头（把位置转进碰撞体局部，比切线方向的半长） */
  #pastEnd(character, s) {
    const c = this.collider;
    const cos = Math.cos(-c.yaw);
    const sin = Math.sin(-c.yaw);
    const dx = character.position.x - c.x;
    const dz = character.position.z - c.z;
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    // 法线在局部 X 上时沿局部 Z 走，反之亦然
    const along = Math.abs(s.span - c.hz) < 1e-9 ? lz : lx;
    return Math.abs(along) > s.span;
  }

  /** 脱离墙面：朝向拐离墙 26°，进入 drop，调用方接翻滚 */
  #leave(character) {
    const away = 0.45 * this.side;   // 约 26°，往离墙的一侧拐
    character.yaw = Math.atan2(this.tangent.x, this.tangent.z) - away;
    this.baseLift = this.lift;
    this.phase = "drop";
    this.time = 0;
    return "exit";
  }

  /** 中途蹬墙跃出（玩家在墙上再按跳跃）。和自然脱离走同一条出口 */
  kickOff(character) {
    if (this.phase !== "run") return false;
    this.#leave(character);
    return true;
  }

  cancel(character) {
    if (this.phase === "idle") return;
    this.phase = "idle";
    this.time = 0;
    character?.setRoll(0);
  }
}
