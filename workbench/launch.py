import os
import re
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parent.parent
data_dir = Path(os.environ.get("WORKBENCH_DATA", root / "data")).resolve()
data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
pidfile = data_dir / "server.pid"
logfile = data_dir / "server.log"
port = int(os.environ.get("PORT", "8766"))
url = f"http://127.0.0.1:{port}"
is_win = sys.platform == "win32"
venv_python = root / (".venv/Scripts/python.exe" if is_win else ".venv/bin/python")
python_bin = str(venv_python if venv_python.exists() else Path(sys.executable))


def trim_log(max_bytes: int = 2 * 1024 * 1024, keep_lines: int = 800) -> None:
    """防止 server.log 无限膨胀（超过 2MB 自动裁剪保留末尾 800 行，并锁紧 0600 权限）。"""
    if not logfile.exists():
        return
    try:
        if logfile.stat().st_size > max_bytes:
            lines = logfile.read_bytes().splitlines()[-keep_lines:]
            logfile.write_bytes(b"\n".join(lines) + (b"\n" if lines else b""))
        if not is_win:
            logfile.chmod(0o600)
    except OSError:
        pass


def ready() -> bool:
    try:
        with urllib.request.urlopen(url + "/api/dashboard", timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


def stop_server() -> None:
    pids: set[int] = set()
    if pidfile.exists():
        try:
            pids.add(int(pidfile.read_text().strip()))
        except ValueError:
            pass
    if is_win:
        out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True).stdout
        for line in out.splitlines():
            if f"127.0.0.1:{port}" in line and "LISTENING" in line.upper():
                m = re.search(r"(\d+)\s*$", line.strip())
                if m:
                    pids.add(int(m.group(1)))
        for pid in pids:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True)
    else:
        lsof_out = subprocess.run(["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"], capture_output=True, text=True).stdout
        for line in lsof_out.splitlines():
            if line.strip().isdigit():
                pids.add(int(line.strip()))
        for pid in pids:
            command = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout
            if "workbench.server:app" in command:
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
    for _ in range(40):
        if not ready():
            break
        time.sleep(0.1)
    pidfile.unlink(missing_ok=True)
    trim_log()
    print("服务已停止")


if len(sys.argv) > 1 and sys.argv[1] == "stop":
    stop_server()
elif ready():
    trim_log()
    print("工作台已启动 " + url)
else:
    trim_log()
    with logfile.open("ab") as log:
        if not is_win:
            try:
                logfile.chmod(0o600)
            except OSError:
                pass
        popen_kw: dict = {
            "cwd": root,
            "stdin": subprocess.DEVNULL,
            "stdout": log,
            "stderr": log,
        }
        if is_win:
            popen_kw["creationflags"] = (
                getattr(subprocess, "CREATE_NO_WINDOW", 0)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            )
        else:
            popen_kw["start_new_session"] = True
        process = subprocess.Popen(
            [python_bin, "-m", "uvicorn", "workbench.server:app", "--host", "127.0.0.1", "--port", str(port), "--no-access-log"],
            **popen_kw,
        )
    pidfile.write_text(str(process.pid))
    for _ in range(40):
        if ready():
            print("工作台已启动 " + url)
            break
        if process.poll() is not None:
            raise SystemExit("启动失败，请查看 data/server.log")
        time.sleep(0.25)
    else:
        raise SystemExit("启动超时，请查看 data/server.log")
