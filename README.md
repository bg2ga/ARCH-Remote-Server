# ARCH Remote Server

ARCH远程服务器端公开源码，对应版本 `2.4.69`。

服务器端由以下部分组成：

- ARCH 控制台：账号、设备、配对、权限和 AI 对话编排
- MeshCentral：远程桌面内核
- USB/IP Relay：USB 共享中继
- LiveKit：音视频媒体服务
- Nginx、TLS 与 systemd 配置

## 自托管

推荐阅读 `selfhost/README.md`。安装器支持 Ubuntu 22.04/24.04，并为每台服务器生成独立密钥。

```bash
sudo bash selfhost/install.sh \
  --panel-domain panel.example.com \
  --rd-domain rd.example.com \
  --email admin@example.com \
  --yes
```

## 安全配置

服务器端不携带官方生产密钥、用户数据库、证书或 API Token。部署时通过环境变量或 `/etc/arch-remote` 下的独立文件提供密钥。示例配置中的 `replace-with-*` 必须替换为随机值。

## 主要目录

- `console/`：ARCH 控制台与管理后台
- `selfhost/`：安装器和部署模板
- `usb-relay/`：USB/IP 中继
- `livekit/`：LiveKit 配置示例
- `meshcentral-custom/`：MeshCentral 定制资源
- `cloudflare/`：发布接口
- `server/`：旧版 Web 服务兼容文件

## 排除内容

生产数据库、证书、私钥、日志、PID、`node_modules`、旧 APK 下载包和运行时数据不会上传。
## 公开说明

本仓库用于公开源码浏览、学习和自建部署。仓库中不包含正式签名私钥、生产数据库、用户数据或官方服务器密钥。第三方组件仍遵循其各自许可证。

当前未附加新的开源许可证；除第三方许可证明确授权的内容外，代码版权归项目作者所有。若希望允许第三方修改和再分发，请由作者补充明确的开源许可证。
