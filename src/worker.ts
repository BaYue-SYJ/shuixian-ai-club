import { Hono, type Context } from 'hono'
import { betterAuth } from 'better-auth'

type Env = {
  DB: D1Database
  ASSETS: Fetcher
  MEDIA?: R2Bucket
  BETTER_AUTH_SECRET?: string
  BETTER_AUTH_URL?: string
  TURNSTILE_SECRET_KEY?: string
}

type ResourceRow = {
  id: string; legacy_id: number | null; user_id: string | null; type: string; title: string
  content: string; category: string; tags_json: string; cover_image: string | null; images_json?: string
  source_url: string | null; status: string; origin: string; like_count: number; thumb?: string | null
  created_at: string; author?: string; comment_count?: number
}
type ForumPostRow = { id: string; user_id: string; title: string; content: string; category: string; created_at: string; author: string; comment_count: number; tags_json?: string | null; images_json?: string | null; poll_json?: string | null; like_count?: number; user_id_owner?: string }

const app = new Hono<{ Bindings: Env }>()
const authFor = (env: Env, requestOrigin = 'http://localhost:5173') => {
  if (!env.BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is not configured')
  const origin = env.BETTER_AUTH_URL || requestOrigin
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: origin,
    basePath: '/api/v1/auth',
    trustedOrigins: [origin, 'http://localhost:5173', 'http://127.0.0.1:5173'],
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    user: { additionalFields: { role: { type: ['user', 'admin'], defaultValue: 'user', input: false } } },
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    rateLimit: { window: 60, max: 12 },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24 },
  })
}

async function currentUser(env: Env, request: Request) {
  if (!env.BETTER_AUTH_SECRET) return null
  const result = await authFor(env, new URL(request.url).origin).api.getSession({ headers: request.headers })
  return result?.user || null
}

function tagsOf(row: ResourceRow) {
  try { return JSON.parse(row.tags_json) as string[] } catch { return [] }
}

function present(row: ResourceRow) {
  let images: string[] = []
  try { images = JSON.parse(row.images_json || '[]') as string[] } catch { images = [] }
  const mediaUrl = (image: string) => image.startsWith('http') || image.startsWith('/api/') || image.startsWith('data:') ? image : `/api/v1/media/${image}`
  const imageUrl = (image: string) => image.startsWith('http') ? image : row.origin === 'legacy' ? `https://r2.qqsrc.com/${image}` : mediaUrl(image)
  const thumbUrl = (thumb: string) => thumb.startsWith('http') ? thumb : `https://r2.qqsrc.com/${thumb}`
  return {
    id: row.id, legacyId: row.legacy_id, type: row.type, title: row.title,
    content: row.content, category: row.category, tags: tagsOf(row),
    image: row.cover_image ? imageUrl(row.cover_image) : null,
    thumb: row.thumb ? thumbUrl(row.thumb) : null,
    images: images.map(imageUrl),
    sourceUrl: row.source_url, likes: row.like_count, comments: row.comment_count || 0,
    author: row.author || '水仙精选', origin: row.origin, createdAt: row.created_at,
  }
}

async function requireUser(c: Context<{ Bindings: Env }>) {
  const user = await currentUser(c.env, c.req.raw)
  if (!user) return { user: null, response: c.json({ error: '请先登录后再操作' }, 401) }
  return { user, response: null }
}

