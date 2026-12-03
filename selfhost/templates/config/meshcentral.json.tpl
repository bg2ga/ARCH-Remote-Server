{
  "settings": {
    "cert": "__REMOTE_DOMAIN__",
    "port": 8443,
    "portBind": "127.0.0.1",
    "aliasPort": 443,
    "redirPort": 0,
    "tlsOffload": "127.0.0.1",
    "sessionKey": "__MESH_SESSION_KEY__",
    "maxInvalidLogin": { "time": 10, "count": 10, "coolofftime": 15 },
    "allowLoginToken": false,
    "selfUpdate": false,
    "StrictTransportSecurity": true,
    "cookieIpCheck": true,
    "lockAgentDownload": true,
    "agentNoProxy": true,
    "agentAliasPort": 443
  },
  "domains": {
    "": {
      "title": "ARCH远程",
      "title2": "安全远程与会话控制",
      "welcomeText": "请输入 ARCH远程 授权账号。",
      "newAccounts": false,
      "userNameIsEmail": true,
      "agentInviteCodes": false,
      "passwordRequirements": {
        "min": 12,
        "max": 128,
        "upper": 1,
        "lower": 1,
        "numeric": 1,
        "nonalpha": 1,
        "banCommonPasswords": true,
        "allowaccountreset": true,
        "logintokens": false
      },
      "myServer": {
        "Backup": false,
        "Restore": false,
        "Upgrade": false,
        "ErrorLog": false,
        "Console": false,
        "Trace": false,
        "Config": false
      },
      "consentMessages": {
        "title": "ARCH远程远程会话",
        "desktop": "{0} 请求远程查看此设备，是否允许？",
        "terminal": "{0} 请求远程命令权限，是否允许？",
        "files": "{0} 请求文件传输权限，是否允许？",
        "consentTimeout": 30,
        "autoAcceptOnTimeout": false,
        "autoAcceptIfNoUser": false,
        "oldStyle": true
      },
      "agentCustomization": {
        "displayname": "ARCH远程",
        "description": "ARCH远程安全远程控制服务",
        "companyname": "ARCH",
        "servicename": "ARCHRemoteService",
        "filename": "ARCHRemote",
        "foregroundcolor": "#EAF2F4",
        "backgroundcolor": "#0B1115"
      },
      "hide": { "server": true, "user": true },
      "allowedorigin": [ "__PANEL_DOMAIN__", "__REMOTE_DOMAIN__" ]
    }
  }
}