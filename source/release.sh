#!/usr/bin/env bash
# 本地打包便捷脚本（2026-12-03 纯三段改造）：
# 不再发第四段、不再给安装包改名；正式发布走 CI 的 tag → release.yml。
# 用法：./release.sh [透传给 tauri build 的参数，如 --bundles nsis,msi]
set -euo pipefail
cd "$(dirname "$0")"

node scripts/check-versions.mjs

# createUpdaterArtifacts 需要签名密钥；本地有 $HOME/.tauri/folio.key 时自动加载，
# CI 由 Secrets 注入。不要把私钥写进仓库或日志。
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ -f "$HOME/.tauri/folio.key" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$(cat "$HOME/.tauri/folio.key")"
fi
# 清理旧流程遗留的改名产物，避免 netdisk 脚本误把上一版便携 exe 当成新版。
rm -f target/release/Folio-Portable.exe
npx tauri build "$@"