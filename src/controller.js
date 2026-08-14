import * as THREE from "three";
import { PERFORMANCE_KEY_DEFS } from "./performance-commands.js";

/**
 * 输入层。键盘 + 鼠标拖拽 + 触屏摇杆，统一成三样东西：
 *   move (Vector2, 相机相对)、run (bool)、lookDelta (每帧消费一次)
 *
 * 一次性按键走 consume()，避免长按被当成连续触发。
 */

const KEY_FORWARD = ["KeyW", "ArrowUp"];
const KEY_BACK = ["KeyS", "ArrowDown"];
const KEY_LEFT = ["KeyA", "ArrowLeft"];
const KEY_RIGHT = ["KeyD", "ArrowRight"];

/* 正式演奏只收字母键：WASD 永远移动，H 永远开关指令谱，0–9 完全退出技能输入。
 * pad 编号仍沿用原 MikuTap 的字母映射，所以每个保留字母的反馈音不变。 */
const PERFORMANCE_KEYS = new Map(
  PERFORMANCE_KEY_DEFS.map(({ code, label, pad }) => [code, { label, pad }]),
);

export class InputController {
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.pressed = new Set();
    this.move = new THREE.Vector2();
    this.run = false;
    this.lookDelta = { x: 0, y: 0 };

    this.joystick = { active: false, x: 0, y: 0, id: null };
    this.drag = { active: false, id: null, lastX: 0, lastY: 0 };
    this.performanceMode = false;
    this.performanceInputs = [];
    /* 右键 = 开火。左键拖拽负责转视角，
     * 而键盘在加空中招式、法术、导入技能、武器库时清点过四次，
     * 字母键只剩 WASD。开火本来就是鼠标操作，不该硬挤一个偏键。 */
    this.firing = false;

