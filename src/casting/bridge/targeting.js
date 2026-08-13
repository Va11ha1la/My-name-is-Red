import * as THREE from "three";

/**
 * 技能的瞄准 / 画线输入状态机。
 *
 * ── 为什么不直接用上游的 InputManager ──
 * 上游那两个 InputManager 都假设自己独占画布：一个把左键当「确认施法」，
 * 另一个把左键当「画路径」。而当前游戏的左键**已经是拖镜头**，还有触屏摇杆、
 * 一整套键盘招式和 Alt 调试层。原样搬过来两边会抢同一个 pointerdown，
 * 结果是转个视角就放技能。
 *
 * 所以这一层只做一件事：**仲裁**。没武装技能时它完全不碰事件，镜头行为
 * 和以前一模一样；武装之后才接管左键，并且只接管左键。
 *
 *   idle       未武装 —— 左键拖镜头（原有行为，一点不改）
 *   aim-line   线/区域瞄准 —— 鼠标移动扫方向，左键确认，右键/Esc 取消
 *   draw-path  轨迹绘制 —— 左键按住拖出曲线，抬起即施法；右键仍可转镜头
 *
 * ── 右键始终留给镜头 ──
 * 画路径的时候玩家经常需要转视角看清楚往哪画。上游是右键 orbit，这里保持
 * 一致：右键任何时候都不被技能吃掉。
 *
 * ── 必须放掉 pointer capture ──
 * 取消、中断、切形态时如果不释放，画布会一直吃着指针，镜头彻底转不动，
 * 而且这个症状看起来像「游戏卡死」，很难倒推。
 */

export const TargetMode = Object.freeze({
  IDLE: "idle",
  AIM_LINE: "aim-line",
  DRAW_PATH: "draw-path",
});

const LEFT_BUTTON = 0;

export class CastingTargeting {
  /**
   * @param element  渲染画布
   * @param casting  ImportedCasting
   * @param hooks    { onLineCast, onPathCast, onCancel, onArm }
   */
  constructor(element, casting, hooks = {}) {
    this.element = element;
    this.casting = casting;
    this.hooks = hooks;

    this.mode = TargetMode.IDLE;
    /** 当前武装的技能 id，未武装为 null */
    this.armed = null;
    /** 归一化设备坐标，给射线用 */
    this.pointer = new THREE.Vector2();
    this._drawing = false;
    this._capturedId = null;

    this._bind();
  }

  get isArmed() {
    return this.mode !== TargetMode.IDLE;
  }

  /** 镜头拖拽是否应该被让开。InputController 每帧问它。 */
  get blocksCameraDrag() {
    return this.mode !== TargetMode.IDLE;
  }

  _bind() {
    // capture 阶段监听：必须**赶在** InputController 的 pointerdown 之前，
    // 否则镜头已经开始拖了，再 stopPropagation 也来不及。
    this.element.addEventListener("pointerdown", this._onDown, { capture: true });
    this.element.addEventListener("pointermove", this._onMove, { capture: true });
    window.addEventListener("pointerup", this._onUp, { capture: true });
    window.addEventListener("pointercancel", this._onUp, { capture: true });
    window.addEventListener("keydown", this._onKey);
    // 武装期间右键菜单会挡住「右键取消」，只在武装时拦
    this.element.addEventListener("contextmenu", this._onContextMenu);
  }

  _updatePointer(event) {
    const rect = this.element.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
  }

  _onDown = (event) => {
    if (this.mode === TargetMode.IDLE) return;          // 不武装就不碰
    if (event.pointerType === "touch") return;          // 触屏走摇杆那套
    if (event.button !== LEFT_BUTTON) {
      // 右键 = 取消武装，并且**让镜头继续可用**
      if (event.button === 2) this.cancel("rightclick");
      return;
    }

    this._updatePointer(event);
    // 拦住，别让 InputController 开始拖镜头
    event.stopPropagation();
    event.preventDefault();

    if (this.mode === TargetMode.AIM_LINE) {
      this._confirmLine();
      return;
    }

    // 画路径：按下即开始
    this._drawing = true;
    this._capturedId = event.pointerId;
    this.element.setPointerCapture?.(event.pointerId);
    this.casting.path.begin(this.pointer);
  };

  _onMove = (event) => {
    if (this.mode === TargetMode.IDLE) return;
    if (event.pointerType === "touch") return;
    this._updatePointer(event);

    if (this.mode === TargetMode.AIM_LINE) {
      // 瞄准时鼠标移动只更新指示器，不该同时拖镜头
      this.casting.aim.point(this.pointer);
      event.stopPropagation();
      return;
    }

    if (this._drawing) {
      this.casting.path.move(this.pointer);
      event.stopPropagation();
    }
  };