function sqlText(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/* ============ 边缘缓存（Workers Cache API） ============
   免费、零 D1 行读：把全表统计与首页列表缓存到 Cloudflare 边缘节点。
   写操作（发帖/点赞/收藏/评论/删除）后调用 purgeCache 清掉受影响的前缀缓存，保证数据新鲜。 */
const CACHE_TTL = { short: 60, normal: 180, long: 600 } as const

function cacheKeyOf(request: Request, suffix = '') {
  const url = new URL(request.url)
  url.hash = ''
  return new Request(`${url.origin}${url.pathname}${url.search}${suffix}`, { method: 'GET' })
}

/** 读缓存；miss 时执行 loader 并把 JSON 写入缓存。ttl 秒 */
async function withEdgeCache(c: Context<{ Bindings: Env }>, ttl: number, loader: () => Promise<unknown>, suffix = '') {
  const cache = (caches as unknown as { default: Cache }).default
  const key = cacheKeyOf(c.req.raw, suffix)
  try {
    const hit = await cache.match(key)
    if (hit) {
      const body = await hit.text()
      return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'x-cache': 'HIT' } })
    }
  } catch { /* cache 不可用时直接走 loader */ }
  const data = await loader()
  const body = JSON.stringify(data)
  const response = new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'x-cache': 'MISS' } })
  const toStore = new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${ttl}` } })
  try { await cache.put(key, toStore) } catch { /* 写缓存失败不影响响应 */ }
  return response
}

/** 清理按 URL 前缀匹配的缓存（写操作后调用） */
async function purgeEdgeCache(urls: string[]) {
  const cache = (caches as unknown as { default: Cache }).default
  await Promise.allSettled(urls.map(async url => { await cache.delete(new Request(url, { method: 'GET' })) }))
}
/** 写操作（发帖/点赞/收藏/评论/删除）后统一清：只会命中精确 key；首页/画廊的列表 key 带 query，无法枚举，靠 TTL 60–180s 自然过期 */
async function purgeListCaches(origin: string) {
  await purgeEdgeCache([
    `${origin}/api/v1/categories`,
    `${origin}/api/v1/gallery/majors`,
    `${origin}/api/v1/posts?limit=24&page=1&sort=popular`,
    `${origin}/api/v1/posts?limit=24&page=1&sort=recent`,
  ])
}

app.get('/api/v1/health', c => c.json({ ok: true, service: 'ai-resource-community' }))

app.get('/api/v1/forum/posts', async c => {
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20))
  const page = Math.max(1, Number(c.req.query('page')) || 1)
  const query = sqlText(c.req.query('q'), 100)
  const category = sqlText(c.req.query('category'), 30)
  const where = ["p.status='published'"]
  const values: string[] = []
  if (query) { where.push('(p.title LIKE ? OR p.content LIKE ?)'); values.push(`%${query}%`, `%${query}%`) }
  if (category && category !== '全部') { where.push('p.category=?'); values.push(category) }
  const whereSql = where.join(' AND ')
  const sort = c.req.query('sort') === 'popular' ? 'comment_count DESC, p.like_count DESC, p.created_at DESC' : 'p.created_at DESC'
  const result = await c.env.DB.prepare(`SELECT p.id,p.user_id,p.title,p.content,p.category,p.created_at,p.tags_json,p.images_json,p.poll_json,p.like_count,u.name AS author,(SELECT COUNT(*) FROM forum_comments fc WHERE fc.post_id=p.id AND fc.status='published') AS comment_count FROM forum_posts p JOIN user u ON u.id=p.user_id WHERE ${whereSql} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...values, limit, (page - 1) * limit).all<ForumPostRow>()
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM forum_posts p WHERE ${whereSql}`).bind(...values).first<{ total: number }>()
  return c.json({ items: result.results || [], total: total?.total || 0, page, limit })
})

app.get('/api/v1/forum/posts/:id', async c => {
  const post = await c.env.DB.prepare("SELECT p.id,p.user_id,p.title,p.content,p.category,p.created_at,p.tags_json,p.images_json,p.poll_json,p.like_count,u.name AS author,(SELECT COUNT(*) FROM forum_comments fc WHERE fc.post_id=p.id AND fc.status='published') AS comment_count FROM forum_posts p JOIN user u ON u.id=p.user_id WHERE p.id=? AND p.status='published'").bind(c.req.param('id')).first<ForumPostRow>()
  if (!post) return c.json({ error: '帖子不存在' }, 404)
  const comments = await c.env.DB.prepare("SELECT c.id,c.content,c.created_at,u.name AS author FROM forum_comments c JOIN user u ON u.id=c.user_id WHERE c.post_id=? AND c.status='published' ORDER BY c.created_at ASC LIMIT 100").bind(post.id).all()
  return c.json({ post, comments: comments.results || [] })
})

app.post('/api/v1/forum/posts', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body = await c.req.json<{ title?: string; content?: string; category?: string; tags?: string[]; images?: string[]; poll?: { question?: string; options?: string[] } }>().catch((): { title?: string; content?: string; category?: string; tags?: string[]; images?: string[]; poll?: { question?: string; options?: string[] } } => ({}))
  const title = sqlText(body.title, 120), content = sqlText(body.content, 10000)
  const category = ['提问', '分享', '讨论', '求助', '交流'].includes(body.category || '') ? body.category! : '交流'
  const tags = Array.isArray(body.tags) ? body.tags.map(tag => sqlText(tag, 20)).filter(Boolean).slice(0, 5) : []
  const images = Array.isArray(body.images) ? body.images.map(image => sqlText(image, 300)).filter(Boolean).slice(0, 9) : []
  let poll: { question: string; options: string[] } | null = null
  if (body.poll && sqlText(body.poll.question, 80) && Array.isArray(body.poll.options)) {
    const options = body.poll.options.map(option => sqlText(option, 40)).filter(Boolean).slice(0, 6)
    if (options.length >= 2) poll = { question: sqlText(body.poll.question, 80), options }
  }
  if (title.length < 4 || content.length < 10) return c.json({ error: '标题至少 4 个字，正文至少 10 个字' }, 400)
  const rate = await c.env.DB.prepare("INSERT INTO forum_post_limits(user_id,day,count) VALUES(?,date('now'),1) ON CONFLICT(user_id) DO UPDATE SET day=date('now'),count=CASE WHEN forum_post_limits.day=date('now') THEN forum_post_limits.count+1 ELSE 1 END WHERE forum_post_limits.day<>date('now') OR forum_post_limits.count<10 RETURNING count").bind(auth.user.id).first()
  if (!rate) return c.json({ error: '今天发帖次数已达上限，请明天再来' }, 429)
  const id = crypto.randomUUID()
  await c.env.DB.prepare('INSERT INTO forum_posts(id,user_id,title,content,category,tags_json,images_json,poll_json) VALUES(?,?,?,?,?,?,?,?)').bind(id, auth.user.id, title, content, category, JSON.stringify(tags), JSON.stringify(images), poll ? JSON.stringify(poll) : null).run()
  await purgeListCaches(new URL(c.req.url).origin)
  return c.json({ id }, 201)
})

// 点赞 / 取消点赞（同一用户只记一次）
app.post('/api/v1/forum/posts/:id/like', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM forum_posts WHERE id=? AND status='published'").bind(c.req.param('id')).first()
  if (!exists) return c.json({ error: '帖子不存在' }, 404)
  const existing = await c.env.DB.prepare('SELECT 1 AS yes FROM forum_post_likes WHERE post_id=? AND user_id=?').bind(c.req.param('id'), auth.user.id).first()
  if (existing) {
    await c.env.DB.prepare('DELETE FROM forum_post_likes WHERE post_id=? AND user_id=?').bind(c.req.param('id'), auth.user.id).run()
    await c.env.DB.prepare('UPDATE forum_posts SET like_count=MAX(0,like_count-1) WHERE id=?').bind(c.req.param('id')).run()
    return c.json({ liked: false })
  }
  await c.env.DB.prepare('INSERT INTO forum_post_likes(post_id,user_id) VALUES(?,?)').bind(c.req.param('id'), auth.user.id).run()
  await c.env.DB.prepare('UPDATE forum_posts SET like_count=like_count+1 WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ liked: true })
})

// 投票：每个用户一票，可改投
app.post('/api/v1/forum/posts/:id/vote', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body = await c.req.json<{ option?: number }>().catch((): { option?: number } => ({}))
  const option = Number(body.option)
  const post = await c.env.DB.prepare("SELECT poll_json FROM forum_posts WHERE id=? AND status='published'").bind(c.req.param('id')).first<{ poll_json: string | null }>()
  if (!post || !post.poll_json) return c.json({ error: '帖子没有投票' }, 404)
  let poll: { question: string; options: string[] }
  try { poll = JSON.parse(post.poll_json) } catch { return c.json({ error: '投票数据异常' }, 400) }
  if (!Number.isInteger(option) || option < 0 || option >= poll.options.length) return c.json({ error: '选项无效' }, 400)
  await c.env.DB.prepare('INSERT INTO forum_poll_votes(post_id,user_id,option_index) VALUES(?,?,?) ON CONFLICT(post_id,user_id) DO UPDATE SET option_index=excluded.option_index').bind(c.req.param('id'), auth.user.id, option).run()
  const votes = await c.env.DB.prepare('SELECT option_index AS option, COUNT(*) AS count FROM forum_poll_votes WHERE post_id=? GROUP BY option_index').bind(c.req.param('id')).all<{ option: number; count: number }>()
  return c.json({ votes: votes.results || [] })
})

app.get('/api/v1/forum/posts/:id/votes', async c => {
  const votes = await c.env.DB.prepare('SELECT option_index AS option, COUNT(*) AS count FROM forum_poll_votes WHERE post_id=? GROUP BY option_index').bind(c.req.param('id')).all<{ option: number; count: number }>()
  return c.json({ votes: votes.results || [] })
})

app.post('/api/v1/forum/posts/:id/comments', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body = await c.req.json<{ content?: string }>().catch((): { content?: string } => ({}))
  const content = sqlText(body.content, 2000)
  if (content.length < 2) return c.json({ error: '评论至少需要 2 个字' }, 400)
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM forum_posts WHERE id=? AND status='published'").bind(c.req.param('id')).first()
  if (!exists) return c.json({ error: '帖子不存在' }, 404)
  const rate = await c.env.DB.prepare("INSERT INTO forum_comment_limits(user_id,day,count) VALUES(?,date('now'),1) ON CONFLICT(user_id) DO UPDATE SET day=date('now'),count=CASE WHEN forum_comment_limits.day=date('now') THEN forum_comment_limits.count+1 ELSE 1 END WHERE forum_comment_limits.day<>date('now') OR forum_comment_limits.count<60 RETURNING count").bind(auth.user.id).first()
  if (!rate) return c.json({ error: '今天评论次数已达上限，请明天再来' }, 429)
  const id = crypto.randomUUID()
  await c.env.DB.prepare('INSERT INTO forum_comments(id,post_id,user_id,content) VALUES(?,?,?,?)').bind(id, c.req.param('id'), auth.user.id, content).run()
  return c.json({ id }, 201)
})

app.get('/api/v1/auth/me', async c => {
  try {
    const user = await currentUser(c.env, c.req.raw)
    return c.json({ user: user ? { id: user.id, name: user.name, email: user.email, role: user.role || 'user' } : null })
  } catch { return c.json({ user: null }) }
})

app.on(['GET', 'POST'], '/api/v1/auth/*', c => authFor(c.env, new URL(c.req.url).origin).handler(c.req.raw))

/* 旧站 12 个提示词大分类（含子分类归属；与首页筛选共用同一份映射） */
const LEGACY_MAJORS: { group: string; cats: string[] }[] = [
  { group: '动漫二次元', cats: ['动漫or二次元', '可爱动漫', '角色板or三视图', '复古动漫', '动漫个人海报', '其他动漫', '动漫', '二次元动漫美女', '日漫艺术创作', '动漫插画', '漫画'] },
  { group: '海报广告', cats: ['城市海报', '东方文字海报', '饮料甜品海报', '艺术女性海报', '电影封面', '9宫格', '文字+人物海报', '体育海报', '商业海报', '运动海报', '多文字海报', '新媒体海报'] },
  { group: '人物写真', cats: ['高端女性杂志', '高端男性杂志', '人物背景', '男性', '纯人物摄影', '时尚摄影', '古风女生', '证件照', '情侣合照', '多人合照', '真人日漫'] },
  { group: '插画艺术', cats: ['中国古代', '书画作品', '人or物拆解', '复古报纸', '手工剪纸', '手绘人物涂鸦插画', '手绘标注', '撕纸照片框', '极简女生插画', '构成主义', '油画or水彩', '治愈风格', '涂鸦影子', '涂鸦画'] },
  { group: '（大凶）', cats: ['大凶美女', '不漏诱惑', '多图大凶', '媚眼诱惑', '二次元大凶美女', '古风大凶美女'] },
  { group: 'SeeDream 5.0 Pro', cats: ['SeeDream 5.0 Pro'] },
  { group: '随手拍', cats: ['随手拍'] },
  { group: '游戏', cats: ['游戏', '原神', '英雄联盟', '高达', '卡牌栅格'] },
  { group: '车辆机械3D', cats: ['3D', '汽车拆解', '车'] },
  { group: '建筑空间场景', cats: ['建筑or空间'] },
  { group: '产品电商', cats: ['冰箱贴', '女性产品海报', '电子产品海报', '美食产品海报', '餐饮产品设计'] },
  { group: '其他/未归类', cats: ['其他/未归类', '动物', '手写体', '搞怪', '旅游攻略', '直播画面', '美甲', '腿比命长系列', '表情包', 'logo'] },
]

app.get('/api/v1/gallery/majors', async c => withEdgeCache(c, CACHE_TTL.normal, async () => {
  const rows = await c.env.DB.prepare("SELECT category, COUNT(*) AS count FROM resources WHERE status = 'published' AND cover_image IS NOT NULL AND cover_image <> '' GROUP BY category").all<{ category: string; count: number }>()
  const counts: Record<string, number> = {}
  for (const row of rows.results || []) counts[row.category] = Number(row.count) || 0
  const multi = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM resources WHERE status = 'published' AND cover_image IS NOT NULL AND cover_image <> '' AND json_array_length(images_json) > 1").first<{ count: number }>()
  const items = [{ group: '多图', count: Number(multi?.count) || 0 }, ...LEGACY_MAJORS.map(entry => ({ group: entry.group, count: entry.cats.reduce((sum, name) => sum + (counts[name] || 0), 0) }))]
  return { items }
}))

app.get('/api/v1/gallery', async c => withEdgeCache(c, CACHE_TTL.normal, async () => {
  const limit = Math.min(60, Math.max(1, Number(c.req.query('limit')) || 24))
  const page = Math.max(1, Number(c.req.query('page')) || 1)
  const offset = (page - 1) * limit
  const major = sqlText(c.req.query('major'), 40)
  const isMulti = major === '多图'
  const majorEntry = !isMulti && major ? LEGACY_MAJORS.find(entry => entry.group === major) : undefined
  const majorWhere = isMulti ? ' AND json_array_length(images_json) > 1' : majorEntry ? ` AND category IN (${majorEntry.cats.map(() => '?').join(',')})` : ''
  const majorValues = majorEntry ? majorEntry.cats : []
  const rows = await c.env.DB.prepare(`SELECT id, title, cover_image, thumb, category, like_count, origin FROM resources WHERE status = 'published' AND cover_image IS NOT NULL AND cover_image <> ''${majorWhere} ORDER BY (origin = 'legacy') DESC, like_count DESC, created_at DESC LIMIT ? OFFSET ?`).bind(...majorValues, limit, offset).all<{ id: string; title: string; cover_image: string; thumb: string | null; category: string; like_count: number; origin: string }>()
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM resources WHERE status = 'published' AND cover_image IS NOT NULL AND cover_image <> ''${majorWhere}`).bind(...majorValues).first<{ total: number }>()
  const items = (rows.results || []).map(row => ({
    id: row.id, title: row.title, category: row.category, likes: row.like_count,
    image: row.cover_image.startsWith('http') ? row.cover_image : row.origin === 'legacy' ? `https://r2.qqsrc.com/${row.cover_image}` : row.cover_image.startsWith('/api/') ? row.cover_image : `/api/v1/media/${row.cover_image}`,
    thumb: row.thumb ? (row.thumb.startsWith('http') ? row.thumb : `https://r2.qqsrc.com/${row.thumb}`) : null,
    origin: row.origin,
  }))
  return { items, total: total?.total || 0, page, limit }
}))

