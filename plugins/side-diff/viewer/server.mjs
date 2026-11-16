#!/usr/bin/env node
// side-diff 뷰어. 내 PC(127.0.0.1)에서만 접속되는 읽기 전용 서버로, git과 로컬 히스토리를 읽어 화면에 넘긴다.
//   node server.mjs serve --root <폴더> --history <폴더> [--keep-days N]
//   node server.mjs open <http://127.0.0.1:포트/...>
//   node server.mjs prune --history <폴더> [--keep-days N]
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MB = 1024 * 1024
// 한 파일에서 비교해 보여 줄 최대 크기
const MAX_FILE = 3 * MB
const MAX_CHANGES = 3000
const MAX_LOCAL = 300
const MAX_LOCAL_SCAN = 5000
const KEEP_ENTRIES = 2000
// 받을·보낼 커밋 목록, 브랜치 목록, 폴더 목록에서 한 번에 보여 줄 최대 개수
const MAX_SYNC = 200
const MAX_BRANCHES = 500
const MAX_DIRS = 2000
// 목록용 파일이 없는 내용 파일은 이만큼 지난 뒤에 지운다(기록을 쓰는 도중일 수 있다).
const ORPHAN_GRACE_MS = 60 * 60 * 1000
// 화면 설정(localStorage)이 유지되도록 먼저 시도하는 포트. 쓰는 중이면 빈 포트를 받는다.
const PREFERRED_PORT = 47613
const IDLE_EXIT_MS = 8 * 60 * 60 * 1000
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
// 저장소 설정이 외부 명령을 실행시키지 못하게 하고, 한글 경로를 그대로 받는다.
// 서명 확인(gpg 프로그램), 외부 diff 도구, 페이저처럼 설정으로 실행되는 것도 끈다.
const GIT_SAFE = [
  '--no-optional-locks',
  '--no-pager',
  '-c',
  'core.quotepath=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'diff.external=',
]
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
delete GIT_ENV.GIT_EXTERNAL_DIFF

// PATH에서 실행 파일의 절대 경로를 찾는다. 이름만 넘기면 Windows에서는 작업 폴더(사용자가 고른 폴더)에
// 있는 같은 이름의 파일이 먼저 실행될 수 있다.
function findExe(name) {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    for (const file of names) {
      const full = path.join(dir, file)
      if (existsSync(full)) return full
    }
  }

  return undefined
}

const GIT = findExe('git')
const HASH = /^[0-9a-f]{7,40}$/i
const ENTRY_ID = /^\d{13}-[0-9a-f]{8}$/
// 브랜치는 전체 이름(refs/heads/…, refs/remotes/…)으로만 받는다. 옵션이나 범위 표기로 읽힐 글자는 받지 않는다.
const REF = /^refs\/(heads|remotes)\/[^\s~^:?*[\\\x00-\x20\x7f]+$/
// 폴더 찾아보기에서 감추는 Windows 시스템 폴더
const SKIP_DIRS = new Set(['system volume information', '$recycle.bin', 'config.msi', 'recovery'])

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/diff.js': ['diff.js', 'text/javascript; charset=utf-8'],
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function flags(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i]
    if (name.startsWith('--')) out[name.slice(2)] = argv[++i] ?? ''
  }

  return out
}

