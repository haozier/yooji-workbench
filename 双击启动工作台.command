#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=========================================="
echo "  🚀 正在启动「哟鸡工作台」..."
echo "=========================================="

if [[ ! -x ".venv/bin/python" ]]; then
  echo "首次运行，正在自动配置本地运行环境（约需 1-3 分钟）..."
  ./setup.sh
fi

./start.sh
if command -v open >/dev/null 2>&1; then
  open "http://127.0.0.1:${PORT:-8766}"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://127.0.0.1:${PORT:-8766}"
fi
echo "✅ 已在浏览器打开 http://127.0.0.1:${PORT:-8766}（可关闭本终端窗口，服务会在后台继续运行）"
