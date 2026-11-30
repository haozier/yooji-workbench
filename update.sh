#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "📦 正在备份本地数据库（data/ 隐私数据不会被覆盖）..."
if [[ -f "data/workbench.db" ]]; then
  ./backup.sh || true
fi

echo "⬇️  正在从 GitHub 拉取最新版本..."
git pull --ff-only

echo "🔧 正在同步 Python 依赖..."
./.venv/bin/python -m pip install -q -r requirements.txt

echo "🔄 正在重启工作台服务..."
./stop.sh
./start.sh
echo "✅ 更新完成！刷新浏览器页面（Cmd+R / Ctrl+R）即可使用最新版。"
