import os
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from unittest.mock import patch

from fastapi import HTTPException

sandbox = tempfile.TemporaryDirectory()
os.environ["WORKBENCH_DATA"] = sandbox.name
from workbench import store
from workbench import server


class WorkbenchTest(unittest.TestCase):
    def discussion_file(self, result):
        query = parse_qs(urlparse(result["url"]).query)
        self.assertEqual(query["path"], [str(store.ROOT)])
        self.assertEqual(query["mode"], ["codex"])
        paths = [Path(line) for line in query["prompt"][0].splitlines() if line.startswith("/")]
        self.assertEqual(len(paths), 1)
        self.assertTrue(paths[0].is_file())
        return paths[0]

    def setUp(self):
        store.write("DELETE FROM topics")
        store.write("DELETE FROM creators")
        self.creator = store.add_creator("creator-a", "测试作者")
        self.item = dict(id="1234567890123456", title="测试口播", published_at=2000000000,
                         kind="video", duration=1000, cover=None, url="https://www.douyin.com/video/1234567890123456",
                         likes=10, comments=2, saves=3, shares=1, views=None)
        store.ingest(self.creator, [self.item], {})

    def test_duplicate_creator(self):
        self.assertEqual(store.add_creator("creator-a")["id"], self.creator["id"])

    def test_recollection_preserves_transcript(self):
        store.write("UPDATE works SET transcript='你好。', segments='[]', status='done'")
        self.assertEqual(store.ingest(self.creator, [dict(self.item, likes=20)], {}), (0, 1))
        row = store.work_detail(self.item["id"])
        self.assertEqual(row["likes"], 20)
        self.assertEqual(row["transcript"], "你好。")

    def test_comments_update_preserves_transcript_and_last_success(self):
        import json
        comments = [{"id": "c1", "text": "测试评论", "likes": 5, "author": "评论者"}]
        item = dict(self.item, top_comments=comments, comments_checked_at=123,
                    comments_order="recommended")
        store.write("UPDATE works SET transcript='已有稿件', status='done'")
        store.ingest(self.creator, [item], {})
        row = store.work_detail(self.item["id"])
        self.assertEqual(row["top_comments"], comments)
        self.assertEqual(store.list_works()[0]["top_comments"], comments)
        self.assertEqual(row["transcript"], "已有稿件")
        store.ingest(self.creator, [dict(self.item, comments_error="请求失败")], {})
        row = store.work_detail(self.item["id"])
        self.assertEqual(row["top_comments"], comments)
        self.assertEqual(row["comments_checked_at"], 123)
        self.assertEqual(row["comments_error"], "请求失败")
        server.save_topic("work", self.item["id"])
        self.assertEqual(server.topic("work", self.item["id"])["top_comments"], comments)
        store.ingest(self.creator, [dict(item, top_comments=[], comments_checked_at=124)], {})
        row = store.work_detail(self.item["id"])
        self.assertEqual(row["top_comments"], [])
        self.assertIsNone(row["comments_error"])

    def test_comments_use_platform_order_and_exclude_replies(self):
        from unittest.mock import MagicMock
        from workbench import media
        page = MagicMock()
        response = page.expect_response.return_value.__enter__.return_value.value
        response.ok = True
        raw = [{"cid": str(i), "aweme_id": self.item["id"], "reply_id": "0",
                "text": f"评论 {i}", "digg_count": i} for i in range(7)]
        response.json.return_value = {"status_code": 0, "comments": [
            dict(raw[0], cid="reply", reply_id="parent"), raw[0], raw[0], *raw[1:]]}
        result = media.read_comments(page, self.item["id"])
        self.assertEqual([comment["id"] for comment in result], ["0", "1", "2", "3", "4"])

    def test_pruning_preserves_existing_text(self):
        store.write("UPDATE works SET published_at=1, transcript='旧稿', status='error'")
        self.assertEqual(server.prune(7)["deleted"], 0)

    def test_remove_cascades(self):
        server.remove(self.creator["id"])
        self.assertEqual(store.list_works(), [])

    def test_saved_topic_survives_creator_removal(self):
        wid = self.item["id"]
        store.write("UPDATE works SET status='done', transcript='测试逐字稿' WHERE id=?", (wid,))
        server.save_topic("work", wid)
        server.save_topic("work", wid)
        self.assertTrue(server.detail(wid)["saved"])
        self.assertEqual(len(server.topics()), 1)
        server.remove(self.creator["id"])
        saved = server.topic("work", wid)
        self.assertEqual(saved["transcript"], "测试逐字稿")
        self.assertEqual(saved["url"], self.item["url"])
        self.assertEqual(saved["likes"], self.item["likes"])
        server.unsave_topic("work", wid)
        self.assertEqual(server.topics(), [])

    def test_older_quick_transcript_can_be_saved(self):
        link = self.item["url"]
        qid, _ = store.write("""
            INSERT INTO quick(link, created_at, status, title, transcript)
            VALUES (?, 1, 'done', '旧记录', '旧逐字稿')
            """, ("分享文案 " + link, ))
        try:
            server.save_topic("quick", str(qid))
            saved = server.topic("quick", str(qid))
            self.assertEqual(saved["url"], link)
            self.assertEqual(saved["transcript"], "旧逐字稿")
            self.assertTrue(next(row for row in server.quick_list() if row["id"] == qid)["saved"])
        finally:
            store.write("DELETE FROM quick WHERE id=?", (qid,))

    def test_search_transcript(self):
        store.write("UPDATE works SET transcript='你好，世界。'")
        self.assertEqual(len(store.list_works(search="世界")), 1)
        self.assertEqual(store.list_works(search="不存在"), [])

    def test_codex_discussion_exports_full_text_and_isolated_snapshots(self):
        transcript = "第一段：你好 & 世界？\n\n" + "很长的文字稿。" * 3000
        store.write("UPDATE works SET transcript=?, status='done'", (transcript,))
        result = server.discuss("work", self.item["id"])
        url = urlparse(result["url"])
        self.assertEqual((url.scheme, url.netloc), ("codex", "new"))
        query = parse_qs(url.query)
        file = self.discussion_file(result)
        self.assertEqual(file.parent.parent, store.DATA / "discussions")
        self.assertEqual(file.name, "测试口播.md")
        content = file.read_text(encoding="utf-8")
        for value in (self.item["title"], "测试作者", self.item["url"], transcript):
            self.assertIn(value, content)
        self.assertIn(self.item["title"], query["prompt"][0])
        self.assertNotIn(transcript, query["prompt"][0])
        store.write("UPDATE works SET transcript='新文字稿'")
        second = server.discuss("work", self.item["id"])
        self.assertNotEqual(result["url"], second["url"])
        self.assertNotEqual(file, self.discussion_file(second))
        self.assertEqual(file.read_text(encoding="utf-8"), content)

    def test_codex_discussion_exports_quick_transcript(self):
        qid, _ = store.write("""
            INSERT INTO quick(link, created_at, status, title, transcript)
            VALUES (?, 1, 'done', '链接作品', '链接文字稿')
            """, ("分享文案 " + self.item["url"],))
        try:
            result = server.discuss("quick", str(qid))
            file = self.discussion_file(result)
            self.assertEqual(file.name, "链接作品.md")
            content = file.read_text(encoding="utf-8")
            self.assertIn("链接文字稿", content)
            self.assertIn(self.item["url"], content)
        finally:
            store.write("DELETE FROM quick WHERE id=?", (qid,))

    def test_codex_discussion_uses_displayed_collection_snapshot(self):
        store.write("UPDATE works SET transcript='收藏时的稿件', status='done'")
        server.save_topic("work", self.item["id"])
        store.write("UPDATE works SET transcript='更新后的稿件'")
        result = server.discuss("work", self.item["id"], saved=True)
        content = self.discussion_file(result).read_text(encoding="utf-8")
        self.assertIn("收藏时的稿件", content)
        self.assertNotIn("更新后的稿件", content)
        server.remove(self.creator["id"])
        self.assertTrue(server.discuss("work", self.item["id"], saved=True)["url"])

    def test_codex_discussion_handles_title_characters_and_other_cwd(self):
        for title in ['../标题 / A\\B: "为什么?" & #学习\n下一行', '长标题😀' * 100, '']:
            with self.subTest(title=title):
                store.write("UPDATE works SET title=?, transcript='完整文字稿'", (title,))
                result = server.discuss("work", self.item["id"])
                file = self.discussion_file(result)
                self.assertEqual(file.parent.parent, store.DATA / "discussions")
                self.assertNotIn("\n", file.name)
                self.assertLessEqual(len(file.name.encode("utf-8")), 255)
                with tempfile.TemporaryDirectory() as other:
                    import subprocess
                    read = subprocess.run(["cat", str(file)], cwd=other, capture_output=True, text=True)
                self.assertEqual(read.returncode, 0)
                self.assertIn("完整文字稿", read.stdout)

    def test_codex_discussion_rejects_missing_or_empty_transcript(self):
        for source, source_id, saved, status in [
            ("work", "missing", False, 404), ("quick", "missing", False, 404),
            ("work", self.item["id"], True, 404), ("work", self.item["id"], False, 400)
        ]:
            with self.subTest(source=source, source_id=source_id, saved=saved):
                with self.assertRaises(HTTPException) as error:
                    server.discuss(source, source_id, saved)
                self.assertEqual(error.exception.status_code, status)
        store.write("UPDATE works SET transcript='  \n  '")
        with self.assertRaises(HTTPException) as error:
            server.discuss("work", self.item["id"])
        self.assertEqual(error.exception.status_code, 400)

    def test_paused_creator_skipped(self):
        store.write("UPDATE creators SET enabled=0")
        with patch.object(server, "launch", side_effect=lambda label, fn: fn(lambda x, **kwargs: None)), patch.object(server.media, "browser_read") as read:
            result = server.collect()
            read.assert_not_called()
            self.assertEqual(result["added"], 0)

    def test_collection_reports_progress_and_failures(self):
        store.add_creator("creator-b", "第二位作者")
        updates = []
        def capture(message, **progress):
            updates.append(progress)
        with patch.object(server, "launch", side_effect=lambda label, fn: fn(capture)), patch.object(server.media, "browser_read", side_effect=[[], ValueError("读取失败")]):
            result = server.collect()
        self.assertEqual(result["failed"], 1)
        self.assertIn({"done": 0, "total": 2}, updates)
        self.assertIn({"done": 2}, updates)

    def test_job_finishes_with_failure_and_progress(self):
        import time
        def run(log):
            log("已处理 1 / 1，失败 1 位", done=1, total=1)
            return {"failed": 1}
        result = server.launch("测试进度", run)
        job = server.jobs[result["job_id"]]
        deadline = time.monotonic() + 3
        while job["finished_at"] is None and time.monotonic() < deadline:
            time.sleep(.01)
        self.assertEqual(job["status"], "error")
        self.assertEqual(job["progress"], {"done": 1, "total": 1})
        self.assertIsNotNone(job["finished_at"])
        self.assertIn("失败 1 位", job["error"])

    def test_segments_persist(self):
        import json
        segments = [{"start": 0, "end": 1, "text": "你好。"}]
        with patch.object(server.media, "browser_read", return_value=[self.item]), patch.object(server.media, "transcribe", return_value=("你好。", segments)):
            server.transcribe_one(self.item["id"], lambda text: None)
        row = store.work_detail(self.item["id"])
        self.assertEqual(row["segments"], segments)
        self.assertEqual(row["transcript"], "".join(s["text"] for s in row["segments"]))

    def test_editorial_meta_persists_in_db(self):
        payload = {
            "notes": {"work:123": {"status": "ready", "text": "核心灵感", "quotes": ["金句1"], "angles": ["反常识"]}},
            "creatorGroups": {"1": ["择校规划"]},
            "glossaryTerms": "IB, AP",
            "glossaryRules": "感本=港本",
        }
        server.save_editorial_meta(payload)
        loaded = server.get_editorial_meta()
        self.assertEqual(loaded["notes"]["work:123"]["text"], "核心灵感")
        self.assertEqual(loaded["glossaryRules"], "感本=港本")

    def test_anti_shrink_guard_protects_old_videos(self):
        from workbench import accounts_store
        initial = [
            {"id": f"v{i}", "title": f"作品{i}", "views": 100 * i, "published_at": "2026-11-01T12:00:00+08:00"}
            for i in range(1, 16)
        ]
        res1 = accounts_store.save_platform_videos("xhs", initial, full_sync=True)
        self.assertEqual(res1["count"], 15)
        self.assertFalse(res1["shrink_guarded"])
        # 模拟全量中途断网仅读到 3 条：防缩水锁触发，老作品绝不消失
        partial = initial[:3]
        res2 = accounts_store.save_platform_videos("xhs", partial, full_sync=True)
        self.assertTrue(res2["shrink_guarded"])
        self.assertEqual(res2["count"], 15)

    def test_channels_cross_year_id_stability(self):
        from workbench import accounts_store
        accounts_store.save_platform_videos(
            "channels",
            [{"id": "ch_oldyear11111111", "title": "短视频选题建议 #内容创作", "published_at": "2026-11-27T15:38:00+08:00", "views": 500}],
            full_sync=True,
        )
        # 模拟跨年后标题空白微调或新哈希 ID，只要同分钟发布自动复用原 ID 不裂变
        res = accounts_store.save_platform_videos(
            "channels",
            [{"id": "ch_newyear22222222", "title": "短视频选题建议  #内容创作", "published_at": "2026-11-27T15:38:00+08:00", "views": 680}],
            full_sync=False,
        )
        self.assertEqual(res["count"], 1)
        items = accounts_store.list_account_videos(platform="channels")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["video_id"], "ch_oldyear11111111")
        self.assertEqual(items[0]["views"], 680)

    def test_same_platform_not_double_counted_in_group(self):
        from workbench import accounts_store
        accounts_store.save_platform_videos(
            "douyin",
            [
                {"id": "dy1", "title": "视频A", "views": 1000, "published_at": "2026-11-25T10:00:00+08:00"},
                {"id": "dy2", "title": "视频B", "views": 2000, "published_at": "2026-11-26T10:00:00+08:00"},
            ],
            full_sync=True,
        )
        accounts_store.save_platform_videos(
            "xhs",
            [{"id": "xhs1", "title": "视频A", "views": 500, "published_at": "2026-11-25T10:05:00+08:00"}],
            full_sync=True,
        )
        accounts_store.link_videos_group([{"platform": "douyin", "video_id": "dy1"}, {"platform": "xhs", "video_id": "xhs1"}])
        res = accounts_store.link_videos_group([{"platform": "douyin", "video_id": "dy2"}, {"platform": "xhs", "video_id": "xhs1"}])
        detail = accounts_store.merged_item_detail(res["group_id"])
        self.assertEqual(detail["views"], 2500)
        self.assertEqual(detail["per_platform"]["douyin"]["video_id"], "dy2")


if __name__ == "__main__":
    unittest.main()
