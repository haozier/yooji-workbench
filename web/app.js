import { createAccountsModule, ACCOUNTS_PAGES } from "./accounts.js?v=yooji-v9";

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const number = value => value == null ? "—" : Number(value).toLocaleString("zh-CN");
const pct = value => value == null || Number.isNaN(value) ? "—" : `${(value * 100).toFixed(1)}%`;
const date = value => value ? new Date(value * 1000).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }) : "尚未采集";
const publicationDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric" });
const sentences = new Intl.Segmenter("zh-CN", { granularity: "sentence" });

/* ==================== Local Store (Notes, Groups, Glossary, Gemini URL) ==================== */
const STORE_KEY = "workbench_editorial_meta_v1";
const ANGLE_PRESETS = ["反常识", "避坑指南", "路径对比", "真实测评", "痛点答疑", "干货清单"];
const IDEA_STATUSES = [
  ["idea", "待构思"],
  ["ready", "准备拍"],
  ["done", "已拍完"]
];
const GROUP_PRESETS = ["头部爆款号", "同体量对标", "选题结构参考", "高赞金句参考", "跨赛道灵感"];

const DEFAULT_GLOSSARY_TERMS = "黄金三秒, 完播率, 互动率, 钩子, 痛点, 口播, 选题库, 私域, 复盘, 自然流";
const DEFAULT_GLOSSARY_RULES = [
  "弯播率=完播率",
  "复判=复盘",
  "自然留=自然流",
  "黄金3秒=黄金三秒"
].join("\n");

function loadLocalStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    return {
      notes: raw.notes || {},
      creatorGroups: raw.creatorGroups || {},
      glossaryTerms: raw.glossaryTerms ?? DEFAULT_GLOSSARY_TERMS,
      glossaryRules: raw.glossaryRules ?? DEFAULT_GLOSSARY_RULES,
      geminiUrl: raw.geminiUrl || "https://gemini.google.com/app",
      readingFont: raw.readingFont || "sans",
      readingSize: raw.readingSize || "md"
    };
  } catch {
    return {
      notes: {},
      creatorGroups: {},
      glossaryTerms: DEFAULT_GLOSSARY_TERMS,
      glossaryRules: DEFAULT_GLOSSARY_RULES,
      geminiUrl: "https://gemini.google.com/app",
      readingFont: "sans",
      readingSize: "md"
    };
  }
}
const localStore = loadLocalStore();
let metaSyncTimer = null;

function persistLocalOnly() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(localStore)); } catch { /* ignore quota */ }
}

function saveLocalStore() {
  persistLocalOnly();
  clearTimeout(metaSyncTimer);
  metaSyncTimer = setTimeout(() => {
    api("editorial-meta", "PUT", localStore).catch(() => {});
  }, 350);
}

