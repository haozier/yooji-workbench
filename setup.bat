@echo off
chcp 65001 >nul
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
    echo [提示] 未检测到 Python 3.10+，请先前往 https://www.python.org/downloads/ 下载安装（安装时勾选 Add Python to PATH）。
    exit /b 1
)

python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"
if errorlevel 1 (
    echo [提示] 当前 Python 版本过低，请安装 Python 3.10 或以上版本。
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo 正在创建本地虚拟环境 .venv ...
    python -m venv .venv
)

echo 正在安装 Python 依赖...
".venv\Scripts\python.exe" -m pip install --upgrade pip -q
".venv\Scripts\python.exe" -m pip install -r requirements.txt

echo 正在准备选题专用浏览器内核...
set "PLAYWRIGHT_BROWSERS_PATH=%CD%\.pw-browsers"
".venv\Scripts\python.exe" -m playwright install chromium

if not exist "data" mkdir data
echo 环境准备完成！双击「双击启动工作台.bat」即可打开工作台（如需视频语音转文字，请运行 winget install Gyan.FFmpeg 安装 ffmpeg）。
