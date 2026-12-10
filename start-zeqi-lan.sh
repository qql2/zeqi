#!/bin/bash
# 局域网访问启动脚本（macOS / Linux）
# 用法：ZEQI_LAN_PASSWORD='你的口令' ./start-zeqi-lan.sh
# 可选：ZEQI_LAN_USER=用户名（默认 zeqi）、SERVER_PORT=9527
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME="${JAVA_HOME:-/Users/Admin1/.jdks/jdk-21.0.13+9/Contents/Home}"
export PATH="$JAVA_HOME/bin:$PATH"
export PLAYWRIGHT_NODEJS_PATH="$(command -v node)"

if [[ -z "${ZEQI_LAN_PASSWORD:-}" ]]; then
  echo "错误：必须先设置 ZEQI_LAN_PASSWORD，例如：" >&2
  echo "  ZEQI_LAN_PASSWORD='你的口令' ./start-zeqi-lan.sh" >&2
  exit 1
fi

export ZEQI_LAN_ENABLED=true
export ZEQI_RUN_MODE="${ZEQI_RUN_MODE:-server}"
export ZEQI_AUTO_OPEN_UI="${ZEQI_AUTO_OPEN_UI:-false}"
export SERVER_ADDRESS="${SERVER_ADDRESS:-0.0.0.0}"
export SERVER_PORT="${SERVER_PORT:-9527}"

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)"
echo "择栖局域网模式：http://${LAN_IP:-<本机IP>}:${SERVER_PORT}/"
echo "用户名：${ZEQI_LAN_USER:-zeqi}；本机回环访问免口令"

cd "$ROOT"
exec java -Dfile.encoding=UTF-8 \
  -Dplaywright.cli.dir="$ROOT/build/patchright-driver" \
  -jar build/libs/zeqi-1.1.6.jar "$@"