/* 主分类（顶部筛选栏）← 旧站 categories.json 的 major 分组（成员按 major 字段精确归属，合计 6,551）：
   动漫二次元 1221 / 海报广告 1064 / 人物写真 1030 / （大凶）853 / SeeDream 5.0 Pro 766 / 随手拍 557 /
   插画艺术 465 / 其他/未归类 199 / 产品电商 137 / 车辆机械3D 107 / 游戏 88 / 建筑空间场景 64
   每个子分类只归一个主分类；未归类 = 大凶（853）+ SeeDream（766）+ 其他/未归类（199） */
const MAJOR_CATEGORIES: Record<string, string[]> = {
  '角色与动漫': ['动漫or二次元', '可爱动漫', '角色板or三视图', '复古动漫', '动漫个人海报', '其他动漫', '动漫', '二次元动漫美女', '日漫艺术创作', '原神', '英雄联盟', '高达', '游戏', '卡牌栅格'],
  '海报与版式': ['海报广告', '城市海报', '东方文字海报', '饮料甜品海报', '艺术女性海报', '电影封面', '9宫格', '文字+人物海报', '体育海报', '商业海报', '运动海报', '多文字海报', '新媒体海报'],
  '人像摄影': ['人物写真', '高端女性杂志', '高端男性杂志', '人物背景', '男性', '纯人物摄影', '时尚摄影', '古风女生', '证件照', '情侣合照', '多人合照', '真人日漫', '随手拍'],
  '插画与绘画': ['插画艺术', '中国古代', '书画作品', '人or物拆解', '复古报纸', '手工剪纸', '手绘人物涂鸦插画', '手绘标注', '撕纸照片框', '极简女生插画', '构成主义', '油画or水彩', '治愈风格', '涂鸦影子', '涂鸦画', '动漫插画', '漫画'],
  '界面·标识·字体': ['logo', '手写体'],
  '商业产品与餐饮': ['产品电商', '冰箱贴', '女性产品海报', '电子产品海报', '美食产品海报', '餐饮产品设计'],
  '信息图与多格': ['信息图与多格', '直播画面'],
  '图像改造与一致性': ['图像改造与一致性'],
  '场景·建筑·3D': ['建筑or空间', '车辆机械3D', '3D', '汽车拆解', '车'],
  '未归类': ['其他/未归类', '动物', '搞怪', '旅游攻略', '美甲', '腿比命长系列', '表情包', '大凶美女', '不漏诱惑', '多图大凶', '媚眼诱惑', '二次元大凶美女', '古风大凶美女', 'SeeDream 5.0 Pro'],
}

