"""通过用户登录的浏览器读取抖音作品，临时媒体按次清理（含随机停顿、验证码熔断与跳过已抓评论）。"""
import os
import random
import re
import shutil
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse

import requests
from . import store

browser_lock = threading.Lock()
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(store.ROOT / ".pw-browsers"))
os.environ.setdefault("HF_HOME", str(store.DATA / "models"))

DOUYIN_RISK_RE = re.compile(
    r"验证码中间页|滑块验证|请完成验证|拖动滑块|操作过于频繁|访问过于频繁|安全验证|人机验证"
)


def _check_douyin_risk(page) -> None:
    try:
        title = page.title() or ""
        text = page.evaluate("() => (document.body?.innerText || '').slice(0, 800)") or ""
    except Exception:
        return
    m = DOUYIN_RISK_RE.search(title + " " + text)
    if m:
        raise ValueError(
            f"选题工作台检测到抖音安全验证（「{m.group(0)}」），已立即停止采集以保护登录账号；请稍后再试或点击「抖音登录」确认。"
        )


def resolve(text):
    match = re.search(r"https?://[^\s]+", text)
    if not match:
        raise ValueError("请粘贴抖音主页或作品链接。")
    url = match[0].rstrip("，。；,.）)]】")
    for _ in range(6):
        host = urlparse(url).hostname or ""
        if host not in {"douyin.com", "www.douyin.com", "v.douyin.com", "www.iesdouyin.com", "iesdouyin.com"}:
            raise ValueError("仅支持抖音链接。")
        creator = re.search(r"/user/([\w-]+)", url)
        video = re.search(r"/(?:video|note|slides)/(\d+)", url)
        if creator:
            return "creator", creator[1]
        if video:
            return "video", video[1]
        response = requests.get(url, allow_redirects=False, timeout=20)
        location = response.headers.get("location")
        if not location:
            break
        from urllib.parse import urljoin
        url = urljoin(url, location)
    raise ValueError("未识别到主页或作品，请检查链接。")


def first(value):
    return (value or {}).get("url_list", [None])[0] if (value or {}).get("url_list") else None


def parse(item):
    video = item.get("video") or {}
    stats = item.get("statistics") or {}
    author = item.get("author") or {}
    aid = str(item["aweme_id"])
    duration = int(video.get("duration") or item.get("duration") or 0)
    return {
        "id": aid, "title": item.get("desc") or "未命名作品",
        "published_at": int(item.get("create_time") or 0),
        "kind": "image" if item.get("images") or not duration else "video",
        "duration": duration, "cover": first(video.get("cover")),
        "url": "https://www.douyin.com/video/" + aid,
        "likes": stats.get("digg_count"), "comments": stats.get("comment_count"),
        "saves": stats.get("collect_count"), "shares": stats.get("share_count"),
        "views": stats.get("play_count"), "play": first(video.get("play_addr")),
        "uid": author.get("sec_uid"), "name": author.get("nickname"),
        "avatar": first(author.get("avatar_thumb")),
    }


def read_comments(page, work_id, limit=5):
    """读取抖音默认推荐的首屏一级评论，保留平台顺序。"""
    def matches(response):
        url = urlparse(response.url)
        query = parse_qs(url.query)
        return (url.path.endswith("/aweme/v1/web/comment/list/")
                and query.get("aweme_id") == [work_id] and query.get("cursor") == ["0"])

    with page.expect_response(matches, timeout=25000) as pending:
        page.goto("https://www.douyin.com/video/" + work_id,
                  wait_until="domcontentloaded", timeout=45000)
    response = pending.value
    if not response.ok:
        raise ValueError(f"评论读取失败（HTTP {response.status}）")
    data = response.json()
    if data.get("status_code") != 0:
        raise ValueError("抖音未返回评论，请检查登录状态或稍后重试。")
    raw_comments = data.get("comments")
    if raw_comments is None:
        if data.get("total") != 0:
            raise ValueError("评论数据缺失，请稍后重试。")
        raw_comments = []
    comments = []
    seen = set()
    for raw in raw_comments:
        cid = str(raw.get("cid") or "")
        if (not cid or cid in seen or str(raw.get("aweme_id")) != work_id
                or str(raw.get("reply_id") or "0") != "0"):
            continue
        seen.add(cid)
        comments.append({
            "id": cid, "text": raw.get("text") or "",
            "author": (raw.get("user") or {}).get("nickname") or "抖音用户",
            "likes": raw.get("digg_count") or 0,
            "published_at": raw.get("create_time"),
        })
        if len(comments) == limit:
            break
    if not comments and raw_comments:
        raise ValueError("评论返回内容与当前作品不匹配。")
    return comments


