import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'matty-inbox',
  component: 'Pane',
  requestId: 'matty-inbox',
  props: {
    title: '매티 알림',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'matty-inbox',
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
const NOW = Date.parse('2026-11-10T10:00:00Z')
const TASK = 'https://easymedia.matty.works:8443/Task/Go/'

type Message = { id: string; subject: string; body: string; date: string }

// Gmail 커넥터가 돌려주는 메시지 모양(2026-11 실제 응답 기준)
function message(m: Message) {
  return {
    id: m.id,
    threadId: m.id,
    subject: m.subject,
    sender: 'matty@easymedia.net',
    date: m.date,
    plaintextBody: m.body,
    viewUrl: `https://mail.google.com/mail/?authuser=me#all/thread-f:${m.id}`,
  }
}

function body(from: string, taskNo: string, rows: string[]): string {
  return [` From: ${from}`, `TaskURL : ${TASK}${taskNo}`, '', ...rows].join('\n')
}

const REGISTER: Message = {
  id: 'm1',
  subject: '[작업등록] [[2026] 자동차부품재단] [KAP] 출석 저장 후 현재 페이지 유지_1110 작업이 업데이트되었습니다.',
  date: '2026-11-10T00:12:00Z',
  body: body('홍길동 (hong@easymedia.net)', '71060', [
    '[KAP] 출석 저장 후 현재 페이지 유지_1110',
    '출석 저장 후 1페이지로 돌아가는 문제 수정 요청',
  ]),
}

// 예전에 등록된 작업(_1027)에 작업자로 추가되어 온 등록 메일
const ASSIGNED: Message = {
  id: 'm6',
  subject: '[작업등록] [[2026] 미래에셋그룹&자산운용 영문] [미래에셋] 메인 배너 수정_1027 작업이 업데이트되었습니다.',
  date: '2026-11-10T01:00:00Z',
  body: body('오정선 (jeongseon@easymedia.net)', '71070', ['[미래에셋] 메인 배너 수정_1027', '배너 문구 교체']),
}

const MENTION: Message = {
  id: 'm2',
  subject: '[[2026] HD현대오일뱅크_통합:[HD현대오일뱅크] 국,영문 홍보영상 확인_1027 ] @김학규 님 개발 반영 후 말씀..',
  date: '2026-11-10T00:41:00Z',
  body: body('임혜경 (lim@easymedia.net)', '70985', ['@김학규 님', '개발 반영 후 말씀 부탁드립니다.']),
}

const OTHERS: Message = {
  id: 'm3',
  subject: '[[2026] 자동차부품재단:[자동차부품] 1:1문의 페이징 확인_1110] @고현정 님확인하였습니다.',
  date: '2026-11-10T00:30:00Z',
  body: body('주경희 (jkh8258@easymedia.net)', '73065', ['@고현정 님', '확인하였습니다.']),
}

const DONE_REGISTER: Message = {
  id: 'm5',
  subject: '[작업등록] [[2026] 기가비스] [기가비스] 번역 API 생성_1105 작업이 업데이트되었습니다.',
  date: '2026-11-05T01:00:00Z',
  body: body('홍길동 (hong@easymedia.net)', '70900', ['[기가비스] 번역 API 생성_1105', '번역 API 만들어 주세요']),
}

const DONE: Message = {
  id: 'm4',
  subject: '[작업완료] [[2026] 기가비스] 고현정님이 [기가비스] 번역 API 생성_1105 작업을 완료하였습니다.',
  date: '2026-11-09T09:00:00Z',
  body: body('고현정 (ko@easymedia.net)', '70900', ['[기가비스] 번역 API 생성_1105', '번역 API 만들어 주세요']),
}

function gmail(on: On, threads: () => Message[], fails: (threadId: string) => boolean = () => false) {
  on('mcp.call', (_, e) => {
    if (e.server !== 'claude.ai Gmail') throw new Error('unknown server')
    if (e.tool === 'get_thread' && fails(String(e.args.threadId))) {
      return { value: { content: [{ type: 'text', text: 'temporary failure' }], isError: true } }
    }
    const all = threads()
    const data =
      e.tool === 'search_threads'
        ? { threads: all.map(m => ({ id: m.id, messageCount: 1, messages: [{ id: m.id, threadId: m.id }] })) }
        : { id: e.args.threadId, messageCount: 1, messages: all.filter(m => m.id === e.args.threadId).map(message) }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })
}

function quiet(on: On) {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
}

test('새 등록·기존 작업 지정·나를 멘션을 나누고, 다른 사람 댓글은 기타로 접어 둔다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [REGISTER, ASSIGNED, MENTION, OTHERS, DONE_REGISTER, DONE])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (1)')
    expect((await ui.find({ type: 'Text', text: /^나를 지정·멘션/ }))?.text).toBe('나를 지정·멘션 (2)')
    expect(await ui.find({ type: 'Text', text: /#71060 \[KAP\] 출석 저장 후 현재 페이지 유지_1110/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^출석 저장 후 1페이지로/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#70985 \[HD현대오일뱅크\] 국,영문 홍보영상 확인_1027$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^@김학규 님 개발 반영 후/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#71070 \[미래에셋\] 메인 배너 수정_1027/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^작업자 지정·업데이트$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#73065/ })).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'toggle:section:comments' }))?.props.label).toBe(
      '▸ 기타 댓글 (나를 멘션하지 않은 작업) (1)',
    )
    expect((await ui.find({ type: 'Button', key: 'toggle:section:closed' }))?.props.label).toBe('▸ 완료됨 (1)')

    await ui.press({ key: 'toggle:section:comments' })
    expect(await ui.find({ type: 'Text', text: /#73065 \[자동차부품\] 1:1문의 페이징 확인_1110/ })).toBeDefined()
    await ui.press({ key: 'toggle:section:comments' })
    await ui.unmount()
  }
})

test('확인을 누르면 확인함으로 내려가고, 같은 Task에 새 멘션이 오면 다시 올라온다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  let threads = [REGISTER]
  gmail(on, () => threads)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'check:71060' })

  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (0)')
  expect((await ui.find({ type: 'Button', key: 'toggle:section:checked' }))?.props.label).toBe('▸ 확인함 (1)')

  threads = [
    REGISTER,
    {
      id: 'm9',
      subject: '[[2026] 자동차부품재단:[KAP] 출석 저장 후 현재 페이지 유지_1110] @김학규 이것도 봐주세요',
      date: '2026-11-10T00:50:00Z',
      body: body('홍길동 (hong@easymedia.net)', '71060', ['@김학규 이것도 봐주세요']),
    },
  ]
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^나를 지정·멘션/ }))?.text).toBe('나를 지정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^@김학규 이것도 봐주세요$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'toggle:section:checked' }))?.props.label).toBe('▸ 확인함 (0)')
  await ui.unmount()
})

