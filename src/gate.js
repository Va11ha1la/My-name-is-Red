import * as THREE from "three";
import { PALETTE } from "./stage.js";

/**
 * 出口。
 *
 * ── 原来这里是「肉鸽的祝福门」，现在只是出口 ──
 * 上一版一次升起三扇门、各挂一个祝福字形，走进哪扇就选哪个祝福。
 * 线性化之后没有祝福也没有分支 —— 一关一个出口，走进去就是下一关。
 * 三选一的语义整个退场，但**门这个物件留下**：它已经解决了「怎么让玩家
 * 知道该往哪走」，而且长在场景里意味着「离场」和「走位」仍然是同一个动作，
 * 比弹一个"按 Enter 继续"的框好得多。
 *
 * ── 为什么程序化生成，不用现成的 torii.glb ──
 * 门是 UI。UI 在八个场景里必须**一模一样**，玩家才能一眼认出来。
 * 用场景资产的话，鸟居废墟里到处都是鸟居，门会直接消失在背景里；
 * 而且每个场景 props 里有什么不一样，门还得跟着换。
 * 程序化的两柱一梁 + 朱红帷幕，二十行、无异步、八个场景完全一致。
 *
 * 门**不做碰撞体**：玩家要能走进去，那就是触发条件。
 */

const POST_HALF = 1.1;      // 两柱间的半距
const HEIGHT = 3.0;
/* 走到这个距离就算进门。
   1.8 太苛刻：玩家被夹在边界上（半径 12.55）时，1.8m 只对应 ±8° 的弧，
   门的正面宽度才 2.2m，等于要玩家精确对准一条缝。2.2 给到 ±10°，
   仍然需要「朝着门走」这个意图，但不会因为差半步而进不去。 */
const ENTER_DIST = 2.2;
const RISE_TIME = 0.7;
const SUNK = 3.6;           // 未升起时埋在地下的深度

/**
 * 门楣上的字。
 *
 * 肉鸽版这里是祝福字形（力/迅/血/远），四选一全靠它区分。现在只有一个出口，
 * 字换成**下一关的去向**（「进」，或终局的「终」）—— 做成贴图而不是几何形状，
 * 理由和当初一样：抽象图标要教，汉字不用。
 */
function glyphTexture(char) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e0301e";
  ctx.font = "700 96px 'Songti SC', 'SimSun', 'Noto Serif CJK SC', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(char, 64, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function buildGate(glyph) {
  const group = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: PALETTE.STONE, roughness: 0.9, metalness: 0 });

  for (const sign of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.19, HEIGHT, 10), stone);
    post.position.set(sign * POST_HALF, HEIGHT / 2, 0);
    post.castShadow = true;
    group.add(post);
  }

  const lintel = new THREE.Mesh(new THREE.BoxGeometry(POST_HALF * 2 + 0.7, 0.24, 0.34), stone);
  lintel.position.y = HEIGHT + 0.1;
  lintel.castShadow = true;
  group.add(lintel);

  /* 朱红帷幕：门「是活的、可以进」的唯一提示。
     depthWrite 关掉 —— 半透明面片写深度会让 npr.js 的深度边缘检测
     在它周围描一圈假轮廓。 */
  const veil = new THREE.Mesh(
    new THREE.PlaneGeometry(POST_HALF * 2, HEIGHT - 0.3),
    new THREE.MeshBasicMaterial({
      color: PALETTE.RED,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  veil.position.y = (HEIGHT - 0.3) / 2;
  group.add(veil);

  const glyphMat = new THREE.MeshBasicMaterial({
    map: glyphTexture(glyph),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const glyphMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), glyphMat);
  glyphMesh.position.y = HEIGHT + 0.75;
  group.add(glyphMesh);

  return { group, materials: [stone, veil.material, glyphMat] };
}

export class ExitField {
  constructor(threeScene) {
    this.threeScene = threeScene;
    this.group = new THREE.Group();
    this.group.name = "gates";
    threeScene.add(this.group);
    this.gates = [];
    this.open = false;
    this.rise = 0;
  }

  /**
   * 清场之后调用一次。
   *
   * ── 只升**一扇** ──
   * 肉鸽版按 exits 的长度升 2~3 扇。线性关卡没有分支，多升的门会读成
   * "还有别的路"，那是假的。取 exits 的第一个方位当出口 ——
   * 场景 spec 里那些 bearing 是绕开了柱子和断墙实测过的空档，直接复用。
   *
   * @param label 门楣上的字。终局那关传「终」，其余传「进」。
   */
  present(stage, label = "进") {
    this.clear();
    const exits = stage.spec.exits ?? [];
    if (!exits.length) {
      this.open = false;
      return;
    }
    const anchor = stage.edgeAnchor(exits[0].bearing);
    const built = buildGate(label);
    built.group.position.set(anchor.x, anchor.y - SUNK, anchor.z);
    built.group.rotation.y = anchor.yaw;
    this.group.add(built.group);
    this.gates.push({ ...built, label, anchor });
    this.open = true;
    this.rise = 0;
  }

  clear() {
    for (const gate of this.gates) {
      this.group.remove(gate.group);
      gate.group.traverse((o) => {
        if (o.isMesh) o.geometry?.dispose();
      });
      for (const m of gate.materials) {
        m.map?.dispose();
        m.dispose();
      }
    }
    this.gates.length = 0;
    this.open = false;
    this.rise = 0;
  }

  /**
   * @returns 走进出口了没有（true / false）。
   *          升起动画没放完之前不判定 —— 否则清场瞬间恰好站在门口会被直接吸走。
   */
  update(dt, playerPos) {
    if (!this.open) return false;

    if (this.rise < 1) {
      this.rise = Math.min(1, this.rise + dt / RISE_TIME);
      // 缓出：起步快、临门一脚慢，读起来是「顶开石头升上来」
      const k = 1 - (1 - this.rise) ** 3;
      for (const gate of this.gates) {
        gate.group.position.y = gate.anchor.y - SUNK * (1 - k);
      }
      return false;
    }

    for (const gate of this.gates) {
      const d = Math.hypot(playerPos.x - gate.anchor.x, playerPos.z - gate.anchor.z);
      if (d < ENTER_DIST) return true;
    }
    return false;
  }

  /** 离玩家最近的出口（用来在 HUD 上提示）。 */
  nearest(playerPos, radius = 5.5) {
    let best = null;
    let bestDist = radius;
    for (const gate of this.gates) {
      const d = Math.hypot(playerPos.x - gate.anchor.x, playerPos.z - gate.anchor.z);
      if (d < bestDist) {
        bestDist = d;
        best = gate;
      }
    }
    return best;
  }

  dispose() {
    this.clear();
    this.threeScene.remove(this.group);
  }
}