def fetch_work_comments(work_id, log, limit=20):
    """单独为某条作品抓取高赞一级评论。"""
    from playwright.sync_api import sync_playwright
    log("打开作品页读取热门评论")
    bdir = store.DATA / "browser"
    bdir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with browser_lock, sync_playwright() as driver:
        context = driver.chromium.launch_persistent_context(
            str(bdir), headless=True,
            viewport={"width": 1280, "height": 900}, locale="zh-CN",
            ignore_default_args=["--enable-automation"],
            args=["--disable-blink-features=AutomationControlled"],
        )
        try:
            page = context.new_page()
            comments = read_comments(page, work_id, limit=limit)
            comments.sort(key=lambda item: item.get("likes") or 0, reverse=True)
            log(f"已抓取 {len(comments)} 条评论")
            return comments
        finally:
            context.close()


def collect_comments(context, items, log, skip_ids=None):
    skip_set = set(skip_ids or ())
    fresh = [item for item in items if item["published_at"] >= store.cutoff() and item["id"] not in skip_set]
    if not fresh:
        return
    page = context.new_page()
    try:
        for index, item in enumerate(fresh, 1):
            log(f"读取推荐评论 {index}/{len(fresh)} · {item['title'][:24]}")
            try:
                item["top_comments"] = read_comments(page, item["id"])
                item["comments_checked_at"] = int(time.time())
                item["comments_order"] = "recommended"
                log(f"已读取 {len(item['top_comments'])} 条推荐评论")
            except Exception as exc:
                _check_douyin_risk(page)
                item["comments_error"] = str(exc)[:300]
                log(f"评论读取失败 · {item['title'][:20]} · {item['comments_error']}")
            page.wait_for_timeout(random.randint(2600, 4400))
    finally:
        page.close()


def browser_read(kind, value, log, *, skip_comment_ids=None):
    from playwright.sync_api import sync_playwright
    bdir = store.DATA / "browser"
    bdir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with browser_lock, sync_playwright() as driver:
        context = driver.chromium.launch_persistent_context(
            str(bdir), headless=kind != "login",
            viewport={"width": 1280, "height": 900}, locale="zh-CN",
            ignore_default_args=["--enable-automation"],
            args=["--disable-blink-features=AutomationControlled"],
        )
        try:
            page = context.new_page()
            items = {}
            def capture(response):
                if "/aweme/" not in response.url:
                    return
                try:
                    data = response.json()
                    for raw in data.get("aweme_list") or [data.get("aweme_detail")]:
                        if raw and raw.get("aweme_id"):
                            item = parse(raw)
                            if kind == "creator" and item["uid"] == value or kind == "video" and item["id"] == value:
                                items[item["id"]] = item
                except (ValueError, KeyError, TypeError):
                    pass
            page.on("response", capture)
            suffix = "" if kind == "login" else ("/user/" if kind == "creator" else "/video/") + value
            page.goto("https://www.douyin.com" + suffix, wait_until="domcontentloaded", timeout=60000)
            if kind == "login":
                log("请在 Chromium 窗口中扫码登录（建议选题对标使用非主力小号扫码）")
                for _ in range(150):
                    if any(c["name"] in {"sessionid", "sessionid_ss", "sid_tt"} for c in context.cookies()):
                        page.wait_for_timeout(2000)
                        return []
                    page.wait_for_timeout(2000)
                raise ValueError("登录超时，请重新打开登录窗口。")
            _check_douyin_risk(page)
            for _ in range(8):
                page.wait_for_timeout(random.randint(2000, 3400))
                if kind == "video" and value in items:
                    return [items[value]]
                if kind == "creator":
                    _check_douyin_risk(page)
                    page.mouse.wheel(0, random.randint(1200, 1750))
            if not items:
                _check_douyin_risk(page)
                raise ValueError("未读取到作品。请先扫码登录，并检查账号或作品是否可访问。")
            if kind == "creator":
                collect_comments(context, list(items.values()), log, skip_ids=skip_comment_ids)
                # 随机间隔后再进入下一位博主，避免连续高频翻主页
                page.wait_for_timeout(random.randint(2200, 3800))
            return list(items.values())
        finally:
            context.close()