async function syncEditorialMetaFromDB() {
  try {
    const remote = await api("editorial-meta");
    const hasRemote = remote && typeof remote === "object" && (
      (remote.notes && Object.keys(remote.notes).length > 0) ||
      (remote.creatorGroups && Object.keys(remote.creatorGroups).length > 0) ||
      (remote.glossaryTerms && remote.glossaryTerms !== DEFAULT_GLOSSARY_TERMS) ||
      (remote.glossaryRules && remote.glossaryRules !== DEFAULT_GLOSSARY_RULES)
    );
    const hasLocal = (
      Object.keys(localStore.notes || {}).length > 0 ||
      Object.keys(localStore.creatorGroups || {}).length > 0 ||
      localStore.glossaryTerms !== DEFAULT_GLOSSARY_TERMS ||
      localStore.glossaryRules !== DEFAULT_GLOSSARY_RULES
    );
    if (hasRemote) {
      const mergedNotes = { ...(remote.notes || {}) };
      for (const [k, localNote] of Object.entries(localStore.notes || {})) {
        const remNote = mergedNotes[k];
        if (!remNote || (localNote.updatedAt || 0) > (remNote.updatedAt || 0)) {
          mergedNotes[k] = localNote;
        }
      }
      localStore.notes = mergedNotes;
      localStore.creatorGroups = { ...(remote.creatorGroups || {}), ...(localStore.creatorGroups || {}) };
      if (localStore.glossaryTerms === DEFAULT_GLOSSARY_TERMS && remote.glossaryTerms) {
        localStore.glossaryTerms = remote.glossaryTerms;
      }
      if (localStore.glossaryRules === DEFAULT_GLOSSARY_RULES && remote.glossaryRules) {
        localStore.glossaryRules = remote.glossaryRules;
      }
      if (remote.geminiUrl) localStore.geminiUrl = remote.geminiUrl;
      if (remote.readingFont) {
        localStore.readingFont = remote.readingFont;
        state.readingFont = remote.readingFont;
      }
      if (remote.readingSize) {
        localStore.readingSize = remote.readingSize;
        state.readingSize = remote.readingSize;
      }
      persistLocalOnly();
    }
    if (hasLocal || hasRemote) {
      await api("editorial-meta", "PUT", localStore).catch(() => {});
    }
  } catch { /* ignore offline boot */ }
}
function getNote(key) {
  return localStore.notes[key] || { status: "idea", angles: [], text: "", quotes: [] };
}
function updateNote(key, patch) {
  const prev = getNote(key);
  const next = { ...prev, ...patch, updatedAt: Date.now() };
  const isEmpty = !next.text.trim() && !next.angles.length && !next.quotes.length && next.status === "idea";
  if (isEmpty) delete localStore.notes[key];
  else localStore.notes[key] = next;
  saveLocalStore();
  return next;
}
function hasCustomNote(key) {
  const n = localStore.notes[key];
  return Boolean(n && (n.text?.trim() || n.angles?.length || n.quotes?.length || (n.status && n.status !== "idea")));
}
function getCreatorGroups(creatorId) {
  return localStore.creatorGroups[String(creatorId)] || [];
}
function toggleCreatorGroup(creatorId, groupName) {
  const key = String(creatorId);
  const current = new Set(getCreatorGroups(key));
  if (current.has(groupName)) current.delete(groupName);
  else current.add(groupName);
  if (current.size) localStore.creatorGroups[key] = [...current];
  else delete localStore.creatorGroups[key];
  saveLocalStore();
}
function allCreatorGroups() {
  const set = new Set();
  for (const groups of Object.values(localStore.creatorGroups)) {
    for (const g of groups) set.add(g);
  }
  return [...set];
}
function parsedGlossaryTerms() {
  return (localStore.glossaryTerms || "")
    .split(/[,，\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}
function applyGlossaryRules(text) {
  let out = text || "";
  const lines = (localStore.glossaryRules || "").split(/\n+/);
  for (const line of lines) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const from = line.slice(0, idx).trim();
    const to = line.slice(idx + 1).trim();
    if (from && to && from !== to) {
      out = out.split(from).join(to);
    }
  }
  return out;
}

/* ==================== Text & Metric Helpers ==================== */
function formatDuration(ms) {
  if (!ms || ms <= 0) return "";
  const totalSec = Math.round(ms / 1000);
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

function workTitle(title) {
  return (title || "").replace(/[#＃][^\s#＃，。！？、；：,.!?;:]+/gu, "").replace(/\s{2,}/g, " ").trim() || "未命名作品";
}

function workHashtags(title) {
  const matches = (title || "").match(/[#＃][^\s#＃，。！？、；：,.!?;:]+/gu) || [];
  return [...new Set(matches.map(tag => "#" + tag.slice(1).trim()).filter(t => t.length > 1))].slice(0, 8);
}

function computeCreatorBaselines(rows) {
  const byCreator = new Map();
  for (const r of rows) {
    const key = String(r.creator_id || r.author || "");
    if (!byCreator.has(key)) byCreator.set(key, []);
    byCreator.get(key).push(r.likes ?? 0);
  }
  const medians = new Map();
  for (const [key, vals] of byCreator) {
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = sorted[Math.floor(sorted.length / 2)] || 0;
    medians.set(key, Math.max(mid, 10));
  }
  return medians;
}

function enrichWorkMetrics(row, baselines) {
  const key = String(row.creator_id || row.author || "");
  const baseline = baselines?.get(key) ?? 10;
  const likes = row.likes ?? 0;
  const comments = row.comments ?? 0;
  const saves = row.saves ?? 0;
  const breakout = likes >= 25 ? likes / baseline : 0;
  const saveRatio = likes >= 5 ? saves / likes : 0;
  const commentRatio = likes >= 5 ? comments / likes : 0;
  return { baseline, breakout, saveRatio, commentRatio };
}

function topHashtags(rows, limit = 14) {
  const counts = new Map();
  for (const r of rows) {
    for (const tag of workHashtags(r.title)) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function relatedWorksFor(row, pool, limit = 4) {
  const tags = new Set(workHashtags(row.title));
  if (!tags.size || !pool?.length) return [];
  return pool
    .filter(item => String(item.id) !== String(row.id))
    .map(item => {
      const shared = workHashtags(item.title).filter(t => tags.has(t));
      return { item, overlap: shared.length, shared };
    })
    .filter(x => x.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || (b.item.likes ?? 0) - (a.item.likes ?? 0))
    .slice(0, limit);
}

function computeWeeklyBrief(pool) {
  const weekCutoff = Math.floor(Date.now() / 1000) - 7 * 86400;
  const recent = pool.filter(w => (w.published_at || 0) >= weekCutoff);
  const scope = recent.length >= 3 ? recent : pool;
  const isWeekly = recent.length >= 3;

  // 1. Resonance topics covered by >= 2 distinct creators
  const tagCreators = new Map();
  const tagCounts = new Map();
  for (const w of scope) {
    const creatorKey = String(w.creator_id || w.author || "");
    for (const tag of workHashtags(w.title)) {
      if (!tagCreators.has(tag)) tagCreators.set(tag, new Set());
      tagCreators.get(tag).add(creatorKey);
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }
  const resonance = [...tagCreators.entries()]
    .map(([tag, set]) => ({ tag, creators: set.size, works: tagCounts.get(tag) || 0 }))
    .filter(x => x.creators >= 2)
    .sort((a, b) => b.creators - a.creators || b.works - a.works)
    .slice(0, 5);

  // 2. Top 5 breakout works
  const breakouts = [...scope]
    .map(w => ({ w, m: enrichWorkMetrics(w, state.baselines) }))
    .sort((a, b) => b.m.breakout - a.m.breakout || (b.w.likes ?? 0) - (a.w.likes ?? 0))
    .slice(0, 5);

  // 3. High save-ratio / comment-ratio gems
  const gems = [...scope]
    .map(w => ({ w, m: enrichWorkMetrics(w, state.baselines) }))
    .filter(x => (x.w.likes ?? 0) >= 8 && (x.m.saveRatio >= 0.15 || x.m.commentRatio >= 0.12))
    .sort((a, b) => Math.max(b.m.saveRatio, b.m.commentRatio) - Math.max(a.m.saveRatio, a.m.commentRatio))
    .slice(0, 5);

  return { isWeekly, count: scope.length, resonance, breakouts, gems };
}

function splitParagraphsFromText(text) {
  const explicit = (text || "").split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
  if (explicit.length > 1) return explicit;
  return Array.from(sentences.segment(text || "")).reduce((paragraphs, { segment }) => {
    const previous = paragraphs.at(-1);
    if (!previous || previous.length >= 175 || (previous.length >= 90 && previous.length + segment.length > 225)) {
      paragraphs.push(segment);
    } else {
      paragraphs[paragraphs.length - 1] += segment;
    }
    return paragraphs;
  }, []).map(p => p.trim()).filter(Boolean);
}

function transcriptParagraphs(row, usePolished = false) {
  if (usePolished && row.polished_transcript) {
    return splitParagraphsFromText(row.polished_transcript);
  }
  const segments = row.segments || [];
  const segmentedText = segments.map(segment => segment.text).join("");
  const text = row.transcript || segmentedText;
  const pauses = new Set();
  if (text === segmentedText) {
    let offset = 0;
    for (let index = 0; index < segments.length - 1; index++) {
      offset += segments[index].text.length;
      if (segments[index + 1].start - segments[index].end >= 1.2) pauses.add(offset);
    }
  }
  return Array.from(sentences.segment(text)).reduce((paragraphs, { segment, index }) => {
    const previous = paragraphs.at(-1);
    if (!previous || /\n\s*\n$/.test(previous)
        || previous.length >= 175
        || (previous.length >= 90 && (pauses.has(index) || previous.length + segment.length > 225))) {
      paragraphs.push(segment);
    } else {
      paragraphs[paragraphs.length - 1] += segment;
    }
    return paragraphs;
  }, []).map(paragraph => paragraph.trim()).filter(Boolean);
}

function highlightMatch(text, query) {
  if (!query) return escape(text);
  const safe = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return escape(text).replace(new RegExp(safe, "gi"), m => `<mark>${m}</mark>`);
}

function transcriptArticle(row, source, noteKey, fallback) {
  const hasPolished = Boolean(row.polished_transcript);
  const usePolished = hasPolished && state.transcriptVersion !== "raw";
  const paragraphs = transcriptParagraphs(row, usePolished);
  if (!paragraphs.length) return `<p class="prose">${escape(fallback)}</p>`;
  const chars = paragraphs.join("").length;
  const tags = workHashtags(row.title).slice(0, 3);
  const note = getNote(noteKey);
  const quoteSet = new Set(note.quotes || []);

  const tagHtml = tags.length
    ? `<span class="tag-links">${tags.map(t => `<button type="button" class="inline-tag" data-jump-tag="${escape(t)}">${escape(t)}</button>`).join("")}</span>`
    : "";

  const versionBadge = hasPolished
    ? (usePolished ? `<span class="badge good">润色校对版</span>` : `<span class="badge">原始转写</span>`)
    : "";

  const noteBar = `<div class="reading-note">
    <span style="display:inline-flex;align-items:center;gap:7px;flex-wrap:wrap;">
      ${versionBadge}
      <span>共 ${paragraphs.length} 段 · ${number(chars)} 字 · 预计精读 ${Math.max(1, Math.ceil(chars / 400))} 分钟</span>
      ${tagHtml}
    </span>
    <span class="reading-note-actions">
      <button type="button" class="mini-btn" data-action="open-glossary" data-source="${source}" data-id="${escape(row.id)}">词典校对</button>
      <button type="button" class="mini-btn accent" data-action="ai-polish" data-source="${source}" data-id="${escape(row.id)}">${hasPolished ? "重新 AI 润色" : "AI 纠错润色"}</button>
    </span>
  </div>`;

  const fontClass = `${state.readingFont === "kai" ? " kai" : ""} size-${state.readingSize || "md"}`;
  const body = paragraphs.map((paragraph, idx) => {
    const starred = quoteSet.has(paragraph);
    return `<div class="para-block${starred ? " is-starred" : ""}">
      <button type="button" class="para-star" data-action="star-para" data-note-key="${escape(noteKey)}" data-para-idx="${idx}" data-polished="${usePolished ? "1" : "0"}">${starred ? "★ 已摘录" : "☆ 摘录金句"}</button>
      <p>${escape(paragraph)}</p>
    </div>`;
  }).join("");

  return `${noteBar}<div class="prose transcript-prose${fontClass}">${body}</div>`;
}

const paths = {
  bookmark: '<path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z"/>',
  video: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m10 8 6 4-6 4z"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v2"/>',
  file: '<path d="M14 2H5v20h14V7zM14 2v6h5M8 12h8M8 16h8"/>',
  sparkles: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M5 3v4M3 5h4M19 17v4M17 19h4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
document.querySelectorAll("[data-icon]").forEach(el => el.innerHTML = icon(el.dataset.icon));

const brandLogoSvg = `<svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="bm-bg" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0A84FF"/>
      <stop offset="100%" stop-color="#0062C4"/>
    </linearGradient>
  </defs>
  <rect width="32" height="32" rx="8" fill="url(#bm-bg)"/>
  <path d="M8.5 8.5C8.5 7.4 9.4 6.5 10.5 6.5H19.5C20.6 6.5 21.5 7.4 21.5 8.5V23.8C21.5 24.6 20.6 25.1 19.9 24.6L15 21.2L10.1 24.6C9.4 25.1 8.5 24.6 8.5 23.8V8.5Z" fill="#FFFFFF"/>
  <path d="M13.2 11.4L18.1 14.3L13.2 17.2V11.4Z" fill="#0071E3"/>
  <path d="M24.2 5.2L25.1 8.1L28 9L25.1 9.9L24.2 12.8L23.3 9.9L20.4 9L23.3 8.1L24.2 5.2Z" fill="#FF9F0A"/>
</svg>`;
$("#brand-mark").innerHTML = brandLogoSvg;
$("#link-icon").innerHTML = icon("link");

const initialLibrary = { range: "", creator: "", group: "", status: "", tag: "", q: "", sort: "" };
const state = {
  library: { ...initialLibrary },
  briefOpen: false,
  topicsFilter: "",
  assetsTab: "hooks",
  assetsType: "",
  assetsAngle: "",
  assetsQ: "",
  snippetQ: "",
  selected: new Set(),
  readerTab: "transcript",
  readingFont: localStore.readingFont || "sans",
  readingSize: localStore.readingSize || "md",
  transcriptVersion: "polished",
  aiStatus: { configured: false, provider: null, model: null },
  jobs: [],
  completed: new Set(),
  routeId: 0,
  polling: false,
  dismissedBefore: 0,
  taskConnectionLost: false,
  counts: { library: "", topics: "", assets: "", creators: "" },
  allPool: [],
  baselines: new Map(),
  corpusCache: []
};

const safeUrl = value => /^https?:\/\//i.test(value || "") ? escape(value) : "#";
const button = (text, action, data = "", style = "") => `<button type="button" class="button ${style}" data-action="${action}" ${data}>${text}</button>`;
const empty = (title, description, action = "") => `<div class="empty"><h2>${title}</h2><p>${description}</p>${action}</div>`;

function toast(message, error = false) {
  const node = document.createElement("div");
  node.className = `toast${error ? " error" : ""}`;
  node.textContent = message;
  $("#toasts").append(node);
  setTimeout(() => node.remove(), 4500);
}

async function api(path, method = "GET", body) {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Workbench-Client": "1" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "请求失败，请检查输入。");
  return data;
}

function countLocalQuotes() {
  let total = 0;
  for (const n of Object.values(localStore.notes)) {
    total += (n.quotes || []).length;
  }
  return total;
}

function updateNavCounts() {
  const set = (id, val) => { const el = $(id); if (el) el.textContent = val === "" || val == null ? "" : String(val); };
  set("#nav-count-library", state.counts.library);
  set("#nav-count-topics", state.counts.topics);
  set("#nav-count-assets", state.counts.assets || "");
  set("#nav-count-creators", state.counts.creators);
}

async function refreshNavCounts() {
  try {
    const [overview, topicsRows, corpusRows, aiInfo] = await Promise.all([
      api("dashboard"),
      api("topics"),
      api("corpus").catch(() => []),
      api("ai/status").catch(() => ({ configured: false, provider: null, model: null }))
    ]);
    state.aiStatus = aiInfo;
    const totalVideos = overview?.videos ?? overview?.works;
    if (totalVideos != null) state.counts.library = totalVideos;
    if (overview?.creators != null) state.counts.creators = overview.creators;
    if (Array.isArray(topicsRows)) state.counts.topics = topicsRows.length;
    if (Array.isArray(corpusRows)) {
      state.corpusCache = corpusRows;
      const hookCount = corpusRows.filter(c => c.analysis?.hook?.quote).length;
      const totalAssets = hookCount + countLocalQuotes();
      state.counts.assets = totalAssets || corpusRows.length || "";
    }
    updateNavCounts();
  } catch { /* ignore background count error */ }
}

function photo(src, avatar = false, name = "", durationMs = 0) {
  const dur = !avatar ? formatDuration(durationMs) : "";
  return `<span class="${avatar ? "avatar" : "cover"}">${avatar ? escape(name.slice(0, 1) || "人") : icon("video")}${src ? `<img src="${safeUrl(src)}" alt="" loading="lazy">` : ""}${dur ? `<span class="dur">${dur}</span>` : ""}</span>`;
}
document.addEventListener("error", event => { if (event.target.tagName === "IMG") event.target.remove(); }, true);

function workMeta(row, extra = "") {
  const published = row.published_at ? new Date(row.published_at * 1000) : null;
  const dateLabel = published
    ? `<time class="work-date" datetime="${published.toISOString()}">${publicationDate.format(published)}</time>`
    : `<span class="work-date">日期未知</span>`;
  return `<div class="work-meta"><span class="author" title="${escape(row.author || row.author_uid || "")}">${escape(row.author || row.author_uid || "博主未知")}</span><span>·</span>${dateLabel}${extra}</div>`;
}

const engagement = { likes: "点赞", comments: "评论", saves: "收藏" };

function listWorkStats(row) {
  const likes = row.likes ?? 0;
  const comments = row.comments ?? 0;
  const saves = row.saves ?? 0;
  const likeHtml = likes >= 1000 ? `<span class="hot-pill">${number(likes)}</span>` : number(row.likes);
  const likeCls = likes >= 1000 ? "hot" : likes === 0 ? "dim" : "";
  const commCls = comments >= 100 ? "hot" : comments === 0 ? "dim" : "";
  const saveCls = saves >= 200 ? "hot" : saves === 0 ? "dim" : "";
  return `<dl class="work-stats">
    <div data-metric="likes"><dt>点赞</dt><dd class="${likeCls}">${likeHtml}</dd></div>
    <div data-metric="comments"><dt>评论</dt><dd class="${commCls}">${number(row.comments)}</dd></div>
    <div data-metric="saves"><dt>收藏</dt><dd class="${saveCls}">${number(row.saves)}</dd></div>
  </dl>`;
}

function detailMetricStrip(row) {
  const items = [
    ["likes", "点赞", row.likes, (row.likes ?? 0) >= 1000],
    ["comments", "评论", row.comments, (row.comments ?? 0) >= 100],
    ["saves", "收藏", row.saves, (row.saves ?? 0) >= 200]
  ];
  if (row.shares != null) items.push(["shares", "转发", row.shares, (row.shares ?? 0) >= 500]);
  return `<dl class="metric-strip">${items.map(([key, label, val, hot]) =>
    `<div class="${hot ? "hot" : ""}" data-metric="${key}"><dt>${label}</dt><dd>${number(val)}</dd></div>`).join("")}</dl>`;
}

function signalBar(row) {
  const { baseline, breakout, saveRatio, commentRatio } = enrichWorkMetrics(row, state.baselines);
  const pills = [];
  if (breakout >= 2.5) {
    pills.push(`<span class="signal-pill hot" title="高于该博主常规中位数 (${number(baseline)} 赞) ${breakout.toFixed(1)} 倍">黑马指数 <strong>${breakout.toFixed(1)}×</strong></span>`);
  }
  if ((row.likes ?? 0) >= 5) {
    const saveHot = saveRatio >= 0.15;
    pills.push(`<span class="signal-pill ${saveHot ? "good" : ""}">藏赞比 <strong>${pct(saveRatio)}</strong>${saveHot ? " · 高干货" : ""}</span>`);
    const commHot = commentRatio >= 0.1;
    pills.push(`<span class="signal-pill ${commHot ? "hot" : ""}">评赞比 <strong>${pct(commentRatio)}</strong>${commHot ? " · 强讨论" : ""}</span>`);
  }
  return pills.length ? `<div class="signal-pills">${pills.join("")}</div>` : "";
}

function commentsPanel(row, noteKey) {
  const comments = row.top_comments;
  const insights = row.comment_insights;
  const actionBar = `<div class="section-head" style="margin-bottom:14px;">
    <div>
      <h3 style="font-size:15px;">热门评论${comments?.length ? ` · ${comments.length} 条` : ""}</h3>
      <small>${comments?.length ? `${row.comments_order === "likes" ? "按高赞排序" : "按推荐顺序"} · ${date(row.comments_checked_at)}采集` : "支持单条直接补抓高赞评论，并用 AI 提炼观众高频痛点"}</small>
    </div>
    <div class="actions">
      ${button(comments?.length ? "更新热评" : "抓取热评", "fetch-comments", `data-id="${escape(row.id)}"`, "compact")}
      ${button(insights?.questions?.length ? "重新提炼痛点" : "AI 提炼高频提问", "comment-insights", `data-id="${escape(row.id)}" ${comments?.length ? "" : "disabled"}`, "compact primary")}
    </div>
  </div>`;

  const insightsHtml = insights?.questions?.length ? `<section class="insights-card">
    <div class="section-head">
      <h3>评论区高频提问与选题切入点</h3>
      <span class="badge good">${insights.questions.length} 个痛点</span>
    </div>
    ${insights.summary ? `<p class="insights-summary">${escape(insights.summary)}</p>` : ""}
    <div class="insight-q-list">
      ${insights.questions.map((item, idx) => `<div class="insight-q-item">
        <div class="insight-q-top">
          <span class="insight-q-title">${escape(item.question)}</span>
          <div class="actions">
            <span class="badge ${item.heat === "高" ? "breakout" : ""}">热度：${escape(item.heat || "中")}</span>
            <button type="button" class="mini-btn accent" data-action="save-insight-idea" data-note-key="${escape(noteKey)}" data-idx="${idx}">+ 存入灵感</button>
          </div>
        </div>
        <div class="insight-q-meta">评论代表原话：「${escape(item.evidence)}」</div>
        <div class="insight-q-angle">下期选题切入：${escape(item.angle)}</div>
      </div>`).join("")}
    </div>
  </section>` : "";

  const errHtml = row.comments_error ? `<p class="form-error" style="margin-bottom:10px;">评论读取失败${comments ? "，显示上次结果" : ""}：${escape(row.comments_error)}</p>` : "";
  const listHtml = comments?.length
    ? `<ol class="comments-list">${comments.map(comment =>
        `<li><div class="comment-meta"><strong>${escape(comment.author || "抖音用户")}</strong><span>赞 ${number(comment.likes)}</span></div><p>${escape(comment.text || "图片评论")}</p></li>`).join("")}</ol>`
    : `<div class="empty-stage"><p style="margin:0;">暂无已抓取的评论。点击上方 <strong>「抓取热评」</strong> 即可单独拉取这条作品的前 20 条高赞评论，随后一键提炼观众最常追问的选题痛点。</p></div>`;

  return `${actionBar}${errHtml}${insightsHtml}${listHtml}`;
}

function readerLink(row) {
  return row.topic_source ? `#topics/${row.topic_source}/${encodeURIComponent(row.id)}` : `#library/${encodeURIComponent(row.id)}`;
}

function noteKeyFor(row, source) {
  return `${source === "quick" ? "quick" : "work"}:${row.id}`;
}

function favoriteButton(row, source) {
  return button(row.saved ? "★ 已收藏选题" : "☆ 收藏选题", "favorite",
    `data-source="${source}" data-id="${escape(row.id)}" aria-pressed="${Boolean(row.saved)}"`,
    row.saved ? "compact saved-btn" : "compact");
}

function discussButton(row, source, saved = false) {
  return button("在 Gemini 中讨论", "discuss-gemini",
    `data-source="${source}" data-id="${escape(row.id)}" data-saved="${saved}"`, "compact subtle");
}

function isTranscribable(row) {
  return row.kind === "video" && ["todo", "error"].includes(row.status);
}

function workStatus(row) {
  if (row.status === "done") return ["已转录", "good"];
  if (row.kind === "image") return ["图文", ""];
  if (row.status === "error") return ["转录失败", "bad"];
  if (row.status === "running") return ["转录中", "pending"];
  return ["待转录", ""];
}

function work(row, selectable, activeHref, showNotePreview = false) {
  const title = workTitle(row.title);
  const original = safeUrl(row.url);
  const href = readerLink(row);
  const [status, tone] = workStatus(row);
  const metrics = enrichWorkMetrics(row, state.baselines);
  const nKey = noteKeyFor(row, row.topic_source || "work");
  const note = localStore.notes[nKey];
  const statusLabel = note?.status ? IDEA_STATUSES.find(s => s[0] === note.status)?.[1] : "";

  const choice = selectable ? `<span class="work-select">${isTranscribable(row)
    ? `<input type="checkbox" data-select="${escape(row.id)}" aria-label="选择 ${escape(title)}" ${state.selected.has(row.id) ? "checked" : ""}>` : ""}</span>` : "";

  let badges = `<span class="badge ${tone}">${status}</span>`;
  if (metrics.breakout >= 2.5) badges += `<span class="badge breakout">${metrics.breakout.toFixed(1)}×</span>`;
  if (row.saved) badges += `<span class="badge saved">★</span>`;
  if (showNotePreview && note?.status && note.status !== "idea") {
    badges += `<span class="badge good">${statusLabel}</span>`;
  }

  const noteSnippet = showNotePreview && note?.text?.trim()
    ? `<div class="note-preview">灵感：${escape(note.text.trim())}</div>`
    : "";

  return `<article class="work${href === activeHref ? " is-current" : ""}" data-row-href="${href}">
    ${choice}
    <div class="work-main">
      ${original !== "#" ? `<a class="work-cover-link" href="${original}" target="_blank" rel="noopener noreferrer" aria-label="打开原视频：${escape(title)}">${photo(row.cover, false, "", row.duration)}</a>` : photo(row.cover, false, "", row.duration)}
      <div class="work-info">
        <a class="work-title" data-preview-link href="${href}" ${href === activeHref ? 'aria-current="page"' : ""}>${escape(title)}</a>
        ${workMeta(row, badges)}
        ${noteSnippet}
      </div>
    </div>
    ${listWorkStats(row)}
  </article>`;
}

function dialog(content) {
  const modal = $("#dialog");
  $("#dialog-body").innerHTML = content;
  if (!modal.open) modal.showModal();
  modal.querySelector("h2")?.setAttribute("id", "dialog-title");
}

function addDialog(value = "") {
  dialog(`<form id="creator-form" class="dialog-form"><div class="section-head"><h2>添加对标博主</h2>${button("关闭", "close", "", "quiet compact")}</div>
    <label class="form-label">抖音主页、作品链接或分享文案<input class="field" name="link" value="${escape(value)}" placeholder="粘贴链接或分享文案" required autofocus></label>
    <div class="actions">${button("取消", "close")}<button type="submit" class="button primary">添加博主</button></div></form>`);
  $("#creator-form input").focus();
}

function glossaryDialog(source, id) {
  const aiLabel = state.aiStatus?.provider === "deepseek" ? "DeepSeek" : "Gemini";
  dialog(`<form id="glossary-form" class="dialog-form" data-source="${escape(source)}" data-id="${escape(id)}">
    <div class="section-head"><h2>行业词典与逐字稿校对</h2>${button("关闭", "close", "", "quiet compact")}</div>
    <label class="form-label">
      行业专有名词（供 ${aiLabel} AI 润色时准确识别，逗号或换行分隔）
      <textarea class="prompt-preview" style="min-height:66px;" name="terms">${escape(localStore.glossaryTerms)}</textarea>
    </label>
    <label class="form-label">
      一键替换规则（每行一条：识别错词=正确写法，离线瞬时纠错）
      <textarea class="prompt-preview" style="min-height:130px;" name="rules">${escape(localStore.glossaryRules)}</textarea>
    </label>
    <div class="actions">
      ${button("仅保存词典", "save-glossary-only", "", "compact")}
      ${button("按词典立即纠错", "apply-glossary-now", `data-source="${escape(source)}" data-id="${escape(id)}"`, "compact subtle")}
      <button type="submit" class="button compact primary">保存并用 ${aiLabel} 润色</button>
    </div>
  </form>`);
}

function buildGeminiBreakdownPrompt(row, source) {
  const hasPolished = Boolean(row.polished_transcript);
  const transcriptText = hasPolished
    ? transcriptParagraphs(row, true).join("\n\n")
    : transcriptParagraphs(row, false).join("\n\n");
  return [
    "请你作为资深短视频口播编导，帮我深度拆解下面这条行业对标视频的文案结构：",
    `【作品标题】《${workTitle(row.title)}》\n【博主】${row.author || "未知"}\n【数据】点赞 ${number(row.likes)} / 评论 ${number(row.comments)} / 收藏 ${number(row.saves)}`,
    `【逐字稿】\n${transcriptText}`,
    "请按以下结构输出：\n1. **开篇钩子评分（1-10分）**：摘出开头原句，拆解它的核心承诺、情绪抓手与编导手法；\n2. **逐段/逐句结构拆解**：用表格列出每部分原话、作用（吸引注意/解释说明/证据证明/反转对比/行动引导）和可直接迁移到我选题里的「可复用句式模板」；\n3. **同题超越建议**：指出原视频的薄弱点，给我 2 个更犀利的二创切入角度。"
  ].join("\n\n");
}

function buildGeminiPrompt(row, source, extraQuote = "") {
  const nKey = noteKeyFor(row, source);
  const note = getNote(nKey);
  const hasPolished = Boolean(row.polished_transcript);
  const transcriptText = hasPolished
    ? transcriptParagraphs(row, true).join("\n\n")
    : transcriptParagraphs(row, false).join("\n\n");
  const metrics = enrichWorkMetrics(row, state.baselines);
  const statsLine = row.likes != null
    ? `点赞 ${number(row.likes)} / 评论 ${number(row.comments)} / 收藏 ${number(row.saves)}${row.shares != null ? ` / 转发 ${number(row.shares)}` : ""}${metrics.breakout >= 2.5 ? `（黑马 ${metrics.breakout.toFixed(1)}×）` : ""}`
    : "";

  const parts = [
    "你现在是我的短视频选题编导搭档。我想基于这条行业对标短视频，和你一起拆解它的切入角度、寻找差异化二创灵感，并打磨适合我口播的新选题/初稿。",
    `【对标作品】《${workTitle(row.title)}》\n博主：${row.author || "未知"}${statsLine ? `\n数据：${statsLine}` : ""}${row.url ? `\n原链接：${row.url}` : ""}`
  ];
  if (extraQuote) parts.push(`【我重点想讨论的片段/钩子】\n${extraQuote}`);
  if (note.angles?.length) parts.push(`【我标记的可借鉴角度】${note.angles.join("、")}`);
  if (note.text?.trim()) parts.push(`【我初步的想法/二创方向】\n${note.text.trim()}`);
  if (note.quotes?.length) parts.push(`【我摘录的金句/钩子】\n${note.quotes.map((q, i) => `${i + 1}. ${q}`).join("\n")}`);
  if (row.comment_insights?.questions?.length) {
    parts.push(`【评论区观众高频提问】\n${row.comment_insights.questions.map((q, i) => `${i + 1}. ${q.question}（切入参考：${q.angle}）`).join("\n")}`);
  }
  if (transcriptText) parts.push(`【逐字稿${hasPolished ? "（已校对润色）" : "（原始转写）"}】\n${transcriptText}`);
  parts.push("请先用 3 点简短点评这条视频为什么有效（或哪里还可以做得更犀利），再给我 3 个更有差异化的新选题角度和对应的前 3 秒开篇钩子，方便我们继续往下聊。");
  return parts.join("\n\n");
}

async function openGeminiDiscussDialog(promptText) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(promptText);
    copied = true;
  } catch { /* fallback to manual copy button */ }

  dialog(`<div class="dialog-form">
    <div class="section-head">
      <h2>在 Gemini 中讨论</h2>
      ${button("关闭", "close", "", "quiet compact")}
    </div>
    <p style="font-size:13px;color:var(--ink-2);line-height:1.6;">
      ${copied ? "✅ <strong>已自动复制</strong>作品数据、灵感备注与逐字稿到剪贴板！点击下方「打开 Gemini」，进去直接 <code>Cmd+V</code> 粘贴发送即可。" : "请点击下方复制按钮，再到 Gemini 中粘贴发送。"}
    </p>
    <label class="form-label">
      Gemini / 专属 Gem 链接（可换成你自定义的口播编导 Gem 地址，会自动记住）
      <input class="field" id="gemini-url-input" type="url" value="${escape(localStore.geminiUrl)}" placeholder="https://gemini.google.com/app">
    </label>
    <label class="form-label">
      讨论提示词预览（可直接微调后复制）
      <textarea class="prompt-preview" id="gemini-prompt-box">${escape(promptText)}</textarea>
    </label>
    <div class="actions">
      ${button("重新复制提示词", "recopy-gemini-prompt", "", "compact")}
      <button type="button" class="button primary" data-action="launch-gemini">打开 Gemini ↗</button>
    </div>
  </div>`);
}

function workFilters(people, filters, counts = {}) {
  const groups = allCreatorGroups();
  const groupOpts = groups.length
    ? `<optgroup label="博主分组">${groups.map(g => `<option value="group:${escape(g)}" ${filters.group === g ? "selected" : ""}>分组：${escape(g)}</option>`).join("")}</optgroup>`
    : "";
  const creatorOpts = `<optgroup label="全部博主">${people.map(p => `<option value="${escape(p.id)}" ${String(p.id) === String(filters.creator) ? "selected" : ""}>${escape(p.name || p.uid)}</option>`).join("")}</optgroup>`;
  const selectedVal = filters.group ? `group:${filters.group}` : String(filters.creator || "");
  const doneLabel = counts.done != null ? `已转录 (${counts.done})` : "已转录";
  const sortOptions = [
    ["", "最新发布"],
    ["breakout", "按黑马倍数"],
    ["likes", "按点赞排序"],
    ["comments", "按评论排序"],
    ["saves", "按收藏排序"],
    ["saveRatio", "按藏赞比"],
    ["commentRatio", "按评赞比"]
  ];

  return `<form id="work-filters" class="filters-form">
    <div class="seg" role="group" aria-label="发布时间">
      <button type="button" data-filter-key="range" data-filter-val="recent" aria-pressed="${filters.range === "recent"}">近 7 天</button>
      <button type="button" data-filter-key="range" data-filter-val="all" aria-pressed="${filters.range !== "recent"}">全部时间</button>
    </div>
    <div class="seg" role="group" aria-label="转录状态">
      <button type="button" data-filter-key="status" data-filter-val="" aria-pressed="${filters.status === ""}">全部</button>
      <button type="button" data-filter-key="status" data-filter-val="todo" aria-pressed="${filters.status === "todo"}">待转录</button>
      <button type="button" data-filter-key="status" data-filter-val="done" aria-pressed="${filters.status === "done"}">${doneLabel}</button>
    </div>
    <select class="field" name="creatorScope" aria-label="筛选博主或分组">
      <option value="" ${selectedVal === "" ? "selected" : ""}>全部博主 (${people.length})</option>
      ${groupOpts}${creatorOpts}
    </select>
    <select class="field mobile-sort-select" name="mobileSort" aria-label="排序方式">
      ${sortOptions.map(([k, l]) => `<option value="${k}" ${filters.sort === k ? "selected" : ""}>${l}</option>`).join("")}
    </select>
    <div class="search-box">
      <span class="input-icon">${icon("search")}</span>
      <input type="search" name="query" value="${escape(filters.q)}" placeholder="搜索标题或逐字稿…" aria-label="搜索作品">
      <button type="submit">搜索</button>
    </div>
  </form>`;
}

function weeklyBriefCard(brief) {
  if (!state.briefOpen || !brief.count) return "";
  return `<section class="weekly-brief" aria-label="本周行业异动简报">
    <div class="brief-head">
      <h2>
        <span>✦ ${brief.isWeekly ? "本周行业异动简报" : "行业样本异动简报"}</span>
        <span class="badge good">${brief.isWeekly ? `近 7 天 ${brief.count} 条新作` : `共 ${brief.count} 条作品`}</span>
        ${brief.resonance.length ? `<span class="badge breakout">${brief.resonance.length} 个同行共振话题</span>` : ""}
      </h2>
      <button type="button" class="mini-btn" data-action="toggle-brief">收起简报</button>
    </div>
    <div class="brief-grid">
      <div class="brief-col">
        <h3><span>同行共振话题</span><small class="muted">≥2 位博主同拍</small></h3>
        <div class="brief-list">
          ${brief.resonance.length ? brief.resonance.map(r => `<button type="button" class="brief-row" data-filter-tag="${escape(r.tag)}">
            <span class="brief-row-title">${escape(r.tag)}</span>
            <span class="brief-row-meta">${r.creators} 位博主 · ${r.works} 条</span>
          </button>`).join("") : '<span class="muted" style="font-size:12px;">暂无多位博主重合话题</span>'}
        </div>
      </div>
      <div class="brief-col">
        <h3><span>${brief.isWeekly ? "本周黑马 Top 5" : "黑马 Top 5"}</span><small class="muted">相对博主均值倍数</small></h3>
        <div class="brief-list">
          ${brief.breakouts.map(({ w, m }) => `<a class="brief-row" href="#library/${encodeURIComponent(w.id)}">
            <span class="brief-row-title">${escape(workTitle(w.title))}</span>
            <span class="brief-row-meta">${m.breakout >= 2.5 ? `<strong style="color:var(--amber)">${m.breakout.toFixed(1)}×</strong> · ` : ""}赞 ${number(w.likes)}</span>
          </a>`).join("")}
        </div>
      </div>
      <div class="brief-col">
        <h3><span>高干货 / 强讨论</span><small class="muted">高藏赞比或评赞比</small></h3>
        <div class="brief-list">
          ${brief.gems.length ? brief.gems.map(({ w, m }) => `<a class="brief-row" href="#library/${encodeURIComponent(w.id)}">
            <span class="brief-row-title">${escape(workTitle(w.title))}</span>
            <span class="brief-row-meta">${m.saveRatio >= m.commentRatio ? `藏赞 ${pct(m.saveRatio)}` : `评赞 ${pct(m.commentRatio)}`}</span>
          </a>`).join("") : '<span class="muted" style="font-size:12px;">暂无达到阈值的高干货/强讨论样本</span>'}
        </div>
      </div>
    </div>
  </section>`;
}

function workList(rows, activeHref, { selectable = false, sort = "", allSelected = false, hasEligible = false, showNotePreview = false } = {}) {
  let groups = [["", rows]];
  if (selectable && !sort) {
    const byDay = new Map();
    const now = Date.now();
    const format = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric" });
    const today = format.format(now);
    const yesterday = format.format(now - 86400000);
    for (const row of rows) {
      const time = row.published_at * 1000;
      const day = time ? format.format(time) : "";
      const label = day === today ? "今天" : day === yesterday ? "昨天" : time >= now - 7 * 86400000 ? "近 7 天内" : "更早";
      if (!byDay.has(label)) byDay.set(label, []);
      byDay.get(label).push(row);
    }
    if (byDay.size > 1) groups = [...byDay];
  }

  const metrics = Object.entries(engagement).map(([key, label]) => selectable
    ? `<button type="button" class="column-sort" data-sort-order="${key}" aria-label="按${label}排序" aria-pressed="${sort === key}">${label}${sort === key ? "↓" : ""}</button>`
    : `<span>${label}</span>`).join("");

  const selectAllHtml = selectable
    ? `<span class="work-select">${hasEligible ? `<input type="checkbox" id="select-all" aria-label="全选可转录" title="全选可转录" ${allSelected ? "checked" : ""}>` : ""}</span>`
    : "";

  const headSorts = selectable
    ? `<span class="col-head-sorts">
        <button type="button" class="column-sort" data-sort-order="" aria-pressed="${sort === ""}">最新${sort === "" ? "↓" : ""}</button>
        <button type="button" class="column-sort" data-sort-order="breakout" aria-pressed="${sort === "breakout"}" title="按高于该博主常规点赞中位数的倍数排序">黑马${sort === "breakout" ? "↓" : ""}</button>
        <button type="button" class="column-sort" data-sort-order="saveRatio" aria-pressed="${sort === "saveRatio"}" title="按收藏/点赞比例排序，挖掘高干货选题">藏赞${sort === "saveRatio" ? "↓" : ""}</button>
      </span>`
    : "";

  return `<div class="work-board${selectable ? " selectable" : ""}" data-sort="${sort}">
    <div class="work-columns"${selectable ? "" : ' aria-hidden="true"'}>
      ${selectAllHtml}
      <div class="col-head-main"><span>作品</span>${headSorts}</div>
      <span class="engagement-labels">${metrics}</span>
    </div>
    <div class="list-scroll">
      ${groups.map(([label, items]) => label
        ? `<details class="group" data-group="${label}" open><summary>${label}<small>${items.length} 条</small></summary>${items.map(row => work(row, selectable, activeHref, showNotePreview)).join("")}</details>`
        : items.map(row => work(row, selectable, activeHref, showNotePreview)).join("")).join("")}
    </div>
  </div>`;
}

async function fetchAllWorks(params) {
  const rows = await api(`works?${params}`);
  let page = rows;
  while (page.length === 500) {
    params.set("offset", rows.length);
    page = await api(`works?${params}`);
    rows.push(...page);
  }
  return rows;
}

async function browseWorks(filters) {
  const params = new URLSearchParams({ limit: 500, recent: filters.range === "recent" });
  if (filters.creator) params.set("creator", filters.creator);
  if (filters.status) params.set("status", filters.status);
  if (filters.q) params.set("q", filters.q);
  let rows = await fetchAllWorks(params);

  // Always keep full pool for reliable baselines, weekly brief, and cross-creator topic matching
  if (!state.allPool.length || (!filters.creator && !filters.status && !filters.q && !filters.group && !filters.tag && filters.range !== "recent")) {
    const full = (filters.range !== "recent" && !filters.creator && !filters.status && !filters.q)
      ? rows
      : await fetchAllWorks(new URLSearchParams({ limit: 500, recent: false }));
    state.allPool = full;
    state.baselines = computeCreatorBaselines(full);
  }

  if (filters.group) {
    rows = rows.filter(r => getCreatorGroups(r.creator_id).includes(filters.group));
  }
  if (filters.tag) {
    rows = rows.filter(r => workHashtags(r.title).includes(filters.tag));
  }

  if (Object.hasOwn(engagement, filters.sort)) {
    rows.sort((a, b) => (b[filters.sort] ?? -1) - (a[filters.sort] ?? -1));
  } else if (filters.sort === "breakout") {
    rows.sort((a, b) => enrichWorkMetrics(b, state.baselines).breakout - enrichWorkMetrics(a, state.baselines).breakout);
  } else if (filters.sort === "saveRatio") {
    rows.sort((a, b) => enrichWorkMetrics(b, state.baselines).saveRatio - enrichWorkMetrics(a, state.baselines).saveRatio);
  } else if (filters.sort === "commentRatio") {
    rows.sort((a, b) => enrichWorkMetrics(b, state.baselines).commentRatio - enrichWorkMetrics(a, state.baselines).commentRatio);
  }
  return rows;
}

function masterDetail(list, preview, back, open, narrowList = false, hasBatch = false) {
  return `<div class="master-detail${narrowList ? " narrow-list" : ""}"${open ? " data-open" : ""}>
    <section class="master-list${hasBatch ? " has-batch" : ""}" aria-label="列表">${list}</section>
    <section class="master-preview" aria-label="预览">
      <div class="master-back"><a class="button compact" href="${back}">← 返回列表</a></div>
      ${preview}
    </section>
  </div>`;
}

async function loadWorkPreview(path) {
  try { return { row: await api(path) }; }
  catch (error) { return { error: escape(error.message) }; }
}

function setPreview(row, key) {
  state.previewRow = row;
  if (state.previewKey !== key) {
    state.readerTab = "transcript";
    state.transcriptVersion = row?.polished_transcript ? "polished" : "raw";
  }
  state.previewKey = key;
}

function batchFloatHtml(selectedCount) {
  return `<div class="batch-float" id="batch-float"${selectedCount ? "" : " hidden"}>
    <span id="selection-count" aria-live="polite">已勾选 ${selectedCount} 条</span>
    <div class="actions">
      ${button("取消", "clear-selection", "", "compact quiet")}
      ${button("批量转录", "batch", selectedCount ? "" : "disabled", "compact primary")}
    </div>
  </div>`;
}

async function library(id, request) {
  const filters = { ...state.library };
  const [people, overview] = await Promise.all([api("creators"), api("dashboard")]);
  const totalVideos = overview?.videos ?? overview?.works;
  if (totalVideos != null) state.counts.library = totalVideos;
  if (people) state.counts.creators = people.length;
  updateNavCounts();

  filters.range ||= overview?.week ? "recent" : "all";
  state.library.range = filters.range;
  const rows = await browseWorks(filters);
  const previewId = id || rows[0]?.id;
  const { row, error } = previewId ? await loadWorkPreview(`works/${encodeURIComponent(previewId)}`) : {};
  if (request !== state.routeId) return "";
  setPreview(row, row && `work/${row.id}`);
  state.visible = rows;

  const eligible = rows.filter(isTranscribable);
  state.selected = new Set(eligible.filter(item => state.selected.has(item.id)).map(item => item.id));
  const selected = state.selected.size;
  const allSelected = eligible.length > 0 && selected === eligible.length;

  const management = `<details class="menu"><summary class="button compact">管理</summary><div class="menu-items">
    <a href="/api/export">导出 Markdown</a>
    ${button("备份灵感与词典", "export-notes")}
    ${button("清理较早作品", "prune", "", "danger")}
  </div></details>`;

  const collectBtn = people.length
    ? button(`${icon("refresh")}采集新作品`, "collect", people.some(person => person.enabled) ? "" : "disabled", "compact primary")
    : button(`${icon("plus")}添加博主`, "add-creator", "", "compact primary");

  const hasSubFilter = Boolean(filters.status || filters.creator || filters.group || filters.tag || filters.q);
  const countLabel = hasSubFilter
    ? `筛选结果 ${rows.length} 条`
    : (overview && !overview.week && filters.range === "all" && rows.length
      ? `近 7 天暂无新作品 · 全部 ${rows.length} 条`
      : `${rows.length} 条作品`);

  const strip = `<section class="page-strip" aria-label="筛选与采集">
    ${workFilters(people, filters, { done: overview?.transcribed })}
    <div class="page-strip-right">
      <span class="count-note">${countLabel}</span>
      ${management}
      ${collectBtn}
    </div>
  </section>`;

  const brief = computeWeeklyBrief(state.allPool);
  const hotTags = topHashtags(state.allPool, 12);
  const topicWall = `<section class="topic-wall" aria-label="本周简报与行业热门话题">
    <button type="button" class="brief-toggle-chip" data-action="toggle-brief" aria-expanded="${state.briefOpen}">
      ✦ ${brief.isWeekly ? `本周简报 (${brief.count})` : "行业简报"}${state.briefOpen ? " ▴" : " ▾"}
    </button>
    <span class="topic-wall-label">热门话题</span>
    ${filters.tag ? `<button type="button" class="topic-chip" data-filter-tag="" aria-pressed="false">× 清除「${escape(filters.tag)}」</button>` : ""}
    ${hotTags.map(([tag, count]) => `<button type="button" class="topic-chip" data-filter-tag="${escape(tag)}" aria-pressed="${filters.tag === tag}">${escape(tag)}<small>${count}</small></button>`).join("")}
  </section>`;

  const list = rows.length
    ? workList(rows, row && readerLink(row), { selectable: true, sort: filters.sort, allSelected, hasEligible: eligible.length > 0 }) + batchFloatHtml(selected)
    : `<div class="list-scroll">${empty("没有匹配的作品", "试试清空搜索或热门话题筛选，或放宽博主与转录状态。", button("重置筛选", "reset-library", "", "primary"))}</div>`;

  const outsideFilter = row && id && !rows.some(item => String(item.id) === id);
  const preview = row
    ? (outsideFilter ? '<p class="preview-notice">这条作品不在当前筛选结果中。</p>' : "") + workPreview(row, "work")
    : `<div class="detail-body"><div class="reading-inner">${empty(error ? "无法打开作品" : "作品预览", error || "在左侧选中一条作品，在这里查看详情与逐字稿。")}</div></div>`;

  return strip + topicWall + weeklyBriefCard(brief) + masterDetail(list, preview, "#library", id, false, selected > 0);
}

/* ==================== Feature B2 & B3: Assets Hub (#assets) ==================== */
async function assetsPage(request) {
  const corpus = await api("corpus");
  if (request !== state.routeId) return "";
  state.corpusCache = corpus;

  // Build unified hooks & quotes list
  const cards = [];
  for (const item of corpus) {
    const nKey = noteKeyFor(item, item.source);
    const note = localStore.notes[nKey] || { angles: [], quotes: [] };
    if (item.analysis?.hook?.quote) {
      const h = item.analysis.hook;
      cards.push({
        kind: "hook",
        id: `hook:${item.source}:${item.id}`,
        quote: h.quote,
        score: h.score,
        promise: h.promise,
        technique: h.technique,
        angles: note.angles || [],
        item
      });
    }
    for (const q of (note.quotes || [])) {
      cards.push({
        kind: "quote",
        id: `quote:${item.source}:${item.id}:${q.slice(0, 12)}`,
        quote: q,
        angles: note.angles || [],
        item
      });
    }
  }
  state.counts.assets = cards.length || corpus.length || "";
  updateNavCounts();

  const strip = `<section class="page-strip">
    <div class="page-strip-title">
      <h1>素材库</h1>
      <span class="sub">${corpus.length} 篇已转录逐字稿 · ${cards.length} 条钩子与金句</span>
    </div>
    <div class="seg" role="group" aria-label="素材视图">
      <button type="button" data-assets-tab="hooks" aria-pressed="${state.assetsTab === "hooks"}">钩子与金句库 (${cards.length})</button>
      <button type="button" data-assets-tab="search" aria-pressed="${state.assetsTab === "search"}">逐字稿片段检索（同观点对比）</button>
    </div>
    <div class="page-strip-right">
      <a class="button compact" href="#library">回到作品库</a>
    </div>
  </section>`;

  if (state.assetsTab === "hooks") {
    const filtered = cards.filter(c => {
      if (state.assetsType && c.kind !== state.assetsType) return false;
      if (state.assetsAngle && !(c.angles || []).includes(state.assetsAngle)) return false;
      if (state.assetsQ) {
        const hay = `${c.quote} ${c.item.title} ${c.item.author || ""} ${c.technique || ""} ${c.promise || ""}`.toLowerCase();
        if (!hay.includes(state.assetsQ.toLowerCase())) return false;
      }
      return true;
    });

    const toolbar = `<div class="assets-toolbar">
      <div class="seg" role="group" aria-label="类型筛选">
        <button type="button" data-assets-type="" aria-pressed="${state.assetsType === ""}">全部 (${cards.length})</button>
        <button type="button" data-assets-type="hook" aria-pressed="${state.assetsType === "hook"}">AI 开篇钩子</button>
        <button type="button" data-assets-type="quote" aria-pressed="${state.assetsType === "quote"}">摘录金句</button>
      </div>
      <select class="field" id="assets-angle-select" aria-label="角度筛选">
        <option value="">全部选题角度</option>
        ${ANGLE_PRESETS.map(a => `<option value="${escape(a)}" ${state.assetsAngle === a ? "selected" : ""}>${escape(a)}</option>`).join("")}
      </select>
      <div class="search-box" style="margin-left:auto;">
        <span class="input-icon">${icon("search")}</span>
        <input id="assets-q-input" type="search" value="${escape(state.assetsQ)}" placeholder="搜索钩子、金句或博主…">
      </div>
    </div>`;

    const body = filtered.length ? `<div class="hooks-grid">
      ${filtered.map(c => {
        const href = c.item.source === "quick" ? `#quick/${encodeURIComponent(c.item.id)}` : `#library/${encodeURIComponent(c.item.id)}`;
        return `<article class="hook-asset-card${c.kind === "quote" ? " is-quote" : ""}">
          <div class="section-head">
            <span class="badge ${c.kind === "hook" ? "good" : "saved"}">${c.kind === "hook" ? `AI 开篇钩子 · ${c.score}/10` : "★ 摘录金句"}</span>
            <div class="actions">
              ${(c.angles || []).slice(0, 2).map(a => `<span class="badge">${escape(a)}</span>`).join("")}
            </div>
          </div>
          <div class="hook-asset-quote">${escape(c.quote)}</div>
          ${c.kind === "hook" ? `<div class="hook-asset-detail"><strong>核心承诺：</strong>${escape(c.promise)}<br><strong>编导手法：</strong>${escape(c.technique)}</div>` : ""}
          <div class="hook-asset-foot">
            <span class="hook-asset-source" title="${escape(workTitle(c.item.title))}">${escape(c.item.author || "未知")} · ${escape(workTitle(c.item.title))}</span>
            <div class="actions">
              <button type="button" class="mini-btn" data-copy-text="${escape(c.quote)}">复制</button>
              <button type="button" class="mini-btn accent" data-action="discuss-asset-gemini" data-source="${c.item.source}" data-id="${escape(c.item.id)}" data-quote="${escape(c.quote)}">Gemini</button>
              <a class="mini-btn" href="${href}">原文</a>
            </div>
          </div>
        </article>`;
      }).join("")}
    </div>` : empty(
      cards.length ? "没有匹配的钩子或金句" : "素材库还没有沉淀钩子或金句",
      cards.length ? "试试放宽类型、角度或搜索关键词。" : "在逐字稿中将鼠标移到任意段落点击「☆ 摘录金句」，或在作品里点击「AI 拆解」提炼开篇钩子，它们都会自动汇聚到这里。",
      '<a class="button primary" href="#library">去作品库挑选</a>'
    );

    return strip + `<section class="assets-shell">${toolbar}<div class="assets-scroll">${body}</div></section>`;
  }

  // Tab 2: Snippet-level cross-work verbatim search
  const q = state.snippetQ.trim();
  const quickWords = parsedGlossaryTerms().slice(0, 8);
  const matches = [];
  if (q) {
    const lower = q.toLowerCase();
    for (const item of corpus) {
      const usePolished = Boolean(item.polished_transcript);
      const paras = transcriptParagraphs(item, usePolished);
      const hitParas = paras.map((p, idx) => ({ p, idx })).filter(({ p }) => p.toLowerCase().includes(lower));
      if (hitParas.length) matches.push({ item, hitParas, usePolished });
    }
  }

  const toolbar = `<div class="assets-toolbar">
    <form id="snippet-search-form" class="filters-form" style="flex:1;">
      <div class="search-box" style="width:min(420px, 100%);flex:1 1 280px;">
        <span class="input-icon">${icon("search")}</span>
        <input name="sq" type="search" value="${escape(q)}" placeholder="输入关键词对比各博主原话（如：A-Level、失败案例、学费、AI）…">
        <button type="submit">检索原话</button>
      </div>
      <div class="topic-wall" style="flex:1;">
        <span class="topic-wall-label">热词</span>
        ${quickWords.map(w => `<button type="button" class="topic-chip" data-snippet-word="${escape(w)}" aria-pressed="${q === w}">${escape(w)}</button>`).join("")}
      </div>
    </form>
  </div>`;

  let bodyHtml = "";
  if (q) {
    bodyHtml = matches.length ? `<div class="snippet-list">
      <div class="muted" style="font-size:12.5px;">共在 <strong>${matches.length}</strong> 篇逐字稿中找到 <strong>${matches.reduce((s, m) => s + m.hitParas.length, 0)}</strong> 处原话片段</div>
      ${matches.map(({ item, hitParas }) => {
        const href = item.source === "quick" ? `#quick/${encodeURIComponent(item.id)}` : `#library/${encodeURIComponent(item.id)}`;
        const nKey = noteKeyFor(item, item.source);
        const quoteSet = new Set(getNote(nKey).quotes || []);
        return `<article class="snippet-card">
          <div class="snippet-head">
            <div>
              <a href="${href}">${escape(workTitle(item.title))}</a>
              <div class="muted" style="font-size:12px;margin-top:2px;">${escape(item.author || "未知")} · ${date(item.published_at)} · 赞 ${number(item.likes)} / 藏 ${number(item.saves)}</div>
            </div>
            <div class="actions">
              <a class="mini-btn" href="${href}">打开原文</a>
            </div>
          </div>
          ${hitParas.map(({ p }) => `<div class="snippet-para">
            <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
              <div>${highlightMatch(p, q)}</div>
              <button type="button" class="mini-btn ${quoteSet.has(p) ? "accent" : ""}" style="flex:none;" data-action="star-raw-quote" data-note-key="${escape(nKey)}" data-quote="${escape(p)}">${quoteSet.has(p) ? "★ 已摘录" : "☆ 摘录"}</button>
            </div>
          </div>`).join("")}
        </article>`;
      }).join("")}
    </div>` : empty(`未找到包含「${escape(q)}」的逐字稿片段`, "换一个同义词试试，或先去作品库转录更多同行作品。");
  } else {
    bodyHtml = corpus.length ? `<div class="snippet-list">
      <div class="muted" style="font-size:12.5px;">当前共沉淀 <strong>${corpus.length}</strong> 篇可检索逐字稿——在上方输入任意关键词，即可横向对比不同博主对同一问题的原话观点：</div>
      ${corpus.map(item => {
        const href = item.source === "quick" ? `#quick/${encodeURIComponent(item.id)}` : `#library/${encodeURIComponent(item.id)}`;
        const previewText = (item.polished_transcript || item.transcript || "").slice(0, 140);
        return `<article class="snippet-card">
          <div class="snippet-head">
            <div>
              <a href="${href}">${escape(workTitle(item.title))}</a>
              <div class="muted" style="font-size:12px;margin-top:2px;">${escape(item.author || "未知")} · ${date(item.published_at)} · ${item.polished_transcript ? "已润色" : "原稿"} · 赞 ${number(item.likes)}</div>
            </div>
            <a class="mini-btn" href="${href}">阅读全文</a>
          </div>
          <div class="snippet-para" style="color:var(--ink-2);font-size:13.5px;">${escape(previewText)}…</div>
        </article>`;
      }).join("")}
    </div>` : empty("还没有已转录的逐字稿", "去作品库勾选作品转录后，即可在这里按关键词横向检索多位博主的原话。", '<a class="button primary" href="#library">去作品库</a>');
  }

  return strip + `<section class="assets-shell">${toolbar}<div class="assets-scroll">${bodyHtml}</div></section>`;
}

function recordList(title, count, records) {
  return `<div class="record-list"><div class="list-heading"><h2>${title}</h2><small>${count}</small></div><div class="list-scroll">${records}</div></div>`;
}

function recordLink(href, active, title, meta, cover = "") {
  return `<a class="record-link" data-preview-link href="${href}" ${active ? 'aria-current="page"' : ""}>
    ${cover}<div><strong>${escape(title)}</strong><small>${meta}</small></div>
  </a>`;
}

async function creators(id) {
  const people = await api("creators");
  state.counts.creators = people.length;
  updateNavCounts();
  const active = people.filter(person => person.enabled).length;

  const strip = `<section class="page-strip">
    <div class="page-strip-title">
      <h1>对标博主</h1>
      <span class="sub">${active} 位追踪中，${people.length - active} 位已暂停</span>
    </div>
    <div class="page-strip-right">
      ${button(`${icon("refresh")}采集追踪中的博主`, "collect", active ? "" : "disabled", "compact")}
      ${button(`${icon("plus")}添加博主`, "add-creator", "", "compact primary")}
    </div>
  </section>`;

  if (!people.length) return strip + `<div class="empty-boot">${empty("还没有对标博主", "从你想持续关注的一位创作者开始。", button("添加博主", "add-creator", "", "primary"))}</div>`;
  const person = people.find(item => String(item.id) === id) || people[0];
  const creatorWorks = await api(`works?limit=100&recent=false&creator=${encodeURIComponent(person.id)}`).catch(() => []);
  const topWorks = [...creatorWorks].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0)).slice(0, 5);
  const title = person.name || "昵称待采集";

  const list = recordList("对标博主列表", `${people.length} 位`, people.map(item => {
    const groups = getCreatorGroups(item.id);
    return recordLink(
      `#creators/${item.id}`, item.id === person.id, item.name || item.uid,
      `<span class="badge ${item.enabled ? "good" : ""}">${item.enabled ? "追踪中" : "已暂停"}</span><span>${number(item.works)} 条</span>${groups.map(g => `<span class="badge">${escape(g)}</span>`).join("")}`,
      photo(item.avatar, true, item.name || item.uid)
    );
  }).join(""));

  const shortUid = person.uid && person.uid.length > 22 ? `${person.uid.slice(0, 14)}…${person.uid.slice(-6)}` : person.uid;
  const assignedGroups = new Set(getCreatorGroups(person.id));
  const groupChoices = [...new Set([...GROUP_PRESETS, ...allCreatorGroups()])];

  const preview = `<article class="creator-preview">
    <header class="reading-header">
      ${person.avatar ? `<div class="reading-amb" style="background-image:url('${safeUrl(person.avatar)}')" aria-hidden="true"></div>` : ""}
      <div class="reading-inner">
        <div class="preview-top-row">
          <div class="creator-cell">
            ${photo(person.avatar, true, person.name || person.uid)}
            <div style="min-width:0;flex:1;">
              <h2 class="reading-title" data-preview-title tabindex="-1">${escape(title)}</h2>
              <div class="creator-sub-row">
                <span class="status ${person.enabled ? "good" : ""}">${person.enabled ? "追踪中" : "已暂停"}</span>
                <span>${person.checked_at ? "上次采集 " + date(person.checked_at) : "尚未采集"}</span>
                <button type="button" class="copy-id" data-copy="${escape(person.uid)}" title="点击复制完整博主 ID">ID: ${escape(shortUid)}</button>
              </div>
            </div>
          </div>
          <div class="preview-actions-top">
            <a class="button compact primary" href="#library" data-browse-creator="${person.id}">查看全部作品</a>
            ${person.enabled ? button(`${icon("refresh")}采集`, "collect", `data-id="${person.id}"`, "compact") : ""}
            ${button(person.enabled ? "暂停" : "恢复", "toggle", `data-id="${person.id}" data-enabled="${person.enabled ? 0 : 1}"`, "compact")}
            ${button("移除", "remove", `data-id="${person.id}"`, "compact quiet danger")}
          </div>
        </div>
      </div>
    </header>
    <div class="detail-body">
      <div class="reading-inner">
        <dl class="creator-stats">${[["已入库作品", person.works], ["近 7 天发布", person.recent], ["已转录逐字稿", person.transcribed]]
          .map(([label, count]) => `<div><dt>${label}</dt><dd>${number(count)}</dd></div>`).join("")}</dl>

        <section class="creator-section">
          <h3>赛道 / 账号分组（作品库可按分组筛选）</h3>
          <div class="angle-chips">
            ${groupChoices.map(g => `<button type="button" class="angle-chip" data-action="toggle-creator-group" data-id="${person.id}" data-group-name="${escape(g)}" aria-pressed="${assignedGroups.has(g)}">${escape(g)}</button>`).join("")}
            <button type="button" class="angle-chip" data-action="add-creator-group" data-id="${person.id}">+ 自定义分组</button>
          </div>
        </section>

        ${topWorks.length ? `<section class="creator-section">
          <div class="related-strip" style="margin-top:0;">
            <h3><span>该博主高赞代表作（Top ${topWorks.length}）</span><small class="muted">点击直达作品详情</small></h3>
            <div class="related-list">
              ${topWorks.map(w => `<a class="related-item" href="#library/${encodeURIComponent(w.id)}">
                <div class="related-item-main">
                  <div class="related-item-title">${escape(workTitle(w.title))}</div>
                  <div class="related-item-meta">${date(w.published_at)} · ${w.status === "done" ? "已转录" : "待转录"}</div>
                </div>
                <div class="related-item-nums"><span>赞 ${number(w.likes)}</span><span>评 ${number(w.comments)}</span><span>藏 ${number(w.saves)}</span></div>
              </a>`).join("")}
            </div>
          </div>
        </section>` : ""}
      </div>
    </div>
  </article>`;
  return strip + masterDetail(list, preview, "#creators", id, true);
}

async function topics(source, id, request) {
  const rows = await api("topics");
  state.counts.topics = rows.length;
  updateNavCounts();

  const filteredRows = state.topicsFilter
    ? rows.filter(r => getNote(noteKeyFor(r, r.topic_source)).status === state.topicsFilter)
    : rows;

  const first = filteredRows[0] || rows[0];
  const selection = id ? [source, id] : first && [first.topic_source, first.id];
  const { row, error } = selection ? await loadWorkPreview(`topics/${encodeURIComponent(selection[0])}/${encodeURIComponent(selection[1])}`) : {};
  if (request !== state.routeId) return "";
  setPreview(row, row && `saved/${selection.join("/")}`);

  const strip = `<section class="page-strip">
    <div class="page-strip-title">
      <h1>选题收藏</h1>
      <span class="sub">${rows.length} 条已收藏</span>
    </div>
    <div class="seg" role="group" aria-label="选题状态筛选">
      <button type="button" data-topics-filter="" aria-pressed="${state.topicsFilter === ""}">全部 (${rows.length})</button>
      ${IDEA_STATUSES.map(([k, l]) => `<button type="button" data-topics-filter="${k}" aria-pressed="${state.topicsFilter === k}">${l}</button>`).join("")}
    </div>
    <div class="page-strip-right">
      <a class="button compact" href="#library">回到作品库</a>
    </div>
  </section>`;

  if (!rows.length && !id) {
    return strip + `<div class="empty-boot">${empty("还没有收藏选题", "在作品库打开逐字稿后点击「收藏选题」，就能汇总到这里持续研读并记录二创角度。", '<a class="button primary" href="#library">去作品库挑选</a>')}</div>`;
  }
  const markedRows = filteredRows.map(item => ({ ...item, saved: true }));
  const list = markedRows.length
    ? workList(markedRows, row && readerLink({ ...row, topic_source: selection[0] }), { showNotePreview: true })
    : `<div class="list-scroll">${empty("该状态下暂无收藏", "在右侧「我的灵感」中切换选题状态，或切回「全部」。", button("查看全部收藏", "reset-topics-filter", "", "primary"))}</div>`;
  const preview = row
    ? workPreview({ ...row, saved: true }, selection[0], true)
    : `<div class="detail-body"><div class="reading-inner">${empty("无法打开收藏", error || "选择一条收藏查看逐字稿。")}</div></div>`;
  return strip + masterDetail(list, preview, "#topics", id);
}

function quickStatus(status) {
  return { running: ["转录中", "pending"], done: ["已转录", "good"], error: ["转录失败", "bad"] }[status] || ["等待执行", "pending"];
}

async function quick(id, request) {
  const rows = await api("quick");
  const selected = id ? rows.find(row => String(row.id) === id) : rows[0];
  if (request !== state.routeId) return "";
  setPreview(selected, selected && `quick/${selected.id}`);

  const strip = `<section class="page-strip">
    <div class="page-strip-title">
      <h1>链接转录</h1>
      <span class="sub">${rows.length} 条单条转录记录 · 可直接在顶栏粘贴任意抖音链接发起转录</span>
    </div>
    <div class="page-strip-right">
      <a class="button compact" href="#library">回到作品库</a>
    </div>
  </section>`;

  const list = recordList("转录记录", `${rows.length} 条`, rows.length ? rows.map(row => {
    const [status, tone] = quickStatus(row.status);
    return recordLink(`#quick/${row.id}`, row.id === selected?.id, row.title ? workTitle(row.title) : row.link,
      `<span class="badge ${tone}">${status}</span><span>${date(row.created_at)}</span>${row.author ? `<span>· ${escape(row.author)}</span>` : ""}`);
  }).join("") : empty("还没有转录记录", "在顶部输入框粘贴链接并点击「转录」，即可在这里回看逐字稿。"));

  const preview = selected
    ? workPreview(selected, "quick")
    : `<div class="detail-body"><div class="reading-inner">${empty(id ? "没有找到这条记录" : "逐字稿预览", "选择一条转录记录后，在这里阅读和复制逐字稿。")}</div></div>`;
  return strip + masterDetail(list, preview, "#quick", id, true);
}

function analysisContent(row, source = "work") {
  const analysis = row.analysis;
  if (!analysis) {
    const chars = (row.transcript || "").length;
    const providerName = state.aiStatus?.provider === "gemini"
      ? `Gemini API（${state.aiStatus.model}）`
      : state.aiStatus?.provider === "deepseek"
        ? `DeepSeek API（${state.aiStatus.model}）`
        : "Gemini / DeepSeek API";
    const apiHint = state.aiStatus?.configured
      ? `当前已配置 ${providerName}，支持一键在工作台内自动生成结构化拆解并存入素材库；也可以免 API 直接发给 Gemini 客户端拆解。`
      : "免配置 API Key 可直接点「去 Gemini 拆解」复制到客户端；如需在工作台内一键自动生成并入库，可在 data/config.json 填写 gemini_api_key（或 deepseek_api_key）。";
    return `<div class="ai-cta-card">
      <h3>拆解这条口播（${number(chars)} 字）</h3>
      <p>${escape(apiHint)}</p>
      <div class="actions">
        ${button("去 Gemini 拆解（免 Key）", "breakdown-gemini", `data-source="${source}" data-id="${escape(row.id)}"`, "primary")}
        ${button(state.aiStatus?.configured ? `用 ${state.aiStatus.provider === "gemini" ? "Gemini" : "DeepSeek"} 自动拆解` : "工作台自动拆解（需 API Key）", "analyze", `data-id="${escape(row.id)}"`, state.aiStatus?.configured ? "subtle" : "")}
      </div>
    </div>`;
  }
  const hook = analysis.hook;
  return `<div class="analysis">
    <section class="hook-card">
      <div class="section-head"><h3>开篇钩子</h3><span class="badge good">穿透力 ${escape(hook.score)} / 10</span></div>
      <blockquote>${escape(hook.quote)}</blockquote>
      <dl class="hook-grid">${[["核心承诺", hook.promise], ["文本证据", hook.evidence], ["编导手法", hook.technique]]
        .map(([label, text]) => `<div><dt>${label}</dt><dd>${escape(text)}</dd></div>`).join("")}</dl>
    </section>
    <section class="breakdown-card">
      <div class="analysis-toolbar"><h3>逐句拆解</h3><small>${analysis.sentences.length} 句</small></div>
      <div class="table-scroll"><table class="breakdown">
        <thead><tr><th scope="col">序号</th><th scope="col">逐字稿原句</th><th scope="col">句子作用</th><th scope="col">可复用写法</th></tr></thead>
        <tbody>${analysis.sentences.map((sentence, index) => `<tr><td>${index + 1}</td><td>${escape(sentence.text)}</td><td>${escape(sentence.role)}</td><td class="reuse">${escape(sentence.reusable)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>
  </div>`;
}

function ideaPanel(row, source, noteKey) {
  const note = getNote(noteKey);
  const quotes = note.quotes || [];
  return `<div class="idea-card">
    <div>
      <span class="idea-row-label">选题进度</span>
      <div class="seg" role="group" aria-label="选题状态">
        ${IDEA_STATUSES.map(([val, label]) => `<button type="button" data-action="set-idea-status" data-note-key="${escape(noteKey)}" data-val="${val}" aria-pressed="${note.status === val}">${label}</button>`).join("")}
      </div>
    </div>
    <div>
      <span class="idea-row-label">可借鉴的选题角度</span>
      <div class="angle-chips">
        ${ANGLE_PRESETS.map(angle => `<button type="button" class="angle-chip" data-action="toggle-idea-angle" data-note-key="${escape(noteKey)}" data-val="${escape(angle)}" aria-pressed="${note.angles.includes(angle)}">${escape(angle)}</button>`).join("")}
      </div>
    </div>
    <div>
      <label class="idea-row-label" for="idea-textarea">我的二创思路 / 改写切入点（自动保存在本地）</label>
      <textarea id="idea-textarea" class="idea-textarea" data-note-input="${escape(noteKey)}" placeholder="例如：把这条的「选 A-Level 容错率高」改成上海家长视角，开头直接给一个真实案例对比…">${escape(note.text)}</textarea>
    </div>
    ${quotes.length ? `<div>
      <span class="idea-row-label">已摘录的同行金句 / 钩子（${quotes.length} 条 · 已同步至素材库）</span>
      <div class="starred-quotes">
        ${quotes.map((q, idx) => `<div class="starred-quote-item"><span>${escape(q)}</span><button type="button" class="button compact quiet" data-action="remove-quote" data-note-key="${escape(noteKey)}" data-idx="${idx}">移除</button></div>`).join("")}
      </div>
    </div>` : ""}
    <div class="actions">
      ${button("带着思路在 Gemini 中讨论", "discuss-gemini", `data-source="${source}" data-id="${escape(row.id)}"`, "compact primary")}
      ${button("仅复制思路与原稿", "copy-brief", `data-note-key="${escape(noteKey)}"`, "compact")}
    </div>
  </div>`;
}

function relatedSection(row) {
  const related = relatedWorksFor(row, state.allPool, 4);
  if (!related.length) return "";
  return `<section class="related-strip">
    <h3><span>同主题作品参考</span><small class="muted">按相同话题标签匹配</small></h3>
    <div class="related-list">
      ${related.map(({ item, shared }) => `<a class="related-item" href="#library/${encodeURIComponent(item.id)}">
        <div class="related-item-main">
          <div class="related-item-title">${escape(workTitle(item.title))}</div>
          <div class="related-item-meta">${escape(item.author || "")} · ${date(item.published_at)} · ${escape(shared.slice(0, 2).join(" "))}</div>
        </div>
        <div class="related-item-nums"><span>赞 ${number(item.likes)}</span><span>评 ${number(item.comments)}</span><span>藏 ${number(item.saves)}</span></div>
      </a>`).join("")}
    </div>
  </section>`;
}

function workPreview(row, source, saved = false) {
  const [status, tone] = source === "quick" ? quickStatus(row.status) : workStatus(row);
  const original = safeUrl(row.url);
  const title = source === "quick" ? (row.title ? workTitle(row.title) : "单条链接转录") : workTitle(row.title);
  const showAnalysis = source === "work";
  const showComments = source === "work";
  const canCopy = Boolean(row.transcript);
  const dur = formatDuration(row.duration);
  const tags = workHashtags(row.title);
  const nKey = noteKeyFor(row, source);
  const hasNote = hasCustomNote(nKey);
  const hasPolished = Boolean(row.polished_transcript);

  let tab = state.readerTab;
  if (!canCopy && tab !== "idea" && tab !== "comments") tab = "transcript";
  if (tab === "analysis" && !showAnalysis) tab = "transcript";
  if (tab === "comments" && !showComments) tab = "transcript";

  const tabs = [
    ...(canCopy ? [["transcript", "逐字稿"]] : []),
    ...(canCopy && showAnalysis ? [["analysis", "AI 拆解"]] : []),
    ["idea", `我的灵感${hasNote ? '<span class="tab-dot" aria-hidden="true"></span>' : ""}`],
    ...(showComments ? [["comments", row.top_comments?.length ? `热门评论 · ${row.top_comments.length}` : "热门评论"]] : [])
  ];

  const originalLink = original !== "#" ? `<a class="button compact" href="${original}" target="_blank" rel="noopener noreferrer">原视频</a>` : "";
  const published = row.published_at ? new Date(row.published_at * 1000) : null;
  const metaParts = [
    `<span class="status ${tone}">${status}</span>`,
    row.author ? `<strong>${escape(row.author)}</strong>` : "",
    published ? `<span>${publicationDate.format(published)}</span>` : "",
    dur ? `<span>时长 ${dur}</span>` : "",
    canCopy ? `<span>${number(row.transcript.length)} 字</span>` : "",
    source === "quick" && !row.transcript ? `<span>提交于 ${date(row.created_at)}</span>` : ""
  ].filter(Boolean);

  const hasMetrics = source === "work" || row.likes != null || row.comments != null || row.saves != null;
  const primaryRightAction = canCopy
    ? favoriteButton(row, source) + discussButton(row, source, saved)
    : (source === "work" && isTranscribable(row)
        ? button(row.status === "error" ? "重试转录" : "转录这条作品", "transcribe", `data-id="${escape(row.id)}"`, "compact primary")
        : "");
  const signalsHtml = hasMetrics ? signalBar(row) : "";

  const header = `<header class="reading-header">
    ${row.cover ? `<div class="reading-amb" style="background-image:url('${safeUrl(row.cover)}')" aria-hidden="true"></div>` : ""}
    <div class="reading-inner">
      <div class="preview-top-row">
        <div class="preview-heading">
          ${row.cover ? photo(row.cover) : ""}
          <div>
            <h2 class="reading-title" data-preview-title tabindex="-1">${escape(title)}</h2>
            <div class="detail-meta-row">${metaParts.join("")}</div>
          </div>
        </div>
        <div class="preview-actions-top">${originalLink}${primaryRightAction}</div>
      </div>
      ${hasMetrics ? `<div class="reading-tools">${detailMetricStrip(row)}${signalsHtml}</div>` : ""}
    </div>
  </header>`;

  if (!canCopy) {
    const progressBtn = button("查看任务记录", "task-details", "", "compact");
    const subTabs = `<div class="reader-tabs"><div class="reading-inner reader-tabs-inner">
      <div class="reader-tab-list">
        <button type="button" class="tab" data-reader-tab="transcript" aria-pressed="${tab === "transcript"}">作品概览</button>
        <button type="button" class="tab" data-reader-tab="idea" aria-pressed="${tab === "idea"}">我的灵感${hasNote ? '<span class="tab-dot"></span>' : ""}</button>
        ${showComments ? `<button type="button" class="tab" data-reader-tab="comments" aria-pressed="${tab === "comments"}">${row.top_comments?.length ? `热门评论 · ${row.top_comments.length}` : "热门评论"}</button>` : ""}
      </div>
    </div></div>`;

    let bodyHtml = "";
    if (tab === "idea") {
      bodyHtml = ideaPanel(row, source, nKey);
    } else if (tab === "comments") {
      bodyHtml = commentsPanel(row, nKey);
    } else if (row.status === "running") {
      bodyHtml = `<div class="empty-stage"><h3>正在转录这条作品</h3><p>语音识别完成后，逐字稿会自动出现在这里，届时可继续研读、润色、拆解或收藏选题。</p><div class="actions">${progressBtn}</div></div>`;
    } else if (row.status === "error") {
      bodyHtml = `<div class="empty-stage"><h3>转录出现失败</h3><p class="form-error">${escape(row.error || "请重新尝试或检查抖音登录状态。")}</p><div class="actions">${isTranscribable(row) ? button("重试转录", "transcribe", `data-id="${escape(row.id)}"`, "primary") : ""}${progressBtn}</div></div>`;
    } else if (row.kind === "image") {
      bodyHtml = `<div class="empty-stage"><h3>这是一条图文作品</h3><p>图文内容不含口播音频，可直接打开原作查看图片与文案。</p>${tags.length ? `<div class="tag-row">${tags.map(t => `<button type="button" class="hash-tag" data-jump-tag="${escape(t)}">${escape(t)}</button>`).join("")}</div>` : ""}${originalLink ? `<div class="actions">${originalLink}</div>` : ""}</div>`;
    } else if (source === "work" && isTranscribable(row)) {
      const checked = state.selected.has(row.id);
      bodyHtml = `<div class="empty-stage">
        <h3>这条作品尚未转录</h3>
        <p>对比左侧互动与黑马倍数后，确认值得参考即可一键转录。完成后可直接在当前区域精读逐字稿、词典润色、摘录金句、发起 AI 拆解或在 Gemini 中讨论。</p>
        ${tags.length ? `<div class="tag-row">${tags.map(t => `<button type="button" class="hash-tag" data-jump-tag="${escape(t)}" title="点击查看同话题作品">${escape(t)}</button>`).join("")}</div>` : ""}
        <div class="actions">
          ${button("立即转录这条作品", "transcribe", `data-id="${escape(row.id)}"`, "primary")}
          ${button(checked ? "已加入批量勾选" : "加入批量勾选", "toggle-pick", `data-id="${escape(row.id)}"`, checked ? "subtle" : "")}
        </div>
        <div class="hint-box">
          <div><strong>热门评论</strong>${row.top_comments?.length ? `已采集 ${row.top_comments.length} 条高赞评论，可切到「热门评论」提炼痛点。` : "可在上方「热门评论」页签一键单独补抓高赞评论。"}</div>
          <div><strong>视频时长</strong>${dur ? `时长 ${dur}，本地转录约需数十秒。` : "提交后后台自动排队转录。"}</div>
        </div>
      </div>${relatedSection(row)}`;
    } else {
      bodyHtml = `<div class="empty-stage"><h3>暂无逐字稿</h3><p>转录完成后，结果会自动显示在这里。</p><div class="actions">${progressBtn}</div></div>`;
    }
    return `<article class="reading-pane">${header}${subTabs}<div class="detail-body"><div class="reading-inner">${bodyHtml}</div></div></article>`;
  }

  const versionToggle = tab === "transcript" && hasPolished
    ? `<div class="font-toggle" role="group" aria-label="逐字稿版本">
        <button type="button" data-transcript-version="polished" aria-pressed="${state.transcriptVersion !== "raw"}">润色版</button>
        <button type="button" data-transcript-version="raw" aria-pressed="${state.transcriptVersion === "raw"}">原稿</button>
      </div>`
    : "";

  const fontToggle = tab === "transcript"
    ? `<div class="font-toggle" role="group" aria-label="阅读字体">
        <button type="button" data-reading-font="sans" aria-pressed="${state.readingFont !== "kai"}">黑体</button>
        <button type="button" data-reading-font="kai" aria-pressed="${state.readingFont === "kai"}">楷韵</button>
      </div>
      <div class="font-toggle" role="group" aria-label="阅读字号">
        <button type="button" data-reading-size="sm" aria-pressed="${state.readingSize === "sm"}">小</button>
        <button type="button" data-reading-size="md" aria-pressed="${state.readingSize === "md"}">中</button>
        <button type="button" data-reading-size="lg" aria-pressed="${state.readingSize === "lg"}">大</button>
      </div>`
    : "";

  const bodyContent = tab === "transcript"
    ? transcriptArticle(row, source, nKey, "尚未完成转录") + relatedSection(row)
    : tab === "analysis"
      ? analysisContent(row, source)
      : tab === "idea"
        ? ideaPanel(row, source, nKey)
        : commentsPanel(row, nKey);

  return `<article class="reading-pane">${header}
    <div class="reader-tabs">
      <div class="reading-inner reader-tabs-inner">
        <div class="reader-tab-list">${tabs.map(([key, label]) =>
          `<button type="button" class="tab" data-reader-tab="${key}" aria-pressed="${tab === key}">${label}</button>`).join("")}</div>
        <div class="actions">${versionToggle}${fontToggle}${tab === "transcript" ? button("复制全文", "copy-transcript", "", "compact") : ""}</div>
      </div>
    </div>
    <div class="detail-body"><div class="reading-inner">${bodyContent}</div></div>
  </article>`;
}

const accountsMod = createAccountsModule({
  api,
  submitJob,
  toast,
  escape,
  openDialog: html => {
    $("#dialog-body").innerHTML = html;
    $("#dialog").showModal();
  },
  closeDialog: () => {
    if ($("#dialog")?.open) $("#dialog").close();
  },
  rerender: opts => render(opts),
});

function route() {
  let [page = "library", id, topicId] = (location.hash.slice(1) || "library").split("/");
  if (page === "dashboard" || page === "reader" || page === "topic") {
    page = { dashboard: "library", reader: "library", topic: "topics" }[page];
    history.replaceState(null, "", "#" + [page, id, topicId].filter(Boolean).join("/"));
  }
  if (!["library", "topics", "assets", "creators", "quick", "tasks", ...ACCOUNTS_PAGES].includes(page)) page = "library";
  return { page, id: id && decodeURIComponent(id), topicId: topicId && decodeURIComponent(topicId) };
}

function syncSpaceChrome(page) {
  const isAccounts = ACCOUNTS_PAGES.includes(page);
  const space = isAccounts ? "accounts" : "topics";
  document.querySelectorAll("#space-switch [data-space]").forEach(el => {
    const active = el.dataset.space === space;
    el.classList.toggle("active", active);
    el.setAttribute("aria-selected", String(active));
  });
  const navTopics = $("#nav-topics");
  const navAccounts = $("#nav-accounts");
  const rightTopics = $("#right-topics");
  const rightAccounts = $("#right-accounts");
  if (navTopics) navTopics.hidden = isAccounts;
  if (navAccounts) navAccounts.hidden = !isAccounts;
  if (rightTopics) rightTopics.hidden = isAccounts;
  if (rightAccounts) rightAccounts.hidden = !isAccounts;
  const brandLink = $("#brand-link");
  if (brandLink) brandLink.setAttribute("href", isAccounts ? "#accounts-overview" : "#library");
}

async function render({ keepList = true, resetPreview = false } = {}) {
  const request = ++state.routeId;
  const view = $("#page");
  try {
    const { page, id, topicId } = route();
    syncSpaceChrome(page);
    const samePage = state.page === page;
    const list = samePage && keepList ? $(".list-scroll") : null;
    const scroll = list?.scrollTop || 0;
    const closed = list ? [...list.querySelectorAll("[data-group]:not([open])")].map(group => group.dataset.group) : [];
    const previewScroll = samePage && !resetPreview ? $(".detail-body")?.scrollTop || 0 : 0;

    document.querySelectorAll("[data-nav]").forEach(el => {
      if (el.dataset.nav === page) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    });

    const html = await (page === "accounts-overview" ? accountsMod.renderOverview()
      : page === "accounts-works" ? accountsMod.renderWorks(id, topicId)
      : page === "topics" ? topics(id, topicId, request)
      : page === "assets" ? assetsPage(request)
      : page === "quick" ? quick(id, request)
      : page === "creators" ? creators(id)
      : page === "tasks" ? tasksPage(id)
      : library(id, request));
    if (request !== state.routeId) return;

    const draftSelector = samePage && keepList && page === "library" ? "#work-filters input[name='query']" : "";
    const draft = draftSelector ? $(draftSelector) : null;
    const draftValue = draft?.value;
    const draftFocused = draft && document.activeElement === draft;

    state.page = page;
    view.innerHTML = html;

    const currentDraft = draftSelector ? $(draftSelector) : null;
    if (currentDraft && draftValue !== undefined) {
      currentDraft.value = draftValue;
      if (draftFocused) currentDraft.focus({ preventScroll: true });
    }
    for (const group of view.querySelectorAll("[data-group]")) {
      if (closed.includes(group.dataset.group)) group.open = false;
    }
    const currentList = $(".list-scroll");
    if (currentList) {
      currentList.scrollTop = scroll;
      const link = id && resetPreview && currentList.querySelector('[aria-current="page"]');
      if (link && !matchMedia("(max-width: 880px)").matches) {
        const position = link.getBoundingClientRect();
        const area = currentList.getBoundingClientRect();
        if (position.top < area.top || position.bottom > area.bottom) {
          currentList.scrollTop += (position.top + position.bottom - area.top - area.bottom) / 2;
        }
      }
    }
    if ($(".detail-body")) $(".detail-body").scrollTop = previewScroll;
    syncBatchUI();
    renderTaskProgress();
  } catch (error) {
    if (request === state.routeId) view.innerHTML = `<div class="empty-boot">${empty("加载失败", escape(error.message), button("重试", "refresh", "", "primary"))}</div>`;
  }
}

function syncBatchUI() {
  const count = state.selected.size;
  const floatBar = $("#batch-float");
  if (floatBar) floatBar.hidden = count === 0;
  $(".master-list")?.classList.toggle("has-batch", count > 0);
  const countEl = $("#selection-count");
  if (countEl) countEl.textContent = `已勾选 ${count} 条`;
  const batchBtn = $('[data-action="batch"]');
  if (batchBtn) batchBtn.disabled = count === 0;
  const all = $("#select-all");
  if (all) {
    const eligibleCount = (state.visible || []).filter(isTranscribable).length;
    all.checked = eligibleCount > 0 && count === eligibleCount;
    all.indeterminate = !all.checked && count > 0;
  }
}

async function submitJob(path, body) {
  const result = await api(path, "POST", body);
  if (result.job_id) {
    state.jobs.unshift({ id: result.job_id, label: "任务已提交", status: "queued", logs: [] });
    renderTaskProgress();
  } else {
    toast("已完成");
  }
  await pollJobs();
  return result;
}

function renderTaskProgress() {
  const active = state.jobs.filter(job => ["running", "queued"].includes(job.status));
  const finished = state.jobs.filter(job => ["done", "error"].includes(job.status))
    .sort((a, b) => (b.finished_at || 0) - (a.finished_at || 0));
  const recent = finished.find(job => (job.finished_at || 0) > state.dismissedBefore);
  const job = active.find(job => job.status === "running") || active.at(-1) || recent;

  const dot = $("#job-dot");
  if (dot) {
    dot.className = "status-dot" + (active.length ? " running" : finished[0]?.status === "error" ? " warn" : finished[0]?.status === "done" ? " good" : "");
  }

  const panel = $("#task-progress");
  const visible = Boolean(job) && state.page !== "tasks";
  panel.hidden = !visible;
  document.body.classList.toggle("has-task-progress", visible);
  if (!visible) return;
  const terminal = ["done", "error"].includes(job.status);
  const failed = job.status === "error";
  const total = job.progress?.total;
  const done = job.progress?.done || 0;
  const measured = total > 0;
  const percent = measured ? Math.min(100, Math.round(done / total * 100)) : terminal ? 100 : 0;
  const status = { queued: "等待执行", running: "正在进行", done: "已完成", error: "出现失败" }[job.status];
  const detail = state.taskConnectionLost && !terminal
    ? "进度连接暂时中断，正在重新连接…"
    : job.error || (terminal ? job.logs?.at(-1) || "任务处理完成" : job.stage || "等待前面的任务完成");
  const progress = terminal || measured
    ? `<progress max="100" value="${percent}" aria-label="${escape(job.label)}进度"></progress>`
    : `<progress aria-label="${escape(job.label)}正在处理"></progress>`;
  const pending = active.filter(item => item.status === "queued").length;
  panel.className = `task-progress ${failed ? "failed" : terminal ? "finished" : "running"}`;
  panel.innerHTML = `<div class="task-progress-heading">
    <div class="task-progress-title"><span class="task-indicator" aria-hidden="true">${failed ? "!" : terminal ? "✓" : ""}</span><strong>${escape(job.label)}</strong></div>
    <span class="task-status" role="status">${status}</span>
    ${terminal ? '<button type="button" class="task-dismiss" data-action="dismiss-progress" aria-label="关闭任务进度">×</button>' : ""}
    </div>
    <p class="task-stage" title="${escape(detail)}">${escape(detail)}</p>
    ${progress}
    <div class="task-progress-footer"><span>${measured ? `已处理 ${done} / ${total} · ${percent}%` : terminal ? "处理结束" : job.status === "queued" ? "排队中" : "处理中…"}${pending ? ` · ${pending} 个任务排队` : ""}</span>
    <button type="button" data-action="task-details" data-id="${escape(job.id)}">查看详情</button></div>
    ${active.length && recent ? `<div class="task-recent ${recent.status === "error" ? "error" : ""}">${recent.status === "error" ? "出现失败" : "已完成"} · ${escape(recent.label)}</div>` : ""}`;
}

function jobStatus(status) {
  return { queued: ["排队中", "pending"], running: ["处理中", "pending"], done: ["已完成", "good"], error: ["失败", "bad"] }[status] || ["等待执行", "pending"];
}

function jobsContent(id) {
  const selected = state.jobs.find(job => job.id === id) || state.jobs[0];
  if (!selected) return `<div class="empty-boot">${empty("暂无任务记录", "采集、转录、润色和 AI 拆解的进度与日志会显示在这里。")}</div>`;
  const list = recordList("最近任务", `${state.jobs.length} 条`, state.jobs.map(job => {
    const [label, tone] = jobStatus(job.status);
    return recordLink(`#tasks/${encodeURIComponent(job.id)}`, job.id === selected.id, job.label,
      `<span class="badge ${tone}">${label}</span>${job.finished_at ? `<span>${date(job.finished_at)}</span>` : ""}`);
  }).join(""));
  const [label, tone] = jobStatus(selected.status);
  const logs = selected.logs || [];
  const stage = selected.stage || logs.at(-1);
  const measured = selected.progress?.total > 0;
  const preview = `<article class="job-preview${tone === "bad" ? " is-bad" : ""}">
    <header class="reading-header">
      <div class="reading-inner">
        <div class="detail-badges"><span class="status ${tone}">${label}</span>${selected.finished_at ? `<span>结束于 ${date(selected.finished_at)}</span>` : ""}</div>
        <h2 class="reading-title" data-preview-title tabindex="-1">${escape(selected.label)}</h2>
        ${stage ? `<p class="muted" style="margin-top:6px;">${escape(stage)}</p>` : ""}
        ${measured ? `<progress value="${selected.progress.done}" max="${selected.progress.total}" aria-label="任务进度"></progress>` : ""}
      </div>
    </header>
    <div class="detail-body job-log">
      <div class="reading-inner">
        <h3>执行日志</h3>
        ${selected.error ? `<p class="form-error">${escape(selected.error)}</p>` : ""}
        ${logs.length ? `<pre>${escape(logs.join("\n"))}</pre>` : '<p class="muted">还没有日志。</p>'}
      </div>
    </div>
  </article>`;
  return masterDetail(list, preview, "#tasks", id, true);
}

