# ARCH 北京发布入口

## 目标

`arch.hljrsa.cn` 是 ARCH远程正式更新入口。实际 EXE、APK 和签名清单只存放在北京服务器：

`/var/www/arch-update/arch-remote/`

Cloudflare Pages Function `functions/arch-update/[[path]].js` 只代理以下白名单路径：

- `windows-stable.json`
- `android-stable.json`
- `ARCH-Remote-*.exe`
- `ARCH-Remote-*.apk`

## 安全边界

- 仅允许 GET/HEAD。
- 拒绝路径穿越、百分号编码和目录访问。
- 转发 Range/If-Range，支持断点续传。
- 二进制文件不可变缓存一年；清单强制 no-store。
- 使用 Cloudflare Cache API 缓存已完整下载的版本文件。
- 下载包仍由客户端校验签名清单和 SHA-256。
- 北京服务器不向公网直接开放管理端口。

## 部署

在 93 的 `/opt/arch-site` 项目中部署到 Pages 项目 `arch`：

```bash
wrangler pages deploy . --project-name arch --branch main --commit-dirty=true
```

正式发布前先部署预览分支并验证：

```bash
wrangler pages deploy . --project-name arch --branch arch-update-proxy --commit-dirty=true
```

## 旧版兼容

`mlcia.cn:9443/downloads/ARCH-Remote-*.exe|apk` 由 96 Nginx 实时反代到
`arch.hljrsa.cn/arch-update/arch-remote/`，96 不保存新的升级包。旧版清单仍由 96
本地提供，但清单下载地址指向兼容入口，安装包实际来自北京。

## 验收地址

- https://arch.hljrsa.cn/arch-update/arch-remote/windows-stable.json
- https://arch.hljrsa.cn/arch-update/arch-remote/android-stable.json
- https://arch.hljrsa.cn/arch-update/arch-remote/ARCH-Remote-Windows-Agent-2.4.62.exe
- https://arch.hljrsa.cn/arch-update/arch-remote/ARCH-Remote-2.4.62.apk
## 发布到北京

在 93 上执行：

```bash
./publish-to-beijing.sh ARCH-Remote-Windows-Agent-2.4.62.exe ARCH-Remote-2.4.62.apk windows-stable.json android-stable.json
```

脚本只接受签名清单和 `ARCH-Remote-*` 安装包，并在上传后远程复算 SHA-256。