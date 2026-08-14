/**
 * 招式面板：把招式表画成可点的按钮。
 *
 * ── 为什么要它 ──
 * 招式已经 18 个，字母键早就不够用了（J/K/L/I/O/P/U/G/E/R/T/Y/;/1/2/3/4 全占满，
 * 还要和 MotionBricks 的 Z/X/C/V/F/Q 抢）。再加动作只能往更偏的键上塞，
 * 而偏键等于没人会按。
 *
 * ── 一个源 ──
 * 按钮**不是**另抄一份招式清单，而是和键盘走同一个 MOVES 数组（main.js 里定义）。
 * 这条管线上「同一个事实存两份然后漂移」已经翻过好几次车
 * （位移曲线和 clip 各转一次、诊断脚本自己抄 FK、片段时长算两遍）。
 * 键位、按钮、提示文字必须同源，否则加一个动作就得改三处、忘一处就不一致。
 *
 * ── 两个容易踩的交互坑 ──
 * 1. 按钮上的 pointerdown 必须 stopPropagation：画布用拖拽转视角，
 *    不拦住的话点一下按钮镜头会跟着甩。
 * 2. 点完要把焦点还给画布并 blur 按钮 —— 否则接下来按空格是「再次点击这个按钮」
 *    而不是闪避，这是浏览器默认行为，非常隐蔽。
 */

export class MovePanel {
  /**
   * @param root  #moves 容器
   * @param moves main.js 的 MOVES 数组（键盘用的同一份）
   * @param canvas 渲染画布，点完把焦点还给它
   */
  constructor(root, moves, canvas) {
    this.root = root;
    this.moves = moves;
    this.canvas = canvas;
    this.buttons = [];
    this.#render();
  }

  #render() {
    const groups = new Map();
    for (const move of this.moves) {
      if (move.hidden) continue;
      if (!groups.has(move.group)) groups.set(move.group, []);
      groups.get(move.group).push(move);
    }

    const frag = document.createDocumentFragment();
    for (const [name, list] of groups) {
      const section = document.createElement("section");
      const title = document.createElement("h4");
      title.textContent = name;
      section.appendChild(title);
      for (const move of list) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "move";
        button.innerHTML =
          `<span class="mv-label"></span><kbd class="mv-key"></kbd>`;
        button.querySelector(".mv-label").textContent = move.label;
        button.querySelector(".mv-key").textContent = move.badge;
        /* 导入技能**默认灰着**，等主循环第一次 update 才可能放行。
         *
         * 面板是在角色加载之前就渲染好的，而 update() 挂在主循环的
         * `if (character)` 里 —— 中间这段窗口按钮是可点的。技能在那时点下去
         * 会撞上整段着色器编译，实测卡了 29.7 秒。默认关着，由 update 开门。 */
        if (move.id?.startsWith("cast_")) button.disabled = true;
        // 见文件头第 1 点：不拦住 pointerdown，点按钮会连带拖动镜头
        button.addEventListener("pointerdown", (event) => event.stopPropagation());
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          move.run();
          // 见文件头第 2 点：焦点留在按钮上会让空格变成「再点一次」
          button.blur();
          this.canvas?.focus?.();
        });
        section.appendChild(button);
        this.buttons.push({ move, button });
      }
      frag.appendChild(section);
    }
    this.root.replaceChildren(frag);
  }

  /**
   * 每帧刷新可用状态。摩托形态下战斗键位是屏蔽的（main.js 的 riding 分支），
   * 按钮必须跟着灰掉 —— 一个点了没反应的按钮比没有按钮更糟。
   */
  update({
    riding = false, morphing = false, bikeState = "human",
    wallReady = false, cooldownOf = null, gliding = false, handKey = null,
    warming = false, casting = false, unlockedOf = null,
  } = {}) {
    for (const { move, button } of this.buttons) {
      const locked = unlockedOf ? !unlockedOf(move) : false;
      if (button.hidden !== locked) button.hidden = locked;
      if (locked) continue;
      /* needsWall 的招式（墙跑）在附近没墙时必须灰掉。
       * 这类「有前置条件」的招式是面板最容易翻车的地方 —— 一个亮着但点了
       * 没反应的按钮，玩家会以为是 bug。
       *
       * 基础动作和导入技能都有冷却，同理：冷却中点了不会有反应，必须灰掉，
       * 而且把剩余秒数写在键位那一格上 —— 玩家要知道还要等多久。 */
      const cooling = cooldownOf ? cooldownOf(move) : 0;
      // 骑乘中只留下车按钮可点，其余战斗招式全灰 —— 和摩托形态同一条规矩
      const glideBlocked = gliding && move.combat && move.id !== "cast_ride";
      /* 千刃的碎裂招式只在装备千刃时有意义 —— 拿着戟点它什么都不会发生。
       * 和 needsWall 同一类：有前置条件的招式必须灰掉，不能亮着骗人。 */
      const wrongWeapon = move.needsQianren && handKey !== "qianren";
      /* 导入技能的着色器还在预热：点了会撞上编译卡顿，先灰掉。
         只影响开局那几秒，而且换来的是"第一次放技能不顿"。 */
      const notWarm = warming && move.id.startsWith("cast_");
      // 施法动作整段是硬直：面板也跟着灰，避免点了另一招把当前施法顶掉。
      const castBlocked = casting && move.combat;
      /* 换武器的按钮 combat: false，所以骑车时不会被 riding 灰掉 ——
       * 车载那两件正是要在车上换的。这一条不需要额外判断，
       * combat 标记本身就表达了"这是不是战斗动作"。 */
      const blocked = morphing || (riding && move.combat) || glideBlocked || wrongWeapon
        || notWarm || castBlocked || (move.needsWall && !wallReady) || cooling > 0;
      if (cooldownOf) {
        const key = button.querySelector(".mv-key");
        const text = cooling > 0 ? `${cooling.toFixed(1)}s` : move.badge;
        if (key.textContent !== text) key.textContent = text;
      }
      if (button.disabled !== blocked) button.disabled = blocked;
      if (move.dynamicLabel) {
        const label = move.dynamicLabel({ riding, bikeState, gliding });
        const node = button.querySelector(".mv-label");
        if (node.textContent !== label) node.textContent = label;
      }
    }
    for (const section of this.root.querySelectorAll("section")) {
      const visible = [...section.querySelectorAll("button.move")].some((b) => !b.hidden);
      section.hidden = !visible;
    }
  }

  toggle() {
    this.root.classList.toggle("hidden");
    return !this.root.classList.contains("hidden");
  }

  set visible(on) {
    this.root.classList.toggle("hidden", !on);
  }
}
