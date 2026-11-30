"""抖音创作者后台只读采集器（兼容新版无限滚动与旧版分页 + 15天智能停页 + 随机停顿 + 熔断）。"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

from .. import store
from .browser import check_risk_gate, human_pause, parse_cn_number

NEXT_SELECTOR = '[aria-label="下一页"],[title="下一页"],[aria-label="Next Page"],[title="Next Page"],[class*="page-next"]'
RECENT_DAYS = 15

READ_PAGE_JS = f"""() => {{
  const cards = [...document.querySelectorAll('[class*=video-card-info]')];
  const text = document.body?.innerText || '';
  if (!cards.length) {{
    if (/扫码登录|登录后查看|请先登录|手机号登录|验证码登录/.test(text) || /login|passport/i.test(location.href)) {{
      return {{ error: '抖音创作者后台未登录，请先点击「登录」扫码' }};
    }}
    if (/暂无作品|暂无视频|还没有作品/.test(text)) {{
      return {{ videos: [], signature: 'empty', next: false, ended: true, total: 0, pageText: text.slice(0, 800) }};
    }}
    return {{ pending: true, pageText: text.slice(0, 800) }};
  }}
  const videos = [], ids = [];
  for (const card of cards) {{
    const key = Object.keys(card).find(k => k.startsWith('__reactFiber'));
    let fiber = key ? card[key] : null;
    let video = null;
    for (let i = 0; i < 28 && fiber; i++, fiber = fiber.return) {{
      const props = fiber.memoizedProps;
      if (!props) continue;
      video = Object.values(props).find(v => v && typeof v === 'object' && v.aweme_id && v.desc !== undefined);
      if (video) break;
    }}
    if (!video || !/^\\d+$/.test(String(video.aweme_id))) {{
      return {{ error: '抖音作品卡片数据结构已变化，请反馈更新采集器' }};
    }}
    const id = String(video.aweme_id);
    ids.push(id);
    const published = Number(video.publish_time || video.create_time || 0);
    if (video.status?.in_reviewing || (published > 0 && published * 1000 > Date.now())) continue;
    const stat = video.statistics || {{}};
    const imgEl = card.querySelector('img');
    const cover = imgEl?.src || (video.video?.cover?.url_list?.[0]) || '';
    const cardText = card.innerText || '';
    videos.push({{
      id,
      title: String(video.item_title || video.desc || id).trim(),
      url: 'https://www.douyin.com/video/' + id,
      cover,
      pinned: /置顶中|已置顶/.test(cardText),
      published_ts: published,
      views: stat.play_count ?? null,
      likes: stat.digg_count ?? null,
      comments: stat.comment_count ?? null,
      favorites: stat.collect_count ?? null,
      shares: stat.share_count ?? null,
      extra: {{}}
    }});
  }}
  const next = document.querySelector({NEXT_SELECTOR!r});
  const cls = next ? (String(next.className) + ' ' + String(next.parentElement?.className || '')) : '';
  const nextDisabled = !!next && (next.disabled || next.getAttribute('aria-disabled') === 'true' || /disabled/.test(cls));
  const totalMatch = text.match(/作品\\s*\\((\\d+)\\)/) || text.match(/共\\s*(\\d+)\\s*(?:条|个|作品)/);
  const total = totalMatch ? Number(totalMatch[1]) : null;
  const endText = /没有更多作品|没有更多了|已加载全部|已经到底/.test(text);
  const uniqueIds = [...new Set(ids)];
  return {{
    videos,
    signature: uniqueIds.join(','),
    next: !!next,
    ended: (!!next && nextDisabled) || endText || (total != null && total > 0 && uniqueIds.length >= total),
    total,
    pageText: text.slice(0, 800),
  }};
}}"""

SCROLL_LIST_JS = """() => {
  const scroller = document.querySelector('[class*="list-scroll"]');
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 10) {
    scroller.scrollTop = scroller.scrollHeight;
    return true;
  }
  let p = document.querySelector('[class*=video-card-info]')?.parentElement;
  while (p && !(p.scrollHeight > p.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(p).overflowY))) {
    p = p.parentElement;
  }
  if (p) {
    p.scrollTop = p.scrollHeight;
    return true;
  }
  window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
  return false;
}"""


def _reached_recent_cutoff(batch_videos: list[dict], cutoff_ts: float) -> bool:
    """检查当前批次尾部（跳过前 2 条防置顶干扰）是否已早于近 15 天窗口。"""
    non_pinned = [v for v in batch_videos if not v.get("pinned") and (v.get("published_ts") or 0) > 0]
    if len(non_pinned) < 3:
        return False
    tail = non_pinned[-2:]
    return all(v["published_ts"] < cutoff_ts for v in tail)


def collect_douyin(context, log, *, mode: str = "light") -> dict:
    """采集抖音当前粉丝数与作品列表（日常模式覆盖近 15 天即刹车；全量模式滚动拉取全部历史作品）。"""
    max_rounds = 4 if mode == "light" else 80
    cutoff_ts = (datetime.now(store.TZ) - timedelta(days=RECENT_DAYS)).timestamp()
    page = context.new_page()
    captured_fans: int | None = None

    def on_response(resp):
        nonlocal captured_fans
        if captured_fans is not None:
            return
        if "/web/api/media/user/info" in resp.url and resp.status == 200:
            try:
                data = resp.json()
                n = parse_cn_number((data.get("user") or {}).get("follower_count"))
                if n is not None:
                    captured_fans = n
            except Exception:
                pass

    page.on("response", on_response)
    try:
        log("抖音：正在自然加载创作者首页…")
        page.goto("https://creator.douyin.com/creator-micro/home", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 2800, 4200)
        if "/login" in page.url or "passport" in page.url:
            raise ValueError("抖音创作者后台未登录，请先点击「登录」扫码")
        home_text = page.evaluate("() => document.body?.innerText || ''") or ""
        check_risk_gate(home_text, "抖音")

        if captured_fans is None:
            m_fans = re.search(r"粉丝\s*[\n：:]?\s*([\d,.万亿wW]+)", home_text)
            if m_fans:
                captured_fans = parse_cn_number(m_fans.group(1))

        mode_label = f"日常同步（覆盖近 {RECENT_DAYS} 天）" if mode == "light" else "深度全量同步（滚动拉取全部作品）"
        log(f"抖音：进入作品管理页，开始{mode_label}…")
        page.goto("https://creator.douyin.com/creator-micro/content/manage", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 3500, 4800)

        videos: dict[str, dict] = {}
        previous = ""
        stagnant = 0
        reached_end = False

        for step in range(1, max_rounds + 1):
            data = None
            for _ in range(18):
                try:
                    data = page.evaluate(READ_PAGE_JS)
                except Exception:
                    data = None
                if isinstance(data, dict) and data.get("error"):
                    raise ValueError(data["error"])
                if isinstance(data, dict):
                    check_risk_gate(data.get("pageText") or "", "抖音")
                if isinstance(data, dict) and not data.get("pending"):
                    if step == 1 or data.get("signature") != previous:
                        break
                page.wait_for_timeout(1200)

            if not data or data.get("pending"):
                if step == 1:
                    raise ValueError("抖音作品列表未加载完成或未登录")
                break

            before = len(videos)
            batch_videos = data.get("videos") or []
            for v in batch_videos:
                ts = v.get("published_ts") or 0
                pub_iso = datetime.fromtimestamp(ts, tz=store.TZ).isoformat(timespec="seconds") if ts > 0 else None
                videos[v["id"]] = {
                    "id": v["id"],
                    "title": v["title"],
                    "url": v["url"],
                    "cover": v.get("cover") or "",
                    "published_at": pub_iso,
                    "views": parse_cn_number(v.get("views")),
                    "likes": parse_cn_number(v.get("likes")),
                    "comments": parse_cn_number(v.get("comments")),
                    "favorites": parse_cn_number(v.get("favorites")),
                    "shares": parse_cn_number(v.get("shares")),
                    "extra": {},
                }

            total_hint = f" / 账号共 {data['total']} 条" if data.get("total") else ""
            log(f"抖音：第 {step} 批完成，已读取 {len(videos)} 条{total_hint}")

            if mode == "light" and _reached_recent_cutoff(batch_videos, cutoff_ts):
                log(f"抖音：已完整覆盖近 {RECENT_DAYS} 天作品，提前结束日常同步")
                break

            if data.get("ended") or (data.get("total") and len(videos) >= data["total"]):
                reached_end = True
                break
            if step >= max_rounds:
                break

            previous = data.get("signature") or ""
            if data.get("next"):
                human_pause(page, 2500, 4200)
                next_btn = page.locator(NEXT_SELECTOR).first
                if not next_btn.count():
                    break
                next_btn.click()
                page.wait_for_timeout(1600)
            else:
                stagnant = stagnant + 1 if (step > 1 and len(videos) == before) else 0
                if stagnant >= 3:
                    reached_end = bool(not data.get("total") and len(videos) > 0)
                    break
                human_pause(page, 2200, 3800)
                page.evaluate(SCROLL_LIST_JS)
                page.wait_for_timeout(2000)

        return {
            "followers": {"total": captured_fans, "history": []} if captured_fans is not None else None,
            "videos": list(videos.values()),
            "full_sync": mode == "full" and reached_end,
        }
    finally:
        if not page.is_closed():
            page.close()
