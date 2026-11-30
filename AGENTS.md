# 哟鸡工作台 · AI 协作与开发规范（AGENTS.md）

> 本文件是 **「哟鸡工作台（Yooji Workbench）」** 的唯一事实来源；历次功能调整与修复记录请同步查阅 [CHANGELOG.md](./CHANGELOG.md)。无论你使用 Antigravity、Codex、Claude Code、Cursor 还是 Gemini CLI 修改本项目，**动手前必须先通读本文件**，严格遵守产品偏好与账号安全红线，并在完成修改后把变动追加记录到 `CHANGELOG.md`。

---

## 一、项目定位与核心边界

- **项目名称**：哟鸡工作台（100% 本地独立运行，单项目、单端口 `http://127.0.0.1:8766`、单 SQLite 数据库 `data/workbench.db`）。
- **技术栈**：Python 3.12（内置于 `.python/` 与 `.venv/`）+ FastAPI + Uvicorn + SQLite（WAL 模式）+ Playwright + 原生 Google Chrome（CDP）+ MLX Whisper（Apple Silicon 本地语音转录）+ 原生 ES Modules 前端（无前端构建工具，零打包）。
- **独立原则**：本项目**完全独立**，不依赖任何第三方工作台、不依赖 Node.js、不依赖任何 Chrome 发布插件。
- **范围边界**：
  - 包含两大一级工作空间：**「选题工作台」**（对标博主与灵感拆解）+ **「账号数据」**（自己账号的只读数据复盘）；
  - **不做一键发布 / 自动发帖**，不接入任何写操作自动化；
  - 账号数据当前锁定 **3 个平台**：**抖音（`douyin`）、小红书（`xhs`）、视频号（`channels`）**。

---

## 二、用户已定稿的产品与视觉铁律（禁止擅自推翻）

1. **视觉体系（Apple Light Gray + Apple Blue 清爽桌面风）**
   - 画布 `#F5F5F7` + 柔和环境光 `.bgfx`，主色 `#0071E3`，无框纯白悬浮卡片（`20px` 圆角 + 柔和双层阴影），数值列统一 `tabular-nums` 等宽右对齐。
   - 顶栏结构：`[哟鸡工作台]` + 醒目一级切换器 **`[选题工作台 | 📊 账号数据]`**（纯白悬浮底，非选中态 `📊 账号数据` 带苹果蓝高亮；宽屏单行、窄屏 `<=1340px` 自动换行且一级切换器必须保留在第一行可见）。
2. **账号数据工作台：播放量绝对核心（非常重要！）**
   - 用户看自己账号后台数据时，**重点是播放量，粉丝/关注数占比极低**。
   - **账号总览（`#accounts-overview`）**：
     - 顶部 4 张 KPI 卡顺序：**① 全平台累计播放（高亮主卡）→ ② 近 7 天播放增速 → ③ 累计作品与互动率 → ④ 全平台粉丝（浅灰降权参考卡 + `明细 ›` 弹窗）**；
     - **禁止**把大面积粉丝走势图放回总览首页！粉丝趋势仅收在「明细 ›」弹窗中；
     - 中间 3 张平台卡（抖音 / 小红书 / 视频号）内部顺序：**累计播放 → 近 7 天播放 → 作品 · 粉丝**；
     - 底部左右双卡：**左（1.45fr）=「近 7 天跨平台作品对比」**（只展示最近 7 天发布视频在抖音/小红书/视频号的三端播放状况），**右（1fr）=「近期涨势最快（每日快照）」**，点击行直接跳进作品表现页精读。
   - **作品表现（`#accounts-works`）**：
     - 坚持 **方案 A 双栏精读复盘布局**，时间筛选提供 **`近 7 天 | 近 15 天 | 近 30 天 | 全部时间`**，且默认**按视频合并（一条视频只占一行，不再把 3 个平台的同一条视频重复列 3 行）**：
       - 主标题优先级：**抖音标题 ＞ 小红书标题 ＞ 视频号标题**（自动清洗 `#话题` 标签噪音）；
       - 左侧列表（39%）：标题 + 底部彩色平台标签（`抖音` `小红书` `视频号`）+ 领跑平台标识 + 三端合计播放/合计点赞/7日增量；支持切单平台筛看；
       - 右侧常驻详情（61%）：**以三平台播放量与点赞对比为绝对主角**（抖音/小红书/视频号三张并排战报卡，大字号突出播放量+占比条+点赞数，评论/收藏/转发/互动率收作底部一行小字）+ 每日快照播放走势（支持切「三端合计」或单平台）+ 三端共用一份本地复盘笔记 + 随时「调整关联」；
       - 自动归组采用两阶段策略：① 去标签标题相似度匹配；② 针对视频号只填 `#标签` 无正文的情况，按发布时间相差 `≤ 24 小时` 自动匹配同一期抖音/小红书作品。
3. **两大进阶能力必须完整保留**
   - **每日作品快照（`my_video_snapshots`）**：每次同步写入当日快照，用于计算近 7 天播放增量与单作品增长曲线；
   - **跨平台同作品归组（`my_video_groups`）**：支持标题相似度自动匹配 + 手动关联/解除，横向对比同一条视频在抖音/小红书/视频号的播放与互动表现。
