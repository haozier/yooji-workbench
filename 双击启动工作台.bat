@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo   正在启动「哟鸡工作台」...
echo ==========================================

if not exist ".venv\Scripts\python.exe" (
    echo 首次运行，正在自动配置本地运行环境（约需 2-5 分钟）...
    call setup.bat
    if errorlevel 1 (
        pause
        exit /b 1
    )
)

".venv\Scripts\python.exe" -m workbench.launch start
if errorlevel 1 (
    echo 启动失败，请查看 data\server.log
    pause
    exit /b 1
)

start "" "http://127.0.0.1:8766"
echo 已在浏览器打开 http://127.0.0.1:8766
timeout /t 3 >nul
