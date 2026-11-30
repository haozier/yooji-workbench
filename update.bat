@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo 正在从 GitHub 拉取最新版本（data\ 本地数据完全保留）...
git pull --ff-only
if errorlevel 1 (
    echo 拉取失败，请检查网络连接。
    pause
    exit /b 1
)

".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
".venv\Scripts\python.exe" -m workbench.launch stop
".venv\Scripts\python.exe" -m workbench.launch start
echo 更新完成！刷新浏览器页面（Ctrl+R）即可生效。
pause