app.get('/api/v1/categories', async c => withEdgeCache(c, CACHE_TTL.normal, async () => {
  const rows = await c.env.DB.prepare("SELECT category, COUNT(*) AS count FROM resources WHERE status = 'published' GROUP BY category").all<{ category: string; count: number }>()
  const counts: Record<string, number> = {}
  let total = 0
  for (const row of rows.results || []) {
    const n = Number(row.count) || 0
    counts[row.category] = (counts[row.category] || 0) + n
    total += n
  }
  const majorByCategory: Record<string, string> = {}
  for (const [major, list] of Object.entries(MAJOR_CATEGORIES)) for (const name of list) if (!majorByCategory[name]) majorByCategory[name] = major
  const grouped: Record<string, number> = { 全部资源: total }
  for (const [name, n] of Object.entries(counts)) {
    const major = majorByCategory[name]
    if (major) grouped[major] = (grouped[major] || 0) + n
  }
  return { total, items: Object.entries(grouped).map(([group, count]) => ({ group, count })), categories: counts }
}))

app.get('/api/v1/posts', async c => withEdgeCache(c, CACHE_TTL.short, async () => {
  const limit = Math.min(48, Math.max(1, Number(c.req.query('limit')) || 24))
  const page = Math.max(1, Number(c.req.query('page')) || 1)
  const offset = (page - 1) * limit
  const query = sqlText(c.req.query('q'), 120)
  const category = sqlText(c.req.query('category'), 60)
  const type = ['prompt', 'tool', 'workflow', 'tutorial'].includes(c.req.query('type') || '') ? c.req.query('type')! : ''
  const sort = c.req.query('sort') === 'popular' ? 'r.like_count DESC, r.created_at DESC' : "(r.origin = 'legacy') ASC, r.created_at DESC, r.rowid DESC"
  const conditions = ["r.status = 'published'"]
  const values: (string | number | string[])[] = []
  if (query) {
    // FTS5 全文索引（resources_fts）代替四列 LIKE 全表扫描；词内前缀匹配，中文按字 token
    const ftsQuery = query.split(/\s+/).filter(Boolean).map(term => `"${term.replace(/"/g, '""')}"*`).join(' AND ')
    conditions.push('r.id IN (SELECT resource_id FROM resources_fts WHERE resources_fts MATCH ?)')
    values.push([ftsQuery])
  }
  if (category && category !== '全部资源') {
    const list = MAJOR_CATEGORIES[category]
    if (list) { conditions.push(`r.category IN (${list.map(() => '?').join(',')})`); values.push([...list]) }
    else { conditions.push('(r.category = ? OR r.tags_json LIKE ?)'); values.push([category, `%${category}%`]) }
  }
  if (type) { conditions.push('r.type = ?'); values.push([type]) }
  const where = conditions.join(' AND ')
  const rows = await c.env.DB.prepare(`SELECT r.*, COALESCE(u.name, CASE WHEN r.origin='legacy' THEN '水仙精选' ELSE '社区创作者' END) AS author, (SELECT COUNT(*) FROM comments cm WHERE cm.resource_id=r.id AND cm.status='published') AS comment_count FROM resources r LEFT JOIN user u ON u.id=r.user_id WHERE ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...values.flat(), limit, offset).all<ResourceRow>()
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM resources r WHERE ${where}`).bind(...values.flat()).first<{ total: number }>()
  return { items: (rows.results || []).map(present), total: count?.total || 0, page, limit }
}))