    this.#bindKeyboard();
    this.#bindPointer();
    this.#bindJoystick();
  }

  #bindKeyboard() {
    window.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
      const performanceKey = PERFORMANCE_KEYS.get(e.code);
      /* Alt/Ctrl/Meta 留给调试与浏览器。 */
      const modified = e.altKey || e.ctrlKey || e.metaKey;
      /* 调试切关必须在 keydown 当场固化，不能等主循环再检查 Alt 是否仍按着。
       * 用户松键很快时，浏览器可能在下一帧前先送达 Alt keyup；旧实现因此既
       * 丢掉切关，又把残留的 Comma 当成朱雀符。独立哨兵让两件事彻底分流。 */
      if (e.altKey && (e.code === "Comma" || e.code === "Period")) {
        this.pressed.add(e.code === "Comma" ? "DebugNextLevel" : "DebugPrevLevel");
        this.pressed.delete(e.code);
        this.keys.delete(e.code);
        e.preventDefault();
        return;
      }
      if (this.performanceMode && performanceKey && !modified) {
        this.performanceInputs.push({
          index: performanceKey.pad,
          label: performanceKey.label,
          code: e.code,
          time: performance.now(),
        });
        /* 演奏键全部从旧快捷键管线拿走，避免一个字母既发声又触发旧动作。 */
        this.pressed.delete(e.code);
        this.keys.delete(e.code);
        e.preventDefault();
      }
      // Slash 也要拦：Firefox 会用 / 打开快速查找，按键直接被浏览器吃掉
      if (["Space", "Slash", "Tab", "F7", "F8", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
        e.preventDefault();
      }
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.performanceInputs.length = 0;
    });
  }

  #bindPointer() {
    const el = this.element;
    // 右键菜单必须拦掉，否则一按开火就弹出系统菜单
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // 中键默认会触发浏览器自动滚屏。游戏里它是锁敌切换，必须拦住默认行为。
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return; // 触屏交给摇杆和滑动分支
      if (e.button === 2) {
        this.firing = true;
        e.preventDefault();
        return;   // 右键不参与拖拽转视角
      }
      if (e.button === 1) {
        this.pressed.add("MouseMiddle");
        e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      this.drag.active = true;
      this.drag.id = e.pointerId;
      this.drag.lastX = e.clientX;
      this.drag.lastY = e.clientY;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      if (!this.drag.active || e.pointerId !== this.drag.id) return;

      /* 只有按住左键拖拽才转镜头。movementX/Y 是浏览器给的相邻事件增量；
       * 极少数环境不提供时退回 client 坐标差。切回窗口时偶尔会出现一个
       * 很大的 movementX，夹掉它，避免镜头瞬间甩一整圈。 */
      let dx = Number.isFinite(e.movementX) ? e.movementX : 0;
      let dy = Number.isFinite(e.movementY) ? e.movementY : 0;
      if (dx === 0) dx = e.clientX - this.drag.lastX;
      if (dy === 0) dy = e.clientY - this.drag.lastY;
      this.drag.lastX = e.clientX;
      this.drag.lastY = e.clientY;
      if (Math.abs(dx) <= 120 && Math.abs(dy) <= 120) {
        this.lookDelta.x += dx;
        this.lookDelta.y += dy;
      }
    });
    const end = (e) => {
      if (e.button === 2) this.firing = false;
      if (e.pointerId !== this.drag.id) return;
      this.drag.active = false;
      this.drag.id = null;
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    // 松开时指针可能已经移出画布，那样 pointerup 不会到 el 上 —— 会卡在一直开火
    window.addEventListener("pointerup", (e) => {
      if (e.button === 2) this.firing = false;
    });
    window.addEventListener("blur", () => {
      this.firing = false;
      this.drag.active = false;
      this.drag.id = null;
    });

    // 触屏：摇杆之外的区域滑动 = 转视角
    el.addEventListener("touchmove", (e) => {
      const t = e.touches[0];
      if (!t) return;
      if (this._lastTouch) {
        this.lookDelta.x += t.clientX - this._lastTouch.x;
        this.lookDelta.y += t.clientY - this._lastTouch.y;
      }
      this._lastTouch = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    el.addEventListener("touchend", () => { this._lastTouch = null; }, { passive: true });
  }

  #bindJoystick() {
    const pad = document.getElementById("move-pad");
    if (!pad) return;
    const knob = pad.querySelector("i");
    const radius = 42;

    const set = (e) => {
      const rect = pad.getBoundingClientRect();
      let dx = e.clientX - (rect.left + rect.width / 2);
      let dy = e.clientY - (rect.top + rect.height / 2);
      const len = Math.hypot(dx, dy);
      if (len > radius) { dx = (dx / len) * radius; dy = (dy / len) * radius; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.joystick.x = dx / radius;
      this.joystick.y = -dy / radius;
    };

    pad.addEventListener("pointerdown", (e) => {
      this.joystick.active = true;
      this.joystick.id = e.pointerId;
      pad.setPointerCapture(e.pointerId);
      set(e);
      e.stopPropagation();
    });
    pad.addEventListener("pointermove", (e) => {
      if (!this.joystick.active || e.pointerId !== this.joystick.id) return;
      set(e);
      e.stopPropagation();
    });
    const release = (e) => {
      if (e.pointerId !== this.joystick.id) return;
      this.joystick.active = false;
      this.joystick.id = null;
      this.joystick.x = 0;
      this.joystick.y = 0;
      knob.style.transform = "";
    };
    pad.addEventListener("pointerup", release);
    pad.addEventListener("pointercancel", release);
  }

  isDown(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  setPerformanceMode(enabled) {
    const next = Boolean(enabled);
    if (next === this.performanceMode) return;
    this.performanceMode = next;
    for (const code of PERFORMANCE_KEYS.keys()) {
      this.keys.delete(code);
      this.pressed.delete(code);
    }
    if (!next) this.performanceInputs.length = 0;
  }

  isPerformanceKey(code) {
    return PERFORMANCE_KEYS.has(code);
  }

  consumePerformanceInputs() {
    if (!this.performanceInputs.length) return [];
    return this.performanceInputs.splice(0, this.performanceInputs.length);
  }

  /** 一次性读取：读到即清除 */
  consume(...codes) {
    for (const c of codes) {
      if (this.pressed.has(c)) {
        this.pressed.delete(c);
        return true;
      }
    }
    return false;
  }

  /** 每帧开头调用，合成 move / run */
  sample() {
    let x = 0;
    let y = 0;
    if (this.isDown(...KEY_RIGHT)) x += 1;
    if (this.isDown(...KEY_LEFT)) x -= 1;
    if (this.isDown(...KEY_FORWARD)) y += 1;
    if (this.isDown(...KEY_BACK)) y -= 1;

    if (this.joystick.active) {
      x += this.joystick.x;
      y += this.joystick.y;
    }

    this.move.set(x, y);
    if (this.move.length() > 1) this.move.normalize();
    this.run = this.isDown("ShiftLeft", "ShiftRight") || this.joystick.y > 0.85;
  }

  /** 读走本帧累积的视角增量 */
  takeLook() {
    const out = { x: this.lookDelta.x, y: this.lookDelta.y };
    this.lookDelta.x = 0;
    this.lookDelta.y = 0;
    return out;
  }

  endFrame() {
    this.pressed.clear();
  }
}
