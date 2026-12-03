[Unit]
Description=ARCH Remote Console
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=archconsole
Group=archconsole
WorkingDirectory=__INSTALL_DIR__/console
EnvironmentFile=/etc/arch-console.env
ExecStart=/usr/bin/node __INSTALL_DIR__/console/server.js
Restart=always
RestartSec=4
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=__INSTALL_DIR__/console/data
UMask=0077

[Install]
WantedBy=multi-user.target