/**
 * 冲击放射线：命中瞬间**整屏**炸开的线条。
 *
 * ── 和 vfx.js 的 rushLines 不是一回事 ──
 * 那个是世界空间的 3D 面片，绕着角色撒、跟着镜头透视缩放 ——
 * 它做的是"速度感"（东西从身边飞过）。
 *
 * 这个是**屏幕空间**的：线条从画面上的撞击点往外炸，铺满整个视野，
 * 不受透视影响。参考视频（游戏参考/1.mp4 第 41 秒起）里每一次重击命中
 * 都是这个 —— 画面瞬间被线条撑满、几乎全白，然后立刻回到极简剪影。
 * 那一下"炸开"是打击感最重的一笔，比白闪和震屏加起来都有效。
 *
 * ── 为什么用 DOM canvas 而不是 three 的后处理 ──
 * NPR 链最后一道是三色量化，往里插 pass 要改 composer 顺序，而且
 * 放射线本来就该在**量化之后**（它是纯白的线，被量化会糊掉）。
 * 一个 2D canvas 盖在最上层，画完即弃，零耦合。
 * 这和 tellRing（起手预警红光）用 DOM 是同一条理由。
 *
 * ── 为什么线条要从"撞击点"而不是画面中心发散 ──
 * 中心发散是通用的漫画效果，谁挨打都长一样。而从撞击点发散会
 * **指向发生了什么** —— 玩家的眼睛被线条引到那个点上。
 * 撞击点由调用方给（世界坐标投影到屏幕），投不到就退回中心。
 */

/** 线条数。参考视频里数出来约 30~50 条，密度随冲击强度变。 */
const MIN_LINES = 18;
const MAX_LINES = 54;

export class ImpactLines {
  /**
   * @param host 挂在哪个 DOM 容器下（通常是 #app）
   */
  constructor(host) {
    this.canvas = document.createElement("canvas");
    this.canvas.id = "impact-lines";
    /* pointerEvents none + 最高层：它盖在所有东西上（包括 HUD），
       因为冲击那一下就该盖住一切。 */
    Object.assign(this.canvas.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      zIndex: "9",
      pointerEvents: "none",
      opacity: "0",
    });
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");

