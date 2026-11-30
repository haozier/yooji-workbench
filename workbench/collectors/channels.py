"""视频号助手只读采集器（穿透 wujie-app Shadow DOM：随机停顿 + 轻量/全量分层 + 验证码熔断）。"""
from __future__ import annotations

import hashlib
import re
from datetime import datetime, timedelta

from .. import store
from .browser import check_risk_gate, human_pause, parse_cn_number

RECENT_DAYS = 15

SHADOW_TEXT_JS = """() => {
  const R = document.querySelector('wujie-app')?.shadowRoot;
  if (!R) return '';
  const w = document.createTreeWalker(R, NodeFilter.SHOW_TEXT);
  const s = [];
  let x;
  while ((x = w.nextNode())) {
    const p = x.parentElement;
    if (p && /STYLE|SCRIPT/.test(p.tagName)) continue;
    const v = x.textContent.trim().replace(/\\s+/g, ' ');
    if (v) s.push(v);
  }
  return s.join(' | ');
}"""

READ_POSTS_JS = """() => {
  const R = document.querySelector('wujie-app')?.shadowRoot;
  const pageText = (document.body?.innerText || '') + ' ' + (R?.textContent || '');
  if (/\\/login/.test(location.href) || (/微信扫码登录|扫描二维码登录/.test(pageText) && !R?.querySelector('.post-feed-item'))) {
    return { error: '视频号助手未登录，请先点击「登录」扫码' };
  }
  if (!R) return { pending: true, pageText: pageText.slice(0, 1000) };
  const items = [...R.querySelectorAll('.post-feed-item')];
  if (!items.length) {
    if (/暂无动态|还没有发表|暂无内容|暂无视频/.test(R.textContent || '')) {
      return { items: [], signature: 'empty', next: false, ended: true, pageText: pageText.slice(0, 1000) };
    }
    return { pending: true, pageText: pageText.slice(0, 1000) };
  }
  const rows = items.map(card => {
    const rawText = (card.innerText || '').trim();
    const lines = rawText.split(/\\n+/).map(s => s.trim()).filter(Boolean);
    const titleEl = card.querySelector('.post-title, [class*="title"], [class*="desc"]');
    let title = (titleEl?.innerText || lines[0] || '').trim();
    const timeMatch = rawText.match(/(\\d{4}年\\d{1,2}月\\d{1,2}日\\s*\\d{1,2}:\\d{2})|(\\d{4}-\\d{2}-\\d{2}\\s*\\d{1,2}:\\d{2})|(\\d{1,2}月\\d{1,2}日\\s*\\d{1,2}:\\d{2})/);
    const timeStr = timeMatch ? timeMatch[0] : '';
    const unpublished = /将于\\s*\\d{4}|定时发表|审核中|未通过|草稿|仅自己可见/.test(rawText);
    const img = card.querySelector('img');
    const cover = img?.src || '';
    const link = card.querySelector('a[href]');
    const url = link?.href || '';

    const stats = {};
    for (const d of card.querySelectorAll('.data-item')) {
      const html = d.innerHTML || '';
      const val = (d.innerText || '').trim();
      if (/eyes|view|play/i.test(html)) stats.views = val;
      else if (/outlined-like|like|heart/i.test(html)) stats.likes = val;
      else if (/comment/i.test(html)) stats.comments = val;
      else if (/share|forward/i.test(html)) stats.shares = val;
      else if (/star|collect|fav/i.test(html)) stats.favorites = val;
      else if (/thumb|recommend/i.test(html)) stats.recommend = val;
    }
    let id = card.getAttribute('data-id') || card.getAttribute('data-object-id') || '';
    if (!id) {
      const k = Object.keys(card).find(k => k.startsWith('__vue') || k.startsWith('__react'));
      try {
        const obj = card[k];
        const cand = obj?.objectId || obj?.exportId || obj?.id || obj?.vnode?.key;
        if (cand && /^[\\w-]{6,}$/.test(String(cand))) id = String(cand);
      } catch {}
    }
    return { id, title, timeStr, unpublished, cover, url, stats };
  });

  const nextBtn = [...R.querySelectorAll('button, a, [role="button"], .weui-desktop-pagination__nav a, [class*="next"]')].find(el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const t = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.innerText || '')).trim();
    const cls = String(el.className || '');
    return /下一页|next/i.test(t) || /btn-next|pagination.*next|next-page/i.test(cls);
  });
  const disabled = !!nextBtn && (
    nextBtn.disabled ||
    nextBtn.getAttribute('aria-disabled') === 'true' ||
    /disabled|weui-desktop-btn_disabled/.test(String(nextBtn.className || '') + ' ' + String(nextBtn.parentElement?.className || ''))
  );
  const sig = rows.map(r => (r.id || r.title.slice(0, 24)) + '@' + r.timeStr).join('|');
  const endText = /没有更多|已加载全部|暂无更多/.test(R.textContent || '');
  return { items: rows, signature: sig, next: !!nextBtn, ended: disabled || (!nextBtn && endText), pageText: pageText.slice(0, 1000) };
}"""

