#!/usr/bin/env bash
# 轻仓礼盒 · 服务器一键部署（腾讯云轻量 / Ubuntu 22.04、24.04）
#
# 用法（在解压出来的项目根目录里，root 执行）：
#   sudo bash deploy/install.sh ip
#       先用「公网 IP + 8080」跑通，不需要域名。访问 http://公网IP:8080
#
#   sudo bash deploy/install.sh https qingcang.duckdns.org
#       用免费二级域名（DuckDNS）或自己的域名 + Caddy 自动 HTTPS，访问 https://域名
#
# 说明：
#   - 代码目录 = 脚本所在的上一级（/opt/轻仓礼盒-团队协作版-vX）
#   - 数据目录 = /srv/qingcang-data（独立于代码，以后更新代码不会碰数据）
#   - 如果 /opt 或项目根目录里有 deploy-云端初始数据-*.zip，会自动灌进数据目录（仅当还没有 db.json）

set -euo pipefail

MODE="${1:-ip}"
DOMAIN="${2:-}"
PUBLIC_PORT="${PUBLIC_PORT:-8080}"
DATA_DIR="/srv/qingcang-data"

say() { echo -e "\n\033[1;36m== $* ==\033[0m"; }
die() { echo -e "\033[1;31m错误：$*\033[0m" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "请用 root 运行：sudo bash deploy/install.sh $MODE"
[ "$MODE" = "ip" ] || [ "$MODE" = "https" ] || die "第一个参数只能是 ip 或 https"
[ "$MODE" = "https" ] && [ -z "$DOMAIN" ] && die "https 模式要带域名：sudo bash deploy/install.sh https 你的域名"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
[ -f "$APP_DIR/server.js" ] || die "没找到 server.js，请在解压出来的项目根目录里运行"

say "1/6 安装 Docker 和基础工具"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y ca-certificates curl unzip
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
else
  echo "Docker 已安装：$(docker --version)"
fi
docker compose version >/dev/null 2>&1 || die "docker compose 插件不可用，请先装 docker-compose-plugin"

say "2/6 准备数据目录 $DATA_DIR"
mkdir -p "$DATA_DIR"
if [ ! -f "$DATA_DIR/db.json" ]; then
  SEED="$(ls -1t "$APP_DIR"/deploy-云端初始数据-*.zip /opt/deploy-云端初始数据-*.zip 2>/dev/null | head -1 || true)"
  if [ -n "$SEED" ]; then
    TMP="$(mktemp -d)"
    unzip -q -o "$SEED" -d "$TMP"
    if [ -f "$TMP/data/db.json" ]; then
      cp -a "$TMP/data/db.json" "$DATA_DIR/db.json"
      echo "已灌入初始数据：$SEED"
    fi
    rm -rf "$TMP"
  else
    echo "没有找到初始数据包，将使用空库（首次打开会让你创建管理员）"
  fi
else
  echo "数据已存在，保持不动：$DATA_DIR/db.json"
fi

say "3/6 生成部署配置（$MODE 模式）"
if [ "$MODE" = "ip" ]; then
  cat > "$APP_DIR/docker-compose.deploy.yml" <<YAML
name: qingcang-giftbox
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: qingcang-giftbox-app
    restart: unless-stopped
    environment:
      HOST: 0.0.0.0
      PORT: 4173
      DATA_DIR: /data
      COOKIE_SECURE: "0"
    volumes:
      - $DATA_DIR:/data
    ports:
      - "$PUBLIC_PORT:4173"
YAML
  ACCESS="http://$(curl -s https://api.ipify.org || echo 你的公网IP):$PUBLIC_PORT"
else
  cat > "$APP_DIR/docker-compose.deploy.yml" <<YAML
name: qingcang-giftbox
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: qingcang-giftbox-app
    restart: unless-stopped
    environment:
      HOST: 0.0.0.0
      PORT: 4173
      DATA_DIR: /data
      COOKIE_SECURE: "1"
    volumes:
      - $DATA_DIR:/data
    expose:
      - "4173"
  caddy:
    image: caddy:2-alpine
    container_name: qingcang-giftbox-caddy
    restart: unless-stopped
    depends_on:
      - app
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./deploy/Caddyfile.generated:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
volumes:
  caddy_data:
  caddy_config:
YAML
  cat > "$APP_DIR/deploy/Caddyfile.generated" <<CADDY
$DOMAIN {
    encode zstd gzip
    reverse_proxy app:4173 {
        header_up Host {host}
    }
}
CADDY
  ACCESS="https://$DOMAIN"
fi

say "4/6 构建并启动（第一次要装依赖，约 1-3 分钟）"
cd "$APP_DIR"
docker compose -f docker-compose.deploy.yml up -d --build

say "5/6 等待服务起来并自检"
OK=0
for i in $(seq 1 40); do
  sleep 2
  if docker compose -f docker-compose.deploy.yml exec -T app node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    OK=1
    break
  fi
done
[ "$OK" = "1" ] || { echo "服务没起来，看日志："; docker compose -f docker-compose.deploy.yml logs --tail 60 app; die "启动失败"; }

docker compose -f docker-compose.deploy.yml exec -T app node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>r.text()).then(t=>console.log(t))"

say "6/6 完成"
cat <<TXT

访问地址：$ACCESS
数据目录：$DATA_DIR（db.json + backups，和代码分开）
代码目录：$APP_DIR

还需要在腾讯云控制台「防火墙」放行：
  - 22   （SSH，必须）
$([ "$MODE" = "ip" ] && echo "  - $PUBLIC_PORT   （网页访问）" || echo "  - 80 和 443 （HTTP/HTTPS）")

下次更新代码：
  本机执行  .\\轻仓礼盒\\app\\deploy\\update.ps1 -Server root@你的IP
  或服务器上  git pull && docker compose -f docker-compose.deploy.yml up -d --build

TXT
