"""账号数据工作台：SQLite 表结构、播放优先聚合、每日作品快照与跨平台同作品归组。"""
from __future__ import annotations

import difflib
import json
import re
import sqlite3
import statistics
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from . import store

PLATFORMS = ("douyin", "xhs", "channels")
PLATFORM_NAMES = {
    "douyin": "抖音",
    "xhs": "小红书",
    "channels": "视频号",
}

ACCOUNTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS my_accounts (
    platform TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    login_state TEXT NOT NULL DEFAULT '',
    login_checked_at TEXT,
    synced_at TEXT,
    video_count INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS my_followers_daily (
    day TEXT NOT NULL,
    platform TEXT NOT NULL,
    total INTEGER NOT NULL,
    gain INTEGER,
    loss INTEGER,
    source TEXT NOT NULL DEFAULT 'live',
    collected_at TEXT,
    PRIMARY KEY (day, platform)
);

CREATE TABLE IF NOT EXISTS my_video_groups (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS my_videos (
    platform TEXT NOT NULL,
    video_id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    cover TEXT NOT NULL DEFAULT '',
    published_at TEXT,
    views INTEGER,
    likes INTEGER,
    comments INTEGER,
    favorites INTEGER,
    shares INTEGER,
    extra TEXT NOT NULL DEFAULT '{}',
    group_id TEXT REFERENCES my_video_groups(id) ON DELETE SET NULL,
    review_note TEXT NOT NULL DEFAULT '',
    collected_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (platform, video_id)
);
CREATE INDEX IF NOT EXISTS my_videos_platform_pub ON my_videos(platform, published_at DESC);
CREATE INDEX IF NOT EXISTS my_videos_group ON my_videos(group_id);

CREATE TABLE IF NOT EXISTS my_video_snapshots (
    day TEXT NOT NULL,
    platform TEXT NOT NULL,
    video_id TEXT NOT NULL,
    views INTEGER,
    likes INTEGER,
    comments INTEGER,
    favorites INTEGER,
    shares INTEGER,
    collected_at TEXT,
    PRIMARY KEY (day, platform, video_id)
);
CREATE INDEX IF NOT EXISTS my_video_snapshots_vid ON my_video_snapshots(platform, video_id, day);

CREATE TABLE IF NOT EXISTS my_platform_daily (
    day TEXT NOT NULL,
    platform TEXT NOT NULL,
    views INTEGER,
    videos INTEGER,
    collected_at TEXT,
    PRIMARY KEY (day, platform)
);
"""


def now_iso() -> str:
    return datetime.now(store.TZ).isoformat(timespec="seconds")


def today_str() -> str:
    return datetime.now(store.TZ).strftime("%Y-%m-%d")


def day_from_iso(iso_text: str | None) -> str:
    if not iso_text:
        return today_str()
    try:
        dt = datetime.fromisoformat(iso_text.replace("Z", "+00:00"))
        return dt.astimezone(store.TZ).strftime("%Y-%m-%d")
    except ValueError:
        return today_str()


def init_accounts() -> None:
    with store.connect() as conn:
        conn.executescript(ACCOUNTS_SCHEMA)
        for pid in PLATFORMS:
            conn.execute(
                "INSERT OR IGNORE INTO my_accounts(platform, name, enabled) VALUES (?, ?, 1)",
                (pid, PLATFORM_NAMES[pid]),
            )


def set_account_login_state(platform: str, ok: bool, detail: str = "") -> None:
    if platform not in PLATFORM_NAMES:
        return
    ts = now_iso()
    state = "ok" if ok else "expired"
    with store.connect() as conn:
        conn.execute(
            """
            UPDATE my_accounts
               SET login_state=?, login_checked_at=?,
                   error=CASE WHEN ? THEN '' ELSE COALESCE(NULLIF(?, ''), error) END
             WHERE platform=?
            """,
            (state, ts, ok, detail[:220], platform),
        )


def set_account_error(platform: str, error: str) -> None:
    if platform not in PLATFORM_NAMES:
        return
    with store.connect() as conn:
        conn.execute(
            "UPDATE my_accounts SET error=? WHERE platform=?",
            (error[:240], platform),
        )


def save_followers(platform: str, total: int, *, today_net: int = 0, history: list[dict] | None = None) -> int:
    """保存今天实测粉丝数并回填平台自带的历史趋势（不覆盖已有的 live 实测日）。"""
    if platform not in PLATFORM_NAMES:
        return 0
    ts = now_iso()
    today = today_str()
    backfilled = 0
    hist = [h for h in (history or []) if h.get("day") and h["day"] < today]
    hist.sort(key=lambda x: x["day"], reverse=True)
    if hist and hist[0].get("total") is None:
        running = total - (today_net or 0)
        for item in hist:
            item["total"] = running
            running -= item.get("net") or 0

    with store.connect() as conn:
        conn.execute(
            """
            INSERT INTO my_followers_daily(day, platform, total, gain, loss, source, collected_at)
            VALUES (?, ?, ?, NULL, NULL, 'live', ?)
            ON CONFLICT(day, platform) DO UPDATE SET
                total=excluded.total,
                source='live',
                collected_at=excluded.collected_at
            """,
            (today, platform, int(total), ts),
        )
        for item in hist:
            if item.get("total") is None:
                continue
            existing = conn.execute(
                "SELECT source FROM my_followers_daily WHERE day=? AND platform=?",
                (item["day"], platform),
            ).fetchone()
            if existing and existing["source"] == "live":
                continue
            gain = item.get("gain")
            if gain is None and (item.get("net") or 0) > 0:
                gain = item["net"]
            loss = item.get("loss")
            conn.execute(
                """
                INSERT INTO my_followers_daily(day, platform, total, gain, loss, source, collected_at)
                VALUES (?, ?, ?, ?, ?, 'backfill', ?)
                ON CONFLICT(day, platform) DO UPDATE SET
                    total=excluded.total,
                    gain=COALESCE(excluded.gain, my_followers_daily.gain),
                    loss=COALESCE(excluded.loss, my_followers_daily.loss),
                    source=excluded.source,
                    collected_at=excluded.collected_at
                """,
                (item["day"], platform, int(item["total"]), gain, loss, ts),
            )
            backfilled += 1
    return backfilled


def save_platform_videos(
    platform: str,
    rows: list[dict],
    *,
    synced_at: str | None = None,
    full_sync: bool = True,
) -> dict:
    """更新某平台作品并写入当日快照（full_sync=False 时保留历史老作品，不置 active=0）。"""
    if platform not in PLATFORM_NAMES:
        raise ValueError(f"不支持的平台：{platform}")
    ts = synced_at or now_iso()
    day = day_from_iso(ts)
    dedup: dict[str, dict] = {}
    for row in rows:
        vid = str(row.get("video_id") or row.get("id") or "").strip()
        if not vid:
            continue
        dedup[vid] = row

    clean_rows = list(dedup.values())
    shrink_guarded = False
    with store.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        prev_active = conn.execute(
            "SELECT COUNT(*) AS cnt FROM my_videos WHERE active=1 AND platform=?",
            (platform,),
        ).fetchone()["cnt"]

        # 视频号无原生 ID 的条目：优先按发布时间（精确到分钟）复用库内已有 ch_ 编号，避免跨年时间格式变化导致裂变
        existing_ch_by_min: dict[str, list[dict]] = {}
        if platform == "channels":
            for r in conn.execute(
                "SELECT video_id, published_at, title FROM my_videos WHERE platform='channels' AND video_id LIKE 'ch_%' ORDER BY active DESC"
            ).fetchall():
                p_min = (r["published_at"] or "")[:16]
                if len(p_min) == 16:
                    existing_ch_by_min.setdefault(p_min, []).append(dict(r))

        # 全量同步防缩水保护锁：若库内已有 ≥10 条作品而本次读取不足原有数量的 75%，保留老作品不置 active=0
        effective_full = bool(full_sync)
        if effective_full and prev_active >= 10 and len(clean_rows) < max(5, int(prev_active * 0.75)):
            effective_full = False
            shrink_guarded = True

        if effective_full:
            conn.execute("UPDATE my_videos SET active=0 WHERE platform=?", (platform,))
        for row in clean_rows:
            vid = str(row.get("video_id") or row.get("id")).strip()
            title = str(row.get("title") or vid).strip() or "未命名作品"
            url = str(row.get("url") or "").strip()
            cover = str(row.get("cover") or "").strip()
            published_at = row.get("published_at") or row.get("publishedAt") or None
            if platform == "channels" and vid.startswith("ch_") and published_at:
                already = conn.execute(
                    "SELECT 1 FROM my_videos WHERE platform='channels' AND video_id=?",
                    (vid,),
                ).fetchone()
                if not already:
                    cands = existing_ch_by_min.get(str(published_at)[:16]) or []
                    if len(cands) == 1:
                        vid = cands[0]["video_id"]
                    elif len(cands) > 1:
                        norm_t = _normalize_title(title)
                        matched_c = next((c for c in cands if _normalize_title(c["title"]) == norm_t), None)
                        if matched_c:
                            vid = matched_c["video_id"]
            views = _int_or_none(row.get("views"))
            likes = _int_or_none(row.get("likes"))
            comments = _int_or_none(row.get("comments"))
            favorites = _int_or_none(row.get("favorites"))
            shares = _int_or_none(row.get("shares"))
            extra_val = row.get("extra")
            extra = extra_val if isinstance(extra_val, str) else json.dumps(extra_val or {}, ensure_ascii=False)

            conn.execute(
                """
                INSERT INTO my_videos(
                    platform, video_id, title, url, cover, published_at,
                    views, likes, comments, favorites, shares, extra,
                    collected_at, active
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                ON CONFLICT(platform, video_id) DO UPDATE SET
                    title=excluded.title,
                    url=CASE WHEN excluded.url<>'' THEN excluded.url ELSE my_videos.url END,
                    cover=CASE WHEN excluded.cover<>'' THEN excluded.cover ELSE my_videos.cover END,
                    published_at=COALESCE(excluded.published_at, my_videos.published_at),
                    views=COALESCE(excluded.views, my_videos.views),
                    likes=COALESCE(excluded.likes, my_videos.likes),
                    comments=COALESCE(excluded.comments, my_videos.comments),
                    favorites=COALESCE(excluded.favorites, my_videos.favorites),
                    shares=COALESCE(excluded.shares, my_videos.shares),
                    extra=excluded.extra,
                    collected_at=excluded.collected_at,
                    active=1
                """,
                (
                    platform, vid, title, url, cover, published_at,
                    views, likes, comments, favorites, shares, extra, ts,
                ),
            )
            conn.execute(
                """
                INSERT INTO my_video_snapshots(
                    day, platform, video_id, views, likes, comments, favorites, shares, collected_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(day, platform, video_id) DO UPDATE SET
                    views=COALESCE(excluded.views, my_video_snapshots.views),
                    likes=COALESCE(excluded.likes, my_video_snapshots.likes),
                    comments=COALESCE(excluded.comments, my_video_snapshots.comments),
                    favorites=COALESCE(excluded.favorites, my_video_snapshots.favorites),
                    shares=COALESCE(excluded.shares, my_video_snapshots.shares),
                    collected_at=excluded.collected_at
                """,
                (day, platform, vid, views, likes, comments, favorites, shares, ts),
            )

        agg = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(views), 0) AS total_views FROM my_videos WHERE active=1 AND platform=?",
            (platform,),
        ).fetchone()
        active_count = agg["cnt"]
        total_views = agg["total_views"]
        conn.execute(
            """
            INSERT INTO my_platform_daily(day, platform, views, videos, collected_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(day, platform) DO UPDATE SET
                views=excluded.views,
                videos=excluded.videos,
                collected_at=excluded.collected_at
            """,
            (day, platform, total_views, active_count, ts),
        )
        conn.execute(
            """
            UPDATE my_accounts
               SET synced_at=?, video_count=?, login_state='ok', login_checked_at=?, error=''
             WHERE platform=?
            """,
            (ts, active_count, ts, platform),
        )
    return {
        "platform": platform,
        "scanned": len(clean_rows),
        "count": active_count,
        "views": total_views,
        "day": day,
        "shrink_guarded": shrink_guarded,
    }


def get_account_row(platform: str) -> dict | None:
    return store.one_row("SELECT * FROM my_accounts WHERE platform=?", (platform,))


def _int_or_none(val) -> int | None:
    if val is None or val == "":
        return None
    try:
        n = int(val)
        return n if n >= 0 else None
    except (ValueError, TypeError):
        return None


def _clean_display_title(title: str) -> str:
    """去掉 #话题 标签噪音，得到干净可读的视频主标题。"""
    cleaned = re.sub(r"[#＃][^\s#＃，。！？、；：,.!?;:]+", "", title or "")
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" \t\r\n-—–·|｜")
    return cleaned


def _normalize_title(title: str) -> str:
    cleaned = _clean_display_title(title)
    cleaned = re.sub(r"[\s\-_—–·•|｜/\\,，。！？!?：:；;\"'“”‘’()（）\[\]【】《》~～]+", "", cleaned)
    return cleaned.lower().strip()


def _canonical_title(members: list[dict]) -> str:
    """主标题优先级：抖音 > 小红书 > 视频号（优先取去掉 #标签 后的干净正文标题）。"""
    order = {"douyin": 0, "xhs": 1, "channels": 2}
    ordered = sorted(members, key=lambda m: (order.get(m["platform"], 9), -(m.get("views") or 0)))
    for m in ordered:
        clean = _clean_display_title(m.get("title") or "")
        if len(clean) >= 2:
            return clean
    for m in ordered:
        raw = (m.get("title") or "").strip()
        if raw:
            return raw
    return "未命名作品"


def _title_similarity(a: str, b: str) -> float:
    na, nb = _normalize_title(a), _normalize_title(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    if min(len(na), len(nb)) >= 6 and (na in nb or nb in na):
        return 0.9
    return difflib.SequenceMatcher(None, na, nb).ratio()


def _published_ts(iso_text: str | None) -> float:
    if not iso_text:
        return 0.0
    try:
        return datetime.fromisoformat(iso_text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _compute_snapshot_deltas(conn: sqlite3.Connection) -> dict[tuple[str, str], dict]:
    """为每条作品计算近 7 天快照增量与快照天数。"""
    rows = conn.execute(
        """
        SELECT day, platform, video_id, views, likes, comments, favorites, shares
          FROM my_video_snapshots
         ORDER BY platform, video_id, day ASC
        """
    ).fetchall()
    by_vid: dict[tuple[str, str], list[dict]] = {}
    for r in rows:
        by_vid.setdefault((r["platform"], r["video_id"]), []).append(dict(r))

    out: dict[tuple[str, str], dict] = {}
    for key, snaps in by_vid.items():
        latest = snaps[-1]
        latest_day = datetime.strptime(latest["day"], "%Y-%m-%d")
        target_7d = (latest_day - timedelta(days=7)).strftime("%Y-%m-%d")
        base = None
        if len(snaps) >= 2:
            older = [s for s in snaps[:-1] if s["day"] <= target_7d]
            base = older[-1] if older else snaps[0]
        delta_views = None
        delta_likes = None
        if base and latest["views"] is not None and base["views"] is not None:
            delta_views = max(0, latest["views"] - base["views"])
        if base and latest["likes"] is not None and base["likes"] is not None:
            delta_likes = max(0, latest["likes"] - base["likes"])
        out[key] = {
            "snapshot_days": len(snaps),
            "delta_7d_views": delta_views,
            "delta_7d_likes": delta_likes,
            "base_day": base["day"] if base else None,
            "latest_day": latest["day"],
        }
    return out


def _enrich_videos(conn: sqlite3.Connection, raw_rows: list[sqlite3.Row]) -> list[dict]:
    deltas = _compute_snapshot_deltas(conn)
    group_counts: dict[str, set[str]] = {}
    views_by_platform: dict[str, list[int]] = {}
    for r in raw_rows:
        if r["group_id"]:
            group_counts.setdefault(r["group_id"], set()).add(r["platform"])
        if r["views"] is not None and r["views"] > 0:
            views_by_platform.setdefault(r["platform"], []).append(r["views"])

    medians = {
        p: statistics.median(vals) if vals else 0
        for p, vals in views_by_platform.items()
    }
    now_ts = datetime.now(store.TZ).timestamp()
    enriched = []
    for r in raw_rows:
        item = dict(r)
        item["extra"] = json.loads(item.get("extra") or "{}")
        item["platform_name"] = PLATFORM_NAMES.get(item["platform"], item["platform"])
        views = item.get("views") or 0
        likes = item.get("likes") or 0
        comments = item.get("comments") or 0
        favorites = item.get("favorites") or 0
        shares = item.get("shares") or 0
        interactions = likes + comments + favorites + shares
        item["interactions"] = interactions
        item["interaction_rate"] = round(interactions / views, 4) if views > 0 else None
        item["save_rate"] = round(favorites / views, 4) if views > 0 else None
        item["like_rate"] = round(likes / views, 4) if views > 0 else None

        med = medians.get(item["platform"]) or 0
        item["median_views"] = round(med) if med else None
        item["multiple"] = round(views / med, 2) if med > 0 and views > 0 else None

        pub_ts = _published_ts(item.get("published_at"))
        item["published_ts"] = pub_ts
        item["is_new"] = bool(pub_ts and (now_ts - pub_ts) <= 7 * 86400)

        snap = deltas.get((item["platform"], item["video_id"])) or {}
        item["snapshot_days"] = snap.get("snapshot_days", 0)
        item["delta_7d_views"] = snap.get("delta_7d_views")
        item["delta_7d_likes"] = snap.get("delta_7d_likes")
        item["group_platform_count"] = len(group_counts.get(item.get("group_id") or "", set()))
        enriched.append(item)
    return enriched


def list_account_videos(
    platform: str | None = None,
    days: int | None = None,
    q: str | None = None,
    sort: str = "views",
    grouped_only: bool = False,
) -> list[dict]:
    with store.connect() as conn:
        raw = conn.execute("SELECT * FROM my_videos WHERE active=1").fetchall()
        items = _enrich_videos(conn, raw)

    if platform and platform in PLATFORM_NAMES:
        items = [x for x in items if x["platform"] == platform]
    if days and days > 0:
        cutoff_ts = (datetime.now(store.TZ) - timedelta(days=days)).timestamp()
        items = [x for x in items if x["published_ts"] >= cutoff_ts]
    if q and q.strip():
        needle = q.strip().lower()
        items = [x for x in items if needle in (x["title"] or "").lower() or needle in (x.get("review_note") or "").lower()]
    if grouped_only:
        items = [x for x in items if x["group_platform_count"] > 1]

    key_map = {
        "views": lambda x: (x["views"] if x["views"] is not None else -1, x["published_ts"]),
        "delta7d": lambda x: (
            x["delta_7d_views"] if x["delta_7d_views"] is not None else -1,
            x["views"] if x["views"] is not None else -1,
        ),
        "published": lambda x: (x["published_ts"], x["views"] or 0),
        "likes": lambda x: (x["likes"] if x["likes"] is not None else -1, x["views"] or 0),
        "favorites": lambda x: (x["favorites"] if x["favorites"] is not None else -1, x["views"] or 0),
        "comments": lambda x: (x["comments"] if x["comments"] is not None else -1, x["views"] or 0),
        "rate": lambda x: (x["interaction_rate"] if x["interaction_rate"] is not None else -1, x["views"] or 0),
        "multiple": lambda x: (x["multiple"] if x["multiple"] is not None else -1, x["views"] or 0),
    }
    items.sort(key=key_map.get(sort, key_map["views"]), reverse=True)
    return items


def video_detail(platform: str, video_id: str) -> dict | None:
    with store.connect() as conn:
        raw = conn.execute("SELECT * FROM my_videos WHERE active=1").fetchall()
        items = _enrich_videos(conn, raw)
        target = next((x for x in items if x["platform"] == platform and x["video_id"] == video_id), None)
        if not target:
            return None

        snaps = [
            dict(r)
            for r in conn.execute(
                """
                SELECT day, views, likes, comments, favorites, shares
                  FROM my_video_snapshots
                 WHERE platform=? AND video_id=?
                 ORDER BY day ASC
                """,
                (platform, video_id),
            ).fetchall()
        ]
        target["snapshots"] = snaps

        cross = []
        if target.get("group_id"):
            cross = [
                {
                    "platform": x["platform"],
                    "platform_name": x["platform_name"],
                    "video_id": x["video_id"],
                    "title": x["title"],
                    "url": x["url"],
                    "published_at": x["published_at"],
                    "views": x["views"],
                    "likes": x["likes"],
                    "comments": x["comments"],
                    "favorites": x["favorites"],
                    "shares": x["shares"],
                    "interaction_rate": x["interaction_rate"],
                    "delta_7d_views": x["delta_7d_views"],
                    "extra": x["extra"],
                }
                for x in items
                if x.get("group_id") == target["group_id"]
            ]
            cross.sort(key=lambda x: x["views"] or 0, reverse=True)
        target["cross_platform"] = cross

        # 自动推荐可能的跨平台同题候选（未绑定到同组时给用户一键关联）
        candidates = []
        for other in items:
            if other["platform"] == platform:
                continue
            if target.get("group_id") and other.get("group_id") == target["group_id"]:
                continue
            score = _title_similarity(target["title"], other["title"])
            if score >= 0.45:
                candidates.append({
                    "platform": other["platform"],
                    "platform_name": other["platform_name"],
                    "video_id": other["video_id"],
                    "title": other["title"],
                    "views": other["views"],
                    "published_at": other["published_at"],
                    "score": round(score, 2),
                })
        candidates.sort(key=lambda x: (x["score"], x["views"] or 0), reverse=True)
        target["group_candidates"] = candidates[:6]
        return target


def update_video_note(platform: str, video_id: str, note: str) -> dict:
    with store.connect() as conn:
        cur = conn.execute(
            "UPDATE my_videos SET review_note=? WHERE platform=? AND video_id=?",
            (note.strip(), platform, video_id),
        )
        if cur.rowcount == 0:
            raise ValueError("作品不存在")
    return {"ok": True, "review_note": note.strip()}


def link_videos_group(members: list[dict], title: str | None = None) -> dict:
    """将多条不同平台作品绑定为同一跨平台作品组。"""
    if len(members) < 2:
        raise ValueError("至少需要选择 2 条作品进行关联")
    with store.connect() as conn:
        rows = []
        for m in members:
            row = conn.execute(
                "SELECT platform, video_id, title, group_id FROM my_videos WHERE platform=? AND video_id=? AND active=1",
                (m["platform"], m["video_id"]),
            ).fetchone()
            if row:
                rows.append(dict(row))
        if len(rows) < 2:
            raise ValueError("有效作品不足 2 条")
        existing_gid = next((r["group_id"] for r in rows if r["group_id"]), None)
        gid = existing_gid or ("grp_" + uuid.uuid4().hex[:10])
        group_title = (title or rows[0]["title"]).strip() or "跨平台同题作品"
        conn.execute(
            "INSERT OR IGNORE INTO my_video_groups(id, title, created_at) VALUES (?, ?, ?)",
            (gid, group_title, now_iso()),
        )
        for r in rows:
            # 同一作品组内每个平台最多保留 1 条作品，避免同平台绑 2 条导致播放量重复累加
            conn.execute(
                "UPDATE my_videos SET group_id=NULL WHERE group_id=? AND platform=? AND video_id<>?",
                (gid, r["platform"], r["video_id"]),
            )
            conn.execute(
                "UPDATE my_videos SET group_id=? WHERE platform=? AND video_id=?",
                (gid, r["platform"], r["video_id"]),
            )
        _cleanup_orphan_groups(conn)
    return {"ok": True, "group_id": gid, "count": len(rows)}


def unlink_video_from_group(platform: str, video_id: str) -> dict:
    with store.connect() as conn:
        conn.execute(
            "UPDATE my_videos SET group_id=NULL WHERE platform=? AND video_id=?",
            (platform, video_id),
        )
        _cleanup_orphan_groups(conn)
    return {"ok": True}


def _cleanup_orphan_groups(conn: sqlite3.Connection) -> None:
    orphans = conn.execute(
        """
        SELECT g.id FROM my_video_groups g
         LEFT JOIN my_videos v ON v.group_id=g.id AND v.active=1
         GROUP BY g.id
        HAVING COUNT(v.video_id) < 2
        """
    ).fetchall()
    for row in orphans:
        conn.execute("UPDATE my_videos SET group_id=NULL WHERE group_id=?", (row["id"],))
        conn.execute("DELETE FROM my_video_groups WHERE id=?", (row["id"],))


def auto_group_videos(threshold: float = 0.72) -> dict:
    """两阶段智能归组：
    1) 去 #标签 后按标题相似度匹配不同平台的同题视频；
    2) 针对视频号「只填标签无正文」的情况，按发布时间相差 ≤ 24 小时自动归入同一期抖音/小红书作品。
    """
    with store.connect() as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM my_videos WHERE active=1 ORDER BY views DESC").fetchall()]
        created = 0
        matched = 0
        by_plat: dict[str, list[dict]] = {}
        for r in rows:
            r["_pub_ts"] = _published_ts(r.get("published_at"))
            by_plat.setdefault(r["platform"], []).append(r)

        def group_platforms(gid: str) -> set[str]:
            return {x["platform"] for x in rows if x.get("group_id") == gid}

        # 阶段 1：去标签标题相似度匹配
        for seed in rows:
            if not _normalize_title(seed["title"]):
                continue
            best_matches = []
            for other_plat, candidates in by_plat.items():
                if other_plat == seed["platform"]:
                    continue
                if seed["group_id"] and other_plat in group_platforms(seed["group_id"]):
                    continue
                best = None
                best_score = threshold
                for cand in candidates:
                    if cand["group_id"] and seed["group_id"] and cand["group_id"] != seed["group_id"]:
                        continue
                    if cand["group_id"] and not seed["group_id"]:
                        continue
                    score = _title_similarity(seed["title"], cand["title"])
                    if score >= best_score:
                        best_score = score
                        best = cand
                if best:
                    best_matches.append(best)
            if not best_matches:
                continue
            gid = seed["group_id"] or ("grp_" + uuid.uuid4().hex[:10])
            if not seed["group_id"]:
                conn.execute(
                    "INSERT OR IGNORE INTO my_video_groups(id, title, created_at) VALUES (?, ?, ?)",
                    (gid, _canonical_title([seed, *best_matches]), now_iso()),
                )
                conn.execute(
                    "UPDATE my_videos SET group_id=? WHERE platform=? AND video_id=?",
                    (gid, seed["platform"], seed["video_id"]),
                )
                seed["group_id"] = gid
                created += 1
            for m in best_matches:
                if m["group_id"] != gid:
                    conn.execute(
                        "UPDATE my_videos SET group_id=? WHERE platform=? AND video_id=?",
                        (gid, m["platform"], m["video_id"]),
                    )
                    m["group_id"] = gid
                    matched += 1

        # 阶段 2：纯标签/无正文作品（常见于视频号只填 #话题）按发布时间 ±24 小时自动匹配
        for row in rows:
            if row["group_id"]:
                continue
            if len(_normalize_title(row["title"])) >= 4 or not row["_pub_ts"]:
                continue
            best_target = None
            best_diff = 24 * 3600 + 1
            for other in rows:
                if other["platform"] == row["platform"] or not other["_pub_ts"]:
                    continue
                if other["group_id"] and row["platform"] in group_platforms(other["group_id"]):
                    continue
                diff = abs(row["_pub_ts"] - other["_pub_ts"])
                if diff < best_diff:
                    best_diff = diff
                    best_target = other
            if not best_target:
                continue
            gid = best_target["group_id"] or ("grp_" + uuid.uuid4().hex[:10])
            if not best_target["group_id"]:
                conn.execute(
                    "INSERT OR IGNORE INTO my_video_groups(id, title, created_at) VALUES (?, ?, ?)",
                    (gid, _canonical_title([best_target, row]), now_iso()),
                )
                conn.execute(
                    "UPDATE my_videos SET group_id=? WHERE platform=? AND video_id=?",
                    (gid, best_target["platform"], best_target["video_id"]),
                )
                best_target["group_id"] = gid
                created += 1
            conn.execute(
                "UPDATE my_videos SET group_id=? WHERE platform=? AND video_id=?",
                (gid, row["platform"], row["video_id"]),
            )
            row["group_id"] = gid
            matched += 1

        _cleanup_orphan_groups(conn)
    return {"created_groups": created, "linked_videos": matched}


def _build_merged_items(conn: sqlite3.Connection, enriched: list[dict]) -> list[dict]:
    """按作品聚合成「一条视频一行」：优先抖音主标题、汇总三端播放与点赞、计算领跑平台。"""
    buckets: dict[str, list[dict]] = {}
    for v in enriched:
        key = v["group_id"] if v.get("group_id") else f"single:{v['platform']}:{v['video_id']}"
        buckets.setdefault(key, []).append(v)

    now_ts = datetime.now(store.TZ).timestamp()
    out = []
    for item_key, members in buckets.items():
        by_p: dict[str, dict] = {}
        for m in members:
            cur = by_p.get(m["platform"])
            if cur is None or (m["views"] or 0) > (cur["views"] or 0):
                by_p[m["platform"]] = m

        present_plats = [pid for pid in PLATFORMS if pid in by_p]
        canonical_members = [by_p[pid] for pid in present_plats]
        title = _canonical_title(canonical_members)
        pub_times = [m["published_ts"] for m in canonical_members if m["published_ts"] > 0]
        pub_ts = max(pub_times) if pub_times else 0.0
        pub_iso = next(
            (m["published_at"] for m in sorted(canonical_members, key=lambda x: x["published_ts"], reverse=True) if m.get("published_at")),
            None,
        )

        total_views = sum((m["views"] or 0) for m in canonical_members)
        total_likes = sum((m["likes"] or 0) for m in canonical_members)
        total_comments = sum((m["comments"] or 0) for m in canonical_members)
        total_favs = sum((m["favorites"] or 0) for m in canonical_members)
        total_shares = sum((m["shares"] or 0) for m in canonical_members)
        total_inter = total_likes + total_comments + total_favs + total_shares
        inter_rate = round(total_inter / total_views, 4) if total_views > 0 else None

        deltas = [m["delta_7d_views"] for m in canonical_members if m.get("delta_7d_views") is not None]
        delta_7d_views = sum(deltas) if deltas else None

        # 领跑平台（至少覆盖 2 平台且总播放 > 0 时标出冠军平台和占比）
        leader_platform = None
        leader_name = None
        leader_share = None
        if len(present_plats) >= 2 and total_views > 0:
            top_pid = max(present_plats, key=lambda pid: by_p[pid]["views"] or 0)
            top_views = by_p[top_pid]["views"] or 0
            leader_platform = top_pid
            leader_name = PLATFORM_NAMES[top_pid]
            leader_share = round(top_views / total_views, 4)

        note = next((m["review_note"] for m in members if (m.get("review_note") or "").strip()), "")

        per_platform = {}
        for pid in PLATFORMS:
            m = by_p.get(pid)
            per_platform[pid] = {
                "platform": pid,
                "platform_name": PLATFORM_NAMES[pid],
                "video_id": m["video_id"],
                "title": m["title"],
                "clean_title": _clean_display_title(m["title"]) or m["title"],
                "url": m["url"],
                "published_at": m["published_at"],
                "views": m["views"],
                "likes": m["likes"],
                "comments": m["comments"],
                "favorites": m["favorites"],
                "shares": m["shares"],
                "interactions": m["interactions"],
                "interaction_rate": m["interaction_rate"],
                "like_rate": m["like_rate"],
                "save_rate": m["save_rate"],
                "delta_7d_views": m["delta_7d_views"],
                "multiple": m["multiple"],
                "extra": m["extra"],
            } if m else None

        out.append({
            "item_key": item_key,
            "group_id": item_key if not item_key.startswith("single:") else None,
            "title": title,
            "platforms": present_plats,
            "platform_count": len(present_plats),
            "published_at": pub_iso,
            "published_ts": pub_ts,
            "is_new": bool(pub_ts and (now_ts - pub_ts) <= 7 * 86400),
            "views": total_views,
            "likes": total_likes,
            "comments": total_comments,
            "favorites": total_favs,
            "shares": total_shares,
            "interactions": total_inter,
            "interaction_rate": inter_rate,
            "delta_7d_views": delta_7d_views,
            "leader_platform": leader_platform,
            "leader_name": leader_name,
            "leader_share": leader_share,
            "review_note": note,
            "per_platform": per_platform,
            "member_keys": [{"platform": m["platform"], "video_id": m["video_id"]} for m in members],
        })
    return out


def list_merged_items(
    platform: str | None = None,
    days: int | None = None,
    q: str | None = None,
    sort: str = "views",
    multi_only: bool = False,
) -> dict:
    """按作品聚合返回列表；当指定单个平台时，显示该平台口径的播放与点赞。"""
    with store.connect() as conn:
        raw = conn.execute("SELECT * FROM my_videos WHERE active=1").fetchall()
        enriched = _enrich_videos(conn, raw)
        all_items = _build_merged_items(conn, enriched)

    counts = {
        "all": len(all_items),
        "douyin": sum(1 for x in all_items if x["per_platform"]["douyin"] is not None),
        "xhs": sum(1 for x in all_items if x["per_platform"]["xhs"] is not None),
        "channels": sum(1 for x in all_items if x["per_platform"]["channels"] is not None),
    }

    items = all_items
    if platform and platform in PLATFORM_NAMES:
        items = [x for x in items if x["per_platform"].get(platform) is not None]
    if days and days > 0:
        cutoff_ts = (datetime.now(store.TZ) - timedelta(days=days)).timestamp()
        items = [x for x in items if x["published_ts"] >= cutoff_ts]
    if q and q.strip():
        needle = q.strip().lower()
        def _matches(x):
            if needle in (x["title"] or "").lower() or needle in (x.get("review_note") or "").lower():
                return True
            return any(
                x["per_platform"][p] and needle in (x["per_platform"][p]["title"] or "").lower()
                for p in PLATFORMS
            )
        items = [x for x in items if _matches(x)]
    if multi_only:
        items = [x for x in items if x["platform_count"] >= 2]

    # 根据是否选中单平台，决定列表展示与排序使用的口径数值
    scoped = []
    for x in items:
        row = dict(x)
        if platform and platform in PLATFORM_NAMES:
            pm = x["per_platform"][platform]
            row["display_views"] = pm["views"] or 0
            row["display_likes"] = pm["likes"] or 0
            row["display_delta_7d"] = pm["delta_7d_views"]
            row["display_rate"] = pm["interaction_rate"]
        else:
            row["display_views"] = x["views"]
            row["display_likes"] = x["likes"]
            row["display_delta_7d"] = x["delta_7d_views"]
            row["display_rate"] = x["interaction_rate"]
        scoped.append(row)

    key_map = {
        "views": lambda x: (x["display_views"], x["published_ts"]),
        "delta7d": lambda x: (x["display_delta_7d"] if x["display_delta_7d"] is not None else -1, x["display_views"]),
        "published": lambda x: (x["published_ts"], x["display_views"]),
        "likes": lambda x: (x["display_likes"], x["display_views"]),
        "rate": lambda x: (x["display_rate"] if x["display_rate"] is not None else -1, x["display_views"]),
    }
    scoped.sort(key=key_map.get(sort, key_map["views"]), reverse=True)
    return {"counts": counts, "items": scoped}


def merged_item_detail(item_key: str) -> dict | None:
    """获取单条聚合作品的完整三端对比详情、合并/分平台每日快照走势与关联候选。"""
    with store.connect() as conn:
        raw = conn.execute("SELECT * FROM my_videos WHERE active=1").fetchall()
        enriched = _enrich_videos(conn, raw)
        all_items = _build_merged_items(conn, enriched)
        target = next((x for x in all_items if x["item_key"] == item_key), None)
        if not target:
            # 兼容传 platform/video_id 或旧路由
            if item_key.startswith("single:"):
                parts = item_key.split(":", 2)
                if len(parts) == 3:
                    target = next(
                        (x for x in all_items if any(m["platform"] == parts[1] and m["video_id"] == parts[2] for m in x["member_keys"])),
                        None,
                    )
        if not target:
            return None

        # 读取各平台每日快照，并合成三端合计走势
        platform_snaps: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
        all_days: set[str] = set()
        for pid in PLATFORMS:
            pm = target["per_platform"].get(pid)
            if not pm:
                continue
            rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT day, views, likes, comments, favorites, shares
                      FROM my_video_snapshots
                     WHERE platform=? AND video_id=?
                     ORDER BY day ASC
                    """,
                    (pid, pm["video_id"]),
                ).fetchall()
            ]
            platform_snaps[pid] = rows
            for r in rows:
                all_days.add(r["day"])

        sorted_days = sorted(all_days)
        by_plat_day = {
            pid: {r["day"]: r["views"] for r in platform_snaps[pid] if r["views"] is not None}
            for pid in PLATFORMS
        }
        last_known = {pid: None for pid in PLATFORMS}
        combined_snaps = []
        for day in sorted_days:
            total = 0
            has_any = False
            for pid in PLATFORMS:
                if day in by_plat_day[pid]:
                    last_known[pid] = by_plat_day[pid][day]
                if last_known[pid] is not None:
                    total += last_known[pid]
                    has_any = True
            if has_any:
                combined_snaps.append({"day": day, "views": total})

        # 缺失平台的候选推荐（方便把错配或漏配的平台一键补绑进来）
        missing_plats = [pid for pid in PLATFORMS if target["per_platform"].get(pid) is None]
        candidates = []
        if missing_plats:
            for other in enriched:
                if other["platform"] not in missing_plats:
                    continue
                if target["group_id"] and other.get("group_id") == target["group_id"]:
                    continue
                title_score = _title_similarity(target["title"], other["title"])
                time_bonus = 0.0
                if target["published_ts"] and other["published_ts"]:
                    diff_hours = abs(target["published_ts"] - other["published_ts"]) / 3600.0
                    if diff_hours <= 24:
                        time_bonus = 0.45
                    elif diff_hours <= 72:
                        time_bonus = 0.2
                score = round(min(1.0, max(title_score, time_bonus)), 2)
                if score >= 0.35:
                    candidates.append({
                        "platform": other["platform"],
                        "platform_name": other["platform_name"],
                        "video_id": other["video_id"],
                        "title": other["title"],
                        "clean_title": _clean_display_title(other["title"]) or other["title"],
                        "views": other["views"],
                        "likes": other["likes"],
                        "published_at": other["published_at"],
                        "score": score,
                    })
            candidates.sort(key=lambda c: (c["score"], c["views"] or 0), reverse=True)

        detail = dict(target)
        detail["combined_snapshots"] = combined_snaps
        detail["platform_snapshots"] = platform_snaps
        detail["candidates"] = candidates[:8]
        return detail


def update_merged_item_note(item_key: str, note: str) -> dict:
    """将复盘笔记同步保存到该作品组的所有平台成员上，保证唯一不分裂。"""
    detail = merged_item_detail(item_key)
    if not detail:
        raise ValueError("作品不存在")
    cleaned = note.strip()
    with store.connect() as conn:
        for m in detail["member_keys"]:
            conn.execute(
                "UPDATE my_videos SET review_note=? WHERE platform=? AND video_id=?",
                (cleaned, m["platform"], m["video_id"]),
            )
    return {"ok": True, "review_note": cleaned}


def accounts_overview() -> dict:
    """播放量核心视角总览数据 + 跨平台同作品对比 Top 5 + 涨势最快 + 粉丝明细。"""
    with store.connect() as conn:
        acc_rows = {r["platform"]: dict(r) for r in conn.execute("SELECT * FROM my_accounts").fetchall()}
        raw_videos = conn.execute("SELECT * FROM my_videos WHERE active=1").fetchall()
        videos = _enrich_videos(conn, raw_videos)
        f_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT day, platform, total, gain, loss, source
                  FROM my_followers_daily
                 WHERE day >= date('now', 'localtime', '-35 day')
                 ORDER BY day ASC
                """
            ).fetchall()
        ]

    # 按平台整理粉丝数据
    f_by_p: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
    for r in f_rows:
        if r["platform"] in f_by_p:
            f_by_p[r["platform"]].append(r)

    def fan_summary(pid: str) -> dict:
        series = f_by_p.get(pid) or []
        if not series:
            return {"total": None, "delta_7d": None, "delta_1d": None, "days": 0, "last_day": None}
        latest = series[-1]
        latest_dt = datetime.strptime(latest["day"], "%Y-%m-%d")
        d7 = (latest_dt - timedelta(days=7)).strftime("%Y-%m-%d")
        prev_1d = series[-2] if len(series) >= 2 else None
        older_7 = [x for x in series[:-1] if x["day"] <= d7]
        prev_7d = older_7[-1] if older_7 else (series[0] if len(series) >= 2 else None)
        return {
            "total": latest["total"],
            "delta_1d": (latest["total"] - prev_1d["total"]) if prev_1d else None,
            "delta_7d": (latest["total"] - prev_7d["total"]) if prev_7d else None,
            "days": len(series),
            "last_day": latest["day"],
        }

    # 按平台统计播放 & 作品
    v_by_p: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
    for v in videos:
        if v["platform"] in v_by_p:
            v_by_p[v["platform"]].append(v)

    platform_cards = []
    total_views = 0
    total_delta_7d_views = 0
    has_any_delta = False
    total_interactions = 0
    total_fans = 0
    total_fans_delta_7d = 0
    has_fans_delta = False

    for pid in PLATFORMS:
        acc = acc_rows.get(pid) or {"platform": pid, "name": PLATFORM_NAMES[pid], "login_state": "", "synced_at": None, "error": ""}
        p_videos = v_by_p[pid]
        p_views = sum((v["views"] or 0) for v in p_videos)
        p_inter = sum((v["interactions"] or 0) for v in p_videos)
        p_deltas = [v["delta_7d_views"] for v in p_videos if v["delta_7d_views"] is not None]
        p_delta_7d = sum(p_deltas) if p_deltas else None
        if p_delta_7d is not None:
            has_any_delta = True
            total_delta_7d_views += p_delta_7d
        total_views += p_views
        total_interactions += p_inter

        fs = fan_summary(pid)
        if fs["total"] is not None:
            total_fans += fs["total"]
        if fs["delta_7d"] is not None:
            has_fans_delta = True
            total_fans_delta_7d += fs["delta_7d"]

        platform_cards.append({
            "platform": pid,
            "name": PLATFORM_NAMES[pid],
            "views": p_views,
            "delta_7d_views": p_delta_7d,
            "video_count": len(p_videos),
            "interactions": p_inter,
            "interaction_rate": round(p_inter / p_views, 4) if p_views > 0 else None,
            "fans": fs["total"],
            "fans_delta_7d": fs["delta_7d"],
            "fans_days": fs["days"],
            "synced_at": acc.get("synced_at"),
            "login_state": acc.get("login_state") or "",
            "error": acc.get("error") or "",
        })

    # 聚合全部作品：左下角「近 7 天跨平台作品对比」只展示最近 7 天发布的视频三端状况
    with store.connect() as conn2:
        merged_all = _build_merged_items(conn2, videos)

    cutoff_7d = (datetime.now(store.TZ) - timedelta(days=7)).timestamp()
    recent_7d_merged = [x for x in merged_all if x["published_ts"] >= cutoff_7d]
    recent_7d_merged.sort(key=lambda x: (x["views"] or 0, x["published_ts"]), reverse=True)

    cross_top = []
    for item in recent_7d_merged:
        cross_top.append({
            "group_id": item["group_id"] or item["item_key"],
            "item_key": item["item_key"],
            "title": item["title"],
            "published_at": item["published_at"],
            "total_views": item["views"],
            "total_likes": item["likes"],
            "platforms": {
                pid: {
                    "views": item["per_platform"][pid]["views"],
                    "likes": item["per_platform"][pid]["likes"],
                    "video_id": item["per_platform"][pid]["video_id"],
                    "interaction_rate": item["per_platform"][pid]["interaction_rate"],
                } if item["per_platform"].get(pid) else None
                for pid in PLATFORMS
            },
        })

    # 涨势最快 Top 5（基于聚合作品，避免同一条视频重复刷屏）
    with_delta = [x for x in merged_all if (x.get("delta_7d_views") or 0) > 0]
    if with_delta:
        with_delta.sort(key=lambda x: (x["delta_7d_views"], x["views"] or 0), reverse=True)
        rising_mode = "delta"
        rising_top = with_delta[:5]
    else:
        recent_sorted = sorted(merged_all, key=lambda x: (x["published_ts"], x["views"] or 0), reverse=True)
        rising_mode = "recent"
        rising_top = recent_sorted[:5]

    rising_count = len(with_delta)
    total_videos = len(videos)
    return {
        "kpis": {
            "total_views": total_views,
            "delta_7d_views": total_delta_7d_views if has_any_delta else None,
            "rising_count": rising_count,
            "total_videos": total_videos,
            "merged_count": len(merged_all),
            "total_interactions": total_interactions,
            "avg_views": round(total_views / len(merged_all)) if merged_all else 0,
            "interaction_rate": round(total_interactions / total_views, 4) if total_views > 0 else None,
            "total_fans": total_fans,
            "fans_delta_7d": total_fans_delta_7d if has_fans_delta else None,
        },
        "platforms": platform_cards,
        "cross_platform_top": cross_top[:8],
        "rising_mode": rising_mode,
        "rising_top": rising_top,
        "followers_series": f_by_p,
        "connected_count": sum(1 for p in platform_cards if p["login_state"] == "ok" and not p["error"]),
    }
