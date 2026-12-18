# 水仙的AI栖地 · AI 资源社区（shuixian-ai-club）

> 6,551 条精选 AI 提示词，按 14 个画廊大分类整理。点击即看原图，复制即用。

一个跑在 **Cloudflare Workers** 上的全栈 AI 提示词社区：React SPA 前端 + Hono API + D1 数据库 + R2 图床 + Better Auth 账号体系，全部部署在 Cloudflare 免费层内。

线上站点：<https://prompts.qqsrc.com>

---

## 功能特性

### 提示词画廊
- **6,551 条精选提示词**，带缩略图 / 原图双尺寸图片（R2 外链）
- **14 个画廊大分类**：全部、多图、动漫二次元、海报广告、人物写真、插画艺术、（大凶）、SeeDream 5.0 Pro、随手拍、游戏、车辆机械3D、建筑空间场景、产品电商、其他/未归类
- **横排 / 瀑布流**布局、S / M / L 三档尺寸（本地记忆偏好）
- **多图切换**：左右切换按钮 + 缩略图条 + 键盘 `←` / `→`
- **详情灯箱**：FLIP 缩放展开/收回动画，右侧提示词面板
- **查看原图**：详情默认加载缩略图（省流量），点「查看原图」才请求原片，再点回缩略图
- **收藏**：卡片心形 + 详情面板收藏按钮，个人页「我的收藏」汇总
- **复制分享链接**：一键复制 `https://prompts.qqsrc.com/p/<id>`（带 OG 卡片）

### 社区与论坛
- **发帖编辑器**：分类 / 标题 / 标签（≤5）/ 正文 / 图片上传（≤9 张）/ 投票（问题 + 2–6 选项）/ 预览
- **帖子互动**：投票百分比条、点赞（♡）、评论
- **论坛首页**：分类筛选、搜索、最新 / 热门排序
- **个人主页**：我的资源 / 我的讨论 / 我的收藏，删除自己的资源
- 账号菜单 / 退出登录确认弹窗

### 账号与安全
- 邮箱 + 密码注册登录（Better Auth），14 天会话
- 发帖每天 10 次 / 评论 60 次 / 上传 20 张（D1 计次限流）
- 举报系统：详情面板「⚑ 举报此内容」→ 5 类原因 + 说明 → 写入 `reports` 表（管理员接口 `/api/v1/admin/reports`）
- 登录弹窗在详情查看器之上正确显示（z-index 层级修复）

### 内容合规
- **NSFW 内容偏好**：顶栏 `18+ NSFW` 开关（默认关闭，隐藏成人向分类；状态存 localStorage）
- **版权/免责声明**：详情面板底部 + 页脚
- **举报入口**：每个详情页可用

### SEO 与分享
- **`/p/:id` 服务端预渲染**：独立 HTML（title / description / canonical / OG / Twitter Card / JSON-LD / 图片 / 提示词全文 / 返回画廊链接），爬虫与社交平台直接可读
- **`/sitemap.xml`**：全部提示词 URL（边缘缓存 1 小时）
- **`/robots.txt`**：允许抓取 + Sitemap 声明
- **首页静态 OG 标签**：og:title / og:description / og:image / twitter:card
- **`?prompt=<id>`**：从预渲染页跳回 SPA 自动打开该条详情

### 性能与体验
- **边缘缓存**（Workers Cache API，零 D1 读）：`/api/v1/posts` 60s、`/api/v1/categories` / `gallery` 180s、`/p/:id` 300s、`sitemap` 3600s
- **FTS5 全文搜索**：中文按字 token 前缀匹配，替代四列 LIKE 全表扫描
- **0007 性能索引**：`(status, like_count DESC, created_at DESC)` 等 3 个
- **UI 质感**：键盘焦点环、动效降级（prefers-reduced-motion）、卡片错峰入场、悬停微交互、按钮按压反馈
- **时间统一中国香港时区（UTC+8）**：`Asia/Hong_Kong` 格式化，不随浏览器时区漂移
- **响应式**：320 → 1920 全视口无横向溢出；移动端导航 tab 化
- **无障碍**：语义化 dialog / aria-label / 键盘可达