app.get('/api/v1/posts/:id', async c => {
  const row = await c.env.DB.prepare("SELECT r.*, COALESCE(u.name, CASE WHEN r.origin='legacy' THEN '水仙精选' ELSE '社区创作者' END) AS author, (SELECT COUNT(*) FROM comments cm WHERE cm.resource_id=r.id AND cm.status='published') AS comment_count FROM resources r LEFT JOIN user u ON u.id=r.user_id WHERE r.id=? AND r.status='published'").bind(c.req.param('id')).first<ResourceRow>()
  if (!row) return c.json({ error: '资源不存在' }, 404)
  const comments = await c.env.DB.prepare("SELECT c.id, c.content, c.created_at AS createdAt, u.id AS userId, u.name AS author FROM comments c JOIN user u ON u.id=c.user_id WHERE c.resource_id=? AND c.status='published' ORDER BY c.created_at ASC LIMIT 100").bind(row.id).all()
  return c.json({ item: present(row), comments: comments.results || [] })
})

app.post('/api/v1/posts', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}))
  const title = sqlText(body.title, 120)
  const content = sqlText(body.content, 30000)
  const category = sqlText(body.category, 60)
  const type = ['prompt', 'tool', 'workflow', 'tutorial'].includes(String(body.type)) ? String(body.type) : 'prompt'
  const tags = Array.isArray(body.tags) ? body.tags.slice(0, 10).map(tag => sqlText(tag, 32)).filter(Boolean) : []
  const image = sqlText(body.image, 300)
  const images = Array.isArray(body.images) ? body.images.slice(0, 20).map(value => sqlText(value, 300)).filter(Boolean) : []
  const sourceUrl = sqlText(body.sourceUrl, 500)
  if (title.length < 3 || content.length < 12 || !category) return c.json({ error: '请填写标题、分类和至少 12 个字的内容' }, 400)
  if (sourceUrl && !/^https:\/\//i.test(sourceUrl)) return c.json({ error: '资源链接必须使用 HTTPS' }, 400)
  const id = crypto.randomUUID()
  const rate = await c.env.DB.prepare("INSERT INTO user_post_limits(user_id, day, count) VALUES(?, date('now'), 1) ON CONFLICT(user_id) DO UPDATE SET day=date('now'), count=CASE WHEN user_post_limits.day=date('now') THEN user_post_limits.count+1 ELSE 1 END WHERE user_post_limits.day<>date('now') OR user_post_limits.count<5 RETURNING count").bind(auth.user.id).first<{ count: number }>()
  if (!rate) return c.json({ error: '每天最多发布 5 条资源，请明天再来' }, 429)
  await c.env.DB.prepare("INSERT INTO resources(id,user_id,type,title,content,category,tags_json,cover_image,images_json,source_url,status,origin) VALUES(?,?,?,?,?,?,?,?,?,?,'published','community')").bind(id, auth.user.id, type, title, content, category, JSON.stringify(tags), image || null, JSON.stringify(images), sourceUrl || null).run()
  await c.env.DB.prepare('INSERT INTO resources_fts(resource_id,title,content,category,tags) VALUES(?,?,?,?,?)').bind(id, title, content, category, tags.join(' ')).run()
  return c.json({ id }, 201)
})

