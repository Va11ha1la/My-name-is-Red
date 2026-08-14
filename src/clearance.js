/**
 * 终章通关大结算。
 *
 * 战役打完才出现：铺满屏幕的「通关成功！」+ 加权总分。
 * 分数来自 campaign.clearance()，这里只负责把数字砸到脸上。
 */

function padScore(n) {
  return String(Math.max(0, Math.floor(n))).padStart(6, "0");
}

export class ClearanceScreen {
  constructor(host) {
    this.root = document.createElement("div");
    this.root.id = "clearance";
    this.root.innerHTML =
      `<div class="clearance-veil"></div>` +
      `<div class="clearance-copy">` +
        `<small>CAMPAIGN CLEAR</small>` +
        `<em>通关成功！</em>` +
        `<strong data-score>000000</strong>` +
        `<span data-detail></span>` +
        `<i>按 Enter 再走一遭</i>` +
      `</div>`;
    host.appendChild(this.root);
    this.scoreEl = this.root.querySelector("[data-score]");
    this.detailEl = this.root.querySelector("[data-detail]");
    this.open = false;
    this._from = 0;
    this._to = 0;
    this._t0 = 0;
    this._raf = 0;
  }

  show(report) {
    const score = Math.max(0, Math.floor(report?.score ?? 0));
    const ride = report?.rideMaxHp
      ? `${Math.round(report.rideHp)} / ${Math.round(report.rideMaxHp)}`
      : "—";
    this.detailEl.textContent =
      `朱律连击 ${report?.comboSum ?? 0}` +
      ` · 幽灵行者 ${report?.parkourRank ?? "—"}` +
      ` · 炼狱机道 ${ride}`;
    this.root.classList.add("on");
    document.body.classList.add("clearance-open");
    this.open = true;
    this._from = 0;
    this._to = score;
    this._t0 = performance.now();
    this.scoreEl.textContent = padScore(0);
    cancelAnimationFrame(this._raf);
    const tick = (now) => {
      const t = Math.min(1, (now - this._t0) / 1600);
      const eased = 1 - (1 - t) ** 3;
      this.scoreEl.textContent = padScore(this._from + (this._to - this._from) * eased);
      if (t < 1) this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  hide() {
    if (!this.open && !this.root.classList.contains("on")) return;
    cancelAnimationFrame(this._raf);
    this.open = false;
    this.root.classList.remove("on");
    document.body.classList.remove("clearance-open");
  }
}