test('처음 가져온 메일은 알리지 않고, 그 뒤에 온 내 메일만 토스트로 알린다', async ($, on) => {
  quiet(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  let threads = [REGISTER]
  gmail(on, () => threads)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(toasts).toEqual([])

  // 첫 확인 뒤에 도착한 멘션만 알리고, 첫 확인 전에 와 있던(이번에 처음 읽은) 메일은 알리지 않는다.
  const late: Message = { ...MENTION, date: '2026-11-10T10:05:00Z' }
  threads = [REGISTER, late, OTHERS, { ...ASSIGNED }]
  await ui.press({ key: 'refresh' })
  expect(toasts).toEqual(['매티 멘션 #70985 [HD현대오일뱅크] 국,영문 홍보영상 확인_1027'])
  await ui.unmount()
})

test('처음 확인한 메일이 없어도 그 뒤에 온 메일은 알린다', async ($, on) => {
  quiet(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  let threads: Message[] = []
  gmail(on, () => threads)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  threads = [{ ...REGISTER, date: '2026-11-10T10:01:00Z' }]
  await ui.press({ key: 'refresh' })

  expect(toasts).toEqual(['매티 등록 #71060 [KAP] 출석 저장 후 현재 페이지 유지_1110'])
  await ui.unmount()
})

test('댓글 작업명에 대괄호가 여러 개거나 없어도 작업명을 그대로 뽑는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'c1',
      subject: '[[2026] 자동차부품재단:[KAP] [긴급] 배너 수정_1110] @김학규 확인 부탁',
      date: '2026-11-10T00:10:00Z',
      body: body('홍길동 (hong@easymedia.net)', '71100', ['@김학규 확인 부탁']),
    },
    {
      id: 'c2',
      subject: '[[2026] 기가비스:번역 API 생성_1105] @김학규 검토 부탁',
      date: '2026-11-10T00:20:00Z',
      body: body('홍길동 (hong@easymedia.net)', '71101', ['@김학규 검토 부탁']),
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /^#71100 \[KAP\] \[긴급\] 배너 수정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#71101 번역 API 생성_1105$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /· \[2026\] 자동차부품재단$/ })).toBeDefined()
  await ui.unmount()
})

test('작업명이 길어도 끝의 날짜로 기존 작업 지정을 판단한다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const long = `[미래에셋] ${'아주 긴 작업명 '.repeat(20)}_1027`
  gmail(on, () => [
    {
      id: 'l1',
      subject: `[작업등록] [[2026] 미래에셋] ${long} 작업이 업데이트되었습니다.`,
      date: '2026-11-10T01:00:00Z',
      body: body('오정선 (jeongseon@easymedia.net)', '71200', [long, '내용']),
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^나를 지정·멘션/ }))?.text).toBe('나를 지정·멘션 (1)')
  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (0)')
  await ui.unmount()
})

