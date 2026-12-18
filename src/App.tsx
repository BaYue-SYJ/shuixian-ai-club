import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import legacySample from './legacy-sample.json'
import type { FormEvent } from 'react'

type Resource = { id: string; title: string; content: string; category: string; group?: string; image?: string; thumb?: string | null; images?: string[]; tags: string[]; likes: number; author?: string; type?: string; legacyId?: number; origin?: string; createdAt?: string }
type CommunityUser = { id?: string; name: string; email?: string }
type MyDiscussion = { id: string; title: string; content: string; category: string; created_at: string; author: string; comment_count: number }

const R2_BASE = 'https://r2.qqsrc.com'

/** 旧站图片链路：images/<dir>/<name>.<ext> → thumbs/<dir>/<name>.webp（副图没有 thumb 字段，按此规则派生） */
function toThumbUrl(url: string) {
  if (!url) return url
  const legacy = url.startsWith(`${R2_BASE}/images/`)
  if (legacy) return `${R2_BASE}/thumbs/${url.slice(`${R2_BASE}/images/`.length).replace(/\.[^.]+$/, '.webp')}`
  if (url.startsWith(`${R2_BASE}/thumbs/`)) return url
  return url
}

/** 与旧站 imageList() 对齐：images 里若缺首图（cover）则补到最前 */
function imageListOf(resource: Pick<Resource, 'image' | 'images'>) {
  const arr = Array.isArray(resource.images) ? resource.images.filter(Boolean) : []
  if (arr.length && resource.image && arr.indexOf(resource.image) < 0) arr.unshift(resource.image)
  if (!arr.length && resource.image) arr.push(resource.image)
  return arr
}

function thumbOf(resource: Pick<Resource, 'image' | 'images' | 'thumb'>, url: string, primary: boolean) {
  if (primary && resource.thumb) return resource.thumb
  return toThumbUrl(url)
}

const HKT_TZ = 'Asia/Hong_Kong'

/**
 * 把后端返回的 UTC 时间（SQLite CURRENT_TIMESTAMP 无时区后缀）按中国香港时区（UTC+8）格式化。
 * 无时区后缀的字符串补 "Z" 视为 UTC，避免被浏览器按本地时区二次偏移。
 */
