[Unit]
Description=ARCH LiveKit Media Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=archlivekit
Group=archlivekit
ExecStart=__INSTALL_DIR__/livekit/livekit-server --config /etc/arch-remote/livekit.yaml
Restart=always
RestartSec=3
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
ReadWritePaths=/var/lib/arch-livekit
UMask=0077

[Install]
WantedBy=multi-user.target