function tasksPage(id) {
  const running = state.jobs.filter(j => ["running", "queued"].includes(j.status)).length;
  const strip = `<section class="page-strip">
    <div class="page-strip-title">
      <h1>任务记录</h1>
      <span class="sub">${state.jobs.length} 条记录${running ? ` · ${running} 个进行中` : ""}</span>
    </div>
    <div class="page-strip-right">
      <a class="button compact" href="#library">回到作品库</a>
    </div>
  </section>`;
  return strip + `<div id="jobs-content" style="flex:1;min-height:0;display:flex;flex-direction:column;">${jobsContent(id)}</div>`;
}

function updateTaskList(id) {
  const target = $("#jobs-content");
  if (!target) return;
  const listScroll = $(".list-scroll")?.scrollTop || 0;
  const previewScroll = $(".detail-body")?.scrollTop || 0;
  const focused = target.contains(document.activeElement) ? document.activeElement.getAttribute("href") : null;
  target.innerHTML = jobsContent(id);
  if ($(".list-scroll")) $(".list-scroll").scrollTop = listScroll;
  if ($(".detail-body")) $(".detail-body").scrollTop = previewScroll;
  if (focused) [...target.querySelectorAll("a")].find(link => link.getAttribute("href") === focused)?.focus({ preventScroll: true });
}