4. **同步交互原则：纯手动触发（无后台定时任务）与防丢保护**
   - **禁止擅自加入后台定时自动采集**（包括选题工作台和账号数据，均由用户自己手动点即可）；
   - **串行单队列保持不变**：保留 `server.py` 单线程串行队列（`max_workers=1`），无需拆分双通道（用户不会同时触发转录与账号同步）；
   - 顶栏主按钮为 **「↻ 一键同步三平台（日常）」**（一键对抖音/小红书/视频号执行日常同步），各平台卡片保留单平台 **「日常同步」**，弹窗保留低频 **「全量 / 深度全量同步」**；
   - **日常同步智能停页规则**：覆盖近 **15 天**内发布的作品即提前刹车（最多 3~4 批），既同时喂饱「近 7 天」和「近 15 天」两个统计视角，又最小化翻页与风控痕迹；
   - **关键防丢规则**：
     - `full_sync=False`（日常同步）时**绝对禁止**把未扫描到的历史老作品置为 `active=0`；
     - `full_sync=True`（全量同步）内置**防缩水保护锁**：若中途未翻到底或本次读到数量低于库内原有作品数的 75%，自动降级为增量保存，绝不隐藏老作品；
     - 选题工作台的灵感便签、金句、博主分组、谐音词典必须同步持久化在 `workbench.db`（`app_kv.editorial_meta`），不能只放浏览器 `localStorage`；
     - 同步、采集、删博主、清理旧作品前自动触发 `store.auto_backup_db()` 静默热备（6 小时节流，保留最近 10 份）。

---

## 三、账号防风控与安全红线（绝对不可踩雷）

> 用户的抖音、小红书、视频号均为真实主力运营账号（小红书已有 200+ 历史作品和百万播放爆款），任何改动必须把账号安全放在第一位：

1. **纯只读、零写操作**：账号采集器只能读取用户自己登录的创作者后台页面，**严禁**加入发帖、点赞、收藏、评论、私信、关注、爬他人小红书主页等任何高危逻辑。
2. **双浏览器 Profile 严格隔离**：
   - 选题工作台（刷对标抖音）：使用 `data/browser`（`workbench/media.py`）；
   - 账号数据工作台（自己三平台后台）：使用 `data/creator-browser`（`workbench/collectors/browser.py`，端口 `9444`）；
   - 两者**绝不可共用同一个目录**，也不要干扰用户日常使用的 Chrome。
3. **原生无痕 Chrome + 持久保活（禁止杀进程）**：
   - `browser.py` 必须用系统原生命令启动 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`（**绝不带 `--enable-automation` 自动化标志**），再用 Playwright `connect_over_cdp` 只读接入；
   - 必须携带后台防休眠参数：`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、`--disable-background-timer-throttling`；
   - 每次同步结束后**只能断开 CDP 连接，禁止 `terminate/kill` 创作者 Chrome 进程**——因为视频号助手使用会话 Cookie，杀进程会导致登录态瞬间清零；
   - 每次连 CDP 前必须保留 `_ensure_cdp_page()`：处理 macOS 上用户点红叉关空所有窗口时 `/json/list` 为空导致 `Browser.setDownloadBehavior` 报错的问题；
   - 同步时调用 `_set_creator_chrome_visibility(..., visible=False)` 保持后台静默不弹窗，仅登录时 `visible=True` 提到前台。
4. **小红书最高级保守规则（[xhs.py](workbench/collectors/xhs.py)）**：
   - **严禁主动构造 `fetch()` 请求调用小红书后台/私密接口**！粉丝数据只允许被动监听页面自然加载的网络响应或读取渲染 DOM；作品列表只允许读取页面已渲染的 `.note-card` DOM；
   - 翻页/滚动必须保留 `human_pause(2500, 4600)` 随机真人停顿，禁止改成固定 `500ms/1000ms` 机械高频翻页；
   - 日常同步默认上限 `3` 页。
5. **熔断、冷却与零主动请求保护**：
   - **抖音、小红书、视频号创作者后台均严格执行「零主动接口请求（Zero active fetch）」**：只允许读取渲染 DOM 或被动监听页面自然加载响应，禁止注入 `fetch()` 主动请求后台 API；
   - **选题工作台（`media.py`）防风控**：建议登录非主力小号；保留无 `--enable-automation`、2.0–4.4 秒随机停顿、跳过已抓评论作品、遇抖音安全验证立即熔断停止剩余博主循环；
   - 三平台采集器均须保留 `check_risk_gate()`：一旦页面出现滑块、安全验证、操作频繁、账号异常等提示，**立刻抛错中止该平台采集**，绝不自动重试、绝不尝试绕过验证码；
   - 保留 10 分钟同平台防误连点冷却锁（`COOLDOWN_SECONDS = 600`）。
