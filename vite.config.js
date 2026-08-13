import { resolve } from "node:path";
import { defineConfig } from "vite";

/**
 * 多页入口：游戏本体 + 资产预览页。
 *
 * 加预览页是因为**没法在游戏里看资产**：图生 3D 出来的模型好不好，
 * 只有渲出来才知道，而游戏本体有加载顺序、玩法状态、当前还有一个
 * 未完成的敌人重构挡着。资产管线需要一个和玩法无关的独立观察窗口，
 * 这样"模型本身有问题"和"接线有问题"能分开定位。
 *
 * 之前一直没有 vite.config —— 默认单入口。加了这个文件之后
 * index.html 仍然是默认入口，行为不变。
 */
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        weapon: resolve(import.meta.dirname, "weapon-preview.html"),
        /* 两个工作台。**各自一个端口跑**（见 package.json 的 lab:vfx / lab:motion）——
           在主游戏端口上开的话，别人改主游戏时 vite 热更新会把正在检查的
           页面刷掉，检查到一半就没了。构建入口仍然列在这里，
           这样它们跟着一起产出，可以直接扔到静态服务器上给别人看。 */
        vfxlab: resolve(import.meta.dirname, "vfx-lab.html"),
        motionlab: resolve(import.meta.dirname, "motion-lab.html"),
      },
    },
  },
});
