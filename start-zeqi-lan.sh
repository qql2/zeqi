#!/bin/bash
# 局域网访问启动脚本（macOS / Linux），局域网按可信网络处理，无口令认证。
# 用法：./start-zeqi-lan.sh
# 可选：SERVER_PORT=9527
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME="${JAVA_HOME:-/Users/Admin1/.jdks/jdk-21.0.13+9/Contents/Home}"
export PATH="$JAVA_HOME/bin:$PATH"
export PLAYWRIGHT_NODEJS_PATH="$(command -v node)"

export ZEQI_LAN_ENABLED=true
export ZEQI_RUN_MODE="${ZEQI_RUN_MODE:-server}"
export ZEQI_AUTO_OPEN_UI="${ZEQI_AUTO_OPEN_UI:-false}"
export SERVER_ADDRESS="${SERVER_ADDRESS:-0.0.0.0}"
export SERVER_PORT="${SERVER_PORT:-9527}"

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)"
echo "择栖局域网模式：http://${LAN_IP:-<本机IP>}:${SERVER_PORT}/（无口令，仅限可信局域网）"

cd "$ROOT"
exec java -Dfile.encoding=UTF-8 \
  -Dplaywright.cli.dir="$ROOT/build/patchright-driver" \
  -jar build/libs/zeqi-1.1.6.jar "$@"
