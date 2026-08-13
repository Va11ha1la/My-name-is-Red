/**
 * 玩法层浮层：血、关卡进度、剩余敌人、本关教什么、出口提示、败北。
 *
 * 和 #debug 分开是有意的 —— #debug 是给我看的（fps、混合权重、clip），
 * 按 H 会一起藏掉；HUD 是给玩家看的，藏了就没法玩。两者职责不同，
 * 混在一起以后一定会想「这行到底该不该藏」。
 *
 * 只在内容变化时写 innerHTML：血条每帧重排 DOM 会在 12 个敌人同屏时
 * 明显掉帧，而这里的信息本来就是离散的。
 */
export class Hud {
  /**
   * @param panel  #hud，左上那块面板。低血的 .low 类挂在它身上
   *               （CSS 选择器是 #hud.low #hud-bar > i，挂错层级血条不会变红）
   * @param center #hud-center，屏幕中央那行字。它是 #hud 的**兄弟**而不是子元素：
   *               #hud 自己是 position:absolute，嵌进去的话百分比定位会以它为参照，
   *               「屏幕 62% 高」就变成「面板 62% 高」。
   */
  constructor(panel, center) {
    this.root = panel;
    this.bar = panel.querySelector("#hud-bar > i");
    this.meta = panel.querySelector("#hud-meta");
    this.boons = panel.querySelector("#hud-boons");
    this.center = center;
    this._meta = "";
    this._boons = "";
    this._center = "";
    this._hp = -1;

    /* Boss 血条。**建在 center 的父节点上而不是 #hud 里** ——
       #hud 是左上角那块面板，Boss 条要横跨屏幕顶部，塞进去会被面板的
       宽度和 position:absolute 限制住（和 center 当初不能嵌进 #hud 同一个理由）。
       首次出现时才建 DOM：8 个场景里只有 1 个有 Boss。 */
    this.bossWrap = null;
    this.bossBar = null;
    this._bossHp = -1;
    this._bossOn = false;
    this._bossName = "";
  }

  /**
   * Boss 血条。ratio 为 null 表示这一间没有 Boss（或已经打死），条子淡出。
   *
   * 和玩家血条一样只在变化时写 DOM —— Boss 血量每帧都在动，
   * 但宽度变化小于 0.1% 时肉眼看不出来，没必要重排。
   */
  setBoss(ratio, name = "祭主") {
    const on = ratio != null && ratio > 0;
    if (on && !this.bossWrap) {
      const wrap = document.createElement("div");
      wrap.id = "boss-hud";
      wrap.innerHTML = `<span>${name}</span><div id="boss-bar"><i></i></div>`;
      this.center.parentNode.appendChild(wrap);
      this.bossWrap = wrap;
      this.bossBar = wrap.querySelector("#boss-bar > i");
    }
    if (!this.bossWrap) return;
    /* 名字每次都要同步。**不能只在建 DOM 时写一次** —— 八个场景八个 Boss，
       第一间建好之后名字就永远停在第一个了（DOM 只建一次，之后复用）。 */
    if (on && name && this._bossName !== name) {
      this._bossName = name;
      this.bossWrap.querySelector("span").textContent = name;
    }
    if (on !== this._bossOn) {
      this._bossOn = on;
      this.bossWrap.classList.toggle("on", on);
    }
    if (on) {
      const pct = Math.round(ratio * 1000) / 10;
      if (pct !== this._bossHp) {
        this._bossHp = pct;
        this.bossBar.style.width = `${pct}%`;
      }
    }
  }

  /**
   * @param total    可玩关数（campaign.js 的 PLAYABLE_COUNT）
   * @param freeRoam 自由模式（?scene=xxx 单间调试）—— 不显示关卡进度，
   *                 因为那条路根本没有"第几关"这回事，显示出来是假信息
   */
  update({ run, sceneName, alive, waveLabel, cleared, nearGate, ride = false, total = 0, freeRoam = false }) {
    const ratio = run.maxHp > 0 ? Math.max(0, run.hp / run.maxHp) : 0;
    if (ratio !== this._hp) {
      this._hp = ratio;
      this.bar.style.width = `${(ratio * 100).toFixed(1)}%`;
      // 低血变红闪 —— 血条本身是纸白的，靠颜色而不是数字传达危险
      this.root.classList.toggle("low", ratio > 0 && ratio < 0.3);
    }

    /* 左上第一格：关卡进度。肉鸽版这里是「第 N 层」（无上限），
       线性版是「3 / 9」—— 有分母才叫进度，玩家能看见还剩多少。 */
    const chapter = freeRoam
      ? `<span class="d">自由</span>`
      : `<span class="d">${run.displayIndex} / ${total}</span>`;
    const meta = ride
      ? chapter +
        `<span class="s">${sceneName}</span>` +
        `<span class="k">路</span><span class="v">循环机道</span>`
      :
      chapter +
      `<span class="s">${sceneName}</span>` +
      `<span class="k">HP</span><span class="v">${Math.ceil(run.hp)}/${run.maxHp}</span>` +
      /* Boss 关**不显示敌/波** —— 那一关没有杂兵（见 campaign.js 的
         encounter），显示「敌 0 · 波 —」是在报告一件不存在的事。
         Boss 的进度已经由屏幕顶部的血条表达了。 */
      (run.level?.boss && !cleared
        ? ""
        : cleared
        ? `<span class="ok">已清场</span>`
        : `<span class="k">敌</span><span class="v">${alive}</span>` +
          `<span class="k">波</span><span class="v">${waveLabel}</span>`);
    if (meta !== this._meta) {
      this._meta = meta;
      this.meta.innerHTML = meta;
    }

    /* 第二行原来是祝福格子，现在是**这一关教什么**。
       5 个杂鱼区存在的唯一理由就是教技能，那就得让玩家看见该练哪几个键 ——
       写在关卡表的 teach 字段里，和关卡定义同源。 */
    const boons = ride
      ? `<span class="k">白骨为路 · 朱火为界 · 墨狱无尽</span>`
      : run.level?.teach
      ? `<span class="k">${run.level.teach}</span>`
      : "";
    if (boons !== this._boons) {
      this._boons = boons;
      this.boons.innerHTML = boons;
    }

    let center = "";
    if (run.dead) {
      center = `<em>败</em><span>按 <kbd>Enter</kbd> 重打本关</span>`;
    } else if (run.cleared) {
      center = `<em>终</em><span>战役通关</span>`;
    } else if (nearGate) {
      center = `<strong>${nearGate.label}</strong><span>走进门 · 下一关</span>`;
    } else if (cleared && !freeRoam) {
      center = `<span>清场 · 走向出口</span>`;
    } else if (cleared) {
      center = `<span>清场</span>`;
    }
    if (center !== this._center) {
      this._center = center;
      this.center.innerHTML = center;
      this.center.classList.toggle("on", Boolean(center));
    }
  }
}