6. **本地隐私、CSRF 与节能规范**：
   - `data/` 下所有子目录权限保持 `0700`、敏感文件（`workbench.db`、`config.json`、`server.log`、`creator_cdp.port`）保持 `0600`；创作者 Chrome 新启动时使用 `data/creator_cdp.port` 记录的私有随机高端口；
   - 所有写操作 API（`POST/PUT/PATCH/DELETE`）必须携带并校验 `X-Workbench-Client: 1` 请求头与同源 `Origin`；
   - 前端 `/api/jobs` 必须保持**按需自适应轮询**（有运行中任务才轮询，空闲时 0 请求/秒），Uvicorn 保持 `--no-access-log` 且 `launch.py` 自动裁剪超长日志。

---

## 四、目录结构与关键文件

```text
yooji-workbench/
├── AGENTS.md                 # 本文件：通用 AI 协作规范（最高优先级参考）
├── CLAUDE.md / GEMINI.md     # 指向 AGENTS.md 的兼容入口
├── SKILL.md                  # 供各类 AI 编程助手自动安装与启动本项目的标准技能文件
├── CHANGELOG.md              # 版本演进与维护日志
├── README.md                 # 面向用户的安装、使用与防风控说明
├── 双击启动工作台.command/.bat # macOS / Windows 零命令行双击启动器
├── start.sh / stop.sh        # 启动 / 停止服务（http://127.0.0.1:8766，另附 Windows .bat）
├── update.sh / update.bat    # 无损拉取更新脚本（保留 data/ 本地数据）
├── backup.sh                 # 一键在线安全备份 SQLite 数据库到 data/backups/
├── setup.sh / setup.bat      # 环境初始化脚本（自动识别 Apple Silicon 与 Windows/Intel）
├── workbench/
│   ├── launch.py             # 后台进程启停管理（PID 文件 data/server.pid）
│   ├── server.py             # FastAPI 路由、串行任务队列、AI 接口、账号数据 API
│   ├── store.py              # SQLite 初始化与「选题工作台」数据表（creators/works/quick/topics）
│   ├── accounts_store.py     # 「账号数据」数据表、播放优先聚合、每日快照、跨平台归组
│   ├── media.py              # 选题对标抖音抓取（data/browser）与 MLX Whisper 本地转录
│   └── collectors/           # 三平台独立只读采集器（data/creator-browser）
│       ├── __init__.py       # 调度入口、轻量/全量模式、10 分钟冷却保护
│       ├── browser.py        # 原生 Chrome 常驻管理、CDP 空窗口恢复、静默隐藏、风控熔断
│       ├── douyin.py         # 抖音创作者后台（React Fiber 读取）
│       ├── xhs.py            # 小红书创作者后台（零主动接口 + 保守 DOM 翻页）
│       └── channels.py       # 视频号助手（穿透 wujie-app Shadow DOM 全量采集）
├── web/
│   ├── index.html            # 顶栏双空间壳层（修改 CSS/JS 后必须递增 ?v=yooji-vN）
│   ├── styles.css            # Apple 浅灰 + 苹果蓝全局样式（含 .ac-* 账号数据样式）
│   ├── app.js                # 选题工作台主逻辑、双空间路由与任务进度条
│   └── accounts.js           # 账号数据工作台独立 ES 模块（总览、双栏作品、弹窗）
└── data/                     # 本地隐私数据（已写入 .gitignore，严禁提交到外部仓库）
    ├── workbench.db          # 全部业务数据（对标作品、逐字稿、账号作品、快照、笔记）
    ├── config.json           # AI API Key（Gemini / DeepSeek）
    ├── browser/              # 选题工作台对标抖音浏览器 Profile
    ├── creator-browser/      # 账号数据工作台三平台统一 Chrome Profile
    └── backups/              # backup.sh 生成的历史数据库备份
```

---

## 五、开发、修改与验收避坑指南

1. **使用内置虚拟环境**：所有 Python 命令请运行 `./.venv/bin/python`（不要用系统全局 `python3`）。
2. **重启才生效**：修改 `workbench/*.py` 后必须运行 `./stop.sh && ./start.sh` 重启 Uvicorn。
3. **防前端缓存**：
   - `/` 路由已返回 `Cache-Control: no-store`；
   - 只要修改了 `web/styles.css`、`web/app.js` 或 `web/accounts.js`，**必须同步递增 `web/index.html` 与 `web/app.js` 中的 `?v=yooji-vN` 版本号**，防止浏览器继续加载旧缓存。
4. **改完必须验证**：
   - Python 改动先跑 `./.venv/bin/python -m py_compile ...` 校验语法；
   - 前端改动必须在真实浏览器检查 `1440×900` 和窄屏 `1024×800`：确认 `0` 控制台报错、`0` 水平溢出、弹窗关闭按钮对齐、选题与账号数据双空间切换正常。
5. **隐私与数据安全**：
   - 永远不要把 `data/` 目录里的 `workbench.db`、`config.json`、`browser/`、`creator-browser/` 上传或提交到任何远程仓库；
   - 做数据库结构迁移或大改前，先执行 `./backup.sh` 留一份在线热备份。