function parseServerDate(value: string | undefined | null): Date | null {
  if (!value) return null
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value.replace(' ', 'T')}Z`
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}
function fmtTime(value: string | undefined | null) {
  const date = parseServerDate(value)
  if (!date) return ''
  return date.toLocaleString('zh-CN', { timeZone: HKT_TZ, hour12: false })
}
function fmtDate(value: string | undefined | null) {
  const date = parseServerDate(value)
  if (!date) return ''
  return date.toLocaleDateString('zh-CN', { timeZone: HKT_TZ })
}

const demo = legacySample as Resource[]

function safeGetItem(key: string) {
  try { return window.localStorage.getItem(key) } catch { return null }
}
function safeSetItem(key: string, value: string) {
  try { window.localStorage.setItem(key, value) } catch { /* 隐私模式 / 禁用存储时忽略 */ }
}

const SHARE_BASE = 'https://prompts.qqsrc.com'

/** 复制分享链接：真实可爬的预渲染详情页 /p/<id>（含 OG 卡片） */
async function copyShareLink(id: string, notify: (message: string) => void) {
  const url = `${SHARE_BASE}/p/${encodeURIComponent(id)}`
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url)
    else {
      const textarea = document.createElement('textarea')
      textarea.value = url
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      textarea.remove()
    }
    notify('分享链接已复制')
  } catch {
    notify('复制失败，请手动复制：' + url)
  }
  window.setTimeout(() => notify(''), 2200)
}

const NSFW_CATEGORIES = ['（大凶）', '大凶美女', '古风大凶美女', '二次元大凶美女', '多图大凶', '不漏诱惑', '媚眼诱惑']
const filterCategories = ['全部资源', '海报与版式', '人像摄影', '角色与动漫', '插画与绘画', '界面·标识·字体', '商业产品与餐饮', '信息图与多格', '场景·建筑·3D', '未归类']
const categories = filterCategories
const fallbackCategoryCounts = ['6,552', '1,064', '1,587', '1,309', '465', '27', '137', '53', '171', '1,738']

/** 「查看原图」视图：打开时从画廊卡片图像 FLIP 缩放展开，关闭时反向收回卡片（truejpeg 同款动画） */
function DetailViewer({ resource, flipFrom, comments, user, commentDraft, imageIndex, onIndexChange, onClose, onCommentDraft, onCommentSubmit, onLogin, favorited, onToggleFavorite, onReport }: {
  resource: Resource
  flipFrom: { left: number; top: number; right: number; bottom: number; width: number; height: number; opacity: string } | null
  comments: { id: string; content: string; author: string }[]
  user: CommunityUser | null
  commentDraft: string
  imageIndex: number
  onIndexChange: (index: number) => void
  onClose: () => void
  onCommentDraft: (value: string) => void
  onCommentSubmit: (event: FormEvent<HTMLFormElement>) => void
  onLogin: () => void
  favorited: boolean
  onToggleFavorite: () => void
  onReport?: () => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const enteredRef = useRef(false)
  const mediaRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const imageCount = imageListOf(resource).length
  const curIndex = imageIndex < imageCount ? imageIndex : 0
  const hasPrev = imageCount > 1 && curIndex > 0
  const hasNext = imageCount > 1 && curIndex < imageCount - 1
  const prevImage = () => { if (hasPrev) onIndexChange(curIndex - 1) }
  const nextImage = () => { if (hasNext) onIndexChange(curIndex + 1) }
  useLayoutEffect(() => {
    const root = rootRef.current
    const media = mediaRef.current
    const panel = panelRef.current
    if (!root || !media || !panel) return
    // StrictMode 下 effect 会跑两次：只允许第一轮播放入场动画
    if (enteredRef.current) return
    enteredRef.current = true
    const from = flipFrom
    if (from) {
      // FLIP：先按卡片在页面上的位置和尺寸摆放，再过渡到居中大图
      const to = media.getBoundingClientRect()
      const dx = from.left - to.left, dy = from.top - to.top
      const sx = from.width / to.width, sy = from.height / to.height
      media.style.transformOrigin = '0 0'
      const anim = media.animate(
        [{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transform: 'none' }],
        { duration: 860, easing: 'cubic-bezier(.22,1,.36,1)' })
      anim.finished.catch(() => {}).then(() => { media.style.transformOrigin = '' })
    } else {
      media.animate(
        [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }],
        { duration: 600, easing: 'cubic-bezier(.22,1,.36,1)' })
    }
    panel.animate(
      [{ opacity: 0, transform: 'translateX(24px)' }, { opacity: 1, transform: 'none' }],
      { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)', delay: 60, fill: 'backwards' })
    const items = root.querySelectorAll<HTMLElement>('.dv-item')
    items.forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 500, easing: 'cubic-bezier(.22,1,.36,1)', delay: 180 + i * 45, fill: 'backwards' }))
    const closeBtn = root.querySelector<HTMLElement>('.dv-close')
    closeBtn?.focus({ preventScroll: true })
  // 只在挂载时跑一次（reason 变化时解散上一个 effect 的清理不会触发重播）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onClose(); return }
      // 多图时 ←/→ 切换上一张 / 下一张（不抢输入框焦点）
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (event.key === 'ArrowLeft') { if (hasPrev) { event.preventDefault(); onIndexChange(curIndex - 1) } }
      else if (event.key === 'ArrowRight') { if (hasNext) { event.preventDefault(); onIndexChange(curIndex + 1) } }
    }
    document.addEventListener('keydown', onKey)
    document.documentElement.classList.add('is-viewer-locked')
    return () => { document.removeEventListener('keydown', onKey); document.documentElement.classList.remove('is-viewer-locked') }
  }, [onClose, onIndexChange, hasPrev, hasNext, curIndex])
  return <div className="detail-viewer" ref={rootRef} role="dialog" aria-modal="true" aria-label={resource.title}>
    <div className="dv-backdrop" />
    <div className="dv-stage" onClick={onClose}>
      <div className="dv-media" ref={mediaRef}>
        <DetailImage resource={resource} index={imageIndex} onIndexChange={onIndexChange}/>
      </div>
      {imageCount > 1 && <>
        <button type="button" className="dv-switch dv-switch--prev" aria-label="上一张" title="上一张" disabled={!hasPrev} onClick={event => { event.stopPropagation(); prevImage() }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>
        </button>
        <button type="button" className="dv-switch dv-switch--next" aria-label="下一张" title="下一张" disabled={!hasNext} onClick={event => { event.stopPropagation(); nextImage() }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>
        </button>
      </>}
    </div>
    <aside className="dv-panel" ref={panelRef}>
      <div className="dv-head">
        <span className="dv-index">No. {resource.legacyId ? String(resource.legacyId).padStart(3, '0') : ''}</span>
        <button className="dv-close" type="button" aria-label="关闭" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>
        </button>
      </div>
      <div className="dv-item"><span className="dv-cat">{resource.category}{resource.type ? ` · ${{ prompt: '提示词', tool: 'AI 工具', workflow: '工作流', tutorial: '教程' }[resource.type] || resource.type}` : ''}</span></div>
      <h2 className="dv-item dv-title">{resource.title}</h2>
      <div className="dv-title-row dv-item">
        <button type="button" className={`dv-fav${favorited ? ' on' : ''}`} aria-pressed={favorited} aria-label={favorited ? '取消收藏' : '收藏'} title={favorited ? '取消收藏' : '收藏'} onClick={() => { onToggleFavorite() }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5S3.8 15.4 3.8 9.6c0-2.4 1.8-4.2 4-4.2 1.7 0 3.2 1 4.2 2.5 1-1.5 2.5-2.5 4.2-2.5 2.2 0 4 1.8 4 4.2 0 5.8-8.2 10.9-8.2 10.9z"/></svg>
          {favorited ? '已收藏' : '收藏'}
        </button>
      </div>
      <div className="dv-item dv-prompt">
        <div className="dv-prompt-head">完整提示词</div>
        <pre tabIndex={0} aria-label="完整提示词，可在此滚动查看">{resource.content}</pre>
      </div>
      <button className="button button-primary dv-item" onClick={event => { event.currentTarget.textContent = '已复制'; void navigator.clipboard?.writeText(resource.content) }}>复制提示词</button>
      <div className="dv-item dv-comments">
        <h3>创作者讨论 <small>{comments.length}</small></h3>
        {comments.map(comment => <article key={comment.id}><b>{comment.author}</b><p>{comment.content}</p></article>)}
        {user ? <form onSubmit={onCommentSubmit}><textarea value={commentDraft} onChange={event => onCommentDraft(event.target.value)} placeholder="分享你的想法" minLength={2} maxLength={2000} required/><button className="button button-primary" type="submit">发表评论</button></form> : <button className="auth-switch" type="button" onClick={onLogin}>登录后参与讨论</button>}
      </div>
      <div className="dv-legal">
        <p className="dv-legal-note">内容由用户/原始作者投稿与整理，仅供学习参考。AI 生成内容的版权归生成者所有；<b>请勿用于违法违规用途</b>。如发现侵权或不良信息，可通过下方入口举报。</p>
        <button type="button" className="dv-report" onClick={() => onReport?.()}>⚑ 举报此内容</button>
      </div>
    </aside>
  </div>
}

function App() {
  const [items, setItems] = useState<Resource[]>(demo)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const [categoryStats, setCategoryStats] = useState<Record<string, number>>({})
  const [active, setActive] = useState('全部资源')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('推荐')
  const [view, setView] = useState<Resource | null>(null)
  const [comments, setComments] = useState<{ id: string; content: string; author: string }[]>([])
  const [commentDraft, setCommentDraft] = useState('')
  const [imageIndex, setImageIndex] = useState(0)
  const [modal, setModal] = useState<'login' | null>(null)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin')
  const [user, setUser] = useState<CommunityUser | null>(null)
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState('')
  const [nsfwOn, setNsfwOn] = useState(() => safeGetItem('site:nsfw') === '1')
  const [reportTarget, setReportTarget] = useState<Resource | null>(null)
  const [reportReason, setReportReason] = useState('侵权行为')
  const [reportDetail, setReportDetail] = useState('')
  const [reportSending, setReportSending] = useState(false)
  useEffect(() => { safeSetItem('site:nsfw', nsfwOn ? '1' : '0') }, [nsfwOn])
  useEffect(() => {
    if (!reportTarget) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !reportSending) setReportTarget(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [reportTarget, reportSending])
  const [forumPage, setForumPage] = useState(window.location.hash === '#forum')
  const [profilePage, setProfilePage] = useState(false)
  const [galleryPage, setGalleryPage] = useState(window.location.hash === '#gallery')
  const [profileTick, setProfileTick] = useState(0)
  const [resourcesHash, setResourcesHash] = useState(() => window.location.hash === '#resources')
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const viewerFromRef = useRef<{ left: number; top: number; right: number; bottom: number; width: number; height: number; opacity: string; cell?: HTMLElement | null } | null>(null)

  useEffect(() => {
    let active = true
    fetch('/api/v1/categories').then(r => r.ok ? r.json() as Promise<{ items?: { group: string; count: number }[]; total?: number }> : null).then(data => {
      if (!active || !data?.items) return
      const map: Record<string, number> = {}
      data.items.forEach(item => { map[item.group] = item.count })
      setCategoryStats(map)
      if (typeof data.total === 'number') setTotal(data.total)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  // 来自 /p/:id 预渲染页的跳转：?prompt=<id> 自动打开对应资源详情
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const promptId = params.get('prompt')
    if (!promptId) return
    params.delete('prompt')
    const query = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
    fetch(`/api/v1/posts/${encodeURIComponent(promptId)}`).then(r => r.ok ? r.json() as Promise<{ item?: Resource }> : null).then(data => {
      if (data?.item) openResource({ ...data.item, tags: data.item.tags || [] })
    }).catch(() => undefined)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const syncPage = () => { const hash = window.location.hash; setForumPage(hash === '#forum'); setGalleryPage(hash === '#gallery'); setResourcesHash(hash === '#resources'); setProfilePage(false); setAccountMenuOpen(false); if (hash === '#resources') window.setTimeout(() => document.getElementById('resources')?.scrollIntoView({ behavior: 'smooth' }), 60) }
    window.addEventListener('hashchange', syncPage)
    return () => window.removeEventListener('hashchange', syncPage)
  }, [])

  useEffect(() => {
    if (!accountMenuOpen) return
    const close = (event: MouseEvent) => { if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) setAccountMenuOpen(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setAccountMenuOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey) }
  }, [accountMenuOpen])

  const postsUrl = `/api/v1/posts?limit=24&page=1&sort=${sort === '最新' ? 'recent' : 'popular'}${active !== '全部资源' ? `&category=${encodeURIComponent(active)}` : ''}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`
  useEffect(() => {
    const timer = window.setTimeout(() => fetch(postsUrl).then(r => r.ok ? r.json() as Promise<{ items?: Resource[]; total?: number }> : null).then(data => {
      if (data?.items) {
        setItems(data.items.map((item: Resource) => ({ ...item, tags: item.tags || [] })))
        setPage(1)
        if (typeof data.total === 'number') setTotal(data.total)
        setHasMore((data.total ?? data.items.length) > data.items.length)
      }
    }).catch(() => undefined), 140)
    return () => window.clearTimeout(timer)
  }, [postsUrl])

  async function loadMoreResources() {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    const nextPage = page + 1
    try {
      const url = new URL(postsUrl, window.location.origin)
      url.searchParams.set('page', String(nextPage))
      const response = await fetch(url)
      if (!response.ok) return
      const data = await response.json() as { items?: Resource[]; total?: number }
      const nextItems = (data.items || []).map(item => ({ ...item, tags: item.tags || [] }))
      setItems(previous => {
        const existing = new Set(previous.map(item => item.id))
        return [...previous, ...nextItems.filter(item => !existing.has(item.id))]
      })
      setPage(nextPage)
      if (typeof data.total === 'number') setTotal(data.total)
      setHasMore((data.total ?? (nextPage * 24 + nextItems.length)) > nextPage * 24)
    } catch { setNotice('加载失败，请稍后重试') }
    finally { setLoadingMore(false) }
  }

  useEffect(() => {
    fetch('/api/v1/auth/me', { credentials: 'include' }).then(r => r.ok ? r.json() as Promise<{ user?: CommunityUser | null }> : null).then(data => { if (data?.user) setUser(data.user) }).catch(() => undefined)
  }, [])

  async function signOut() {
    const response = await fetch('/api/v1/auth/sign-out', { method: 'POST', credentials: 'include' })
    if (!response.ok) { setNotice('退出失败，请稍后重试'); window.setTimeout(() => setNotice(''), 2600); return }
    setUser(null)
    setFavoriteIds(new Set())
    setProfilePage(false)
    setForumPage(false)
    setAccountMenuOpen(false)
    window.location.hash = 'top'
    setNotice('已退出登录')
    window.setTimeout(() => setNotice(''), 2200)
  }

  useEffect(() => {
    if (!user) return
    fetch('/api/v1/me/favorites', { credentials: 'include' }).then(r => r.ok ? r.json() as Promise<{ items?: Resource[] }> : null).then(data => {
      if (data?.items) setFavoriteIds(new Set(data.items.map((item: Resource) => item.id)))
    }).catch(() => undefined)
  }, [user])

  useEffect(() => {
    if (!view) return
    setComments([])
    fetch(`/api/v1/posts/${view.id}`).then(r => r.ok ? r.json() as Promise<{ item: Resource; comments: { id: string; content: string; author: string }[] }> : null).then(data => {
      if (!data) return
      setView(current => current?.id === view.id ? { ...current, ...data.item } : current)
      setComments(data.comments || [])
    }).catch(() => undefined)
  }, [view?.id])

  // 「发布资源」已合并进论坛发帖：所有发布入口统一跳到论坛并打开新帖编辑器
  function openPublish() {
    if (!user) { setAuthMode('signin'); setModal('login'); return }
    setAccountMenuOpen(false); setProfilePage(false); setGalleryPage(false); setForumPage(true)
    if (window.location.hash !== '#forum') window.location.hash = 'forum'
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('open-forum-compose')), 120)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function openResource(item: Resource) {
    const holder = window as unknown as { __galleryFlipFrom?: { left: number; top: number; right: number; bottom: number; width: number; height: number; opacity: string } }
    const from = holder.__galleryFlipFrom
    if (from) {
      const cell = document.querySelector<HTMLElement>('.gal-cell.is-source')
      viewerFromRef.current = { left: from.left, top: from.top, right: from.right, bottom: from.bottom, width: from.width, height: from.height, opacity: from.opacity, cell }
      Reflect.deleteProperty(holder, '__galleryFlipFrom')
    } else viewerFromRef.current = null
    setImageIndex(0)
    setCommentDraft('')
    setView(item)
  }

  // 关闭详情：先让大图反向 FLIP 收回卡片，再卸载（truejpeg 同款 720ms 缓动）
  const closeViewer = () => {
    if (!view) { setView(null); return }
    const viewerEl = document.querySelector<HTMLElement>('.detail-viewer')
    const media = viewerEl?.querySelector<HTMLElement>('.dv-media')
    const panel = viewerEl?.querySelector<HTMLElement>('.dv-panel')
    const from = viewerFromRef.current
    const finish = () => { from?.cell?.classList.remove('is-source'); viewerFromRef.current = null; setView(null) }
    const animateOut = from && media ? (() => {
      const to = media.getBoundingClientRect()
      const dx = from.left - to.left, dy = from.top - to.top
      const sx = from.width / to.width, sy = from.height / to.height
      media.style.transformOrigin = '0 0'
      return media.animate(
        [{ transform: 'none' }, { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }],
        { duration: 720, easing: 'cubic-bezier(.6,0,.1,1)', fill: 'forwards' })
    })() : (media ? media.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.96)' }], { duration: 320, easing: 'ease', fill: 'forwards' }) : null)
    if (panel) panel.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(40px)' }], { duration: 420, easing: 'cubic-bezier(.6,0,.1,1)', fill: 'forwards' })
    viewerEl?.querySelectorAll('.dv-item').forEach((el, i) => (el as HTMLElement).animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px)' }],
      { duration: 240, delay: i * 20, easing: 'ease', fill: 'forwards' }))
    if (!animateOut) { finish(); return }
    let settled = false
    const done = () => { if (settled) return; settled = true; window.setTimeout(finish, 40) }
    animateOut.finished.catch(() => {}).then(done)
    window.setTimeout(done, 720 + 150)
  }



  async function refreshResources() {
    try {
      const response = await fetch(postsUrl)
      if (!response.ok) return
      const data = await response.json() as { items?: Resource[] }
      if (data.items?.length) setItems(data.items.map((item: Resource) => ({ ...item, tags: item.tags || [] })))
    } catch { /* The local sample content remains available while the API is offline. */ }
  }

  async function toggleFavorite(item: Resource) {
    if (!user) { setAuthMode('signin'); setModal('login'); return }
    const response = await fetch(`/api/v1/posts/${item.id}/favorite`, { method: 'POST', credentials: 'include' })
    if (!response.ok) { setNotice('操作失败，请稍后再试'); return }
    const result = await response.json() as { favorite: boolean }
    setFavoriteIds(previous => { const next = new Set(previous); result.favorite ? next.add(item.id) : next.delete(item.id); return next })
    setNotice(result.favorite ? '已加入收藏' : '已取消收藏')
    window.setTimeout(() => setNotice(''), 2200)
  }

  async function toggleLike(item: Resource) {
    if (!user) { setAuthMode('signin'); setModal('login'); return }
    const response = await fetch(`/api/v1/posts/${item.id}/like`, { method: 'POST', credentials: 'include' })
    if (!response.ok) { setNotice('操作失败，请稍后再试'); return }
    const result = await response.json() as { liked: boolean }
    setItems(previous => previous.map(entry => entry.id === item.id ? { ...entry, likes: entry.likes + (result.liked ? 1 : -1) } : entry))
  }

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const endpoint = `/api/v1/auth/${authMode === 'signin' ? 'sign-in' : 'sign-up'}/email`
    const body = authMode === 'signin'
      ? { email: form.get('email'), password: form.get('password') }
      : { name: form.get('name'), email: form.get('email'), password: form.get('password') }
    const response = await fetch(endpoint, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json().catch(() => ({})) as { message?: string; error?: string; user?: CommunityUser }
    if (!response.ok) { setNotice(result.message || result.error || '登录失败，请检查邮箱和密码'); window.setTimeout(() => setNotice(''), 3000); return }
    setUser(result.user || { name: String(form.get('name') || form.get('email') || '创作者').split('@')[0] })
    setNotice(authMode === 'signin' ? '登录成功' : '注册成功，欢迎加入')
    setModal(null); setProfileTick(value => value + 1); await refreshResources()
    window.setTimeout(() => setNotice(''), 2600)
  }

  const categoryCounts = useMemo(() => filterCategories.map((category, index) => {
    if (category === '全部资源') return total != null ? total.toLocaleString() : fallbackCategoryCounts[index]
    const value = categoryStats[category]
    return value != null ? value.toLocaleString() : fallbackCategoryCounts[index]
  }), [categoryStats, total])

  const visible = useMemo(() => {
    let list = [...items]
    // 内容分级：默认隐藏成人向分类，开启 NSFW 后显示
    if (!nsfwOn) list = list.filter(item => !NSFW_CATEGORIES.includes(item.category) && !(item.tags || []).some(tag => NSFW_CATEGORIES.includes(tag)))
    // 服务端已按主分类过滤；前端只在「全部资源」之外的旧数据（sample 等无 group 字段）上再做一次宽松匹配
    if (active !== '全部资源' && list.some(item => item.group !== undefined)) list = list.filter(item => item.group === active || item.category === active || item.tags.includes(active))
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      list = list.filter(item => `${item.title} ${item.category} ${item.content} ${item.tags.join(' ')}`.toLowerCase().includes(q))
    }
    if (sort === '最多收藏') list.sort((a, b) => b.likes - a.likes)
    return list
  }, [items, active, query, sort, nsfwOn])
  // NSFW 过滤后若当前可见结果为空但还有更多可加载（被过滤的都集中在已加载页），自动拉下一页直到出现可见项或到底
  const visibleCount = visible.length
  useEffect(() => {
    if (loadingMore || !hasMore) return
    if (visibleCount > 0) return
    if (query.trim() || active !== '全部资源') return
    const timer = window.setTimeout(() => { void loadMoreResources() }, 80)
    return () => window.clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleCount, hasMore, loadingMore, query, active])

  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#top" onClick={() => { setProfilePage(false); setForumPage(false); setGalleryPage(false); window.location.hash = 'top' }} aria-label="水仙的AI栖地首页"><span className="brand-mark"><img src="/shuixian-logo.png" alt="水仙"/></span><span><b>水仙的AI栖地</b><small>AI RESOURCE COMMUNITY</small></span></a>
      <nav className="main-nav"><a className={!forumPage && !profilePage && !galleryPage && !resourcesHash ? 'selected' : ''} href="#discover" onClick={() => { setForumPage(false); setProfilePage(false); setGalleryPage(false); setResourcesHash(false) }}>发现</a><a className={resourcesHash && !forumPage && !profilePage && !galleryPage ? 'selected' : ''} href="#resources" onClick={event => { event.preventDefault(); setForumPage(false); setProfilePage(false); setGalleryPage(false); setResourcesHash(true); if (window.location.hash !== '#resources') window.location.hash = 'resources'; window.setTimeout(() => document.getElementById('resources')?.scrollIntoView({ behavior: 'smooth' }), 0) }}>资源库</a><a className={forumPage ? 'selected' : ''} href="#forum" onClick={() => { setForumPage(true); setProfilePage(false); setGalleryPage(false) }}>论坛</a><a className={galleryPage ? 'selected' : ''} href="#gallery" onClick={() => { setGalleryPage(true); setForumPage(false); setProfilePage(false); setResourcesHash(false); window.location.hash = 'gallery' }}>画廊</a></nav>
      <div className="top-actions"><button type="button" className={`nsfw-toggle${nsfwOn ? ' on' : ''}`} aria-pressed={nsfwOn} title={nsfwOn ? '已开启「含敏感内容」：成人向分类会显示' : '已隐藏成人向分类（NSFW）'} onClick={() => setNsfwOn(value => !value)}><span aria-hidden="true">{nsfwOn ? '18+' : '18+'}</span><small>NSFW</small></button><button className="icon-button" aria-label="搜索" onClick={() => { setForumPage(false); setProfilePage(false); setGalleryPage(false); window.location.hash = 'top'; window.setTimeout(() => document.getElementById('search')?.focus(), 0) }}>⌕</button>{user ? <div className="account-menu" ref={accountMenuRef}><button className="user-chip" aria-haspopup="menu" aria-expanded={accountMenuOpen} title={user.email || user.name} onClick={() => { setModal(null); setAccountMenuOpen(open => !open) }}>{user.name}<span className="user-caret" aria-hidden="true"/></button>{accountMenuOpen && <div className="account-menu-panel" role="menu"><div className="account-menu-head"><span className="account-menu-avatar">{user.name.slice(0, 1)}</span><div><b>{user.name}</b><small>{user.email || '已登录'}</small></div></div><button role="menuitem" className="account-menu-item" onClick={() => { setAccountMenuOpen(false); setForumPage(false); setProfilePage(true); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>我的主页与发布</button><button role="menuitem" className="account-menu-item" onClick={() => openPublish()}>发帖</button><div className="account-menu-sep"/><button role="menuitem" className="account-menu-item account-menu-danger" onClick={() => { setAccountMenuOpen(false); setConfirmLogout(true) }}>退出登录</button></div>}</div> : <button className="login-link" onClick={() => { setAuthMode('signin'); setModal('login') }}>登录</button>}<button className="button button-primary" onClick={() => openPublish()}>＋ 发帖</button></div>
    </header>

    <main id="top">{profilePage && user ? <MyProfile user={user} tick={profileTick} onRequestLogout={() => setConfirmLogout(true)} onOpenResource={openResource} onPublish={openPublish} onNotice={setNotice}/> : galleryPage ? <GalleryView onOpenResource={openResource} setNotice={setNotice}/> : forumPage ? <ForumView user={user} onLogin={() => { setAuthMode('signin'); setModal('login') }} setNotice={setNotice}/> : <>
      <section className="hero" id="discover">
        <div className="hero-copy"><div className="eyebrow"><span className="live-dot"/> 一个持续生长的 AI 灵感社区</div><h1>把灵感，变成<br/><em>可复用的资源。</em></h1><p className="hero-lead">发现好用的提示词、工具、工作流与创作经验。<br/>在这里分享，也从他人的灵感开始。</p>
          <div className="searchbox"><span>⌕</span><input id="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索提示词、工具、教程或创作者"/></div>
          <div className="hero-meta"><div className="avatar-stack"><i>水</i><i>灵</i><i>创</i><i>＋</i></div><span><strong>{total != null ? total.toLocaleString() : fallbackCategoryCounts[0]}</strong> 条精选提示词已加入社区</span><b className="meta-separator">·</b><span>每天都有新灵感</span></div>
        </div>
        <div className="hero-art"><div className="hero-qr"><img src="/wechat-qr.jpg" alt="水仙的AI提示词 微信公众号" loading="lazy"/><span>扫码关注公众号</span></div></div>
      </section>

      <section className="category-strip" aria-label="资源分类">{categories.map((category, index) => <button key={category} className={active === category ? 'category active' : 'category'} onClick={() => setActive(category)}><span className={`category-symbol symbol-${index}`}>{['✳','✧','◈','◉','⌘','▤','↗','◌','⟳','◇'][index]}</span>{category}<small>{categoryCounts[index]}</small></button>)}</section>

      <section className="content-area" id="resources">
        <aside className="sidebar"><div className="side-items"><div className="side-title">探索资源</div>{filterCategories.map((category, index) => <button key={category} className={`side-item ${active === category ? 'on' : ''}`} onClick={() => setActive(category)}><span className="side-glyph">{['◫','✧','▧','◉','✿','◈','⌘','⟳','▤','◇'][index]}</span>{category}<span className="side-count">{categoryCounts[index]}</span></button>)}</div><div className="side-promo"><span className="promo-icon">✦</span><b>让好想法<br/>被更多人看见</b><p>分享你的创作经验，和同好一起成长。</p><button onClick={() => openPublish()}>去发帖 <span>→</span></button></div></aside>
        <div className="feed"><div className="feed-heading"><div><div className="eyebrow muted-eyebrow">COMMUNITY PICKS</div><h2>为你发现 <span>好资源</span></h2></div><div className="feed-tools"><div className="sort-tabs"><button className={sort === '推荐' ? 'current' : ''} onClick={() => setSort('推荐')}>推荐</button><button className={sort === '最新' ? 'current' : ''} onClick={() => setSort('最新')}>最新</button><button className={sort === '最多收藏' ? 'current' : ''} onClick={() => setSort('最多收藏')}>最多收藏</button></div><button className="view-toggle" aria-label="网格显示">▦</button></div></div>
          <div className="active-filters">{filterCategories.slice(0, 6).map(c => <button key={c} className={active === c ? 'filter-tag active-filter' : 'filter-tag'} onClick={() => setActive(c)}>{c}</button>)}</div>
          <div className="resource-grid">{visible.map((item, index) => <article className={`resource-card ${index === 0 ? 'featured-card' : ''}`} key={item.id} onClick={() => openResource(item)}>
            <div className="card-image" style={(item.thumb || item.image) ? { backgroundImage: `url("${(item.thumb || item.image)!.replace(/"/g, '%22')}")` } : undefined}><span className="type-label">{{ prompt: '提示词', tool: 'AI 工具', workflow: '工作流', tutorial: '教程' }[item.type || 'prompt'] || item.type || '提示词'}</span><button aria-label="收藏" className={`save-button ${favoriteIds.has(item.id) ? 'saved' : ''}`} onClick={e => { e.stopPropagation(); void toggleFavorite(item) }}>{favoriteIds.has(item.id) ? '♥' : '♡'}</button><button aria-label="复制分享链接" title="复制分享链接" className="share-button" onClick={e => { e.stopPropagation(); void copyShareLink(item.id, setNotice) }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5"/></svg></button><div className="card-image-shade"/></div>
            <div className="card-body"><div className="card-kicker"><span>{item.category}</span><i>·</i><small>{item.origin === 'legacy' ? '水仙精选' : '社区分享'}</small></div><h3>{item.title}</h3><p>{item.content}</p><div className="tag-row">{item.tags.slice(0, 3).map(tag => <span key={tag}>#{tag}</span>)}</div><div className="card-footer"><div className="author"><span className="author-avatar">{(item.author || 'AI').slice(0, 1)}</span><span>{item.author || '社区创作者'}<small>{item.origin === 'legacy' ? `原提示词 #${item.legacyId || ''}` : '社区创作者'}</small></span></div><div className="engagement"><button onClick={e => { e.stopPropagation(); void toggleLike(item) }}>♡ {item.likes}</button><span>◷ {item.origin === 'legacy' ? '精选' : '新发布'}</span></div></div></div>
          </article>)}</div>
          {!visible.length && <div className="empty-state">暂时没有匹配资源，试试其他关键词吧。</div>}
          {hasMore && <button className="load-more" onClick={() => void loadMoreResources()} disabled={loadingMore}>{loadingMore ? '正在加载…' : '浏览更多资源'} <span>{loadingMore ? '…' : '→'}</span></button>}
          <section className="creator-band" id="makers"><div><span className="eyebrow">BUILD IN PUBLIC</span><h2>每一个创作者，<em>都能点亮一片灵感。</em></h2><p>发布提示词、AI 工具、工作流或教程，让你的经验成为他人的起点。</p></div><button className="button button-light" onClick={() => openPublish()}>去论坛发帖 <span>→</span></button></section>
        </div>
      </section>
      <footer><a className="brand footer-brand" href="#top"><span className="brand-mark"><img src="/shuixian-logo.png" alt="水仙"/></span><span><b>水仙的AI栖地</b><small>IDEAS GROW TOGETHER</small></span></a><span className="footer-legal">灵感共享 · 仅供学习交流 · AI 生成内容请遵守当地法规</span><span>© 2026 水仙的AI栖地</span></footer>
      </>}
    </main>

    {view && <DetailViewer resource={view} flipFrom={viewerFromRef.current} comments={comments} user={user} commentDraft={commentDraft} imageIndex={imageIndex}
      onIndexChange={setImageIndex} onClose={closeViewer} onCommentDraft={setCommentDraft}
      onCommentSubmit={async event => { event.preventDefault(); if (!view) return; const response = await fetch(`/api/v1/posts/${view.id}/comments`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: commentDraft }) }); if (response.ok) { setComments(previous => [...previous, { id: crypto.randomUUID(), content: commentDraft, author: user?.name || '' }]); setCommentDraft('') } }}
      onLogin={() => { setAuthMode('signin'); setModal('login') }}
      favorited={favoriteIds.has(view.id)}
      onToggleFavorite={() => { if (!view) return; void toggleFavorite(view) }}
      onReport={() => { if (view) { setReportReason('侵权行为'); setReportDetail(''); setReportTarget(view) } }}/>}
    {modal === 'login' && <div className="modal-backdrop auth-backdrop" onClick={() => setModal(null)}><section className="auth-modal" onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={authMode === 'signin' ? '登录' : '注册'}>
      <button className="modal-close" onClick={() => setModal(null)}>×</button>
      <span className="brand-mark"><img src="/shuixian-logo.png" alt="水仙"/></span>
      <div className="eyebrow">AI RESOURCE COMMUNITY</div>
      <h2>{authMode === 'signin' ? '欢迎回到水仙的AI栖地' : '加入水仙的AI栖地'}</h2>
      <p>登录后收藏资源、参与讨论并发布你的作品。</p>
      <form onSubmit={submitAuth}>
        {authMode === 'signup' && <input name="name" placeholder="社区昵称" minLength={2} maxLength={40} required/>}
        <input name="email" type="email" placeholder="邮箱地址" required/>
        <input name="password" type="password" placeholder="密码（至少 8 位）" minLength={8} required/>
        <button className="button button-primary" type="submit">{authMode === 'signin' ? '登录' : '创建账号'}</button>
      </form>
      <button className="auth-switch" onClick={() => setAuthMode(authMode === 'signin' ? 'signup' : 'signin')}>{authMode === 'signin' ? '还没有账号？立即注册' : '已有账号？返回登录'}</button>
      <small className="auth-note">继续即表示你同意社区服务条款与内容规范</small>
    </section></div>}
    {confirmLogout && <div className="modal-backdrop" onClick={() => setConfirmLogout(false)}><section className="confirm-modal" onClick={event => event.stopPropagation()} role="alertdialog" aria-modal="true" aria-labelledby="confirm-logout-title">
      <span className="confirm-icon">↪</span>
      <h2 id="confirm-logout-title">确定要退出登录吗？</h2>
      <p>退出后需要重新输入邮箱和密码才能继续发布、收藏和评论。</p>
      <div className="confirm-actions">
        <button className="button button-ghost" onClick={() => setConfirmLogout(false)}>继续留在社区</button>
        <button className="button button-danger" onClick={() => { setConfirmLogout(false); void signOut() }}>退出登录</button>
      </div>
    </section></div>}
    {reportTarget && <div className="modal-backdrop report-backdrop" onClick={() => { if (!reportSending) setReportTarget(null) }}><section className="report-modal" onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="report-title">
      <button className="modal-close" type="button" aria-label="关闭" onClick={() => { if (!reportSending) setReportTarget(null) }}>×</button>
      <div className="eyebrow">REPORT</div>
      <h2 id="report-title">举报这条内容</h2>
      <p className="report-target">「{reportTarget.title}」<small>{reportTarget.category}</small></p>
      <div className="report-options" role="radiogroup" aria-label="举报原因">
        {['侵权行为', '内容不实 / AI 误标', '违规或不良信息', '重复 / 垃圾内容', '其他'].map(option => <button key={option} type="button" className={reportReason === option ? 'report-option on' : 'report-option'} role="radio" aria-checked={reportReason === option} onClick={() => setReportReason(option)}>{option}</button>)}
      </div>
      <textarea value={reportDetail} onChange={event => setReportDetail(event.target.value)} placeholder="补充说明（选填，最多 200 字）" maxLength={200} rows={3}/>
      {!user && <p className="report-hint">举报需要登录账号，我们会保护举报人隐私。</p>}
      <div className="report-actions">
        <button className="button button-ghost" type="button" onClick={() => setReportTarget(null)} disabled={reportSending}>取消</button>
        <button className="button button-danger" type="button" disabled={reportSending} onClick={async () => {
          if (!user) { setReportTarget(null); setModal('login'); return }
          if (!reportTarget) return
          setReportSending(true)
          const reason = `${reportReason}${reportDetail.trim() ? '：' + reportDetail.trim() : ''}`
          const response = await fetch('/api/v1/reports', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resourceId: reportTarget.id, reason }) })
          setReportSending(false)
          if (response.ok) { setReportTarget(null); setNotice('举报已提交，感谢你的反馈'); window.setTimeout(() => setNotice(''), 2400) }
          else {
            const data = await response.json().catch(() => ({})) as { error?: string }
            setNotice(data.error || '举报提交失败，请稍后再试'); window.setTimeout(() => setNotice(''), 2600)
          }
        }}>{reportSending ? '提交中…' : '提交举报'}</button>
      </div>
    </section></div>}
    {notice && <div className="toast-notice">{notice}</div>}
  </div>
}


