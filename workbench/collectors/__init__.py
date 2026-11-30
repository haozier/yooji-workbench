"""三平台只读采集统一调度入口（带轻量/全量分层与 10 分钟冷却保护）。"""
from __future__ import annotations

from datetime import datetime

from .. import accounts_store, store
from .browser import launch_creator_browser, open_all_login_tabs, open_platform_login
from .channels import collect_channels
from .douyin import collect_douyin
from .xhs import collect_xhs

COLLECTORS = {
    "douyin": collect_douyin,
    "xhs": collect_xhs,
    "channels": collect_channels,
}

COOLDOWN_SECONDS = 600  # 10 分钟内防误连点冷却保护


def _in_cooldown(platform: str) -> int:
    """若平台在冷却期内，返回剩余秒数，否则返回 0。"""
    acc = accounts_store.get_account_row(platform)
    if not acc or not acc.get("synced_at") or acc.get("error"):
        return 0
    try:
        synced_dt = datetime.fromisoformat(str(acc["synced_at"]).replace("Z", "+00:00"))
        elapsed = (datetime.now(store.TZ) - synced_dt.astimezone(store.TZ)).total_seconds()
        if 0 <= elapsed < COOLDOWN_SECONDS:
            return int(COOLDOWN_SECONDS - elapsed)
    except ValueError:
        pass
    return 0


def sync_platforms(platforms: list[str] | None, log, *, mode: str = "light", force: bool = False) -> dict:
    """手动同步指定平台（或全部三平台）：默认日常轻量模式（前 3 页），带 10 分钟冷却保护。"""
    targets = [p for p in (platforms or list(accounts_store.PLATFORMS)) if p in COLLECTORS]
    if not targets:
        raise ValueError("没有可同步的平台")

    mode_cn = "深度全量" if mode == "full" else "日常轻量（近 3 页）"
    summary = {"ok": [], "skipped": [], "failed": [], "total_videos": 0, "mode": mode}

    # 先检查冷却期（避免刚同步完又手滑连点触发风控）
    active_targets = []
    for pid in targets:
        name = accounts_store.PLATFORM_NAMES[pid]
        rem = 0 if force else _in_cooldown(pid)
        if rem > 0 and mode == "light":
            mins = max(1, (rem + 59) // 60)
            msg = f"{name} 刚同步过，防风控冷却中（约 {mins} 分钟后再同步）"
            summary["skipped"].append({"platform": pid, "name": name, "reason": msg})
            log(msg)
        else:
            active_targets.append(pid)

    if not active_targets:
        log("所选平台均在防风控冷却期内，本次未重复访问后台。")
        return summary

    # 同步前自动静默留一份在线数据库备份（6 小时节流，最多保留 10 份）
    store.auto_backup_db()

    log(f"正在启动独立原生 Chrome，开始「{mode_cn}」同步 {len(active_targets)} 个平台", done=0, total=len(active_targets))

    with launch_creator_browser(headless=False) as context:
        for idx, pid in enumerate(active_targets):
            name = accounts_store.PLATFORM_NAMES[pid]
            log(f"正在同步 {name}（{idx + 1}/{len(active_targets)} · {mode_cn}）…", done=idx, total=len(active_targets))
            try:
                result = COLLECTORS[pid](context, log, mode=mode)
                f_info = result.get("followers")
                if f_info and f_info.get("total") is not None:
                    accounts_store.save_followers(
                        pid,
                        f_info["total"],
                        today_net=f_info.get("today_net") or 0,
                        history=f_info.get("history") or [],
                    )
                    log(f"{name}：粉丝数 {f_info['total']} 已更新")

                videos = result.get("videos") or []
                is_full = bool(result.get("full_sync", mode == "full"))
                saved = accounts_store.save_platform_videos(pid, videos, full_sync=is_full)
                if saved.get("shrink_guarded"):
                    log(f"{name}：本次仅读到 {saved['scanned']} 条，已触发防缩水保护锁保留库内全部 {saved['count']} 条老作品")
                summary["ok"].append({
                    "platform": pid,
                    "name": name,
                    "scanned": saved["scanned"],
                    "count": saved["count"],
                    "views": saved["views"],
                })
                summary["total_videos"] += saved["scanned"]
                log(
                    f"{name}：本次读取 {saved['scanned']} 条作品（库内共 {saved['count']} 条），已写入今日快照",
                    done=idx + 1,
                    total=len(active_targets),
                )
            except Exception as exc:
                err = str(exc)
                is_login = any(k in err for k in ("登录", "扫码"))
                if is_login:
                    accounts_store.set_account_login_state(pid, False, err)
                else:
                    accounts_store.set_account_error(pid, err)
                summary["failed"].append({"platform": pid, "name": name, "error": err})
                log(f"{name} 同步停止：{err}", done=idx + 1, total=len(active_targets))

    if summary["ok"]:
        grouped = accounts_store.auto_group_videos()
        if grouped["linked_videos"]:
            log(f"已自动匹配关联 {grouped['linked_videos']} 条跨平台同主题作品")

    ok_names = "、".join(x["name"] for x in summary["ok"]) or "无"
    skip_names = "、".join(x["name"] for x in summary["skipped"]) or "无"
    fail_names = "、".join(x["name"] for x in summary["failed"]) or "无"
    log(f"同步结束（{mode_cn}）｜成功：{ok_names}｜冷却跳过：{skip_names}｜失败：{fail_names}")
    return summary


def login_platform(platform: str, log) -> dict:
    """打开统一原生 Chrome 供用户手动扫码登录指定平台（或一次性打开全部 3 个平台）。"""
    if platform == "all":
        return open_all_login_tabs(log)
    name = accounts_store.PLATFORM_NAMES.get(platform)
    if not name:
        raise ValueError(f"不支持的平台：{platform}")
    ok = open_platform_login(platform, log)
    if ok:
        accounts_store.set_account_login_state(platform, True, "")
    return {"platform": platform, "ok": ok}
