import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'side-diff',
  component: 'Pane',
  requestId: 'side-diff',
  props: {
    title: '변경 파일',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'side-diff',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 5,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const

// git status --porcelain=v1 -z 출력: 수정, 새 파일, 이름 바꿈(다음 칸이 이전 이름), 삭제
const STATUS = [' M src/a.ts', '?? docs/새 문서.md', 'R  new.ts', 'old.ts', ' D gone.ts', ''].join('\0')

// 엔진이 경로 구분자를 바꿔 넘겨도 같은 파일로 본다.
function slash(path: string): string {
  return path.replaceAll('\\', '/')
}

function ran(stdout: string, exitCode = 0) {
  return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
}

test('변경 파일을 종류별로 보이고, 누르면 그 파일의 비교 창을 연다', async ($, on) => {
  mock.clock(on)
  const launched: string[][] = []
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('session.cwd', () => ({ value: 'D:/proj' }))
  on('fs.exists', () => ({ value: false }))
  on('process.run', (_, e) => {
    if (e.argv.includes('status')) return ran(STATUS)
    launched.push([...e.argv])

    return ran('')
  })
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"port":4321,"token":"abc123"}\n' }

    return { value: { code: 0, signal: null } }
  })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    expect((await ui.find({ type: 'Text', text: /^마지막 커밋 대비 변경/ }))?.text).toBe(
      '마지막 커밋 대비 변경 4개',
    )
    const rows = await ui.findAll({ type: 'Button', text: /^[MADR] / })
    expect(rows.map(row => row.key).sort()).toEqual([
      'file:docs/새 문서.md',
      'file:gone.ts',
      'file:new.ts',
      'file:src/a.ts',
    ])
    expect((await ui.find({ type: 'Text', text: /^A 새 문서\.md$/ }))?.props.color).toBe('success')
    expect((await ui.find({ type: 'Text', text: /^R new\.ts$/ }))?.props.color).toBe('warning')
    // 이름이 바뀐 항목의 이전 이름은 따로 줄로 나오지 않는다.
    expect(await ui.find({ type: 'Button', text: /old\.ts/ })).toBeUndefined()

    await ui.press({ key: 'file:src/a.ts' })
    await ui.unmount()
  }

  expect(launched).toHaveLength(2)
  for (const argv of launched) {
    expect(argv.slice(0, 1)).toEqual(['node'])
    expect(argv[1]).toMatch(/viewer\/server\.mjs$/)
    expect(argv[2]).toBe('open')
    expect(argv[3]).toBe('http://127.0.0.1:4321/#t=abc123&tab=changes&path=D%3A%2Fproj&file=src%2Fa.ts')
  }
})

test('뷰어가 뜨지 않으면 안내만 보이고 창을 열지 않는다', async ($, on) => {
  mock.clock(on)
  const launched: string[][] = []
  const toasts: string[] = []
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('session.cwd', () => ({ value: 'D:/proj' }))
  on('fs.exists', () => ({ value: false }))
  on('process.run', (_, e) => {
    if (e.argv.includes('status')) return ran('')
    launched.push([...e.argv])

    return ran('')
  })
  on('process.spawn', async function* () {
    yield { stream: 'stderr' as const, text: 'node: not found\n' }

    return { value: { code: 1, signal: null } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open-viewer' })
  await ui.unmount()

  expect(launched).toEqual([])
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/비교 창을 열지 못했습니다/)
})

test('git 저장소가 아니면 안내를 보이고 입력창 위 요약에는 개수를 뺀다', async ($, on) => {
  mock.clock(on)
  on('env.get', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('process.run', () => ran('', 128))
  on('ui.panes', () => ({ value: [] }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /git 저장소가 아니어서/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^[MADR] / })).toBeUndefined()
  await ui.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^변경 파일/ }))?.text).toBe('변경 파일')
  expect((await band.find({ key: 'toggle-panel' }))?.text).toBe('패널 열기')
  await band.unmount()
})

test('Claude의 파일 수정을 수정 전·후 내용과 함께 로컬 히스토리에 남긴다', async ($, on) => {
  mock.clock(on)
  const files: Record<string, string> = { 'D:/proj/src/a.ts': 'before\n' }
  const written: { path: string; body: Record<string, unknown> }[] = []
  let isFailing = false
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('session.cwd', () => ({ value: 'D:/proj' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('process.run', () => ran(''))
  on('fs.exists', (_, e) => ({ value: slash(e.path) in files }))
  on('fs.read', (_, e) => ({ value: files[slash(e.path)] ?? '' }))
  // 링크 뒤의 실제 위치. linked.txt만 비밀 파일을 가리키는 링크다.
  on('fs.stat', (_, e) => ({
    value: {
      kind: 'file' as const,
      size: 1,
      mtimeMs: 0,
      isLink: false,
      realPath: slash(e.path).endsWith('linked.txt') ? 'D:/secrets/.env' : e.path,
    },
  }))
  on('fs.write', (_, e) => {
    written.push({ path: slash(e.path), body: JSON.parse(e.text) as Record<string, unknown> })

    return { value: undefined }
  })
  // 도구가 실행된 것처럼 파일 내용을 바꾼다.
  on('tool.call', (_, e) => {
    if (isFailing) return { result: {}, isError: true, text: 'no match' }
    const args = e as unknown as { file_path: string; content?: string }
    files[args.file_path.startsWith('D:') ? args.file_path : `D:/proj/${args.file_path}`] =
      args.content ?? 'after\n'

    return { result: {} }
  })

  await $.tool.call({ tool: 'Edit', file_path: 'D:/proj/src/a.ts', old_string: 'before', new_string: 'after' })

  expect(written.map(one => one.path.replace(/\d{13}-[0-9a-f]{8}/, 'ID'))).toEqual([
    'C:/Users/me/.claude/side-diff/history/ID.data.json',
    'C:/Users/me/.claude/side-diff/history/ID.meta.json',
  ])
  expect(written[0]?.body).toEqual({ before: 'before\n', after: 'after\n' })
  expect(written[1]?.body).toMatchObject({
    file: 'D:/proj/src/a.ts',
    tool: 'Edit',
    sessionId: 'session-1',
    hasBefore: true,
    hasAfter: true,
  })

  // 새 파일은 수정 전이 없고, 상대 경로는 세션 폴더 기준으로 푼다.
  written.length = 0
  await $.tool.call({ tool: 'Write', file_path: 'src/new.ts', content: 'hello\n' })

  expect(written[0]?.body).toEqual({ before: null, after: 'hello\n' })
  expect(written[1]?.body).toMatchObject({ file: 'D:/proj/src/new.ts', tool: 'Write', hasBefore: false })

  // 비밀 값이 들어 있을 만한 파일, 실패한 호출, 내용이 그대로인 호출은 남기지 않는다.
  written.length = 0
  await $.tool.call({ tool: 'Write', file_path: 'D:/proj/.env.local', content: 'KEY=1\n' })
  // 이름은 평범해도 실제 위치가 비밀 파일이면 남기지 않는다.
  files['D:/proj/linked.txt'] = 'KEY=0\n'
  await $.tool.call({ tool: 'Write', file_path: 'D:/proj/linked.txt', content: 'KEY=2\n' })
  await $.tool.call({ tool: 'Write', file_path: 'D:/proj/src/a.ts', content: 'after\n' })
  isFailing = true
  await $.tool.call({ tool: 'Edit', file_path: 'D:/proj/src/a.ts', old_string: 'x', new_string: 'y' })

  expect(written).toEqual([])
})
