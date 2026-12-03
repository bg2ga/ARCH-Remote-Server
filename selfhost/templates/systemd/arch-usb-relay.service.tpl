[Unit]
Description=ARCH USB/IP Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=archusb
Group=archusb
WorkingDirectory=__INSTALL_DIR__/usb-relay
ExecStart=__INSTALL_DIR__/usb-relay/venv/bin/python __INSTALL_DIR__/usb-relay/relay_server.py
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
ReadWritePaths=/var/lib/arch-usb
RuntimeDirectory=arch-usb
RuntimeDirectoryMode=0755
UMask=0077

[Install]
WantedBy=multi-user.target