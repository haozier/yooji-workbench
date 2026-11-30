"""小红书创作者后台只读采集器（零主动接口请求 + 随机真人停顿 + 轻量/全量分层 + 验证码熔断）。"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

from .. import store
from .browser import check_risk_gate, human_pause, parse_cn_number

RECENT_DAYS = 15

NEXT_BUTTON_EXPR = """([...document.querySelectorAll('button,[role="button"],a')].find(e => {
  const r = e.getBoundingClientRect();
  const label = e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '';
  return r.width > 0 && r.height > 0 && (/下一页|next page/i.test(label) || /btn-next|pagination-next|next-page/.test(String(e.className)));
}))"""

READ_PAGE_JS = f"""() => {{
  const text = document.body?.innerText || '';
  const cards = [...document.querySelectorAll('.note-card')];
  if (/\\/login(?:[/?#]|$)/.test(location.href) || (!cards.length && /扫码登录|手机号登录|验证码登录/.test(text))) {{
    return {{ error: '小红书创作者后台未登录，请先点击「登录」扫码' }};
  }}
  const next = {NEXT_BUTTON_EXPR};
  const totalMatch = text.match(/共\\s*(\\d+)\\s*(?:条|篇)|全部\\s*(\\d+)/);
  return {{
    pageText: text.slice(0, 1200),
    cards: cards.map(c => {{
      let id = '';
      try {{ id = JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId; }} catch {{}}
      const cText = c.innerText || '';
      const img = c.querySelector('img');
      return {{
        id,
        title: ((c.querySelector('.note-card__title') || {{}}).innerText || '').trim(),
        cover: img?.src || '',
        unpublished: /审核中|审核未通过|定时发布|笔记未通过|未发布|草稿|已删除/.test(cText),
        time: (cText.match(/\\d{{4}}-\\d{{2}}-\\d{{2}} \\d{{2}}:\\d{{2}}/) || [])[0] || '',
        stats: [...c.querySelectorAll('.note-card__stat')].map(e => e.innerText.trim()),
      }};
    }}),
    next: !!next,
    ended: !!next && (next.disabled || next.getAttribute('aria-disabled') === 'true' || /disabled/.test(String(next.className))),
    endText: /没有更多了|暂无更多|已全部加载|已经到底|已到底/.test(text),
    empty: /暂无笔记|还没有发布|暂无内容|暂无数据/.test(text),
    total: totalMatch ? Number(totalMatch[1] ?? totalMatch[2]) : null,
  }};
}}"""

CLICK_NEXT_JS = f"""() => {{
  const next = {NEXT_BUTTON_EXPR};
  if (!next || next.disabled || next.getAttribute('aria-disabled') === 'true') return false;
  next.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
  next.click();
  return true;
}}"""

SCROLL_MORE_JS = """() => {
  let p = document.querySelector('.note-card')?.parentElement;
  while (p && !(/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)) {
    p = p.parentElement;
  }
  if (p) p.scrollBy({ top: Math.max(420, p.clientHeight * 0.85), behavior: 'smooth' });
  else window.scrollBy({ top: 760, behavior: 'smooth' });
}"""


def _parse_xhs_date(raw: str) -> str | None:
    if not raw:
        return None
    try:
        dt = datetime.strptime(raw.strip(), "%Y-%m-%d %H:%M").replace(tzinfo=store.TZ)
        return dt.isoformat(timespec="seconds")
    except ValueError:
        return None


def _extract_fans_from_payload(payload: dict) -> dict | None:
    d = ((payload or {}).get("data") or {}).get("thirty") or ((payload or {}).get("data") or {}).get("seven")
    if not isinstance(d, dict) or d.get("fans_count") is None:
        return None
    g_map = {i["date"]: i["count"] for i in (d.get("rise_fans_list") or []) if "date" in i}
    l_map = {i["date"]: i["count"] for i in (d.get("leave_fans_list") or []) if "date" in i}
    hist = []
    for item in d.get("fans_list") or []:
        day = str(item.get("date") or "")[:10]
        if len(day) == 10:
            hist.append({
                "day": day,
                "total": parse_cn_number(item.get("count")),
                "gain": parse_cn_number(g_map.get(item.get("date"))),
                "loss": parse_cn_number(l_map.get(item.get("date"))),
            })
    total = parse_cn_number(d.get("fans_count"))
    return {"total": total, "history": hist} if total is not None else None


def collect_xhs(context, log, *, mode: str = "light") -> dict:
    """采集小红书粉丝（被动监听页面自然加载，不主动发 fetch）与笔记列表（日常模式覆盖近 15 天即刹车）。"""
    max_pages = 3 if mode == "light" else 60
    cutoff_ts = (datetime.now(store.TZ) - timedelta(days=RECENT_DAYS)).timestamp()
    page = context.new_page()
    captured_fans: dict | None = None

    def on_response(resp):
        nonlocal captured_fans
        if captured_fans is not None:
            return
        if "/fans/overall" in resp.url and resp.status == 200:
            try:
                parsed = _extract_fans_from_payload(resp.json())
                if parsed:
                    captured_fans = parsed
            except Exception:
                pass

    page.on("response", on_response)
    try:
        log("小红书：正在自然加载粉丝数据页（零主动接口调用）…")
        page.goto("https://creator.xiaohongshu.com/statistics/fans-data", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 3200, 4800)
        if "/login" in page.url:
            raise ValueError("小红书创作者后台未登录，请先点击「登录」扫码")
        body_text = page.evaluate("() => document.body?.innerText || ''") or ""
        check_risk_gate(body_text, "小红书")

        # 若被动响应尚未到达，再温和等待片刻或直接读页面渲染文字
        if captured_fans is None:
            page.wait_for_timeout(2000)
        if captured_fans is None:
            m = re.search(r"总粉丝数\s*[\n：:]?\s*([\d,.万]+)", body_text)
            if m:
                n = parse_cn_number(m.group(1))
                if n is not None:
                    captured_fans = {"total": n, "history": []}

        mode_label = f"日常轻量同步（最多前 {max_pages} 页）" if mode == "light" else f"深度全量同步（上限 {max_pages} 页）"
        log(f"小红书：进入笔记管理页，开始{mode_label}…")
        page.goto("https://creator.xiaohongshu.com/new/note-manager", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 4000, 5600)

        rows: dict[str, dict] = {}
        seen_ids: set[str] = set()
        state = page.evaluate(READ_PAGE_JS)
        for _ in range(20):
            if state.get("error") or state.get("cards") or state.get("empty"):
                break
            page.wait_for_timeout(1200)
            state = page.evaluate(READ_PAGE_JS)

        stagnant = 0
        reached_end = False
        for step in range(1, max_pages + 1):
            if state.get("error"):
                raise ValueError(state["error"])
            check_risk_gate(state.get("pageText") or "", "小红书")

            cards = state.get("cards") or []
            before = len(seen_ids)
            for c in cards:
                cid = (c.get("id") or "").strip()
                if not cid:
                    continue
                seen_ids.add(cid)
                if c.get("unpublished"):
                    continue
                stats = c.get("stats") or []
                if len(stats) < 5:
                    continue
                views = parse_cn_number(stats[0])
                if views is None:
                    continue
                rows[cid] = {
                    "id": cid,
                    "title": c.get("title") or cid,
                    "url": f"https://www.xiaohongshu.com/explore/{cid}",
                    "cover": c.get("cover") or "",
                    "published_at": _parse_xhs_date(c.get("time") or ""),
                    "views": views,
                    "comments": parse_cn_number(stats[1]),
                    "likes": parse_cn_number(stats[2]),
                    "favorites": parse_cn_number(stats[3]),
                    "shares": parse_cn_number(stats[4]),
                    "extra": {},
                }

            log(f"小红书：第 {step}/{max_pages} 批完成，本次已读 {len(rows)} 条作品")
            if mode == "light" and len(cards) >= 3:
                tail_ts = []
                for c in cards[-2:]:
                    pub_iso = _parse_xhs_date(c.get("time") or "")
                    if pub_iso:
                        tail_ts.append(datetime.fromisoformat(pub_iso).timestamp())
                if len(tail_ts) >= 2 and all(ts < cutoff_ts for ts in tail_ts):
                    log(f"小红书：已完整覆盖近 {RECENT_DAYS} 天作品，提前结束日常同步")
                    break
            total = state.get("total")
            if (
                state.get("ended")
                or state.get("endText")
                or (seen_ids and total is not None and len(seen_ids) >= total)
                or (not seen_ids and state.get("empty"))
            ):
                reached_end = True
                break
            if step >= max_pages:
                break

            sig = "|".join((c.get("id") or "") for c in cards)
            if state.get("next"):
                human_pause(page, 2600, 4600)
                clicked = page.evaluate(CLICK_NEXT_JS)
                if not clicked:
                    break
                changed = False
                for _ in range(10):
                    page.wait_for_timeout(1300)
                    state = page.evaluate(READ_PAGE_JS)
                    new_sig = "|".join((c.get("id") or "") for c in (state.get("cards") or []))
                    if state.get("error") or new_sig != sig:
                        changed = True
                        break
                if not changed:
                    break
            else:
                stagnant = stagnant + 1 if len(seen_ids) == before else 0
                if stagnant >= 3:
                    reached_end = bool(total is None and len(rows) > 0)
                    break
                human_pause(page, 2500, 4400)
                page.evaluate(SCROLL_MORE_JS)
                page.wait_for_timeout(1800)
                state = page.evaluate(READ_PAGE_JS)

        return {
            "followers": captured_fans,
            "videos": list(rows.values()),
            "full_sync": mode == "full" and reached_end,
        }
    finally:
        if not page.is_closed():
            page.close()