---

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 19 + TypeScript + Vite 8 |
| 后端 | Hono 5（Workers 运行时） |
| 数据库 | Cloudflare D1（SQLite）|
| 图床 | Cloudflare R2（`ai-resource-community-media` 社区上传 + 旧站 `r2.qqsrc.com` 图片/缩略图）|
| 鉴权 | Better Auth（邮箱密码）|
| 部署 | Cloudflare Workers + `cf deploy`（Vite + Cloudflare 插件）|
| 工具链 | oxlint / TypeScript 7 / wrangler 4 |

---

## 快速开始

需要 Node.js 22.23+。

```powershell
npm install
npx wrangler d1 migrations apply ai-resource-community --local --force
npm run import:legacy:db -- --sample   # 或全量导入（见下）
npm run dev
```

打开 <http://127.0.0.1:5173>。

> 本地密钥：复制 `.dev.vars.example` 为 `.dev.vars`，把 `BETTER_AUTH_SECRET` 换成随机 32 字节以上的 base64 字符串。

## 导入旧站 6,551 条提示词

数据源默认读取旧站 `shuixian-unified-1215/data/prompts.part*.json`（可用环境变量 `LEGACY_DATA_DIR` 覆盖）：

```powershell
npm run import:legacy         # 生成 scripts/import/legacy-prompts/*.sql（33 个分片）
npm run import:legacy:db -- --remote   # 应用到远程 D1 并导入
```

- 导入脚本 `scripts/build-legacy-import.mjs` 会把旧站 `likes` **一律置 0**（旧站数据是假点赞数，真实点赞只来自社区互动）
- 图片/缩略图托管在 `r2.qqsrc.com`；缩略图路径规则 `images/<dir>/<name>.<ext>` → `thumbs/<dir>/<name>.webp`

## 部署到 Cloudflare

```powershell
# 1) 登录（或设置 CLOUDFLARE_API_TOKEN）
npx cf auth login

# 2) 创建资源（若尚未创建）
npx wrangler d1 create ai-resource-community        # 把返回的 database_id 填入 wrangler.jsonc 与 cloudflare.config.ts
npx wrangler r2 bucket create ai-resource-community-media

# 3) 设置密钥
npx wrangler secret put BETTER_AUTH_SECRET          # 32+ 字节随机串
npx wrangler secret put BETTER_AUTH_URL             # https://prompts.qqsrc.com

# 4) 迁移 + 导入 + 部署
npx wrangler d1 migrations apply ai-resource-community --remote --force
npm run import:legacy:db -- --remote
npm run deploy                                       # vite build && cf deploy

# 5) 绑定自定义域名（Worker 自定义域）
#    PUT /accounts/{account_id}/workers/domains
#    { zone_id, hostname: "prompts.qqsrc.com", service: "ai-resource-community", environment: "production" }
```

当前线上参数：D1 `ec33fafa-5383-49ca-984a-98b54cd61abd`、R2 `ai-resource-community-media`、自定义域 `prompts.qqsrc.com`。

## 项目结构

```
community/
├─ index.html                 # SPA 入口 + 首页静态 OG/Twitter 标签
├─ src/
│  ├─ main.tsx                # 入口（挂载 App，引入三份 CSS）
│  ├─ App.tsx                 # 全部页面：发现/资源库/画廊/论坛/个人页 + 详情查看器 + 发帖编辑器
│  ├─ worker.ts               # Hono API + Better Auth + SSR(/p/:id) + sitemap/robots + 边缘缓存
│  ├─ index.css               # 设计变量 + 首页基础样式
│  ├─ forum.css               # 论坛/画廊/详情查看器/弹窗/UI 打磨样式（主要样式表）
│  ├─ community.css           # 资源详情/评论/我的收藏样式
│  └─ legacy-sample.json      # 首屏占位数据（24 条）
├─ migrations/                # 0001 初始 / 0002 多图 / 0003 论坛 / 0004 thumb / 0005 论坛富内容 / 0006 上传限流 / 0007 性能索引
├─ scripts/
│  ├─ build-legacy-import.mjs # 旧站 JSON → D1 导入 SQL
│  └─ import-legacy-d1.mjs    # 应用迁移 + 导入（本地/远程）
├─ public/                    # 静态资源（logo、二维码、favicon、icons）
├─ wrangler.jsonc             # Workers/D1/R2/Assets 配置（dev 用）
└─ cloudflare.config.ts       # cf deploy 配置（与 wrangler.jsonc 保持同步）
```

