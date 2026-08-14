import * as THREE from "three";
import { PALETTE } from "./stage.js";
import { createBlackHoleTexture } from "./blackhole.js";
import { createShadertoyPortalMaterial } from "./shadertoytransitions.js";

/**
 * 清场出口。
 *
 * 旧版是两柱一梁的「门」；现在换成圆形事件视界。它仍然是一关一个、仍然放在
 * 场景 spec 验证过的出口方位，所以没有改动任何关卡拓扑。变化只在表达：
 *   blackhole —— 竖直事件视界，玩家走近后被吸入；
 *   fall      —— 地面裂隙，玩家踩入后和镜头一起下坠。
 *
 * 门是 UI：八个场景里轮廓、颜色和开启节奏必须一致，玩家清场后才能一眼知道
 * 「现在该去哪里」。章节差异交给 variant，只改内部流场，不改交互规则。
 * 地面洞直接运行 shadertoy.com/view/MfVfz3 的 99 步隧道程序；只做了 Three.js
 * uniform/局部 UV 适配与圆形裁切。完整署名和许可见 THIRD_PARTY_SHADERS.md。
 */

// edgeAnchor 在几何边界上，而角色胶囊会被 resolve 留出约 2.4m 安全边距。
// 入口半径必须覆盖这段距离，否则玩家明明贴着边缘仍永远差半步进不去。
const ENTER_DIST = 3.25;
const RISE_TIME = 0.82;
const SUNK = 2.8;

function glyphTexture(char) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e0301e";
  ctx.font = "700 92px 'Songti SC', 'SimSun', 'Noto Serif CJK SC', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(char, 64, 67);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function portalProfile({ mode = "blackhole", variant = "warp" } = {}) {
  if (mode === "schwarzschild" || mode === "ride") return null;
  return {
    key: `${mode}:${variant}`,
    source: mode === "fall" ? "cable" : variant,
    fireTint: mode === "fall" && variant === "fire",
  };
}

function sourcePortalMaterial(profile) {
  const material = createShadertoyPortalMaterial(profile.source);
  if (profile.fireTint) {
    material.uniforms.uRed.value.setHex(0xf03a1e);
    material.uniforms.uRedDark.value.setHex(0x5f0904);
  }
  return material;
}

function isSoftwareRenderer(renderer) {
  try {
    const gl = renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
    return /swiftshader|llvmpipe|software/i.test(name);
  } catch {
    return false;
  }
}

