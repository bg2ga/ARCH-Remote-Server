#!/usr/bin/env bash
set -Eeuo pipefail

VERSION="2.4.81"
BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="/srv/arch-remote"
PANEL_DOMAIN=""
REMOTE_DOMAIN=""
ADMIN_EMAIL=""
ADMIN_USER="admin"
ADMIN_PASSWORD=""
ASSUME_YES=0

log() { printf '\n[ARCH远程] %s\n' "$*"; }
die() { printf '\n[ARCH远程] 错误：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
ARCH远程自托管服务器安装器

必需参数：
  --panel-domain DOMAIN   控制台域名，例如 panel.example.com
  --rd-domain DOMAIN      远程桌面域名，例如 rd.example.com
  --email EMAIL           Let's Encrypt 通知邮箱

可选参数：
  --admin-user USER       初始控制台管理员，默认 admin
  --admin-password PASS   初始管理员密码；不填则自动生成
  --install-dir PATH      安装目录，默认 /srv/arch-remote
  --yes                   跳过最终确认

示例：
  sudo bash install.sh --panel-domain panel.example.com \
    --rd-domain rd.example.com --email admin@example.com --yes
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --panel-domain) PANEL_DOMAIN="${2:-}"; shift 2 ;;
    --rd-domain|--remote-domain) REMOTE_DOMAIN="${2:-}"; shift 2 ;;
    --email) ADMIN_EMAIL="${2:-}"; shift 2 ;;
    --admin-user) ADMIN_USER="${2:-}"; shift 2 ;;
    --admin-password) ADMIN_PASSWORD="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --yes) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "请使用 sudo/root 运行"