async function pollJobs() {
  if (state.polling) return;
  state.polling = true;
  try {
    const jobs = await api("jobs");
    const firstLoad = !state.jobsInitialized;
    state.jobsInitialized = true;
    let changed = false;
    for (const job of jobs) {
      if (["done", "error"].includes(job.status) && !state.completed.has(job.id)) {
        state.completed.add(job.id);
        if (!firstLoad) {
          changed = true;
          toast(job.status === "done" ? `${job.label}已完成` : `${job.label}失败，请查看任务记录`, job.status === "error");
        }
      }
    }
    if (firstLoad) state.dismissedBefore = Math.max(0, ...jobs.map(job => job.finished_at || 0));
    const jobsChanged = JSON.stringify(jobs) !== JSON.stringify(state.jobs);
    state.jobs = jobs;
    state.taskConnectionLost = false;
    renderTaskProgress();
    $("#job-count").textContent = jobs.filter(job => ["queued", "running"].includes(job.status)).length || "";
    if (jobsChanged && $("#jobs-content")) updateTaskList(route().id);
    if (changed && state.page !== "tasks") {
      state.allPool = [];
      await render();
      refreshNavCounts();
      accountsMod.refreshStatusBar();
    }
  } catch {
    state.taskConnectionLost = true;
    renderTaskProgress();
  } finally {
    state.polling = false;
    scheduleJobPoll();
  }
}