CLICK_SHADOW_NEXT_JS = """() => {
  const R = document.querySelector('wujie-app')?.shadowRoot;
  if (!R) return false;
  const nextBtn = [...R.querySelectorAll('button, a, [role="button"], .weui-desktop-pagination__nav a, [class*="next"]')].find(el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const t = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.innerText || '')).trim();
    const cls = String(el.className || '');
    return /下一页|next/i.test(t) || /btn-next|pagination.*next|next-page/i.test(cls);
  });
  if (!nextBtn || nextBtn.disabled || nextBtn.getAttribute('aria-disabled') === 'true') return false;
  nextBtn.click();
  return true;
}"""

SCROLL_SHADOW_JS = """() => {
  const R = document.querySelector('wujie-app')?.shadowRoot;
  if (!R) return;
  let p = R.querySelector('.post-feed-item')?.parentElement;
  while (p && !(/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)) {
    p = p.parentElement;
  }
  if (p) p.scrollBy({ top: Math.max(420, p.clientHeight * 0.85), behavior: 'smooth' });
  else window.scrollBy({ top: 760, behavior: 'smooth' });
}"""


def _parse_channels_time(raw: str) -> str | None:
    if not raw:
        return None
    raw = raw.strip()
    m = re.match(r"(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})", raw)
    if m:
        dt = datetime(int(m[1]), int(m[2]), int(m[3]), int(m[4]), int(m[5]), tzinfo=store.TZ)
        return dt.isoformat(timespec="seconds")
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})\s*(\d{1,2}):(\d{2})", raw)
    if m:
        dt = datetime(int(m[1]), int(m[2]), int(m[3]), int(m[4]), int(m[5]), tzinfo=store.TZ)
        return dt.isoformat(timespec="seconds")
    m = re.match(r"(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})", raw)
    if m:
        now = datetime.now(store.TZ)
        dt = datetime(now.year, int(m[1]), int(m[2]), int(m[3]), int(m[4]), tzinfo=store.TZ)
        if dt > now + timedelta(days=2):
            dt = dt.replace(year=now.year - 1)
        return dt.isoformat(timespec="seconds")
    return None


def _stable_channels_id(raw_id: str, title: str, time_str: str, pub_iso: str | None = None) -> str:
    if raw_id:
        return raw_id
    clean_title = re.sub(r"\s+", "", title or "")[:60]
    stable_time = pub_iso[:16] if pub_iso and len(pub_iso) >= 16 else time_str
    digest = hashlib.sha1(f"ch|{stable_time}|{clean_title}".encode("utf-8")).hexdigest()[:16]
    return f"ch_{digest}"


