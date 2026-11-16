import { blockKind, diffLines, diffWords, splitLines } from '/diff.js'

// 한 줄의 높이(px). 줄 위치를 모두 이 값으로 계산한다. 글자 크기 설정에 따라 바뀌며 CSS의 --line과 함께 간다.
let LINE = 20
const SVG = 'http://www.w3.org/2000/svg'
const BADGE = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }
const TABS = ['changes', 'log', 'local']
const PAGE = 50
// 이보다 큰 수정 블록은 단어 단위 강조를 하지 않는다.
const MAX_WORD_BLOCK = 300
const SIDE_STATE = {
  binary: '바이너리 파일이라 비교할 수 없습니다.',
  large: '파일이 너무 커서(3MB 초과) 비교할 수 없습니다.',
  other: '일반 파일이 아니라 비교할 수 없습니다.',
}

const byId = id => document.getElementById(id)

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name === 'class') node.className = value
    else if (name === 'text') node.textContent = value
    else if (name === 'on') for (const [type, fn] of Object.entries(value)) node.addEventListener(type, fn)
    else if (value !== undefined) node.setAttribute(name, value)
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false))

  return node
}

function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 저장이 막혀 있어도 화면은 그대로 쓴다
  }
}

const params = new URLSearchParams(location.hash.slice(1))

// 접속 키는 받은 뒤 주소에서 지운다. 새로 고침에 대비해 이 창의 저장소(sessionStorage)에만 둔다.
function takeToken() {
  const given = params.get('t')
  if (!given) {
    try {
      return sessionStorage.getItem('side-diff.token') ?? ''
    } catch {
      return ''
    }
  }
  try {
    sessionStorage.setItem('side-diff.token', given)
  } catch {
    // 저장이 막혀 있으면 새로 고침 뒤에 창을 다시 열어야 한다
  }
  params.delete('t')
  history.replaceState(null, '', `${location.pathname}#${params}`)

  return given
}

const state = {
  token: takeToken(),
  // 파일 목록을 폴더 트리로 묶어 볼지. 접어 둔 폴더는 closed에 둔다.
  tree: stored('side-diff.tree', false) === true,
  closed: new Set(),
  path: params.get('path') ?? '',
  tab: TABS.includes(params.get('tab')) ? params.get('tab') : 'changes',
  // 패널에서 파일을 눌러 열었을 때 처음 보여 줄 파일
  wanted: params.get('file'),
  // 경로가 바뀔 때마다 올린다. 늦게 도착한 이전 경로의 응답을 버리는 데 쓴다.
  gen: 0,
  info: null,
  changes: null,
  commits: null,
  hasMore: false,
  commitHash: null,
  commit: null,
  // 깃 이력 탭: 브랜치 목록, 보고 있는 브랜치(빈 값이면 현재 브랜치), 받을·보낼 커밋, 목록에 보일 종류
  branches: null,
  ref: '',
  sync: null,
  logMode: 'all',
  local: null,
  selected: null,
  ignoreSpace: stored('side-diff.ignoreSpace', false) === true,
}

async function api(name, query = {}) {
  let res
  try {
    res = await fetch(`/api/${name}?${new URLSearchParams({ path: state.path, ...query })}`, {
      headers: { 'x-side-diff-token': state.token },
    })
  } catch {
    throw new Error('뷰어에 연결할 수 없습니다.\nClaude Code 패널에서 비교 창을 다시 열어 주세요.')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `요청이 실패했습니다 (${res.status}).`)

  return body
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function dayText(ms) {
  const at = new Date(ms)

  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

function timeText(ms, withSeconds = false) {
  const at = new Date(ms)

  return `${pad(at.getHours())}:${pad(at.getMinutes())}${withSeconds ? `:${pad(at.getSeconds())}` : ''}`
}

function whenText(ms) {
  return `${dayText(ms)} ${timeText(ms)}`
}

function splitName(file) {
  const name = file.split('/').pop() ?? file

  return { name, dir: file.slice(0, file.length - name.length) }
}

// ---------------------------------------------------------------- 목록

function note(text) {
  return el('div', { class: 'note', text })
}

function toggleTree() {
  state.tree = !state.tree
  store('side-diff.tree', state.tree)
  draw()
}

function head(text, onRefresh, withTree = false) {
  return el(
    'div',
    { class: 'list-head' },
    el('span', { class: 'text', text }),
    el(
      'span',
      { class: 'buttons' },
      withTree &&
        el('button', {
          type: 'button',
          text: state.tree ? '목록으로' : '트리로',
          title: state.tree ? '폴더 구분 없이 한 줄씩 보기' : '폴더 트리로 묶어 보기',
          on: { click: toggleTree },
        }),
      onRefresh && el('button', { type: 'button', text: '새로고침', on: { click: onRefresh } }),
    ),
  )
}

// depth가 0 이상이면 트리 안의 파일이다. 폴더는 위쪽 줄에 있으므로 이름만 보이고 깊이만큼 들여 쓴다.
function fileRow(item, key, pick, depth = -1) {
  const { name, dir } = splitName(item.file)
  const row = el(
    'button',
    {
      type: 'button',
      class: `row ${item.kind}${state.selected === key ? ' selected' : ''}`,
      title: item.oldFile ? `${item.oldFile} → ${item.file}` : item.file,
      'data-key': key,
      on: { click: pick },
    },
    el('span', { class: 'badge', text: BADGE[item.kind] ?? '?' }),
    el('span', { class: 'name', text: name }),
    depth < 0 && el('span', { class: 'dir', text: dir }),
  )
  if (depth >= 0) row.style.paddingLeft = `${10 + depth * 16}px`

  return row
}

function folderRow(name, count, depth, id) {
  const isClosed = state.closed.has(id)
  const row = el(
    'button',
    {
      type: 'button',
      class: 'row folder',
      title: name,
      'aria-expanded': String(!isClosed),
      on: {
        click: () => {
          if (isClosed) state.closed.delete(id)
          else state.closed.add(id)
          draw()
        },
      },
    },
    el('span', { class: 'caret', text: isClosed ? '▸' : '▾' }),
    el('span', { class: 'name', text: name }),
    el('span', { class: 'count', text: `파일 ${count}개` }),
  )
  row.style.paddingLeft = `${10 + depth * 16}px`

  return row
}

// 파일 목록을 IntelliJ처럼 폴더 트리로 묶는다. 하위 폴더가 하나뿐이고 파일이 없는 폴더는 한 줄로 잇는다.
function treeRows(files, keyOf, pick, scope) {
  const root = { dirs: new Map(), files: [], count: 0 }
  for (const item of files) {
    let node = root
    for (const part of item.file.split('/').slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [], count: 0 })
      node = node.dirs.get(part)
      node.count++
    }
    node.files.push(item)
  }
  const rows = []
  const walk = (node, prefix, depth) => {
    for (const [first, start] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      let name = first
      let child = start
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [[nextName, next]] = child.dirs
        name = `${name}/${nextName}`
        child = next
      }
      const id = `${scope}|${prefix}${name}`
      rows.push(folderRow(name, child.count, depth, id))
      if (!state.closed.has(id)) walk(child, `${prefix}${name}/`, depth + 1)
    }
    for (const item of node.files) rows.push(fileRow(item, keyOf(item), () => pick(item), depth))
  }
  walk(root, '', 0)

  return rows
}

