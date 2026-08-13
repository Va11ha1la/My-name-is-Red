/**
 * 「同一帧内」采样的表达式。
 *
 * 为什么需要它：CDP 的 Runtime.evaluate 在**帧与帧之间**执行。用两次
 * evaluate 分别取「火痕头部」和「后轮位置」，40 m/s 下光是这点延迟就有
 * 好几米 —— 那是测量方法的误差，不是被测代码的误差。拿它当判据，
 * 会让你去"修"一个没坏的东西（这一轮已经为此绕了三次）。
 *
 * 所以把两个量放进同一个 requestAnimationFrame 回调里取，
 * 中间不会插入任何一帧的推进。
 */
export const IN_FRAME_GAP = `new Promise((resolve) => requestAnimationFrame(() => {
  const root = window.__scene;
  const trail = root && root.getObjectByName("tire-trail");
  const dbg = window.__dbg || {};
  if (!trail || !dbg.morph) { resolve(JSON.stringify({ gap: null, verts: 0 })); return; }
  const v = new window.__THREE.Vector3();
  const rc = dbg.morph.rearContact ? dbg.morph.rearContact(v) : null;
  const g = trail.geometry;
  const pos = g.attributes.position.array;
  const verts = g.drawRange.count > 0 ? (g.drawRange.count / 6) * 2 + 2 : 0;
  const i = Math.max(0, verts - 2) * 3;
  resolve(JSON.stringify({
    gap: rc && verts > 0 ? Math.hypot(pos[i] - rc.x, pos[i + 2] - rc.z) : null,
    verts,
    visible: trail.visible,
  }));
}))`;
