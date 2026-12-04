import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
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
const SITE = 'https://tty.easymedia.me'

// 알림 항목 하나: 머리말(누가 무엇을), 그 아래 글, 바로가기 주소
type Notice = { headline: string; text: string; url: string }
// 메일 한 통. thread가 같으면 Gmail에서 한 스레드로 합쳐진 것이다(제목이 같은 새 알림 N건).
// raw가 있으면 그 제목·본문·발신자 표시 이름을 그대로 쓴다(나중에 바뀐 메일 형식을 그대로 넣을 때).
type Raw = { subject: string; body: string; from?: string }
type Message = { id: string; date: string; items: Notice[]; thread?: string; raw?: Raw }

function taskUrl(project: string, taskNo: string, comment?: string): string {
  return `${SITE}/project/${project}/kanban/task/${taskNo}${comment === undefined ? '' : `?comment=${comment}`}`
}

function added(who: string, project: string, taskNo: string, title: string): Notice {
  return { headline: `${who}님이 회원님을 참여자로 추가했습니다`, text: title, url: taskUrl(project, taskNo) }
}

function assigned(who: string, project: string, taskNo: string, title: string): Notice {
  return { headline: `${who}님이 회원님을 담당자로 지정했습니다`, text: title, url: taskUrl(project, taskNo) }
}

function mentioned(who: string, project: string, taskNo: string, title: string, comment: string): Notice {
  return {
    headline: `${who}님이 회원님을 언급했습니다`,
    text: `[${title}] ${comment}`,
    url: taskUrl(project, taskNo, '984090'),
  }
}

// Gmail 커넥터가 돌려주는 메시지 모양(2026-12 리뉴얼 후 실제 응답 기준)
function message(m: Message) {
  const first = m.items[0]

  return {
    id: m.id,
    threadId: m.thread ?? m.id,
    subject:
      m.raw?.subject ??
      (m.items.length === 1 && first !== undefined ? `[메티] ${first.headline}` : `[메티] 새 알림 ${m.items.length}건`),
    sender: 'matty@easymedia.net',
    addressDisplayNames: [{ displayName: m.raw?.from ?? '메티', emailAddress: 'matty@easymedia.net' }],
    date: m.date,
    plaintextBody:
      m.raw?.body ?? m.items.map(item => `* *${item.headline}*\n${item.text}\n[바로가기](${item.url})`).join('\n'),
    viewUrl: `https://mail.google.com/mail/?authuser=me#all/thread-f:${m.id}`,
  }
}

const FOOTER = '---\n이 메일은 메티 알림입니다. 수신 설정은 마이페이지 > 알림에서 바꿀 수 있습니다.'

// 2026-12-03부터 오는 형식(실제 메일 그대로): 제목이 머리말이고, 본문은 [언급] 머리말, 날짜, 댓글, 라벨, 주소 순이다.
// 댓글 줄은 작업명 앞의 [고객사]가 잘린 채로 온다.
function cardMail(o: {
  id: string
  date: string
  who: string
  project: string
  projectId: string
  taskNo: string
  title: string
  // 머리말에 실리는 짧은 댓글과 그 아래의 긴 댓글
  short: string
  long: string
  tag?: string
}): Message {
  const headline = `[${o.project}:${o.title}] ${o.short}`
  const tail = o.title.replace(/^\[[^\]]*\]\s*/, '')

  return {
    id: o.id,
    date: o.date,
    items: [],
    raw: {
      subject: headline,
      from: `[메티] ${o.who}`,
      body: [
        `[${o.tag ?? '언급'}] ${headline}`,
        '',
        '2026.11.10 오전 11:56',
        '',
        `  ${tail}] ${o.long}`,
        '',
        '댓글 보러 가기:',
        taskUrl(o.projectId, o.taskNo, '984325'),
        '',
        FOOTER,
      ].join('\n'),
    },
  }
}

const REGISTER: Message = {
  id: 'm1',
  date: '2026-11-10T00:12:00Z',
  items: [added('홍길동', '13266', '71060', '[KAP] 출석 저장 후 현재 페이지 유지_1110')],
}

// 예전에 등록된 작업(_1027)의 담당자로 지정되어 온 배정 알림
const ASSIGNED: Message = {
  id: 'm6',
  date: '2026-11-10T01:00:00Z',
  items: [assigned('오정선', '13400', '71070', '[미래에셋] 메인 배너 수정_1027')],
}

const MENTION: Message = {
  id: 'm2',
  date: '2026-11-10T00:41:00Z',
  items: [
    mentioned(
      '임혜경',
      '13500',
      '70985',
      '[HD현대오일뱅크] 국,영문 홍보영상 확인_1027',
      '@김학규 님 개발 반영 후 말씀 부탁드립니다.',
    ),
  ],
}

// 배정도 멘션도 아닌 Task 알림(마감임박 등). 머리말 형식을 모르므로 기타로 둔다.
const OTHERS: Message = {
  id: 'm3',
  date: '2026-11-10T00:30:00Z',
  items: [
    {
      headline: 'Task 마감이 하루 남았습니다',
      text: '[자동차부품] 1:1문의 페이징 확인_1110',
      url: taskUrl('13266', '73065'),
    },
  ],
}

// 검색 결과는 스레드마다 가장 최근 메시지만 싣는다(실제 응답이 그렇다). 본문 조회는 스레드의 모든 메시지를 준다.
function gmail(on: On, threads: () => Message[], fails: (threadId: string) => boolean = () => false) {
  on('mcp.call', (_, e) => {
    if (e.server !== 'claude.ai Gmail') throw new Error('unknown server')
    if (e.tool === 'get_thread' && fails(String(e.args.threadId))) {
      return { value: { content: [{ type: 'text', text: 'temporary failure' }], isError: true } }
    }
    const all = threads()
    const threadOf = (m: Message) => m.thread ?? m.id
    const latest = new Map<string, Message>()
    for (const m of all) latest.set(threadOf(m), m)
    const data =
      e.tool === 'search_threads'
        ? {
            threads: [...latest].map(([id, m]) => ({ id, messageCount: 1, messages: [{ id: m.id, threadId: id }] })),
          }
        : {
            id: e.args.threadId,
            messages: all.filter(m => threadOf(m) === e.args.threadId).map(message),
          }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })
}

function quiet(on: On) {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
}

