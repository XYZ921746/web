#!/usr/bin/env node
// 扫描 GitHub topic，生成 store/community.json（自动收录的第三方插件索引）。
// 由 .github/workflows/community.yml 定时运行：作者只需给仓库打 topic 并在根目录放
// manifest.json，无需投稿；条目一律按未审核处理，不写 reviewed。
//
// 测试用环境变量：GITHUB_API / GITHUB_RAW 可指向本地 mock，COMMUNITY_OUT 可改输出路径。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TOPIC = process.env.ELAINACHAT_TOPIC || 'elainachat-mod'
const API = (process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '')
const RAW = (process.env.GITHUB_RAW || 'https://raw.githubusercontent.com').replace(/\/+$/, '')
const OUT = process.env.COMMUNITY_OUT || resolve(ROOT, 'store', 'community.json')
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
const MAX_PAGES = Number(process.env.MAX_PAGES || 10)
const PER_PAGE = 100
const EXCLUDED = new Set(
  (process.env.EXCLUDED_REPOS || 'XYZ921746/ElainaChat-mod,XYZ921746/web')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
)
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const headers = {
  'User-Agent': 'ElainaChat-topic-scan',
  Accept: 'application/vnd.github+json',
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
}

async function request(url, opts = {}) {
  let lastErr
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { ...opts, headers: { ...headers, ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) })
      if (res.ok) return res
      if (res.status === 404) return res
      lastErr = new Error(`${url}: HTTP ${res.status}`)
      if (res.status === 403 || res.status === 429) await sleep(3000 * (attempt + 1))
    } catch (err) {
      lastErr = err
    }
    if (attempt < 2) await sleep(1000 * (attempt + 1))
  }
  throw lastErr || new Error(`请求失败：${url}`)
}

async function searchRepos() {
  const query = `topic:${TOPIC} fork:false archived:false`
  const out = []
  const seen = new Set()
  for (let page = 1; page <= MAX_PAGES; page++) {
    const params = new URLSearchParams({ q: query, sort: 'stars', order: 'desc', per_page: String(PER_PAGE), page: String(page) })
    const res = await request(`${API}/search/repositories?${params}`)
    if (!res.ok) throw new Error(`GitHub Search HTTP ${res.status}`)
    const data = await res.json()
    const items = Array.isArray(data.items) ? data.items : []
    for (const repo of items) {
      if (!repo || typeof repo.full_name !== 'string') continue
      if (repo.fork === true || repo.archived === true) continue
      const key = repo.full_name.toLowerCase()
      if (EXCLUDED.has(key) || seen.has(key)) continue
      seen.add(key)
      out.push(repo)
    }
    if (items.length < PER_PAGE) break
    if (typeof data.total_count === 'number' && page * PER_PAGE >= data.total_count) break
  }
  return out
}

function safeEntry(raw) {
  const value = String(raw || '').trim()
  if (!value || value.startsWith('/') || value.includes('\\')) return ''
  if (value.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return ''
  return value
}

async function readManifest(repo) {
  const res = await request(`${RAW}/${repo.full_name}/HEAD/manifest.json`)
  if (!res.ok) return null
  let manifest
  try {
    manifest = await res.json()
  } catch {
    return null
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null
  const id = typeof manifest.id === 'string' ? manifest.id.trim() : ''
  if (!ID_RE.test(id)) return null
  const version = typeof manifest.version === 'string' && manifest.version.trim() ? manifest.version.trim() : '0.0.0'
  const entry = safeEntry(manifest.entry || 'index.js')
  if (!entry) return null
  const name = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : repo.name
  return {
    id,
    name,
    version,
    entry,
    description: typeof manifest.description === 'string' ? manifest.description.trim() : '',
  }
}

function entryOf(repo, manifest) {
  const owner = repo.owner && repo.owner.login ? repo.owner.login : repo.full_name.split('/')[0]
  const repoUrl = `https://github.com/${repo.full_name}`
  const license = repo.license && repo.license.spdx_id && repo.license.spdx_id !== 'NOASSERTION'
    ? repo.license.spdx_id
    : ''
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    kind: 'ui',
    prerequisite: false,
    platform: 'universal',
    author: owner,
    authorUrl: `https://github.com/${owner}`,
    license,
    readmeUrl: repoUrl,
    description: manifest.description || (typeof repo.description === 'string' ? repo.description : ''),
    thirdParty: true,
    depends: [],
    downloadUrl: `https://codeload.github.com/${repo.full_name}/zip/HEAD`,
    sourceRepo: repoUrl,
  }
}

async function main() {
  const repos = await searchRepos()
  console.log(`topic:${TOPIC} 命中 ${repos.length} 个仓库`)
  const entries = []
  const byId = new Map()
  let skipped = 0
  for (const repo of repos) {
    let manifest
    try {
      manifest = await readManifest(repo)
    } catch (err) {
      console.warn(`${repo.full_name}：读取 manifest 失败：${err.message}`)
      skipped++
      continue
    }
    if (!manifest) {
      console.warn(`${repo.full_name}：根目录没有合法的 manifest.json，跳过`)
      skipped++
      continue
    }
    const stars = Number(repo.stargazers_count) || 0
    const prev = byId.get(manifest.id)
    if (prev) {
      if (stars > prev.stars) {
        console.warn(`${repo.full_name}：id「${manifest.id}」与 ${prev.repo.full_name} 冲突，保留 star 更高的后者`)
        const idx = entries.findIndex((e) => e.id === manifest.id)
        if (idx >= 0) entries.splice(idx, 1, entryOf(repo, manifest))
        byId.set(manifest.id, { repo, stars })
      } else {
        console.warn(`${repo.full_name}：id「${manifest.id}」与 ${prev.repo.full_name} 冲突，跳过`)
      }
      continue
    }
    byId.set(manifest.id, { repo, stars })
    entries.push(entryOf(repo, manifest))
  }
  entries.sort((a, b) => String(a.id).localeCompare(String(b.id)))

  const comment = `本文件由 scripts/scan-topic.mjs 扫描 GitHub topic:${TOPIC} 自动生成，手工改动会被覆盖。自动收录条目按未审核处理；人工确认后在 store/index.json 里补 reviewed 才会进入已审核列表。`
  let prev = null
  try {
    prev = JSON.parse(readFileSync(OUT, 'utf8'))
  } catch { /* 首次生成 */ }
  // 只比较会变的内容：generatedAt 每次都会变，拿它比较会导致每次提交都产生空 diff。
  if (prev && prev.source === `topic:${TOPIC}` && prev.comment === comment &&
      JSON.stringify(prev.plugins || []) === JSON.stringify(entries)) {
    console.log(`索引无变化（${entries.length} 个自动收录条目，跳过 ${skipped} 个仓库）`)
    return
  }
  const doc = {
    comment,
    generatedAt: new Date().toISOString(),
    source: `topic:${TOPIC}`,
    plugins: entries,
  }
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  console.log(`已写入 ${OUT}：${entries.length} 个自动收录条目（跳过 ${skipped} 个仓库）`)
}

main().catch((err) => {
  console.error(`扫描失败：${err && err.message ? err.message : err}`)
  process.exit(1)
})