function fileRows(files, keyOf, pick, scope) {
  return state.tree
    ? treeRows(files, keyOf, pick, scope)
    : files.map(item => fileRow(item, keyOf(item), () => pick(item)))
}

function select(key) {
  state.selected = key
  for (const row of document.querySelectorAll('.row.selected')) row.classList.remove('selected')
  for (const row of document.querySelectorAll('.row[data-key]')) {
    if (row.dataset.key === key) row.classList.add('selected')
  }
}

// keep가 참이면 이미 보고 있는 파일을 다시 읽는 것이므로 스크롤 위치를 그대로 둔다.
function showChange(item, keep = false) {
  select(`w:${item.file}`)
  const query = { file: item.file, ...(item.oldFile ? { oldFile: item.oldFile } : {}) }
  void showDiff(item, () => api('file-diff', query), keep)
}

function showCommitFile(hash, item) {
  select(`c:${hash}:${item.file}`)
  const query = { kind: 'commit', hash, file: item.file, ...(item.oldFile ? { oldFile: item.oldFile } : {}) }
  void showDiff(item, () => api('file-diff', query))
}

function showLocal(entry) {
  select(`l:${entry.id}`)
  const item = { file: entry.rel === '' ? entry.file : entry.rel, kind: entry.isNew ? 'added' : 'modified' }
  void showDiff(item, async () => {
    const data = await api('local-diff', { id: entry.id })

    return { ...data, afterLabel: `수정 후 · ${whenText(entry.at)}` }
  })
}

function changesView() {
  const list = state.changes
  if (list === null) return [note('불러오는 중…')]
  if (list.error) return [head('변경점', loadChanges), note(list.error)]
  const more = list.total > list.files.length ? ` (처음 ${list.files.length}개만 표시)` : ''

  return [
    head(`마지막 커밋 대비 변경 파일 ${list.total}개${more}`, loadChanges, true),
    el(
      'div',
      { class: 'scroll' },
      list.files.length === 0 && note('변경된 파일이 없습니다.'),
      ...fileRows(list.files, item => `w:${item.file}`, showChange, 'w'),
    ),
  ]
}

function commitRow(item) {
  return el(
    'button',
    {
      type: 'button',
      class: `row commit${state.commitHash === item.hash ? ' current' : ''}`,
      title: item.subject,
      on: { click: () => void pickCommit(item.hash) },
    },
    el('span', { class: 'subject', text: item.subject }),
    el(
      'span',
      { class: 'meta' },
      el('span', { class: 'hash', text: item.short }),
      ...item.refs.slice(0, 3).map(ref => el('span', { class: 'ref', text: ref.replace(/^tag: /, '🏷 ') })),
      el('span', { text: item.author }),
      el('span', { text: whenText(item.at) }),
    ),
  )
}

function pickBranch(ref) {
  state.ref = ref === state.branches?.current ? '' : ref
  Object.assign(state, { commits: null, commit: null, commitHash: null, sync: null, logMode: 'all' })
  draw()
  void loadLog()
}

function branchSelect() {
  const data = state.branches
  if (data === null || data.error) return el('span', { class: 'text', text: '깃 이력' })
  const option = one => el('option', { value: one.ref, text: one.ref === data.current ? one.name + ' (현재)' : one.name })
  const group = (label, kind) => {
    const list = data.branches.filter(one => one.kind === kind)

    return list.length > 0 && el('optgroup', { label }, ...list.map(option))
  }
  const node = el(
    'select',
    { class: 'branch', 'aria-label': '이력을 볼 브랜치', title: '이력을 볼 브랜치 (체크아웃은 바뀌지 않습니다)', on: { change: event => pickBranch(event.target.value) } },
    data.current === null && el('option', { value: '', text: '(브랜치 아님: 분리된 HEAD)' }),
    group('로컬 브랜치', 'local'),
    group('원격 브랜치', 'remote'),
  )
  node.value = state.ref || data.current || ''

  return node
}

function countText(list) {
  return String(list.commits.length) + (list.hasMore ? '+' : '')
}

function syncNote(sync) {
  if (sync === null) return '받을·보낼 커밋을 확인하는 중…'
  if (sync.error) return sync.error
  if (sync.upstream === null) return '연결된 원격 브랜치(업스트림)가 없어 받을·보낼 커밋을 알 수 없습니다.'
  if (sync.isGone) return '연결된 원격 브랜치 ' + sync.upstream + '를 찾을 수 없습니다.'
  const fetched = sync.fetchedAt === null ? 'fetch 기록 없음' : '마지막 fetch ' + whenText(sync.fetchedAt)

  return sync.upstream + ' 기준 · ' + fetched + ' (이 창은 fetch하지 않습니다)'
}