def transcribe(item, log):
    if item["kind"] != "video":
        raise ValueError("图文作品没有口播可转录。")
    from zhconv import convert
    if not item.get("play"):
        raise ValueError("这条作品没有可读取的视频地址。")
    with tempfile.TemporaryDirectory(prefix="workbench-media-") as temp:
        from pathlib import Path
        video, audio = Path(temp) / "video.mp4", Path(temp) / "audio.wav"
        log("下载并提取音频")
        with requests.get(item["play"], stream=True, timeout=90,
                          headers={"Referer": "https://www.douyin.com/"}) as response:
            response.raise_for_status()
            with video.open("wb") as output:
                for chunk in response.iter_content(65536):
                    output.write(chunk)
        ffmpeg = (
            shutil.which("ffmpeg")
            or ("/opt/homebrew/bin/ffmpeg" if os.path.exists("/opt/homebrew/bin/ffmpeg") else None)
            or ("/usr/local/bin/ffmpeg" if os.path.exists("/usr/local/bin/ffmpeg") else None)
        )
        if not ffmpeg:
            raise ValueError("未检测到 ffmpeg，请先安装 ffmpeg（Mac: brew install ffmpeg；Windows: winget install Gyan.FFmpeg）。")
        subprocess.run([ffmpeg, "-y", "-v", "error", "-i", str(video), "-vn", "-ac", "1",
                        "-ar", "16000", str(audio)], check=True, capture_output=True)
        video.unlink()
        log("正在识别人声，首次使用会自动下载本地语音模型")
        import platform as _plat
        import sys as _sys
        raw_segments = []
        if _sys.platform == "darwin" and _plat.machine() == "arm64":
            import mlx_whisper
            result = mlx_whisper.transcribe(
                str(audio),
                path_or_hf_repo="mlx-community/whisper-large-v3-turbo",
                language="zh",
                condition_on_previous_text=False,
            )
            raw_segments = result.get("segments", [])
        else:
            from faster_whisper import WhisperModel
            model = WhisperModel(
                "small",
                device="auto",
                compute_type="int8",
                download_root=str(store.DATA / "models"),
            )
            seg_iter, _ = model.transcribe(str(audio), language="zh", condition_on_previous_text=False, vad_filter=True)
            raw_segments = [
                {"start": s.start, "end": s.end, "text": s.text, "no_speech_prob": getattr(s, "no_speech_prob", 0.0)}
                for s in seg_iter
            ]
        segments = []
        for segment in raw_segments:
            if segment.get("no_speech_prob", 0) > .6:
                continue
            text = convert(segment["text"].strip(), "zh-cn")
            text = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])", "", text)
            if text and text[-1] not in "。！？!?，,；;…":
                text += "。"
            if text:
                segments.append({"start": segment["start"], "end": segment["end"], "text": text})
        text = "".join(s["text"] for s in segments)
        if not text or re.search(r"(.{3,25}?)\1{3,}", text) or re.fullmatch(r".{0,15}(字幕|志愿者|Amara).{0,30}", text):
            raise ValueError("未识别到可靠的人声内容。")
        return text, segments