app.delete('/api/v1/posts/:id', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT id, user_id, origin FROM resources WHERE id=?').bind(id).first<{ id: string; user_id: string | null; origin: string }>()
  if (!row) return c.json({ error: '资源不存在' }, 404)
  const isOwner = row.user_id === auth.user.id
  const isAdmin = auth.user.role === 'admin'
  if (!isOwner && !isAdmin) return c.json({ error: '只能删除自己发布的资源' }, 403)
  if (row.origin === 'legacy' && !isAdmin) return c.json({ error: '精选资源不可删除' }, 403)
  await c.env.DB.prepare('DELETE FROM resources_fts WHERE resource_id=?').bind(id).run().catch(() => undefined)
  await c.env.DB.prepare('DELETE FROM resources WHERE id=?').bind(id).run()
  await purgeListCaches(new URL(c.req.url).origin)
  return c.json({ deleted: true })
})

app.post('/api/v1/posts/:id/like', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const id = c.req.param('id')
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM resources WHERE id=? AND status='published'").bind(id).first()
  if (!exists) return c.json({ error: '资源不存在' }, 404)
  const deleted = await c.env.DB.prepare('DELETE FROM likes WHERE user_id=? AND resource_id=?').bind(auth.user.id, id).run()
  if (deleted.meta.changes) await c.env.DB.prepare('UPDATE resources SET like_count=MAX(0,like_count-1) WHERE id=?').bind(id).run()
  else {
    const inserted = await c.env.DB.prepare('INSERT OR IGNORE INTO likes(user_id,resource_id) VALUES(?,?)').bind(auth.user.id, id).run()
    if (!inserted.meta.changes) return c.json({ liked: true })
    await c.env.DB.prepare('UPDATE resources SET like_count=like_count+1 WHERE id=?').bind(id).run()
  }
  const liked = await c.env.DB.prepare('SELECT 1 AS yes FROM likes WHERE user_id=? AND resource_id=?').bind(auth.user.id, id).first()
  await purgeListCaches(new URL(c.req.url).origin)
  return c.json({ liked: Boolean(liked) })
})

app.post('/api/v1/posts/:id/favorite', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const id = c.req.param('id')
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM resources WHERE id=? AND status='published'").bind(id).first()
  if (!exists) return c.json({ error: '资源不存在' }, 404)
  const deleted = await c.env.DB.prepare('DELETE FROM favorites WHERE user_id=? AND resource_id=?').bind(auth.user.id, id).run()
  if (deleted.meta.changes) return c.json({ favorite: false })
  await c.env.DB.prepare('INSERT OR IGNORE INTO favorites(user_id,resource_id) VALUES(?,?)').bind(auth.user.id, id).run()
  return c.json({ favorite: true })
})

app.get('/api/v1/me/favorites', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const result = await c.env.DB.prepare("SELECT r.*, COALESCE(u.name, '社区创作者') AS author FROM favorites f JOIN resources r ON r.id=f.resource_id LEFT JOIN user u ON u.id=r.user_id WHERE f.user_id=? AND r.status='published' ORDER BY f.created_at DESC LIMIT 100").bind(auth.user.id).all<ResourceRow>()
  return c.json({ items: (result.results || []).map(present) })
})

app.get('/api/v1/me/overview', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const [resources, discussions] = await Promise.all([
    c.env.DB.prepare("SELECT r.*, COALESCE(u.name, '社区创作者') AS author, (SELECT COUNT(*) FROM comments cm WHERE cm.resource_id=r.id AND cm.status='published') AS comment_count FROM resources r LEFT JOIN user u ON u.id=r.user_id WHERE r.user_id=? AND r.status='published' ORDER BY r.created_at DESC LIMIT 100").bind(auth.user.id).all<ResourceRow>(),
    c.env.DB.prepare("SELECT p.id,p.user_id,p.title,p.content,p.category,p.created_at,u.name AS author,(SELECT COUNT(*) FROM forum_comments fc WHERE fc.post_id=p.id AND fc.status='published') AS comment_count FROM forum_posts p JOIN user u ON u.id=p.user_id WHERE p.user_id=? AND p.status='published' ORDER BY p.created_at DESC LIMIT 100").bind(auth.user.id).all<ForumPostRow>()
  ])
  return c.json({ user: { id: auth.user.id, name: auth.user.name, email: auth.user.email }, resources: (resources.results || []).map(present), discussions: discussions.results || [] })
})

