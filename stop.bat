@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -m workbench.launch stop
) else (
    echo 服务未运行。
)
timeout /t 2 >nul