let jobPollTimer = null;
function scheduleJobPoll() {
  clearTimeout(jobPollTimer);
  const hasActive = state.jobs.some(job => ["queued", "running"].includes(job.status)) || state.taskConnectionLost;
  if (!hasActive) return;
  const delay = document.hidden ? 3500 : 1500;
  jobPollTimer = setTimeout(pollJobs, delay);
}

/* ==================== Event Listeners ==================== */
document.addEventListener("input", event => {
  if (accountsMod.handleInput(event)) return;
  const target = event.target;
  if (target.dataset.noteInput) {
    updateNote(target.dataset.noteInput, { text: target.value });
  }
  if (target.id === "assets-q-input") {
    state.assetsQ = target.value;
    render().then(() => {
      const el = $("#assets-q-input");
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  }
});

document.addEventListener("click", async event => {
  try {
    if (await accountsMod.handleClick(event)) return;
  } catch (error) {
    toast(error.message, true);
    return;
  }

  const rowEl = event.target.closest(".work[data-row-href]");
  if (rowEl && !event.target.closest("input, a, button")) {
    const href = rowEl.dataset.rowHref;
    if (href && location.hash !== href) location.hash = href;
    return;
  }

  const target = event.target.closest("button, a");
  if (!target) return;
  try {
    if (target.hasAttribute("data-browse-creator")) {
      event.preventDefault();
      state.library = { ...initialLibrary, range: "all", creator: target.dataset.browseCreator };
      state.selected.clear();
      location.hash = "library";
      return;
    }
    if (target.hasAttribute("data-jump-tag")) {
      state.library = { ...initialLibrary, range: "all", tag: target.dataset.jumpTag };
      state.selected.clear();
      if (route().page !== "library") location.hash = "library";
      else {
        clearLibraryPreview();
        await render({ keepList: false, resetPreview: true });
      }
      return;
    }
    if (target.hasAttribute("data-filter-tag")) {
      const nextTag = target.dataset.filterTag;
      state.library.tag = state.library.tag === nextTag ? "" : nextTag;
      state.selected.clear();
      clearLibraryPreview();
      await render({ keepList: false, resetPreview: true });
      return;
    }
    if (target.hasAttribute("data-topics-filter")) {
      state.topicsFilter = target.dataset.topicsFilter;
      await render({ keepList: false, resetPreview: true });
      return;
    }
    if (target.hasAttribute("data-assets-tab")) {
      state.assetsTab = target.dataset.assetsTab;
      await render();
      return;
    }
    if (target.hasAttribute("data-assets-type")) {
      state.assetsType = target.dataset.assetsType;
      await render();
      return;
    }
    if (target.hasAttribute("data-snippet-word")) {
      const w = target.dataset.snippetWord;
      state.snippetQ = state.snippetQ === w ? "" : w;
      await render();
      return;
    }
    if (target.hasAttribute("data-filter-key")) {
      const key = target.dataset.filterKey;
      const val = target.dataset.filterVal;
      await changeWorkFilter($("#work-filters"), key, val, `[data-filter-key="${key}"][data-filter-val="${val}"]`);
      return;
    }
    if (target.hasAttribute("data-sort-order")) {
      const metric = target.dataset.sortOrder;
      const order = metric === "" ? "" : (target.getAttribute("aria-pressed") === "true" ? "" : metric);
      await changeWorkFilter($("#work-filters"), "sort", order, `[data-sort-order="${metric}"]`);
      return;
    }
    if (target.dataset.readerTab) {
      state.readerTab = target.dataset.readerTab;
      await render();
      $('.reader-tabs [aria-pressed="true"]')?.focus();
      return;
    }
    if (target.dataset.readingFont) {
      state.readingFont = target.dataset.readingFont;
      localStore.readingFont = state.readingFont;
      saveLocalStore();
      await render();
      return;
    }
    if (target.dataset.readingSize) {
      state.readingSize = target.dataset.readingSize;
      localStore.readingSize = state.readingSize;
      saveLocalStore();
      await render();
      return;
    }
    if (target.dataset.transcriptVersion) {
      state.transcriptVersion = target.dataset.transcriptVersion;
      await render();
      return;
    }
    if (target.dataset.copy) {
      await navigator.clipboard.writeText(target.dataset.copy);
      toast("已复制博主 ID");
      return;
    }
    if (target.dataset.copyText) {
      await navigator.clipboard.writeText(target.dataset.copyText);
      toast("已复制到剪贴板");
      return;
    }

    const action = target.dataset.action;
    const id = target.dataset.id;
    if (!action) return;
    event.preventDefault();

    if (action === "close") $("#dialog").close();
    if (action === "toggle-brief") {
      state.briefOpen = !state.briefOpen;
      await render();
    }
    if (action === "task-details") location.hash = id ? `tasks/${encodeURIComponent(id)}` : "tasks";
    if (action === "dismiss-progress") {
      state.dismissedBefore = Math.max(0, ...state.jobs.map(job => job.finished_at || 0));
      renderTaskProgress();
    }
    if (action === "refresh") await render();
    if (action === "reset-library") {
      state.library = { ...initialLibrary };
      state.selected.clear();
      clearLibraryPreview();
      await render({ keepList: false, resetPreview: true });
    }
    if (action === "reset-topics-filter") {
      state.topicsFilter = "";
      await render({ keepList: false, resetPreview: true });
    }
    if (action === "clear-selection") {
      state.selected.clear();
      document.querySelectorAll('[data-select]').forEach(cb => cb.checked = false);
      syncBatchUI();
    }
    if (action === "toggle-pick") {
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      const cb = document.querySelector(`[data-select="${CSS.escape(id)}"]`);
      if (cb) cb.checked = state.selected.has(id);
      syncBatchUI();
      await render();
    }
    if (action === "open-glossary") {
      glossaryDialog(target.dataset.source, id);
    }
    if (action === "save-glossary-only") {
      const form = $("#glossary-form");
      localStore.glossaryTerms = form.elements.terms.value;
      localStore.glossaryRules = form.elements.rules.value;
      saveLocalStore();
      toast("行业词典与纠错规则已保存");
      $("#dialog").close();
    }
    if (action === "apply-glossary-now") {
      const form = $("#glossary-form");
      localStore.glossaryTerms = form.elements.terms.value;
      localStore.glossaryRules = form.elements.rules.value;
      saveLocalStore();
      const row = state.previewRow;
      const baseText = transcriptParagraphs(row, false).join("\n\n");
      const corrected = applyGlossaryRules(baseText);
      await api(`polish/${target.dataset.source}/${encodeURIComponent(id)}`, "PUT", { text: corrected });
      state.transcriptVersion = "polished";
      $("#dialog").close();
      toast("已按行业词典纠错并保存为润色版");
      await render();
    }
    if (action === "ai-polish") {
      target.disabled = true;
      state.transcriptVersion = "polished";
      await submitJob(`polish/${target.dataset.source}/${encodeURIComponent(id)}`, { glossary: parsedGlossaryTerms() });
    }
    if (action === "fetch-comments") {
      target.disabled = true;
      await submitJob(`works/${encodeURIComponent(id)}/comments`);
    }
    if (action === "comment-insights") {
      target.disabled = true;
      await submitJob(`works/${encodeURIComponent(id)}/comments/insights`);
    }
    if (action === "save-insight-idea") {
      const noteKey = target.dataset.noteKey;
      const idx = Number(target.dataset.idx);
      const q = state.previewRow?.comment_insights?.questions?.[idx];
      if (q) {
        const prev = getNote(noteKey);
        const line = `【评论痛点】${q.question}\n切入角度：${q.angle}`;
        const nextText = prev.text?.trim() ? `${prev.text.trim()}\n\n${line}` : line;
        updateNote(noteKey, { text: nextText });
        toast("已存入「我的灵感」");
        await render();
      }
    }
    if (action === "star-para") {
      const noteKey = target.dataset.noteKey;
      const idx = Number(target.dataset.paraIdx);
      const usePolished = target.dataset.polished === "1";
      const paragraphs = transcriptParagraphs(state.previewRow || {}, usePolished);
      const text = paragraphs[idx];
      if (text) {
        const note = getNote(noteKey);
        const set = new Set(note.quotes || []);
        const removing = set.has(text);
        if (removing) set.delete(text);
        else set.add(text);
        updateNote(noteKey, { quotes: [...set] });
        toast(removing ? "已移除金句摘录" : "已摘录到「我的灵感」与「素材库」");
        refreshNavCounts();
        await render();
      }
    }
    if (action === "star-raw-quote") {
      const noteKey = target.dataset.noteKey;
      const text = target.dataset.quote;
      if (text) {
        const note = getNote(noteKey);
        const set = new Set(note.quotes || []);
        const removing = set.has(text);
        if (removing) set.delete(text);
        else set.add(text);
        updateNote(noteKey, { quotes: [...set] });
        toast(removing ? "已移除金句" : "已摘录到「钩子与金句库」");
        refreshNavCounts();
        await render();
      }
    }
    if (action === "remove-quote") {
      const noteKey = target.dataset.noteKey;
      const idx = Number(target.dataset.idx);
      const note = getNote(noteKey);
      const nextQuotes = (note.quotes || []).filter((_, i) => i !== idx);
      updateNote(noteKey, { quotes: nextQuotes });
      refreshNavCounts();
      await render();
    }
    if (action === "set-idea-status") {
      updateNote(target.dataset.noteKey, { status: target.dataset.val });
      await render();
    }
    if (action === "toggle-idea-angle") {
      const noteKey = target.dataset.noteKey;
      const val = target.dataset.val;
      const note = getNote(noteKey);
      const set = new Set(note.angles || []);
      if (set.has(val)) set.delete(val);
      else set.add(val);
      updateNote(noteKey, { angles: [...set] });
      await render();
    }
    if (action === "discuss-gemini") {
      const row = state.previewRow;
      if (!row) return;
      const promptText = buildGeminiPrompt(row, target.dataset.source);
      await openGeminiDiscussDialog(promptText);
    }
    if (action === "breakdown-gemini") {
      const row = state.previewRow;
      if (!row) return;
      const promptText = buildGeminiBreakdownPrompt(row, target.dataset.source);
      await openGeminiDiscussDialog(promptText);
    }
    if (action === "discuss-asset-gemini") {
      const item = state.corpusCache.find(c => c.source === target.dataset.source && String(c.id) === String(id));
      if (!item) return;
      const promptText = buildGeminiPrompt(item, item.source, target.dataset.quote || "");
      await openGeminiDiscussDialog(promptText);
    }
    if (action === "recopy-gemini-prompt") {
      const box = $("#gemini-prompt-box");
      if (box) {
        await navigator.clipboard.writeText(box.value);
        toast("已重新复制讨论提示词");
      }
    }
    if (action === "launch-gemini") {
      const urlInput = $("#gemini-url-input");
      const url = (urlInput?.value || "").trim() || "https://gemini.google.com/app";
      if (/^https?:\/\//i.test(url)) {
        localStore.geminiUrl = url;
        saveLocalStore();
      }
      const box = $("#gemini-prompt-box");
      if (box) {
        try { await navigator.clipboard.writeText(box.value); } catch { /* ignore */ }
      }
      window.open(localStore.geminiUrl, "_blank", "noopener,noreferrer");
      toast("已打开 Gemini，直接 Cmd+V 粘贴发送");
    }
    if (action === "copy-brief") {
      const row = state.previewRow;
      const promptText = buildGeminiPrompt(row, route().page === "quick" ? "quick" : "work");
      await navigator.clipboard.writeText(promptText);
      toast("已复制思路与原稿");
    }
    if (action === "export-notes") {
      const blob = new Blob([JSON.stringify(localStore, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `选题灵感与词典备份-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast("已导出灵感便签、行业词典与博主分组备份");
    }
    if (action === "toggle-creator-group") {
      toggleCreatorGroup(id, target.dataset.groupName);
      await render();
    }
    if (action === "add-creator-group") {
      const name = prompt("输入自定义分组名称（例如：同城生活、口播干货、爆款观察）：")?.trim();
      if (name) {
        toggleCreatorGroup(id, name);
        toast(`已加入分组「${name}」`);
        await render();
      }
    }
    if (action === "add-creator") addDialog();
    if (action === "collect") await submitJob(`collect${id ? `?creator=${id}` : ""}`);
    if (action === "transcribe") await submitJob("transcribe", { ids: [id] });
    if (action === "batch") {
      if (!state.selected.size) throw new Error("请先勾选待转录的作品");
      await submitJob("transcribe", { ids: [...state.selected] });
      state.selected.clear();
      await render();
    }
    if (action === "toggle") {
      await api(`creators/${id}`, "PATCH", { enabled: target.dataset.enabled === "1" });
      await render();
    }
    if (action === "remove" && confirm("移除博主会删除该博主的作品和逐字稿。确定移除？")) {
      await api(`creators/${id}`, "DELETE");
      if (state.library.creator === id) state.library.creator = "";
      if (route().page === "creators") history.replaceState(null, "", "#creators");
      state.allPool = [];
      await render({ resetPreview: true });
      refreshNavCounts();
    }
    if (action === "prune" && confirm("清理保留天数之前的未转录作品？已有文字会保留。")) {
      const result = await api("prune", "POST");
      toast(`已清理 ${result.deleted} 条`);
      state.allPool = [];
      await render();
      refreshNavCounts();
    }
    if (action === "favorite") {
      const saved = target.getAttribute("aria-pressed") === "true";
      target.disabled = true;
      await api(`topics/${target.dataset.source}/${encodeURIComponent(id)}`, saved ? "DELETE" : "PUT");
      toast(saved ? "已取消收藏" : "已收藏到选题收藏");
      refreshNavCounts();
      if (saved && route().page === "topics") {
        if (location.hash !== "#topics") location.hash = "topics";
        else await render({ resetPreview: true });
      } else {
        await render();
      }
    }
    if (action === "analyze") {
      target.disabled = true;
      await submitJob(`works/${id}/analyze`);
    }
    if (action === "copy-transcript") {
      const row = state.previewRow;
      const usePolished = Boolean(row.polished_transcript) && state.transcriptVersion !== "raw";
      await navigator.clipboard.writeText(transcriptParagraphs(row, usePolished).join("\n\n"));
      toast(usePolished ? "已复制润色版全文" : "已复制原稿全文");
    }
  } catch (error) {
    toast(error.message, true);
    target.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  const submit = form.querySelector('[type="submit"],button');
  try {
    if (form.id === "work-filters") {
      state.library.q = data.get("query").trim();
      state.selected.clear();
      clearLibraryPreview();
      await render({ keepList: false, resetPreview: true });
      $("#work-filters input[name='query']")?.focus();
      return;
    }
    if (form.id === "snippet-search-form") {
      state.snippetQ = (data.get("sq") || "").trim();
      await render();
      return;
    }
    if (form.id === "glossary-form") {
      localStore.glossaryTerms = data.get("terms") || "";
      localStore.glossaryRules = data.get("rules") || "";
      saveLocalStore();
      $("#dialog").close();
      state.transcriptVersion = "polished";
      await submitJob(`polish/${form.dataset.source}/${encodeURIComponent(form.dataset.id)}`, { glossary: parsedGlossaryTerms() });
      return;
    }
    if (submit) submit.disabled = true;
    if (form.id === "link-form") {
      if (data.get("intent") === "creator") {
        addDialog(data.get("link"));
        form.elements.link.value = "";
        return;
      }
      await submitQuick(data.get("link"));
      form.reset();
    }
    if (form.id === "creator-form") {
      await submitJob("creators", { link: data.get("link") });
      $("#dialog").close();
      if (location.hash === "#creators") await render();
      else location.hash = "creators";
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (submit) submit.disabled = false;
  }
});

function clearLibraryPreview() {
  if (location.hash.startsWith("#library/")) history.replaceState(null, "", "#library");
}

async function submitQuick(link) {
  await submitJob("quick", { link });
  const rows = await api("quick");
  const latest = rows.find(row => row.link === link);
  const destination = latest ? `#quick/${latest.id}` : "#quick";
  if (location.hash !== destination) location.hash = destination;
  else await render();
}

async function changeWorkFilter(form, name, value, focusSelector) {
  const query = form?.elements?.query ? form.elements.query.value.trim() : state.library.q;
  if (name !== "sort" || query !== state.library.q) {
    state.selected.clear();
    clearLibraryPreview();
  }
  state.library[name] = value;
  state.library.q = query;
  await render({ keepList: false, resetPreview: name !== "sort" });
  $(focusSelector)?.focus({ preventScroll: true });
}

document.addEventListener("change", async event => {
  try {
    if (await accountsMod.handleChange(event)) return;
  } catch (error) {
    toast(error.message, true);
    return;
  }
  const target = event.target;
  if (target.form?.id === "link-form" && target.name === "intent") {
    target.form.querySelector('[type="submit"]').textContent = target.value === "creator" ? "添加" : "转录";
  }
  if (target.id === "assets-angle-select") {
    state.assetsAngle = target.value;
    await render();
    return;
  }
  if (target.form?.id === "work-filters" && target.name === "creatorScope") {
    const val = target.value;
    state.selected.clear();
    clearLibraryPreview();
    if (val.startsWith("group:")) {
      state.library.group = val.slice(6);
      state.library.creator = "";
    } else {
      state.library.group = "";
      state.library.creator = val;
    }
    await render({ keepList: false, resetPreview: true });
    return;
  }
  if (target.form?.id === "work-filters" && target.name === "mobileSort") {
    await changeWorkFilter(target.form, "sort", target.value, 'select[name="mobileSort"]');
    return;
  }
  if (target.dataset.select) {
    target.checked ? state.selected.add(target.dataset.select) : state.selected.delete(target.dataset.select);
    syncBatchUI();
  }
  if (target.id === "select-all") {
    for (const row of (state.visible || []).filter(isTranscribable)) {
      if (target.checked) state.selected.add(row.id);
      else state.selected.delete(row.id);
    }
    document.querySelectorAll('[data-select]').forEach(cb => { cb.checked = target.checked; });
    syncBatchUI();
  }
});

$("#login-button").onclick = async () => {
  try { await submitJob("login"); } catch (error) { toast(error.message, true); }
};

window.addEventListener("hashchange", async event => {
  const page = state.page;
  const narrow = matchMedia("(max-width: 880px)").matches;
  const oldLocation = new URL(event.oldURL);
  const previousDetail = Boolean(oldLocation.hash.slice(1).split("/")[1]);
  const nextDetail = Boolean(location.hash.slice(1).split("/")[1]);
  if (narrow && !previousDetail && nextDetail) state.mobileListScroll = window.scrollY;
  const preview = $(".master-preview");
  if (preview) {
    preview.inert = true;
    preview.setAttribute("aria-busy", "true");
  }
  await render({ resetPreview: true });
  if (narrow || page !== state.page) {
    const returnToList = narrow && page === state.page && previousDetail && !nextDetail;
    window.scrollTo(0, returnToList ? state.mobileListScroll || 0 : 0);
  }
  if (narrow && $("[data-open]")) {
    ($("[data-preview-title]") || $(".master-back a"))?.focus({ preventScroll: true });
  } else if (page === state.page) {
    if (document.activeElement?.matches("#work-filters input, #idea-textarea, #assets-q-input")) return;
    const links = [...document.querySelectorAll("[data-preview-link]")];
    const selected = links.find(link => link.getAttribute("href") === location.hash)
      || links.find(link => link.getAttribute("href") === oldLocation.hash);
    (selected || $("#page")).focus({ preventScroll: true });
  } else {
    $("#page").focus({ preventScroll: true });
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) pollJobs();
});

await syncEditorialMetaFromDB();
refreshNavCounts();
accountsMod.refreshStatusBar();
await render({ resetPreview: true });
await pollJobs();