// 받을·보낼 커밋을 볼 수 있는 상태인지
function hasSync() {
  const sync = state.sync

  return sync !== null && !sync.error && sync.upstream !== null && !sync.isGone
}

function logTop() {
  const sync = state.sync
  const isReady = hasSync()
  const mode = isReady ? state.logMode : 'all'
  const button = (name, text, title) =>
    el('button', {
      type: 'button',
      text,
      title,
      'aria-pressed': String(mode === name),
      ...(name !== 'all' && !isReady ? { disabled: '' } : {}),
      on: {
        click: () => {
          state.logMode = name
          draw()
        },
      },
    })

  return [
    el(
      'div',
      { class: 'list-head' },
      branchSelect(),
      el('span', { class: 'buttons' }, el('button', { type: 'button', text: '새로고침', on: { click: () => void loadLog() } })),
    ),
    el(
      'div',
      { class: 'modes' },
      button('all', '이력', '이 브랜치의 커밋 전체'),
      button('incoming', '↓ 받을 ' + (isReady ? countText(sync.incoming) : '-'), '받을 커밋: 원격 브랜치에만 있는 커밋 (pull하면 들어옵니다)'),
      button('outgoing', '↑ 보낼 ' + (isReady ? countText(sync.outgoing) : '-'), '보낼 커밋: 아직 push하지 않은 커밋'),
    ),
    el('div', { class: 'sync-note', text: syncNote(sync) }),
  ]
}

function logView() {
  const top = logTop()
  if (state.commits === null) return [...top, note('불러오는 중…')]
  if (state.commits.error) return [...top, note(state.commits.error)]
  const mode = hasSync() ? state.logMode : 'all'
  const shown = mode === 'all' ? { commits: state.commits, hasMore: state.hasMore } : state.sync[mode]
  const none =
    mode === 'incoming' ? '받을 커밋이 없습니다.' : mode === 'outgoing' ? '보낼 커밋이 없습니다.' : '이 경로의 커밋이 없습니다.'
  const detail = state.commit
  const files =
    state.commitHash === null
      ? [note('위에서 커밋을 고르면 그 커밋의 파일 목록이 나옵니다.')]
      : detail === null
        ? [note('불러오는 중…')]
        : detail.error
          ? [note(detail.error)]
          : [
              detail.files.length === 0 && note('이 경로에서 바뀐 파일이 없습니다.'),
              ...fileRows(
                detail.files,
                item => 'c:' + detail.hash + ':' + item.file,
                item => showCommitFile(detail.hash, item),
                detail.hash,
              ),
            ]
  const title =
    detail === null || detail.error
      ? '커밋의 변경 파일'
      : detail.hash.slice(0, 7) + ' · 변경 파일 ' + detail.total + '개' + (detail.isMerge ? ' (병합 커밋, 첫 번째 부모 대비)' : '')

  return [
    ...top,
    el(
      'div',
      { class: 'scroll half' },
      shown.commits.length === 0 && note(none),
      ...shown.commits.map(commitRow),
      mode === 'all' &&
        shown.hasMore &&
        el('button', { type: 'button', class: 'more', text: '더 보기', on: { click: () => void moreLog() } }),
      mode !== 'all' && shown.hasMore && note('처음 ' + shown.commits.length + '개만 표시했습니다.'),
    ),
    head(title, undefined, true),
    detail !== null && !detail.error && el('div', { class: 'commit-message', text: detail.message }),
    el('div', { class: 'scroll' }, ...files),
  ]
}

function localView() {
  const list = state.local
  if (list === null) return [note('불러오는 중…')]
  if (list.error) return [head('로컬 히스토리', loadLocal), note(list.error)]
  const rows = []
  let day = ''
  for (const entry of list.entries) {
    if (dayText(entry.at) !== day) {
      day = dayText(entry.at)
      rows.push(el('div', { class: 'day', text: day }))
    }
    const { name, dir } = splitName(entry.rel === '' ? entry.file : entry.rel)
    const key = `l:${entry.id}`
    rows.push(
      el(
        'button',
        {
          type: 'button',
          class: `row ${entry.isNew ? 'added' : 'modified'}${state.selected === key ? ' selected' : ''}`,
          title: `${entry.file}\n${entry.tool}`,
          'data-key': key,
          on: { click: () => showLocal(entry) },
        },
        el('span', { class: 'time', text: timeText(entry.at, true) }),
        el('span', { class: 'name', text: name }),
        el('span', { class: 'dir', text: dir }),
      ),
    )
  }

  return [
    head(`Claude가 수정한 기록 ${list.entries.length}건`, loadLocal),
    el(
      'div',
      { class: 'scroll' },
      rows.length === 0 &&
        note('아직 기록이 없습니다.\nside-diff 모드를 켠 뒤 Claude가 이 경로의 파일을 수정하면 여기에 쌓입니다.'),
      ...rows,
    ),
  ]
}

function draw() {
  const box = byId('lists')
  const tops = [...box.querySelectorAll('.scroll')].map(node => node.scrollTop)
  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === state.tab))
  }
  let nodes
  if (state.info === null) nodes = [note('불러오는 중…')]
  else if (state.info.error) nodes = [note(state.info.error)]
  else if (state.info.repo === null && state.tab !== 'local') {
    nodes = [note('git 저장소가 아닌 경로입니다.\n로컬 히스토리 탭만 볼 수 있습니다.')]
  } else nodes = state.tab === 'changes' ? changesView() : state.tab === 'log' ? logView() : localView()
  box.replaceChildren(...nodes.filter(Boolean))
  for (const [index, node] of [...box.querySelectorAll('.scroll')].entries()) node.scrollTop = tops[index] ?? 0
}

// 응답이 오는 사이 경로가 바뀌었으면 버린다.
async function load(work, apply) {
  const gen = state.gen
  let result
  try {
    result = await work()
  } catch (error) {
    result = { error: error.message }
  }
  if (gen !== state.gen) return false
  apply(result)
  draw()

  return !result.error
}

// 새로고침이 겹치면 마지막 요청의 응답만 쓴다.
let changesSeq = 0