function buildPortal(glyph, {
  mode = "blackhole",
  variant = "warp",
  action,
  blackHoleEffect = null,
  sourceMaterial = null,
  sourcePortalKey = null,
} = {}) {
  const group = new THREE.Group();
  const portalRoot = new THREE.Group();
  const isFall = mode === "fall";
  const isSchwarzschild = mode === "schwarzschild";
  if (isSchwarzschild) {
    const portalMaterial = new THREE.MeshBasicMaterial({
      map: blackHoleEffect.texture,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const surface = new THREE.Mesh(new THREE.CircleGeometry(0.5, 128), portalMaterial);
    surface.name = "schwarzschild-event-horizon";
    surface.renderOrder = -2;
    portalRoot.add(surface);
    group.add(portalRoot);
    group.userData.exitPortal = true;
    return {
      group,
      portalRoot,
      portalMaterial,
      surface,
      blackHoleEffect,
      materials: [portalMaterial],
      mode,
      variant,
      embedded: true,
      action: action || "走入事件视界 · 下一关",
    };
  }
  portalRoot.position.y = isFall ? 0.08 : 1.58;
  if (isFall) portalRoot.rotation.x = -Math.PI / 2;
  group.add(portalRoot);

  // 清场后看见的洞口本身就是对应的 ShaderToy，不再挂一张近似噪声皮。
  // fall 始终用 MfVfz3 隧道算法，仅按章节调红色温度；普通裂隙直接用 variant。
  const profile = portalProfile({ mode, variant });
  const portalMaterial = sourceMaterial || sourcePortalMaterial(profile);
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 3.1, 1, 1), portalMaterial);
  surface.renderOrder = 5;
  portalRoot.add(surface);

  const ringMaterial = new THREE.MeshBasicMaterial({
    color: PALETTE.RED,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.37, 0.055, 10, 72), ringMaterial);
  portalRoot.add(ring);

  const echoMaterial = new THREE.MeshBasicMaterial({
    color: PALETTE.STONE,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const echo = new THREE.Mesh(new THREE.TorusGeometry(1.58, 0.018, 8, 72), echoMaterial);
  portalRoot.add(echo);

  /* 地面洞给一束很薄的竖向朱光：远处先看见方向，走近才看见洞口细节。
     黑洞本身不发这根光柱，竖直圆环已经能从竞技场另一端读出来。 */
  let beacon = null;
  let beaconMaterial = null;
  if (isFall) {
    beaconMaterial = new THREE.MeshBasicMaterial({
      color: PALETTE.RED,
      transparent: true,
      opacity: 0.075,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 1.3, 6.0, 24, 1, true), beaconMaterial);
    beacon.position.y = 3;
    group.add(beacon);
  }

  const glyphMaterial = new THREE.SpriteMaterial({
    map: glyphTexture(glyph),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const glyphSprite = new THREE.Sprite(glyphMaterial);
  glyphSprite.position.y = isFall ? 2.55 : 3.55;
  glyphSprite.scale.set(0.82, 0.82, 1);
  group.add(glyphSprite);

  group.userData.exitPortal = true;
  return {
    group,
    portalRoot,
    portalMaterial,
    ring,
    echo,
    beacon,
    glyphSprite,
    materials: [portalMaterial, ringMaterial, echoMaterial, glyphMaterial, beaconMaterial].filter(Boolean),
    sourcePortalKey,
    mode,
    variant,
    action: action || (isFall ? "跃入裂隙 · 下一关" : "走入黑洞 · 下一关"),
  };
}

export class ExitField {
  constructor(threeScene, renderer) {
    this.threeScene = threeScene;
    this.renderer = renderer;
    this.group = new THREE.Group();
    this.group.name = "gates";
    threeScene.add(this.group);
    this.gates = [];
    this.open = false;
    this.rise = 0;
    this.time = 0;
    this._entry = new THREE.Vector3();
    this.preparedBlackHole = null;
    this.preparedPortals = new Map();
  }

  /** 在主渲染器上下文里把所有会出现的世界空间洞口一次编译完。 */
  async prewarmPortals(camera, renderTarget, exits = []) {
    const probe = new THREE.Group();
    const geometry = new THREE.PlaneGeometry(2, 2);
    for (const options of exits) {
      const profile = portalProfile(options);
      if (!profile || this.preparedPortals.has(profile.key)) continue;
      const material = sourcePortalMaterial(profile);
      this.preparedPortals.set(profile.key, material);
      probe.add(new THREE.Mesh(geometry, material));
    }
    if (!probe.children.length) {
      geometry.dispose();
      return;
    }
    this.renderer.setRenderTarget(renderTarget);
    const compiling = this.renderer.compileAsync(probe, camera, this.threeScene);
    this.renderer.setRenderTarget(null);
    try {
      await compiling;
    } finally {
      geometry.dispose();
      probe.clear();
    }
  }

  /** 在首屏 loading 尚未揭幕时编译 200 步曲线积分和完整 bloom 链。 */
  prepare(options = {}) {
    if (options.mode !== "schwarzschild" || this.preparedBlackHole || !this.renderer) return;
    const requested = new URLSearchParams(location.search).get("blackHoleQuality");
    const automated = typeof navigator !== "undefined" &&
      (navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent));
    const software = !requested && (automated || isSoftwareRenderer(this.renderer));
    const quality = requested || (automated ? "headless" : software ? "low" : "medium");
    this.preparedBlackHole = createBlackHoleTexture(this.renderer, {
      preset: options.preset || "broadDisk",
      quality,
      size: quality === "high" ? 640 : automated ? 96 : software ? 256 : quality === "low" ? 384 : 512,
      bloom: 1,
    });
    if (software) console.info(
      automated
        ? "[blackhole] 自动化软件光栅：96px / 48 steps"
        : "[blackhole] 软件光栅：保留曲线积分，降至 256px / 120 steps"
    );
    this.preparedBlackHole.update(0);
  }

  present(stage, label = "进", options = {}) {
    this.clear();
    const exits = stage.spec.exits ?? [];
    if (!exits.length) return;

    const landmark = options.landmark ? stage.landmark?.(options.landmark) : null;
    const bearing = landmark?.bearing ?? exits[0].bearing;
    const anchor = stage.edgeAnchor(bearing);
    let blackHoleEffect = null;
    if (options.mode === "schwarzschild") {
      this.prepare(options);
      blackHoleEffect = this.preparedBlackHole;
      this.preparedBlackHole = null;
    }
    const profile = portalProfile(options);
    const sourceMaterial = profile
      ? (this.preparedPortals.get(profile.key) || sourcePortalMaterial(profile))
      : null;
    if (profile) this.preparedPortals.delete(profile.key);
    const built = buildPortal(label, {
      ...options,
      blackHoleEffect,
      sourceMaterial,
      sourcePortalKey: profile?.key ?? null,
    });
    built.group.position.set(anchor.x, anchor.y - (built.embedded ? 0 : SUNK), anchor.z);
    if (built.embedded && landmark) {
      /* group 仍在可行走边缘，供触发判定和自动测试使用；真正的视界是它的子节点，
         精确平移到大红环中心。这样玩家先走到平台边，再被吸出边界穿进远处红环。 */
      built.portalRoot.position.copy(landmark.position).sub(built.group.position);
      built.portalRoot.quaternion.copy(landmark.quaternion);
      if (landmark.planeAxis === "x") {
        built.portalRoot.quaternion.multiply(
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
        );
      }
      built.portalDiameter = landmark.portalDiameter;
      built.portalRoot.scale.setScalar(landmark.portalDiameter * 0.025);
    } else {
      built.group.rotation.y = anchor.yaw;
      built.group.scale.setScalar(0.12);
    }
    this.group.add(built.group);
    this.gates.push({ ...built, label, anchor, triggered: false });
    this.open = true;
    this.rise = 0;
    this.time = 0;
  }

  clear() {
    for (const gate of this.gates) {
      this.group.remove(gate.group);
      gate.group.traverse((object) => {
        if (object.isMesh) object.geometry?.dispose();
      });
      for (const material of gate.materials) {
        if (gate.sourcePortalKey && material === gate.portalMaterial) {
          // 保留已编译的程序供后续同配色洞口复用；只拆本关的几何和 UI 材质。
          this.preparedPortals.set(gate.sourcePortalKey, material);
          continue;
        }
        // Schwarzschild 输出贴图属于它自己的 render target；由 effect.dispose()
        // 统一释放，避免材质与离屏管线重复销毁同一张 GPU 纹理。
        if (!gate.blackHoleEffect) material.map?.dispose();
        material.dispose();
      }
      gate.blackHoleEffect?.dispose();
    }
    this.gates.length = 0;
    this.open = false;
    this.rise = 0;
    this.time = 0;
  }

  #step(dt, playerPos, allowEnter) {
    if (!this.open) return null;
    this.time += dt;

    if (this.rise < 1) {
      this.rise = Math.min(1, this.rise + dt / RISE_TIME);
    }
    const k = 1 - (1 - this.rise) ** 3;

    for (const gate of this.gates) {
      if (gate.embedded) {
        // 真机继续动画；自动化的 48-step 软件光栅版本在吸入开始后冻结最后一帧，
        // 否则它和全屏转场同时跑会把状态机的 0.9 秒拖成几十秒。
        if (!gate.triggered || gate.blackHoleEffect.stepCount > 48) {
          gate.blackHoleEffect.update(this.time);
        }
        gate.portalMaterial.opacity = k;
        gate.portalRoot.scale.setScalar(gate.portalDiameter * (0.025 + 0.975 * k));
      } else {
        gate.group.position.y = gate.anchor.y - SUNK * (1 - k);
        gate.group.scale.setScalar(0.12 + k * 0.88);
        if (gate.portalMaterial.uniforms.uTime) gate.portalMaterial.uniforms.uTime.value = this.time;
        if (gate.portalMaterial.uniforms.iTime) gate.portalMaterial.uniforms.iTime.value = this.time;
        gate.portalMaterial.uniforms.uOpen.value = k;
        gate.ring.rotation.z = this.time * (gate.mode === "fall" ? -0.62 : 0.42);
        gate.echo.rotation.z = -this.time * 0.24;
        gate.ring.material.opacity = 0.68 + Math.sin(this.time * 2.6) * 0.18;
      }
      if (gate.beacon) gate.beacon.material.opacity = (0.055 + Math.sin(this.time * 1.8) * 0.018) * k;
      if (gate.glyphSprite) gate.glyphSprite.material.opacity = k * (0.72 + Math.sin(this.time * 2.1) * 0.18);
    }

    if (!allowEnter || this.rise < 1) return null;
    for (const gate of this.gates) {
      if (gate.triggered) continue;
      const d = Math.hypot(playerPos.x - gate.anchor.x, playerPos.z - gate.anchor.z);
      if (d < ENTER_DIST) {
        gate.triggered = true;
        return gate;
      }
    }
    return null;
  }

  /** 推进开启动画并在玩家进入时返回那一个 portal。 */
  update(dt, playerPos) {
    return this.#step(dt, playerPos, true);
  }

  /** 进入演出已经接管判定后，只让 portal 自己继续运动。 */
  animate(dt, playerPos) {
    this.#step(dt, playerPos, false);
  }

  entryPose(gate) {
    if (!gate) return null;
    gate.portalRoot.updateWorldMatrix(true, false);
    gate.portalRoot.getWorldPosition(this._entry);
    return {
      position: this._entry.clone(),
      yaw: gate.anchor.yaw,
      mode: gate.mode,
      variant: gate.variant,
      action: gate.action,
    };
  }

  /** 验证用：第一扇已经升起的门的落脚点。调用方把角色挪过去，
   *  剩下的进门判定仍走 update() 那条正常路径。 */
  debugEntryPose() {
    const gate = this.gates.find((g) => !g.triggered) ?? this.gates[0];
    return gate ? this.entryPose(gate) : null;
  }

  nearest(playerPos, radius = 7.5) {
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
    this.preparedBlackHole?.dispose();
    this.preparedBlackHole = null;
    for (const material of this.preparedPortals.values()) material.dispose();
    this.preparedPortals.clear();
    this.threeScene.remove(this.group);
  }
}
