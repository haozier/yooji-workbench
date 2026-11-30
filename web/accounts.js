/**
 * 哟鸡工作台 · 账号数据工作台模块
 * - 账号总览：播放量绝对核心 + 三平台播放卡 + 跨平台同作品对比 Top 5 + 涨势最快 + 粉丝参考明细弹窗
 * - 作品表现：按视频合并（一条视频一行，优先抖音标题，底部打抖音/小红书/视频号标签）
 *            右侧聚焦「各平台播放量与点赞对比」+ 每日快照趋势 + 统一复盘笔记
 */

export const ACCOUNTS_PAGES = ["accounts-overview", "accounts-works"];

const PLATFORMS = [
  { id: "douyin", name: "抖音", short: "抖", color: "#1f2329" },
  { id: "xhs", name: "小红书", short: "红", color: "#ff2442" },
  { id: "channels", name: "视频号", short: "视", color: "#07c160" },
];
const PLAT_MAP = Object.fromEntries(PLATFORMS.map(p => [p.id, p]));

const fmt = (n) => {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const num = Number(n);
  if (Math.abs(num) >= 1e8) return (num / 1e8).toFixed(2) + "亿";
  if (Math.abs(num) >= 1e4) return (num / 1e4).toFixed(Math.abs(num) >= 1e5 ? 1 : 2) + "万";
  return num.toLocaleString("zh-CN");
};

const fmtSigned = (n) => {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const num = Number(n);
  return (num > 0 ? "+" : "") + fmt(num);
};

const fmtPct = (v) => (v == null || Number.isNaN(Number(v)) ? "—" : `${(Number(v) * 100).toFixed(1)}%`);

const fmtDate = (iso) => {
  if (!iso) return "—";
  const s = String(iso);
  return s.length >= 10 ? s.slice(0, 10) : s;
};