  _onUp = (event) => {
    if (!this._drawing || event.pointerId !== this._capturedId) return;
    this._drawing = false;
    this._releaseCapture();
    this._updatePointer(event);
    // PathDrawer.end() 会在路径够长时 emit('cast')，我们在 armPath 里挂了监听
    this.casting.path.end();
    event.stopPropagation();
  };

  _onKey = (event) => {
    if (event.code === "Escape" && this.isArmed) this.cancel("escape");
  };

  _onContextMenu = (event) => {
    if (this.isArmed) event.preventDefault();
  };

  _releaseCapture() {
    if (this._capturedId === null) return;
    try {
      this.element.releasePointerCapture?.(this._capturedId);
    } catch {
      // 指针已经抬起 / 元素已经卸载：capture 本来就没了，忽略
    }
    this._capturedId = null;
  }

  /* ------------------------------------------------------------------ */

  /** 武装一个线/区域技能。origin 每帧由 update() 喂给指示器。 */
  armLine(elementId) {
    this.cancel("rearm");
    this.mode = TargetMode.AIM_LINE;
    this.armed = elementId;
    this.casting.armLinear(elementId);
    this.hooks.onArm?.(elementId, TargetMode.AIM_LINE);
  }

  /** 武装一个轨迹技能，等玩家画线。 */
  armPath(elementId) {
    this.cancel("rearm");
    this.mode = TargetMode.DRAW_PATH;
    this.armed = elementId;
    this.casting.selectAvatar(elementId);

    // PathDrawer 是 EventEmitter：一次性挂载，画完就摘掉
    this._offCast?.();
    this._offCast = this.casting.path.on("cast", (curve, points, count) => {
      const id = this.armed;
      this._finish();
      this.hooks.onPathCast?.(curve, points, count, id);
    });
    this.hooks.onArm?.(elementId, TargetMode.DRAW_PATH);
  }

  _confirmLine() {
    const id = this.armed;
    // AimController.confirm() 在瞄得太近时会 emit('reject') 并返回 false，
    // 那种情况保持武装，让玩家重新瞄 —— 直接取消会让人以为技能白放了
    const before = this.casting.aim.isArmed;
    let fired = null;
    const off = this.casting.aim.on("cast", (origin, direction, distance) => {
      fired = { origin: origin.clone(), direction: direction.clone(), distance };
    });
    const ok = this.casting.aim.confirm();
    off();

    if (!ok || !fired) {
      this.hooks.onReject?.(id, before);
      return;
    }
    this._finish();
    this.hooks.onLineCast?.(fired.origin, fired.direction, fired.distance, id);
  }

  /** 施法成功后回到 idle，但不走 cancel 的「取消」语义 */
  _finish() {
    this.mode = TargetMode.IDLE;
    this.armed = null;
    this._drawing = false;
    this._releaseCapture();
    this._offCast?.();
    this._offCast = null;
  }

  /**
   * 取消武装。受击、变形、换房、按 Esc、右键都走这里。
   * @param reason 只用于日志，行为一致
   */
  cancel(reason = "manual") {
    if (this.mode === TargetMode.IDLE) return false;
    const was = this.armed;
    this.mode = TargetMode.IDLE;
    this.armed = null;
    this._drawing = false;
    this._releaseCapture();
    this._offCast?.();
    this._offCast = null;
    this.casting.cancelAim();
    this.hooks.onCancel?.(was, reason);
    return true;
  }

  /**
   * 每帧：把角色脚下的位置喂给瞄准指示器。
   * @param dt 用**真实** dt —— 指示器该在顿帧时继续动，它是 UI 不是特效
   */
  update(dt, originPosition) {
    if (this.mode === TargetMode.AIM_LINE) {
      this.casting.aim.setOrigin(originPosition);
      this.casting.aim.point(this.pointer);
    }
    this.casting.aim.update(dt);
  }

  /** 瞄准方向（弧度，绕 +Y）—— 施法时角色要转过去面对它 */
  get facing() {
    return this.casting.aim.facing;
  }

  dispose() {
    this.cancel("dispose");
    this.element.removeEventListener("pointerdown", this._onDown, { capture: true });
    this.element.removeEventListener("pointermove", this._onMove, { capture: true });
    window.removeEventListener("pointerup", this._onUp, { capture: true });
    window.removeEventListener("pointercancel", this._onUp, { capture: true });
    window.removeEventListener("keydown", this._onKey);
    this.element.removeEventListener("contextmenu", this._onContextMenu);
  }
}
