#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -x .venv/bin/python ]]; then
  python_bin="$(command -v python3.12 || command -v python3.11 || command -v python3 || true)"
  if [[ -z "$python_bin" ]]; then
    echo "未检测到 Python 3.10+，请先安装 Python（https://www.python.org/downloads/ 或 brew install python@3.12）"
    exit 1
  fi
  "$python_bin" -c 'import sys; assert sys.version_info >= (3, 10), "需要 Python 3.10 或以上版本"'
  "$python_bin" -m venv .venv
fi

.venv/bin/python -m pip install --upgrade pip -q
.venv/bin/python -m pip install -r requirements.txt
PLAYWRIGHT_BROWSERS_PATH="$PWD/.pw-browsers" .venv/bin/python -m playwright install chromium
mkdir -p data
chmod 700 data 2>/dev/null || true
echo "✅ 环境准备完成！双击「双击启动工作台.command」或运行 ./start.sh 即可启动（语音转写需安装 ffmpeg）。"
