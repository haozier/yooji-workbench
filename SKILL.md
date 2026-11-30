---
name: yooji-workbench
description: 安装、配置、启动、停止或更新「哟鸡工作台（Yooji Workbench）」——本地运行的短视频「抖音同行选题逐字稿拆解 + 抖音/小红书/视频号三平台只读播放数据复盘」工作台（纯只读，不含自动发布功能）。当用户发来本仓库链接或要求安装、运行、排查或升级哟鸡工作台时使用。
---

# 哟鸡工作台（Yooji Workbench）自动部署与使用指南

当用户要求安装、启动或更新「哟鸡工作台」时，请按以下步骤在其本地电脑自动完成操作（全程保持只读安全原则，不要上传或读取 `data/` 中的用户隐私内容）。

## 1. 环境检查

1. **检查操作系统**：支持 macOS（Apple Silicon 极速 `mlx-whisper` / Intel 自动切换 `faster-whisper`）与 Windows 10/11。
2. **检查 Python 版本**：需要 **Python 3.10 或以上版本**（推荐 Python 3.11 / 3.12）。
   - macOS 若缺失：提示或通过 Homebrew 安装 `brew install python@3.12`
   - Windows 若缺失：运行 `winget install Python.Python.3.12` 或引导安装官方 Python（勾选 `Add Python to PATH`）
3. **检查浏览器**：确认本机已安装 Google Chrome（Windows 若未安装 Chrome，系统会自动回退兼容 Microsoft Edge）。
4. **检查 `ffmpeg`（用于选题工作台离线语音转逐字稿，可选但推荐）**：
   - macOS：`command -v ffmpeg || brew install ffmpeg`
   - Windows：`where ffmpeg || winget install Gyan.FFmpeg`

## 2. 克隆与一键初始化

如果用户尚未克隆本仓库，请先克隆到合适目录（如 `~/yooji-workbench` 或用户指定目录），然后执行初始化：

### macOS / Linux
```bash
chmod +x *.sh 双击启动工作台.command
./setup.sh
./start.sh
```

### Windows (PowerShell / CMD)
```bat
call setup.bat
".venv\Scripts\python.exe" -m workbench.launch start
```

## 3. 验证启动并打开浏览器

1. 核验 `http://127.0.0.1:8766/api/dashboard` 返回 HTTP `200`。
2. 为用户打开浏览器访问 `http://127.0.0.1:8766`（macOS: `open http://127.0.0.1:8766`；Windows: `start http://127.0.0.1:8766`）。
3. 用简明语言告诉用户首次使用 3 步曲：
   - **看自己三端数据**：切到顶栏 **「📊 账号数据」** → 点右上角 **「平台状态」** → **「一次性打开 3 平台登录页」** 扫码登录抖音、小红书、视频号（扫码后不要 `Cmd+Q` 退出该独立浏览器窗口，最小化即可），然后点 **「↻ 一键同步三平台（日常）」**。
   - **看同行选题与转逐字稿**：切到 **「选题工作台」**，建议用非主力抖音小号点右上角「抖音登录」，粘贴同行主页链接即可追踪近期作品并免费本地转写逐字稿。
   - **日常重开方式**：以后直接双击目录里的 **`双击启动工作台.command`**（Mac）或 **`双击启动工作台.bat`**（Windows）即可。

## 4. 无损升级与停止

- **升级最新版（保留 `data/` 全部本地数据）**：macOS 运行 `./update.sh`，Windows 运行 `update.bat`。
- **停止后台服务**：macOS 运行 `./stop.sh`，Windows 运行 `stop.bat`。
- **二次开发规范**：若用户希望修改功能或界面，动手前请务必先阅读仓库根目录下的 [`AGENTS.md`](./AGENTS.md)。