/** 详情大图 + 多图缩略条：默认只加载缩略图 / 缩略图条；点「查看原图」才请求原图，再点回缩略图 */
/** 详情大图：默认只加载缩略图；点「查看原图」才请求原图，再点回缩略图 */
function DetailImage({ resource, index, onIndexChange }: { resource: Resource; index: number; onIndexChange?: (index: number) => void }) {
  const [showOriginal, setShowOriginal] = useState(false)
  const [bump, setBump] = useState(0)
  const [ready, setReady] = useState<string | null>(null)
  const images = imageListOf(resource)
  const src = images[index] || images[0] || ''
  const cur = images[index] ? index : 0
  const isPrimary = cur === 0
  const thumbSrc = thumbOf(resource, src, isPrimary)
  const hasOriginal = thumbSrc !== src
  useEffect(() => { setShowOriginal(false); setBump(0) }, [src])
  if (!src) return null
  const shown = showOriginal ? src : thumbSrc
  const loading = shown !== ready
  function toggle() {
    const next = !showOriginal
    setShowOriginal(next)
    setBump(count => count + 1)
  }
  return <>
    <div className={`detail-image${showOriginal ? ' is-orig' : ''}`}>
      <img className="detail-cover" key={shown} src={shown} alt={resource.title}
        onLoad={() => setReady(shown)} onError={() => setReady(shown)} />
      {hasOriginal && <button type="button" key={bump} className={`detail-orig${showOriginal ? ' on' : ''}`}
        onClick={event => { event.stopPropagation(); toggle() }} aria-pressed={showOriginal}
        title={showOriginal ? '回到缩略图' : '加载原始分辨率图片'}>
        {loading && <i className="detail-orig-spin" aria-hidden="true"/>}
        {showOriginal ? '收起原图' : '查看原图'}
        <span className="detail-orig-tag">{showOriginal ? '原图' : '缩略'}</span>
      </button>}
    </div>
    {images.length > 1 && <div className="detail-thumbs">
      {images.slice(0, 12).map((image, i) => <button key={image} className={i === cur ? 'selected' : ''} onClick={event => { event.stopPropagation(); onIndexChange?.(i) }} title={`第 ${i + 1} 张`}>
        <img src={thumbOf(resource, image, i === 0)} alt={`${resource.title} ${i + 1}`} loading="lazy"/>
      </button>)}
      {images.length > 12 && <span className="detail-thumbs-more">+{images.length - 12}</span>}
    </div>}
  </>
}

