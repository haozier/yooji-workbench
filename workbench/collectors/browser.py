"""独立创作者浏览器管理（统一常驻原生 Chrome + CDP 只读连接，保留会话 Cookie 不被杀进程清空）。"""
from __future__ import annotations

import json
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from .. import store

creator_browser_lock = threading.Lock()
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(store.ROOT / ".pw-browsers"))

CREATOR_PROFILE = store.DATA / "creator-browser"
CREATOR_PORT_FILE = store.DATA / "creator_cdp.port"
LEGACY_CDP_PORT = 9444


def _find_native_chrome_bin() -> Path | None:
    """跨平台定位本机原生 Chrome（Windows 未装 Chrome 时可自动回退 Edge Chromium）。"""
    env_bin = os.environ.get("CHROME_BIN", "").strip()
    if env_bin and Path(env_bin).exists():
        return Path(env_bin)
    if sys.platform == "darwin":
        mac_candidates = [
            Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            Path.home() / "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ]
        for p in mac_candidates:
            if p.exists():
                return p
    elif sys.platform == "win32":
        roots = [
            os.environ.get("PROGRAMFILES", r"C:\Program Files"),
            os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)"),
            os.environ.get("LOCALAPPDATA", ""),
        ]
        rel_paths = [
            r"Google\Chrome\Application\chrome.exe",
            r"Microsoft\Edge\Application\msedge.exe",
        ]
        for r in roots:
            if not r:
                continue
            for rel in rel_paths:
                cand = Path(r) / rel
                if cand.exists():
                    return cand
    else:
        for cmd in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
            found = shutil.which(cmd)
            if found:
                return Path(found)
    return None

LOGIN_URLS = {
    "douyin": "https://creator.douyin.com/creator-micro/home",
    "xhs": "https://creator.xiaohongshu.com/new/home",
    "channels": "https://channels.weixin.qq.com/platform/post/list",
}

RISK_GATE_RE = re.compile(
    r"安全验证|滑块验证|请完成验证|拖动滑块|行为验证|操作过于频繁|访问受限|账号异常|环境异常|人机验证"
)

# 严格登录态判定：纯页面状态只读检查，零主动 fetch 接口请求，绝不用泛词「首页」避免在登录页误判
LOGIN_SUCCESS_CHECKS = {
    "douyin": """() => {
        if (/login|passport/i.test(location.href)) return false;
        const txt = document.body?.innerText || '';
        if (/扫码登录|验证码登录|手机号登录|请先登录/.test(txt)) return false;
        return Boolean(document.querySelector('[class*=video-card-info], [class*=avatar], [class*=user-info]'))
            && /作品管理|数据中心|创作者中心|发布作品|高清发布/.test(txt);
    }""",
    "xhs": """() => {
        if (/\\/login(?:[/?#]|$)/.test(location.href)) return false;
        const txt = document.body?.innerText || '';
        if (/扫码登录|手机号登录|验证码登录|登录注册/.test(txt)) return false;
        return /笔记管理|数据看板|发布笔记|粉丝数据/.test(txt);
    }""",
    "channels": """() => {
        if (/\\/login/i.test(location.href)) return false;
        const root = document.querySelector('wujie-app')?.shadowRoot;
        if (!root) return false;
        const txt = root.textContent || '';
        if (/微信扫码登录|扫描二维码登录|请使用微信扫描/.test(txt)) return false;
        return Boolean(root.querySelector('.post-feed-item')) || /发表动态|发表视频|动态管理|关注者总数/.test(txt);
    }""",
}


def parse_cn_number(value) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(round(value)) if value >= 0 else None
    text = str(value).replace(",", "").strip()
    if not text or text in {"-", "—", "–"}:
        return None
    m = re.match(r"^([\d.]+)\s*(万|萬|亿|k|m|w)?", text, re.I)
    if not m:
        return None
    scale = {"万": 1e4, "萬": 1e4, "w": 1e4, "亿": 1e8, "k": 1e3, "m": 1e6}.get((m.group(2) or "").lower(), 1)
    try:
        num = int(round(float(m.group(1)) * scale))
        return num if num >= 0 else None
    except ValueError:
        return None


def human_pause(page, min_ms: int = 2500, max_ms: int = 4600) -> None:
    """模拟真人浏览节奏的随机停顿，避免固定间隔的机械特征。"""
    delay = random.randint(min_ms, max_ms)
    page.wait_for_timeout(delay)


