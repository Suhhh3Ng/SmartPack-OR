#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=================================================="
echo "  SmartPack OR · 本地一键启动脚本"
echo "=================================================="

if [ ! -x "$ROOT_DIR/backend/.venv/bin/uvicorn" ]; then
  echo "[ERROR] 未找到 backend/.venv/bin/uvicorn，请先安装后端依赖。"
  exit 1
fi

if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "[ERROR] 未找到 frontend/node_modules，请先在 frontend/ 执行 npm install。"
  exit 1
fi

cleanup() {
  echo ""
  echo "[INFO] 正在关闭 SmartPack OR 前后端服务..."
  kill "${BACKEND_PID:-}" "${FRONTEND_PID:-}" 2>/dev/null || true
  wait "${BACKEND_PID:-}" "${FRONTEND_PID:-}" 2>/dev/null || true
  echo "[INFO] 已安全退出。"
}
trap cleanup INT TERM EXIT

echo "[1/2] 启动 FastAPI 后端 -> http://127.0.0.1:8000 (Swagger: /docs)"
(cd "$ROOT_DIR/backend" && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000) &
BACKEND_PID=$!

echo "[2/2] 启动 Vite React 前端 -> http://127.0.0.1:5173"
(cd "$ROOT_DIR/frontend" && npm run dev -- --host 127.0.0.1 --port 5173) &
FRONTEND_PID=$!

echo ""
echo "服务启动中，浏览器访问: http://127.0.0.1:5173"
echo "按 Ctrl+C 同时停止前后端服务。"
echo ""

wait