[[ -n "$PANEL_DOMAIN" && -n "$REMOTE_DOMAIN" && -n "$ADMIN_EMAIL" ]] || { usage; die "缺少必需参数"; }
PANEL_DOMAIN="${PANEL_DOMAIN,,}"
REMOTE_DOMAIN="${REMOTE_DOMAIN,,}"
valid_domain() { [[ ${#1} -le 253 && "$1" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; }
valid_domain "$PANEL_DOMAIN" || die "控制台域名无效"
valid_domain "$REMOTE_DOMAIN" || die "远程桌面域名无效"
[[ "$PANEL_DOMAIN" != "$REMOTE_DOMAIN" ]] || die "控制台域名和远程桌面域名不能相同"
[[ "$ADMIN_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die "邮箱格式无效"
[[ "$INSTALL_DIR" == /srv/* ]] || die "安装目录必须位于 /srv 下"
[[ "$ADMIN_USER" =~ ^[A-Za-z0-9_]{3,32}$ ]] || die "管理员用户名无效"
[[ -z "$ADMIN_PASSWORD" || ${#ADMIN_PASSWORD} -ge 8 ]] || die "管理员密码至少需要 8 位"
[[ -z "$ADMIN_PASSWORD" || ${#ADMIN_PASSWORD} -le 128 ]] || die "管理员密码不能超过 128 位"

if [[ -e "$INSTALL_DIR/console/data/arch-console.db" ]]; then
  die "检测到已有 ARCH远程 数据库。本安装器只用于全新安装，升级请先备份并使用升级流程。"
fi
if [[ -d "$INSTALL_DIR" ]] && find "$INSTALL_DIR" -mindepth 1 -print -quit | grep -q .; then
  die "安装目录 $INSTALL_DIR 非空。为避免覆盖数据，请先备份并移走该目录。"
fi
if [[ $ASSUME_YES -ne 1 ]]; then
  log "将安装：$PANEL_DOMAIN（控制台）与 $REMOTE_DOMAIN（远程桌面）"
  read -r -p "继续？输入 YES： " answer
  [[ "$answer" == "YES" ]] || die "已取消"
fi

export DEBIAN_FRONTEND=noninteractive
log "安装 Ubuntu 依赖"
apt-get update
apt-get install -y ca-certificates curl openssl tar xz-utils python3 python3-venv python3-pip nginx certbot python3-certbot-nginx build-essential ufw

if ! command -v node >/dev/null 2>&1 || [[ "$(node -p 'Number(process.versions.node.split(\".\")[0])')" -lt 22 ]]; then
  log "安装 Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/arch-nodesource.sh
  bash /tmp/arch-nodesource.sh
  apt-get install -y nodejs
fi
[[ "$(node -p 'Number(process.versions.node.split(\".\")[0])')" -ge 22 ]] || die "Node.js 22 安装失败"

for user in archconsole archusb archlivekit meshcentral; do
  id "$user" >/dev/null 2>&1 || useradd --system --home "$INSTALL_DIR" --shell /usr/sbin/nologin "$user"
done
install -d -m 0750 -o root -g archconsole /etc/arch-remote
install -d -m 0750 -o root -g archconsole /etc/arch-remote/secrets
install -d -m 0755 -o root -g root /var/www/arch-remote-acme

log "部署服务端文件到 $INSTALL_DIR"
install -d -m 0755 "$INSTALL_DIR"
cp -a "$BUNDLE_DIR/app/console" "$INSTALL_DIR/console"
cp -a "$BUNDLE_DIR/app/usb-relay" "$INSTALL_DIR/usb-relay"
cp -a "$BUNDLE_DIR/app/meshcentral" "$INSTALL_DIR/meshcentral"
cp -a "$BUNDLE_DIR/app/livekit" "$INSTALL_DIR/livekit"
install -d -m 0700 -o archconsole -g archconsole "$INSTALL_DIR/console/data"
install -d -m 0750 -o meshcentral -g meshcentral "$INSTALL_DIR/meshcentral/meshcentral-data" "$INSTALL_DIR/meshcentral/meshcentral-files"
install -d -m 0750 -o archusb -g archusb "$INSTALL_DIR/usb-relay/certs" /var/lib/arch-usb
install -d -m 0750 -o archlivekit -g archlivekit /var/lib/arch-livekit
chown -R archconsole:archconsole "$INSTALL_DIR/console"
chown -R archusb:archusb "$INSTALL_DIR/usb-relay"
chown -R archlivekit:archlivekit "$INSTALL_DIR/livekit"
chown -R meshcentral:meshcentral "$INSTALL_DIR/meshcentral"

log "安装 Node/Python 依赖"
(cd "$INSTALL_DIR/console" && npm ci --omit=dev --no-audit --no-fund)
(cd "$INSTALL_DIR/meshcentral" && npm ci --omit=dev --no-audit --no-fund)
cp "$BUNDLE_DIR/app/meshcentral/custom.js" "$INSTALL_DIR/meshcentral/node_modules/meshcentral/public/scripts/custom.js"
cp "$BUNDLE_DIR/app/meshcentral/custom.css" "$INSTALL_DIR/meshcentral/node_modules/meshcentral/public/styles/custom.css"
python3 -m venv "$INSTALL_DIR/usb-relay/venv"
"$INSTALL_DIR/usb-relay/venv/bin/pip" install --no-cache-dir -r "$INSTALL_DIR/usb-relay/requirements.txt"
chmod 0755 "$INSTALL_DIR/livekit/livekit-server"

log "生成独立密钥"
gen_b64() { openssl rand -base64 32 | tr -d '\n'; }
gen_hex() { openssl rand -hex 32; }
write_secret() { printf '%s\n' "$2" > "$1"; chown root:archconsole "$1"; chmod 0640 "$1"; }
CONSOLE_SECRET="$(gen_b64)"
RECOVERY_SECRET="$(gen_hex)"
BACKUP_SECRET="$(gen_b64)"
USB_SECRET="$(gen_hex)"
LIVEKIT_KEY="ARCH$(openssl rand -hex 8 | tr '[:lower:]' '[:upper:]')"
LIVEKIT_SECRET="$(gen_hex)"
MESH_SESSION_KEY="$(gen_hex)"
MESH_SERVICE_USER="archsvc@$PANEL_DOMAIN"
MESH_SERVICE_PASSWORD="ArchMesh!$(openssl rand -hex 16)9aA"
[[ -n "$ADMIN_PASSWORD" ]] || ADMIN_PASSWORD="ArchRemote!$(openssl rand -hex 12)9aA"
write_secret /etc/arch-remote/secrets/console-key "$CONSOLE_SECRET"
write_secret /etc/arch-remote/secrets/recovery-key "$RECOVERY_SECRET"
write_secret /etc/arch-remote/secrets/backup-key "$BACKUP_SECRET"
write_secret /etc/arch-remote/secrets/usb-ticket-secret "$USB_SECRET"
write_secret /etc/arch-remote/secrets/livekit-secret "$LIVEKIT_SECRET"
write_secret /etc/arch-remote/secrets/meshcentral-password "$MESH_SERVICE_PASSWORD"

cat > /etc/arch-console.env <<EOF
NODE_ENV=production
TZ=Asia/Shanghai
ARCH_HOST=127.0.0.1
ARCH_PORT=8090
ARCH_DATA_DIR=$INSTALL_DIR/console/data
ARCH_PUBLIC_ORIGIN=https://$PANEL_DOMAIN
ARCH_REMOTE_ORIGIN=https://$REMOTE_DOMAIN
ARCH_SESSION_EMAIL_DOMAIN=$PANEL_DOMAIN
ARCH_LIVEKIT_URL=wss://$PANEL_DOMAIN/livekit
ARCH_LIVEKIT_API_KEY=$LIVEKIT_KEY
ARCH_LIVEKIT_API_SECRET_FILE=/etc/arch-remote/secrets/livekit-secret
ARCH_USB_RELAY_URL=wss://$PANEL_DOMAIN
ARCH_USB_TICKET_SECRET_FILE=/etc/arch-remote/secrets/usb-ticket-secret
ARCH_USB_RELAY_ADMIN_URL=http://127.0.0.1:3242
ARCH_MESHCTRL_BIN=$INSTALL_DIR/meshcentral/node_modules/meshcentral/meshctrl.js
ARCH_MESHCTRL_URL=ws://127.0.0.1:8443
ARCH_MESH_HTTP=http://127.0.0.1:8443
ARCH_MESH_HOST=$REMOTE_DOMAIN
ARCH_MESH_DOWNLOAD_URL=wss://$REMOTE_DOMAIN
ARCH_MESHCTRL_USER=$MESH_SERVICE_USER
ARCH_MESHCTRL_PASS_FILE=/etc/arch-remote/secrets/meshcentral-password
ARCH_SECRET_KEY_FILE=/etc/arch-remote/secrets/console-key
ARCH_RECOVERY_HMAC_KEY_FILE=/etc/arch-remote/secrets/recovery-key
ARCH_BACKUP_KEY_FILE=/etc/arch-remote/secrets/backup-key
ARCH_BOOTSTRAP_ADMIN_USER=$ADMIN_USER
ARCH_BOOTSTRAP_ADMIN_PASSWORD=$ADMIN_PASSWORD
ARCH_TRUST_PROXY=true
EOF
chown root:archconsole /etc/arch-console.env
chmod 0640 /etc/arch-console.env

sed -e "s|__REMOTE_DOMAIN__|$REMOTE_DOMAIN|g" \
    -e "s|__PANEL_DOMAIN__|$PANEL_DOMAIN|g" \
    -e "s|__MESH_SESSION_KEY__|$MESH_SESSION_KEY|g" \
    "$BUNDLE_DIR/templates/config/meshcentral.json.tpl" > "$INSTALL_DIR/meshcentral/meshcentral-data/config.json"
chown meshcentral:meshcentral "$INSTALL_DIR/meshcentral/meshcentral-data/config.json"
chmod 0600 "$INSTALL_DIR/meshcentral/meshcentral-data/config.json"

sed -e "s|__LIVEKIT_API_KEY__|$LIVEKIT_KEY|g" \
    -e "s|__LIVEKIT_API_SECRET__|$LIVEKIT_SECRET|g" \
    "$BUNDLE_DIR/templates/config/livekit.yaml.tpl" > /etc/arch-remote/livekit.yaml
chown root:archlivekit /etc/arch-remote/livekit.yaml
chmod 0640 /etc/arch-remote/livekit.yaml

log "安装 systemd 服务"
for name in arch-console meshcentral arch-usb-relay arch-livekit; do
  sed "s|__INSTALL_DIR__|$INSTALL_DIR|g" "$BUNDLE_DIR/templates/systemd/$name.service.tpl" > "/etc/systemd/system/$name.service"
  chmod 0644 "/etc/systemd/system/$name.service"
done
systemctl daemon-reload

log "创建 MeshCentral 内部服务账号"
(cd "$INSTALL_DIR/meshcentral" && runuser -u meshcentral -- env HOME="$INSTALL_DIR/meshcentral" node node_modules/meshcentral/meshcentral.js --createaccount "$MESH_SERVICE_USER" --pass "$MESH_SERVICE_PASSWORD" --name "ARCH Service" --email "$MESH_SERVICE_USER") || die "MeshCentral 服务账号创建失败"

log "配置 Nginx 并申请 TLS"
mkdir -p /var/www/arch-remote-acme
sed -e "s|__PANEL_DOMAIN__|$PANEL_DOMAIN|g" -e "s|__REMOTE_DOMAIN__|$REMOTE_DOMAIN|g" "$BUNDLE_DIR/templates/nginx/bootstrap.conf.tpl" > /etc/nginx/sites-available/arch-remote
ln -sfn /etc/nginx/sites-available/arch-remote /etc/nginx/sites-enabled/arch-remote
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx
certbot certonly --webroot -w /var/www/arch-remote-acme --cert-name "$PANEL_DOMAIN" -d "$PANEL_DOMAIN" -d "$REMOTE_DOMAIN" --email "$ADMIN_EMAIL" --agree-tos --non-interactive
sed -e "s|__PANEL_DOMAIN__|$PANEL_DOMAIN|g" -e "s|__REMOTE_DOMAIN__|$REMOTE_DOMAIN|g" "$BUNDLE_DIR/templates/nginx/arch-remote.conf.tpl" > /etc/nginx/sites-available/arch-remote

install -m 0644 "/etc/letsencrypt/live/$PANEL_DOMAIN/fullchain.pem" "$INSTALL_DIR/usb-relay/certs/server.crt"
install -m 0640 -o root -g archusb "/etc/letsencrypt/live/$PANEL_DOMAIN/privkey.pem" "$INSTALL_DIR/usb-relay/certs/server.key"
sed -e "s|__INSTALL_DIR__|$INSTALL_DIR|g" -e "s|__USB_TICKET_SECRET__|$USB_SECRET|g" "$BUNDLE_DIR/templates/config/usb-relay.json.tpl" > "$INSTALL_DIR/usb-relay/config.json"
chown root:archusb "$INSTALL_DIR/usb-relay/config.json"
chmod 0640 "$INSTALL_DIR/usb-relay/config.json"

nginx -t
systemctl reload nginx
systemctl enable --now meshcentral arch-console arch-usb-relay arch-livekit
if ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw allow 7881/tcp
  ufw allow 51000:51099/udp
fi

credential_file=/root/arch-remote-install-credentials.txt
cat > "$credential_file" <<EOF
ARCH远程服务器 $VERSION
控制台：https://$PANEL_DOMAIN/
管理后台：https://$PANEL_DOMAIN/admin/
远程桌面域名：https://$REMOTE_DOMAIN/
初始管理员：$ADMIN_USER
初始密码：$ADMIN_PASSWORD

MeshCentral 内部账号：$MESH_SERVICE_USER
内部密码文件：/etc/arch-remote/secrets/meshcentral-password
请妥善保存本文件，并在首次登录后修改控制台密码。
EOF
chmod 0600 "$credential_file"

for i in {1..30}; do
  if curl -fsS --max-time 3 "http://127.0.0.1:8090/api/health" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS --max-time 10 "https://$PANEL_DOMAIN/api/health" >/dev/null || die "公网健康检查失败，请检查 DNS、80/443 端口和证书"

log "安装完成"
cat "$credential_file"
printf '\nWindows 客户端服务器地址：https://%s\nAndroid 客户端需要配置同一服务器地址（自托管构建）。\n' "$PANEL_DOMAIN"