async function loadChanges() {
  const seq = ++changesSeq
  const isLoaded = await load(
    () => api('changes'),
    result => {
      if (seq === changesSeq) state.changes = result
    },
  )
  if (seq !== changesSeq || !isLoaded || state.tab !== 'changes') return
  if (state.selected === null) {
    const first = state.changes.files.find(item => item.file === state.wanted) ?? state.changes.files[0]
    state.wanted = null
    if (first !== undefined) showChange(first)
  } else if (state.selected.startsWith('w:')) {
    // 보고 있던 파일이 그사이 다시 바뀌었을 수 있으니 내용을 다시 읽는다. 변경이 사라졌으면 비교를 닫는다.
    const shown = state.changes.files.find(item => `w:${item.file}` === state.selected)
    if (shown !== undefined) return showChange(shown, true)
    select(null)
    showMessage('보고 있던 파일은 이제 마지막 커밋과 같습니다.')
  }
}

// 브랜치를 바꾸거나 새로고침이 겹치면 마지막 요청의 응답만 쓴다.
let logSeq = 0

async function loadLog() {
  const seq = ++logSeq
  const ref = state.ref
  const query = ref === '' ? {} : { ref }
  void load(
    () => api('branches'),
    result => {
      if (seq === logSeq) state.branches = result
    },
  )
  void load(
    () => api('sync', query),
    result => {
      if (seq === logSeq) state.sync = result
    },
  )
  await load(
    () => api('log', { limit: PAGE, ...query }),
    result => {
      if (seq !== logSeq) return
      state.commits = result.error ? result : result.commits
      state.hasMore = result.hasMore === true
    },
  )
}

async function moreLog() {
  const have = state.commits
  const ref = state.ref
  const seq = logSeq
  await load(
    () => api('log', { limit: PAGE, skip: have.length, ...(ref === '' ? {} : { ref }) }),
    result => {
      if (result.error || seq !== logSeq || state.commits !== have) return
      state.commits = [...have, ...result.commits]
      state.hasMore = result.hasMore === true
    },
  )
}

async function pickCommit(hash) {
  state.commitHash = hash
  state.commit = null
  draw()
  const isLoaded = await load(
    () => api('commit', { hash }),
    result => {
      if (state.commitHash === hash) state.commit = result
    },
  )
  const detail = state.commit
  if (isLoaded && state.commitHash === hash && detail?.files?.[0] !== undefined) {
    showCommitFile(detail.hash, detail.files[0])
  }
}

async function loadLocal() {
  await load(
    () => api('local'),
    result => (state.local = result),
  )
}

function loadTab(force = false) {
  if (state.info === null || state.info.error) return
  if (state.tab === 'local') {
    if (force || state.local === null) void loadLocal()
  } else if (state.info.repo !== null) {
    if (state.tab === 'changes' && (force || state.changes === null)) void loadChanges()
    if (state.tab === 'log' && (force || state.commits === null)) void loadLog()
  }
}

function folderName(dir) {
  return dir.split(/[\\/]/).filter(Boolean).pop() ?? dir
}

async function applyPath(value) {
  state.path = value
  state.gen++
  Object.assign(state, { info: null, changes: null, commits: null, commit: null, commitHash: null, local: null, selected: null })
  Object.assign(state, { branches: null, ref: '', sync: null, logMode: 'all' })
  logSeq++
  draw()
  showMessage('왼쪽 목록에서 파일을 선택하세요.')
  const gen = state.gen
  let info
  try {
    info = await api('info')
  } catch (error) {
    info = { error: error.message }
  }
  if (gen !== state.gen) return
  state.info = info
  if (!info.error) {
    state.path = info.abs
    byId('path').value = info.abs
    const scope = info.scope === '' ? '' : ` · 범위 ${info.scope}`
    byId('repo').textContent =
      info.repo === null
        ? 'git 저장소 아님'
        : `${folderName(info.repo)} · ${info.branch || '커밋 없음'}${info.head ? ` · ${info.head}` : ''}${scope}`
    byId('repo').title = info.repo ?? ''
    const recent = [info.abs, ...stored('side-diff.recent', []).filter(one => one !== info.abs)].slice(0, 12)
    store('side-diff.recent', recent)
    drawRecent(recent)
  } else {
    byId('repo').textContent = ''
  }
  draw()
  drawMarks()
  loadTab()
}

function drawRecent(list) {
  byId('recent').replaceChildren(...list.map(value => el('option', { value })))
}

// ---------------------------------------------------------------- 바로가기

const MAX_MARKS = 50

function marks() {
  const list = stored('side-diff.marks', [])

  return Array.isArray(list) ? list.filter(one => typeof one === 'string' && one !== '') : []
}

function showMarks(isOpen) {
  byId('marks').hidden = !isOpen
  byId('marks-toggle').setAttribute('aria-expanded', String(isOpen))
}

function drawMarks() {
  const list = marks()
  // 적용된 경로(서버가 확인한 전체 경로)만 저장한다.
  const current = state.info?.abs
  const isSaved = current !== undefined && list.includes(current)
  const star = byId('mark')
  star.textContent = isSaved ? '★' : '☆'
  star.disabled = current === undefined
  star.title = isSaved ? '바로가기에서 빼기' : '지금 경로를 바로가기에 저장'
  star.setAttribute('aria-pressed', String(isSaved))
  star.setAttribute('aria-label', star.title)
  byId('marks').replaceChildren(
    ...(list.length === 0
      ? [note('저장한 바로가기가 없습니다.\n경로 옆 ☆를 누르면 지금 경로가 저장됩니다.')]
      : list.map(value =>
          el(
            'div',
            { class: 'mark-row' },
            el(
              'button',
              {
                type: 'button',
                class: `row${value === current ? ' selected' : ''}`,
                title: value,
                on: {
                  click: () => {
                    showMarks(false)
                    void applyPath(value)
                  },
                },
              },
              el('span', { class: 'name', text: folderName(value) }),
              el('span', { class: 'dir', text: value }),
            ),
            el('button', {
              type: 'button',
              class: 'remove',
              text: '×',
              title: '바로가기에서 삭제',
              'aria-label': `${value} 바로가기 삭제`,
              on: {
                click: () => {
                  store('side-diff.marks', marks().filter(one => one !== value))
                  drawMarks()
                },
              },
            }),
          ),
        )),
  )
}

