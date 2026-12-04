import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// 版本注入优先级（2026-12-03 纯三段改造）：
//   ① FOLIO_VERSION 环境变量（显式指定，可用于演练/覆盖）
//   ② tauri.conf.json 的三段号：build 用正式号，serve 用 `${confVersion}-dev`
// 基线取自 tauri.conf.json，避免两处硬编码打架（界面不许说谎同款思路）。
const confVersion: string = JSON.parse(
  readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).version;

// Tauri 期望的固定端口配置（src-tauri/tauri.conf.json devUrl 对应）
export default defineConfig(({ command }) => {
  const appVersion = process.env.FOLIO_VERSION ?? (command === "serve" ? `${confVersion}-dev` : confVersion);

  return {
    define: {
      __FOLIO_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [solid()],
    clearScreen: false,
    server: {
      port: 5173,
      strictPort: true,
      // Cargo workspace 的 target/ 在 source/ 下（不是 src-tauri/target）；编译时
      // folio_app_lib.dll 等产物会被 Vite watcher 命中并报 EBUSY，必须一并忽略。
      watch: { ignored: ["**/src-tauri/**", "**/target/**"] },
    },
    build: {
      target: "es2022",
      sourcemap: false, // P3：生产不带 .map（安装包更小、杀软扫描更轻）
      rollupOptions: {
        output: {
          // P0-2：CM6 及配套合并为单 chunk（EditorPane 已 lazy，仅首次编辑时加载）
          manualChunks: {
            codemirror: [
              "@codemirror/lang-markdown",
              "@codemirror/view",
              "@codemirror/state",
              "@codemirror/commands",
              "@codemirror/language",
              "@codemirror/search",
              "@codemirror/autocomplete",
              "@codemirror/lint",
            ],
          },
        },
      },
    },
  };
});