test('다른 세션이 확인한 작업을 덮어쓰지 않는다', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  // 세션들이 함께 쓰는 저장소
  const shared = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: structuredClone(shared.get(e.key)) }))
  on('store.set', (_, e) => {
    shared.set(e.key, structuredClone(e.value))

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    shared.delete(e.key)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...shared.keys()] }))
  gmail(on, () => [REGISTER, MENTION])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  // 다른 세션이 그사이 #70985를 확인했다
  shared.set('checked:70985', Date.parse(MENTION.date))
  await ui.press({ key: 'check:71060' })

  expect(shared.get('checked:70985')).toBe(Date.parse(MENTION.date))
  expect(shared.get('checked:71060')).toBe(Date.parse(REGISTER.date))
  expect((await ui.find({ type: 'Button', key: 'toggle:section:checked' }))?.props.label).toBe('▸ 확인함 (2)')

  await ui.press({ key: 'toggle:section:checked' })
  await ui.press({ key: 'check:71060' })
  expect(shared.has('checked:71060')).toBe(false)
  await ui.unmount()
})

test('한 번에 다 못 읽은 메일은 다음 확인 때 이어서 읽는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  // 50통씩 두 페이지, 한 번에 본문은 60통까지 읽는다
  const all: Message[] = Array.from({ length: 100 }, (_, n) => ({
    id: `b${n}`,
    subject: `[작업등록] [[2026] 테스트] [T] 작업 ${n}_1110 작업이 업데이트되었습니다.`,
    date: new Date(Date.parse('2026-11-10T09:00:00Z') - n * 60_000).toISOString(),
    body: body('홍길동 (hong@easymedia.net)', String(80000 + n), [`[T] 작업 ${n}_1110`, '내용']),
  }))
  let reads = 0
  on('mcp.call', (_, e) => {
    const page = Number(e.args.pageToken ?? '0')
    let data: unknown
    if (e.tool === 'search_threads') {
      data = {
        threads: all.slice(page * 50, page * 50 + 50).map(m => ({ id: m.id, messages: [{ id: m.id }] })),
        ...(page === 0 ? { nextPageToken: '1' } : {}),
      }
    } else {
      reads += 1
      data = { messages: all.filter(m => m.id === e.args.threadId).map(message) }
    }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(reads).toBe(60)
  await ui.press({ key: 'refresh' })
  expect(reads).toBe(100)
  expect(await ui.find({ type: 'Text', text: /#80099 / })).toBeDefined()
  await ui.unmount()
})

test('본문 조회가 중간에 실패해도 읽은 메일은 남기고 나머지는 다음에 다시 읽는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  let isBroken = true
  gmail(on, () => [REGISTER, MENTION], threadId => isBroken && threadId === MENTION.id)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /#71060/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /temporary failure/ })).toBeDefined()

  isBroken = false
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /#70985/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /temporary failure/ })).toBeUndefined()
  await ui.unmount()
})

test('세션의 첫 조회 중에 도착한 메일도 알린다', async ($, on) => {
  quiet(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  gmail(on, () => [REGISTER, { ...MENTION, date: '2026-11-10T10:00:30Z' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(toasts).toEqual(['매티 멘션 #70985 [HD현대오일뱅크] 국,영문 홍보영상 확인_1027'])
  await ui.unmount()
})

test('한 페이지가 모두 읽은 메일이면 다음 페이지를 검색하지 않는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const pages = [[REGISTER, MENTION], [OTHERS, DONE]]
  const searched: string[] = []
  on('mcp.call', (_, e) => {
    const token = String(e.args.pageToken ?? '0')
    const data =
      e.tool === 'search_threads'
        ? (searched.push(token),
          {
            threads: (pages[Number(token)] ?? []).map(m => ({ id: m.id, messages: [{ id: m.id }] })),
            ...(Number(token) + 1 < pages.length ? { nextPageToken: String(Number(token) + 1) } : {}),
          })
        : { messages: pages.flat().filter(m => m.id === e.args.threadId).map(message) }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(searched).toEqual(['0', '1'])
  await ui.press({ key: 'refresh' })
  expect(searched).toEqual(['0', '1', '0'])
  await ui.unmount()
})

test('도구 목록에서 찾은 Gmail 서버 이름으로 호출한다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', () => ({
    value: [
      { name: 'mcp__other__search_threads', description: 'Search forum threads', mcp: true },
      { name: 'mcp__abc-123__search_threads', description: "Lists email threads from the user's Gmail account.", mcp: true },
    ],
  }))
  const servers: string[] = []
  on('mcp.call', (_, e) => {
    servers.push(e.server)
    if (e.server !== 'abc-123') throw new Error('unknown server')
    const data =
      e.tool === 'search_threads'
        ? { threads: [{ id: REGISTER.id, messages: [{ id: REGISTER.id }] }] }
        : { messages: [message(REGISTER)] }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(servers).toEqual(['abc-123', 'abc-123'])
  expect(await ui.find({ type: 'Text', text: /#71060/ })).toBeDefined()
  await ui.unmount()
})

// 앱에 따라 커넥터가 id로 등록되고 도구가 필요할 때만 불려 와, 이름·설명 어디에도 Gmail이 없다.
const ID_SERVER = '3da8d99b-0000'

function usage(tools: string[]) {
  return {
    value: {
      startedAt: NOW,
      context: {
        breakdown: {
          mcpTools: tools.map(name => ({
            name,
            serverName: name.split('__')[1] ?? '',
            tokens: 10,
            isLoaded: false,
          })),
        },
      },
      rateLimits: {},
      cost: {},
    },
  } as never
}

// 저장된 값을 테스트가 확인할 수 있는 저장소
function storage(on: On): Map<string, unknown> {
  const saved = new Map<string, unknown>()
  mock.clock(on, { now: NOW })
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('store.get', (_, e) => ({ value: structuredClone(saved.get(e.key)) }))
  on('store.set', (_, e) => {
    saved.set(e.key, structuredClone(e.value))

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    saved.delete(e.key)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...saved.keys()] }))

  return saved
}

function answer(on: On, accept: (server: string) => boolean, servers: string[]) {
  on('mcp.call', (_, e) => {
    servers.push(e.server)
    if (!accept(e.server)) throw new Error('unknown server')
    const data =
      e.tool === 'search_threads'
        ? { threads: [{ id: REGISTER.id, messages: [{ id: REGISTER.id }] }] }
        : { messages: [message(REGISTER)] }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })
}

test('이름에 Gmail이 없어도 Gmail 커넥터의 도구 구성을 가진 서버를 찾아 쓰고, 그 이름을 기억한다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () =>
    usage([
      // 스레드 검색만 있는 다른 서비스는 고르지 않는다.
      'mcp__forum__search_threads',
      'mcp__forum__get_thread',
      `mcp__${ID_SERVER}__search_threads`,
      `mcp__${ID_SERVER}__get_thread`,
      `mcp__${ID_SERVER}__list_labels`,
      `mcp__${ID_SERVER}__create_draft`,
    ]),
  )
  const servers: string[] = []
  answer(on, server => server === ID_SERVER, servers)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(servers).toEqual([ID_SERVER, ID_SERVER])
  expect(await ui.find({ type: 'Text', text: /#71060/ })).toBeDefined()
  expect(saved.get('gmailServer')).toBe(ID_SERVER)
  await ui.unmount()
})

// Gmail 커넥터의 도구를 모두 가진 서버의 도구 이름
function gmailTools(server: string): string[] {
  return ['search_threads', 'get_thread', 'list_labels', 'create_draft'].map(tool => `mcp__${server}__${tool}`)
}

test('Gmail 후보가 여럿이면 지난번에 연결된 서버부터 쓴다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', () => ({ value: [] }))
  // 서버 이름에 __가 들어 있어도 마지막 __ 뒤만 도구 이름으로 본다.
  on('session.usage', () => usage([...gmailTools('first__box'), ...gmailTools(ID_SERVER)]))
  saved.set('gmailServer', ID_SERVER)
  const servers: string[] = []
  answer(on, () => true, servers)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(servers).toEqual([ID_SERVER, ID_SERVER])
  expect(await ui.find({ type: 'Text', text: /#71060/ })).toBeDefined()
  await ui.unmount()
})

test('기억해 둔 서버가 지금은 Gmail 후보가 아니면 호출하지 않는다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => usage(['mcp__forum__search_threads', ...gmailTools(ID_SERVER)]))
  // 예전에 Gmail이던 이름을 지금은 다른 서비스가 쓰고 있다.
  saved.set('gmailServer', 'forum')
  const servers: string[] = []
  answer(on, () => true, servers)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(servers).not.toContain('forum')
  expect(servers[0]).toBe(ID_SERVER)
  expect(saved.get('gmailServer')).toBe(ID_SERVER)
  await ui.unmount()
})

test('오류를 돌려준 서버는 기억하지 않고 다음 후보로 넘어간다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => usage([...gmailTools('expired'), ...gmailTools(ID_SERVER)]))
  saved.set('gmailServer', 'expired')
  const servers: string[] = []
  on('mcp.call', (_, e) => {
    servers.push(e.server)
    if (e.server === 'expired') {
      return { value: { content: [{ type: 'text', text: 'This connector requires authentication.' }], isError: true } }
    }
    const data =
      e.tool === 'search_threads'
        ? { threads: [{ id: REGISTER.id, messages: [{ id: REGISTER.id }] }] }
        : { messages: [message(REGISTER)] }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 인증이 끊긴 서버를 한 번 시도한 뒤 정상 서버로 넘어가고, 이후로는 정상 서버만 쓴다.
  expect(servers).toEqual(['expired', ID_SERVER, ID_SERVER])
  expect(await ui.find({ type: 'Text', text: /#71060/ })).toBeDefined()
  expect(saved.get('gmailServer')).toBe(ID_SERVER)
  await ui.unmount()
})

test('Gmail 서버를 찾지 못하면 옵션으로 정하는 방법을 안내한다', async ($, on) => {
  const saved = storage(on)
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => usage(['mcp__forum__search_threads', 'mcp__forum__get_thread']))
  const servers: string[] = []
  answer(on, () => false, servers)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 메일 검색어를 Gmail이 아닌 서버로 보내지 않는다.
  expect(servers).toEqual(['claude.ai Gmail', 'Gmail', 'gmail'])
  expect(await ui.find({ type: 'Text', text: /옵션 gmailServer/ })).toBeDefined()
  expect(saved.get('gmailServer')).toBeUndefined()
  await ui.unmount()
})

test('Gmail이 오류를 돌려주면 패널에 실패를 보인다', async ($, on) => {
  quiet(on)
  on('mcp.call', () => ({
    value: { content: [{ type: 'text', text: 'This connector requires authentication.' }], isError: true },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /requires authentication/ }))?.text).toBe(
    'This connector requires authentication.',
  )
  expect(await ui.find({ type: 'Text', text: /확인 실패/ })).toBeDefined()
  await ui.unmount()
})

test('확인하지 않은 알림이 있으면 입력창 위에 건수와 열기 버튼을 보이고 다른 띠는 남긴다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  // 아래에 깔린 다른 mod의 띠를 대신한다.
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>other band</Text>
  })
  gmail(on, () => [REGISTER, MENTION, OTHERS])

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /매티 새 작업 1 · 지정·멘션 1/ })).toBeDefined()
    expect((await ui.find({ type: 'Button', key: 'matty-toggle' }))?.props.label).toBe('매티 열기')
    expect(await ui.find({ type: 'Text', text: /other band/ })).toBeDefined()
    await ui.unmount()
  }
})

test('메일 글의 제어 문자는 지우고 문자 참조는 풀어서 그린다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'm7',
      subject: '[작업등록] [[2026] 미래에셋] [미래에셋] 긴급\u0007 보안 요청_1110 작업이 업데이트되었습니다.',
      date: '2026-11-10T00:58:00Z',
      body: body('오정선\u001b (jeongseon@easymedia.net)', '73069', [
        '[미래에셋] 긴급 보안 요청_1110',
        '&#39;기부운동&#39; 시스템\u0000 점검 &amp; 조치',
      ]),
    },
  ])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    expect(await ui.find({ type: 'Text', text: /#73069 \[미래에셋\] 긴급 보안 요청_1110$/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /기부운동/ }))?.text).toBe("'기부운동' 시스템 점검 & 조치")
    await ui.unmount()
  }
})

test('접힌 섹션은 펼쳐도 5건만 보이고 더 보기로 나머지를 펼친다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const comments: Message[] = Array.from({ length: 8 }, (_, n) => ({
    id: `k${n}`,
    subject: `[[2026] 테스트:[T] 댓글 작업 ${n}_1110] @다른사람 확인`,
    date: new Date(Date.parse('2026-11-10T09:00:00Z') - n * 60_000).toISOString(),
    body: body('홍길동 (hong@easymedia.net)', String(81000 + n), ['@다른사람 확인']),
  }))
  gmail(on, () => comments)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    await ui.press({ key: 'toggle:section:comments' })

    expect(await ui.find({ type: 'Text', text: /#81004 / })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#81005 / })).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'all:section:comments' }))?.props.label).toBe('더 보기 (3건)')

    await ui.press({ key: 'all:section:comments' })
    expect(await ui.find({ type: 'Text', text: /#81007 / })).toBeDefined()
    expect((await ui.find({ type: 'Button', key: 'all:section:comments' }))?.props.label).toBe('최근 5건만 보기')

    await ui.press({ key: 'all:section:comments' })
    await ui.press({ key: 'toggle:section:comments' })
    await ui.unmount()
  }
})

test('다른 탭을 보는 동안 새 알림이 오면 탭 제목이 깜빡이고, 탭을 보면 멈춘다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  // 패널은 열려 있지만 다른 탭이 보이는 중
  const pane = { id: 'matty-inbox', title: '매티 알림', isShown: false, isFocused: false, isPlaced: true }
  const titles: string[] = []
  on('ui.panes', () => ({ value: [{ ...pane }] }))
  on('ui.open', (_, e) => {
    pane.title = e.title ?? e.id
    titles.push(pane.title)

    return { value: { isPlaced: true } }
  })
  let threads: Message[] = [REGISTER]
  gmail(on, () => threads)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(pane.title).toBe('매티 알림 (1)')

  threads = [REGISTER, { ...MENTION, date: '2026-11-10T10:05:00Z' }]
  await ui.press({ key: 'refresh' })
  expect(pane.title).toBe('● 매티 새 알림 1')
  await clock.advance(800)
  expect(pane.title).toBe('○ 매티 새 알림 1')
  await clock.advance(800)
  expect(pane.title).toBe('● 매티 새 알림 1')

  // 매티 알림 탭으로 옮기면 다음 깜빡임에서 멈추고 건수만 남긴다
  pane.isShown = true
  await clock.advance(800)
  expect(pane.title).toBe('매티 알림 (2)')
  const settled = titles.length
  await clock.advance(3200)
  expect(titles.length).toBe(settled)
  await ui.unmount()
})

test('닫아 둔 패널은 다시 열지 않고 입력창 위 점만 깜빡인다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.panes', () => ({ value: [] }))
  let opens = 0
  on('ui.open', () => {
    opens += 1

    return { value: { isPlaced: true } }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>other band</Text>
  })
  let threads: Message[] = []
  gmail(on, () => threads)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  threads = [{ ...REGISTER, date: '2026-11-10T10:05:00Z' }]
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const dot = async () => (await band.find({ type: 'Text', text: /^[●○] $/ }))?.text
  const first = await dot()
  await clock.advance(800)
  const second = await dot()
  expect([first, second].sort()).toEqual(['○ ', '● '].sort())
  expect(opens).toBe(0)
  await band.unmount()
})

test('Task 열기는 매티 주소만 브라우저로 넘긴다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  gmail(on, () => [REGISTER])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'open:71060' })

  expect(opened).toEqual([['explorer.exe', `${TASK}71060`]])
  await ui.unmount()
})

