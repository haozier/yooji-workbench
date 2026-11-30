"""SQLite 存储与页面聚合。"""
import json
import os
import re
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("WORKBENCH_DATA", ROOT / "data")).resolve()
DB = DATA / "workbench.db"
TZ = ZoneInfo("Asia/Shanghai")
KEEP_DAYS = int(os.environ.get("KEEP_DAYS", "7"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS creators (
    id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, name TEXT, avatar TEXT,
    enabled INTEGER NOT NULL DEFAULT 1, checked_at INTEGER
);
CREATE TABLE IF NOT EXISTS works (
    id TEXT PRIMARY KEY, creator_id INTEGER NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
    title TEXT NOT NULL, published_at INTEGER NOT NULL, kind TEXT NOT NULL,
    duration INTEGER NOT NULL, cover TEXT, url TEXT NOT NULL,
    likes INTEGER, comments INTEGER, saves INTEGER, shares INTEGER, views INTEGER,
    transcript TEXT, segments TEXT, status TEXT NOT NULL DEFAULT 'todo', error TEXT, analysis TEXT
);
CREATE INDEX IF NOT EXISTS works_published ON works(published_at DESC);
CREATE INDEX IF NOT EXISTS works_creator ON works(creator_id);
CREATE TABLE IF NOT EXISTS quick (
    id INTEGER PRIMARY KEY, link TEXT NOT NULL, title TEXT, author TEXT,
    created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'running',
    transcript TEXT, segments TEXT, error TEXT, metadata TEXT
);
CREATE TABLE IF NOT EXISTS topics (
    source TEXT NOT NULL, source_id TEXT NOT NULL, saved_at INTEGER NOT NULL,
    snapshot TEXT NOT NULL, PRIMARY KEY(source, source_id)
);
CREATE TABLE IF NOT EXISTS app_kv (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
"""
WORKS = """SELECT w.*, c.name AS author, c.uid AS author_uid
             FROM works w JOIN creators c ON c.id = w.creator_id"""


@contextmanager
def connect():
    conn = sqlite3.connect(DB, timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        quick_cols = {column["name"] for column in conn.execute("PRAGMA table_info(quick)")}
        for name, kind in (("metadata", "TEXT"), ("polished_transcript", "TEXT")):
            if name not in quick_cols:
                conn.execute(f"ALTER TABLE quick ADD COLUMN {name} {kind}")
        columns = {column["name"] for column in conn.execute("PRAGMA table_info(works)")}
        for name, kind in (("top_comments", "TEXT"), ("comments_checked_at", "INTEGER"),
                           ("comments_error", "TEXT"), ("comments_order", "TEXT"),
                           ("polished_transcript", "TEXT"), ("comment_insights", "TEXT")):
            if name not in columns:
                conn.execute(f"ALTER TABLE works ADD COLUMN {name} {kind}")
        for table in ("works", "quick"):
            conn.execute(f"UPDATE {table} SET status='error', error='上次任务中断，请重试' WHERE status='running'")
    from . import accounts_store
    accounts_store.init_accounts()
    DB.chmod(0o600)
    for sub in ("browser", "creator-browser", "backups", "discussions", "models"):
        p = DATA / sub
        if p.exists():
            try:
                p.chmod(0o700)
            except OSError:
                pass
    for fname in ("config.json", "server.log", "creator_cdp.port"):
        f = DATA / fname
        if f.exists():
            try:
                f.chmod(0o600)
            except OSError:
                pass


def get_kv(key: str, default=None):
    row = one_row("SELECT value FROM app_kv WHERE key=?", (key,))
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except ValueError:
        return default


def set_kv(key: str, value) -> None:
    payload = json.dumps(value, ensure_ascii=False)
    write(
        """
        INSERT INTO app_kv(key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
        """,
        (key, payload, int(time.time())),
    )


def auto_backup_db(min_interval_sec: int = 21600, keep: int = 10) -> str | None:
    """在线静默备份 workbench.db（默认 6 小时内不重复生成，最多保留最近 10 份，权限 0600）。"""
    if not DB.exists():
        return None
    bdir = DATA / "backups"
    bdir.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        bdir.chmod(0o700)
    except OSError:
        pass
    existing = sorted(bdir.glob("workbench-*.db"))
    now_ts = time.time()
    if existing and min_interval_sec > 0:
        try:
            if now_ts - existing[-1].stat().st_mtime < min_interval_sec:
                return None
        except OSError:
            pass
    stamp = datetime.now(TZ).strftime("%Y%m%d-%H%M%S")
    target = bdir / f"workbench-{stamp}.db"
    src = sqlite3.connect(DB, timeout=20)
    dst = sqlite3.connect(target)
    try:
        with dst:
            src.backup(dst)
    finally:
        dst.close()
        src.close()
    try:
        target.chmod(0o600)
    except OSError:
        pass
    all_backups = sorted(bdir.glob("workbench-*.db"))
    for old in all_backups[:-keep]:
        old.unlink(missing_ok=True)
    return str(target)


def all_rows(sql, args=()):
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, args)]


def one_row(sql, args=()):
    with connect() as conn:
        row = conn.execute(sql, args).fetchone()
        return dict(row) if row else None


def write(sql, args=()):
    with connect() as conn:
        cursor = conn.execute(sql, args)
        return cursor.lastrowid, cursor.rowcount


def cutoff(days=KEEP_DAYS):
    return int(time.time()) - days * 86400


def dashboard():
    day = datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    data = one_row("""
        SELECT COUNT(*) AS videos, COALESCE(SUM(status='done'), 0) AS transcribed,
               COALESCE(SUM(LENGTH(transcript)), 0) AS chars,
               COALESCE(SUM(published_at >= :today), 0) AS today,
               COALESCE(SUM(published_at >= :yesterday AND published_at < :today), 0) AS yesterday,
               COALESCE(SUM(published_at >= :week), 0) AS week
          FROM works
        """, {"today": int(day.timestamp()), "yesterday": int((day - timedelta(days=1)).timestamp()),
              "week": cutoff(7)})
    data.update(one_row("""SELECT COUNT(*) AS creators, COALESCE(SUM(enabled), 0) AS active,
                                  MAX(checked_at) AS checked_at FROM creators"""))
    return data


def creators():
    return all_rows("""
        SELECT c.*, COUNT(w.id) AS works, COALESCE(SUM(w.status='done'), 0) AS transcribed,
               COALESCE(SUM(w.published_at >= ?), 0) AS recent
          FROM creators c LEFT JOIN works w ON w.creator_id=c.id
         GROUP BY c.id ORDER BY c.id
        """, (cutoff(7),))


def add_creator(uid, name=None, avatar=None):
    with connect() as conn:
        row = conn.execute("""
            INSERT INTO creators(uid, name, avatar) VALUES (?, ?, ?)
            ON CONFLICT(uid) DO UPDATE SET name=COALESCE(excluded.name, creators.name),
                 avatar=COALESCE(excluded.avatar, creators.avatar)
            RETURNING *
            """, (uid, name, avatar)).fetchone()
        return dict(row)


def ingest(creator, works, profile):
    added = updated = 0
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM creators WHERE id=?", (creator["id"],)).fetchone():
            return 0, 0
        for work in works:
            work = dict(work, creator_id=creator["id"])
            exists = conn.execute("SELECT 1 FROM works WHERE id=?", (work["id"],)).fetchone()
            conn.execute("""
                INSERT INTO works(id, creator_id, title, published_at, kind, duration, cover,
                                  url, likes, comments, saves, shares, views)
                VALUES (:id, :creator_id, :title, :published_at, :kind, :duration, :cover,
                        :url, :likes, :comments, :saves, :shares, :views)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title, cover=COALESCE(excluded.cover, works.cover),
                    likes=excluded.likes, comments=excluded.comments, saves=excluded.saves,
                    shares=excluded.shares, views=COALESCE(excluded.views, works.views)
                """, work)
            updated += bool(exists)
            added += not exists
            if "top_comments" in work:
                conn.execute("""
                    UPDATE works SET top_comments=?, comments_checked_at=?, comments_error=NULL,
                                     comments_order=? WHERE id=?
                    """, (json.dumps(work["top_comments"], ensure_ascii=False),
                          work["comments_checked_at"], work["comments_order"], work["id"]))
            elif work.get("comments_error"):
                conn.execute("UPDATE works SET comments_error=? WHERE id=?",
                             (work["comments_error"], work["id"]))
        conn.execute("""UPDATE creators SET checked_at=?, name=COALESCE(?, name),
                              avatar=COALESCE(?, avatar) WHERE id=?""",
                     (int(time.time()), profile.get("name"), profile.get("avatar"), creator["id"]))
    return added, updated


def list_works(creator=None, status=None, search=None, limit=100, offset=0, *, recent=False):
    where = ["1=1"]
    args = []
    if creator:
        where.append("w.creator_id=?")
        args.append(creator)
    if status in {"todo", "done"}:
        where.append("w.status='done'" if status == "done" else "w.status<>'done'")
    if search:
        where.append("(instr(lower(w.title), lower(?)) OR instr(lower(w.transcript), lower(?)))")
        args.extend([search, search])
    if recent:
        where.append("w.published_at >= ?")
        args.append(cutoff(7))
    fields = """w.id, w.creator_id, w.title, w.published_at, w.kind, w.duration,
                w.cover, w.url, w.likes, w.comments, w.saves, w.shares, w.views,
                w.status, w.error, w.top_comments, w.comments_checked_at, w.comments_error,
                w.comments_order, w.polished_transcript IS NOT NULL AS has_polished,
                w.analysis IS NOT NULL AS has_analysis,
                c.name AS author, c.uid AS author_uid"""
    rows = all_rows(f"""SELECT {fields} FROM works w JOIN creators c ON c.id=w.creator_id
                         WHERE {' AND '.join(where)} ORDER BY w.published_at DESC, w.id DESC
                         LIMIT ? OFFSET ?""", (*args, limit, offset))
    for row in rows:
        row["top_comments"] = json.loads(row["top_comments"]) if row["top_comments"] is not None else None
    return rows


def decode(row):
    if row:
        if "top_comments" in row:
            row["top_comments"] = json.loads(row["top_comments"]) if row["top_comments"] is not None else None
        row["segments"] = json.loads(row["segments"] or "[]")
        if "analysis" in row:
            row["analysis"] = json.loads(row["analysis"]) if row["analysis"] else None
        if "comment_insights" in row:
            row["comment_insights"] = json.loads(row["comment_insights"]) if row["comment_insights"] else None
    return row


def list_corpus():
    work_rows = [decode(r) for r in all_rows(
        WORKS + " WHERE COALESCE(w.transcript, '') <> '' ORDER BY w.published_at DESC"
    )]
    quick_rows = [decode_quick(r) for r in all_rows(
        "SELECT * FROM quick WHERE COALESCE(transcript, '') <> '' ORDER BY id DESC"
    )]
    corpus = []
    for r in work_rows:
        corpus.append({
            "id": str(r["id"]), "source": "work", "title": r["title"],
            "author": r.get("author"), "published_at": r.get("published_at"),
            "likes": r.get("likes"), "comments": r.get("comments"), "saves": r.get("saves"),
            "cover": r.get("cover"), "url": r.get("url"),
            "transcript": r.get("transcript"), "polished_transcript": r.get("polished_transcript"),
            "segments": r.get("segments") or [], "analysis": r.get("analysis"),
        })
    for r in quick_rows:
        corpus.append({
            "id": str(r["id"]), "source": "quick", "title": r.get("title") or r.get("link"),
            "author": r.get("author"), "published_at": r.get("published_at") or r.get("created_at"),
            "likes": r.get("likes"), "comments": r.get("comments"), "saves": r.get("saves"),
            "cover": r.get("cover"), "url": r.get("url"),
            "transcript": r.get("transcript"), "polished_transcript": r.get("polished_transcript"),
            "segments": r.get("segments") or [], "analysis": None,
        })
    return corpus


def work_detail(work_id):
    return decode(one_row(f"{WORKS} WHERE w.id=?", (work_id,)))


def decode_quick(row):
    row = decode(row)
    metadata = json.loads(row.pop("metadata") or "{}")
    link = re.search(r"https?://[^\s]+", row["link"])
    return {**row, "url": link[0].rstrip("，。；,.）)]】") if link else None, **metadata}


def topic_exists(source, source_id):
    return one_row("SELECT 1 FROM topics WHERE source=? AND source_id=?", (source, source_id)) is not None


def save_topic(source, source_id, row):
    write("""
        INSERT INTO topics(source, source_id, saved_at, snapshot) VALUES (?, ?, ?, ?)
        ON CONFLICT(source, source_id) DO NOTHING
        """, (source, source_id, time.time_ns(), json.dumps(row, ensure_ascii=False)))


def topic_detail(source, source_id):
    topic = one_row("SELECT snapshot FROM topics WHERE source=? AND source_id=?", (source, source_id))
    if not topic:
        return None
    row = json.loads(topic["snapshot"])
    if source == "work":
        live = work_detail(source_id)
        if live:
            for field in ("likes", "comments", "saves", "shares", "analysis", "polished_transcript",
                          "top_comments", "comments_checked_at", "comments_order", "comment_insights"):
                if live.get(field) is not None:
                    row[field] = live[field]
    elif source == "quick":
        rec = one_row("SELECT * FROM quick WHERE CAST(id AS TEXT)=?", (source_id,))
        if rec:
            live = decode_quick(rec)
            if live.get("polished_transcript") is not None:
                row["polished_transcript"] = live["polished_transcript"]
    return row


def list_topics():
    topics = all_rows("SELECT source, source_id, snapshot FROM topics ORDER BY saved_at DESC")
    rows = []
    for topic in topics:
        row = json.loads(topic["snapshot"])
        if topic["source"] == "work":
            live = one_row("SELECT likes, comments, saves, shares FROM works WHERE id=?", (topic["source_id"],))
            if live:
                row.update({k: v for k, v in live.items() if v is not None})
        for field in ("transcript", "polished_transcript", "segments", "analysis"):
            row.pop(field, None)
        rows.append(dict(row, topic_source=topic["source"]))
    return rows
