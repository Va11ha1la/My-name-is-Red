/**
 * 调试浮层。用等宽字符画混合权重条，不引入额外 DOM 与依赖。
 * 阶段 1 的验收标准（当前 clip、混合权重、速度）就靠它肉眼确认。
 */

const BAR_WIDTH = 12;

function bar(value) {
  const filled = Math.round(Math.max(0, Math.min(1, value)) * BAR_WIDTH);
  return "█".repeat(filled) + "·".repeat(BAR_WIDTH - filled);
}

export class Debug {
  constructor(element) {
    this.element = element;
    this.frames = 0;
    this.elapsed = 0;
    this.fps = 0;
    this.lines = [];
  }

  toggle() {
    this.element.classList.toggle("hidden");
  }

  update(dt, info) {
    this.frames += 1;
    this.elapsed += dt;
    if (this.elapsed >= 0.25) {
      this.fps = this.frames / this.elapsed;
      this.frames = 0;
      this.elapsed = 0;
    }
    if (this.element.classList.contains("hidden")) return;

    const { character, camera, npr, clipNames, motionbricks, vortex, morph, vehicle, scene, poise, enemyPoise, director } = info;
    const rows = [];
    /* 分镜状态放**最上面**：调 Boss 战手感时它是唯一要一直盯着的一行。
       窗口开了多久、接住了几次、现在慢放到什么倍率 —— 这些都是时间上的量，
       截图看不出来，只能从这里读。 */
    if (director && (director.windowOpen || director.playing || director.cinema?.playing)) {
      rows.push(`<span class="hot">${director.label} · 时速 ×${director.timeScale.toFixed(2)}</span>`);
    }
    /* 锁定和自动走位。调 Boss 战时要一直盯着这一行 ——
       「镜头为什么没跟上」和「角色为什么自己在走」都从这里读。 */
    if (info.autopilot?.enabled || camera?.locked) {
      rows.push(`<span class="hot">${camera?.locked ? "锁定" : "未锁"} · ${info.autopilot?.label ?? "手动"}</span>`);
    }
    if (morph?.playing) {
      rows.push(`<span class="hot">变形 ${morph.playing === "toBike" ? "人→车" : "车→人"} ${morph.phase} ${(morph.progress * 100).toFixed(0)}%</span>`);
    } else if (morph?.state === "bike") {
      const kmh = vehicle ? (Math.abs(vehicle.speed) * 3.6).toFixed(0) : "0";
      const radius = vehicle && Number.isFinite(vehicle.turnRadius)
        ? `${vehicle.turnRadius.toFixed(1)}m` : "直行";
      rows.push(`<span class="hot">摩托形态 ${kmh} km/h${vehicle?.boosting ? " · 抬头加速" : ""}</span>`);
      if (vehicle) {
        rows.push(`  转弯半径 ${radius} · 压弯 ${((vehicle.lean * 180) / Math.PI).toFixed(0)}° · 抬头 ${(vehicle.wheelie * 60).toFixed(0)}°`);
        const rpm = (Math.abs(vehicle.speed) / (2 * Math.PI * vehicle.wheelRadius)) * 60;
        rows.push(`  轮径 ${vehicle.wheelRadius.toFixed(2)}m · ${rpm.toFixed(0)} rpm`);
      }
    }
    if (vortex?.active) {
      rows.push(`<span class="hot">裂变重组 ${vortex.phase} ${(vortex.progress * 100).toFixed(0)}%</span>`);
    }
    rows.push(`<span class="k">fps    </span><span class="v">${this.fps.toFixed(0)}</span>`);
    rows.push(`<span class="k">speed  </span><span class="v">${character.speed.toFixed(2)} m/s</span>`);
    /* 坐标 + 腾空高度。加这一行是因为「招式到底把角色挪了多远」在截图里
       根本看不出来 —— speed 在松键之后就衰减到 0，抓到的永远是 0.00，
       没法判断跳跃期间移动输入有没有生效（carry 那个开关）。位置是累计量，
       抓到什么时候都还在。 */
    rows.push(
      `<span class="k">pos    </span><span class="v">` +
        `${character.position.x.toFixed(2)}, ${character.position.z.toFixed(2)}` +
        ` <span class="k">air</span> ${character.airLift.toFixed(2)}m</span>`
    );
    rows.push(`<span class="k">blend  </span><span class="v">${character.blend.toFixed(2)}</span>`);
    /* 韧性。调参必须看得到「还差几刀破防」—— 只看破防那一瞬间的结果，
       分不出「韧性刚好够」和「韧性高得离谱」，两者手感差很远。 */
    if (poise) {
      rows.push(
        `<span class="k">韧性   </span><span class="bar">${bar(poise.ratio)}</span>` +
          ` <span class="v">${Math.ceil(poise.value)}/${poise.max}</span>`
      );
    }
    if (enemyPoise) {
      rows.push(
        `<span class="k">敌韧性 </span><span class="bar">${bar(enemyPoise.ratio)}</span>` +
          ` <span class="v">${Math.ceil(enemyPoise.value)}/${Math.round(enemyPoise.max)}</span>` +
          ` <span class="k">${enemyPoise.kind}</span>`
      );
    }
    rows.push(
      `<span class="k">scale  </span><span class="v">×${character.modelScale.toFixed(3)}` +
        ` <span class="k">(raw ${character.rawHeight.toFixed(3)})</span></span>`
    );
    rows.push(`<span class="k">yawOff </span><span class="v">${character.modelYawOffset.toFixed(2)}</span>`);
    rows.push(`<span class="k">cam    </span><span class="v">${camera.yaw.toFixed(2)} / ${camera.pitch.toFixed(2)}</span>`);
    rows.push(`<span class="k">npr    </span><span class="${npr ? "hot" : "k"}">${npr ? "on" : "off"}</span>`);
    // 循环切场景时得能一眼看出现在在哪个场景，否则八个场景很容易数错
    if (scene) rows.push(`<span class="k">场景   </span><span class="v">${scene}</span>`);
    if (motionbricks) {
      const live = motionbricks.status === "live";
      rows.push(
        `<span class="k">MB     </span><span class="${live ? "hot" : "k"}">` +
          `${motionbricks.status}</span> <span class="v">${motionbricks.modeName}</span>`
      );
      if (live) {
        rows.push(
          `<span class="k">MB rt  </span><span class="v">${motionbricks.inferMs.toFixed(1)} ms</span>` +
            ` <span class="k">${motionbricks.provider.replace("ExecutionProvider", "")}</span>`
        );
      } else if (motionbricks.error) {
        rows.push(`<span class="k">MB err </span><span class="v">${motionbricks.error.slice(0, 34)}</span>`);
      }
    }
    rows.push("");
    const forced = character.animator.forced;
    rows.push(
      forced
        ? `<span class="k">clips (${clipNames.length})</span>  <span class="hot">预览 ${forced}</span>`
        : `<span class="k">clips (${clipNames.length})</span>`
    );

    const weights = character.animator.weights();
    if (!weights.length) rows.push(`<span class="k">  —</span>`);
    for (const [name, weight] of weights) {
      const label = name.length > 14 ? name.slice(-14) : name.padEnd(14, " ");
      rows.push(`<span class="v">${label}</span> <span class="bar">${bar(weight)}</span> ${weight.toFixed(2)}`);
    }

    // 一次性动作的播放进度 —— 用来读裁剪区间
    const shot = character.animator.oneShotInfo();
    if (shot) {
      rows.push("");
      rows.push(
        `<span class="k">shot   </span><span class="hot">${shot.name}</span> ` +
          `<span class="v">${shot.time.toFixed(2)}</span><span class="k">/${shot.duration.toFixed(2)}s</span>`
      );
    }

    this.element.innerHTML = rows.join("\n");
  }
}