function toggleMark() {
  const current = state.info?.abs
  if (current === undefined) return
  const list = marks()
  store('side-diff.marks', list.includes(current) ? list.filter(one => one !== current) : [current, ...list].slice(0, MAX_MARKS))
  drawMarks()
}

// ---------------------------------------------------------------- 폴더 찾아보기

const browser = { data: null, seq: 0 }

async function browse(dir) {
  const seq = ++browser.seq
  const list = byId('browser-list')
  list.replaceChildren(note('불러오는 중…'))
  let data
  try {
    data = await api('dirs', { dir })
  } catch (error) {
    if (seq !== browser.seq) return
    // 처음 열 폴더를 읽지 못하면 맨 위 목록에서 시작한다.
    if (browser.data === null && dir !== '') return browse('')
    list.replaceChildren(note(error.message))
    return
  }
  if (seq !== browser.seq) return
  browser.data = data
  byId('browser-dir').textContent = data.dir === '' ? '드라이브 목록' : data.dir
  byId('browser-dir').title = data.dir
  byId('browser-up').disabled = data.parent === null
  byId('browser-pick').disabled = data.dir === ''
  const quick = (text, target) => el('button', { type: 'button', text, title: target, on: { click: () => void browse(target) } })
  byId('browser-quick').replaceChildren(
    quick('세션 폴더', data.root),
    quick('홈', data.home),
    ...(data.hasDrives ? [quick('드라이브', '')] : []),
  )
  const more = data.total > data.entries.length ? note(`처음 ${data.entries.length}개만 표시했습니다.`) : null
  list.replaceChildren(
    ...(data.entries.length === 0
      ? [note('하위 폴더가 없습니다.')]
      : data.entries.map(one =>
          el(
            'button',
            { type: 'button', class: 'row folder', title: one.path, on: { click: () => void browse(one.path) } },
            el('span', { class: 'caret', text: '▸' }),
            el('span', { class: 'name', text: one.name }),
          ),
        )),
    ...(more === null ? [] : [more]),
  )
  list.scrollTop = 0
}

function openBrowser() {
  browser.data = null
  byId('browser-dir').textContent = ''
  byId('browser-quick').replaceChildren()
  byId('browser-up').disabled = byId('browser-pick').disabled = true
  byId('browser').showModal()
  void browse(state.info?.abs ?? '')
}

// ---------------------------------------------------------------- 좌우 비교

const view = {
  left: byId('code-left'),
  right: byId('code-right'),
  numsLeft: byId('nums-left'),
  numsRight: byId('nums-right'),
  ribbon: byId('ribbon'),
  overview: byId('overview'),
  blocks: [],
  before: [],
  after: [],
  // 사람이 지금 움직이고 있는 쪽. 이쪽의 스크롤만 반대쪽을 끌고 간다.
  active: 'right',
  cur: -1,
  // 마지막으로 변경 위치로 옮겼을 때의 오른쪽 스크롤 위치
  curTop: 0,
  frame: 0,
  // 비교를 여는 요청이 겹치면 마지막 것만 그린다.
  ticket: 0,
  // 지금 그려진 비교가 목록의 어느 항목인지(state.selected와 같은 형식)
  key: null,
  item: null,
  data: null,
}

// 화면 설정(코드 글꼴, 글자 크기, 테마). 이 PC의 브라우저 저장소에 남는다.
const DEFAULTS = { font: '', size: 13, theme: 'system' }
const CODE_FONTS = '"JetBrains Mono", "D2Coding", Consolas, "Malgun Gothic", monospace'
const settings = { ...DEFAULTS, ...stored('side-diff.settings', {}) }

