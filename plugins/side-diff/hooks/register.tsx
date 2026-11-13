import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ChangedFile, ChangeKind, ChangeList } from '../types'

const PANE = 'side-diff'
const TITLE = '변경 파일'
// 패널에는 이만큼만 보이고, 나머지는 비교 창에서 본다.
const SHOWN = 40
const KEEP = 500
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
// 로컬 히스토리에 남기는 한쪽 내용의 상한(글자 수). 넘으면 그 수정은 기록하지 않는다.
const MAX_SNAPSHOT = 1_000_000
// 수정 전·후를 함께 담은 기록 파일 하나의 상한(바이트)
const MAX_ENTRY_BYTES = 3_900_000
// 비밀 값이 들어 있을 만한 파일은 내용을 복사해 두지 않는다.
const SECRET_FILE =
  /(^|[\\/])(\.env(\.[^\\/]*)?|\.npmrc|\.netrc|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|[^\\/]*\.(pem|key|pfx|p12|jks|keystore))$/i
// 저장소 설정이 외부 명령을 실행시키지 못하게 하고, 한글 경로를 그대로 받는다.
const GIT_STATUS = [
  'git',
  '--no-optional-locks',
  '-c',
  'core.quotepath=false',
  '-c',
  'core.fsmonitor=false',
  '--no-pager',
  'status',
  '--porcelain=v1',
  '-z',
  '--untracked-files=all',
]

const BADGE: Record<ChangeKind, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }
const COLOR: Record<ChangeKind, string> = {
  modified: '#3b82f6',
  added: 'success',
  deleted: 'subtle',
  renamed: 'warning',
}

const isPaneOpen = atom({ plugin: 'side-diff', key: 'isPaneOpen' } as const, true)
const changes = atom({ plugin: 'side-diff', key: 'changes' } as const, null, {
  shape: 'changes-1',
})

type Viewer = { port: number; token: string }

// 패널 기록이나 창 열기가 실패해도 도구 호출과 턴은 그대로 진행되게 한다.
async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch {
    // 이 모드의 표시나 기록만 빠진다
  }
}

// 화면은 제어 문자가 든 글을 통째로 거부하므로 파일 이름에서 빼 둔다.
function plainText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
}

function clipStart(text: string, length: number): string {
  return text.length > length ? `…${text.slice(text.length - length + 1)}` : text
}

function clockTime(ms: number): string {
  const at = new Date(ms)

  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

function splitName(file: string): { name: string; dir: string } {
  const name = file.split('/').pop() ?? file

  return { name, dir: file.slice(0, file.length - name.length) }
}

function kindOf(xy: string): ChangeKind {
  if (xy === '??') return 'added'
  if (xy.includes('D')) return 'deleted'
  if (xy.startsWith('R')) return 'renamed'
  if (xy.startsWith('A') || xy.startsWith('C')) return 'added'

  return 'modified'
}

// `git status --porcelain=v1 -z` 출력을 읽는다. 이름이 바뀐 항목은 다음 칸에 이전 이름이 온다.
function parseStatus(out: string): ChangedFile[] {
  const parts = out.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? ''
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    if (xy.startsWith('R') || xy.startsWith('C')) i++
    const file = entry.slice(3)
    // 하위 저장소 폴더처럼 파일이 아닌 항목은 뺀다.
    if (!file.endsWith('/')) files.push({ file, kind: kindOf(xy) })
  }

  return files.sort((a, b) => a.file.localeCompare(b.file))
}

async function loadChanges($: EngineInterface): Promise<ChangeList> {
  const fetchedAt = await $.clock.now()
  try {
    const ran = await $.process.run(GIT_STATUS)
    if (ran.exitCode !== 0) {
      return { state: 'unavailable', reason: 'git 저장소가 아니어서 변경 파일을 볼 수 없습니다.', fetchedAt }
    }
    const files = parseStatus(ran.stdout)

    return { state: 'ok', files: files.slice(0, KEEP), total: files.length, fetchedAt }
  } catch {
    return { state: 'unavailable', reason: 'git을 실행하지 못했습니다.', fetchedAt }
  }
}