## API 概览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/health` | 健康检查 |
| GET | `/api/v1/posts` | 资源列表（`limit` `page` `sort` `category` `q` `type`），60s 边缘缓存 |
| GET | `/api/v1/posts/:id` | 资源详情 + 评论 |
| POST | `/api/v1/posts` | 发布资源（需登录，5 次/天） |
| DELETE | `/api/v1/posts/:id` | 删除资源（所有者/管理员） |
| POST | `/api/v1/posts/:id/like` / `favorite` | 点赞 / 收藏（404 校验资源存在） |
| POST | `/api/v1/posts/:id/comments` | 资源评论 |
| GET | `/api/v1/gallery` | 画廊列表（`major` 支持 12 大分类 + `多图`），180s 缓存 |
| GET | `/api/v1/gallery/majors` | 画廊分类计数（含「多图」），180s 缓存 |
| GET | `/api/v1/categories` | 首页主分类计数 |
| GET | `/api/v1/forum/posts` | 论坛帖子列表（`category` `q` `sort`） |
| GET | `/api/v1/forum/posts/:id` | 帖子详情 + 评论 |
| POST | `/api/v1/forum/posts` | 发帖（标签 / 图片 / 投票，需登录，10 次/天） |
| POST | `/api/v1/forum/posts/:id/like` / `vote` / `comments` | 点赞 / 投票 / 评论 |
| POST | `/api/v1/upload` | 图片上传到 R2（需登录，20 张/天） |
| GET | `/api/v1/media/*` | R2 上传图访问 |
| POST | `/api/v1/reports` | 举报（校验资源存在，需登录） |
| GET | `/p/:id` | **SSR 提示词详情页**（OG/Twitter/JSON-LD，边缘缓存 300s） |
| GET | `/sitemap.xml` | 站点地图（边缘缓存 3600s） |
| GET | `/robots.txt` | 爬虫声明 |
| GET | `/api/v1/me/overview` / `favorites` | 个人页汇总 / 收藏 |
| GET/PATCH | `/api/v1/admin/reports` / `/admin/posts/:id/status` | 管理接口（需 `role=admin`） |

## 数据与配置说明

- **D1 迁移**：`npx wrangler d1 migrations apply ai-resource-community --local|--remote --force`
- **`wrangler.jsonc` 与 `cloudflare.config.ts` 的 `run_worker_first` 必须同时修改**（前者 vite dev 生效，后者 `cf deploy` 生效）：目前包含 `/api/*`、`/p/*`、`/sitemap.xml`、`/robots.txt`
- **边缘缓存**：写操作（发帖 / 点赞 / 删除）后会清缓存；列表缓存 TTL 60–180s 内可能短暂滞后
- **时区**：前端统一 `Asia/Hong_Kong`（UTC+8）显示，后端存储 UTC
- **旧站图片**：`r2.qqsrc.com`（只读，旧站 bucket `prompt`）；社区上传在 `ai-resource-community-media`
- **不提交**：`node_modules/`、`.wrangler/`、`.cloudflare/`、`.dev.vars`（真实密钥）、`scripts/import/`（导入 SQL 中间产物）

## 许可与免责

- 代码以学习交流为目的开源；提示词与图片内容仅供学习参考
- AI 生成内容的版权归生成者所有；请勿用于违法违规用途
- 如发现侵权或不良内容，请通过站内「举报此内容」入口反馈