app.post('/api/v1/posts/:id/comments', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body = await c.req.json<{ content?: string; parentId?: string }>().catch((): { content?: string; parentId?: string } => ({}))
  const content = sqlText(body.content, 2000)
  if (content.length < 2) return c.json({ error: '评论至少需要 2 个字' }, 400)
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM resources WHERE id=? AND status='published'").bind(c.req.param('id')).first()
  if (!exists) return c.json({ error: '资源不存在' }, 404)
  const id = crypto.randomUUID()
  await c.env.DB.prepare("INSERT INTO comments(id,resource_id,user_id,parent_id,content) VALUES(?,?,?,?,?)").bind(id, c.req.param('id'), auth.user.id, body.parentId || null, content).run()
  return c.json({ id }, 201)
})

app.post('/api/v1/reports', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  const body = await c.req.json<{ resourceId?: string; reason?: string }>().catch((): { resourceId?: string; reason?: string } => ({}))
  const reason = sqlText(body.reason, 500)
  if (!body.resourceId || reason.length < 4) return c.json({ error: '请选择举报原因' }, 400)
  const exists = await c.env.DB.prepare("SELECT 1 AS yes FROM resources WHERE id=? AND status='published'").bind(body.resourceId).first()
  if (!exists) return c.json({ error: '资源不存在' }, 404)
  await c.env.DB.prepare('INSERT INTO reports(id,resource_id,user_id,reason) VALUES(?,?,?,?)').bind(crypto.randomUUID(), body.resourceId, auth.user.id, reason).run()
  return c.json({ received: true }, 201)
})

app.post('/api/v1/upload', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  if (!c.env.MEDIA) return c.json({ error: '图片存储尚未配置' }, 503)
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) return c.json({ error: '请选择图片' }, 400)
  if (file.size > 5 * 1024 * 1024) return c.json({ error: '图片不能超过 5 MB' }, 413)
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[file.type]
  if (!ext) return c.json({ error: '仅支持 JPG、PNG、WebP 或 GIF 图片' }, 415)
  // 每天最多上传 20 张，避免单个账号刷爆 R2 免费额度
  const rate = await c.env.DB.prepare("INSERT INTO upload_limits(user_id,day,count) VALUES(?,date('now'),1) ON CONFLICT(user_id) DO UPDATE SET day=date('now'),count=CASE WHEN upload_limits.day=date('now') THEN upload_limits.count+1 ELSE 1 END WHERE upload_limits.day<>date('now') OR upload_limits.count<20 RETURNING count").bind(auth.user.id).first<{ count: number }>()
  if (!rate) return c.json({ error: '今天上传图片次数已达上限，请明天再来' }, 429)
  const key = `uploads/${auth.user.id}/${crypto.randomUUID()}.${ext}`
  await c.env.MEDIA.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' } })
  return c.json({ key, url: `/api/v1/media/${key}` }, 201)
})

app.get('/api/v1/media/*', async c => {
  if (!c.env.MEDIA) return c.notFound()
  const key = c.req.path.slice('/api/v1/media/'.length)
  if (!key || key.includes('..') || !key.startsWith('uploads/')) return c.notFound()
  const object = await c.env.MEDIA.get(key)
  if (!object) return c.notFound()
  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  return new Response(object.body, { headers })
})

app.get('/api/v1/admin/reports', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  if (auth.user.role !== 'admin') return c.json({ error: '无权访问' }, 403)
  const result = await c.env.DB.prepare("SELECT rp.*, r.title, u.name AS reporter FROM reports rp JOIN resources r ON r.id=rp.resource_id LEFT JOIN user u ON u.id=rp.user_id WHERE rp.status='open' ORDER BY rp.created_at ASC LIMIT 100").all()
  return c.json({ items: result.results || [] })
})

app.patch('/api/v1/admin/posts/:id/status', async c => {
  const auth = await requireUser(c)
  if (!auth.user) return auth.response
  if (auth.user.role !== 'admin') return c.json({ error: '无权访问' }, 403)
  const body = await c.req.json<{ status?: string }>().catch((): { status?: string } => ({}))
  const status = ['published', 'hidden', 'pending'].includes(body.status || '') ? body.status : null
  if (!status) return c.json({ error: '状态无效' }, 400)
  await c.env.DB.prepare('UPDATE resources SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(status, c.req.param('id')).run()
  return c.json({ updated: true })
})

/* ============ /p/:id 详情页预渲染（SSR HTML + OG/Twitter 分享卡片） ============ */
const SITE_URL = 'https://prompts.qqsrc.com'
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string))

function absoluteImage(image: string | null | undefined, origin: string) {
  if (!image) return ''
  if (image.startsWith('http')) return image
  if (image.startsWith('/api/')) return origin + image
  if (image.startsWith('thumb') || image.startsWith('images/')) return `https://r2.qqsrc.com/${image}`
  return `${origin}/api/v1/media/${image}`
}