const fmtDateTime = (iso) => {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace("T", " ");
  const pad = n => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const safeUrl = (url) => (/^https?:\/\//i.test(url || "") ? url : "");

export function createAccountsModule({ api, submitJob, toast, escape, openDialog, closeDialog, rerender }) {
  const acState = {
    overview: null,
    items: [],
    counts: { all: 0, douyin: 0, xhs: 0, channels: 0 },
    selectedDetail: null,
    filter: {
      platform: "",
      days: "",
      q: "",
      sort: "views",
      multiOnly: false,
    },
    chartScope: "all", // all | douyin | xhs | channels
    fansChartPlatform: "all",
    noteTimer: null,
    searchTimer: null,
  };

  function refreshStatusBarFromData(ov) {
    if (!ov) return;
    const dotsEl = document.getElementById("ac-status-dots");
    const textEl = document.getElementById("ac-status-text");
    const navCount = document.getElementById("nav-count-ac-works");
    if (dotsEl && ov.platforms) {
      dotsEl.innerHTML = ov.platforms
        .map(p => `<i class="ac-dot ${p.login_state === "ok" && !p.error ? "ok" : "warn"}" title="${escape(p.name)}"></i>`)
        .join("");
    }
    if (textEl) textEl.textContent = `平台状态 ${ov.connected_count}/3`;
    if (navCount) {
      const n = ov.kpis?.merged_count || ov.kpis?.total_videos || 0;
      navCount.textContent = n ? String(n) : "";
    }
  }

  async function refreshStatusBar() {
    try {
      const ov = await api("accounts/overview");
      acState.overview = ov;
      refreshStatusBarFromData(ov);
      return ov;
    } catch {
      return null;
    }
  }

  /* ==================== 视图 1：账号总览（播放量核心 + 跨平台同作品对比） ==================== */
  async function renderOverview() {
    const ov = await api("accounts/overview");
    acState.overview = ov;
    refreshStatusBarFromData(ov);
    const k = ov.kpis;
    const fansSummaryLine = ov.platforms
      .map(p => `${PLAT_MAP[p.platform]?.short || p.name} ${p.fans == null ? "—" : p.fans.toLocaleString("zh-CN")}`)
      .join(" / ");

    const hasDelta = k.delta_7d_views != null;
    const crossRows = ov.cross_platform_top || [];
    const mergedCount = k.merged_count || k.total_videos || 0;

    const onboardingBanner = k.total_videos === 0 ? `
      <section class="ac-card" style="padding:18px 22px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;border:1px solid rgba(0,113,227,0.18);background:linear-gradient(135deg,#ffffff 0%,#f2f8ff 100%)">
        <div style="display:flex;flex-direction:column;gap:5px">
          <div style="font-size:14.5px;font-weight:700;color:#1d1d1f">👋 欢迎使用哟鸡工作台！3 步开启你的本地创作与三端复盘：</div>
          <div style="font-size:12.5px;color:#515154;line-height:1.6">
            <b>①</b> 点右方按钮一次性打开 3 平台扫码登录（保留该专用浏览器在后台） →
            <b>②</b> 点右上角「↻ 一键同步三平台（日常）」自动汇总播放与点赞 →
            <b>③</b> 切到左上角「选题工作台」追踪同行爆款、本地免费转写口播逐字稿。
          </div>
        </div>
        <button type="button" class="button primary" data-ac-action="open-platforms">立即连接三平台 ›</button>
      </section>
    ` : "";

    return `
      <div class="ac-overview-scroll">
        ${onboardingBanner}
        <section class="ac-kpi-grid">
          <div class="ac-card ac-kpi ac-kpi-hero">
            <div class="ac-kpi-label"><span>全平台累计播放</span><span>3 平台核心总览</span></div>
            <div class="ac-kpi-val accent">${fmt(k.total_views)}</div>
            <div class="ac-kpi-sub">
              ${hasDelta
                ? `<span class="ac-up">${fmtSigned(k.delta_7d_views)}</span><span>近 7 天全平台新增播放</span>`
                : `<span>共 ${mergedCount} 部视频（${k.total_videos} 条平台记录）</span>`}
            </div>
          </div>

          <div class="ac-card ac-kpi">
            <div class="ac-kpi-label"><span>近 7 天播放增速</span><span>基于每日作品快照</span></div>
            <div class="ac-kpi-val">${hasDelta ? fmtSigned(k.delta_7d_views) : "已建基线"}</div>
            <div class="ac-kpi-sub">
              ${hasDelta
                ? `<span class="ac-up">↑ ${k.rising_count} 部视频</span><span>近 7 天持续获自然流</span>`
                : `<span>再次手动同步后自动计算每日播放增量</span>`}
            </div>
          </div>

          <div class="ac-card ac-kpi">
            <div class="ac-kpi-label"><span>作品数量与互动率</span><span>${mergedCount} 部去重视频</span></div>
            <div class="ac-kpi-val">${fmtPct(k.interaction_rate)}</div>
            <div class="ac-kpi-sub"><span>总互动 ${fmt(k.total_interactions)} · 均播 ${fmt(k.avg_views)}</span></div>
          </div>

          <div class="ac-card ac-kpi ac-kpi-subtle">
            <div class="ac-kpi-label">
              <span>全平台粉丝（参考）</span>
              <button type="button" class="ac-link-btn" data-ac-action="open-fans">明细 ›</button>
            </div>
            <div class="ac-kpi-val">${k.total_fans ? k.total_fans.toLocaleString("zh-CN") : "—"}</div>
            <div class="ac-kpi-sub">
              ${k.fans_delta_7d != null ? `<span class="${k.fans_delta_7d >= 0 ? "ac-up" : "ac-down"}">${fmtSigned(k.fans_delta_7d)}</span>` : ""}
              <span title="${escape(fansSummaryLine)}">${escape(fansSummaryLine)}</span>
            </div>
          </div>
        </section>

        <section class="ac-plat-grid">
          ${ov.platforms.map(p => {
            const meta = PLAT_MAP[p.platform] || { short: p.name[0], color: "#0071e3" };
            const isOk = p.login_state === "ok" && !p.error;
            const statusText = p.error
              ? escape(p.error.slice(0, 26))
              : isOk
                ? `已连接 · 已采 ${p.video_count} 条`
                : "待扫码登录创作者后台";
            return `
              <div class="ac-card ac-plat-card" style="--p-color:${meta.color}">
                <div class="ac-plat-head">
                  <div class="ac-plat-title">
                    <span class="ac-p-icon" style="background:${meta.color}">${meta.short}</span>
                    <span>${escape(p.name)}</span>
                  </div>
                  <div class="ac-plat-actions">
                    <button type="button" class="ac-btn-soft" data-ac-action="sync-one" data-platform="${p.platform}" title="日常轻量同步（仅前 3 页）">日常同步</button>
                    <button type="button" class="ac-btn-soft" data-ac-action="login-one" data-platform="${p.platform}">登录</button>
                  </div>
                </div>
                <div class="ac-plat-metrics">
                  <div class="ac-pm"><small>累计播放</small><b>${p.video_count ? fmt(p.views) : "—"}</b></div>
                  <div class="ac-pm"><small>近 7 天播放</small><b class="${(p.delta_7d_views || 0) > 0 ? "ac-up" : ""}">${p.delta_7d_views != null ? fmtSigned(p.delta_7d_views) : (p.video_count ? "基线" : "—")}</b></div>
                  <div class="ac-pm"><small>作品 · 粉丝</small><b>${p.video_count}</b><span class="ac-pm-fans">${p.fans != null ? fmt(p.fans) + "粉" : ""}</span></div>
                </div>
                <div class="ac-plat-foot">
                  <span class="ac-login-tag" title="${escape(p.error || "")}">
                    <i class="ac-dot ${isOk ? "ok" : "warn"}"></i>
                    <span>${statusText}</span>
                  </span>
                  <span>${escape(fmtDateTime(p.synced_at))}</span>
                </div>
              </div>
            `;
          }).join("")}
        </section>

        <section class="ac-overview-bottom">
          <div class="ac-card ac-panel-flex">
            <div class="ac-panel-head">
              <div>
                <h3>近 7 天跨平台作品对比</h3>
                <span class="ac-note">仅展示最近 7 天发布视频在三端的播放状况（点击进入三端战报）</span>
              </div>
              <button type="button" class="ac-btn-soft" data-ac-action="auto-group">✨ 自动匹配同题</button>
            </div>
            <div class="ac-panel-body">
              ${crossRows.length ? `
                <table class="ac-mini-table">
                  <thead>
                    <tr>
                      <th>近 7 天视频（优先抖音标题）</th>
                      <th class="n">抖音播放</th>
                      <th class="n">小红书播放</th>
                      <th class="n">视频号播放</th>
                      <th class="n">三端合计</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${crossRows.slice(0, 8).map(row => {
                      const vals = PLATFORMS.map(p => row.platforms[p.id]?.views || 0);
                      const maxV = Math.max(...vals, 1);
                      const href = `#accounts-works/${encodeURIComponent(row.item_key || row.group_id)}`;
                      return `
                        <tr data-ac-jump="${escape(href)}">
                          <td class="ac-mini-title" title="${escape(row.title)}"><b>${escape(row.title)}</b></td>
                          ${PLATFORMS.map(p => {
                            const cell = row.platforms[p.id];
                            if (!cell) return `<td class="n ac-dim">–</td>`;
                            const pct = Math.max(6, Math.round(((cell.views || 0) / maxV) * 100));
                            const isLead = (cell.views || 0) === maxV && maxV > 0;
                            return `<td class="n">${isLead ? `<b>${fmt(cell.views)}</b>` : fmt(cell.views)}<span class="ac-cellbar"><i style="width:${pct}%;background:${p.color}"></i></span></td>`;
                          }).join("")}
                          <td class="n"><b>${fmt(row.total_views)}</b></td>
                        </tr>
                      `;
                    }).join("")}
                  </tbody>
                </table>
              ` : `
                <div class="ac-empty-inline">
                  <p>最近 7 天暂无已同步的视频</p>
                  <small>点击右上角「↻ 一键同步三平台（日常）」即可拉取最近发布的视频并对比三端播放表现。</small>
                </div>
              `}
            </div>
          </div>

          <div class="ac-card ac-panel-flex">
            <div class="ac-panel-head">
              <div>
                <h3>${ov.rising_mode === "delta" ? "近期涨势最快（每日快照）" : "近期发布作品速览"}</h3>
                <span class="ac-note">${ov.rising_mode === "delta" ? "近 7 天全平台播放增量 Top 5" : "按视频合并，展示三端合计播放"}</span>
              </div>
              <a class="ac-link-btn" href="#accounts-works">全部作品 ›</a>
            </div>
            <div class="ac-rising-list">
              ${(ov.rising_top || []).length ? ov.rising_top.map(item => {
                const href = `#accounts-works/${encodeURIComponent(item.item_key)}`;
                const badgeText = ov.rising_mode === "delta"
                  ? `${fmtSigned(item.delta_7d_views)} 播`
                  : `${fmt(item.views)} 播`;
                return `
                  <div class="ac-rising-item" data-ac-jump="${escape(href)}">
                    <div class="ac-rising-main">
                      <div class="ac-rising-title" title="${escape(item.title)}">${escape(item.title)}</div>
                      <div class="ac-rising-meta">
                        ${(item.platforms || []).map(pid => `<span class="ac-p-badge ${pid}">${PLAT_MAP[pid]?.name || pid}</span>`).join("")}
                        <span>${escape(fmtDate(item.published_at))} · 总播 ${fmt(item.views)} · 赞 ${fmt(item.likes)}</span>
                      </div>
                    </div>
                    <span class="ac-delta-pill ${ov.rising_mode === "delta" ? "" : "neutral"}">${badgeText}</span>
                  </div>
                `;
              }).join("") : `
                <div class="ac-empty-inline">
                  <p>暂无作品数据</p>
                  <small>点击右上角「日常同步（近期）」即可拉取你已登录平台的近期作品。</small>
                </div>
              `}
            </div>
          </div>
        </section>
      </div>
    `;
  }

  /* ==================== 视图 2：作品表现（一条视频一行 + 右侧三端播放与点赞战报） ==================== */
  async function renderWorks(selectedKey, legacyVideoId) {
    // 兼容旧路由 #accounts-works/<platform>/<video_id>
    let targetKey = selectedKey || "";
    if (selectedKey && legacyVideoId && PLAT_MAP[selectedKey]) {
      targetKey = `single:${selectedKey}:${legacyVideoId}`;
    }

    const f = acState.filter;
    const params = new URLSearchParams();
    if (f.platform) params.set("platform", f.platform);
    if (f.days) params.set("days", f.days);
    if (f.q) params.set("q", f.q);
    if (f.sort) params.set("sort", f.sort);
    if (f.multiOnly) params.set("multi_only", "true");

    const [ov, res] = await Promise.all([
      acState.overview ? Promise.resolve(acState.overview) : api("accounts/overview"),
      api(`accounts/items?${params.toString()}`),
    ]);
    acState.overview = ov;
    refreshStatusBarFromData(ov);
    acState.items = res.items || [];
    acState.counts = res.counts || { all: 0, douyin: 0, xhs: 0, channels: 0 };

    const items = acState.items;
    let active = null;
    if (targetKey) {
      active = items.find(x => x.item_key === targetKey);
      if (!active && targetKey.startsWith("single:")) {
        const [, p, vid] = targetKey.split(":");
        active = items.find(x => (x.member_keys || []).some(m => m.platform === p && m.video_id === vid));
      }
    }
    if (!active) active = items[0] || null;

    let detail = null;
    if (active) {
      detail = await api(`accounts/items/${encodeURIComponent(active.item_key)}`).catch(() => null);
    }
    acState.selectedDetail = detail;

    // 切换作品时若当前 chartScope 平台不在该作品中，回退到 all
    if (detail && acState.chartScope !== "all" && !detail.per_platform?.[acState.chartScope]) {
      acState.chartScope = "all";
    }

    const scopeLabel = f.platform ? `${PLAT_MAP[f.platform]?.name}播放` : "合计播放";
    const likesLabel = f.platform ? `${PLAT_MAP[f.platform]?.name}点赞` : "合计赞";

    return `
      <div class="ac-works-shell">
        <div class="ac-card ac-toolbar">
          <div class="ac-seg" role="group" aria-label="按平台筛选">
            <button type="button" class="${!f.platform ? "active" : ""}" data-ac-plat="">全部视频 (${acState.counts.all})</button>
            ${PLATFORMS.map(p => `
              <button type="button" class="${f.platform === p.id ? "active" : ""}" data-ac-plat="${p.id}">${p.name} (${acState.counts[p.id] || 0})</button>
            `).join("")}
          </div>

          <div class="ac-seg" role="group" aria-label="按时间筛选">
            <button type="button" class="${f.days === "7" ? "active" : ""}" data-ac-days="7">近 7 天</button>
            <button type="button" class="${f.days === "15" ? "active" : ""}" data-ac-days="15">近 15 天</button>
            <button type="button" class="${f.days === "30" ? "active" : ""}" data-ac-days="30">近 30 天</button>
            <button type="button" class="${!f.days ? "active" : ""}" data-ac-days="">全部时间</button>
          </div>

          <button type="button" class="ac-chip-toggle ${f.multiOnly ? "active" : ""}" data-ac-action="toggle-multi">仅看多平台</button>

          <input id="ac-works-search" class="ac-search-input" type="search" value="${escape(f.q)}" placeholder="搜索视频标题或复盘笔记…">

          <select id="ac-works-sort" class="ac-sort-select" aria-label="排序方式">
            <option value="views" ${f.sort === "views" ? "selected" : ""}>按播放量排序</option>
            <option value="published" ${f.sort === "published" ? "selected" : ""}>按最新发布排序</option>
            <option value="delta7d" ${f.sort === "delta7d" ? "selected" : ""}>按近 7 天增量排序</option>
            <option value="likes" ${f.sort === "likes" ? "selected" : ""}>按点赞排序</option>
            <option value="rate" ${f.sort === "rate" ? "selected" : ""}>按互动率排序</option>
          </select>
        </div>

        <div class="ac-split-grid">
          <div class="ac-card ac-list-pane">
            <div class="ac-list-colhead">
              <span>视频标题 · 已发平台（${items.length} 部）</span>
              <span class="num">${scopeLabel}</span>
              <span class="num">${likesLabel}</span>
              <span class="num">7日增量</span>
            </div>
            <div class="ac-list-scroll list-scroll">
              ${items.length ? items.map(item => {
                const isSel = active && item.item_key === active.item_key;
                const href = `#accounts-works/${encodeURIComponent(item.item_key)}`;
                const deltaCell = item.display_delta_7d != null
                  ? `<span class="ac-up">${fmtSigned(item.display_delta_7d)}</span>`
                  : `<span class="ac-dim">基线</span>`;
                const leaderChip = !f.platform && item.leader_name && item.leader_share != null
                  ? `<span class="ac-leader-chip">${escape(item.leader_name)}领跑 ${Math.round(item.leader_share * 100)}%</span>`
                  : (item.is_new ? `<span class="ac-new-badge">新发</span>` : "");

                return `
                  <a href="${href}" class="ac-work-row ${isSel ? "selected" : ""}" data-preview-link ${isSel ? 'aria-current="page"' : ""}>
                    <div class="ac-work-main">
                      <div class="ac-work-title" title="${escape(item.title)}">${escape(item.title)}</div>
                      <div class="ac-work-meta">
                        ${(item.platforms || []).map(pid => `<span class="ac-p-badge ${pid}">${PLAT_MAP[pid]?.name || pid}</span>`).join("")}
                        <span>${escape(fmtDate(item.published_at))}</span>
                        ${leaderChip}
                      </div>
                    </div>
                    <div class="ac-num main">${fmt(item.display_views)}</div>
                    <div class="ac-num">${fmt(item.display_likes)}</div>
                    <div class="ac-num delta">${deltaCell}</div>
                  </a>
                `;
              }).join("") : `
                <div class="ac-empty-inline" style="padding:48px 20px">
                  <p>当前筛选下没有视频</p>
                  <small>试试切换筛选条件，或点击右上角「日常同步（近期）」拉取最新数据。</small>
                </div>
              `}
            </div>
          </div>

          <div class="ac-card ac-detail-pane">
            ${detail ? renderMergedDetail(detail) : `
              <div class="ac-empty-inline" style="margin:auto;padding:40px">
                <p>从左侧选择一条视频查看各平台播放量与点赞对比</p>
              </div>
            `}
          </div>
        </div>
      </div>
    `;
  }

  function renderMergedDetail(item) {
    const per = item.per_platform || {};
    const maxViews = Math.max(...PLATFORMS.map(p => per[p.id]?.views || 0), 1);
    const totalViews = item.views || 0;
    const scope = acState.chartScope;
    const activeSnaps = scope === "all"
      ? (item.combined_snapshots || [])
      : (item.platform_snapshots?.[scope] || []);
    const chartColor = scope === "all" ? "#0071e3" : (PLAT_MAP[scope]?.color || "#0071e3");

    return `
      <div class="ac-detail-head">
        <div class="ac-detail-head-top">
          <div style="min-width:0">
            <h2 data-preview-title tabindex="-1">${escape(item.title)}</h2>
            <div class="ac-detail-tags">
              <span>发布于 ${escape(fmtDate(item.published_at))}</span>
              ${item.platforms.map(pid => `<span class="ac-p-badge ${pid}">${PLAT_MAP[pid]?.name || pid}</span>`).join("")}
              ${item.leader_name && item.leader_share != null
                ? `<span class="ac-leader-chip">🏆 ${escape(item.leader_name)}领跑 · 占总播放 ${Math.round(item.leader_share * 100)}%</span>`
                : ""}
            </div>
          </div>
          <div class="ac-head-right-actions">
            <button type="button" class="ac-btn-soft" data-ac-action="open-group-modal" data-item-key="${escape(item.item_key)}">调整关联</button>
          </div>
        </div>

        <div class="ac-hero-totals">
          <div class="ac-hero-total-item primary">
            <small>全平台总播放</small>
            <b>${fmt(item.views)}</b>
            ${item.delta_7d_views != null ? `<span class="ac-up">7日 ${fmtSigned(item.delta_7d_views)}</span>` : `<span class="ac-dim">已建基线</span>`}
          </div>
          <div class="ac-hero-total-item">
            <small>全平台总点赞</small>
            <b>${fmt(item.likes)}</b>
            <span class="ac-dim">互动率 ${fmtPct(item.interaction_rate)}</span>
          </div>
          <div class="ac-hero-links">
            ${PLATFORMS.map(p => {
              const pm = per[p.id];
              const u = safeUrl(pm?.url);
              if (!u) return "";
              return `<a class="ac-btn-soft" href="${escape(u)}" target="_blank" rel="noopener noreferrer">${p.name} ↗</a>`;
            }).join("")}
          </div>
        </div>
      </div>

      <div class="ac-detail-body detail-body">
        <div class="ac-sub-card ac-plat-compare-wrap">
          <div class="ac-sub-card-head">
            <h4>各平台播放量与点赞对比</h4>
            <span>按单条视频汇总 · 突出播放与点赞核心表现</span>
          </div>
          <div class="ac-plat-compare-grid">
            ${PLATFORMS.map(p => {
              const pm = per[p.id];
              if (!pm) {
                return `
                  <div class="ac-pc-card is-empty" style="--p-color:${p.color}">
                    <div class="ac-pc-top">
                      <span class="ac-pc-name"><span class="ac-p-icon" style="background:${p.color}">${p.short}</span>${p.name}</span>
                    </div>
                    <div class="ac-pc-empty-body">
                      <span>未关联此平台</span>
                      <button type="button" class="ac-btn-soft" data-ac-action="open-group-modal" data-item-key="${escape(item.item_key)}">+ 关联作品</button>
                    </div>
                  </div>
                `;
              }
              const isLeader = item.platform_count >= 2 && item.leader_platform === p.id;
              const barPct = Math.max(6, Math.round(((pm.views || 0) / maxViews) * 100));
              const sharePct = totalViews > 0 ? Math.round(((pm.views || 0) / totalViews) * 100) : 0;
              const rec = pm.extra?.["推荐"];
              return `
                <div class="ac-pc-card ${isLeader ? "is-leader" : ""}" style="--p-color:${p.color}">
                  <div class="ac-pc-top">
                    <span class="ac-pc-name"><span class="ac-p-icon" style="background:${p.color}">${p.short}</span>${p.name}</span>
                    ${isLeader ? `<span class="ac-leader-pill">领跑 ${sharePct}%</span>` : (item.platform_count >= 2 ? `<span class="ac-share-txt">占 ${sharePct}%</span>` : "")}
                  </div>
                  <div class="ac-pc-main-stats">
                    <div class="ac-pc-stat views">
                      <small>播放量</small>
                      <b>${fmt(pm.views)}</b>
                    </div>
                    <div class="ac-pc-stat likes">
                      <small>点赞数</small>
                      <b>${fmt(pm.likes)}</b>
                    </div>
                  </div>
                  <div class="ac-pc-bar"><i style="width:${barPct}%;background:${p.color}"></i></div>
                  <div class="ac-pc-sub">
                    <span>评 ${fmt(pm.comments)}</span>
                    <span>藏 ${fmt(pm.favorites)}</span>
                    <span>转 ${fmt(pm.shares)}</span>
                    ${rec != null ? `<span>推 ${fmt(rec)}</span>` : ""}
                    <span>率 ${fmtPct(pm.interaction_rate)}</span>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        </div>

        <div class="ac-sub-card">
          <div class="ac-sub-card-head">
            <h4>📈 每日快照播放走势</h4>
            <div class="ac-seg ac-seg-xs">
              <button type="button" class="${scope === "all" ? "active" : ""}" data-ac-chart="all">三端合计</button>
              ${item.platforms.map(pid => `
                <button type="button" class="${scope === pid ? "active" : ""}" data-ac-chart="${pid}">${PLAT_MAP[pid]?.name || pid}</button>
              `).join("")}
            </div>
          </div>
          ${renderSnapshotChart(activeSnaps, chartColor)}
        </div>

        <div class="ac-sub-card">
          <div class="ac-sub-card-head">
            <h4>📝 这条视频的复盘笔记</h4>
            <span id="ac-note-status">本地自动保存（三端共用）</span>
          </div>
          <textarea class="ac-note-box" id="ac-review-note"
            data-item-key="${escape(item.item_key)}"
            placeholder="记下这条视频为什么在某个平台跑得好、标题/封面/开头怎么复刻或改进…">${escape(item.review_note || "")}</textarea>
        </div>
      </div>
    `;
  }

  function renderSnapshotChart(snaps, color = "#0071e3") {
    const valid = (snaps || []).filter(s => s.views != null);
    if (!valid.length) {
      return `<div class="ac-chart-empty">暂无播放快照数据</div>`;
    }
    if (valid.length === 1) {
      const only = valid[0];
      return `
        <svg viewBox="0 0 640 96" class="ac-svg-chart">
          <line x1="36" y1="52" x2="604" y2="52" stroke="rgba(0,0,0,0.08)" stroke-dasharray="4,4"/>
          <circle cx="320" cy="52" r="6" fill="#fff" stroke="${color}" stroke-width="2.5"/>
          <text x="320" y="32" text-anchor="middle" font-size="13" font-weight="700" fill="${color}">${fmt(only.views)} 播放</text>
          <text x="320" y="78" text-anchor="middle" font-size="11" fill="#86868b">${escape(only.day)}（首日快照基线 · 明天同步自动连线）</text>
        </svg>
      `;
    }
    const vals = valid.map(s => s.views);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(maxV - minV, 1);
    const left = 52, right = 612, top = 20, bottom = 84;
    const stepX = (right - left) / Math.max(valid.length - 1, 1);
    const pts = valid.map((s, i) => [
      left + i * stepX,
      bottom - ((s.views - minV) / span) * (bottom - top),
      s,
    ]);
    const lineD = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${pts.at(-1)[0].toFixed(1)},${bottom + 8} L${left},${bottom + 8} Z`;
    const labelStride = Math.max(1, Math.ceil(valid.length / 7));

    return `
      <svg viewBox="0 0 640 112" class="ac-svg-chart">
        <g stroke="rgba(0,0,0,0.06)" stroke-dasharray="3,4">
          <line x1="${left}" y1="${top}" x2="${right}" y2="${top}"/>
          <line x1="${left}" y1="${(top + bottom) / 2}" x2="${right}" y2="${(top + bottom) / 2}"/>
          <line x1="${left}" y1="${bottom + 8}" x2="${right}" y2="${bottom + 8}"/>
        </g>
        <g fill="#86868b" font-size="10.5">
          <text x="4" y="${top + 4}">${fmt(maxV)}</text>
          <text x="4" y="${bottom + 4}">${fmt(minV)}</text>
        </g>
        <path d="${areaD}" fill="${color}" fill-opacity="0.14"/>
        <path d="${lineD}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        ${pts.map(([x, y, s], i) => `
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === pts.length - 1 ? 4.5 : 2.8}" fill="#fff" stroke="${color}" stroke-width="2">
            <title>${escape(s.day)}：${fmt(s.views)} 播放</title>
          </circle>
        `).join("")}
        <g fill="#86868b" font-size="10.5" text-anchor="middle">
          ${pts.map(([x, , s], i) => (i % labelStride === 0 || i === pts.length - 1)
            ? `<text x="${x.toFixed(1)}" y="106">${escape(s.day.slice(5))}</text>`
            : "").join("")}
        </g>
      </svg>
    `;
  }

  /* ==================== 弹窗 1：平台连接与手动同步管理 ==================== */
  async function openPlatformsModal() {
    const ov = await api("accounts/overview");
    acState.overview = ov;
    refreshStatusBarFromData(ov);
    openDialog(`
      <div class="dialog-head">
        <h2 id="dialog-title">账号平台连接与手动同步</h2>
        <button type="button" class="icon-button" data-action="close" aria-label="关闭">×</button>
      </div>
      <div class="ac-modal-body">
        <p class="ac-modal-lead">
          三平台共用同一个独立原生 Chrome（<code>data/creator-browser</code>，无自动化标记），与日常浏览器及选题浏览器隔离。<b>扫码后请保持该浏览器在后台运行（可关闭窗口或最小化，勿 Cmd+Q 退出）</b>。
        </p>
        <div class="ac-safety-banner">
          🛡️ 防风控保护已开启：统一原生 Chrome 后台静默 · 真人随机停顿（2.5–4.8秒）· 小红书零主动接口 · 10分钟冷却 · 遇验证弹窗立即熔断
        </div>
        <div class="ac-plat-modal-list">
          ${ov.platforms.map(p => {
            const meta = PLAT_MAP[p.platform];
            const ok = p.login_state === "ok" && !p.error;
            return `
              <div class="ac-plat-modal-row">
                <div class="ac-plat-modal-left">
                  <span class="ac-p-icon" style="background:${meta.color}">${meta.short}</span>
                  <div>
                    <div class="ac-plat-modal-name">
                      <b>${escape(p.name)}</b>
                      <span class="ac-login-tag"><i class="ac-dot ${ok ? "ok" : "warn"}"></i>${ok ? "登录正常" : "待登录 / 需重试"}</span>
                    </div>
                    <small>${p.error ? escape(p.error) : `库内 ${p.video_count} 条作品 · 上次同步：${escape(fmtDateTime(p.synced_at))}`}</small>
                  </div>
                </div>
                <div class="ac-plat-modal-btns">
                  <button type="button" class="button compact" data-ac-action="login-one" data-platform="${p.platform}">扫码登录</button>
                  <button type="button" class="button compact primary" data-ac-action="sync-one" data-platform="${p.platform}" title="只扫前 3 页近期作品，日常推荐">日常同步</button>
                  <button type="button" class="button compact" data-ac-action="sync-one-full" data-platform="${p.platform}" title="首次建库或偶尔补老作品数据时使用，低频">全量</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
        <div class="ac-modal-foot">
          <button type="button" class="button" data-ac-action="login-all" title="在同一个创作者 Chrome 窗口里一次性打开抖音、小红书、视频号三个标签页方便扫码">一次性打开 3 平台登录页</button>
          <button type="button" class="button" data-ac-action="sync-all-full" title="首次同步抖音/视频号全部历史，或偶尔补老作品数据">深度全量同步</button>
          <button type="button" class="button primary" data-ac-action="sync-all">↻ 一键同步三平台（日常）</button>
          <button type="button" class="button" data-action="close">关闭</button>
        </div>
      </div>
    `);
  }

  /* ==================== 弹窗 2：粉丝参考明细（30天走势） ==================== */
  async function openFansModal() {
    const ov = acState.overview || await api("accounts/overview");
    const seriesMap = ov.followers_series || {};
    const sel = acState.fansChartPlatform;
    let chartSvg = `<div class="ac-chart-empty">暂无多日粉丝历史数据</div>`;
    const daysSet = new Set();
    for (const pid of ["douyin", "xhs", "channels"]) {
      if (sel !== "all" && sel !== pid) continue;
      for (const r of (seriesMap[pid] || [])) daysSet.add(r.day);
    }
    const days = [...daysSet].sort();
    if (days.length >= 2) {
      const byDay = {};
      for (const pid of ["douyin", "xhs", "channels"]) {
        const map = Object.fromEntries((seriesMap[pid] || []).map(r => [r.day, r.total]));
        let last = null;
        byDay[pid] = days.map(d => {
          if (map[d] != null) last = map[d];
          return last;
        });
      }
      const totals = days.map((_, i) => {
        if (sel !== "all") return byDay[sel][i];
        const vals = ["douyin", "xhs", "channels"].map(p => byDay[p][i]).filter(v => v != null);
        return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
      }).filter(v => v != null);
      if (totals.length >= 2) {
        const minV = Math.min(...totals);
        const maxV = Math.max(...totals);
        const span = Math.max(maxV - minV, 1);
        const left = 52, right = 600, top = 18, bottom = 118;
        const color = sel === "all" ? "#0071e3" : PLAT_MAP[sel].color;
        const pts = [];
        days.forEach((d, i) => {
          const val = sel === "all"
            ? ["douyin", "xhs", "channels"].reduce((s, p) => s + (byDay[p][i] || 0), 0)
            : byDay[sel][i];
          if (val == null) return;
          const x = left + (i / Math.max(days.length - 1, 1)) * (right - left);
          const y = bottom - ((val - minV) / span) * (bottom - top);
          pts.push([x, y, d, val]);
        });
        const lineD = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
        const areaD = `${lineD} L${pts.at(-1)[0].toFixed(1)},${bottom + 8} L${pts[0][0].toFixed(1)},${bottom + 8} Z`;
        const stride = Math.max(1, Math.ceil(pts.length / 6));
        chartSvg = `
          <svg viewBox="0 0 620 148" class="ac-svg-chart">
            <line x1="${left}" y1="${top}" x2="${right}" y2="${top}" stroke="rgba(0,0,0,0.06)" stroke-dasharray="3,4"/>
            <line x1="${left}" y1="${bottom + 8}" x2="${right}" y2="${bottom + 8}" stroke="rgba(0,0,0,0.08)"/>
            <text x="4" y="${top + 4}" font-size="10.5" fill="#86868b">${maxV.toLocaleString("zh-CN")}</text>
            <text x="4" y="${bottom + 4}" font-size="10.5" fill="#86868b">${minV.toLocaleString("zh-CN")}</text>
            <path d="${areaD}" fill="${color}" fill-opacity="0.12"/>
            <path d="${lineD}" fill="none" stroke="${color}" stroke-width="2.4"/>
            ${pts.map(([x, y, d, v], i) => (i === pts.length - 1) ? `<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="${color}" stroke-width="2.2"><title>${d}: ${v}</title></circle>` : "").join("")}
            <g fill="#86868b" font-size="10.5" text-anchor="middle">
              ${pts.map(([x, , d], i) => (i % stride === 0 || i === pts.length - 1) ? `<text x="${x.toFixed(1)}" y="142">${d.slice(5)}</text>` : "").join("")}
            </g>
          </svg>
        `;
      }
    }

    openDialog(`
      <div class="dialog-head">
        <h2 id="dialog-title">全平台粉丝参考明细</h2>
        <button type="button" class="icon-button" data-action="close" aria-label="关闭">×</button>
      </div>
      <div class="ac-modal-body">
        <div class="ac-seg" style="margin-bottom:12px">
          <button type="button" class="${sel === "all" ? "active" : ""}" data-ac-fans-tab="all">全平台合计</button>
          ${PLATFORMS.map(p => `<button type="button" class="${sel === p.id ? "active" : ""}" data-ac-fans-tab="${p.id}">${p.name}</button>`).join("")}
        </div>
        <div class="ac-sub-card" style="margin-bottom:12px">${chartSvg}</div>
        <table class="ac-xp-table">
          <thead><tr><th>平台</th><th class="n">当前粉丝</th><th class="n">近 7 天净增</th><th class="n">已记录天数</th></tr></thead>
          <tbody>
            ${ov.platforms.map(p => `
              <tr>
                <td><span class="ac-p-badge ${p.platform}">${escape(p.name)}</span></td>
                <td class="n"><b>${p.fans != null ? p.fans.toLocaleString("zh-CN") : "—"}</b></td>
                <td class="n">${p.fans_delta_7d != null ? `<span class="${p.fans_delta_7d >= 0 ? "ac-up" : "ac-down"}">${fmtSigned(p.fans_delta_7d)}</span>` : "—"}</td>
                <td class="n">${p.fans_days} 天</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `);
  }

  /* ==================== 弹窗 3：调整这条视频的跨平台关联 ==================== */
  async function openGroupModal(itemKey) {
    const [detail, rawWorks] = await Promise.all([
      api(`accounts/items/${encodeURIComponent(itemKey)}`),
      api("accounts/works?sort=published"),
    ]);
    const members = detail.member_keys || [];
    const anchor = members[0];
    const linkedSet = new Set(members.map(m => `${m.platform}:${m.video_id}`));
    const missingPlats = new Set(PLATFORMS.map(p => p.id).filter(pid => !detail.per_platform?.[pid]));
    const others = rawWorks.filter(w => missingPlats.has(w.platform) && !linkedSet.has(`${w.platform}:${w.video_id}`));

    openDialog(`
      <div class="dialog-head">
        <h2 id="dialog-title">调整跨平台作品关联</h2>
        <button type="button" class="icon-button" data-action="close" aria-label="关闭">×</button>
      </div>
      <div class="ac-modal-body">
        <p class="ac-modal-lead">当前视频：<b>${escape(detail.title)}</b></p>

        <div class="ac-sub-card" style="margin-bottom:12px">
          <div class="ac-sub-card-head"><h4>已关联平台（${detail.platform_count}/3）</h4><span>如有错配可先解除再重新关联</span></div>
          <div class="ac-group-pick-list" style="max-height:150px">
            ${PLATFORMS.filter(p => detail.per_platform?.[p.id]).map(p => {
              const pm = detail.per_platform[p.id];
              return `
                <div class="ac-group-pick-row">
                  <div class="ac-group-pick-info">
                    <span class="ac-p-badge ${p.id}">${p.name}</span>
                    <span class="ac-group-pick-title" title="${escape(pm.title)}">${escape(pm.clean_title || pm.title)}</span>
                    <small>${fmt(pm.views)} 播 · ${fmt(pm.likes)} 赞</small>
                  </div>
                  ${detail.platform_count > 1
                    ? `<button type="button" class="ac-btn-soft" data-ac-action="unlink-group" data-platform="${p.id}" data-vid="${escape(pm.video_id)}">移出</button>`
                    : `<span class="ac-dim" style="font-size:11.5px">主条目</span>`}
                </div>
              `;
            }).join("")}
          </div>
        </div>

        ${missingPlats.size ? `
          <div style="margin-bottom:8px;font-size:12.5px;font-weight:600;color:var(--ink-2)">补充关联缺失平台的作品：</div>
          <input type="search" id="ac-group-search" class="ac-search-input" style="width:100%;margin-bottom:8px" placeholder="输入关键词搜索其他平台的同主题作品…">
          <div class="ac-group-pick-list" id="ac-group-pick-list">
            ${others.length ? others.slice(0, 50).map(o => `
              <div class="ac-group-pick-row" data-title="${escape((o.title || "").toLowerCase())}">
                <div class="ac-group-pick-info">
                  <span class="ac-p-badge ${o.platform}">${escape(o.platform_name)}</span>
                  <span class="ac-group-pick-title" title="${escape(o.title)}">${escape(o.title)}</span>
                  <small>${fmt(o.views)} 播 · ${escape(fmtDate(o.published_at))}</small>
                </div>
                <button type="button" class="ac-btn-soft primary"
                  data-ac-action="quick-link"
                  data-p1="${anchor.platform}" data-v1="${escape(anchor.video_id)}"
                  data-p2="${o.platform}" data-v2="${escape(o.video_id)}">关联进来</button>
              </div>
            `).join("") : `<div class="ac-empty-inline"><p>缺失平台暂无可关联的作品</p></div>`}
          </div>
        ` : `<div class="ac-safety-banner" style="margin-bottom:0">✓ 抖音、小红书、视频号 3 个平台已全部关联齐全！</div>`}
      </div>
    `);
  }

  /* ==================== 事件处理 ==================== */
  async function handleClick(event) {
    const jumpEl = event.target.closest("[data-ac-jump]");
    if (jumpEl && !event.target.closest("button, a")) {
      const href = jumpEl.dataset.acJump;
      if (href) location.hash = href.replace(/^#/, "");
      return true;
    }

    const btn = event.target.closest("button, a");
    if (!btn) return false;

    if (btn.hasAttribute("data-ac-plat")) {
      acState.filter.platform = btn.dataset.acPlat;
      history.replaceState(null, "", "#accounts-works");
      await rerender({ keepList: false, resetPreview: true });
      return true;
    }
    if (btn.hasAttribute("data-ac-days")) {
      acState.filter.days = btn.dataset.acDays;
      history.replaceState(null, "", "#accounts-works");
      await rerender({ keepList: false, resetPreview: true });
      return true;
    }
    if (btn.hasAttribute("data-ac-chart")) {
      acState.chartScope = btn.dataset.acChart;
      await rerender({ keepList: true, resetPreview: false });
      return true;
    }
    if (btn.hasAttribute("data-ac-fans-tab")) {
      acState.fansChartPlatform = btn.dataset.acFansTab;
      await openFansModal();
      return true;
    }

    const act = btn.dataset.acAction;
    if (!act) return false;
    event.preventDefault();

    if (act === "open-platforms") {
      await openPlatformsModal();
      return true;
    }
    if (act === "open-fans") {
      await openFansModal();
      return true;
    }
    if (act === "sync-all") {
      closeDialog();
      await submitJob("accounts/sync", { mode: "light" });
      return true;
    }
    if (act === "sync-all-full") {
      if (!confirm("深度全量同步会翻页读取全部历史作品（速度较慢且翻页较多）。建议仅在首次建库或隔几周补老数据时使用。\n\n确认继续执行深度全量同步？")) return true;
      closeDialog();
      await submitJob("accounts/sync", { mode: "full", force: true });
      return true;
    }
    if (act === "sync-one") {
      closeDialog();
      await submitJob("accounts/sync", { platforms: [btn.dataset.platform], mode: "light" });
      return true;
    }
    if (act === "sync-one-full") {
      const pname = PLAT_MAP[btn.dataset.platform]?.name || btn.dataset.platform;
      if (!confirm(`确认对「${pname}」执行深度全量同步？\n（将翻页读取历史全部作品，已开启随机真人停顿与验证码熔断保护；日常更新只需用「日常同步」。）`)) return true;
      closeDialog();
      await submitJob("accounts/sync", { platforms: [btn.dataset.platform], mode: "full", force: true });
      return true;
    }
    if (act === "login-all") {
      closeDialog();
      await submitJob("accounts/login", { platform: "all" });
      return true;
    }
    if (act === "login-one") {
      closeDialog();
      await submitJob("accounts/login", { platform: btn.dataset.platform });
      return true;
    }
    if (act === "auto-group") {
      const res = await api("accounts/groups/auto", "POST");
      toast(res.linked_videos ? `已自动合并关联 ${res.linked_videos} 条同题视频` : "暂未发现新的跨平台同题视频");
      await rerender();
      return true;
    }
    if (act === "toggle-multi") {
      acState.filter.multiOnly = !acState.filter.multiOnly;
      history.replaceState(null, "", "#accounts-works");
      await rerender({ keepList: false, resetPreview: true });
      return true;
    }
    if (act === "open-group-modal") {
      await openGroupModal(btn.dataset.itemKey);
      return true;
    }
    if (act === "quick-link") {
      const res = await api("accounts/groups", "POST", {
        members: [
          { platform: btn.dataset.p1, video_id: btn.dataset.v1 },
          { platform: btn.dataset.p2, video_id: btn.dataset.v2 },
        ],
      });
      toast("已合并为同一条作品");
      closeDialog();
      if (res?.group_id) location.hash = `accounts-works/${encodeURIComponent(res.group_id)}`;
      else await rerender();
      return true;
    }
    if (act === "unlink-group") {
      await api(`accounts/groups/${encodeURIComponent(btn.dataset.platform)}/${encodeURIComponent(btn.dataset.vid)}`, "DELETE");
      toast("已将该平台移出同题组");
      closeDialog();
      history.replaceState(null, "", "#accounts-works");
      await rerender({ keepList: false, resetPreview: true });
      return true;
    }
    return false;
  }

  function handleInput(event) {
    const t = event.target;
    if (t.id === "ac-review-note") {
      const statusEl = document.getElementById("ac-note-status");
      if (statusEl) statusEl.textContent = "保存中…";
      clearTimeout(acState.noteTimer);
      const itemKey = t.dataset.itemKey;
      const val = t.value;
      acState.noteTimer = setTimeout(async () => {
        try {
          await api(`accounts/item-note?item_key=${encodeURIComponent(itemKey)}`, "PUT", { note: val });
          const s = document.getElementById("ac-note-status");
          if (s) s.textContent = "已保存到本地 ✓";
        } catch (err) {
          toast(err.message, true);
        }
      }, 450);
      return true;
    }
    if (t.id === "ac-group-search") {
      const q = t.value.trim().toLowerCase();
      document.querySelectorAll("#ac-group-pick-list .ac-group-pick-row").forEach(row => {
        row.hidden = Boolean(q) && !(row.dataset.title || "").includes(q);
      });
      return true;
    }
    if (t.id === "ac-works-search") {
      acState.filter.q = t.value;
      clearTimeout(acState.searchTimer);
      acState.searchTimer = setTimeout(async () => {
        history.replaceState(null, "", "#accounts-works");
        await rerender({ keepList: false, resetPreview: true });
        const input = document.getElementById("ac-works-search");
        if (input) {
          input.focus({ preventScroll: true });
          input.setSelectionRange(input.value.length, input.value.length);
        }
      }, 220);
      return true;
    }
    return false;
  }

  async function handleChange(event) {
    const t = event.target;
    if (t.id === "ac-works-sort") {
      acState.filter.sort = t.value;
      await rerender({ keepList: false, resetPreview: false });
      return true;
    }
    return false;
  }

  return {
    renderOverview,
    renderWorks,
    refreshStatusBar,
    handleClick,
    handleInput,
    handleChange,
  };
}
