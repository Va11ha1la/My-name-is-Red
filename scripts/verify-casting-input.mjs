/**
 * 瞄准 / 画线输入状态机的校验。
 *
 * 这一层最怕的不是「功能没实现」，而是**和现有输入打架**：
 *   - 没武装时不该碰任何事件（否则平时转不了镜头）
 *   - 武装后左键该被拦住（否则放技能会顺带甩镜头）
 *   - 右键永远留给镜头（画路径时要能转视角看清楚）
 *   - 取消时必须放掉 pointer capture（不放的话画布一直吃指针，像卡死）
 *
 * 这几条在浏览器里靠手点是测不全的 —— 「镜头有没有被多转了一点」肉眼分不出来。
 * 用假 DOM 把事件流精确喂进去，看 stopPropagation 到底有没有被调。
 *
 * 用法: node scripts/verify-casting-input.mjs
 */

import * as THREE from "three";
import { ImportedCasting } from "../src/casting/bridge/ImportedCasting.js";
import { CastingTargeting, TargetMode } from "../src/casting/bridge/targeting.js";

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 最小假 DOM ──
 * 只实现状态机真正用到的那几个方法。用真 jsdom 会把「到底依赖了什么」藏起来。 */
class FakeElement {
  constructor() {
    this.listeners = new Map();
    this.captured = new Set();
  }
  addEventListener(type, fn, opts) {
    const key = `${type}:${opts?.capture ? "capture" : "bubble"}`;
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
  }
  removeEventListener(type, fn, opts) {
    const key = `${type}:${opts?.capture ? "capture" : "bubble"}`;
    this.listeners.get(key)?.delete(fn);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720 };
  }
  setPointerCapture(id) { this.captured.add(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
  fire(type, event, { capture = true } = {}) {
    const key = `${type}:${capture ? "capture" : "bubble"}`;
    for (const fn of this.listeners.get(key) ?? []) fn(event);
    return event;
  }
}

function pointerEvent(overrides = {}) {
  const event = {
    button: 0,
    pointerId: 1,
    pointerType: "mouse",
    clientX: 800,
    clientY: 300,
    stopped: false,
    prevented: false,
    stopPropagation() { this.stopped = true; },
    preventDefault() { this.prevented = true; },
    ...overrides,
  };
  return event;
}

const globalListeners = new Map();
globalThis.window = {
  addEventListener(type, fn) {
    if (!globalListeners.has(type)) globalListeners.set(type, new Set());
    globalListeners.get(type).add(fn);
  },
  removeEventListener(type, fn) { globalListeners.get(type)?.delete(fn); },
};
const fireWindow = (type, event) => {
  for (const fn of globalListeners.get(type) ?? []) fn(event);
  return event;
};

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 400);
camera.position.set(0, 8, 12);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld(true);

const casting = new ImportedCasting({ scene, camera, depthTexture: new THREE.DepthTexture(64, 64) });
const element = new FakeElement();

const fired = { line: [], path: [], cancel: [], reject: [] };
const targeting = new CastingTargeting(element, casting, {
  onLineCast: (o, d, dist, id) => fired.line.push({ id, dist }),
  onPathCast: (curve, pts, count, id) => fired.path.push({ id, count }),
  onCancel: (id, reason) => fired.cancel.push({ id, reason }),
  onReject: (id) => fired.reject.push({ id }),
});

const origin = new THREE.Vector3(0, 0, 0);

/* ── 1. 未武装：完全不碰事件 ── */
{
  const down = element.fire("pointerdown", pointerEvent());
  check("未武装时左键不被拦截", !down.stopped, "镜头拖拽行为保持原样");
  check("未武装时状态是 idle", targeting.mode === TargetMode.IDLE);
  check("未武装时不阻塞镜头", !targeting.blocksCameraDrag);
}

/* ── 2. 武装线技能：左键被拦住并触发施法 ── */
{
  targeting.armLine("ice");
  check("armLine 进入瞄准态", targeting.mode === TargetMode.AIM_LINE && targeting.armed === "ice");
  check("瞄准时阻塞镜头拖拽", targeting.blocksCameraDrag);

  // 先喂一次移动 + update，让 AimController 解出一个合法方向
  element.fire("pointermove", pointerEvent({ clientX: 700, clientY: 250 }));
  targeting.update(1 / 60, origin);

  const down = element.fire("pointerdown", pointerEvent({ clientX: 700, clientY: 250 }));
  check("瞄准时左键被拦住", down.stopped && down.prevented, "不会顺带甩镜头");
  check("左键确认触发施法", fired.line.length === 1, `${fired.line.length} 次 · ${fired.line[0]?.id}`);
  check("施法后回到 idle", targeting.mode === TargetMode.IDLE);
}