// ── 주간 보고 ──────────────────────────────────────────────

const WEEKLY = {
  ...PANE,
  requestId: 'matty-weekly',
  props: { ...PANE.props, title: '매티 주간 보고' },
} as const

// 로컬 시간 기준(주간 보고는 PC 시간대의 요일로 나눈다). 2026-11-09가 월요일이다.
function local(day: number, hour: number, minute = 0): number {
  return new Date(2026, 10, day, hour, minute).getTime()
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

const W_NEW: Message = {
  id: 'w1',
  subject: '[작업등록] [[2026] 자동차부품재단] [KAP] 신규 화면_1109 작업이 업데이트되었습니다.',
  date: iso(local(9, 10)),
  body: body('홍길동 (hong@easymedia.net)', '71300', ['[KAP] 신규 화면_1109', '신규 화면 만들어 주세요']),
}

// 예전에 등록된 작업(_1020)에 작업자로 지정됨
const W_ASSIGN: Message = {
  id: 'w2',
  subject: '[작업등록] [[2026] 기가비스] [기가비스] 메뉴 수정_1020 작업이 업데이트되었습니다.',
  date: iso(local(10, 11)),
  body: body('오정선 (jeongseon@easymedia.net)', '71301', ['[기가비스] 메뉴 수정_1020', '메뉴 순서 변경']),
}

const W_ASSIGN_DONE: Message = {
  id: 'w3',
  subject: '[작업완료] [[2026] 기가비스] 고현정님이 [기가비스] 메뉴 수정_1020 작업을 완료하였습니다.',
  date: iso(local(12, 16)),
  body: body('고현정 (ko@easymedia.net)', '71301', ['[기가비스] 메뉴 수정_1020', '메뉴 순서 변경']),
}

const W_MENTION_1: Message = {
  id: 'w4',
  subject: '[[2026] 자동차부품재단:[KAP] 문의 수정_1102] @김학규 확인 부탁',
  date: iso(local(11, 9)),
  body: body('임혜경 (lim@easymedia.net)', '71302', ['@김학규 확인 부탁']),
}

const W_MENTION_2: Message = {
  id: 'w5',
  subject: '[[2026] 자동차부품재단:[KAP] 문의 수정_1102] @김학규 한 번 더 봐주세요',
  date: iso(local(12, 14)),
  body: body('임혜경 (lim@easymedia.net)', '71302', ['@김학규 한 번 더 봐주세요']),
}

// 금요일에 온 등록(기본 기간 월~목 밖)
const W_FRIDAY: Message = {
  id: 'w6',
  subject: '[작업등록] [[2026] 도봉문화재단] [도봉] 공지 추가_1113 작업이 업데이트되었습니다.',
  date: iso(local(13, 10)),
  body: body('홍길동 (hong@easymedia.net)', '71303', ['[도봉] 공지 추가_1113', '공지 추가']),
}

// 지난주 목요일에 온 등록
const W_LAST_WEEK: Message = {
  id: 'w7',
  subject: '[작업등록] [[2026] 기가비스] [기가비스] 번역 확인_1105 작업이 업데이트되었습니다.',
  date: iso(local(5, 10)),
  body: body('홍길동 (hong@easymedia.net)', '71304', ['[기가비스] 번역 확인_1105', '번역 확인']),
}

// 다른 사람을 멘션한 댓글(주간 보고에 넣지 않음)
const W_OTHERS: Message = {
  id: 'w8',
  subject: '[[2026] 자동차부품재단:[KAP] 다른 작업_1110] @고현정 확인했습니다',
  date: iso(local(10, 15)),
  body: body('주경희 (jkh8258@easymedia.net)', '71305', ['@고현정 확인했습니다']),
}

const WEEK_MAILS = [W_NEW, W_ASSIGN, W_ASSIGN_DONE, W_MENTION_1, W_MENTION_2, W_FRIDAY, W_LAST_WEEK, W_OTHERS]

// 세션들이 함께 쓰는 저장소를 테스트에서 들여다본다.
function sharedStore(on: On): Map<string, unknown> {
  const shared = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: structuredClone(shared.get(e.key)) }))
  on('store.set', (_, e) => {
    shared.set(e.key, structuredClone(e.value))

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    shared.delete(e.key)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...shared.keys()] }))

  return shared
}