function applySettings() {
  const root = document.documentElement
  settings.size = Math.min(28, Math.max(9, Math.round(Number(settings.size)) || DEFAULTS.size))
  settings.font = String(settings.font ?? '')
    .replace(/["\\;{}<>]/g, '')
    .trim()
  if (!['system', 'light', 'dark'].includes(settings.theme)) settings.theme = 'system'

  const before = LINE
  // 기본 크기 13px에서 줄 높이 20px가 되는 비율
  LINE = Math.round(settings.size * 1.54)
  root.style.setProperty('--line', `${LINE}px`)
  root.style.setProperty('--code-size', `${settings.size}px`)
  if (settings.font === '') root.style.removeProperty('--code-font')
  else root.style.setProperty('--code-font', `"${settings.font}", ${CODE_FONTS}`)
  if (settings.theme === 'system') delete root.dataset.theme
  else root.dataset.theme = settings.theme

  byId('set-font').value = settings.font
  byId('set-size').value = String(settings.size)
  byId('set-theme').value = settings.theme
  // 비교를 보고 있었다면 같은 줄이 보이도록 다시 그린다.
  if (!byId('diff').hidden && view.data !== null) {
    const line = view.right.scrollTop / before
    renderDiff(false)
    view.active = 'right'
    view.right.scrollTop = line * LINE
    follow('right')
  }
}

function changeSettings(change) {
  Object.assign(settings, change)
  applySettings()
  store('side-diff.settings', settings)
}

function showMessage(text) {
  view.ticket++
  view.key = null
  byId('message').textContent = text
  byId('message').hidden = false
  byId('diff').hidden = true
  byId('view-head').hidden = true
  document.title = '좌우 비교'
}

function sameSide(a, b) {
  return a.state === b.state && a.text === b.text
}

async function showDiff(item, fetchData, keep = false) {
  const ticket = ++view.ticket
  const key = state.selected
  let data
  try {
    data = await fetchData()
  } catch (error) {
    if (ticket === view.ticket) showMessage(error.message)
    return
  }
  if (ticket !== view.ticket) return
  // 화면에 그려진 것이 바로 이 항목일 때만 스크롤 위치를 유지한다.
  const isShown = keep && view.key === key && view.data !== null && !byId('diff').hidden
  // 다시 읽었는데 내용이 그대로면 화면을 건드리지 않는다.
  if (isShown && sameSide(view.data.before, data.before) && sameSide(view.data.after, data.after)) return
  view.item = item
  view.data = data
  view.key = key
  if (isShown) view.cur = -1
  renderDiff(!isShown)
}

function lineNode(text, ranges) {
  const node = el('div', { class: 'ln' })
  let at = 0
  for (const [from, to] of ranges) {
    if (from > at) node.append(text.slice(at, from))
    node.append(el('span', { class: 'w', text: text.slice(from, to) }))
    at = to
  }
  if (at < text.length) node.append(text.slice(at))

  return node
}

// 줄 수만큼 높이를 직접 정해, 빈 줄이나 글꼴과 상관없이 줄 위치가 계산과 맞게 한다.
function sized(node, count) {
  node.style.height = `${count * LINE}px`

  return node
}

function buildCode(pane, lines, blocks, from, to, words, absent) {
  const inner = pane.firstElementChild
  const nodes = []
  let at = 0
  const plain = (lo, hi) => {
    if (hi > lo) nodes.push(sized(el('div', { text: lines.slice(lo, hi).join('\n') }), hi - lo))
  }
  for (const [index, block] of blocks.entries()) {
    plain(at, block[from])
    const kind = blockKind(block)
    const count = block[to] - block[from]
    if (count === 0) {
      nodes.push(el('div', { class: `gap ${kind}` }))
    } else {
      const node = sized(el('div', { class: kind }), count)
      const ranges = words[index]
      if (ranges === undefined) node.textContent = lines.slice(block[from], block[to]).join('\n')
      else for (let i = 0; i < count; i++) node.append(lineNode(lines[block[from] + i], ranges[i] ?? []))
      nodes.push(node)
    }
    at = block[to]
  }
  plain(at, lines.length)
  if (absent !== undefined) nodes.push(el('div', { class: 'absent', text: absent }))
  inner.replaceChildren(...nodes)
}

function buildNums(box, count, blocks, from, to) {
  const inner = sized(el('div', { class: 'nums-inner' }), count)
  for (const block of blocks) {
    const size = block[to] - block[from]
    const rect = el('div', { class: `bg ${blockKind(block)}${size === 0 ? ' gap' : ''}` })
    rect.style.top = `${block[from] * LINE}px`
    if (size > 0) rect.style.height = `${size * LINE}px`
    inner.append(rect)
  }
  let text = ''
  for (let i = 1; i <= count; i++) text += `${i}\n`
  inner.append(el('pre', { text }))
  box.replaceChildren(inner)
}

// 수정 블록에서 같은 순서의 줄끼리 짝지어 바뀐 글자 범위를 구한다.
function wordRanges(before, after, blocks) {
  const left = []
  const right = []
  for (const [index, block] of blocks.entries()) {
    const pairs = Math.min(block.a2 - block.a1, block.b2 - block.b1)
    if (pairs === 0 || pairs > MAX_WORD_BLOCK) continue
    const a = []
    const b = []
    let hasAny = false
    for (let i = 0; i < pairs; i++) {
      const found = diffWords(before[block.a1 + i], after[block.b1 + i])
      a.push(found?.before)
      b.push(found?.after)
      hasAny ||= found !== null
    }
    if (!hasAny) continue
    left[index] = a
    right[index] = b
  }

  return { left, right }
}

// 개요 표시와 가운데 영역의 휠이 따르는 쪽. 후 내용이 없으면(삭제된 파일) 왼쪽이다.
function mainSide() {
  return view.after.length > 0 ? 'right' : 'left'
}

function buildOverview() {
  const useRight = mainSide() === 'right'
  // 화면보다 짧은 파일은 줄 높이 그대로 위쪽에 표시한다.
  const shown = Math.ceil(view.right.clientHeight / LINE)
  const total = Math.max(useRight ? view.after.length : view.before.length, shown, 1)
  view.overview.replaceChildren(
    ...view.blocks.map(block => {
      const [from, to] = useRight ? [block.b1, block.b2] : [block.a1, block.a2]
      const mark = el('div', { class: blockKind(block) })
      mark.style.top = `${(from / total) * 100}%`
      mark.style.height = `${((to - from) / total) * 100}%`

      return mark
    }),
  )
}

function renderDiff(isNew) {
  const { item, data } = view
  const { before, after } = data
  const blocked = SIDE_STATE[after.state] ?? SIDE_STATE[before.state]
  if (blocked !== undefined) return showMessage(`${item.file}\n\n${blocked}`)
  if (before.state === 'missing' && after.state === 'missing') {
    return showMessage(`${item.file}\n\n양쪽 모두 파일이 없습니다.`)
  }

  view.before = splitLines(before.text ?? '')
  view.after = splitLines(after.text ?? '')
  view.blocks = diffLines(view.before, view.after, { ignoreSpace: state.ignoreSpace })
  const words = wordRanges(view.before, view.after, view.blocks)

  byId('message').hidden = true
  byId('diff').hidden = false
  byId('view-head').hidden = false
  byId('file-title').textContent = item.oldFile ? `${item.oldFile} → ${item.file}` : item.file
  byId('file-title').title = byId('file-title').textContent
  document.title = `${splitName(item.file).name} - 좌우 비교`
  const encoding = side => (side.encoding && side.encoding !== 'utf-8' ? ` · ${side.encoding.toUpperCase()}` : '')
  byId('label-left').textContent = `전  ${data.beforeLabel}${encoding(before)}`
  byId('label-right').textContent = `후  ${data.afterLabel}${encoding(after)}`

  const digits = String(Math.max(view.before.length, view.after.length, 1)).length
  byId('diff').style.setProperty('--numw', `calc(${digits}ch + 14px)`)
  buildCode(
    view.left,
    view.before,
    view.blocks,
    'a1',
    'a2',
    words.left,
    before.state === 'missing' ? '(이전 버전에는 없는 파일입니다)' : undefined,
  )
  buildCode(
    view.right,
    view.after,
    view.blocks,
    'b1',
    'b2',
    words.right,
    after.state === 'missing' ? '(삭제된 파일입니다)' : undefined,
  )
  buildNums(view.numsLeft, view.before.length, view.blocks, 'a1', 'a2')
  buildNums(view.numsRight, view.after.length, view.blocks, 'b1', 'b2')
  buildOverview()

  if (isNew) {
    view.left.scrollTop = view.right.scrollTop = 0
    view.left.scrollLeft = view.right.scrollLeft = 0
    view.cur = -1
    // 첫 변경이 첫 화면에 안 보이면 그 자리로 간다.
    const first = view.blocks[0]
    if (first !== undefined && first.b1 * LINE > view.right.clientHeight * 0.6) goTo(0)
  }
  showCount()
  schedule()
}

function showCount() {
  const total = view.blocks.length
  const isSame = view.data.before.text === view.data.after.text
  byId('count').textContent =
    total === 0
      ? isSame
        ? '차이 없음'
        : '줄 끝 문자·공백 외 차이 없음'
      : view.cur < 0
        ? `변경 ${total}곳`
        : `변경 ${view.cur + 1}/${total}`
  byId('prev').disabled = byId('next').disabled = total === 0
}

// 한쪽의 줄 위치(소수 가능)가 반대쪽의 어느 줄 위치에 해당하는지 구한다.
function mapLine(p, fromLeft) {
  let shift = 0
  for (const block of view.blocks) {
    const [s1, e1, s2, e2] = fromLeft
      ? [block.a1, block.a2, block.b1, block.b2]
      : [block.b1, block.b2, block.a1, block.a2]
    if (p < s1) return p + shift
    if (p < e1) return s2 + ((p - s1) * (e2 - s2)) / (e1 - s1)
    shift = e2 - e1
  }

  return p + shift
}

function follow(name) {
  if (name !== 'left' && name !== 'right') return
  const [src, dst] = name === 'left' ? [view.left, view.right] : [view.right, view.left]
  const half = src.clientHeight / 2
  const target = mapLine((src.scrollTop + half) / LINE, name === 'left')
  dst.scrollTop = Math.round(target * LINE - half)
  dst.scrollLeft = src.scrollLeft
}

function ribbonPath(block, leftTop, rightTop, width) {
  let l1 = block.a1 * LINE - leftTop
  let l2 = block.a2 * LINE - leftTop
  let r1 = block.b1 * LINE - rightTop
  let r2 = block.b2 * LINE - rightTop
  // 한쪽에 줄이 없는 변경은 그쪽 끝을 가는 띠로 그린다.
  if (l1 === l2) [l1, l2] = [l1 - 1, l2 + 1]
  if (r1 === r2) [r1, r2] = [r1 - 1, r2 + 1]
  const mid = width / 2
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute(
    'd',
    `M0,${l1} C${mid},${l1} ${mid},${r1} ${width},${r1} L${width},${r2} C${mid},${r2} ${mid},${l2} 0,${l2} Z`,
  )
  path.setAttribute('class', blockKind(block))

  return path
}

function paint() {
  view.frame = 0
  if (byId('diff').hidden) return
  const leftTop = view.left.scrollTop
  const rightTop = view.right.scrollTop
  view.numsLeft.firstElementChild.style.transform = `translateY(${-leftTop}px)`
  view.numsRight.firstElementChild.style.transform = `translateY(${-rightTop}px)`
  const width = view.ribbon.clientWidth
  const height = view.ribbon.clientHeight
  const paths = []
  for (const block of view.blocks) {
    const top = Math.min(block.a1 * LINE - leftTop, block.b1 * LINE - rightTop)
    const bottom = Math.max(block.a2 * LINE - leftTop, block.b2 * LINE - rightTop)
    if (bottom >= -2 && top <= height + 2) paths.push(ribbonPath(block, leftTop, rightTop, width))
  }
  view.ribbon.replaceChildren(...paths)
}

function schedule() {
  if (view.frame === 0) view.frame = requestAnimationFrame(paint)
}

function goTo(index) {
  const block = view.blocks[index]
  if (block === undefined) return
  view.cur = index
  // 양쪽을 각자의 변경 시작 줄에 맞춘다. 한쪽에 줄이 없는 변경(삭제·추가)도 시작 위치가 보인다.
  // 사람이 다시 움직이기 전까지는 한쪽이 반대쪽을 끌고 가지 않게 한다.
  view.active = null
  const offset = view.right.clientHeight / 3
  view.right.scrollTop = Math.max(0, block.b1 * LINE - offset)
  view.left.scrollTop = Math.max(0, block.a1 * LINE - offset)
  view.left.scrollLeft = view.right.scrollLeft
  view.curTop = view.right.scrollTop
  showCount()
  schedule()
}

function jump(step) {
  const last = view.blocks.length - 1
  if (last < 0) return
  // 이 파일에서 처음 누르면 첫(마지막) 변경부터 본다.
  if (view.cur < 0) return goTo(step > 0 ? 0 : last)
  // 직전 이동 뒤로 스크롤하지 않았으면 순서대로 넘어간다.
  if (Math.abs(view.right.scrollTop - view.curTop) <= 1) {
    return goTo(Math.min(last, Math.max(0, view.cur + step)))
  }
  // 직접 스크롤했으면 지금 보고 있는 자리에서 가장 가까운 다음(이전) 변경으로 간다.
  const ref = view.right.scrollTop + view.right.clientHeight / 3
  const after = view.blocks.findIndex(block => block.b1 * LINE > ref + 1)
  const before = view.blocks.findLastIndex(block => block.b1 * LINE < ref - 1)
  goTo(step > 0 ? (after < 0 ? last : after) : Math.max(0, before))
}

function wire() {
  for (const [name, pane] of [
    ['left', view.left],
    ['right', view.right],
  ]) {
    for (const type of ['pointerenter', 'pointerdown', 'wheel', 'touchstart', 'focus', 'keydown']) {
      pane.addEventListener(type, () => (view.active = name), { passive: true })
    }
    // 이쪽이 짧아 스크롤할 것이 없으면(파일 전체 삭제 등) 휠을 반대쪽으로 넘긴다.
    pane.addEventListener(
      'wheel',
      event => {
        const other = name === 'left' ? view.right : view.left
        if (pane.scrollHeight > pane.clientHeight || other.scrollHeight <= other.clientHeight) return
        view.active = name === 'left' ? 'right' : 'left'
        other.scrollTop += event.deltaY
      },
      { passive: true },
    )
    pane.addEventListener(
      'scroll',
      () => {
        if (view.active === name) follow(name)
        schedule()
      },
      { passive: true },
    )
  }
  // 줄 번호와 가운데 띠 위에서 굴린 휠은 오른쪽 창으로 넘긴다.
  for (const node of [view.numsLeft, view.numsRight, view.ribbon, view.overview]) {
    node.addEventListener(
      'wheel',
      event => {
        const name = mainSide()
        view.active = name
        view[name].scrollTop += event.deltaY
      },
      { passive: true },
    )
  }
  view.overview.addEventListener('click', event => {
    const box = view.overview.getBoundingClientRect()
    const ratio = (event.clientY - box.top) / box.height
    const shown = Math.ceil(view.right.clientHeight / LINE)
    const name = mainSide()
    const lines = Math.max(name === 'right' ? view.after.length : view.before.length, shown, 1)
    view.active = name
    view[name].scrollTop = ratio * lines * LINE - view[name].clientHeight / 2
    follow(name)
  })

  byId('prev').addEventListener('click', () => jump(-1))
  byId('next').addEventListener('click', () => jump(1))
  byId('ignore-space').checked = state.ignoreSpace
  byId('ignore-space').addEventListener('change', event => {
    state.ignoreSpace = event.target.checked
    store('side-diff.ignoreSpace', state.ignoreSpace)
    if (!byId('diff').hidden) {
      view.cur = -1
      renderDiff(false)
    }
  })
  document.addEventListener('keydown', event => {
    if (event.key !== 'F7') return
    event.preventDefault()
    jump(event.shiftKey ? -1 : 1)
  })

  // 설정 창: 값을 바꾸는 즉시 적용하고 기억한다.
  const panel = byId('settings')
  const toggle = byId('settings-toggle')
  const showPanel = isOpen => {
    panel.hidden = !isOpen
    toggle.setAttribute('aria-expanded', String(isOpen))
  }
  toggle.addEventListener('click', () => showPanel(panel.hidden))
  const marksPanel = byId('marks')
  const marksToggle = byId('marks-toggle')
  marksToggle.addEventListener('click', () => showMarks(marksPanel.hidden))
  byId('mark').addEventListener('click', toggleMark)
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && event.target !== toggle) showPanel(false)
    if (!marksPanel.hidden && !marksPanel.contains(event.target) && event.target !== marksToggle) showMarks(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    showPanel(false)
    showMarks(false)
  })

  // 폴더 찾아보기 창
  const dialog = byId('browser')
  byId('browse').addEventListener('click', openBrowser)
  byId('browser-up').addEventListener('click', () => {
    if (browser.data !== null && browser.data.parent !== null) void browse(browser.data.parent)
  })
  byId('browser-cancel').addEventListener('click', () => dialog.close())
  byId('browser-pick').addEventListener('click', () => {
    const dir = browser.data?.dir
    if (!dir) return
    dialog.close()
    void applyPath(dir)
  })
  // 창 바깥(어두운 부분)을 누르면 닫는다.
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close()
  })
  byId('set-font').addEventListener('change', event => changeSettings({ font: event.target.value }))
  byId('set-size').addEventListener('change', event => changeSettings({ size: event.target.value }))
  byId('set-theme').addEventListener('change', event => changeSettings({ theme: event.target.value }))
  byId('set-reset').addEventListener('click', () => changeSettings(DEFAULTS))
  applySettings()

  byId('path-form').addEventListener('submit', event => {
    event.preventDefault()
    void applyPath(byId('path').value.trim())
  })
  for (const tab of document.querySelectorAll('.tabs button')) {
    tab.addEventListener('click', () => {
      state.tab = tab.dataset.tab
      draw()
      loadTab()
    })
  }
  // 목록에서 위아래 화살표로 옮기면 바로 그 항목을 연다.
  byId('lists').addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = [...(event.target.closest('.scroll')?.querySelectorAll('.row:not(.folder)') ?? [])]
    const next = rows[rows.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next === undefined) return
    event.preventDefault()
    next.focus()
    next.click()
  })

  // 목록과 비교 영역 사이 경계를 끌어 폭을 바꾼다.
  const splitter = byId('splitter')
  const setSide = width => {
    const fixed = Math.round(Math.min(Math.max(width, 200), Math.max(200, window.innerWidth - 360)))
    document.documentElement.style.setProperty('--side', `${fixed}px`)
    schedule()

    return fixed
  }
  setSide(stored('side-diff.side', 340))
  splitter.addEventListener('pointerdown', event => {
    splitter.setPointerCapture(event.pointerId)
    splitter.classList.add('dragging')
    const move = moved => store('side-diff.side', setSide(moved.clientX))
    const stop = () => {
      splitter.classList.remove('dragging')
      splitter.removeEventListener('pointermove', move)
      splitter.removeEventListener('pointerup', stop)
      splitter.removeEventListener('pointercancel', stop)
    }
    splitter.addEventListener('pointermove', move)
    splitter.addEventListener('pointerup', stop)
    splitter.addEventListener('pointercancel', stop)
  })

  window.addEventListener('resize', () => {
    if (!byId('diff').hidden) follow(view.active)
    schedule()
  })
  // 창으로 돌아오면 변경점과 로컬 히스토리 목록을 다시 읽는다.
  window.addEventListener('focus', () => {
    if (state.tab !== 'log') loadTab(true)
  })
}

wire()
drawMarks()
drawRecent(stored('side-diff.recent', []))
void applyPath(state.path)