def check_risk_gate(text: str, platform_name: str) -> None:
    """检测到任何安全验证/滑块/风控弹窗时立即熔断停止，绝不硬撞。"""
    if not text:
        return
    m = RISK_GATE_RE.search(text)
    if m:
        raise ValueError(
            f"{platform_name} 检测到安全验证提示（「{m.group(0)}」），已立即停止采集以保护账号，请人工打开创作者后台确认。"
        )


def _pick_free_local_port() -> int:
    for _ in range(30):
        cand = random.randint(19100, 28999)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", cand)) != 0:
                return cand
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _save_cdp_port(port: int) -> None:
    try:
        CREATOR_PORT_FILE.write_text(str(port), encoding="utf-8")
        CREATOR_PORT_FILE.chmod(0o600)
    except OSError:
        pass


def _cdp_ready(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1.0) as resp:
            return resp.status == 200
    except OSError:
        return False


def _resolve_cdp_port() -> int:
    """优先复用已运行的创作者 Chrome 端口（平滑兼容 9444 会话），新启动时分配私有随机高端口。"""
    env_port = os.environ.get("CREATOR_CHROME_PORT", "").strip()
    if env_port.isdigit():
        return int(env_port)
    if CREATOR_PORT_FILE.exists():
        try:
            saved = int(CREATOR_PORT_FILE.read_text(encoding="utf-8").strip())
            if 1024 < saved < 65535 and _cdp_ready(saved):
                return saved
        except (ValueError, OSError):
            pass
    if _cdp_ready(LEGACY_CDP_PORT):
        _save_cdp_port(LEGACY_CDP_PORT)
        return LEGACY_CDP_PORT
    port = _pick_free_local_port()
    _save_cdp_port(port)
    return port


def _has_open_login_tab(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=1.5) as resp:
            targets = json.loads(resp.read().decode("utf-8"))
        return any(
            isinstance(t, dict) and t.get("type") == "page" and re.search(r"login|passport", str(t.get("url") or ""), re.I)
            for t in targets
        )
    except Exception:
        return False