test('주간 보고는 월~목에 나에게 온 신규·지정·멘션만 프로젝트별로 모은다', async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  gmail(on, () => WEEK_MAILS)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...WEEKLY, surface })
    expect(await ui.find({ type: 'Text', text: /^이번 주 · 11\/9\(월\) ~ 11\/12\(목\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^프로젝트 2개 · 작업 3건 \(신규 1 · 지정 1 · 멘션 1\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^자동차부품재단 \(2\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^기가비스 \(1\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^신규 등록$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^작업자 지정·업데이트$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^멘션 2회$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^완료$/ })).toBeDefined()
    // 금요일, 지난주, 다른 사람 멘션은 넣지 않는다
    expect(await ui.find({ type: 'Text', text: /#71303/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /#71304/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /#71305/ })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  await ui.press({ key: 'weekly:copy' })
  expect(copied[0]?.split('\n')).toEqual([
    '## 매티 주간 작업 보고 · 11/9(월) ~ 11/12(목)',
    '김학규 · 프로젝트 2개 · 작업 3건 (신규 1 · 지정 1 · 멘션 1)',
    '',
    '### 자동차부품재단 (2건)',
    '- [신규 등록] #71300 [KAP] 신규 화면_1109 — 11/9(월) 홍길동',
    '- [멘션 2회] #71302 [KAP] 문의 수정_1102 — 11/11(수) 임혜경',
    '',
    '### 기가비스 (1건)',
    '- [지정 · 완료] #71301 [기가비스] 메뉴 수정_1020 — 11/10(화) 오정선',
    '',
    '※ 매티 알림 메일 기준입니다. 현재 진행 상태는 매티에서 확인하세요.',
  ])

  await ui.press({ key: 'weekly:ask' })
  expect(filled).toEqual(['/matty-task-reader 주간 보고 2026-11-09 ~ 2026-11-12 (#71300, #71302, #71301)'])
  await ui.unmount()
})

test('주간 보고 기간을 바꾸면 저장되고, 기본값과 지난주로 옮길 수 있다', async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => WEEK_MAILS)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 목요일')
  expect(await ui.find({ type: 'Button', key: 'weekly:reset' })).toBeUndefined()

  // 끝 요일을 금요일로 늘리면 금요일 등록도 들어오고, 바꾼 기간은 저장된다
  await ui.press({ key: 'weekly:to' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 금요일')
  expect(await ui.find({ type: 'Text', text: /^도봉문화재단 \(1\)$/ })).toBeDefined()
  expect(shared.get('weeklyRange')).toEqual({ from: 1, to: 5 })
  expect((await ui.find({ type: 'Button', key: 'weekly:reset' }))?.props.label).toBe('기본값(월~목)')

  // 시작 요일을 끝 요일보다 뒤로 밀면 끝 요일도 같이 밀린다
  for (let n = 0; n < 5; n += 1) await ui.press({ key: 'weekly:from' })
  expect((await ui.find({ type: 'Button', key: 'weekly:from' }))?.props.label).toBe('시작 토요일')
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 토요일')
  expect(await ui.find({ type: 'Text', text: /^이 기간에 나에게 온/ })).toBeDefined()

  await ui.press({ key: 'weekly:reset' })
  expect(shared.has('weeklyRange')).toBe(false)
  expect((await ui.find({ type: 'Button', key: 'weekly:from' }))?.props.label).toBe('시작 월요일')
  expect(await ui.find({ type: 'Text', text: /#71303/ })).toBeUndefined()

  // 지난주
  expect(await ui.find({ type: 'Button', key: 'weekly:next' })).toBeUndefined()
  await ui.press({ key: 'weekly:prev' })
  expect(await ui.find({ type: 'Text', text: /^지난주 · 11\/2\(월\) ~ 11\/5\(목\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#71304 \[기가비스\] 번역 확인_1105/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#71300/ })).toBeUndefined()
  await ui.press({ key: 'weekly:next' })
  expect(await ui.find({ type: 'Text', text: /^이번 주 · / })).toBeDefined()
  await ui.unmount()
})

test('다른 세션이 바꾸거나 기본값으로 돌린 기간을 다음 메일 확인 때 따라간다', async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => WEEK_MAILS)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 목요일')

  // 다른 세션이 끝 요일을 금요일로 바꿨다
  shared.set('weeklyRange', { from: 1, to: 5 })
  await pane.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 금요일')
  expect(await ui.find({ type: 'Text', text: /^도봉문화재단 \(1\)$/ })).toBeDefined()

  // 다른 세션이 기본값으로 돌렸다
  shared.delete('weeklyRange')
  await pane.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 목요일')
  expect(await ui.find({ type: 'Button', key: 'weekly:reset' })).toBeUndefined()
  await ui.unmount()
  await pane.unmount()
})

test('끝 요일 알림 시각이 지나면 주간 보고를 한 주에 한 번만 알리고 탭을 연다', async ($, on) => {
  const clock = mock.clock(on, { now: local(12, 14, 50) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  gmail(on, () => WEEK_MAILS.filter(mail => mail !== W_FRIDAY))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  // 목요일 15시 전에는 알리지 않는다
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([])
  expect(opened).not.toContain('matty-weekly')

  await clock.advance(15 * 60_000)
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([
    '매티 주간 보고 · 11/9(월) ~ 11/12(목) 프로젝트 2개 · 작업 3건 (신규 1 · 지정 1 · 멘션 1)',
  ])
  expect(opened.filter(id => id === 'matty-weekly')).toHaveLength(1)
  expect(shared.get('weeklyAlerted')).toBe(String(local(9, 0)))
  await ui.unmount()
})
