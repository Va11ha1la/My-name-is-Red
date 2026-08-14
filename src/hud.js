/**
 * 玩法 HUD：生命、朱脉、关卡、Boss 与节律反馈。
 *
 * DOM 只在离散值变化时写。生命和 Boss 血量会高频变化，但只更新宽度与文本；
 * 其余排版不重建，避免战斗同屏单位多时把 UI 重排叠到渲染负担上。
 */

const VEIN_NUMERALS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

function veinLabel(level) {
  const n = Math.max(1, Math.floor(level || 1));
  return `第 ${VEIN_NUMERALS[n] ?? n} 脉`;
}

function rhythmGradeLabel(grade) {
  if (grade === "perfect") return "PERFECT";
  if (grade === "good") return "GOOD";
  if (grade === "late") return "OFF BEAT";
  return "";
}

export class Hud {
  /**
   * @param panel  #hud，玩家状态面板
   * @param center #hud-center，屏幕空间提示；必须和 panel 保持兄弟节点
   */
  constructor(panel, center) {
    this.root = panel;
    this.center = center;

    this.bar = panel.querySelector("#hud-bar > i");
    this.hpText = panel.querySelector("#hud-hp");
    this.xpBar = panel.querySelector("#hud-xp > i");
    this.xpText = panel.querySelector("#hud-xp-value");
    this.levelText = panel.querySelector("#hud-level");
    this.pointsText = panel.querySelector("#hud-points");
    this.chapterText = panel.querySelector("#hud-chapter");
    this.sceneText = panel.querySelector("#hud-scene");
    this.stateText = panel.querySelector("#hud-state");
    this.meta = panel.querySelector("#hud-meta");
    this.boons = panel.querySelector("#hud-boons");
    this.xpPop = panel.querySelector("#hud-xp-pop");

    this.rhythmRoot = document.getElementById("beat-guide");
    this.chainText = document.getElementById("beat-chain");
    this.syncText = document.getElementById("beat-sync");
    this.multiplierText = document.getElementById("beat-multiplier");
    this.windowText = document.getElementById("beat-window");
    this.gradeText = document.getElementById("beat-grade");

    this._meta = "";
    this._boons = "";
    this._center = "";
    this._chapter = "";
    this._scene = "";
    this._state = "";
    this._hp = -1;
    this._hpText = "";
    this._xp = -1;
    this._xpText = "";
    this._xpLevel = -1;
    this._skillPoints = -1;
    this._rhythm = { combo: -1, sync: -1, multiplier: -1, active: false };
    this._xpPopTimer = 0;

    /* Boss 条首次遭遇时才创建，之后跨关复用。它挂在 #app 下，避免被玩家
       面板的宽度和裁切形状限制。 */
    this.bossWrap = null;
    this.bossBar = null;
    this.bossName = null;
    this.bossHpText = null;
    this.bossMove = null;
    this.bossBeat = null;
    this._bossHp = -1;
    this._bossOn = false;
    this._bossName = "";
    this._bossMove = "";
    this._bossBeat = "";
  }

  /**
   * Boss 头显。第三个参数是为谱面战斗预留的可选信息：
   * `{ move, beat, phase }`。旧调用 `setBoss(ratio, name)` 保持兼容。
   */
  setBoss(ratio, name = "祭主", detail = {}) {
    if (name && typeof name === "object") {
      detail = name;
      name = detail.name ?? "祭主";
    }
    const on = ratio != null && ratio > 0;
    if (on && !this.bossWrap) {
      const wrap = document.createElement("div");
      wrap.id = "boss-hud";
      wrap.innerHTML =
        `<div class="boss-heading">` +
          `<small>RITUAL TARGET</small>` +
          `<span id="boss-name"></span>` +
          `<b id="boss-hp-value">100%</b>` +
        `</div>` +
        `<div id="boss-bar"><i></i><b></b></div>` +
        `<div class="boss-cadence">` +
          `<span id="boss-move">读招</span><i></i><span id="boss-beat">等待命拍</span>` +
        `</div>`;
      this.center.parentNode.appendChild(wrap);
      this.bossWrap = wrap;
      this.bossBar = wrap.querySelector("#boss-bar > i");
      this.bossName = wrap.querySelector("#boss-name");
      this.bossHpText = wrap.querySelector("#boss-hp-value");
      this.bossMove = wrap.querySelector("#boss-move");
      this.bossBeat = wrap.querySelector("#boss-beat");
    }
    if (!this.bossWrap) return;

    if (on && name && this._bossName !== name) {
      this._bossName = name;
      this.bossName.textContent = name;
    }
    if (on !== this._bossOn) {
      this._bossOn = on;
      this.bossWrap.classList.toggle("on", on);
      document.body.classList.toggle("boss-active", on);
    }
    if (!on) return;

    const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 1000) / 10;
    if (pct !== this._bossHp) {
      this._bossHp = pct;
      this.bossBar.style.width = `${pct}%`;
      this.bossHpText.textContent = `${Math.ceil(pct)}%`;
      this.bossWrap.classList.toggle("boss-critical", pct <= 25);
    }

