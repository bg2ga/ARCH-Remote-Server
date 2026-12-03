#!/usr/bin/env bash
set -Eeuo pipefail

REPOSITORY_URL="https://hljrsa.cn:50113/releases/repository.json"
TMP_DIR="$(mktemp -d /tmp/arch-remote-server.XXXXXX)"
trap 'rm -rf "$TMP_DIR"' EXIT

command -v curl >/dev/null 2>&1 || { echo "需要 curl，请先安装：apt-get install -y curl"; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "需要 python3"; exit 1; }

python3 - "$REPOSITORY_URL" > "$TMP_DIR/release.meta" <<'PY'
import json, sys, urllib.request
repo = json.load(urllib.request.urlopen(sys.argv[1], timeout=20))
app = next((x for x in repo.get('apps', []) if x.get('slug') == 'arch-remote-server'), None)
if not app: raise SystemExit('95 发布库中没有 arch-remote-server')
latest = app.get('latest') or {}
files = latest.get('files') or []
item = next((x for x in files if str(x.get('name','')).endswith('.tar.gz') and x.get('primary')), None)
if item is None: item = next((x for x in files if str(x.get('name','')).endswith('.tar.gz')), None)
if item is None: raise SystemExit('最新服务端版本没有 tar.gz 包')
base = 'https://hljrsa.cn:50113/releases/'
print(base + item['url'])
print(item['sha256'])
print(latest.get('version','unknown'))
print(item['name'])
PY

mapfile -t META < "$TMP_DIR/release.meta"
URL="${META[0]}"; SHA="${META[1]}"; VERSION="${META[2]}"; NAME="${META[3]}"
ARCHIVE="$TMP_DIR/$NAME"
echo "下载 ARCH远程服务器 $VERSION"
curl -fL --retry 3 --connect-timeout 15 "$URL" -o "$ARCHIVE"
echo "$SHA  $ARCHIVE" | sha256sum -c -
mkdir -p "$TMP_DIR/server"
tar -xzf "$ARCHIVE" -C "$TMP_DIR/server"
INSTALLER="$(find "$TMP_DIR/server" -maxdepth 3 -type f -name install.sh -print -quit)"
[[ -n "$INSTALLER" ]] || { echo "服务端包中没有 install.sh"; exit 1; }
exec bash "$INSTALLER" "$@"