let isFetching = false
// 이번 턴에 파일 수정이 있었으면 턴이 끝날 때 목록을 다시 읽는다.
let isDirty = false

async function refresh($: EngineInterface): Promise<void> {
  if (isFetching) return
  isFetching = true
  try {
    const list = await loadChanges($)
    await update($, changes, () => list)
  } finally {
    isFetching = false
  }
}

async function isPaneShown($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE && pane.isPlaced)
}

async function openPane($: EngineInterface): Promise<void> {
  await update($, isPaneOpen, () => true)
  await $.ui.open({ id: PANE, title: TITLE })
}

// 대기 중인 패널은 닫지 않고 다시 연다. 화면에 붙어 있을 때만 닫는다.
async function togglePane($: EngineInterface): Promise<void> {
  if (!(await isPaneShown($))) return openPane($)
  await update($, isPaneOpen, () => false)
  await $.ui.close({ id: PANE })
}

function serverPath($: EngineInterface): string {
  return `${$.plugin.root}/viewer/server.mjs`
}

// 로컬 히스토리는 프로젝트 밖, 사용자 폴더 아래에 둔다.
async function historyDir($: EngineInterface): Promise<string | undefined> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))

  return home === undefined || home === '' ? undefined : `${home}/.claude/side-diff/history`
}

function parseReady(line: string): Viewer | undefined {
  try {
    const { port, token } = JSON.parse(line) as { port?: unknown; token?: unknown }
    const isValid =
      typeof port === 'number' && Number.isInteger(port) && port > 0 && typeof token === 'string' && /^[0-9a-f]+$/.test(token)

    return isValid ? { port, token } : undefined
  } catch {
    return undefined
  }
}

// 뷰어 서버는 처음 열 때 띄우고 세션 동안 다시 쓴다. 모듈이 다시 로드되면 엔진이 서버를 끝낸다.
let viewer: Promise<Viewer> | undefined

function startViewer($: EngineInterface, keepDays: number): Promise<Viewer> {
  if (viewer !== undefined) return viewer
  const started = new Promise<Viewer>((resolve, reject) => {
    void (async () => {
      try {
        const history = await historyDir($)
        const child = $.process.spawn({
          argv: [
            'node',
            serverPath($),
            'serve',
            '--root',
            await $.session.cwd(),
            ...(history === undefined ? [] : ['--history', history]),
            '--keep-days',
            String(keepDays),
          ],
        })
        let head = ''
        let isReady = false
        // 서버가 살아 있는 동안 이 반복이 이어진다. 첫 줄에 접속 포트와 키가 온다.
        for await (const chunk of child) {
          if (isReady || chunk.stream !== 'stdout') continue
          head += chunk.text
          const end = head.indexOf('\n')
          if (end < 0) continue
          const found = parseReady(head.slice(0, end))
          if (found === undefined) break
          isReady = true
          resolve(found)
        }
      } catch {
        // 아래에서 시작 실패로 처리한다
      }
      // 서버가 끝났으면 다음에 열 때 새로 띄운다.
      if (viewer === started) viewer = undefined
      reject(new Error('viewer ended'))
    })()
  })
  viewer = started

  return started
}

// 비교 창을 연다. file을 주면 그 파일의 비교 화면으로 바로 간다.
async function openViewer($: EngineInterface, keepDays: number, file?: string): Promise<void> {
  try {
    const { port, token } = await startViewer($, keepDays)
    const target = file === undefined ? '' : `&file=${encodeURIComponent(file)}`
    const path = encodeURIComponent(await $.session.cwd())
    const url = `http://127.0.0.1:${port}/#t=${token}&tab=changes&path=${path}${target}`
    const { exitCode } = await $.process.run(['node', serverPath($), 'open', url])
    if (exitCode !== 0) $.ui.toast('비교 창을 열지 못했습니다.')
  } catch {
    $.ui.toast('비교 창을 열지 못했습니다. Node.js가 설치되어 있는지 확인해 주세요.')
  }
}

