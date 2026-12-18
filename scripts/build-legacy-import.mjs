import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { existsSync } from 'node:fs'
const here = path.dirname(fileURLToPath(import.meta.url))
const sourceData = path.resolve(here, '../../data')
// 数据源：优先用本机最新的提示词仓库（含 thumb 缩略图字段），回退到旧 data/
const alt = process.env.LEGACY_DATA_DIR || 'C:/Users/lianxiang/WorkBuddy/2026-07-23-09-09-54/shuixian-unified-1215/data'
const sourceDataResolved = existsSync(path.join(alt, 'prompts.part1.json')) ? alt : sourceData
const outputDir = path.resolve(here, 'import')
const sampleOnly = process.argv.includes('--sample')
const outputFile = path.join(outputDir, sampleOnly ? 'legacy-sample.sql' : 'legacy-prompts')
const quote = value => `'${String(value ?? '').replaceAll("'", "''")}'`
const asArray = value => Array.isArray(value) ? value : []

const rows = []
for (const part of [1, 2, 3]) {
  const file = path.join(sourceDataResolved, `prompts.part${part}.json`)
  const entries = JSON.parse(await readFile(file, 'utf8'))
  for (const entry of entries) {
    const tags = [...new Set([...asArray(entry.themes), ...asArray(entry.styles), entry.category, entry.group, entry.subtype].filter(Boolean))]
    rows.push({
      id: `legacy-${entry.id}`,
      legacyId: entry.id,
      title: entry.title,
      content: entry.prompt,
      category: entry.category,
      group: entry.group,
      tags,
      image: entry.image || entry.thumb || null,
      thumb: entry.thumb || null,
      images: asArray(entry.images).slice(0, 20),
      likes: 0, // 旧站 likes 是导入时的假数据，统一置 0（真实点赞只来自社区互动）
    })
  }
}

const importRows = sampleOnly
  ? [...new Set(rows.map(row => row.group).filter(Boolean))].flatMap(group => {
      const inGroup = rows.filter(row => row.group === group)
      const imageReady = inGroup.filter(row => row.image && !row.image.startsWith('images/twitter/'))
      return imageReady.slice(0, 8)
    })
  : rows

let batchSql = ''
const files = []
for (let i = 0; i < importRows.length; i += 4) {
  const batch = importRows.slice(i, i + 4)
  const values = batch.map(row => `(${[
    quote(row.id), row.legacyId, quote(row.title), quote(row.content), quote(row.category),
    quote(JSON.stringify(row.tags)), row.image ? quote(row.image) : 'NULL', quote(JSON.stringify(row.images)), row.likes,
    quote('2026-12-17T00:00:00.000Z'), quote('legacy'), quote('published'), quote('prompt'), row.thumb ? quote(row.thumb) : 'NULL',
  ].join(', ')})`).join(',\n')
  const statements = []
  statements.push(`INSERT INTO resources (id, legacy_id, title, content, category, tags_json, cover_image, images_json, like_count, created_at, origin, status, type, thumb) VALUES\n${values} ON CONFLICT(id) DO UPDATE SET title=excluded.title, content=excluded.content, category=excluded.category, tags_json=excluded.tags_json, cover_image=excluded.cover_image, images_json=excluded.images_json, like_count=excluded.like_count, thumb=excluded.thumb;`)
  statements.push(`DELETE FROM resources_fts WHERE resource_id IN (${batch.map(row => quote(row.id)).join(', ')});`)
  const ftsValues = batch.map(row => `(${quote(row.id)}, ${quote(row.title)}, ${quote(row.content)}, ${quote(row.category)}, ${quote(row.tags.join(' '))})`).join(',\n')
  statements.push(`INSERT INTO resources_fts (resource_id, title, content, category, tags) VALUES\n${ftsValues};`)
  const nextSql = `${statements.join('\n')}\n\n`
  if (!sampleOnly && batchSql.length + nextSql.length > 500_000) {
    files.push(batchSql)
    batchSql = ''
  }
  batchSql += nextSql
}

await mkdir(outputDir, { recursive: true })
if (sampleOnly) {
  await writeFile(outputFile, batchSql, 'utf8')
  console.log(`Prepared ${importRows.length} legacy prompts in ${outputFile}`)
} else {
  if (batchSql) files.push(batchSql)
  const fullDir = outputFile
  await mkdir(fullDir, { recursive: true })
  for (let i = 0; i < files.length; i++) await writeFile(path.join(fullDir, `part-${String(i + 1).padStart(3, '0')}.sql`), files[i], 'utf8')
  console.log(`Prepared ${importRows.length} legacy prompts in ${files.length} SQL files under ${fullDir}`)
}