def collect_channels(context, log, *, mode: str = "light") -> dict:
    """采集视频号粉丝（含 7 天历史）与作品列表（日常模式覆盖近 15 天即刹车，全量上限 50 页）。"""
    max_pages = 3 if mode == "light" else 50
    cutoff_ts = (datetime.now(store.TZ) - timedelta(days=RECENT_DAYS)).timestamp()
    page = context.new_page()
    try:
        log("视频号：正在读取关注者总数与近 7 天趋势…")
        page.goto("https://channels.weixin.qq.com/platform/statistic/follower", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 4000, 5600)

        shadow_text = ""
        for _ in range(10):
            shadow_text = page.evaluate(SHADOW_TEXT_JS) or ""
            check_risk_gate(shadow_text, "视频号")
            if re.search(r"关注者总数 \| \d", shadow_text) and re.search(r"\d{4}/\d+/\d+ \|", shadow_text):
                break
            if "/login" in page.url:
                raise ValueError("视频号助手未登录，请先点击「登录」扫码")
            page.wait_for_timeout(2000)

        followers_info = None
        m_total = re.search(r"关注者总数 \| ([\d,.万]+)", shadow_text)
        if m_total:
            total = parse_cn_number(m_total.group(1))
            history = []
            for m in re.finditer(r"(\d{4})/(\d{1,2})/(\d{1,2}) \| (-?[\d,]+) \| ([\d,]+) \| ([\d,]+) \| ([\d,]+)", shadow_text):
                day = f"{m[1]}-{m[2].zfill(2)}-{m[3].zfill(2)}"
                history.append({
                    "day": day,
                    "total": parse_cn_number(m[7]),
                    "gain": parse_cn_number(m[5]),
                    "loss": parse_cn_number(m[6]),
                })
            if total is not None:
                followers_info = {"total": total, "history": history}

        mode_label = f"日常轻量同步（最多前 {max_pages} 页）" if mode == "light" else f"深度全量同步（上限 {max_pages} 页）"
        log(f"视频号：进入动态管理页，开始{mode_label}…")
        page.goto("https://channels.weixin.qq.com/platform/post/list", wait_until="domcontentloaded", timeout=60000)
        human_pause(page, 4500, 6200)

        videos: dict[str, dict] = {}
        seen_sigs: set[str] = set()
        previous = ""
        stagnant = 0
        reached_end = False

        for page_idx in range(1, max_pages + 1):
            data = None
            for _ in range(16):
                try:
                    data = page.evaluate(READ_POSTS_JS)
                except Exception:
                    data = None
                if isinstance(data, dict) and data.get("error"):
                    raise ValueError(data["error"])
                if isinstance(data, dict):
                    check_risk_gate(data.get("pageText") or "", "视频号")
                if isinstance(data, dict) and not data.get("pending") and data.get("signature") != previous:
                    break
                page.wait_for_timeout(1400)

            if not data or data.get("pending"):
                if page_idx == 1:
                    raise ValueError("视频号作品列表未加载完成，请确认已扫码登录视频号助手")
                break

            before = len(videos)
            for item in data.get("items") or []:
                if item.get("unpublished"):
                    continue
                title = (item.get("title") or "").strip()
                time_str = item.get("timeStr") or ""
                if not title and not time_str:
                    continue
                pub_iso = _parse_channels_time(time_str)
                vid = _stable_channels_id(item.get("id") or "", title, time_str, pub_iso)
                stats = item.get("stats") or {}
                rec = parse_cn_number(stats.get("recommend"))
                extra = {"推荐": rec} if rec is not None else {}
                videos[vid] = {
                    "id": vid,
                    "title": title or f"视频号作品 {time_str}",
                    "url": item.get("url") or "",
                    "cover": item.get("cover") or "",
                    "published_at": pub_iso,
                    "views": parse_cn_number(stats.get("views")),
                    "likes": parse_cn_number(stats.get("likes")),
                    "comments": parse_cn_number(stats.get("comments")),
                    "favorites": parse_cn_number(stats.get("favorites")),
                    "shares": parse_cn_number(stats.get("shares")),
                    "extra": extra,
                }

            log(f"视频号：第 {page_idx}/{max_pages} 页完成，本次已读 {len(videos)} 条作品")
            if mode == "light":
                page_items = [it for it in (data.get("items") or []) if not it.get("unpublished")]
                if len(page_items) >= 3:
                    tail_ts = []
                    for it in page_items[-2:]:
                        pub_iso = _parse_channels_time(it.get("timeStr") or "")
                        if pub_iso:
                            tail_ts.append(datetime.fromisoformat(pub_iso).timestamp())
                    if len(tail_ts) >= 2 and all(ts < cutoff_ts for ts in tail_ts):
                        log(f"视频号：已完整覆盖近 {RECENT_DAYS} 天作品，提前结束日常同步")
                        break
            sig = data.get("signature") or ""
            if data.get("ended") or sig in seen_sigs:
                reached_end = True
                break
            if page_idx >= max_pages:
                break
            seen_sigs.add(sig)
            previous = sig

            if data.get("next"):
                human_pause(page, 2800, 4800)
                clicked = page.evaluate(CLICK_SHADOW_NEXT_JS)
                if not clicked:
                    break
                page.wait_for_timeout(2000)
            else:
                stagnant = stagnant + 1 if len(videos) == before else 0
                if stagnant >= 3:
                    reached_end = bool(len(videos) > 0)
                    break
                human_pause(page, 2600, 4600)
                page.evaluate(SCROLL_SHADOW_JS)
                page.wait_for_timeout(1800)

        return {
            "followers": followers_info,
            "videos": list(videos.values()),
            "full_sync": mode == "full" and reached_end,
        }
    finally:
        if not page.is_closed():
            page.close()