function git(cwd, args, max = 32 * MB) {
  return new Promise((resolve, reject) => {
    if (GIT === undefined) return reject(new HttpError(500, 'git을 찾을 수 없습니다. PATH에 git이 있는지 확인해 주세요.'))
    execFile(
      GIT,
      [...GIT_SAFE, ...args],
      { cwd, encoding: 'buffer', maxBuffer: max, windowsHide: true, timeout: 20_000, env: GIT_ENV },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
  })
}

async function gitText(cwd, args) {
  return (await git(cwd, args)).toString('utf8')
}

function isInside(parent, child) {
  const rel = path.relative(parent, child)

  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function slash(p) {
  return p.split(path.sep).join('/')
}

// 사용자가 넣은 경로가 어느 저장소의 어느 하위 경로인지 찾는다.
async function locate(root, input) {
  const raw = typeof input === 'string' && input.trim() !== '' ? input.trim() : root
  if (raw.includes('\0')) throw new HttpError(400, '경로에 쓸 수 없는 문자가 있습니다.')
  if (/^[\\/]{2}/.test(raw)) throw new HttpError(400, '네트워크 경로는 지원하지 않습니다.')
  const abs = path.resolve(root, raw)
  let stat
  try {
    stat = await fs.stat(abs)
  } catch {
    throw new HttpError(404, `경로를 찾을 수 없습니다: ${abs}`)
  }
  const isFile = !stat.isDirectory()
  const dir = isFile ? path.dirname(abs) : abs
  let top = ''
  try {
    top = (await gitText(dir, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    // git 저장소가 아니면 로컬 히스토리만 볼 수 있다
  }
  if (top === '') return { abs, isFile, repo: null, scope: '' }
  const repo = path.resolve(top)
  // 대소문자나 링크 때문에 경로가 어긋나면 저장소 전체를 대상으로 한다.
  const scope = isInside(repo, abs) ? slash(path.relative(repo, abs)) : ''

  return { abs, isFile, repo, scope }
}

function needRepo(loc) {
  if (loc.repo === null) throw new HttpError(400, 'git 저장소가 아닌 경로입니다.')

  return loc.repo
}

async function info(root, loc) {
  let branch = ''
  let head = ''
  if (loc.repo !== null) {
    try {
      branch = (await gitText(loc.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
      head = (await gitText(loc.repo, ['rev-parse', '--short', 'HEAD'])).trim()
    } catch {
      // 커밋이 아직 없는 저장소
    }
  }

  return { ...loc, branch, head, root }
}

function changeKind(xy) {
  if (xy === '??') return 'added'
  if (xy.includes('D')) return 'deleted'
  if (xy[0] === 'R') return 'renamed'
  if (xy[0] === 'A' || xy[0] === 'C') return 'added'

  return 'modified'
}

// 마지막 커밋(HEAD) 대비 작업 폴더의 변경 파일
async function changes(loc) {
  const repo = needRepo(loc)
  const out = await gitText(repo, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    loc.scope === '' ? '.' : loc.scope,
  ])
  const parts = out.split('\0')
  const files = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const file = entry.slice(3)
    // 이름이 바뀐 항목은 다음 칸에 이전 이름이 온다.
    const oldFile = xy[0] === 'R' || xy[0] === 'C' ? parts[++i] : undefined
    // 하위 저장소 폴더처럼 파일이 아닌 항목은 뺀다.
    if (file.endsWith('/')) continue
    files.push({ file, kind: changeKind(xy), ...(oldFile ? { oldFile } : {}) })
  }
  files.sort((a, b) => a.file.localeCompare(b.file))

  return { files: files.slice(0, MAX_CHANGES), total: files.length }
}

function clamp(value, min, max, fallback) {
  const n = Number.parseInt(value ?? '', 10)

  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n))
}

// revs(커밋 해시, ^해시)에 해당하는 커밋을 최근 순으로 준다. revs가 비면 현재 브랜치(HEAD)다.
async function logRows(repo, revs, scope, skip, limit) {
  const format = `${['%H', '%h', '%an', '%at', '%s', '%D'].join('%x1f')}%x1e`
  let out = ''
  try {
    out = await gitText(repo, [
      'log',
      '--no-show-signature',
      `--format=${format}`,
      `--skip=${skip}`,
      '-n',
      String(limit + 1),
      ...revs,
      '--',
      scope === '' ? '.' : scope,
    ])
  } catch {
    // 커밋이 아직 없는 저장소는 빈 목록이다. 그 밖의 실패를 "커밋 0개"로 보이면 안 되므로 오류로 알린다.
    if (revs.length > 0 || (await hasHead(repo))) throw new HttpError(500, '커밋 이력을 읽지 못했습니다. 새로고침해 주세요.')
  }
  const commits = out
    .split('\x1e')
    .map(row => row.replace(/^\s+/, '').split('\x1f'))
    .filter(cols => cols.length >= 6)
    .map(([hash, short, author, at, subject, refs]) => ({
      hash,
      short,
      author,
      at: Number(at) * 1000,
      subject,
      refs: refs === '' ? [] : refs.split(', '),
    }))

  return { commits: commits.slice(0, limit), hasMore: commits.length > limit }
}

async function hasHead(repo) {
  try {
    await gitText(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])

    return true
  } catch {
    return false
  }
}

function needRef(value) {
  if (typeof value !== 'string' || !REF.test(value) || value.includes('..') || value.includes('@{')) {
    throw new HttpError(400, '브랜치 이름이 올바르지 않습니다.')
  }

  return value
}

// 브랜치가 가리키는 커밋의 해시. git에는 이름 대신 이 해시를 넘긴다.
async function hashOf(repo, ref) {
  let hash = ''
  try {
    hash = (await gitText(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim()
  } catch {
    // 아래에서 없는 브랜치로 처리한다
  }
  if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new HttpError(404, '브랜치를 찾을 수 없습니다. 새로고침해 주세요.')

  return hash
}

// 지금 체크아웃된 브랜치의 전체 이름. 브랜치가 아닌 커밋을 보고 있으면(detached HEAD) null이다.
async function currentRef(repo) {
  try {
    const ref = (await gitText(repo, ['symbolic-ref', '--quiet', 'HEAD'])).trim()

    return REF.test(ref) ? ref : null
  } catch {
    return null
  }
}

async function log(loc, query) {
  const repo = needRepo(loc)
  const skip = clamp(query.get('skip'), 0, 1_000_000, 0)
  const limit = clamp(query.get('limit'), 1, 200, 50)
  const ref = query.get('ref')
  const revs = ref ? [await hashOf(repo, needRef(ref))] : []

  return logRows(repo, revs, loc.scope, skip, limit)
}

async function branches(loc) {
  const repo = needRepo(loc)
  const format = ['%(refname)', '%(refname:short)', '%(upstream:short)'].join('%1f')
  const out = await gitText(repo, ['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes'])
  const list = out
    .split('\n')
    .map(row => row.split('\x1f'))
    // origin/HEAD는 원격의 기본 브랜치를 가리키는 별칭이라 뺀다.
    .filter(cols => cols.length >= 3 && REF.test(cols[0]) && !/^refs\/remotes\/[^/]+\/HEAD$/.test(cols[0]))
    .map(([ref, name, upstream]) => ({ ref, name, kind: ref.startsWith('refs/heads/') ? 'local' : 'remote', upstream }))

  return { current: await currentRef(repo), branches: list.slice(0, MAX_BRANCHES), total: list.length }
}

// 마지막으로 fetch(pull 포함)한 시각. 한 번도 하지 않았으면 null이다.
async function fetchedAt(repo) {
  try {
    const dir = (await gitText(repo, ['rev-parse', '--absolute-git-dir'])).trim()

    return (await fs.stat(path.join(dir, 'FETCH_HEAD'))).mtimeMs
  } catch {
    return null
  }
}

// 브랜치와 그 업스트림(연결된 원격 브랜치) 사이의 받을 커밋·보낼 커밋.
// 원격에 접속하지 않고, 마지막 fetch 때 받아 둔 정보만 읽는다.
async function sync(loc, query) {
  const repo = needRepo(loc)
  const given = query.get('ref')
  const ref = given ? needRef(given) : await currentRef(repo)
  const empty = { commits: [], hasMore: false }
  const none = { ref, upstream: null, isGone: false, fetchedAt: await fetchedAt(repo), incoming: empty, outgoing: empty }
  if (ref === null || !ref.startsWith('refs/heads/')) return none
  let up = ''
  try {
    up = (await gitText(repo, ['for-each-ref', '--format=%(upstream)', ref])).split('\n')[0].trim()
  } catch {
    // 업스트림을 읽지 못하면 없는 것으로 본다
  }
  if (!REF.test(up)) return none
  const upstream = up.replace(/^refs\/(heads|remotes)\//, '')
  let mine
  let theirs
  try {
    mine = await hashOf(repo, ref)
    theirs = await hashOf(repo, up)
  } catch {
    // 원격 브랜치가 지워졌거나 아직 커밋이 없는 브랜치
    return { ...none, upstream, isGone: true }
  }

  return {
    ...none,
    upstream,
    incoming: await logRows(repo, [theirs, `^${mine}`], loc.scope, 0, MAX_SYNC),
    outgoing: await logRows(repo, [mine, `^${theirs}`], loc.scope, 0, MAX_SYNC),
  }
}

async function drives() {
  const found = await Promise.all(
    [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(async letter => {
      try {
        await fs.stat(`${letter}:\\`)

        return `${letter}:\\`
      } catch {
        return null
      }
    }),
  )

  return found.filter(Boolean)
}

// 찾아보기 창에 보여 줄 하위 폴더 목록. 폴더 이름만 주고 파일은 읽지 않는다.
async function dirs(root, query) {
  const isWindows = process.platform === 'win32'
  const base = { root, home: os.homedir(), hasDrives: isWindows }
  let raw = (query.get('dir') ?? '').trim()
  if (raw === '') {
    if (isWindows) {
      const entries = (await drives()).map(drive => ({ name: drive, path: drive }))

      return { ...base, dir: '', parent: null, entries, total: entries.length }
    }
    raw = '/'
  }
  if (raw.includes('\0')) throw new HttpError(400, '경로에 쓸 수 없는 문자가 있습니다.')
  if (/^[\\/]{2}/.test(raw)) throw new HttpError(400, '네트워크 경로는 지원하지 않습니다.')
  if (!path.isAbsolute(raw)) throw new HttpError(400, '전체 경로가 필요합니다.')
  let abs = path.resolve(raw)
  let names
  try {
    if (!(await fs.stat(abs)).isDirectory()) abs = path.dirname(abs)
    names = await fs.readdir(abs, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, `경로를 찾을 수 없습니다: ${abs}`)
    throw new HttpError(403, `폴더를 열 수 없습니다: ${abs}`)
  }
  const entries = names
    .filter(one => one.isDirectory() && !SKIP_DIRS.has(one.name.toLowerCase()))
    .map(one => ({ name: one.name, path: path.join(abs, one.name) }))
    .sort((x, y) => x.name.localeCompare(y.name))
  const up = path.dirname(abs)
  // 드라이브 맨 위에서 한 번 더 올라가면 드라이브 목록이다.
  const parent = up !== abs ? up : isWindows ? '' : null

  return { ...base, dir: abs, parent, entries: entries.slice(0, MAX_DIRS), total: entries.length }
}

function needHash(value) {
  if (typeof value !== 'string' || !HASH.test(value)) throw new HttpError(400, '커밋 해시가 올바르지 않습니다.')

  return value
}

// 커밋과 그 첫 번째 부모. 부모가 없으면(첫 커밋) 빈 트리와 비교한다.
async function parentOf(repo, hash) {
  let line
  try {
    line = (await gitText(repo, ['rev-list', '--parents', '-n', '1', hash])).trim().split(/\s+/)
  } catch {
    throw new HttpError(404, '커밋을 찾을 수 없습니다.')
  }

  return { full: line[0], parent: line[1] ?? null, isMerge: line.length > 2 }
}

async function commit(loc, query) {
  const repo = needRepo(loc)
  const { full, parent, isMerge } = await parentOf(repo, needHash(query.get('hash')))
  const out = await gitText(repo, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--name-status',
    '-z',
    '-M',
    parent ?? EMPTY_TREE,
    full,
    '--',
    loc.scope === '' ? '.' : loc.scope,
  ])
  const parts = out.split('\0')
  const files = []
  for (let i = 0; i + 1 < parts.length; ) {
    const status = parts[i]
    if (status[0] === 'R' || status[0] === 'C') {
      files.push({ file: parts[i + 2], oldFile: parts[i + 1], kind: status[0] === 'R' ? 'renamed' : 'added' })
      i += 3
    } else {
      const kind = status[0] === 'A' ? 'added' : status[0] === 'D' ? 'deleted' : 'modified'
      files.push({ file: parts[i + 1], kind })
      i += 2
    }
  }
  const [body, author, at] = (await gitText(repo, ['show', '-s', '--no-show-signature', '--format=%B%x1f%an%x1f%at', full])).split('\x1f')

  return {
    hash: full,
    parent,
    isMerge,
    message: body.trim(),
    author,
    at: Number(at) * 1000,
    files: files.slice(0, MAX_CHANGES),
    total: files.length,
  }
}

function needFile(value) {
  const bad =
    typeof value !== 'string' ||
    value === '' ||
    value.includes('\0') ||
    path.isAbsolute(value) ||
    /^[a-zA-Z]:/.test(value) ||
    value.split(/[\\/]/).includes('..')
  if (bad) throw new HttpError(400, '파일 경로가 올바르지 않습니다.')

  return value
}

function decode(buf) {
  if (buf.subarray(0, 8000).includes(0)) return { state: 'binary' }
  for (const encoding of ['utf-8', 'euc-kr']) {
    try {
      return { state: 'ok', text: new TextDecoder(encoding, { fatal: true }).decode(buf), encoding }
    } catch {
      // 다음 인코딩으로 읽어 본다
    }
  }

  return { state: 'ok', text: buf.toString('latin1'), encoding: 'latin1' }
}

// 커밋(rev)에 들어 있는 파일 내용
async function blobAt(repo, rev, file) {
  let buf
  try {
    buf = await git(repo, ['cat-file', 'blob', `${rev}:${file}`], MAX_FILE + 1)
  } catch (error) {
    return { state: error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'large' : 'missing' }
  }

  return buf.length > MAX_FILE ? { state: 'large' } : decode(buf)
}

// 작업 폴더에 있는 파일 내용. 저장소 밖을 가리키는 링크는 읽지 않는다.
async function fileAt(repo, file) {
  const abs = path.join(repo, file)
  try {
    const stat = await fs.stat(abs)
    if (!stat.isFile()) return { state: 'other' }
    if (stat.size > MAX_FILE) return { state: 'large' }
    if (!isInside(await fs.realpath(repo), await fs.realpath(abs))) return { state: 'other' }

    return decode(await fs.readFile(abs))
  } catch {
    return { state: 'missing' }
  }
}

async function fileDiff(loc, query) {
  const repo = needRepo(loc)
  const file = needFile(query.get('file'))
  const oldFile = query.get('oldFile') ? needFile(query.get('oldFile')) : file
  if (query.get('kind') === 'commit') {
    const { full, parent } = await parentOf(repo, needHash(query.get('hash')))
    const before = parent === null ? { state: 'missing' } : await blobAt(repo, parent, oldFile)

    return {
      before,
      after: await blobAt(repo, full, file),
      beforeLabel: parent === null ? '(이전 커밋 없음)' : parent.slice(0, 7),
      afterLabel: full.slice(0, 7),
    }
  }

  return {
    before: await blobAt(repo, 'HEAD', oldFile),
    after: await fileAt(repo, file),
    beforeLabel: '마지막 커밋(HEAD)',
    afterLabel: '작업 폴더',
  }
}

function sameCase(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p
}

async function metaNames(dir) {
  try {
    return (await fs.readdir(dir))
      .filter(name => name.endsWith('.meta.json') && ENTRY_ID.test(name.slice(0, -'.meta.json'.length)))
      .sort()
      .reverse()
  } catch {
    return []
  }
}

// 모드가 남긴 로컬 히스토리 중 지정 경로 아래 파일의 기록을 최근 순으로 준다.
async function localList(history, loc) {
  const base = sameCase(path.resolve(loc.abs))
  const entries = []
  for (const name of (await metaNames(history)).slice(0, MAX_LOCAL_SCAN)) {
    if (entries.length >= MAX_LOCAL) break
    let meta
    try {
      meta = JSON.parse(await fs.readFile(path.join(history, name), 'utf8'))
    } catch {
      continue
    }
    if (typeof meta?.file !== 'string' || typeof meta.at !== 'number') continue
    const file = path.resolve(meta.file)
    if (!isInside(base, sameCase(file))) continue
    entries.push({
      id: name.slice(0, -'.meta.json'.length),
      at: meta.at,
      file,
      rel: loc.isFile ? path.basename(file) : slash(path.relative(path.resolve(loc.abs), file)),
      tool: typeof meta.tool === 'string' ? meta.tool : '',
      isNew: meta.hasBefore === false,
    })
  }

  return { entries }
}

function side(text) {
  if (typeof text !== 'string') return { state: 'missing' }

  return text.includes('\0') ? { state: 'binary' } : { state: 'ok', text, encoding: 'utf-8' }
}

async function localDiff(history, query) {
  const id = query.get('id') ?? ''
  if (!ENTRY_ID.test(id)) throw new HttpError(400, '기록 번호가 올바르지 않습니다.')
  let data
  try {
    data = JSON.parse(await fs.readFile(path.join(history, `${id}.data.json`), 'utf8'))
  } catch {
    throw new HttpError(404, '기록을 찾을 수 없습니다. 보관 기간이 지나 지워졌을 수 있습니다.')
  }

  return { before: side(data?.before), after: side(data?.after), beforeLabel: '수정 전', afterLabel: '수정 후' }
}

// 보관 기간이 지났거나 개수 상한을 넘은 기록을 지운다.
async function prune(history, keepDays) {
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000
  const names = await metaNames(history)
  let removed = 0
  for (const [index, name] of names.entries()) {
    const id = name.slice(0, -'.meta.json'.length)
    if (index < KEEP_ENTRIES && Number(id.slice(0, 13)) >= cutoff) continue
    // 내용 파일부터 지운다. 중간에 실패해도 목록용 파일이 남아 다음 정리 때 다시 지운다.
    await fs.rm(path.join(history, `${id}.data.json`), { force: true })
    await fs.rm(path.join(history, name), { force: true })
    removed++
  }

  // 목록용 파일 없이 남은 내용 파일도 지운다. 지금 쓰는 중일 수 있는 최근 것은 둔다.
  const known = new Set((await metaNames(history)).map(name => name.slice(0, -'.meta.json'.length)))
  const recent = Date.now() - ORPHAN_GRACE_MS
  let others = []
  try {
    others = await fs.readdir(history)
  } catch {
    // 기록 폴더가 아직 없다
  }
  for (const name of others) {
    if (!name.endsWith('.data.json')) continue
    const id = name.slice(0, -'.data.json'.length)
    if (!ENTRY_ID.test(id) || known.has(id) || Number(id.slice(0, 13)) > recent) continue
    await fs.rm(path.join(history, name), { force: true })
    removed++
  }

  return removed
}

function keepDaysOf(value) {
  return clamp(value, 1, 365, 14)
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

async function serve(options) {
  const root = path.resolve(options.root || process.cwd())
  const history = path.resolve(options.history || path.join(root, '.side-diff-history'))
  const token = crypto.randomBytes(24).toString('hex')
  let port = 0
  let lastSeen = Date.now()

  const isToken = given => {
    if (typeof given !== 'string') return false
    const a = Buffer.from(given)
    const b = Buffer.from(token)

    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  const handle = async (req, res) => {
    lastSeen = Date.now()
    if (req.method !== 'GET') throw new HttpError(405, 'GET만 지원합니다.')
    // 다른 이름으로 이 주소에 접속시키는 공격(DNS rebinding)을 막는다.
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
    if (!hosts.includes(req.headers.host ?? '')) throw new HttpError(403, '허용되지 않은 접속입니다.')
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    const asset = STATIC[url.pathname]
    if (asset !== undefined) {
      return send(res, 200, await fs.readFile(path.join(HERE, 'public', asset[0])), asset[1])
    }
    if (url.pathname === '/favicon.ico') return send(res, 204, '')
    if (!url.pathname.startsWith('/api/')) throw new HttpError(404, '없는 주소입니다.')
    const origin = req.headers.origin
    if (origin !== undefined && !hosts.some(host => origin === `http://${host}`)) {
      throw new HttpError(403, '허용되지 않은 접속입니다.')
    }
    if (!isToken(req.headers['x-side-diff-token'])) {
      throw new HttpError(401, '접속 키가 맞지 않습니다. Claude Code 패널에서 비교 창을 다시 열어 주세요.')
    }
    const query = url.searchParams
    const name = url.pathname.slice('/api/'.length)
    if (name === 'local-diff') return send(res, 200, await localDiff(history, query))
    if (name === 'dirs') return send(res, 200, await dirs(root, query))
    const loc = await locate(root, query.get('path'))
    if (name === 'info') return send(res, 200, await info(root, loc))
    if (name === 'changes') return send(res, 200, await changes(loc))
    if (name === 'log') return send(res, 200, await log(loc, query))
    if (name === 'branches') return send(res, 200, await branches(loc))
    if (name === 'sync') return send(res, 200, await sync(loc, query))
    if (name === 'commit') return send(res, 200, await commit(loc, query))
    if (name === 'file-diff') return send(res, 200, await fileDiff(loc, query))
    if (name === 'local') return send(res, 200, await localList(history, loc))
    throw new HttpError(404, '없는 주소입니다.')
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      const isKnown = error instanceof HttpError
      if (!isKnown) console.error(error)
      if (!res.headersSent) {
        const status = isKnown ? error.status : 500
        send(res, status, { error: isKnown ? error.message : '처리 중 오류가 발생했습니다.' })
      } else {
        res.end()
      }
    })
  })

  const listen = wanted =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(wanted, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  try {
    await listen(PREFERRED_PORT)
  } catch {
    await listen(0)
  }
  port = server.address().port

  void prune(history, keepDaysOf(options['keep-days'])).catch(() => {})
  // 띄운 쪽이 정리하지 못하고 끝난 경우에 대비해, 오래 쓰지 않으면 스스로 끝낸다.
  setInterval(() => {
    if (Date.now() - lastSeen > IDLE_EXIT_MS) process.exit(0)
  }, 60_000).unref()
  // 띄운 쪽(모드)이 이 한 줄을 읽어 접속 주소를 만든다.
  console.log(JSON.stringify({ port, token }))
}

function browserFor(platform, env) {
  if (platform !== 'win32') return undefined
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)
  const tails = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']
  for (const tail of tails) {
    for (const base of roots) {
      const exe = path.join(base, tail)
      if (existsSync(exe)) return exe
    }
  }

  return undefined
}

// 탭과 주소창이 없는 독립 창(앱 모드)으로 연다. 맞는 브라우저가 없으면 기본 브라우저로 연다.
function open(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[\w#?&=%.~+/!*'()-]*$/.test(url ?? '')) {
    throw new Error('열 수 있는 주소가 아닙니다.')
  }
  const exe = browserFor(process.platform, process.env)
  const [command, args] =
    exe !== undefined
      ? [exe, [`--app=${url}`]]
      : process.platform === 'win32'
        ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [url]]
        : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.on('error', error => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.unref()
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'serve') {
  await serve(flags(rest))
} else if (command === 'open') {
  open(rest[0])
} else if (command === 'prune') {
  const options = flags(rest)
  if (!options.history) throw new Error('--history가 필요합니다.')
  console.log(await prune(path.resolve(options.history), keepDaysOf(options['keep-days'])))
} else {
  console.error('사용법: server.mjs serve|open|prune')
  process.exitCode = 2
}
