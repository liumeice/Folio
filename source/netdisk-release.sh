#!/usr/bin/env bash
# 百度网盘镜像（可选步骤，2026-12-03 解绑）：
#   GitHub release 发布后，把安装包/便携版/源码包推到 /Folio/<版本号>/。
#   默认不创建分享链接；需要时 NETDISK_SHARE=1 ./netdisk-release.sh <版本号>。
#   缺 token、缺 python、缺文件时明确跳过，不阻塞 GitHub 发布。
# 用法：./netdisk-release.sh 1.0.0
# 依赖：BAIDU_NETDISK_ACCESS_TOKEN、NETDISK_MCP_PY（MCP venv 的 python.exe）、NETDISK_MCP_DIR。
set -euo pipefail
cd "$(dirname "$0")"

VER="${1:-}"
if [ -z "$VER" ]; then
  echo "用法: ./netdisk-release.sh <版本号>（例：1.0.0）" >&2
  exit 2
fi

if [ -z "${BAIDU_NETDISK_ACCESS_TOKEN:-}" ]; then
  echo "跳过网盘镜像：未设置 BAIDU_NETDISK_ACCESS_TOKEN（约每月到期，需重新 OAuth）"
  exit 0
fi
if [ -z "${NETDISK_MCP_PY:-}" ] || [ ! -f "${NETDISK_MCP_PY}" ]; then
  echo "跳过网盘镜像：未设置有效的 NETDISK_MCP_PY（MCP venv 的 python.exe）"
  exit 0
fi

REPO=liumeice/Folio
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
# 2026-12-05 需求方定夺：默认不为每个版本建分享链接；确需分享时 NETDISK_SHARE=1
EXTRA=()
[ "${NETDISK_SHARE:-0}" = "1" ] && EXTRA=(--share)

cg() {
  local url="$1" out="$2"
  if curl -fsSL --retry 2 --max-time 550 -o "$out" "$url"; then
    echo "  got $(basename "$out") ($(stat -c%s "$out") bytes)"
    return 0
  fi
  echo "  !! 下载失败（可选）：$url"
  return 1
}

# 1) 安装包/便携版：优先本地产物，缺失再从 GitHub release 拉。
NSIS="Folio_${VER}_x64-setup.exe"
MSI=""
for cand in "Folio_${VER}_x64_en-US.msi" "Folio_${VER}_zh-CN.msi"; do
  if [ -f "target/release/bundle/msi/$cand" ]; then MSI="$cand"; break; fi
done

if [ -f "target/release/bundle/nsis/$NSIS" ]; then
  cp -f "target/release/bundle/nsis/$NSIS" "$STAGE/"
else
  cg "https://github.com/${REPO}/releases/download/v${VER}/${NSIS}" "$STAGE/${NSIS}" || true
fi

if [ -n "$MSI" ] && [ -f "target/release/bundle/msi/$MSI" ]; then
  cp -f "target/release/bundle/msi/$MSI" "$STAGE/"
else
  for cand in "Folio_${VER}_x64_en-US.msi" "Folio_${VER}_zh-CN.msi"; do
    if cg "https://github.com/${REPO}/releases/download/v${VER}/${cand}" "$STAGE/${cand}"; then
      MSI="$cand"
      break
    fi
  done
fi

if [ -f "target/release/folio-app.exe" ]; then
  cp -f target/release/folio-app.exe "$STAGE/Folio-Portable.exe"
elif [ -f "target/release/Folio-Portable.exe" ]; then
  cp -f target/release/Folio-Portable.exe "$STAGE/"
else
  echo "  !! 缺少便携版 exe（target/release/folio-app.exe 或 Folio-Portable.exe）"
fi

# 2) 源码包：tag 必须已推到 GitHub；失败则跳过（不挡二进制上传）。
cg "https://github.com/${REPO}/archive/refs/tags/v${VER}.zip" "$STAGE/Folio_v${VER}_source.zip" || true
cg "https://github.com/${REPO}/archive/refs/tags/v${VER}.tar.gz" "$STAGE/Folio_v${VER}_source.tar.gz" || true

FILES=()
for f in "$STAGE"/*; do [ -f "$f" ] && FILES+=("$f"); done
if [ "${#FILES[@]}" -eq 0 ]; then
  echo "跳过网盘镜像：没有可上传的文件"
  exit 0
fi

if command -v cygpath >/dev/null 2>&1; then
  STAGE_WIN="$(cygpath -w "$STAGE")"
else
  STAGE_WIN="$STAGE"
fi

ARGS=()
for f in "${FILES[@]}"; do ARGS+=("${STAGE_WIN}\\$(basename "$f")"); done

echo "== 推送百度网盘 /Folio/${VER}/（${#FILES[@]} 个文件）=="
"$NETDISK_MCP_PY" -I scripts/netdisk_push.py "${EXTRA[@]}" "$VER" "${ARGS[@]}"