    this.life = 0;
    this.duration = 0.001;
    /** 这一次的线条（生成时定好，播放期间只改长度和透明度）。 */
    this.lines = [];
    this.origin = { x: 0.5, y: 0.5 };
    this._sized = 0;
  }

  get playing() {
    return this.life > 0;
  }

  /**
   * 炸一次。
   *
   * @param strength 0~1。决定线条数、粗细和持续时间
   * @param at       撞击点的**归一化屏幕坐标** {x, y}（0~1）。
   *                 不给就用画面中心 —— 那是"泛泛的冲击"，
   *                 给了才是"那一下打在那里"
   * @param tint     线条颜色。默认纸白；朱红用于玩家挨打
   */
  burst(strength = 1, at = null, tint = "#f2efe9") {
    const s = Math.max(0.15, Math.min(1, strength));
    this.origin = at ?? { x: 0.5, y: 0.5 };
    this.tint = tint;
    /* 时长很短。**这是关键** —— 参考视频里线条只闪 2~3 帧就没了，
       留久了会从"冲击"变成"贴纸"。0.13~0.22 秒对应 8~13 帧。 */
    this.duration = 0.13 + s * 0.09;
    this.life = this.duration;

    const n = Math.round(MIN_LINES + (MAX_LINES - MIN_LINES) * s);
    this.lines.length = 0;
    for (let i = 0; i < n; i += 1) {
      /* 角度**不均匀分布** —— 均匀的话读成一个规整的星芒（像 UI 图标）。
         在均匀基础上加随机抖动，才有手绘漫画的凌乱感。 */
      const base = (i / n) * Math.PI * 2;
      const angle = base + (Math.random() - 0.5) * (Math.PI * 2 / n) * 1.8;
      this.lines.push({
        angle,
        /* 内端半径：线条不是从原点开始的，中间留一块空 ——
           那块空白正是"撞击点"本身，全填满会糊成一坨。 */
        inner: 0.04 + Math.random() * 0.13,
        /* 外端：必须**超出画面对角线**，否则能看到线头，
           读起来像一圈短须而不是炸开的放射线。 */
        outer: 0.85 + Math.random() * 0.75,
        width: (0.8 + Math.random() * 2.6) * (0.5 + s * 0.5),
        /* 每条线自己的时相偏移：一起出现一起消失太整齐，
           错开之后是"炸开→回落"的层次。 */
        phase: Math.random() * 0.35,
      });
    }
  }

  /** 每帧推进。**用真实时间** —— 冲击线不该被慢镜头拉长（它是一记重音）。 */
  update(realDt) {
    if (this.life <= 0) return;
    this.life -= realDt;
    if (this.life <= 0) {
      this.canvas.style.opacity = "0";
      this.lines.length = 0;
      return;
    }
    this.#draw();
  }

  #draw() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    /* 按设备像素比重设尺寸。**只在变化时做** —— 每帧设 canvas.width
       会清空并重新分配缓冲，那是这类效果最常见的掉帧来源。 */
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 归一化进度：0 = 刚炸开，1 = 结束
    const p = 1 - this.life / this.duration;
    const ox = this.origin.x * w;
    const oy = this.origin.y * h;
    // 对角线当长度基准，保证任何宽高比下线条都出画
    const reach = Math.hypot(w, h);

    ctx.strokeStyle = this.tint;
    ctx.lineCap = "round";
    for (const line of this.lines) {
      /* 每条线自己的进度。相位靠后的线晚一点出现，
         整体读起来是一层层炸开而不是同时亮。 */
      const lp = Math.max(0, Math.min(1, (p - line.phase) / (1 - line.phase)));
      if (lp <= 0) continue;
      /* 长度：前 40% 迅速冲到最长，之后保持 —— 线条是"炸出去"的，
         回落靠透明度，不靠缩回来（缩回来读成吸进去）。 */
      const grow = Math.min(1, lp / 0.4);
      const eased = 1 - (1 - grow) ** 3;
      const r0 = line.inner * reach;
      const r1 = (line.inner + (line.outer - line.inner) * eased) * reach;
      /* 透明度：**不是简单淡出** —— 前段满、后段快速掉，
         这样"重音"落在开头，符合冲击的物理直觉。 */
      const alpha = lp < 0.35 ? 1 : 1 - (lp - 0.35) / 0.65;
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.lineWidth = line.width;
      const c = Math.cos(line.angle);
      const s = Math.sin(line.angle);
      ctx.beginPath();
      ctx.moveTo(ox + c * r0, oy + s * r0);
      ctx.lineTo(ox + c * r1, oy + s * r1);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    this.canvas.style.opacity = "1";
  }

  /** 立刻停掉（换关、败北）。 */
  reset() {
    this.life = 0;
    this.lines.length = 0;
    this.canvas.style.opacity = "0";
  }
}

/**
 * 把一个世界坐标投影成归一化屏幕坐标。
 *
 * 投不到（在镜头背后）返回 null —— 调用方该退回画面中心，
 * 而不是拿一个翻转过的坐标去画（那会让线条从画面外某处发散，
 * 读起来完全不知道发生了什么）。
 */
export function projectToScreen(worldPos, camera, out = { x: 0, y: 0 }) {
  const v = worldPos.clone().project(camera);
  // z 超出 [-1,1] 表示在近/远裁剪面外；镜头背后的点 z > 1
  if (v.z > 1 || v.z < -1) return null;
  out.x = (v.x + 1) / 2;
  out.y = (1 - v.y) / 2;
  if (out.x < -0.5 || out.x > 1.5 || out.y < -0.5 || out.y > 1.5) return null;
  return out;
}