def _ensure_cdp_page(port: int) -> None:
    """macOS 上用户点红叉关掉最后一个窗口后，Chrome 仍在后台但 /json/list 为空；先开一个空白页再连 CDP。"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2.0) as resp:
            targets = json.loads(resp.read().decode("utf-8"))
        has_page = any(isinstance(t, dict) and t.get("type") == "page" for t in targets)
        if not has_page:
            req = urllib.request.Request(f"http://127.0.0.1:{port}/json/new?about:blank", method="PUT")
            with urllib.request.urlopen(req, timeout=3.0):
                pass
            time.sleep(0.4)
    except Exception:
        pass


def _set_creator_chrome_visibility(port: int, *, visible: bool) -> None:
    """在 macOS 上控制统一创作者 Chrome 显示到前台（登录用）或静默隐藏到后台（同步用）。"""
    if sys.platform != "darwin":
        return
    if not visible and _has_open_login_tab(port):
        return
    try:
        out = subprocess.run(
            ["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"],
            capture_output=True,
            text=True,
            timeout=2,
        ).stdout.strip()
        pid = out.splitlines()[0] if out else ""
        if pid.isdigit():
            script = (
                f'tell application "System Events" to set frontmost of (first process whose unix id is {pid}) to true'
                if visible
                else f'tell application "System Events" to set visible of (first process whose unix id is {pid}) to false'
            )
            subprocess.run(["osascript", "-e", script], capture_output=True, timeout=3)
    except Exception:
        pass


def _bring_creator_chrome_to_front(port: int) -> None:
    _set_creator_chrome_visibility(port, visible=True)


def ensure_native_chrome(port: int, *, foreground: bool = False) -> bool:
    """确保唯一的原生创作者 Chrome 正在运行（绝不强杀进程，避免清空视频号/小红书会话 Cookie）。"""
    if not _cdp_ready(port):
        chrome_bin = _find_native_chrome_bin()
        if not chrome_bin:
            return False
        CREATOR_PROFILE.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            CREATOR_PROFILE.chmod(0o700)
        except OSError:
            pass
        args = [
            str(chrome_bin),
            f"--user-data-dir={CREATOR_PROFILE}",
            f"--remote-debugging-port={port}",
            "--remote-debugging-address=127.0.0.1",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
            "--window-size=1360,880",
        ]
        popen_kw: dict = {
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if sys.platform == "win32":
            startupinfo = subprocess.STARTUPINFO()
            if not foreground:
                startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                startupinfo.wShowWindow = 7  # SW_SHOWMINNOACTIVE：最小化启动不抢焦点
            popen_kw["startupinfo"] = startupinfo
            popen_kw["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            popen_kw["start_new_session"] = True
        subprocess.Popen(args, **popen_kw)
        for _ in range(35):
            if _cdp_ready(port):
                break
            time.sleep(0.4)

    ok = _cdp_ready(port)
    if ok:
        _save_cdp_port(port)
        _set_creator_chrome_visibility(port, visible=foreground)
    return ok


@contextmanager
def launch_creator_browser(*, headless: bool = False, foreground: bool = False):
    """连接唯一的原生创作者 Chrome（CDP 只读接入，退出时只断开连接、不强杀浏览器进程）。"""
    from playwright.sync_api import sync_playwright

    CREATOR_PROFILE.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        CREATOR_PROFILE.chmod(0o700)
    except OSError:
        pass
    with creator_browser_lock, sync_playwright() as pw:
        port = _resolve_cdp_port()
        if not headless and ensure_native_chrome(port, foreground=foreground):
            _ensure_cdp_page(port)
            if not foreground:
                _set_creator_chrome_visibility(port, visible=False)
            browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
            context = browser.contexts[0] if browser.contexts else browser.new_context(
                viewport={"width": 1360, "height": 880},
                locale="zh-CN",
            )
            try:
                yield context
            finally:
                # 仅断开 Playwright CDP 连接，保留原生 Chrome 进程与全部会话 Cookie
                try:
                    browser.close()
                except Exception:
                    pass
            return

        # 回退模式（非 macOS 或未装 Chrome）
        context = pw.chromium.launch_persistent_context(
            str(CREATOR_PROFILE),
            headless=headless,
            viewport={"width": 1360, "height": 880},
            locale="zh-CN",
            ignore_default_args=["--enable-automation"],
            args=[
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-blink-features=AutomationControlled",
            ],
        )
        try:
            yield context
        finally:
            try:
                context.close()
            except Exception:
                pass


def open_platform_login(platform: str, log) -> bool:
    """在唯一的统一创作者 Chrome 中打开指定平台登录页，等待登录完成并保留浏览器常驻。"""
    if platform not in LOGIN_URLS:
        raise ValueError(f"不支持的平台：{platform}")
    url = LOGIN_URLS[platform]
    check_js = LOGIN_SUCCESS_CHECKS[platform]
    log("正在唤起统一创作者 Chrome（三平台共用同一个浏览器，扫完请保留该窗口或最小化，勿强退）")
    with launch_creator_browser(headless=False, foreground=True) as context:
        page = context.new_page()
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        log("请在弹出的统一创作者 Chrome 窗口中扫码登录，进入创作者后台后会自动识别保存")
        for step in range(150):
            if page.is_closed():
                log("登录标签页已被手动关闭")
                return False
            try:
                if page.evaluate(check_js):
                    try:
                        page.wait_for_timeout(2500)
                    except Exception:
                        pass
                    log("已确认登录成功！登录态保留在统一创作者 Chrome 中，现在可以直接点同步")
                    return True
            except Exception:
                pass
            if step == 15:
                log("等待扫码中… 扫完码进入创作者后台内容管理页即可自动完成")
            try:
                page.wait_for_timeout(2000)
            except Exception:
                log("登录标签页已关闭")
                return False
        raise ValueError("等待登录超时（5 分钟），请重新点击登录。")


def open_all_login_tabs(log) -> dict:
    """在同一个统一创作者 Chrome 窗口里一次性打开抖音、小红书、视频号三个登录页，方便一气呵成扫码。"""
    log("正在唤起统一创作者 Chrome，并一次性打开 抖音 / 小红书 / 视频号 三个标签页…")
    with launch_creator_browser(headless=False, foreground=True) as context:
        opened = []
        for pid, url in LOGIN_URLS.items():
            page = context.new_page()
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=45000)
                opened.append(pid)
            except Exception as exc:
                log(f"打开 {pid} 页面超时：{exc}")
        _bring_creator_chrome_to_front(_resolve_cdp_port())
        log("已在同一个创作者 Chrome 窗口中打开 3 个平台标签页。请依次扫码登录（登录完不要退出这个 Chrome 窗口），然后回到工作台点「日常同步」或「全量」即可！")
        return {"opened": opened}