test('새 등록·기존 작업 배정·나를 멘션을 나누고, 그 밖의 알림은 기타로 접어 둔다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [REGISTER, ASSIGNED, MENTION, OTHERS])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (1)')
    expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (2)')
    expect(await ui.find({ type: 'Text', text: /#71060 \[KAP\] 출석 저장 후 현재 페이지 유지_1110/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^신규 등록 · 참여자 추가$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#70985 \[HD현대오일뱅크\] 국,영문 홍보영상 확인_1027$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^@김학규 님 개발 반영 후/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#71070 \[미래에셋\] 메인 배너 수정_1027/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^기존 작업 배정 · 담당자 지정$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#73065/ })).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'toggle:section:others' }))?.props.label).toBe(
      '▸ 기타 알림 (배정·멘션이 아닌 것) (1)',
    )

    await ui.press({ key: 'toggle:section:others' })
    expect(await ui.find({ type: 'Text', text: /#73065 \[자동차부품\] 1:1문의 페이징 확인_1110/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Task 마감이 하루 남았습니다$/ })).toBeDefined()
    await ui.press({ key: 'toggle:section:others' })
    await ui.unmount()
  }
})

test('한 통에 여러 알림이 든 메일은 항목마다 나누고, 같은 스레드에 이어 온 메일도 읽는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const park = '[스위트파크] 🚨개인 예약신청 내 어린이 생년 변경_1110'
  const first: Message = {
    id: 'd1',
    thread: 'digest',
    date: '2026-11-10T06:56:00Z',
    items: [
      added('임혜경', '13304', '1116450', park),
      mentioned('임혜경', '13304', '1116450', park, '@김학규 과장님 확인 및 조치 부탁드립니다.'),
    ],
  }
  // 제목이 같아 같은 스레드로 온 다음 메일. Task 주소가 없는 결재 알림이 앞에 끼어 있다.
  const second: Message = {
    id: 'd2',
    thread: 'digest',
    date: '2026-11-10T07:54:00Z',
    items: [
      { headline: '결재가 완료되었습니다', text: '연차 신청 (연차 2026-11-30, 1일)', url: `${SITE}/approval/123` },
      assigned('주경희', '13266', '1116455', '[자동차부품] 회원 본인인증 실패 확인_1110'),
      mentioned('임혜경', '13304', '1116450', park, '@김학규 과장님 감사합니다.'),
    ],
  }
  let threads = [first]
  gmail(on, () => threads)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  // 참여자 추가와 멘션이 한 통에 왔다: 작업 하나, 알림 두 건
  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (1)')
  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (0)')
  expect(await ui.find({ type: 'Text', text: /^#1116450 \[스위트파크\] 🚨개인 예약신청 내 어린이 생년 변경_1110$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'more:1116450' }))?.props.label).toBe('알림 2건 보기')

  threads = [first, second]
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (1)')
  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^#1116455 \[자동차부품\] 회원 본인인증 실패 확인_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^신규 등록 · 담당자 지정$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^@김학규 과장님 감사합니다\.$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'more:1116450' }))?.props.label).toBe('알림 3건 보기')
  // 결재 알림은 Task가 아니므로 어디에도 넣지 않는다
  expect(await ui.find({ type: 'Text', text: /연차 신청/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /결재가 완료/ })).toBeUndefined()
  await ui.unmount()
})

test('댓글 안에 다른 작업의 주소가 있어도 알림을 쪼개지 않고 바로가기의 작업으로 묶는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const other = taskUrl('13266', '99001')
  gmail(on, () => [
    {
      id: 'q1',
      date: '2026-11-10T00:40:00Z',
      items: [
        mentioned('임혜경', '13500', '70985', '[HD현대오일뱅크] 국,영문 홍보영상 확인_1027', `@김학규 ${other} 이 작업과 같이 봐주세요`),
        // 댓글이 링크 하나로 시작하는 경우
        mentioned('주경희', '13266', '71060', '[KAP] 출석 저장 후 현재 페이지 유지_1110', `[참고](${other}) @김학규 확인 부탁`),
      ],
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (2)')
  expect(await ui.find({ type: 'Text', text: /^#70985 \[HD현대오일뱅크\] 국,영문 홍보영상 확인_1027$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#71060 \[KAP\] 출석 저장 후 현재 페이지 유지_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /이 작업과 같이 봐주세요$/ })).toBeDefined()
  // 댓글에 인용된 작업은 알림이 아니다
  expect(await ui.find({ type: 'Text', text: /#99001/ })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'toggle:section:others' }))?.props.label).toBe(
    '▸ 기타 알림 (배정·멘션이 아닌 것) (0)',
  )
  await ui.press({ key: 'open:70985' })
  await ui.press({ key: 'open:71060' })
  expect(opened).toEqual([
    ['explorer.exe', taskUrl('13500', '70985', '984090')],
    ['explorer.exe', taskUrl('13266', '71060', '984090')],
  ])
  await ui.unmount()
})

test('검색 결과에 메시지 id가 없어도 같은 스레드에 이어 온 메일을 읽고, 읽은 메일을 두 번 넣지 않는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const title = '[KAP] 문의 수정_1110'
  const first: Message = {
    id: 'n1',
    thread: 'idless',
    date: '2026-11-10T01:00:00Z',
    items: [added('홍길동', '13266', '71500', title)],
  }
  const second: Message = {
    id: 'n2',
    thread: 'idless',
    date: '2026-11-10T02:00:00Z',
    items: [mentioned('홍길동', '13266', '71500', title, '@김학규 확인 부탁')],
  }
  let all = [first]
  let reads = 0
  on('mcp.call', (_, e) => {
    if (e.tool === 'get_thread') reads += 1
    const data =
      e.tool === 'search_threads' ? { threads: [{ id: 'idless', messageCount: 1 }] } : { messages: all.map(message) }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'more:71500' }))?.props.label).toBe('알림 1건 보기')

  all = [first, second]
  await ui.press({ key: 'refresh' })
  expect(reads).toBe(2)
  expect((await ui.find({ type: 'Button', key: 'more:71500' }))?.props.label).toBe('알림 2건 보기')
  expect(await ui.find({ type: 'Text', text: /^@김학규 확인 부탁$/ })).toBeDefined()

  // 새 메일이 없으면 다시 읽어도 건수가 늘지 않는다
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'more:71500' }))?.props.label).toBe('알림 2건 보기')
  await ui.unmount()
})

test('메시지 id가 없는 스레드가 한 번에 읽는 수보다 많아도 돌아가며 다시 읽어 새 메일을 놓치지 않는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  // 스레드 70개(한 번에 본문은 60개까지 읽는다). 검색 결과는 늘 같은 순서이고 메시지 id가 없다.
  const base: Message[] = Array.from({ length: 70 }, (_, n) => ({
    id: `r${n}`,
    thread: `rt${n}`,
    date: new Date(Date.parse('2026-11-10T09:00:00Z') - n * 60_000).toISOString(),
    items: [added('홍길동', '13900', String(82000 + n), `[T] 순환 작업 ${n}_1110`)],
  }))
  let all = base
  on('mcp.call', (_, e) => {
    const data =
      e.tool === 'search_threads'
        ? { threads: base.map(m => ({ id: m.thread })) }
        : { messages: all.filter(m => m.thread === e.args.threadId).map(message) }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (70)')

  // 검색 순서의 맨 끝 스레드에 새 메일이 붙었다
  all = [
    ...base,
    {
      id: 'r-late',
      thread: 'rt69',
      date: '2026-11-10T09:30:00Z',
      items: [mentioned('홍길동', '13900', '82069', '[T] 순환 작업 69_1110', '@김학규 확인 부탁')],
    },
  ]
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'more:82069' }))?.props.label).toBe('알림 2건 보기')
  await ui.unmount()
})

test('예전 버전 세션이 남긴 처리 기록은 쓰지 않는다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  // 업데이트 뒤에도 켜져 있던 예전 버전 세션이 새 형식 메일을 버리면서 처리한 것으로 적어 둔 기록
  saved.set('meta', { name: '김학규', parser: 3 })
  saved.set('meta-5', { name: '김학규', parser: 5 })
  saved.set('processed', [REGISTER.id])
  saved.set('mails', [])
  gmail(on, () => [REGISTER])

  await startSession($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await refreshUntil(ui, /#71060 /)

  expect(await ui.find({ type: 'Text', text: /#71060 \[KAP\] 출석 저장 후 현재 페이지 유지_1110/ })).toBeDefined()
  expect(saved.get('processed')).toEqual([REGISTER.id])
  expect(saved.get('processed-5')).toEqual([REGISTER.id])
  await ui.unmount()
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
      date: '2026-11-10T00:50:00Z',
      items: [mentioned('홍길동', '13266', '71060', '[KAP] 출석 저장 후 현재 페이지 유지_1110', '@김학규 이것도 봐주세요')],
    },
  ]
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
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

  expect(toasts).toEqual(['매티 참여자 추가 #71060 [KAP] 출석 저장 후 현재 페이지 유지_1110'])
  await ui.unmount()
})

test('멘션 글의 작업명에 대괄호가 여러 개거나 없어도 그대로 뽑고, 댓글이 잘려 내 이름이 없어도 멘션으로 본다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'c1',
      date: '2026-11-10T00:10:00Z',
      items: [mentioned('홍길동', '13266', '71100', '[KAP] [긴급] 배너 수정_1110', '@김학규 확인 부탁')],
    },
    {
      id: 'c2',
      date: '2026-11-10T00:20:00Z',
      items: [mentioned('홍길동', '13777', '71101', '번역 API 생성_1105', '@김학규 검토 부탁')],
    },
    // 매티가 댓글 앞부분만 보내서 뒤에 있던 @김학규가 잘렸다. 머리말이 언급이므로 멘션이다.
    {
      id: 'c3',
      date: '2026-11-10T00:30:00Z',
      items: [mentioned('주경희', '13286', '71102', '[자생한방병원] 이용후기 적용 요청_1027', '@임하은 아래 내용 수정요청 드립니다. 자생…')],
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /^#71100 \[KAP\] \[긴급\] 배너 수정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#71101 번역 API 생성_1105$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#71102 \[자생한방병원\] 이용후기 적용 요청_1027$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (3)')
  await ui.unmount()
})

test('작업명이 길어도 끝의 날짜로 기존 작업 배정을 판단한다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const long = `[미래에셋] ${'아주 긴 작업명 '.repeat(20)}_1027`
  gmail(on, () => [
    {
      id: 'l1',
      date: '2026-11-10T01:00:00Z',
      items: [added('오정선', '13400', '71200', long)],
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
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
    date: new Date(Date.parse('2026-11-10T09:00:00Z') - n * 60_000).toISOString(),
    items: [added('홍길동', '13900', String(80000 + n), `[T] 작업 ${n}_1110`)],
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
  const pages = [[REGISTER, MENTION], [OTHERS, ASSIGNED]]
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

type Engine = Parameters<TestBody>[0]
// 새로고침을 누르고 글을 찾는 데 필요한 것만 받는다(패널 종류마다 mount의 반환 타입이 다르다).
type Screen = {
  press: (target: { key: string }) => Promise<unknown>
  find: (query: { type: 'Text'; text: RegExp }) => Promise<unknown>
}

// 세션을 시작해 저장된 캐시를 읽게 한다.
async function startSession($: Engine, on: On): Promise<void> {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

// 세션 시작 때 돌기 시작한 첫 메일 확인과 겹치면 새로고침이 건너뛰어지므로, 글이 보일 때까지 새로고침을 되풀이한다.
async function refreshUntil(ui: Screen, text: RegExp): Promise<void> {
  for (let tries = 0; tries < 50; tries += 1) {
    await ui.press({ key: 'refresh' })
    if ((await ui.find({ type: 'Text', text })) !== undefined) return
  }
}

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
  // 처음 세 번은 커넥터가 아직 연결 중일 수 있어 실패로 보이지 않고, 그 뒤에 안내한다.
  expect(await ui.find({ type: 'Text', text: /옵션 gmailServer/ })).toBeUndefined()
  for (let n = 0; n < 3; n += 1) await ui.press({ key: 'refresh' })
  expect(servers).toHaveLength(12)
  expect(await ui.find({ type: 'Text', text: /옵션 gmailServer/ })).toBeDefined()
  expect(saved.get('gmailServer')).toBeUndefined()
  await ui.unmount()
})

// 시계를 앞으로 돌린 뒤 예약된 확인이 끝나 글이 보일 때까지 기다린다(새로고침은 누르지 않는다).
async function shown(ui: Screen, text: RegExp): Promise<boolean> {
  for (let tries = 0; tries < 50; tries += 1) {
    if ((await ui.find({ type: 'Text', text })) !== undefined) return true
  }

  return false
}

test('Gmail 커넥터에 닿지 못하면 실패로 보이지 않고 15초 뒤에 다시 해서 가져온다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  // 세션이 막 시작되어 커넥터가 아직 연결 중이다
  let isReady = false
  let calls = 0
  on('mcp.call', (_, e) => {
    calls += 1
    if (!isReady) throw new Error('server not connected')
    const data =
      e.tool === 'search_threads'
        ? { threads: [{ id: REGISTER.id, messages: [{ id: REGISTER.id }] }] }
        : { messages: [message(REGISTER)] }

    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /Gmail 연결 대기 중/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /연결하지 못했습니다|확인 실패/ })).toBeUndefined()
  const failed = calls

  // 15초가 되기 전에는 다시 하지 않는다
  await clock.advance(14_000)
  expect(calls).toBe(failed)

  isReady = true
  await clock.advance(1_000)
  expect(await shown(ui, /#71060 /)).toBe(true)
  expect(await ui.find({ type: 'Text', text: /Gmail 연결 대기 중/ })).toBeUndefined()

  // 성공한 뒤에는 예약된 재시도가 없다
  const done = calls
  await clock.advance(120_000)
  expect(calls).toBe(done)
  await ui.unmount()
})

test('세 번 다시 해도 닿지 못하면 실패 문구를 보이고 더 예약하지 않는다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  let calls = 0
  on('mcp.call', () => {
    calls += 1
    throw new Error('server not connected')
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const each = calls
  // 15초, 30초, 60초 뒤에 한 번씩 다시 한다. 그 시각이 되기 전에는 하지 않는다.
  await clock.advance(15_000)
  expect(await shown(ui, /Gmail 연결 대기 중/)).toBe(true)
  expect(calls).toBe(each * 2)
  await clock.advance(29_000)
  expect(calls).toBe(each * 2)
  await clock.advance(1_000)
  expect(await shown(ui, /Gmail 연결 대기 중/)).toBe(true)
  expect(calls).toBe(each * 3)
  await clock.advance(59_000)
  expect(calls).toBe(each * 3)
  await clock.advance(1_000)
  expect(await shown(ui, /연결하지 못했습니다/)).toBe(true)
  expect(calls).toBe(each * 4)
  expect(await ui.find({ type: 'Text', text: /확인 실패/ })).toBeDefined()

  await clock.advance(600_000)
  expect(calls).toBe(each * 4)
  await ui.unmount()
})

test('커넥터가 오류를 돌려주면(로그인 만료 등) 다시 하지 않고 바로 실패를 보인다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  let calls = 0
  on('mcp.call', () => {
    calls += 1

    return { value: { content: [{ type: 'text', text: 'This connector requires authentication.' }], isError: true } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /requires authentication/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Gmail 연결 대기 중/ })).toBeUndefined()
  const once = calls
  await clock.advance(120_000)
  expect(calls).toBe(once)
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
    expect(await ui.find({ type: 'Text', text: /매티 새 작업 1 · 배정·멘션 1/ })).toBeDefined()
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
      date: '2026-11-10T00:58:00Z',
      items: [
        mentioned(
          '오정선\u001b',
          '13400',
          '73069',
          '[미래에셋] 긴급\u0007 보안 요청_1110',
          '@김학규 &#39;기부운동&#39; 시스템\u0000 점검 &amp; 조치',
        ),
      ],
    },
  ])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    expect(await ui.find({ type: 'Text', text: /#73069 \[미래에셋\] 긴급 보안 요청_1110$/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /기부운동/ }))?.text).toBe("@김학규 '기부운동' 시스템 점검 & 조치")
    await ui.unmount()
  }
})

test('접힌 섹션은 펼쳐도 5건만 보이고 더 보기로 나머지를 펼친다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const notices: Message[] = Array.from({ length: 8 }, (_, n) => ({
    id: `k${n}`,
    date: new Date(Date.parse('2026-11-10T09:00:00Z') - n * 60_000).toISOString(),
    items: [
      { headline: 'Task 마감이 하루 남았습니다', text: `[T] 기타 작업 ${n}_1110`, url: taskUrl('13900', String(81000 + n)) },
    ],
  }))
  gmail(on, () => notices)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    await ui.press({ key: 'toggle:section:others' })

    expect(await ui.find({ type: 'Text', text: /#81004 / })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#81005 / })).toBeUndefined()
    expect((await ui.find({ type: 'Button', key: 'all:section:others' }))?.props.label).toBe('더 보기 (3건)')

    await ui.press({ key: 'all:section:others' })
    expect(await ui.find({ type: 'Text', text: /#81007 / })).toBeDefined()
    expect((await ui.find({ type: 'Button', key: 'all:section:others' }))?.props.label).toBe('최근 5건만 보기')

    await ui.press({ key: 'all:section:others' })
    await ui.press({ key: 'toggle:section:others' })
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
  // 본문에 섞인 다른 주소(고객사 사이트 등)는 Task 주소로 치지 않는다.
  const spoofed: Message = {
    id: 'x1',
    date: '2026-11-10T00:20:00Z',
    items: [
      {
        headline: '홍길동님이 회원님을 참여자로 추가했습니다',
        text: '[KAP] 가짜 주소_1110',
        url: 'https://tty.easymedia.me.example.com/project/1/kanban/task/99999',
      },
    ],
  }
  gmail(on, () => [REGISTER, MENTION, spoofed])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'open:71060' })
  // 멘션 알림은 댓글 위치가 붙은 주소 그대로 연다
  await ui.press({ key: 'open:70985' })

  expect(opened).toEqual([
    ['explorer.exe', taskUrl('13266', '71060')],
    ['explorer.exe', taskUrl('13500', '70985', '984090')],
  ])
  expect(await ui.find({ type: 'Text', text: /#99999/ })).toBeUndefined()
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

// 프로젝트 ID: 13266 자동차부품재단(작업명 앞 [KAP]), 13777 기가비스, 13151 도봉문화재단
const W_NEW: Message = {
  id: 'w1',
  date: iso(local(9, 10)),
  items: [added('홍길동', '13266', '71300', '[KAP] 신규 화면_1109')],
}

// 예전에 등록된 작업(_1020)의 담당자로 지정됨
const W_ASSIGN: Message = {
  id: 'w2',
  date: iso(local(10, 11)),
  items: [assigned('오정선', '13777', '71301', '[기가비스] 메뉴 수정_1020')],
}

// 같은 프로젝트(13266)의 공통 작업. 작업명 앞이 [전체]여도 프로젝트 ID로 같은 묶음에 넣는다.
const W_COMMON: Message = {
  id: 'w3',
  date: iso(local(10, 9)),
  items: [added('주경희', '13266', '71306', '[전체] 공통 점검_1110')],
}

const W_MENTION_1: Message = {
  id: 'w4',
  date: iso(local(11, 9)),
  items: [mentioned('임혜경', '13266', '71302', '[KAP] 문의 수정_1102', '@김학규 확인 부탁')],
}

const W_MENTION_2: Message = {
  id: 'w5',
  date: iso(local(12, 14)),
  items: [mentioned('임혜경', '13266', '71302', '[KAP] 문의 수정_1102', '@김학규 한 번 더 봐주세요')],
}

// 금요일에 온 등록(기본 기간 월~목 밖)
const W_FRIDAY: Message = {
  id: 'w6',
  date: iso(local(13, 10)),
  items: [added('홍길동', '13151', '71303', '[도봉] 공지 추가_1113')],
}

// 지난주 목요일에 온 등록
const W_LAST_WEEK: Message = {
  id: 'w7',
  date: iso(local(5, 10)),
  items: [added('홍길동', '13777', '71304', '[기가비스] 번역 확인_1105')],
}

// 배정도 멘션도 아닌 알림(주간 보고에 넣지 않음)
const W_OTHERS: Message = {
  id: 'w8',
  date: iso(local(10, 15)),
  items: [{ headline: 'Task 마감이 하루 남았습니다', text: '[KAP] 다른 작업_1110', url: taskUrl('13266', '71305') }],
}

// 예전 기본 기간(월~목). 지금 기본 기간은 목요일부터 다음 주 수요일까지다.
const MON_THU = { weeklyFrom: '월', weeklyTo: '목' }

const WEEK_MAILS = [W_NEW, W_ASSIGN, W_COMMON, W_MENTION_1, W_MENTION_2, W_FRIDAY, W_LAST_WEEK, W_OTHERS]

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

test('주간 보고는 월~목에 나에게 온 신규·배정·멘션만 프로젝트별로 모은다', { options: MON_THU }, async ($, on) => {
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
    expect(await ui.find({ type: 'Text', text: /^프로젝트 2개 · 작업 4건 \(신규 2 · 배정 1 · 멘션 1\)$/ })).toBeDefined()
    // 프로젝트 이름은 메일에 없어서 같은 프로젝트 작업명의 [고객사]로 보인다([전체]는 이름에서 뺀다)
    expect(await ui.find({ type: 'Text', text: /^KAP \(3\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^기가비스 \(1\)$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^신규 등록$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^기존 작업 배정$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^멘션 2회$/ })).toBeDefined()
    // 금요일, 지난주, 배정·멘션이 아닌 알림은 넣지 않는다
    expect(await ui.find({ type: 'Text', text: /#71303/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /#71304/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /#71305/ })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  await ui.press({ key: 'weekly:copy' })
  expect(copied[0]?.split('\n')).toEqual([
    '## 매티 주간 작업 보고 · 11/9(월) ~ 11/12(목)',
    '김학규 · 프로젝트 2개 · 작업 4건 (신규 2 · 배정 1 · 멘션 1)',
    '',
    '### KAP (3건)',
    '- [신규 등록] #71300 [KAP] 신규 화면_1109 — 11/9(월) 홍길동',
    '- [신규 등록] #71306 [전체] 공통 점검_1110 — 11/10(화) 주경희',
    '- [멘션 2회] #71302 [KAP] 문의 수정_1102 — 11/11(수) 임혜경',
    '',
    '### 기가비스 (1건)',
    '- [배정] #71301 [기가비스] 메뉴 수정_1020 — 11/10(화) 오정선',
    '',
    '※ 매티 알림 메일 기준입니다. 메일 없이 온 알림은 빠져 있고, 현재 진행 상태는 매티에서 확인하세요.',
  ])

  await ui.press({ key: 'weekly:ask' })
  expect(filled).toEqual(['/matty-task-reader 주간 보고 2026-11-09 ~ 2026-11-12 (#71300, #71306, #71302, #71301)'])
  await ui.unmount()
})

test('주간 보고에서 고객사를 알 수 없는 프로젝트는 프로젝트 ID로 보이고, Task 열기는 댓글 위치를 뗀 주소를 연다', { options: MON_THU }, async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  gmail(on, () => [
    { id: 'p1', date: iso(local(10, 10)), items: [added('주경희', '13999', '71400', '[전체] 서버 점검_1110')] },
    { id: 'p2', date: iso(local(11, 10)), items: [mentioned('임혜경', '13266', '71302', '[KAP] 문의 수정_1102', '@김학규 확인 부탁')] },
  ])

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^프로젝트 13999 \(1\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^KAP \(1\)$/ })).toBeDefined()
  await ui.press({ key: 'wopen:71302' })
  expect(opened).toEqual([['explorer.exe', taskUrl('13266', '71302')]])
  await ui.unmount()
})

test('주간 보고 기간을 바꾸면 저장되고, 기본값과 지난주로 옮길 수 있다', { options: MON_THU }, async ($, on) => {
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
  expect(await ui.find({ type: 'Text', text: /^도봉 \(1\)$/ })).toBeDefined()
  expect(shared.get('weeklyRange')).toEqual({ from: 1, to: 5 })
  expect((await ui.find({ type: 'Button', key: 'weekly:reset' }))?.props.label).toBe('기본값(월~목)')

  // 시작 요일을 끝 요일보다 뒤로 밀어도 끝 요일은 그대로다. 다음 주로 넘어가는 기간(토~금)이 된다
  for (let n = 0; n < 5; n += 1) await ui.press({ key: 'weekly:from' })
  expect((await ui.find({ type: 'Button', key: 'weekly:from' }))?.props.label).toBe('시작 토요일')
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 금요일')
  expect(shared.get('weeklyRange')).toEqual({ from: 6, to: 5 })
  expect(await ui.find({ type: 'Text', text: /^이번 주 · 11\/7\(토\) ~ 11\/13\(금\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^KAP \(3\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^도봉 \(1\)$/ })).toBeDefined()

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

test('다른 세션이 바꾸거나 기본값으로 돌린 기간을 다음 메일 확인 때 따라간다', { options: MON_THU }, async ($, on) => {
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
  expect(await ui.find({ type: 'Text', text: /^도봉 \(1\)$/ })).toBeDefined()

  // 다른 세션이 기본값으로 돌렸다
  shared.delete('weeklyRange')
  await pane.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 목요일')
  expect(await ui.find({ type: 'Button', key: 'weekly:reset' })).toBeUndefined()
  await ui.unmount()
  await pane.unmount()
})

test('끝 요일 알림 시각이 지나면 주간 보고를 한 주에 한 번만 알리고 탭을 연다', { options: MON_THU }, async ($, on) => {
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
    '매티 주간 보고 · 11/9(월) ~ 11/12(목) 프로젝트 2개 · 작업 4건 (신규 2 · 배정 1 · 멘션 1)',
  ])
  expect(opened.filter(id => id === 'matty-weekly')).toHaveLength(1)
  expect(shared.get('weeklyAlertedPeriod')).toBe(String(local(9, 0)))
  await ui.unmount()
})

// ── 2026-12-03 이후 바뀐 메일 형식 ─────────────────────────────

test('제목이 [[2026] 프로젝트:작업명] 댓글이고 주소가 라벨 다음 줄에 오는 메일을 멘션으로 읽는다', { options: MON_THU }, async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  gmail(on, () => [
    cardMail({
      id: 'v1',
      date: iso(local(11, 11, 56)),
      who: '임혜경',
      project: '[2026] 롯데중앙연구소 & 스위트파크 유지보수',
      projectId: '13304',
      taskNo: '1047760',
      title: '[전체] 🚨블랙박스 모니터링에 따른 조치_1109',
      short: '@김학규 과장님 아래 현업 문의사항 전문 공유드리니 검토 후 댓글 부탁드…',
      long: '@김학규 과장님 아래 현업 문의사항 전문 공유드리니 검토 후 댓글 부탁드립니다. (2번은 관제? 그 내용이라 안하기로 한거죠?)',
    }),
    // 머리말의 댓글이 잘려 내 이름이 없다. 작업명에 :이 들어 있다.
    cardMail({
      id: 'v2',
      date: iso(local(11, 15, 8)),
      who: '주경희',
      project: '[2026] 자동차부품재단',
      projectId: '13266',
      taskNo: '1047886',
      title: '[자동차부품] 1:1문의 안내문구 설정_1102',
      short: '@김지원 대리님 퍼블리싱 진행요청 드립니다. …',
      long: '@김지원 대리님 퍼블리싱 진행요청 드립니다. @김학규 @고현정 개발에서 먼저 설계 가능한 부분들 진행요청 드립니다.',
    }),
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (2)')
  expect(await ui.find({ type: 'Text', text: /^#1047760 \[전체\] 🚨블랙박스 모니터링에 따른 조치_1109$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#1047886 \[자동차부품\] 1:1문의 안내문구 설정_1102$/ })).toBeDefined()
  // 댓글은 아래 줄의 긴 것을 쓰고, 알림을 만든 사람은 발신자 표시 이름에서 읽는다
  expect(await ui.find({ type: 'Text', text: /검토 후 댓글 부탁드립니다\. \(2번은 관제\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /@김학규 @고현정 개발에서 먼저/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /임혜경 · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /주경희 · / })).toBeDefined()
  // 날짜 줄, 라벨, 꼬리말은 알림의 글이 아니다
  expect(await ui.find({ type: 'Text', text: /오전 11:56/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /보러 가기|수신 설정/ })).toBeUndefined()
  await ui.press({ key: 'open:1047760' })
  expect(opened).toEqual([['explorer.exe', taskUrl('13304', '1047760', '984325')]])
  await ui.unmount()

  // 주간 보고는 메일에 있는 프로젝트 이름으로 묶는다(연도는 뗀다)
  const weekly = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await weekly.find({ type: 'Text', text: /^롯데중앙연구소 & 스위트파크 유지보수 \(1\)$/ })).toBeDefined()
  expect(await weekly.find({ type: 'Text', text: /^자동차부품재단 \(1\)$/ })).toBeDefined()
  await weekly.unmount()
})

test('꼬리표([참여]·[담당]·[언급])가 붙은 머리말에서 배정과 멘션, 이름과 작업명을 읽는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const link = (project: string, taskNo: string, comment?: string) =>
    `바로가기:\n${taskUrl(project, taskNo, comment)}`
  gmail(on, () => [
    {
      id: 't1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[메티] 새 알림 3건',
        body: [
          '[참여] 주경희 — [자동차부품] 교육 신청 or 취소 시 안내문구 설정_1110',
          link('13266', '1047886'),
          '[담당] 오정선 — [국제언어대학원대학교] 개발키 전달건_1110',
          link('13400', '1116470'),
          '[언급] 임혜경 — [참고] @김학규 과장님 Track-B 방식으로 진행하게 되었으며, 롯…',
          '[[전체] 🚨소스코드 취약점 자가진단에 따른 조치_1027] [참고] @김학규 과장님 Track-B 방식으로 진행하게 되었으며, 롯데이노베이트 측으로 반출 요청드립니다.',
          link('13304', '1116380', '984200'),
          FOOTER,
        ].join('\n'),
      },
    },
    // 프로젝트 이름까지 붙은 배정 머리말
    {
      id: 't2',
      date: '2026-11-10T02:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 자생한방병원:[자생한방병원] 그래프 수정_1110]',
        from: '[메티] 주경희',
        body: ['[참여] [[2026] 자생한방병원:[자생한방병원] 그래프 수정_1110]', '', '작업 보러 가기:', taskUrl('13286', '1116458'), '', FOOTER].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (3)')
  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^#1047886 \[자동차부품\] 교육 신청 or 취소 시 안내문구 설정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^신규 등록 · 참여자 추가$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#1116470 \[국제언어대학원대학교\] 개발키 전달건_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^신규 등록 · 담당자 지정$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /오정선 · / })).toBeDefined()
  // 댓글이 [로 시작해도 작업명은 아래 줄의 바깥 대괄호에서 뽑는다
  expect(await ui.find({ type: 'Text', text: /^#1116380 \[전체\] 🚨소스코드 취약점 자가진단에 따른 조치_1027$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\[참고\] @김학규 과장님 Track-B 방식으로 진행하게 되었으며, 롯데이노베이트/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^#1116458 \[자생한방병원\] 그래프 수정_1110$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'toggle:section:others' }))?.props.label).toBe(
    '▸ 기타 알림 (배정·멘션이 아닌 것) (0)',
  )
  await ui.unmount()
})

test('라벨 다음 줄에 주소를 두는 메일에서는 댓글에 든 주소 줄로 알림을 끊지 않는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  const other = taskUrl('13266', '99002')
  gmail(on, () => [
    {
      id: 'u1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업과 같이 봐주세요',
        from: '[메티] 홍길동',
        body: [
          '[언급] [[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업과 같이 봐주세요',
          '',
          '2026.11.10 오전 10:00',
          '',
          '  문의 수정_1110] @김학규 아래 작업과 같이 봐주세요',
          other,
          '확인 부탁드립니다.',
          '',
          '댓글 보러 가기:',
          taskUrl('13266', '71600', '984400'),
          '',
          FOOTER,
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^#71600 \[KAP\] 문의 수정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#99002/ })).toBeUndefined()
  await ui.unmount()
})

test('작업명이 길어 머리말이 대괄호를 닫기 전에 잘려도 프로젝트와 작업명 앞부분을 뽑는다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'w1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검 결과 회신…',
        from: '[메티] 오정선',
        body: [
          '[언급] [[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검 결과 회신…',
          '',
          '댓글 보러 가기:',
          taskUrl('13400', '71700', '984500'),
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(
    await ui.find({ type: 'Text', text: /^#71700 ★급건★\[미래에셋자산운용 영문\] 금융보안원 체크리스트 자체점검 결과 회신$/ }),
  ).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  await ui.unmount()
})

test('댓글에 라벨이 붙은 참고 주소가 있어도 알림은 한 건이고 실제 댓글 주소를 연다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  gmail(on, () => [
    {
      id: 'x1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업 참고해 주세요',
        from: '[메티] 홍길동',
        body: [
          '[언급] [[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업 참고해 주세요',
          '',
          '2026.11.10 오전 10:00',
          '',
          '  문의 수정_1110] @김학규 아래 작업 참고해 주세요',
          '참고:',
          taskUrl('13266', '99003'),
          '확인 부탁드립니다.',
          '',
          '댓글 보러 가기:',
          taskUrl('13266', '71610', '984410'),
          '',
          FOOTER,
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^#71610 \[KAP\] 문의 수정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#99003/ })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'toggle:section:others' }))?.props.label).toBe(
    '▸ 기타 알림 (배정·멘션이 아닌 것) (0)',
  )
  await ui.press({ key: 'open:71610' })
  expect(opened).toEqual([['explorer.exe', taskUrl('13266', '71610', '984410')]])
  await ui.unmount()
})

test('콜론 없는 바로가기 줄도 읽고, 작업명 안의 :은 프로젝트로 자르지 않는다', { options: MON_THU }, async ($, on) => {
  mock.clock(on, { now: local(12, 16, 30) })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'y1',
      date: iso(local(10, 10)),
      items: [],
      raw: {
        subject: '[메티] 새 알림 2건',
        body: [
          '* *홍길동님이 회원님을 참여자로 추가했습니다*',
          '[KAP] 문의: [긴급] 수정_1110',
          `바로가기 <${taskUrl('13266', '71620')}>`,
          '* *홍길동님이 회원님을 언급했습니다*',
          '[[KAP] 문의: [긴급] 수정_1110] @김학규 확인 부탁',
          `바로가기 ${taskUrl('13266', '71620', '984420')}`,
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^#71620 \[KAP\] 문의: \[긴급\] 수정_1110$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'more:71620' }))?.props.label).toBe('알림 2건 보기')
  await ui.unmount()

  // 작업명의 앞부분이 주간 보고의 프로젝트 이름이 되지 않는다
  const weekly = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await weekly.find({ type: 'Text', text: /^KAP \(1\)$/ })).toBeDefined()
  await weekly.unmount()
})

test('머리말이 작업명 중간에서 잘려도 아래 줄의 댓글을 보인다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'z1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검 결과 회신…',
        from: '[메티] 오정선',
        body: [
          '[언급] [[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검 결과 회신…',
          '',
          '2026.11.10 오전 10:00',
          '',
          '  …자체점검 결과 회신 요청건_1029] @김학규 과장님 체크리스트 회신 부탁드립니다.',
          '',
          '댓글 보러 가기:',
          taskUrl('13400', '71710', '984510'),
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^@김학규 과장님 체크리스트 회신 부탁드립니다\.$/ })).toBeDefined()
  await ui.unmount()
})

test('새 버전으로 처음 올라오면 앞 버전의 알림을 이어받고, 메일함에 남은 메일은 다시 읽는다', async ($, on) => {
  const saved = storage(on)
  on('ui.toast', () => ({ value: undefined }))
  // 앞 버전(4)이 읽어 둔 알림. 그 메일은 메일함에서 사라져 다시 읽을 수 없다.
  saved.set('meta-4', { name: '김학규', parser: 4 })
  saved.set('processed-4', ['gone#x', REGISTER.id])
  saved.set('mails-4', [
    {
      id: 'gone#0',
      threadId: 'gone',
      taskNo: '71800',
      kind: 'register',
      role: 'participant',
      subject: '[메티] 홍길동님이 회원님을 참여자로 추가했습니다',
      title: '[KAP] 사라진 메일의 작업_1110',
      hasOldDate: false,
      projectId: '13266',
      client: 'KAP',
      author: '홍길동',
      at: Date.parse('2026-11-10T00:05:00Z'),
      excerpt: '',
      taskUrl: taskUrl('13266', '71800'),
    },
    // 앞 버전이 머리말을 몰라 기타 알림으로 읽어 둔 것. 이 메일(m1)은 메일함에 남아 있다.
    {
      id: `${REGISTER.id}#0`,
      threadId: REGISTER.id,
      taskNo: '71060',
      kind: 'other',
      subject: '[메티] 새 알림',
      title: '앞 버전이 잘못 읽은 제목',
      hasOldDate: false,
      projectId: '13266',
      author: '메티',
      at: Date.parse(REGISTER.date),
      excerpt: '앞 버전이 잘못 읽은 글',
      taskUrl: taskUrl('13266', '71060'),
    },
  ])
  gmail(on, () => [REGISTER])

  await startSession($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await refreshUntil(ui, /#71060 /)

  expect(await ui.find({ type: 'Text', text: /^#71800 \[KAP\] 사라진 메일의 작업_1110$/ })).toBeDefined()
  // 메일함에 남아 있는 메일은 이 버전의 규칙으로 다시 읽어, 이어받은 요약을 바꾼다
  expect(await ui.find({ type: 'Text', text: /^#71060 \[KAP\] 출석 저장 후 현재 페이지 유지_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /앞 버전이 잘못 읽은/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^새 작업 등록/ }))?.text).toBe('새 작업 등록 (2)')
  expect((await ui.find({ type: 'Button', key: 'toggle:section:others' }))?.props.label).toBe(
    '▸ 기타 알림 (배정·멘션이 아닌 것) (0)',
  )
  expect(saved.get('processed-5')).toEqual([REGISTER.id])
  // 다시 읽지 못한 메일만 이어받은 것으로 남는다
  expect(saved.get('carried-5')).toEqual(['gone'])
  await ui.unmount()
})

test('댓글의 굵은 목록 줄과 꼬리말의 다른 주소가 있어도 실제 댓글 주소로 알림 한 건을 만든다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'Windows_NT' }))
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  gmail(on, () => [
    {
      id: 'f1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업 참고해 주세요',
        from: '[메티] 홍길동',
        body: [
          '[언급] [[2026] 자동차부품재단:[KAP] 문의 수정_1110] @김학규 아래 작업 참고해 주세요',
          '',
          '2026.11.10 오전 10:00',
          '',
          '  문의 수정_1110] @김학규 아래 작업 참고해 주세요',
          '* *먼저 볼 것*',
          '참고:',
          taskUrl('13266', '99004'),
          '',
          '댓글 보러 가기:',
          taskUrl('13266', '71630', '984430'),
          '',
          '---',
          '이 메일은 메티 알림입니다.',
          '수신 설정:',
          `${SITE}/notifications?tab=settings`,
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /^기존 작업 배정·멘션/ }))?.text).toBe('기존 작업 배정·멘션 (1)')
  expect(await ui.find({ type: 'Text', text: /^#71630 \[KAP\] 문의 수정_1110$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#99004/ })).toBeUndefined()
  await ui.press({ key: 'open:71630' })
  expect(opened).toEqual([['explorer.exe', taskUrl('13266', '71630', '984430')]])
  await ui.unmount()
})

test('머리말이 작업명 중간에서 잘리고 아래 줄의 작업명에 대괄호가 있어도 댓글을 보인다', async ($, on) => {
  quiet(on)
  on('ui.toast', () => ({ value: undefined }))
  gmail(on, () => [
    {
      id: 'g1',
      date: '2026-11-10T01:00:00Z',
      items: [],
      raw: {
        subject: '[[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검…',
        from: '[메티] 오정선',
        body: [
          '[언급] [[2026] 미래에셋그룹&자산운용 영문:★급건★[미래에셋자산운용 영문] 금융보안원 체크리스트 자체점검…',
          '',
          '  …자체점검 결과 [긴급] 회신 요청건_1029] @김학규 확인 부탁드립니다',
          '',
          '댓글 보러 가기:',
          taskUrl('13400', '71720', '984520'),
        ].join('\n'),
      },
    },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^@김학규 확인 부탁드립니다$/ })).toBeDefined()
  await ui.unmount()
})

// ── 목요일부터 다음 주 수요일까지(기본 기간) ─────────────────────

test('기본 기간은 목요일부터 다음 주 수요일까지이고, 목요일이 되면 새 차수로 넘어간다', async ($, on) => {
  // 2026-11-11은 수요일이다
  mock.clock(on, { now: local(11, 16, 30) })
  mock.store(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  gmail(on, () => WEEK_MAILS)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^이번 주 · 11\/5\(목\) ~ 11\/11\(수\)$/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'weekly:from' }))?.props.label).toBe('시작 목요일')
  expect((await ui.find({ type: 'Button', key: 'weekly:to' }))?.props.label).toBe('끝 수요일')
  expect(await ui.find({ type: 'Button', key: 'weekly:reset' })).toBeUndefined()
  // 지난주 목요일(11/5)에 온 것부터 이번 주 수요일(11/11)에 온 것까지 들어간다
  expect(await ui.find({ type: 'Text', text: /^프로젝트 2개 · 작업 5건 \(신규 3 · 배정 1 · 멘션 1\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^KAP \(3\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^기가비스 \(2\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#71304 \[기가비스\] 번역 확인_1105/ })).toBeDefined()
  // 이번 주 목요일(11/12)과 금요일(11/13)에 온 것은 다음 차수다
  expect(await ui.find({ type: 'Text', text: /#71303/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^멘션$/ })).toBeDefined()

  await ui.press({ key: 'weekly:ask' })
  expect(filled).toEqual(['/matty-task-reader 주간 보고 2026-11-05 ~ 2026-11-11 (#71300, #71306, #71302, #71304, #71301)'])
  await ui.unmount()
})

test('목요일이 되면 새 차수로 넘어가고, 어제까지의 차수는 지난주로 넘겨 본다', async ($, on) => {
  // 2026-11-12는 목요일이다
  mock.clock(on, { now: local(12, 9, 0) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // 어제 끝난 차수는 이미 알렸다
  shared.set('weeklyAlertedPeriod', String(local(5, 0)))
  gmail(on, () => WEEK_MAILS)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'refresh' })
  await pane.unmount()

  const ui = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^이번 주 · 11\/12\(목\) ~ 11\/18\(수\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#71300/ })).toBeUndefined()
  await ui.press({ key: 'weekly:prev' })
  expect(await ui.find({ type: 'Text', text: /^지난주 · 11\/5\(목\) ~ 11\/11\(수\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#71300 \[KAP\] 신규 화면_1109/ })).toBeDefined()
  await ui.unmount()
})

test('수요일 알림 시각이 지나면 목~수 차수를 한 번 알리고 탭을 연다', async ($, on) => {
  const clock = mock.clock(on, { now: local(11, 14, 50) })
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
  gmail(on, () => WEEK_MAILS)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  // 수요일 15시 전에는 알리지 않는다
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([])

  await clock.advance(15 * 60_000)
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([
    '매티 주간 보고 · 11/5(목) ~ 11/11(수) 프로젝트 2개 · 작업 5건 (신규 3 · 배정 1 · 멘션 1)',
  ])
  expect(opened.filter(id => id === 'matty-weekly')).toHaveLength(1)
  // 알린 차수는 그 차수의 첫날(11/5 목요일)로 적는다
  expect(shared.get('weeklyAlertedPeriod')).toBe(String(local(5, 0)))
  await ui.unmount()
})

test('알림 시각에 꺼져 있었으면 사흘 안에 처음 확인할 때 지난 차수를 알리고, 그 뒤에는 알리지 않는다', async ($, on) => {
  // 목요일 아침. 수요일 15시에는 앱이 꺼져 있었다
  mock.clock(on, { now: local(12, 9, 0) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // 그 앞 차수(10/29 목 ~ 11/4 수)는 알렸다
  shared.set('weeklyAlertedPeriod', String(new Date(2026, 9, 29).getTime()))
  gmail(on, () => WEEK_MAILS)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([
    '매티 주간 보고 · 11/5(목) ~ 11/11(수) 프로젝트 2개 · 작업 5건 (신규 3 · 배정 1 · 멘션 1)',
  ])
  expect(shared.get('weeklyAlertedPeriod')).toBe(String(local(5, 0)))
  // 열린 주간 보고 탭은 알린 차수(지난주)를 보인다
  const weekly = await $.ui.mount({ ...WEEKLY, surface: 'desktop' })
  expect(await weekly.find({ type: 'Text', text: /^지난주 · 11\/5\(목\) ~ 11\/11\(수\)$/ })).toBeDefined()
  await weekly.unmount()
  await ui.unmount()
})

test('알림 시각에서 사흘이 넘게 지났으면 지난 차수를 알리지 않는다', async ($, on) => {
  // 일요일 오후. 수요일 15시에서 사흘이 넘었다
  mock.clock(on, { now: local(15, 16, 0) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  const before = String(new Date(2026, 9, 29).getTime())
  shared.set('weeklyAlertedPeriod', before)
  gmail(on, () => WEEK_MAILS)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([])
  expect(shared.get('weeklyAlertedPeriod')).toBe(before)
  await ui.unmount()
})

test('차수 알림 기록이 없는 채로 올라오면(업데이트 직후) 지난 차수는 알리지 않고 기록만 남긴다', async ($, on) => {
  // 금요일. 이번 차수(11/12~11/18)의 알림 시각은 아직이고, 지난 차수의 알림 시각은 이틀 전이다
  mock.clock(on, { now: local(13, 10, 0) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  // 예전 버전이 적어 둔 기록(그 주 월요일)은 쓰지 않는다
  shared.set('weeklyAlerted', String(local(9, 0)))
  gmail(on, () => WEEK_MAILS)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([])
  expect(shared.get('weeklyAlertedPeriod')).toBe(String(local(5, 0)))
  expect(shared.get('weeklyAlerted')).toBe(String(local(9, 0)))
  await ui.unmount()
})

test('차수 알림 기록이 없으면 알림 시각에서 사흘이 넘었어도 기록을 남겨, 다음 차수의 늦은 알림을 챙긴다', async ($, on) => {
  // 월요일. 지난 차수(11/5~11/11)의 알림 시각에서 사흘이 넘었다
  mock.clock(on, { now: local(16, 10, 0) })
  const shared = sharedStore(on)
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-surface' } }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  gmail(on, () => WEEK_MAILS)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(toasts.filter(text => text.startsWith('매티 주간 보고'))).toEqual([])
  expect(shared.get('weeklyAlertedPeriod')).toBe(String(local(5, 0)))
  await ui.unmount()
})
