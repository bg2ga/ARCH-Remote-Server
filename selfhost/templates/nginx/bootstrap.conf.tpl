map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}

server {
    listen 80;
    listen [::]:80;
    server_name __PANEL_DOMAIN__ __REMOTE_DOMAIN__;
    server_tokens off;
    location ^~ /.well-known/acme-challenge/ { root /var/www/arch-remote-acme; }
    location / { return 200 "ARCH Remote bootstrap\n"; add_header Content-Type text/plain; }
}