function editedPath(args: Record<string, unknown>): string | undefined {
  const path = args.file_path ?? args.notebook_path

  return typeof path === 'string' && path !== '' ? path : undefined
}

async function absolutePath($: EngineInterface, path: string): Promise<string> {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(path) ? path : `${await $.session.cwd()}/${path}`
}

// 수정 전 내용. 새 파일이면 null, 읽을 수 없거나(4MiB 초과 등) 기록하지 않을 파일이면 undefined.
async function snapshot($: EngineInterface, path: string): Promise<string | null | undefined> {
  if (SECRET_FILE.test(path)) return undefined
  if (!(await $.fs.exists(path))) return null
  // 평범한 이름의 링크가 비밀 파일을 가리킬 수 있어 실제 위치의 이름도 본다. 확인하지 못하면 기록하지 않는다.
  const real = await $.fs
    .stat(path, { resolve: true })
    .then(stat => stat.realPath)
    .catch(() => undefined)
  if (real === undefined || SECRET_FILE.test(real)) return undefined
  try {
    const text = await $.fs.read(path)

    return text.length > MAX_SNAPSHOT ? undefined : text
  } catch {
    return undefined
  }
}

// Claude가 고친 파일의 수정 전·후 내용을 로컬 히스토리에 남긴다. 내용 파일을 먼저 쓰고 목록용 파일을 쓴다.
async function record(
  $: EngineInterface,
  tool: string,
  path: string,
  before: string | null,
): Promise<void> {
  const dir = await historyDir($)
  const after = await snapshot($, path)
  if (dir === undefined || after === undefined || after === before) return
  const at = await $.clock.now()
  const id = `${String(at).padStart(13, '0')}-${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`
  const data = JSON.stringify({ before, after })
  // 한 번에 쓸 수 있는 크기(4MiB)를 넘으면 이 수정은 기록하지 않는다. 한글은 글자당 3바이트다.
  if (new TextEncoder().encode(data).length > MAX_ENTRY_BYTES) return
  await $.fs.write(`${dir}/${id}.data.json`, data)
  await $.fs.write(
    `${dir}/${id}.meta.json`,
    JSON.stringify({
      id,
      at,
      file: path,
      tool,
      sessionId: await $.session.id(),
      hasBefore: before !== null,
      hasAfter: after !== null,
    }),
  )
}