type GalleryItem = { id: string; title: string; category: string; likes: number; image: string; thumb?: string | null; origin: string; width?: number; height?: number }

type GalleryMode = 'rows' | 'masonry'

function GalleryView({ onOpenResource, setNotice }: { onOpenResource: (item: Resource) => void; setNotice: (message: string) => void }) {
  const [items, setItems] = useState<GalleryItem[]>([])
  const [size, setSize] = useState<Map<string, { w: number; h: number }>>(new Map())
  const [mode, setMode] = useState<GalleryMode>(() => (safeGetItem('gallery:layout') === 'masonry' ? 'masonry' : 'rows'))
  const [density, setDensity] = useState<0 | 1 | 2>(() => { const d = Number(safeGetItem('gallery:density')); return d === 0 || d === 2 ? d : 1 })
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [cols, setCols] = useState(4)
  const [cat, setCat] = useState('')
  // 旧站静态数据的 12 个提示词大分类（子分类不展示），数量由接口实时返回
  const galleryCats = ['多图', '动漫二次元', '海报广告', '人物写真', '插画艺术', '（大凶）', 'SeeDream 5.0 Pro', '随手拍', '游戏', '车辆机械3D', '建筑空间场景', '产品电商', '其他/未归类']
  const [galleryCounts, setGalleryCounts] = useState<Record<string, number>>({})
  const gridRef = useRef<HTMLDivElement | null>(null)
  const pending = useRef<Set<string>>(new Set())

  // Track how many columns fit: truejpeg baseCols (5/4/3/2) adjusted by density (-1/0/+1)
  useEffect(() => {
    const compute = () => {
      const vw = window.innerWidth
      const base = vw >= 1680 ? 5 : vw >= 1240 ? 4 : vw >= 820 ? 3 : 2
      setCols(Math.max(1, Math.min(8, base + (1 - density))))
    }
    compute()
    window.addEventListener('resize', compute)
    return () => window.removeEventListener('resize', compute)
  }, [density])

  useEffect(() => { safeSetItem('gallery:layout', mode) }, [mode])
  useEffect(() => { safeSetItem('gallery:density', String(density)) }, [density])

  async function load(nextPage: number) {
    const response = await fetch(`/api/v1/gallery?limit=30&page=${nextPage}&major=${encodeURIComponent(cat)}`)
    if (!response.ok) return null
    return await response.json() as { items?: GalleryItem[]; total?: number }
  }

  // 主分类（12 个）来自 /api/v1/majors，随数据实时统计
  useEffect(() => {
    let active = true
    fetch('/api/v1/gallery/majors').then(r => r.ok ? r.json() as Promise<{ items?: { group: string; count: number }[] }> : null).then(data => {
      if (!active || !data?.items) return
      const map: Record<string, number> = {}
      data.items.forEach(entry => { map[entry.group] = entry.count })
      setGalleryCounts(map)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void load(1).then(data => {
      if (!active) return
      if (data?.items) { setItems(data.items); setTotal(data.total || data.items.length); setPage(1) }
    }).catch(() => undefined).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [cat])

  // Measure each image's aspect ratio once it decodes, so the layout is stable before/after load
  useEffect(() => {
    const missing = items.filter(item => !size.has(item.id) && !pending.current.has(item.id))
    if (!missing.length) return
    missing.forEach(item => {
      pending.current.add(item.id)
      const probe = new Image()
      probe.onload = () => {
        setSize(previous => { const next = new Map(previous); next.set(item.id, { w: probe.naturalWidth, h: probe.naturalHeight }); return next })
      }
      probe.onerror = () => { pending.current.delete(item.id) }
      probe.src = item.thumb || item.image
    })
  }, [items, size])

  async function loadMore() {
    if (more || items.length >= total) return
    setMore(true)
    try {
      const data = await load(page + 1)
      if (data?.items) {
        setItems(previous => { const seen = new Set(previous.map(entry => entry.id)); return [...previous, ...data.items!.filter(entry => !seen.has(entry.id))] })
        setPage(previous => previous + 1)
      }
    } finally { setMore(false) }
  }

  function open(item: GalleryItem, cell: HTMLElement) {
    // 记下被点卡片的画面矩形，外层用它做 FLIP 展开起点
    const media = cell.querySelector<HTMLElement>('.gal-media')
    const rect = (media || cell).getBoundingClientRect()
    const style = media ? getComputedStyle(media) : null
    ;(window as unknown as { __galleryFlipFrom?: unknown }).__galleryFlipFrom = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height, opacity: style ? style.opacity : '1' }
    cell.classList.add('is-source')
    onOpenResource({ id: item.id, title: item.title, content: '', images: [], tags: [], likes: item.likes, image: item.image, thumb: item.thumb || null, category: item.category, type: 'prompt', origin: item.origin } as Resource)
  }

  // Layout: justified rows (default) or masonry columns, both filled left-to-right in exact truejpeg order
  const placed = useMemo(() => {
    const W = gridRef.current?.clientWidth || Math.max(320, window.innerWidth - 96)
    const ratioOf = (item: GalleryItem) => {
      const dims = size.get(item.id)
      if (dims && dims.w > 0) return Math.max(0.45, Math.min(2.6, dims.h / dims.w))
      return 1.25
    }
    const gap = W >= 1240 ? 16 : W >= 820 ? 14 : 10
    const out: { item: GalleryItem; x: number; y: number; w: number; h: number }[] = []
    let height = 0
    if (mode === 'rows') {
      const target = [190, 280, 400][density]
      let row: GalleryItem[] = []
      let sum = 0
      let y = 0
      const flush = (last: boolean) => {
        let h = (W - gap * (row.length - 1)) / sum
        if (last) h = Math.min(h, target)
        let x = 0
        row.forEach(item => {
          const width = h / ratioOf(item)
          out.push({ item, x: Math.round(x), y: Math.round(y), w: Math.round(width), h: Math.round(h) })
          x += width + gap
        })
        y += h + gap
        row = []
        sum = 0
      }
      items.forEach(item => {
        row.push(item)
        sum += 1 / ratioOf(item)
        if (sum * target + gap * (row.length - 1) >= W) flush(false)
      })
      if (row.length) flush(true)
      height = Math.max(0, y - gap)
    } else {
      const colW = (W - gap * (cols - 1)) / cols
      const heights = new Array<number>(cols).fill(0)
      items.forEach(item => {
        const ratio = ratioOf(item)
        let k = 0
        for (let j = 1; j < cols; j++) if (heights[j] < heights[k] - 1) k = j
        const h = colW * ratio
        out.push({ item, x: Math.round(k * (colW + gap)), y: Math.round(heights[k]), w: Math.round(colW), h: Math.round(h) })
        heights[k] += h + gap
      })
      height = Math.max(0, Math.max(...heights) - gap)
    }
    return { out, height }
  }, [items, size, mode, density, cols, loading])

  // re-run layout after mount so gridRef has a width
  useEffect(() => {
    const timer = window.setTimeout(() => setSize(previous => previous), 30)
    return () => window.clearTimeout(timer)
  }, [items.length, mode, density, cols])

  return <section className="gal-page">
    <div className="gal-masthead">
      <a className="gal-back" href="#forum" onClick={() => { window.location.hash = 'forum' }}>← 返回论坛</a>
      <h1>画廊</h1>
    </div>
    <div className="gal-toolbar">
      <div className="gal-seg" role="group" aria-label="布局">
        <button type="button" className="gal-seg__btn" aria-pressed={mode === 'rows'} onClick={() => setMode('rows')} title="横排"><svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="10" height="6" rx="1.5"/><rect x="16.5" y="4.5" width="4" height="6" rx="1.5"/><rect x="3.5" y="13.5" width="5" height="6" rx="1.5"/><rect x="11.5" y="13.5" width="9" height="6" rx="1.5"/></svg></button>
        <button type="button" className="gal-seg__btn" aria-pressed={mode === 'masonry'} onClick={() => setMode('masonry')} title="瀑布流"><svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="10" rx="1.5"/><rect x="3.5" y="16.5" width="7" height="4" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="4" rx="1.5"/><rect x="13.5" y="10.5" width="7" height="10" rx="1.5"/></svg></button>
      </div>
      <div className="gal-seg gal-seg--text" role="group" aria-label="尺寸">
        {([0, 1, 2] as const).map(level => <button key={level} type="button" className="gal-seg__btn" aria-pressed={density === level} onClick={() => setDensity(level)}>{['S', 'M', 'L'][level]}</button>)}
      </div>
      <span className="gal-sub">每一张图都带着它完整的提示词。点击查看，悬停复制。</span>
      <span className="gal-count">{total ? `${total.toLocaleString()} 张` : ''}</span>
    </div>
    <nav className="gal-cats" role="group" aria-label="提示词分类">
      <button type="button" className={`gal-cat${cat === '' ? ' on' : ''}`} onClick={() => setCat('')} aria-pressed={cat === ''}>全部</button>
      {galleryCats.map(name => <button key={name} type="button" className={`gal-cat${cat === name ? ' on' : ''}`} onClick={() => setCat(name)} aria-pressed={cat === name}>{name}<small>{galleryCounts[name] ?? 0}</small></button>)}
    </nav>
    {loading ? <div className="gal-empty">正在加载画廊…</div> : items.length === 0 ? <div className="gal-empty">画廊里还没有图片。</div> : <>
      <div className="gal-grid" ref={gridRef} style={{ height: placed.height }}>
        {placed.out.map(({ item, x, y, w, h }, index) => <article className="gal-cell" key={item.id} style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h }} onClick={event => open(item, event.currentTarget)}>
          <div className="gal-card">
            <div className="gal-media" style={{ backgroundImage: `url("${(item.thumb || item.image).replace(/"/g, '%22')}")` }} />
            <span className="gal-num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <div className="gal-info">
              <span className="gal-title">{item.title}</span>
              <div className="gal-actions">
                <button className="gal-copy" type="button" onClick={event => { event.stopPropagation(); void navigator.clipboard?.writeText(item.title) }}>复制</button>
                <button className="gal-copy gal-share" type="button" title="复制分享链接" aria-label="复制分享链接" onClick={event => { event.stopPropagation(); void copyShareLink(item.id, setNotice) }}>↗</button>
              </div>
            </div>
          </div>
        </article>)}
      </div>
      {items.length < total && <button className="gal-more" type="button" onClick={() => void loadMore()} disabled={more}>{more ? '加载中…' : '加载更多'}</button>}
    </>}
  </section>
}