function renderPromptPage(row: { id: string; legacy_id: number | null; title: string; content: string; category: string; tags_json: string; cover_image: string | null; thumb: string | null; origin: string; like_count: number; source_url: string | null }, origin: string) {
  const title = `${row.title} · ${row.category} · 水仙的AI栖地`
  const desc = String(row.content || '').replace(/\s+/g, ' ').trim().slice(0, 150)
  const image = absoluteImage(row.thumb || row.cover_image, origin)
  const tags = (() => { try { return JSON.parse(row.tags_json || '[]') as string[] } catch { return [] } })()
  const keywords = [row.category, ...tags].filter(Boolean).join(', ')
  const canonical = `${SITE_URL}/p/${row.id}`
  const appUrl = `/?prompt=${encodeURIComponent(row.id)}`
  const jsonLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'CreativeWork', name: row.title, description: desc, image: image ? [image] : undefined, keywords, genre: row.category, inLanguage: 'zh-CN', isPartOf: { '@type': 'WebSite', name: '水仙的AI栖地', url: SITE_URL } })
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}"/>
<meta name="keywords" content="${escapeHtml(keywords)}"/>
<meta name="theme-color" content="#fbfaf7"/>
<link rel="canonical" href="${escapeHtml(canonical)}"/>
<meta property="og:type" content="article"/>
<meta property="og:site_name" content="水仙的AI栖地"/>
<meta property="og:title" content="${escapeHtml(title)}"/>
<meta property="og:description" content="${escapeHtml(desc)}"/>
<meta property="og:url" content="${escapeHtml(canonical)}"/>
${image ? `<meta property="og:image" content="${escapeHtml(image)}"/>` : ''}
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${escapeHtml(title)}"/>
<meta name="twitter:description" content="${escapeHtml(desc)}"/>
${image ? `<meta name="twitter:image" content="${escapeHtml(image)}"/>` : ''}
<script type="application/ld+json">${jsonLd.replace(/</g, '\\u003c')}</script>
<style>body{margin:0;background:#f7f6f3;color:#16302f;font-family:"PingFang SC","Noto Sans SC",system-ui,sans-serif;line-height:1.7}.wrap{max-width:780px;margin:0 auto;padding:28px 18px 60px}header{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}.brand{font-weight:800;color:#111}.back{color:#1f6a85;text-decoration:none;font-size:13px}.card{background:#fff;border:1px solid #e8ecec;border-radius:16px;overflow:hidden;box-shadow:0 10px 30px rgba(22,48,47,.06)}.card img{display:block;width:100%;max-height:70vh;object-fit:contain;background:#111}.body{padding:22px 24px}.cat{display:inline-block;font-size:11px;letter-spacing:.06em;color:#1f6a85;background:#eaf6f9;border-radius:999px;padding:3px 9px}.h1{font-size:26px;line-height:1.35;margin:10px 0 8px;font-weight:800}.meta{color:#8a959c;font-size:12px;margin-bottom:14px}.prompt{white-space:pre-wrap;word-break:break-word;background:#f7f6f3;border-radius:10px;padding:14px 16px;font-size:14px;color:#2b3a42;max-height:360px;overflow:auto}.cta{display:inline-block;margin-top:16px;background:#2c8cab;color:#fff;border-radius:10px;padding:11px 18px;font-weight:700;text-decoration:none}.foot{margin-top:22px;color:#9aa29c;font-size:12px;text-align:center}.tags{margin:10px 0 0;display:flex;flex-wrap:wrap;gap:6px}.tags a{font-size:12px;color:#1f6a85;background:#eaf6f9;border-radius:999px;padding:3px 9px;text-decoration:none}</style>
</head><body><div class="wrap">
<header><span class="brand">水仙的AI栖地</span><a class="back" href="/">← 返回首页</a></header>
<article class="card">
${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(row.title)}" loading="eager"/>` : ''}
<div class="body"><span class="cat">${escapeHtml(row.category)}</span><h1 class="h1">${escapeHtml(row.title)}</h1>
<div class="meta">${row.origin === 'legacy' ? `水仙精选${row.legacy_id ? ` · 原提示词 #${row.legacy_id}` : ''}` : '社区创作者'}</div>
<div class="prompt">${escapeHtml(row.content)}</div>
<div class="tags">${tags.slice(0, 5).map(tag => `<a href="/">#${escapeHtml(tag)}</a>`).join('')}</div>
<a class="cta" href="${escapeHtml(appUrl)}">在画廊中查看此提示词 →</a></div></article>
<div class="foot">内容仅供学习参考 · AI 生成内容版权归生成者所有</div>
</div></body></html>`
}

app.get('/p/:id', async c => {
  const origin = new URL(c.req.url).origin
  const cache = (caches as unknown as { default: Cache }).default
  const key = new Request(`${origin}/p/${c.req.param('id')}`, { method: 'GET' })
  try {
    const hit = await cache.match(key)
    if (hit) return hit
  } catch { /* ignore */ }
  const row = await c.env.DB.prepare("SELECT id, legacy_id, title, content, category, tags_json, cover_image, thumb, origin, like_count, source_url FROM resources WHERE id=? AND status='published'").bind(c.req.param('id')).first<{ id: string; legacy_id: number | null; title: string; content: string; category: string; tags_json: string; cover_image: string | null; thumb: string | null; origin: string; like_count: number; source_url: string | null }>()
  if (!row) return c.redirect('/', 302)
  const html = renderPromptPage(row, origin)
  const response = c.html(html, 200)
  try { await cache.put(key, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } })) } catch { /* ignore */ }
  return response
})

// sitemap 走边缘缓存（否则每次抓取都会全表读 6551 行，爬虫一多就打爆 D1 每日 5M row read）
app.get('/sitemap.xml', async c => {
  const cache = (caches as unknown as { default: Cache }).default
  const key = new Request(`${SITE_URL}/sitemap.xml`, { method: 'GET' })
  try {
    const hit = await cache.match(key)
    if (hit) return hit
  } catch { /* cache 不可用时直接生成 */ }
  const rows = await c.env.DB.prepare("SELECT id FROM resources WHERE status='published' ORDER BY created_at DESC LIMIT 20000").all<{ id: string }>()
  const urls = ['/', ...rows.results?.map(row => `/p/${row.id}`) || []]
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<url><loc>${SITE_URL}${u}</loc></url>`).join('')}</urlset>`
  const response = new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } })
  try { await cache.put(key, response.clone()) } catch { /* ignore */ }
  return response
})

app.get('/robots.txt', c => c.text(`User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`, 200, { 'content-type': 'text/plain; charset=utf-8' }))

app.all('*', c => c.env.ASSETS.fetch(c.req.raw))
app.notFound(c => c.json({ error: 'not found' }, 404))

export default app
