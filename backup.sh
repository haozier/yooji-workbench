#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data/backups
chmod 700 data/backups 2>/dev/null || true
stamp="$(date +%Y%m%d-%H%M%S)"
target="data/backups/workbench-${stamp}.db"
.venv/bin/python - "$target" <<'PY'
import os, sqlite3, sys
from pathlib import Path
src = sqlite3.connect("data/workbench.db")
dst = sqlite3.connect(sys.argv[1])
with dst:
    src.backup(dst)
dst.close()
src.close()
try:
    os.chmod(sys.argv[1], 0o600)
except OSError:
    pass
backups = sorted(Path("data/backups").glob("workbench-*.db"))
for old in backups[:-10]:
    old.unlink(missing_ok=True)
print(f"备份完成：{sys.argv[1]}（当前保留 {min(len(backups), 10)} 份）")
PY
