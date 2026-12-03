#!/usr/bin/env bash
set -euo pipefail

# Run this script on the 93 staging host. The canonical update store is Beijing.
BEIJING_HOST="${BEIJING_HOST:-root@39.96.117.224}"
BEIJING_KEY="${BEIJING_KEY:-/home/by2aa/.ssh/id_ed25519_to_beijing}"
BEIJING_DIR="${BEIJING_DIR:-/var/www/arch-update/arch-remote}"

if [[ "$#" -eq 0 ]]; then
  echo "用法: $0 <windows-stable.json|android-stable.json|ARCH-Remote-*.exe|ARCH-Remote-*.apk>..." >&2
  exit 2
fi

names=()
for source in "$@"; do
  [[ -f "$source" ]] || { echo "文件不存在: $source" >&2; exit 1; }
  name="$(basename "$source")"
  if [[ ! "$name" =~ ^(windows-stable\.json|android-stable\.json|ARCH-Remote-[A-Za-z0-9._-]+\.(exe|apk))$ ]]; then
    echo "拒绝发布非白名单文件: $name" >&2
    exit 1
  fi
  names+=("$name")
done

scp -q -i "$BEIJING_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes "$@" "$BEIJING_HOST:$BEIJING_DIR/"
quoted_names="$(printf '%q ' "${names[@]}")"
ssh -i "$BEIJING_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes "$BEIJING_HOST" \
  "cd '$BEIJING_DIR' && chmod 0644 $quoted_names && sha256sum $quoted_names"