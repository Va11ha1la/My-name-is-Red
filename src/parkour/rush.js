import * as THREE from "three";
import { TRACK } from "./chart.js";

export const RUSH_VISUALS = Object.freeze({
  airSpacing: 1.9,
  groundSpacing: 1.45,
  runIntensity: 0.13,
  actionIntensity: 0.21,
});

/* 无尽模式的速度线窗口。线分布在一个 RUSH_WINDOW 长的窗口里，
   落后镜头 RUSH_BEHIND 米（雾近端 40m 之外、追尾镜头画面之外）的线
   循环回窗口前端 —— 回到前端时离角色 ≥ 230m，还在雾远端 190m 之外，
   永远只在看不见的地方换位。 */
const RUSH_WINDOW = 300;
const RUSH_BEHIND = 70;

/* 固定种子：速度线也是场景构图的一部分，刷新后不能随机换位置。 */
function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 跑酷速度线。
 *
 * 参考视频里的白线不是贴在屏幕上的放射贴图，而是随着场景透视掠过的短线。
 * 这里也把线真正放进赛道空间：角色前进时它们自然从消失点向画面边缘
 * 扫过，镜头侧倾后还会和场景一起倾斜，不需要另外同步二维动画。
 *
 * 无尽模式下线活在滑动窗口里（见 RUSH_WINDOW 的注释）：落后镜头的线
 * 循环到雾外的最前端，玩家跑多远速度线就跟着铺多远，而且永远看不到
 * 任何一条线"原地换位"。
 */
