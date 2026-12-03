#!/usr/bin/env bash
# Folio 桌面前后端联合调试启动器（Git Bash）
#
# 等价于 `npx tauri dev`：Tauri CLI 会先执行 tauri.conf.json 的
# beforeDevCommand（npm run dev，起 Vite），再编译并启动 Rust/Tauri 窗口。
# 本脚本只补三件事：
#   1. 启动前检查 node_modules / 单实例残留 / 5173 端口占用；
#   2. 默认给 WebView2 打开 CDP 调试端口 9223（FOLIO_NO_CDP=1 可关，FOLIO_CDP_PORT 可改）；
#   3. 默认 RUST_BACKTRACE=1。
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  echo "[dev] 缺少 node_modules，请先执行 npm install" >&2
  exit 1
fi

# Tauri 单实例插件：旧进程在跑时，新进程只转发参数然后退出（CLAUDE.md 已知坑）
for p in folio-app.exe Folio.exe; do
  if tasklist //FI "IMAGENAME eq $p" 2>/dev/null | grep -qi "$p"; then
    echo "[dev][warn] 检测到 $p 正在运行：单实例会让新进程转发参数后退出，请先关掉旧窗口。" >&2
  fi
done

# vite.config.ts 固定 port 5173 + strictPort，被占用时 Vite 会直接失败
if netstat -ano 2>/dev/null | grep -E ':5173[[:space:]]' | grep -qi 'LISTENING'; then
  echo "[dev][warn] 端口 5173 已被占用，Vite 无法启动，请先结束占用进程。" >&2
fi

# CDP 端口：CLAUDE.md 调试窗口约定的 9223；已有自定义参数时尊重用户设置
if [ -z "${WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:-}" ] && [ -z "${FOLIO_NO_CDP:-}" ]; then
  CDP_PORT="${FOLIO_CDP_PORT:-9223}"
  export WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=${CDP_PORT}"
  echo "[dev] WebView2 CDP 调试端口: ${CDP_PORT}"
fi
export RUST_BACKTRACE="${RUST_BACKTRACE:-1}"

echo "[dev] 启动 Vite + Tauri（Rust 改动自动重编译重启，前端走 HMR）..."
exec npx tauri dev "$@"