export const register: Register = (on, options) => {
  const days = Number(options.keepDays)
  const keepDays = Number.isFinite(days) && days >= 1 ? Math.min(365, Math.floor(days)) : 14
  // 수정 전·후 내용을 PC에 복사해 두는 기능이라 끌 수 있게 한다.
  const isRecording = options.recordHistory !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'side-diff',
      description: '변경점·깃 이력·로컬 히스토리를 좌우로 비교하는 창 열기',
    })
    await $.command.register({
      name: 'side-diff-panel',
      description: '변경 파일 패널을 열거나 닫기',
    })
    if (await read($, isPaneOpen)) void quietly(() => openPane($))
    void quietly(() => refresh($))
    // 보관 기간이 지난 로컬 히스토리를 지운다.
    void quietly(async () => {
      const dir = await historyDir($)
      if (dir === undefined || !(await $.fs.exists(dir))) return
      await $.process.run(['node', serverPath($), 'prune', '--history', dir, '--keep-days', String(keepDays)])
    })

    return next(e)
  })

  on('command.run', { command: 'side-diff' }, async $ => {
    await openViewer($, keepDays)

    return { text: '비교 창을 열었습니다.' }
  })

  on('command.run', { command: 'side-diff-panel' }, async $ => {
    await togglePane($)
    const isOpen = await read($, isPaneOpen)

    return { text: isOpen ? '변경 파일 패널을 열었습니다.' : '변경 파일 패널을 닫았습니다.' }
  })

  // 화면이 나중에 연결되면 대기 중이던 패널이 붙을 수 있어 버튼 표시를 다시 그린다.
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    if (await read($, isPaneOpen)) await quietly(() => openPane($))
    $.ui.invalidate('ui.render')

    return attached
  })

  on('ui.close', async ($, e, next) => {
    const closed = await next(e)
    if (e.id === PANE) await quietly(() => update($, isPaneOpen, () => false))

    return closed
  })

  on('tool.call', async ($, e, next) => {
    const name: string = e.tool
    const given = EDIT_TOOLS.has(name) ? editedPath(e as unknown as Record<string, unknown>) : undefined
    if (given === undefined) return next(e)

    let path: string | undefined
    let before: string | null | undefined
    if (isRecording) {
      await quietly(async () => {
        path = await absolutePath($, given)
        before = await snapshot($, path)
      })
    }
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    isDirty = true
    const file = path
    const earlier = before
    if (file !== undefined && earlier !== undefined) {
      await quietly(() => record($, name, file, earlier))
    }

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const answered = await next(e)
    if (e.agentId === undefined && isDirty) {
      isDirty = false
      await quietly(() => refresh($))
    }

    return answered
  })

  // 요약은 왼쪽, 버튼은 오른쪽 끝에 두어 다른 mod 띠의 버튼과 세로로 맞춘다.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, changes)
    // 버튼을 누르면 isPaneOpen이 바뀌어 이 띠가 다시 그려진다. 읽어 두어야 그 신호를 받는다.
    await read($, isPaneOpen)
    const isOpen = await isPaneShown($)

    return (
      <Box justifyContent="space-between" columnGap={1}>
        <Text dimColor wrap="truncate-end">
          {list?.state === 'ok' ? `변경 파일 ${list.total}개` : '변경 파일'}
        </Text>
        <Box columnGap={1}>
          <Button key="open-viewer" label="비교 창" onPress={() => openViewer($, keepDays)} />
          <Button
            key="toggle-panel"
            label={isOpen ? '패널 닫기' : '패널 열기'}
            onPress={() => togglePane($)}
          />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, changes)
    // 패널이 처음 그려질 때 목록을 가져온다. 이후로는 턴이 끝날 때와 새로고침이 갱신한다.
    if (list === null) void quietly(() => refresh($))
    const files = list?.state === 'ok' ? list.files : []

    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between" columnGap={1}>
          <Button key="open-viewer" label="비교 창 열기" onPress={() => openViewer($, keepDays)} />
          <Button key="refresh" plain dimColor label="새로고침" onPress={() => refresh($)} />
        </Box>
        <Box marginTop={1}>
          <Text bold>
            마지막 커밋 대비 변경{list?.state === 'ok' ? ` ${list.total}개` : ''}
          </Text>
          {list !== null && <Text dimColor> · {clockTime(list.fetchedAt)} 확인</Text>}
        </Box>
        {list === null && <Text dimColor>변경 파일을 불러오는 중…</Text>}
        {list?.state === 'unavailable' && (
          <Text dimColor wrap="wrap">
            {list.reason}
          </Text>
        )}
        {list?.state === 'ok' && files.length === 0 && <Text dimColor>변경된 파일이 없습니다.</Text>}
        {files.slice(0, SHOWN).map(row => {
          const { name, dir } = splitName(plainText(row.file))

          return (
            // 누르면 비교 창에서 이 파일의 전·후를 좌우로 보인다.
            <Button key={`file:${row.file}`} plain onPress={() => openViewer($, keepDays, row.file)}>
              <Text color={COLOR[row.kind]}>
                {BADGE[row.kind]} {name}
              </Text>
              {dir === '' ? '' : `  ${clipStart(dir, 36)}`}
            </Button>
          )
        })}
        {list?.state === 'ok' && list.total > SHOWN && (
          <Text dimColor>  외 {list.total - SHOWN}개는 비교 창에서 볼 수 있습니다.</Text>
        )}
        <Box marginTop={1}>
          <Text dimColor wrap="wrap">
            비교 창에서 깃 이력(커밋별 파일)과 로컬 히스토리(Claude가 수정한 기록)도 볼 수 있습니다.
          </Text>
        </Box>
      </Box>
    )
  })
}
