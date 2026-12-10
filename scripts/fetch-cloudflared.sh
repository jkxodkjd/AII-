#!/usr/bin/env bash
# 下载 cloudflared 到 bin/（内网穿透用；不把 37MB 二进制放进仓库）
set -e
arch="$(uname -m)"
case "$arch" in
  aarch64|arm64) f=cloudflared-linux-arm64 ;;
  x86_64|amd64)  f=cloudflared-linux-amd64 ;;
  *)             f=cloudflared-linux-arm64 ;;
esac
mkdir -p bin
echo "下载 $f ..."
curl -fL -o bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/$f"
chmod +x bin/cloudflared
./bin/cloudflared --version