function MyProfile({ user, tick, onRequestLogout, onOpenResource, onPublish, onNotice }: { user: CommunityUser; tick: number; onRequestLogout: () => void; onOpenResource: (item: Resource) => void; onPublish: () => void; onNotice: (message: string) => void }) {
  const [tab, setTab] = useState<'resources' | 'discussions' | 'favorites'>('resources')
  const [resources, setResources] = useState<Resource[]>([])
  const [discussions, setDiscussions] = useState<MyDiscussion[]>([])
  const [favorites, setFavorites] = useState<Resource[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    setLoading(true)
    Promise.all([
      fetch('/api/v1/me/overview', { credentials: 'include' }).then(response => response.ok ? response.json() as Promise<{ resources?: Resource[]; discussions?: MyDiscussion[] }> : null),
      fetch('/api/v1/me/favorites', { credentials: 'include' }).then(response => response.ok ? response.json() as Promise<{ items?: Resource[] }> : null),
    ]).then(([overview, fav]) => {
      if (!active) return
      if (overview) { setResources(overview.resources || []); setDiscussions(overview.discussions || []) }
      else onNotice('暂时无法读取个人发布记录，请重新登录后再试')
      if (fav) setFavorites(fav.items || [])
    }).catch(() => { if (active) onNotice('加载个人发布记录失败，请稍后重试') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [onNotice, tick])

  return <section className="profile-page">
    <div className="profile-heading"><div><span className="eyebrow">MY SPACE · 水仙的 AI 栖地</span><h1>我的发布</h1><p>查看你分享过的资源和发起的讨论。</p></div><div className="profile-actions"><button className="button button-primary" onClick={onPublish}>＋ 发帖</button><button className="profile-logout" onClick={onRequestLogout}>退出登录</button></div></div>
    <div className="profile-summary"><div className="profile-avatar">{user.name.slice(0, 1)}</div><div className="profile-identity"><b>{user.name}</b><span>{user.email || '创作者账号'}</span></div><div className="profile-stat"><strong>{resources.length}</strong><span>已发布资源</span></div><div className="profile-stat"><strong>{discussions.length}</strong><span>发起讨论</span></div></div>
    <div className="profile-tabs" role="tablist"><button role="tab" aria-selected={tab === 'resources'} className={tab === 'resources' ? 'active' : ''} onClick={() => setTab('resources')}>我的资源 <small>{resources.length}</small></button><button role="tab" aria-selected={tab === 'discussions'} className={tab === 'discussions' ? 'active' : ''} onClick={() => setTab('discussions')}>我的讨论 <small>{discussions.length}</small></button><button role="tab" aria-selected={tab === 'favorites'} className={tab === 'favorites' ? 'active' : ''} onClick={() => setTab('favorites')}>我的收藏 <small>{favorites.length}</small></button></div>
    {loading ? <div className="profile-empty">正在读取你的发布记录…</div> : tab === 'resources' ? (resources.length ? (
      <div className="profile-resource-list">{resources.map(item => <article className="profile-resource" key={item.id}><div className="profile-resource-cover">{(item.image || item.images?.[0]) ? <img src={item.thumb || item.image || item.images![0]} alt="" loading="lazy"/> : <span>✳</span>}</div><div className="profile-resource-body"><div className="profile-resource-meta"><span>{item.category}</span><i>·</i><span>{item.type === 'tool' ? 'AI 工具' : item.type === 'workflow' ? '工作流' : item.type === 'tutorial' ? '教程' : 'AI 提示词'}</span><small>{item.createdAt ? fmtDate(item.createdAt) : ''}</small></div><h2>{item.title}</h2><p>{item.content}</p><button onClick={() => onOpenResource(item)}>查看资源 →</button><button className="profile-delete" onClick={async event => { event.stopPropagation(); if (!window.confirm(`确定删除「${item.title}」吗？删除后不可恢复。`)) return; const response = await fetch(`/api/v1/posts/${item.id}`, { method: 'DELETE', credentials: 'include' }); if (!response.ok) { onNotice('删除失败，请稍后重试'); return } onNotice('资源已删除'); window.setTimeout(() => window.location.reload(), 400) }}>删除</button></div></article>)}</div>
    ) : (
      <div className="profile-empty"><span>✳</span><h2>还没有发布过帖子</h2><p>去论坛发帖，分享提示词、工具、工作流或创作经验。</p><button className="button button-primary" onClick={onPublish}>去发帖</button></div>
    )) : tab === 'discussions' ? (discussions.length ? (
      <div className="profile-discussions">{discussions.map(item => <article key={item.id}><div><span>{item.category}</span><small>{fmtDate(item.created_at)}</small></div><h2>{item.title}</h2><p>{item.content}</p><button onClick={() => { window.location.hash = 'forum' }}>前往论坛查看 →</button></article>)}</div>
    ) : (
      <div className="profile-empty"><span>◇</span><h2>还没有发起讨论</h2><p>去论坛提问、分享经验，和创作者一起交流。</p><a className="button button-primary" href="#forum">前往论坛</a></div>
    )) : (favorites.length ? (
      <div className="profile-resource-list">{favorites.map(item => <article className="profile-resource" key={item.id}><div className="profile-resource-cover">{(item.image || item.images?.[0]) ? <img src={item.thumb || item.image || item.images![0]} alt="" loading="lazy"/> : <span>♡</span>}</div><div className="profile-resource-body"><div className="profile-resource-meta"><span>{item.category}</span><i>·</i><span>{item.author || '水仙精选'}</span></div><h2>{item.title}</h2><p>{item.content}</p><button onClick={() => onOpenResource(item)}>查看资源 →</button></div></article>)}</div>
    ) : (
      <div className="profile-empty"><span>♡</span><h2>还没有收藏资源</h2><p>看到喜欢的提示词或工具，点一下收藏就会出现在这里。</p></div>
    ))}
    <div className="profile-foot"><span>当前登录账号</span><b>{user.email || user.name}</b><button onClick={onRequestLogout}>退出登录</button></div>
  </section>
}

type ForumPost = {
  id: string; title: string; content: string; category: string; created_at: string; author: string; comment_count: number
  tags_json?: string | null; images_json?: string | null; poll_json?: string | null; like_count?: number
}
type ForumComment = { id: string; content: string; created_at: string; author: string }
type ForumPoll = { question: string; options: string[] }

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try { return JSON.parse(value) as T } catch { return fallback }
}

/** 发帖编辑器：标题 / 分类 / 标签 / 正文 / 图片 / 投票 / 预览 */
function ForumComposer({ user, categories, onClose, onPublished, setNotice }: {
  user: CommunityUser | null
  categories: string[]
  onClose: () => void
  onPublished: () => void
  setNotice: (message: string) => void
}) {
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState('讨论')
  const [body, setBody] = useState('')
  const [tagText, setTagText] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [uploading, setUploading] = useState(false)
  const [pollOn, setPollOn] = useState(false)
  const [pollQuestion, setPollQuestion] = useState('')
  const [pollOptions, setPollOptions] = useState<string[]>(['', ''])
  const [preview, setPreview] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)

  const tags = tagText.split(/[,，\s]+/).map(tag => tag.trim()).filter(Boolean).slice(0, 5)
  const pollOptionsClean = pollOptions.map(option => option.trim()).filter(Boolean)
  const pollValid = pollOn && pollQuestion.trim().length > 0 && pollOptionsClean.length >= 2

  async function uploadFiles(files: FileList | null) {
    if (!files?.length) return
    if (images.length + files.length > 9) { setError('最多上传 9 张图片'); return }
    setError('')
    setUploading(true)
    for (const file of Array.from(files)) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) { setError('仅支持 JPG、PNG、WebP 或 GIF 图片'); continue }
      if (file.size > 5 * 1024 * 1024) { setError('单张图片不能超过 5 MB'); continue }
      try {
        const form = new FormData(); form.append('file', file)
        const response = await fetch('/api/v1/upload', { method: 'POST', credentials: 'include', body: form })
        const result = await response.json().catch(() => ({})) as { url?: string; error?: string }
        if (!response.ok || !result.url) { setError(result.error || '上传失败，请稍后重试'); continue }
        setImages(previous => [...previous, result.url as string])
      } catch { setError('上传失败，请检查网络后重试') }
    }
    setUploading(false)
  }

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (body.trim().length < 10) { setError('正文至少 10 个字'); return }
    setSubmitting(true)
    try {
      const response = await fetch('/api/v1/forum/posts', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(), content: body.trim(), category, tags, images,
          poll: pollValid ? { question: pollQuestion.trim(), options: pollOptionsClean } : undefined,
        }),
      })
      const result = await response.json().catch(() => ({})) as { error?: string }
      if (!response.ok) { setError(result.error || '发帖失败，请稍后再试'); return }
      setNotice('帖子已发布'); window.setTimeout(() => setNotice(''), 2200)
      onPublished(); onClose()
    } catch { setError('发帖失败，请检查网络后重试') }
    finally { setSubmitting(false) }
  }

  return <div className="modal-backdrop" onClick={onClose}><section className="forum-compose-modal composer-modal" onClick={event => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="发起讨论">
    <button className="modal-close" onClick={onClose} type="button" aria-label="关闭">×</button>
    <div className="eyebrow">COMMUNITY FORUM</div>
    <h2>发起一场讨论</h2>
    <p>友善交流，分享真实经验，让每条讨论都对创作者有帮助。</p>
    {!user ? <div className="composer-login-hint">登录后即可发帖。</div> : preview ? <div className="composer-preview">
      <div className="composer-preview-head"><span className="forum-category">{category}</span><b>预览</b></div>
      <h3>{title || '（未填写标题）'}</h3>
      {tags.length > 0 && <div className="forum-tag-row">{tags.map(tag => <span key={tag}>#{tag}</span>)}</div>}
      <p className="composer-preview-body">{body || '（正文为空）'}</p>
      {images.length > 0 && <div className="composer-preview-images">{images.map(image => <img key={image} src={image} alt="配图"/>)}</div>}
      {pollValid && <div className="composer-preview-poll"><b>{pollQuestion}</b><ul>{pollOptionsClean.map(option => <li key={option}>{option}</li>)}</ul></div>}
    </div> : <form className="composer-form" onSubmit={publish}>
      <div className="composer-row">
        <label className="composer-field"><span>分类</span><select value={category} onChange={event => setCategory(event.target.value)}>{categories.filter(item => item !== '全部').map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="composer-field"><span>标签 <small>最多 5 个，逗号或空格分隔</small></span><input value={tagText} onChange={event => setTagText(event.target.value)} placeholder="例如：Midjourney, 人像"/></label>
      </div>
      <label className="composer-field"><span>标题</span><input value={title} onChange={event => setTitle(event.target.value)} placeholder="用一句话概括主题" minLength={4} maxLength={120} required/></label>
      <label className="composer-field"><span>正文</span><textarea value={body} onChange={event => setBody(event.target.value)} placeholder="展开说说你的问题、经验或想法…" minLength={10} maxLength={10000} rows={7} required/></label>
      <div className="composer-field">
        <span>图片 <small>{images.length}/9，点击上传</small></span>
        <div className="composer-images">
          {images.map(image => <div className="composer-image" key={image}><img src={image} alt="配图"/><button type="button" aria-label="删除图片" onClick={() => setImages(previous => previous.filter(item => item !== image))}>×</button></div>)}
          {images.length < 9 && <button type="button" className="composer-image-add" onClick={() => fileRef.current?.click()} disabled={uploading}>{uploading ? '上传中…' : '＋ 添加图片'}</button>}
        </div>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onChange={event => { void uploadFiles(event.target.files); event.currentTarget.value = '' }}/>
      </div>
      <div className="composer-field">
        <label className="composer-toggle"><input type="checkbox" checked={pollOn} onChange={event => setPollOn(event.target.checked)}/> 发起一个投票</label>
        {pollOn && <div className="composer-poll">
          <input value={pollQuestion} onChange={event => setPollQuestion(event.target.value)} placeholder="投票问题" maxLength={80}/>
          {pollOptions.map((option, index) => <div key={index} className="composer-poll-option">
            <input value={option} onChange={event => setPollOptions(previous => previous.map((item, i) => i === index ? event.target.value : item))} placeholder={`选项 ${index + 1}`} maxLength={40}/>
            {pollOptions.length > 2 && <button type="button" aria-label="删除选项" onClick={() => setPollOptions(previous => previous.filter((_, i) => i !== index))}>×</button>}
          </div>)}
          {pollOptions.length < 6 && <button type="button" className="composer-poll-add" onClick={() => setPollOptions(previous => [...previous, ''])}>＋ 添加选项</button>}
        </div>}
      </div>
      {error && <div className="composer-error" role="alert">{error}</div>}
      <div className="composer-foot">
        <button type="button" className="button button-ghost" onClick={() => setPreview(true)}>预览</button>
        <button type="submit" className="button button-primary" disabled={submitting || uploading}>{submitting ? '发布中…' : '发布讨论'}</button>
      </div>
    </form>}
    {preview && <div className="composer-foot composer-foot-preview"><button type="button" className="button button-ghost" onClick={() => setPreview(false)}>← 返回编辑</button></div>}
  </section></div>
}

function ForumView({ user, onLogin, setNotice }: { user: CommunityUser | null; onLogin: () => void; setNotice: (message: string) => void }) {
  const [posts, setPosts] = useState<ForumPost[]>([])
  const [selected, setSelected] = useState<ForumPost | null>(null)
  const [comments, setComments] = useState<ForumComment[]>([])
  const [category, setCategory] = useState('全部')
  const [sort, setSort] = useState('最新')
  const [query, setQuery] = useState('')
  const [compose, setCompose] = useState(false)
  const [reply, setReply] = useState('')
  const [votes, setVotes] = useState<{ option: number; count: number }[]>([])
  const [myVote, setMyVote] = useState<number | null>(null)
  const categories = ['全部', '提问', '分享', '讨论', '求助', '交流']
  useEffect(() => {
    const open = () => { if (user) setCompose(true); else onLogin() }
    window.addEventListener('open-forum-compose', open)
    return () => window.removeEventListener('open-forum-compose', open)
  }, [user, onLogin])
  const params = new URLSearchParams({ limit: '30', sort: sort === '热门' ? 'popular' : 'recent' })
  if (category !== '全部') params.set('category', category)
  if (query.trim()) params.set('q', query.trim())

  async function loadPosts() {
    const response = await fetch(`/api/v1/forum/posts?${params}`)
    if (response.ok) setPosts((await response.json() as { items?: ForumPost[] }).items || [])
  }
  useEffect(() => { const timer = window.setTimeout(() => { void loadPosts().catch(() => setPosts([])) }, 120); return () => window.clearTimeout(timer) }, [category, sort, query])
  async function openPost(post: ForumPost) {
    setSelected(post)
    const response = await fetch(`/api/v1/forum/posts/${post.id}`)
    if (response.ok) { const data = await response.json() as { post: ForumPost; comments: ForumComment[] }; setSelected(data.post); setComments(data.comments) }
    setVotes([]); setMyVote(null)
    if (parseJson<ForumPoll | null>(post.poll_json, null)) {
      const voteRes = await fetch(`/api/v1/forum/posts/${post.id}/votes`)
      if (voteRes.ok) { const data = await voteRes.json() as { votes?: { option: number; count: number }[] }; setVotes(data.votes || []) }
    }
  }
  async function toggleLike(post: ForumPost) {
    if (!user) { onLogin(); return }
    const response = await fetch(`/api/v1/forum/posts/${post.id}/like`, { method: 'POST', credentials: 'include' })
    if (!response.ok) return
    const result = await response.json() as { liked: boolean }
    setPosts(previous => previous.map(entry => entry.id === post.id ? { ...entry, like_count: (entry.like_count || 0) + (result.liked ? 1 : -1) } : entry))
    setSelected(previous => previous && previous.id === post.id ? { ...previous, like_count: (previous.like_count || 0) + (result.liked ? 1 : -1) } : previous)
  }
  async function vote(option: number) {
    if (!user) { onLogin(); return }
    if (!selected) return
    const response = await fetch(`/api/v1/forum/posts/${selected.id}/vote`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ option }) })
    if (!response.ok) return
    const data = await response.json() as { votes?: { option: number; count: number }[] }
    setVotes(data.votes || []); setMyVote(option)
  }
  async function submitReply(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!user) { onLogin(); return }
    if (!selected) return
    const response = await fetch(`/api/v1/forum/posts/${selected.id}/comments`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: reply }) })
    const result = await response.json().catch(() => ({})) as { error?: string }
    if (!response.ok) { setNotice(result.error || '评论失败'); window.setTimeout(() => setNotice(''), 2600); return }
    setComments(current => [...current, { id: crypto.randomUUID(), content: reply.trim(), created_at: new Date().toISOString(), author: user.name }]); setReply(''); await loadPosts()
  }
  return <section className="forum-page">
    <div className="forum-hero"><div><div className="eyebrow"><span className="live-dot"/> 水仙的AI栖地 · 交流与共创</div><h1>把想法说出来，<em>让灵感继续生长。</em></h1><p>提问、分享经验，和同好一起把 AI 创作聊透。</p></div><button className="button button-primary forum-compose-button" onClick={() => user ? setCompose(true) : onLogin()}>＋ 发起讨论</button></div>
    {selected ? <div className="forum-thread"><button className="forum-back" onClick={() => setSelected(null)}>← 返回讨论列表</button><article className="thread-main"><span className="forum-category">{selected.category}</span><h2>{selected.title}</h2><div className="forum-byline"><span className="forum-avatar">{selected.author.slice(0, 1)}</span><b>{selected.author}</b><time>{fmtTime(selected.created_at)}</time></div>
      {parseJson<string[]>(selected.tags_json, []).length > 0 && <div className="forum-tag-row">{parseJson<string[]>(selected.tags_json, []).map(tag => <span key={tag}>#{tag}</span>)}</div>}
      <p className="thread-content">{selected.content}</p>
      {parseJson<string[]>(selected.images_json, []).length > 0 && <div className="thread-images">{parseJson<string[]>(selected.images_json, []).map(image => <img key={image} src={image} alt={`${selected.title} 配图`} loading="lazy"/>)}</div>}
      {(() => { const poll = parseJson<ForumPoll | null>(selected.poll_json, null); if (!poll) return null; const total = votes.reduce((sum, item) => sum + item.count, 0); return <div className="thread-poll"><b>{poll.question}</b>{poll.options.map((option, index) => { const count = votes.find(item => item.option === index)?.count || 0; const percent = total ? Math.round(count / total * 100) : 0; return <button key={index} type="button" className={`poll-option${myVote === index ? ' on' : ''}`} onClick={() => void vote(index)}><span className="poll-bar" style={{ width: `${percent}%` }}/><span className="poll-text">{option}<small>{percent}%（{count} 票）</small></span></button> })}<small className="poll-total">{total} 人投票 · 点击选项投票</small></div> })()}
      <div className="thread-actions"><button type="button" className="thread-like" onClick={() => void toggleLike(selected)}>♡ {selected.like_count || 0}</button></div>
    </article><section className="thread-replies"><h3>评论 <span>{comments.length}</span></h3>{comments.map(comment => <article key={comment.id} className="forum-comment"><span className="forum-avatar">{comment.author.slice(0, 1)}</span><div><b>{comment.author}</b><time>{fmtTime(comment.created_at)}</time><p>{comment.content}</p></div></article>)}{!comments.length && <p className="forum-empty-replies">还没有评论，来分享你的看法。</p>}{user ? <form className="reply-form" onSubmit={submitReply}><textarea value={reply} onChange={e => setReply(e.target.value)} placeholder="写下你的评论…" minLength={2} maxLength={2000} required/><button className="button button-primary">发表评论</button></form> : <button className="forum-login-prompt" onClick={onLogin}>登录后参与评论</button>}</section></div> : <>
      <div className="forum-toolbar"><div className="forum-categories">{categories.map(item => <button key={item} className={item === category ? 'active' : ''} onClick={() => setCategory(item)}>{item}</button>)}</div><div className="forum-tools"><label className="forum-search">⌕ <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索讨论"/></label><div className="forum-sort">{['最新', '热门'].map(item => <button key={item} className={sort === item ? 'active' : ''} onClick={() => setSort(item)}>{item}</button>)}</div></div></div>
      <div className="forum-list">{posts.map(post => <article className="forum-post" key={post.id} onClick={() => void openPost(post)}><div className="forum-post-head"><span className="forum-category">{post.category}</span><time>{fmtDate(post.created_at)}</time></div><h2>{post.title}</h2><p>{post.content}</p>
        {parseJson<string[]>(post.tags_json, []).length > 0 && <div className="forum-tag-row">{parseJson<string[]>(post.tags_json, []).map(tag => <span key={tag}>#{tag}</span>)}</div>}
        {parseJson<string[]>(post.images_json, []).length > 0 && <div className="forum-post-thumbs">{parseJson<string[]>(post.images_json, []).slice(0, 3).map(image => <img key={image} src={image} alt="" loading="lazy"/>)}</div>}
        {post.poll_json && <span className="forum-poll-badge">投票</span>}
        <div className="forum-post-foot"><span className="forum-avatar">{post.author.slice(0, 1)}</span><b>{post.author}</b><span className="forum-reply-count">▤ {post.comment_count} 条评论</span><span className="forum-like-count">♡ {post.like_count || 0}</span></div></article>)}</div>
      {!posts.length && <div className="forum-empty"><span>✳</span><h2>这里等你开启第一场讨论</h2><p>分享一次创作经验，或提出你正在思考的问题。</p><button className="button button-primary" onClick={() => user ? setCompose(true) : onLogin()}>发起第一条讨论</button></div>}
    </>}
    {compose && <ForumComposer user={user} categories={categories} onClose={() => setCompose(false)} onPublished={() => { void loadPosts() }} setNotice={setNotice}/>}
  </section>
}

export default App
