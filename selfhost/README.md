# ARCH远程自托管服务器

版本：2.4.81

ARCH远程服务器端不是单个 Node 进程，完整安装包含：

- ARCH远程控制台（账号、设备、配对、远程会话与权限编排）
- MeshCentral 远程桌面内核
- USB/IP Relay
- LiveKit 媒体服务
- Nginx、TLS、systemd 安全服务

## 推荐方式：一条命令在线安装

准备两条 DNS 记录，都指向服务器公网 IP：

- 控制台：`panel.example.com`
- 远程桌面：`rd.example.com`

服务器需要开放：

- TCP 80、443
- TCP 7881
- UDP 51000–51099

Ubuntu 22.04/24.04 上执行：

```bash
curl -fsSL https://hljrsa.cn:50113/releases/install-arch-remote-server.sh \
  | sudo bash -s -- \
      --panel-domain panel.example.com \
      --rd-domain rd.example.com \
      --email admin@example.com \
      --yes
```

安装器会自动：

- 安装 Node.js 22、Nginx、Certbot、Python 依赖；
- 创建独立系统用户；
- 为本机生成独立密钥，不使用官方服务器的密钥；
- 安装 MeshCentral、USB Relay、LiveKit、控制台；
- 配置 systemd 安全沙箱；
- 申请并部署 TLS 证书；
- 创建控制台管理员和 MeshCentral 内部服务账号；
- 输出安装凭据到 `/root/arch-remote-install-credentials.txt`。

## 离线压缩包安装

从 95 发布页下载 `ARCH-Remote-Server-<版本>.tar.gz`，然后：

```bash
tar -xzf ARCH-Remote-Server-<版本>.tar.gz
cd arch-remote-server
sudo bash install.sh \
  --panel-domain panel.example.com \
  --rd-domain rd.example.com \
  --email admin@example.com \
  --yes
```

## 安装后地址

- 控制台：`https://panel.example.com/`
- 管理后台：`https://panel.example.com/admin/`
- 远程桌面：`https://rd.example.com/`

## 重要要求

- 必须使用两台独立 DNS 名称，不能把控制台和远程桌面混在同一个主机路径中。
- 必须允许 Let's Encrypt 通过 TCP 80 完成验证。
- 安装器只支持全新安装；已有数据库会拒绝覆盖。
- 升级前必须备份 `/srv/arch-remote/console/data`、`/etc/arch-console.env`、`/etc/arch-remote`。
- 服务器端不会携带 ARCH 官方生产密钥、数据库、用户数据或证书。
- 自行部署的服务器需要让 Windows/Android 客户端配置该服务器地址。官方安装包默认连接官方服务器；自托管运营方应使用带服务器配置入口的客户端或构建自己的客户端发行版。

## 目录

- `/srv/arch-remote/console`：控制台
- `/srv/arch-remote/meshcentral`：远程桌面
- `/srv/arch-remote/usb-relay`：USB/IP 中继
- `/srv/arch-remote/livekit`：媒体服务
- `/etc/arch-console.env`：控制台环境
- `/etc/arch-remote`：服务器独立密钥和 LiveKit 配置

## systemd

```bash
systemctl status arch-console meshcentral arch-usb-relay arch-livekit nginx
```

日志：

```bash
journalctl -u arch-console -u meshcentral -u arch-usb-relay -u arch-livekit -f
```