    const rawMove = detail?.moveLabel ?? detail?.move ?? detail?.phase ?? "读招";
    const move = typeof rawMove === "object"
      ? rawMove.label ?? rawMove.name ?? rawMove.key ?? "读招"
      : String(rawMove || "读招");
    const rawBeat = detail?.beatLabel ?? detail?.beat;
    const beat = Number.isFinite(rawBeat)
      ? `命拍 ${Math.floor(rawBeat) + 1}`
      : String(rawBeat || "等待命拍");
    if (move !== this._bossMove) {
      this._bossMove = move;
      this.bossMove.textContent = move;
    }
    if (beat !== this._bossBeat) {
      this._bossBeat = beat;
      this.bossBeat.textContent = beat;
    }
  }

  /** 单独给 Boss 谱面刷新意图，不需要重写血量。 */
  setBossIntent(move, beat = "", phase = "") {
    if (!this.bossWrap || !this._bossOn) return;
    const label = move?.label ?? move?.name ?? move?.key ?? move ?? phase ?? "读招";
    const beatLabel = Number.isFinite(beat) ? `命拍 ${Math.floor(beat) + 1}` : beat || "等待命拍";
    if (String(label) !== this._bossMove) {
      this._bossMove = String(label);
      this.bossMove.textContent = this._bossMove;
    }
    if (String(beatLabel) !== this._bossBeat) {
      this._bossBeat = String(beatLabel);
      this.bossBeat.textContent = this._bossBeat;
    }
  }

  /**
   * 节律链稳定状态。sync 可传 0..1 或 0..100，multiplier 是实际伤害倍率。
   * 这里只画状态；一次性的判定字样由 flashRhythm 触发。
   */
  setRhythm({ combo = 0, sync = 0, multiplier = 1, active = true } = {}) {
    if (!this.rhythmRoot) return;
    const chain = Math.max(0, Math.floor(combo || 0));
    const syncPct = Math.max(0, Math.min(100, sync <= 1 ? sync * 100 : sync));
    const mult = Math.max(1, Number(multiplier) || 1);

    if (chain !== this._rhythm.combo) {
      this._rhythm.combo = chain;
      if (this.chainText) this.chainText.textContent = chain > 0 ? `×${chain}` : "";
    }
    if (Math.round(syncPct) !== this._rhythm.sync) {
      this._rhythm.sync = Math.round(syncPct);
      if (this.syncText) this.syncText.textContent = `${this._rhythm.sync}%`;
    }
    if (Math.abs(mult - this._rhythm.multiplier) > 0.001) {
      this._rhythm.multiplier = mult;
      if (this.multiplierText) this.multiplierText.textContent = `伤害 ×${mult.toFixed(2)}`;
    }
    if (Boolean(active) !== this._rhythm.active) {
      this._rhythm.active = Boolean(active);
      this.rhythmRoot.classList.toggle("rhythm-active", this._rhythm.active);
    }

    this.rhythmRoot.classList.toggle("chain-linked", chain > 0);
    this.rhythmRoot.classList.toggle("chain-hot", chain >= 4);
    this.rhythmRoot.classList.toggle("chain-max", chain >= 12);
    if (this.windowText) {
      this.windowText.textContent = chain >= 12
        ? "朱脉满振"
        : chain >= 4
          ? "节律增幅"
          : chain > 0
            ? "脉冲已接通"
            : "自由战斗";
    }
  }

  /** 一次判定的强反馈。断连只清节律链，不显示惩罚性失败字样。 */
  flashRhythm(grade, state = {}) {
    this.setRhythm(state);
    const label = rhythmGradeLabel(grade);
    if (!label || !this.gradeText) return;
    this.gradeText.textContent = label;
    this.gradeText.dataset.grade = grade;
    this.gradeText.classList.remove("show");
    void this.gradeText.offsetWidth;
    this.gradeText.classList.add("show");
  }

  /** 红球吸入时把收益送回朱脉条；bonus 用于踩点击杀的额外朱红。 */
  pulseXp(amount = 0, { bonus = 0, levelUp = false } = {}) {
    if (!this.xpPop) return;
    const total = Math.max(0, Math.floor(Number(amount) || 0));
    const extra = Math.max(0, Math.floor(Number(bonus) || 0));
    this.xpPop.textContent = levelUp
      ? `${veinLabel(this._xpLevel)} · 获得技能强化点`
      : `+${total} 朱红${extra ? ` · 节律 +${extra}` : ""}`;
    this.xpPop.classList.toggle("level-up", Boolean(levelUp));
    this.xpPop.classList.remove("on");
    void this.xpPop.offsetWidth;
    this.xpPop.classList.add("on");
    this.root.classList.remove("xp-pulse");
    void this.root.offsetWidth;
    this.root.classList.add("xp-pulse");
    clearTimeout(this._xpPopTimer);
    this._xpPopTimer = setTimeout(() => this.xpPop?.classList.remove("on"), 1050);
  }

  /**
   * @param total    可玩关数
   * @param freeRoam 自由模式不显示伪造的章节进度
   * @param shrine   可选 `{ ready, label, action }`，清场佛龛接入后直接传入
   * @param rhythm   可选节律状态，结构同 setRhythm
   */
  update({
    run,
    sceneName,
    alive,
    waveLabel,
    cleared,
    nearGate,
    ride = false,
    total = 0,
    freeRoam = false,
    shrine = null,
    rhythm = null,
  }) {
    const ratio = run.maxHp > 0 ? Math.max(0, Math.min(1, run.hp / run.maxHp)) : 0;
    if (ratio !== this._hp) {
      this._hp = ratio;
      this.bar.style.width = `${(ratio * 100).toFixed(1)}%`;
      this.root.style.setProperty("--hp-ratio", ratio.toFixed(3));
      this.root.classList.toggle("low", ratio > 0 && ratio < 0.3);
    }
    const hpLabel = `${Math.ceil(run.hp)} / ${run.maxHp}`;
    if (hpLabel !== this._hpText) {
      this._hpText = hpLabel;
      if (this.hpText) this.hpText.textContent = hpLabel;
    }

    const xp = run.xpState?.() ?? { into: 0, need: 1 };
    const fill = Math.max(0, Math.min(1, xp.into / Math.max(1, xp.need)));
    if (fill !== this._xp) {
      this._xp = fill;
      if (this.xpBar) this.xpBar.style.width = `${(fill * 100).toFixed(1)}%`;
    }
    const xpLabel = `${Math.floor(xp.into)} / ${Math.floor(xp.need)}`;
    if (xpLabel !== this._xpText) {
      this._xpText = xpLabel;
      if (this.xpText) this.xpText.textContent = xpLabel;
    }
    if (run.xpLevel !== this._xpLevel) {
      this._xpLevel = run.xpLevel;
      if (this.levelText) this.levelText.textContent = veinLabel(run.xpLevel);
    }
    if (run.skillPoints !== this._skillPoints) {
      this._skillPoints = run.skillPoints;
      if (this.pointsText) this.pointsText.textContent = run.skillPoints > 0
        ? `强化 ${run.skillPoints}`
        : "";
      this.root.classList.toggle("has-points", run.skillPoints > 0);
    }

    const chapter = freeRoam ? "自由演练" : `章 ${run.displayIndex} / ${total}`;
    const state = ride
      ? "驰行"
      : cleared
        ? "清场"
        : run.level?.boss
          ? "祭战"
          : "交战";
    if (chapter !== this._chapter) {
      this._chapter = chapter;
      if (this.chapterText) this.chapterText.textContent = chapter;
    }
    if (sceneName !== this._scene) {
      this._scene = sceneName;
      if (this.sceneText) this.sceneText.textContent = sceneName;
    }
    if (state !== this._state) {
      this._state = state;
      if (this.stateText) this.stateText.textContent = state;
    }

    const meta = ride
      ? `<span class="k">模式</span><span class="v">循环机道</span>`
      : run.level?.boss && !cleared
        ? `<span class="ok">祭主已现</span><span class="k">跟随命拍 · 抢断后摇</span>`
        : cleared
          ? `<span class="ok">已清场</span><span class="k">朱脉佛龛正在回应</span>`
          : `<span class="k">残敌</span><span class="v">${alive}</span>` +
            `<i></i><span class="k">波次</span><span class="v">${waveLabel}</span>`;
    if (meta !== this._meta) {
      this._meta = meta;
      this.meta.innerHTML = meta;
    }

    const boons = ride
      ? `<span class="k">白骨为路</span><i></i><span class="k">朱火为界</span><i></i><span class="k">墨狱无尽</span>`
      : run.level?.teach
        ? `<b>本章铭刻</b><span class="k">${run.level.teach}</span>`
        : "";
    if (boons !== this._boons) {
      this._boons = boons;
      this.boons.innerHTML = boons;
    }

    if (rhythm) this.setRhythm(rhythm);

    let centerMessage = "";
    if (run.dead) {
      centerMessage = `<em>败</em><span>按 <kbd>Enter</kbd> 重打本关</span>`;
    } else if (run.cleared) {
      centerMessage = "";
    } else if (shrine?.ready) {
      centerMessage = `<strong>${shrine.label ?? "朱脉共鸣"}</strong>` +
        `<span>${shrine.action ?? "靠近佛龛 · 按 Tab 强化属性 / 查看按键"}</span>`;
    } else if (nearGate) {
      centerMessage = `<strong>${nearGate.label}</strong><span>${nearGate.action ?? "走入裂隙 · 下一关"}</span>`;
    } else if (cleared && !freeRoam) {
      centerMessage = `<span>清场 · 跟随朱红佛火</span>`;
    } else if (cleared) {
      centerMessage = `<span>清场</span>`;
    }
    if (centerMessage !== this._center) {
      this._center = centerMessage;
      this.center.innerHTML = centerMessage;
      this.center.classList.toggle("on", Boolean(centerMessage));
    }
  }
}