/* ── 3. 右键取消，且不吃掉镜头 ── */
{
  fired.cancel.length = 0;
  targeting.armLine("glacier");
  const right = element.fire("pointerdown", pointerEvent({ button: 2 }));
  check("右键取消武装", targeting.mode === TargetMode.IDLE);
  check("右键取消上报原因", fired.cancel.at(-1)?.reason === "rightclick");
  check("右键事件不被拦截", !right.stopped, "右键始终留给镜头");
}

/* ── 4. Escape 取消 ── */
{
  fired.cancel.length = 0;
  targeting.armLine("beam");
  fireWindow("keydown", { code: "Escape" });
  check("Escape 取消武装", targeting.mode === TargetMode.IDLE);
  check("Escape 上报原因", fired.cancel.at(-1)?.reason === "escape");
}

/* ── 5. 画路径：按住拖出曲线，抬起施法 ── */
{
  fired.path.length = 0;
  targeting.armPath("fire");
  check("armPath 进入绘制态", targeting.mode === TargetMode.DRAW_PATH);

  const down = element.fire("pointerdown", pointerEvent({ clientX: 500, clientY: 400 }));
  check("绘制时左键被拦住", down.stopped);
  check("按下即取得 pointer capture", element.captured.has(1));

  // 拖出一条够长的线（minPathLength 1.6m）。屏幕横扫 400px 在这个相机下足够。
  for (let i = 0; i <= 20; i += 1) {
    element.fire("pointermove", pointerEvent({ clientX: 500 + i * 20, clientY: 400 - i * 6 }));
  }
  fireWindow("pointerup", pointerEvent({ clientX: 900, clientY: 280 }));

  check("抬起后触发轨迹施法", fired.path.length === 1, `${fired.path.length} 次 · ${fired.path[0]?.id}`);
  check("施法后释放 pointer capture", !element.captured.has(1), "不放会让镜头彻底转不动");
  check("绘制结束回到 idle", targeting.mode === TargetMode.IDLE);
}

/* ── 6. 画到一半被取消：capture 必须放掉 ── */
{
  targeting.armPath("water");
  element.fire("pointerdown", pointerEvent({ pointerId: 7, clientX: 500, clientY: 400 }));
  check("绘制中持有 capture", element.captured.has(7));
  targeting.cancel("interrupt");
  check("中断后释放 capture", !element.captured.has(7), "受击/变形打断时的关键一步");
  check("中断后回到 idle", targeting.mode === TargetMode.IDLE);
}

/* ── 7. 重复武装不会泄漏监听器 ──
 * armPath 每次都往 PathDrawer 挂一个 'cast' 监听。不摘旧的，画一次线会
 * 触发 N 次施法 —— 而且 N 随「武装过几次」增长，非常隐蔽。 */
{
  fired.path.length = 0;
  for (let i = 0; i < 5; i += 1) targeting.armPath("wind");

  element.fire("pointerdown", pointerEvent({ pointerId: 3, clientX: 500, clientY: 400 }));
  for (let i = 0; i <= 20; i += 1) {
    element.fire("pointermove", pointerEvent({ pointerId: 3, clientX: 500 + i * 20, clientY: 400 - i * 6 }));
  }
  fireWindow("pointerup", pointerEvent({ pointerId: 3, clientX: 900, clientY: 280 }));
  check("重复武装后仍只施法一次", fired.path.length === 1, `${fired.path.length} 次`);
}

/* ── 8. 触屏事件不被这一层接管 ── */
{
  targeting.armLine("snare");
  const touch = element.fire("pointerdown", pointerEvent({ pointerType: "touch" }));
  check("触屏 pointerdown 不被拦截", !touch.stopped, "触屏走摇杆那套");
  targeting.cancel();
}

targeting.dispose();
casting.dispose();

console.log("");
if (failures) {
  console.log(`✗ ${failures} 项未通过`);
  process.exit(1);
}
console.log("✓ 瞄准 / 画线 / 取消 / 仲裁 全部通过");