export class ParkourRush {
  constructor(scene, track, overlay = null) {
    this.overlay = overlay;
    this.intensity = 0;
    this.impulse = 0;
    this.endless = !!track.chart?.endless;
    this.routePoint = track.routePoint ?? null;
    /* 有限赛道窗口 = 整条赛道，一次性铺满（和旧版一致）；无尽用滑动窗口。 */
    this.span = this.endless ? RUSH_WINDOW : track.total;

    const random = mulberry32(0x47524f57); // "GROW"
    /* 约每 1.9m 一条。相机雾区里实际同时可见 45~70 条，经过透视裁切后
       屏幕上留下十几条，接近参考视频；原来的每 3.2m 一条实拍明显偏稀。 */
    const count = Math.max(360, Math.ceil(track.total / RUSH_VISUALS.airSpacing));
    this.airLines = [];
    for (let i = 0; i < count; i += 1) {
      /* 线集中在两侧墙和上方，正中视线留给障碍。越靠画面边缘，透视速度越强。 */
      const side = random() < 0.5 ? -1 : 1;
      this.airLines.push({
        x: side * (TRACK.width / 2 - 0.18 - random() * 1.05),
        y: 0.55 + random() * (TRACK.wallHeight - 0.95),
        z0: random() * this.span,
        length: 1.25 + random() * 5.0,
        red: random() < 0.14,
      });
    }

    /* The aerial streaks sell walls and overhead masses, but the source also
       has a fast layer skimming directly beneath the runner. Keep this as a
       separate depth-tested mesh so floor streaks cannot draw through walls. */
    const groundCount = Math.max(190, Math.ceil(track.total / RUSH_VISUALS.groundSpacing));
    this.groundLineParams = [];
    for (let i = 0; i < groundCount; i += 1) {
      const side = random() < 0.5 ? -1 : 1;
      this.groundLineParams.push({
        x: side * (1.65 + random() * (TRACK.visualWidth / 2 - 1.95)),
        y: 0.035,
        z0: random() * this.span,
        length: 1.8 + random() * 5.8,
        red: random() < 0.12,
      });
    }

    const paper = new THREE.Color(0xf2efe9);
    const red = new THREE.Color(0xe0301e);
    const charcoal = new THREE.Color(0x282522);
    const startPoint = new THREE.Vector3();
    const endPoint = new THREE.Vector3();
    const airPositions = new Float32Array(count * 2 * 3);
    const airColors = new Float32Array(count * 2 * 3);
    const groundPositions = new Float32Array(groundCount * 2 * 3);
    const groundColors = new Float32Array(groundCount * 2 * 3);

    /** 把全部线按当前世界位置写进顶点缓冲。循环回收后也要重写。 */
    this.writeLines = () => {
      for (let i = 0; i < this.airLines.length; i += 1) {
        const line = this.airLines[i];
        const endZ = this.endless ? line.z + line.length
          : Math.min(track.total, line.z + line.length);
        const p = i * 6;
        if (this.routePoint) {
          this.routePoint(line.x, line.y, line.z, startPoint);
          this.routePoint(line.x, line.y, endZ, endPoint);
        } else {
          startPoint.set(line.x, line.y, line.z);
          endPoint.set(line.x, line.y, endZ);
        }
        airPositions[p] = startPoint.x;
        airPositions[p + 1] = startPoint.y;
        airPositions[p + 2] = startPoint.z;
        airPositions[p + 3] = endPoint.x;
        airPositions[p + 4] = endPoint.y;
        airPositions[p + 5] = endPoint.z;
        const color = line.red ? red : paper;
        for (let v = 0; v < 2; v += 1) {
          airColors[p + v * 3] = color.r;
          airColors[p + v * 3 + 1] = color.g;
          airColors[p + v * 3 + 2] = color.b;
        }
      }
      for (let i = 0; i < this.groundLineParams.length; i += 1) {
        const line = this.groundLineParams[i];
        const endZ = this.endless ? line.z + line.length
          : Math.min(track.total, line.z + line.length);
        const p = i * 6;
        if (this.routePoint) {
          this.routePoint(line.x, line.y, line.z, startPoint);
          this.routePoint(line.x, line.y, endZ, endPoint);
        } else {
          startPoint.set(line.x, line.y, line.z);
          endPoint.set(line.x, line.y, endZ);
        }
        groundPositions[p] = startPoint.x;
        groundPositions[p + 1] = startPoint.y;
        groundPositions[p + 2] = startPoint.z;
        groundPositions[p + 3] = endPoint.x;
        groundPositions[p + 4] = endPoint.y;
        groundPositions[p + 5] = endPoint.z;
        const color = line.red ? red : charcoal;
        for (let v = 0; v < 2; v += 1) {
          groundColors[p + v * 3] = color.r;
          groundColors[p + v * 3 + 1] = color.g;
          groundColors[p + v * 3 + 2] = color.b;
        }
      }
    };

    for (const line of this.airLines) line.z = line.z0;
    for (const line of this.groundLineParams) line.z = line.z0;
    this.writeLines();

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(airPositions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(airColors, 3));
    const material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      /* 参考视频里的线始终压在轮廓上；关掉深度测试也避免它们钻进厚墙后消失。 */
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.lines = new THREE.LineSegments(geometry, material);
    this.lines.name = "parkour-speed-lines";
    this.lines.renderOrder = 20;
    this.lines.frustumCulled = false;
    scene.add(this.lines);

    const groundGeometry = new THREE.BufferGeometry();
    groundGeometry.setAttribute("position", new THREE.BufferAttribute(groundPositions, 3));
    groundGeometry.setAttribute("color", new THREE.BufferAttribute(groundColors, 3));
    const groundMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: true,
    });
    this.groundLines = new THREE.LineSegments(groundGeometry, groundMaterial);
    this.groundLines.name = "parkour-ground-rush-lines";
    this.groundLines.renderOrder = 3;
    this.groundLines.frustumCulled = false;
    scene.add(this.groundLines);
  }

  /** 落后镜头的线循环回窗口前端（无尽模式）。 */
  #recycle(distance) {
    let moved = false;
    for (const line of this.airLines) {
      while (line.z < distance - RUSH_BEHIND) { line.z += RUSH_WINDOW; moved = true; }
    }
    for (const line of this.groundLineParams) {
      while (line.z < distance - RUSH_BEHIND) { line.z += RUSH_WINDOW; moved = true; }
    }
    if (moved) this.writeLines();
  }

  reset() {
    this.intensity = 0;
    this.impulse = 0;
    this.lines.material.opacity = 0;
    this.groundLines.material.opacity = 0;
    /* R 重开后角色回到 0m：窗口内所有线回到各自的窗口起始位，
       否则线还留在几千米外，前半程一条速度线都没有。 */
    if (this.endless) {
      for (const line of this.airLines) line.z = line.z0;
      for (const line of this.groundLineParams) line.z = line.z0;
      this.writeLines();
    }
    if (this.overlay) {
      this.overlay.style.setProperty("--rush", "0");
      this.overlay.style.setProperty("--hit", "0");
    }
  }

  burst(strength = 0.5) {
    this.impulse = Math.min(1, this.impulse + strength);
  }

  update(runner, dt, cameraFx) {
    if (this.endless) this.#recycle(runner.distance);

    /* 普通奔跑保留一点点环境掠线；墙跑时迅速顶满，落地比进墙慢，形成余韵。 */
    let target = RUSH_VISUALS.runIntensity;
    if (runner.pose === "jump" || runner.pose === "slide") target = RUSH_VISUALS.actionIntensity;
    if (runner.pose === "wall") target = 1;
    if (runner.pose === "wallExit") target = 0.52;
    target = Math.max(target, (cameraFx?.burstBlend ?? 0) * 0.88);
    target = Math.max(target, this.impulse);
    const speed = target > this.intensity ? 10 : 3.8;
    this.intensity += (target - this.intensity) * (1 - Math.exp(-speed * dt));

    const wallEnvelope = cameraFx?.wallBlend ?? 0;
    this.lines.material.opacity = 0.06 + 0.78 * Math.pow(this.intensity, 1.35);
    this.groundLines.material.opacity = 0.09 + 0.43 * Math.pow(this.intensity, 0.85);
    if (this.overlay) {
      const edge = Math.max(0, (Math.max(
        wallEnvelope,
        (cameraFx?.burstBlend ?? 0) * 0.62,
        this.impulse * 0.7
      ) - 0.08) / 0.92);
      this.overlay.style.setProperty("--rush", edge.toFixed(3));
      this.overlay.style.setProperty("--hit", Math.pow(this.impulse, 1.7).toFixed(3));
    }
    this.impulse *= Math.exp(-6.5 * dt);
  }
}
