[Unit]
Description=MeshCentral for ARCH Remote
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=meshcentral
Group=meshcentral
WorkingDirectory=__INSTALL_DIR__/meshcentral
ExecStart=/usr/bin/node __INSTALL_DIR__/meshcentral/node_modules/meshcentral
Restart=always
RestartSec=5
Environment=NODE_ENV=production
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=__INSTALL_DIR__/meshcentral
UMask=0077

[Install]
WantedBy=multi-user.target