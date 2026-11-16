import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpToolResult, Register, RenderSurface } from 'claude-code'

import type { FetchStatus, MailKind, MattyMail, WeeklyRange } from '../types'

const PANE = 'matty-inbox'
const TITLE = '매티 알림'
const COMMAND = 'matty-inbox'
const SENDER = 'matty@easymedia.net'
// Gmail 커넥터의 서버 이름은 연결 방식에 따라 다르다(claude.ai 커넥터는 id로 등록되기도 한다).
// 도구 목록에서 Gmail의 search_threads를 찾아 그 서버 이름을 먼저 쓰고, 아래 이름은 그다음에 시도한다.
const GMAIL_SERVERS = ['claude.ai Gmail', 'Gmail', 'gmail']
// Gmail 커넥터만 함께 갖는 도구. 서버 이름에 Gmail이 없어도 이 도구가 모두 있으면 Gmail 커넥터로 본다.
const GMAIL_TOOLS = ['search_threads', 'get_thread', 'list_labels', 'create_draft']
// 마지막으로 연결된 Gmail 서버 이름(다음 세션에서 먼저 시도한다)
const STORE_GMAIL = 'gmailServer'
const SEARCH_PAGE = 50
// 검색은 최신순이라 한 페이지가 모두 이미 읽은 메일이면 거기서 멈춘다. 처음에는 이만큼까지 넘긴다.
const SEARCH_PAGES = 10
// 한 번 확인할 때 본문을 새로 읽는 스레드 수. 나머지는 다음 확인 때 이어서 읽는다.
const THREADS_PER_FETCH = 60
const MAIL_KEEP = 400
const PROCESSED_KEEP = 5000
// 확인함·기타 댓글·완료됨 섹션을 펼쳤을 때 처음 보이는 작업 수
const FOLDED_SHOWN = 5
// 새 알림을 아직 보지 않았을 때 탭 제목과 입력창 위 점이 깜빡이는 간격
const BLINK_MS = 800
const DAY_MS = 86_400_000
// 분류 규칙이 바뀌면 올린다. 저장된 캐시의 버전이나 이름 설정이 다르면 캐시를 버리고 다시 읽는다.
const PARSER_VERSION = 3

// 세션이 바뀌어도 남겨 둘 값. 메일 요약은 다음 세션에서 본문을 다시 읽지 않도록 캐시로 쓴다.
const STORE_MAILS = 'mails'
// 본문을 읽어 처리한 메시지 id(화면 캐시에서 빠진 메일도 다시 읽지 않도록 따로 둔다)
const STORE_PROCESSED = 'processed'
const STORE_META = 'meta'
const STORE_CHECKED = 'checked'
const STORE_PANE = 'paneOpen'
// 주간 보고 탭에서 직접 바꾼 기간(요일). 없으면 설정의 기본 기간을 쓴다.
const STORE_WEEKLY_RANGE = 'weeklyRange'
// 주간 보고 알림을 띄운 주(그 주 월요일 0시). 세션이 여러 개여도 한 주에 한 번만 알린다.
const STORE_WEEKLY_ALERTED = 'weeklyAlerted'

const WEEKLY_PANE = 'matty-weekly'
const WEEKLY_TITLE = '매티 주간 보고'
const WEEKLY_COMMAND = 'matty-weekly'
// 지난주로 넘겨 볼 수 있는 한도. 그 전 메일은 가져오는 기간 밖이라 거의 비어 있다.
const WEEKLY_BACK = 4
// 월요일이 1, 일요일이 7
const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'] as const

const mails = atom({ plugin: 'matty-inbox', key: 'mails' } as const, [], { shape: 'mails-3' })
// 이 세션이 처음 메일을 가져온 시각. 그 뒤에 온 메일만 토스트로 알린다.
const baseline = atom({ plugin: 'matty-inbox', key: 'baseline' } as const, 0)
// 아직 매티 알림 탭에서 보지 않은 새 알림 건수. 0이 아니면 깜빡인다.
const alert = atom({ plugin: 'matty-inbox', key: 'alert' } as const, 0)
const blinkOn = atom({ plugin: 'matty-inbox', key: 'blinkOn' } as const, false)
const IDLE: FetchStatus = { state: 'idle' }
const status = atom({ plugin: 'matty-inbox', key: 'status' } as const, IDLE, {
  shape: 'status-1',
})
const checked = atom({ plugin: 'matty-inbox', key: 'checked' } as const, {}, {
  shape: 'checked-1',
})
const expanded = atom({ plugin: 'matty-inbox', key: 'expanded' } as const, [], {
  shape: 'expanded-1',
})
const isPaneOpen = atom({ plugin: 'matty-inbox', key: 'isPaneOpen' } as const, true)
// 주간 보고 탭에서 직접 바꾼 기간. from이 0이면 설정의 기본 기간을 쓴다.
const NO_RANGE: WeeklyRange = { from: 0, to: 0 }
const weeklyCustom = atom({ plugin: 'matty-inbox', key: 'weeklyCustom' } as const, NO_RANGE, {
  shape: 'range-1',
})
// 0이면 이번 주, -1이면 지난주
const weeklyOffset = atom({ plugin: 'matty-inbox', key: 'weeklyOffset' } as const, 0)

// 매티 TaskURL만 연다. 메일 본문에 있는 다른 주소는 열지 않는다.
const TASK_URL = /https?:\/\/easymedia\.matty\.works(?::\d+)?\/Task\/Go\/(\d+)/i
const GMAIL_URL = /^https:\/\/mail\.google\.com\//
// 매티 메일 제목 형식(2026-11 Gmail에서 확인):
//   등록 [작업등록] [[2026] 프로젝트] <작업명> 작업이 업데이트되었습니다.
//   완료 [작업완료] [[2026] 프로젝트] 홍길동님이 <작업명> 작업을 완료하였습니다.
//   댓글 [[2026] 프로젝트:<작업명>] <댓글 앞부분>
// 본문은 From: 이름 (메일), TaskURL : <주소> 다음에 작업명·요청 내용 또는 댓글이 온다.
const DONE_SUBJECT = /^\s*\[(작업완료|태스크종료|작업종료)\]/
const REGISTER_SUBJECT = /^\s*\[작업등록\]/
const REGISTER_TITLE = /^\s*\[작업등록\]\s*\[(\[\d{4}\][^\]]*)\]\s*(.+?)\s*작업이\s*\S+되었습니다\.?\s*$/
const DONE_TITLE = /^\s*\[(?:작업완료|태스크종료|작업종료)\]\s*\[(\[\d{4}\][^\]]*)\]\s*.*?님이\s+(.+?)\s*작업을\s*\S+하였습니다\.?\s*$/
const COMMENT_INNER = /^(\[\d{4}\][^:]*?)\s*:\s*(.+)$/
// 작업명 끝의 _MMDD는 매티에서 작업을 등록한 날짜다.
const TITLE_DATE = /_(\d{2})(\d{2})\s*$/

const KIND_LABEL: Record<MailKind, string> = {
  register: '등록',
  mention: '멘션',
  comment: '댓글',
  done: '완료',
  other: '메일',
}
const KIND_COLOR: Record<MailKind, string> = {
  register: 'suggestion',
  mention: 'warning',
  comment: 'subtle',
  done: 'success',
  other: 'subtle',
}
const UPDATE_LABEL = '작업자 지정·업데이트'

type Settings = {
  myName: string
  pollMs: number
  days: number
  // 주간 보고 기본 기간(요일 번호, 월 1 ~ 일 7)과 알림 시각(끝 요일의 몇 시)
  weekly: WeeklyRange
  weeklyHour: number
  // Gmail 커넥터의 서버 이름을 직접 정한 값. 비어 있으면 찾아서 쓴다.
  gmailServer: string
}

// new: 처음 등록된 작업, mine: 기존 작업에 지정되었거나 나를 멘션, comments: 그 밖의 댓글만 있는 작업
type Section = 'new' | 'mine' | 'comments'

type Task = {
  taskNo: string
  title: string
  project?: string
  // 최신순
  mails: MattyMail[]
  // 섹션을 정한 메일. 내 일과 관련된 메일(등록·멘션) 중 가장 최근 것, 없으면 가장 최근 메일
  lead: MattyMail
  leadLabel: string
  section: Section
  lastAt: number
  isDone: boolean
  isUnread: boolean
}

type ThreadRef = { id: string; messageIds: string[]; messageCount?: number }

class GmailError extends Error {}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text
}

function two(value: number): string {
  return String(value).padStart(2, '0')
}

function timeText(ms: number, now: number): string {
  if (ms <= 0) return '시간 모름'
  const at = new Date(ms)
  const today = new Date(now)
  const clock = `${two(at.getHours())}:${two(at.getMinutes())}`
  const isToday =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate()

  return isToday ? clock : `${at.getMonth() + 1}/${at.getDate()} ${clock}`
}

function readSettings(options: Readonly<Record<string, unknown>>): Settings {
  const name = typeof options.myName === 'string' ? options.myName.trim().replace(/^@/, '') : ''
  const minutes = Number(options.pollMinutes)
  const days = Number(options.days)
  const hour = Number(options.weeklyHour)

  return {
    myName: name === '' ? '김학규' : name,
    pollMs: Math.max(1, Number.isFinite(minutes) ? minutes : 3) * 60_000,
    days: Math.min(60, Math.max(1, Number.isFinite(days) ? days : 14)),
    weekly: fixRange({ from: dayNo(options.weeklyFrom, 1), to: dayNo(options.weeklyTo, 4) }),
    weeklyHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 15,
    gmailServer: typeof options.gmailServer === 'string' ? options.gmailServer.trim() : '',
  }
}

// '월', '월요일', 1 모두 받는다. 모르는 값이면 기본값을 쓴다.
function dayNo(value: unknown, fallback: number): number {
  const text = String(value ?? '').trim()
  const asNumber = Number(text)
  if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= 7) return asNumber
  const at = DAY_NAMES.findIndex(day => text.startsWith(day))

  return at === -1 ? fallback : at + 1
}

// 끝 요일이 시작 요일보다 앞서면 시작 요일과 같게 맞춘다.
function fixRange(range: WeeklyRange): WeeklyRange {
  const from = Math.min(7, Math.max(1, Math.trunc(range.from)))
  const to = Math.min(7, Math.max(from, Math.trunc(range.to)))

  return { from, to }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

// MCP 결과의 구조화 값이나 첫 번째 JSON 텍스트 블록을 읽는다.
function resultData(result: McpToolResult): unknown {
  const structured = (result as { structuredContent?: unknown }).structuredContent
  if (structured !== undefined) return structured
  for (const block of result.content) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    try {
      return JSON.parse(block.text)
    } catch {
      // 다음 블록을 본다
    }
  }

  return undefined
}

function resultText(result: McpToolResult): string {
  return result.content
    .map(block => (typeof block.text === 'string' ? block.text : ''))
    .join(' ')
    .trim()
}

function senderText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!isRecord(value)) return ''

  return `${str(value.name)} <${str(value.email) || str(value.address)}>`
}

function parseDate(value: unknown): number {
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value
  const text = str(value).trim()
  if (text === '') return 0
  if (/^\d+$/.test(text)) {
    const n = Number(text)

    return n < 1e12 ? n * 1000 : n
  }
  const ms = Date.parse(text)

  return Number.isNaN(ms) ? 0 : ms
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

// 화면은 제어 문자가 든 글을 통째로 거부하므로 메일에서 온 글은 모두 여기를 거친다.
// Gmail 미리보기 글에 남는 &#39; 같은 문자 참조도 풀어 둔다.
function plain(text: string): string {
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name.startsWith('#')) {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))

        return Number.isFinite(code) && code > 31 && code < 0x110000 ? String.fromCodePoint(code) : ' '
      }

      return ENTITIES[name.toLowerCase()] ?? whole
    })
    // \s가 줄 구분 문자(U+2028·U+2029)까지 공백 하나로 바꾼다.
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
    .trim()
}

function lines(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map(plain)
    .filter(line => line !== '')
}

function stripTags(subject: string): string {
  return subject.replace(/^\s*(\[[^\]]*\]\s*)+/, '').trim()
}

function findTaskNo(subject: string, body: string): { taskNo?: string; taskUrl?: string } {
  const url = TASK_URL.exec(body) ?? TASK_URL.exec(subject)
  if (url !== null) return { taskNo: url[1], taskUrl: url[0] }
  const loose = /Task\s*(?:No\.?|번호)?\s*[#:]?\s*(\d{5,})/i.exec(`${subject}\n${body}`)

  return loose === null ? {} : { taskNo: loose[1] }
}

// TaskURL 줄 다음부터가 작업명·요청 내용 또는 댓글이다.
function contentRows(rows: string[]): string[] {
  const at = rows.findIndex(line => TASK_URL.test(line))

  return at < 0 ? rows.filter(line => !/^From\s*:/i.test(line)) : rows.slice(at + 1)
}

// 작업명은 자르지 않은 채로 돌려준다. 끝의 _MMDD 날짜를 판단한 뒤에 화면용으로 줄인다.
type Parsed = { kind: MailKind; title: string; project?: string; excerpt: string }

// 댓글 제목 [[2026] 프로젝트:<작업명>] <댓글>에서 바깥 대괄호를 깊이로 찾아 작업명에 든 대괄호도 살린다.
function splitComment(subject: string): { project: string; title: string } | undefined {
  const text = subject.trimStart()
  if (!text.startsWith('[[')) return undefined
  let depth = 0
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (char === '[') depth += 1
    else if (char === ']') depth -= 1
    if (depth !== 0) continue
    const match = COMMENT_INNER.exec(text.slice(1, at))
    const project = match?.[1]?.trim() ?? ''
    const title = match?.[2]?.trim() ?? ''

    return project !== '' && title !== '' ? { project, title } : undefined
  }

  return undefined
}

function parseMail(subject: string, rows: string[], name: string): Parsed {
  const content = contentRows(rows)
  const first = content[0] ?? ''
  const fallbackTitle = stripTags(subject) || '(제목 없음)'
  const joined = (list: string[]) => clip(list.join(' '), 160)

  if (DONE_SUBJECT.test(subject)) {
    const match = DONE_TITLE.exec(subject)

    return {
      kind: 'done',
      title: match?.[2] ?? (first || fallbackTitle),
      ...(match?.[1] === undefined ? {} : { project: match[1] }),
      excerpt: joined(content.slice(1)),
    }
  }
  if (REGISTER_SUBJECT.test(subject)) {
    const match = REGISTER_TITLE.exec(subject)
    const title = match?.[2] ?? (first || fallbackTitle)
    // 본문 첫 줄이 작업명이면 그 다음부터가 요청 내용이다.
    const request = first !== '' && (first === title || first.startsWith('[')) ? content.slice(1) : content

    return {
      kind: 'register',
      title,
      ...(match?.[1] === undefined ? {} : { project: match[1] }),
      excerpt: joined(request),
    }
  }
  const comment = splitComment(subject)
  const isMention = content.some(line => line.includes(`@${name}`))
  if (comment !== undefined || content.length > 0) {
    return {
      kind: isMention ? 'mention' : 'comment',
      title: comment?.title ?? fallbackTitle,
      ...(comment === undefined ? {} : { project: comment.project }),
      excerpt: joined(content),
    }
  }

  return { kind: 'other', title: fallbackTitle, excerpt: '' }
}

// 작업명 끝 _MMDD가 메일 날짜보다 하루 이상 앞서면 예전에 등록된 작업이다.
function isOlderTitle(title: string, at: number): boolean {
  const match = TITLE_DATE.exec(title)
  if (match === null || at <= 0) return false
  const sent = new Date(at)
  const month = Number(match[1]) - 1
  const day = Number(match[2])
  if (month < 0 || month > 11 || day < 1 || day > 31) return false
  let registered = new Date(sent.getFullYear(), month, day).getTime()
  // 12월에 등록하고 1월에 메일이 온 경우처럼 연도가 바뀐 것
  if (registered > at + DAY_MS) registered = new Date(sent.getFullYear() - 1, month, day).getTime()
  const sentDay = new Date(sent.getFullYear(), sent.getMonth(), sent.getDate()).getTime()

  return sentDay - registered >= DAY_MS
}

function findAuthor(rows: string[], sender: string): string {
  for (const line of rows) {
    const from = /^(?:From|작성자|등록자)\s*[:：]\s*([^(<\n]+)/i.exec(line)
    const who = from?.[1]?.trim() ?? ''
    if (who !== '') return clip(who, 20)
  }
  const display = sender.replace(/<[^>]*>/, '').replace(/"/g, '').trim()

  return display === '' ? '매티' : clip(display, 20)
}

function toMail(message: unknown, threadId: string, name: string): MattyMail | undefined {
  if (!isRecord(message)) return undefined
  const id = str(message.id)
  if (id === '') return undefined
  const sender = plain(senderText(message.sender ?? message.from))
  if (!sender.toLowerCase().includes(SENDER) && !sender.includes('매티')) return undefined
  const subject = plain(str(message.subject))
  const body = str(message.plaintextBody) || str(message.body) || str(message.snippet)
  const { taskNo, taskUrl } = findTaskNo(subject, body)
  if (taskNo === undefined) return undefined
  const rows = lines(body)
  const parsed = parseMail(subject, rows, name)
  const viewUrl = str(message.viewUrl)
  const at = parseDate(message.date ?? message.internalDate)

  return {
    id,
    threadId,
    taskNo,
    kind: parsed.kind,
    subject: clip(subject, 120),
    title: clip(parsed.title, 120),
    hasOldDate: isOlderTitle(parsed.title, at),
    ...(parsed.project === undefined ? {} : { project: clip(parsed.project, 60) }),
    author: findAuthor(rows, sender),
    at,
    excerpt: parsed.excerpt || clip(plain(str(message.snippet)), 160),
    ...(taskUrl === undefined ? {} : { taskUrl }),
    ...(GMAIL_URL.test(viewUrl) ? { mailUrl: viewUrl } : {}),
  }
}

function toThreads(data: unknown): ThreadRef[] {
  if (!isRecord(data) || !Array.isArray(data.threads)) return []

  return data.threads.flatMap(thread => {
    if (!isRecord(thread) || str(thread.id) === '') return []
    const messages = Array.isArray(thread.messages) ? thread.messages : []
    const count = Number(thread.messageCount)

    return [
      {
        id: str(thread.id),
        messageIds: messages.flatMap(m => (isRecord(m) && str(m.id) !== '' ? [str(m.id)] : [])),
        ...(Number.isFinite(count) && count > 0 ? { messageCount: count } : {}),
      },
    ]
  })
}

function threadMessages(data: unknown): unknown[] {
  if (!isRecord(data)) return []
  if (Array.isArray(data.messages)) return data.messages
  if (isRecord(data.thread) && Array.isArray(data.thread.messages)) return data.thread.messages

  return []
}

const RELEVANT = new Set<MailKind>(['register', 'mention'])

function buildTasks(list: MattyMail[], seen: Record<string, number>): Task[] {
  const groups = new Map<string, MattyMail[]>()
  for (const mail of list) {
    const group = groups.get(mail.taskNo) ?? []
    group.push(mail)
    groups.set(mail.taskNo, group)
  }
  const tasks: Task[] = []
  for (const [taskNo, group] of groups) {
    const sorted = [...group].sort((a, b) => b.at - a.at)
    const latest = sorted[0]
    if (latest === undefined) continue
    const mine = sorted.find(mail => RELEVANT.has(mail.kind))
    const lead = mine ?? latest
    // 등록 메일은 처음 등록할 때와 기존 작업에 작업자를 추가·수정할 때 모두 온다.
    // 같은 작업의 이전 메일이 있거나 작업명 날짜가 지난 날이면 기존 작업에 지정된 것으로 본다.
    const isUpdate =
      lead.kind === 'register' &&
      (sorted.some(mail => mail.at < lead.at) || lead.hasOldDate)
    const section: Section = mine === undefined ? 'comments' : lead.kind === 'register' && !isUpdate ? 'new' : 'mine'
    const named = sorted.find(mail => mail.kind === 'register') ?? sorted.find(mail => mail.kind !== 'other') ?? lead
    const project = sorted.find(mail => mail.project !== undefined)?.project
    tasks.push({
      taskNo,
      title: named.title,
      ...(project === undefined ? {} : { project }),
      mails: sorted,
      lead,
      leadLabel: isUpdate ? UPDATE_LABEL : KIND_LABEL[lead.kind],
      section,
      lastAt: lead.at,
      isDone: latest.kind === 'done',
      isUnread: lead.at > (seen[taskNo] ?? 0),
    })
  }

  return tasks.sort((a, b) => b.lastAt - a.lastAt)
}

async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch {
    // 화면 표시만 빠진다
  }
}

let gmailServer: string | undefined

async function callGmail(
  $: EngineInterface,
  tool: 'search_threads' | 'get_thread',
  args: Record<string, unknown>,
  wanted: string,
): Promise<unknown> {
  const order = gmailServer === undefined ? await gmailServers($, wanted) : [gmailServer]
  let failure: unknown
  // 서버가 답은 했지만 오류였던 첫 응답(인증 만료 등)
  let refused: string | undefined
  for (const server of order) {
    let result: McpToolResult
    try {
      result = await $.mcp.call(server, tool, args)
    } catch (error) {
      failure = error
      continue
    }
    // 오류를 돌려준 서버는 기억하지 않고 다음 후보를 본다.
    if (result.isError) {
      refused ??= clip(plain(resultText(result)) || 'Gmail 호출이 실패했습니다.', 160)
      continue
    }
    if (gmailServer !== server) {
      gmailServer = server
      // 다음 세션에서 먼저 시도하도록 정상 응답한 서버 이름을 기억한다. 저장에 실패해도 조회는 계속한다.
      await $.store.set(STORE_GMAIL, server).catch(() => undefined)
    }

    return resultData(result)
  }
  // 쓰던 서버가 실패했으면 다음 조회 때 후보를 다시 찾는다.
  gmailServer = undefined
  if (refused !== undefined) throw new GmailError(refused)
  const reason = plain(failure instanceof Error ? failure.message : String(failure ?? ''))
  throw new GmailError(
    clip(
      `Gmail 커넥터에 연결하지 못했습니다(시도: ${order.join(', ')}). 커넥터가 켜져 있는데도 이러면 옵션 gmailServer에 서버 이름을 넣어 주세요. ${reason}`.trim(),
      300,
    ),
  )
}

// 도구의 전체 이름(mcp__<서버>__<도구>)을 서버 표기와 도구 이름으로 나눈다.
function splitToolName(name: string): { server: string; tool: string } | undefined {
  const cut = name.lastIndexOf('__')
  if (!name.startsWith('mcp__') || cut <= 'mcp__'.length) return undefined

  return { server: name.slice('mcp__'.length, cut), tool: name.slice(cut + 2) }
}

// Gmail 서버로 시도할 이름을 순서대로 준다: 옵션으로 정한 이름, 그다음 후보들
// (이름·설명에 Gmail이 든 서버, Gmail 커넥터의 도구 구성을 가진 서버, 기본 이름).
// 후보 가운데 지난번에 연결된 서버가 있으면 그것부터 시도한다.
// 앱에 따라 커넥터가 id로 등록되어 이름에 Gmail이 없을 수 있어 도구 구성도 본다.
// $.mcp.call은 도구 이름에 쓰인 서버 표기도 받는다.
async function gmailServers($: EngineInterface, wanted: string): Promise<string[]> {
  const named: string[] = []
  const toolsOf = new Map<string, Set<string>>()
  const note = (name: string) => {
    const split = splitToolName(name)
    if (split === undefined) return undefined
    const tools = toolsOf.get(split.server) ?? new Set<string>()
    toolsOf.set(split.server, tools.add(split.tool))

    return split
  }
  try {
    for (const tool of await $.tool.list()) {
      const split = note(tool.name)
      if (split?.tool === 'search_threads' && /gmail/i.test(`${split.server} ${tool.description}`)) {
        named.push(split.server)
      }
    }
  } catch {
    // 목록을 못 읽으면 다음 방법으로 찾는다
  }
  // 지연 로드(ToolSearch) 도구는 위 목록에 없을 수 있어, 컨텍스트 분석에 실린 MCP 도구도 본다.
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    const breakdown = (usage.context as { breakdown?: { mcpTools?: readonly unknown[] } }).breakdown
    for (const tool of breakdown?.mcpTools ?? []) {
      if (!isRecord(tool)) continue
      const name = str(tool.name)
      const server = str(tool.serverName)
      note(name)
      if (server !== '' && /__search_threads$/.test(name) && /gmail/i.test(`${server} ${name}`)) named.push(server)
    }
  } catch {
    // 아래 이름만 시도한다
  }
  // 메일 검색어를 다른 서비스로 보내지 않도록, Gmail 커넥터만 함께 갖는 도구가 모두 있는 서버만 고른다.
  const shaped = [...toolsOf].filter(([, tools]) => GMAIL_TOOLS.every(tool => tools.has(tool))).map(([server]) => server)
  const candidates = [...named, ...shaped, ...GMAIL_SERVERS]
  // 지난번에 연결된 서버는 지금도 Gmail 후보일 때만 맨 앞에 둔다. 기억만으로는 호출하지 않는다.
  const saved = await $.store.get(STORE_GMAIL).catch(() => undefined)
  const remembered = typeof saved === 'string' && candidates.includes(saved) ? saved : ''

  return [...new Set([wanted, remembered, ...candidates])].filter(server => server !== '')
}

async function storeList(
  $: EngineInterface,
  key: string,
): Promise<unknown[] | undefined> {
  const saved = await $.store.get(key)

  return Array.isArray(saved) ? saved : undefined
}

function isMail(value: unknown): value is MattyMail {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.taskNo === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.at === 'number' &&
    typeof value.hasOldDate === 'boolean'
  )
}

let isFetching = false
let processed: string[] = []
// 지난 조회에서 다 읽지 못한 메일이 남았는지. 모듈이 다시 로드되면 처음처럼 끝까지 검색한다.
let hasBacklog = true

// 알림은 세션마다 따로 띄운다. 이 세션이 처음 메일을 가져온 뒤에 도착한 내 메일만 알린다.
// 처음 가져올 때 쌓여 있던 메일(한 번에 다 못 읽어 다음 확인 때 읽는 것 포함)은 도착 시각이 그 전이라 알리지 않는다.
async function notifyNew($: EngineInterface, fresh: MattyMail[], since: number): Promise<void> {
  const unseen = fresh
    .filter(mail => RELEVANT.has(mail.kind) && mail.at > since)
    .sort((a, b) => b.at - a.at)
  const first = unseen[0]
  if (first === undefined) return
  const head = `${KIND_LABEL[first.kind]} #${first.taskNo} ${first.title}`
  const text = unseen.length === 1 ? `매티 ${head}` : `매티 알림 ${unseen.length}건 · ${head} 외`
  $.ui.toast(clip(text, 200))
  await quietly(() => $.ui.notify(clip(first.excerpt || head, 200), { title: `매티 ${KIND_LABEL[first.kind]}` }))
  await startAlert($, unseen.length)
}

// 확인하지 않은(처리할) 작업 수. 탭 제목에 붙인다.
function unreadCount(list: MattyMail[], seen: Record<string, number>): number {
  return buildTasks(list, seen).filter(task => task.isUnread && !task.isDone && task.section !== 'comments').length
}

async function paneTitle($: EngineInterface): Promise<string> {
  const count = await read($, alert)
  if (count > 0) return `${(await read($, blinkOn)) ? '●' : '○'} 매티 새 알림 ${count}`
  const left = unreadCount(await read($, mails), await read($, checked))

  return left > 0 ? `${TITLE} (${left})` : TITLE
}

async function ownPane($: EngineInterface) {
  return (await $.ui.panes()).find(pane => pane.id === PANE)
}

// 열린 패널의 탭 제목만 바꾼다. 열린 id를 다시 열면 제목만 바뀌고 앞으로 나오지 않는다.
// 닫아 둔 패널은 다시 열지 않는다.
async function retitle($: EngineInterface): Promise<void> {
  const pane = await ownPane($)
  if (pane === undefined) return
  const title = await paneTitle($)
  if (pane.title !== title) await $.ui.open({ id: PANE, title })
}

let blinkTimer: { cancel: () => void } | undefined

function ensureBlinking($: EngineInterface): void {
  if (blinkTimer !== undefined) return
  blinkTimer = $.clock.every(BLINK_MS, () => void quietly(() => blinkTick($)))
}

async function startAlert($: EngineInterface, count: number): Promise<void> {
  await update($, alert, n => n + count)
  ensureBlinking($)
  await quietly(() => blinkTick($))
}

// 매티 알림 탭을 보고 있거나 처리할 작업이 없어지면 멈추고, 아니면 점을 바꿔 깜빡인다.
async function blinkTick($: EngineInterface): Promise<void> {
  if ((await read($, alert)) === 0) return stopAlert($)
  const pane = await ownPane($)
  const left = unreadCount(await read($, mails), await read($, checked))
  if (pane?.isShown === true || left === 0) return stopAlert($)
  await update($, blinkOn, isOn => !isOn)
  await retitle($)
}

async function stopAlert($: EngineInterface): Promise<void> {
  blinkTimer?.cancel()
  blinkTimer = undefined
  await update($, alert, () => 0)
  await update($, blinkOn, () => false)
  await retitle($)
}

async function fetchMails($: EngineInterface, settings: Settings): Promise<void> {
  if (isFetching) return
  isFetching = true
  const previous = await read($, status)
  await update($, status, (): FetchStatus => ({
    state: 'loading',
    ...('at' in previous && previous.at !== undefined ? { at: previous.at } : {}),
  }))
  try {
    const startedAt = await $.clock.now()
    const query = `from:${SENDER} newer_than:${settings.days}d`
    const current = await read($, mails)
    const known = new Set([...current.map(mail => mail.id), ...processed])
    const isKnown = (thread: ThreadRef) =>
      thread.messageIds.length === 0
        ? known.has(`thread:${thread.id}`)
        : thread.messageIds.every(id => known.has(id))
    // 매티 메일은 한 통이 스레드 하나다. 검색은 최신순이라 한 페이지가 모두 읽은 메일이면 그 뒤도 읽은 것이다.
    // 다만 지난번에 다 읽지 못한 메일이 남아 있으면(hasBacklog) 그 페이지까지 가야 하므로 중간에 멈추지 않는다.
    const threads: ThreadRef[] = []
    let pageToken = ''
    let isCaughtUp = false
    for (let page = 0; page < SEARCH_PAGES; page += 1) {
      const data = await callGmail(
        $,
        'search_threads',
        {
          query,
          pageSize: SEARCH_PAGE,
          view: 'THREAD_VIEW_METADATA_ONLY',
          ...(pageToken === '' ? {} : { pageToken }),
        },
        settings.gmailServer,
      )
      const found = toThreads(data)
      threads.push(...found)
      pageToken = isRecord(data) ? str(data.nextPageToken) : ''
      if (pageToken === '') break
      if (!hasBacklog && found.every(isKnown)) {
        isCaughtUp = true
        break
      }
    }
    // 처음 보는 메시지가 있는 스레드만 본문을 읽는다. 메시지 id가 없는 스레드는 한 번만 읽는다.
    const unread = threads.filter(thread => !isKnown(thread))
    const todo = unread.slice(0, THREADS_PER_FETCH)
    const fresh: MattyMail[] = []
    // 본문을 읽은 스레드의 id만 처리 완료로 남긴다. 중간에 실패하면 거기까지 읽은 것만 저장하고 나머지는 다음에 다시 읽는다.
    const done: string[] = []
    let failure: unknown
    for (const thread of todo) {
      let data: unknown
      try {
        data = await callGmail(
          $,
          'get_thread',
          { threadId: thread.id, messageFormat: 'PLAIN_TEXT' },
          settings.gmailServer,
        )
      } catch (error) {
        failure = error
        break
      }
      if (thread.messageIds.length === 0) done.push(`thread:${thread.id}`)
      for (const message of threadMessages(data)) {
        const id = isRecord(message) ? str(message.id) : ''
        if (id === '' || known.has(id)) continue
        known.add(id)
        done.push(id)
        const mail = toMail(message, thread.id, settings.myName)
        if (mail !== undefined) fresh.push(mail)
      }
    }
    // 페이지 한도에 걸려 끝까지 못 본 경우도 남은 것으로 본다.
    hasBacklog = failure !== undefined || unread.length > todo.length || (pageToken !== '' && !isCaughtUp)
    processed = [...processed, ...done].slice(-PROCESSED_KEEP)
    const now = await $.clock.now()
    const since = now - settings.days * DAY_MS
    const merged = [...fresh, ...current]
      .filter((mail, at, all) => all.findIndex(other => other.id === mail.id) === at)
      .filter(mail => mail.at === 0 || mail.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAIL_KEEP)
    await update($, mails, () => merged)
    await $.store.set(STORE_MAILS, merged)
    await $.store.set(STORE_PROCESSED, processed)
    // 다른 세션에서 확인 처리한 것을 따라간다.
    await quietly(() => syncChecked($, now))
    // 이 세션의 첫 조회는 시작 시각을 기준으로 삼고, 조회 중에 도착한 메일은 바로 알린다.
    let notifyAfter = await read($, baseline)
    if (notifyAfter === 0) {
      notifyAfter = startedAt
      await update($, baseline, () => startedAt)
    }
    await notifyNew($, fresh, notifyAfter)
    await quietly(() => retitle($))
    if (failure !== undefined) throw failure
    await update($, status, (): FetchStatus => ({ state: 'ok', at: now }))
  } catch (error) {
    const message = error instanceof GmailError ? error.message : '메일을 가져오지 못했습니다.'
    await update($, status, (): FetchStatus => ({ state: 'error', at: Date.now(), message }))
  } finally {
    isFetching = false
  }
}

// 확인 상태는 여러 세션이 함께 쓴다. 작업마다 저장 키(checked:<번호>)를 따로 두어
// 두 세션이 동시에 다른 작업을 확인해도 서로의 기록을 덮어쓰지 않는다.
const CHECKED_PREFIX = 'checked:'
// 이보다 오래된 확인 기록은 지운다(가져오는 기간 최대 60일).
const CHECKED_KEEP_MS = 90 * DAY_MS

async function storedChecked($: EngineInterface, now?: number): Promise<Record<string, number>> {
  // 예전 버전이 한 키에 통째로 저장한 확인 기록을 작업별 키로 옮긴다.
  const legacy = await $.store.get(STORE_CHECKED)
  if (isRecord(legacy)) {
    for (const [taskNo, at] of Object.entries(legacy)) {
      if (typeof at === 'number') await $.store.set(`${CHECKED_PREFIX}${taskNo}`, at)
    }
    await $.store.delete(STORE_CHECKED)
  }
  const clean: Record<string, number> = {}
  for (const key of await $.store.keys()) {
    if (!key.startsWith(CHECKED_PREFIX)) continue
    const at = await $.store.get(key)
    if (typeof at !== 'number') continue
    if (now !== undefined && at < now - CHECKED_KEEP_MS) await $.store.delete(key)
    else clean[key.slice(CHECKED_PREFIX.length)] = at
  }

  return clean
}

async function syncChecked($: EngineInterface, now?: number): Promise<void> {
  const saved = await storedChecked($, now)
  await update($, checked, () => saved)
}

async function changeChecked($: EngineInterface, changes: Record<string, number | null>): Promise<void> {
  for (const [taskNo, at] of Object.entries(changes)) {
    if (at === null) await $.store.delete(`${CHECKED_PREFIX}${taskNo}`)
    else await $.store.set(`${CHECKED_PREFIX}${taskNo}`, at)
  }
  await syncChecked($)
  await quietly(() => retitle($))
}

// 이름 설정이나 분류 규칙이 바뀌면 저장된 분류가 맞지 않으므로 캐시를 버리고 본문을 다시 읽는다.
async function loadSaved($: EngineInterface, settings: Settings): Promise<void> {
  const meta = await $.store.get(STORE_META)
  const isSame = isRecord(meta) && meta.name === settings.myName && meta.parser === PARSER_VERSION
  if (!isSame) {
    await $.store.set(STORE_MAILS, [])
    await $.store.set(STORE_PROCESSED, [])
    await $.store.set(STORE_META, { name: settings.myName, parser: PARSER_VERSION })
    await update($, mails, () => [])
    processed = []
  } else {
    const savedMails = (await storeList($, STORE_MAILS))?.filter(isMail)
    if (savedMails !== undefined && (await read($, mails)).length === 0) {
      await update($, mails, () => savedMails)
    }
    processed = ((await storeList($, STORE_PROCESSED)) ?? []).filter((id): id is string => typeof id === 'string')
  }
  await syncChecked($)
}

async function isPaneShown($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE && pane.isPlaced)
}

async function openPane($: EngineInterface): Promise<void> {
  await update($, isPaneOpen, () => true)
  await $.store.set(STORE_PANE, true)
  await $.ui.open({ id: PANE, title: await paneTitle($) })
}

async function togglePane($: EngineInterface): Promise<void> {
  if (!(await isPaneShown($))) return openPane($)
  await update($, isPaneOpen, () => false)
  await $.store.set(STORE_PANE, false)
  await $.ui.close({ id: PANE })
}

async function setChecked($: EngineInterface, task: Task, isChecked: boolean): Promise<void> {
  await changeChecked($, { [task.taskNo]: isChecked ? task.lastAt : null })
}

async function checkAll($: EngineInterface, tasks: Task[]): Promise<void> {
  await changeChecked($, Object.fromEntries(tasks.map(task => [task.taskNo, task.lastAt])))
}

async function toggleExpanded($: EngineInterface, key: string): Promise<void> {
  await update($, expanded, list => (list.includes(key) ? list.filter(one => one !== key) : [...list, key]))
}

// 주소를 OS에 넘겨 기본 브라우저로 연다. 셸을 거치지 않고 인자로만 넘긴다.
async function openUrl($: EngineInterface, url: string | undefined, allowed: RegExp): Promise<void> {
  if (url === undefined || !allowed.test(url)) {
    $.ui.toast('열 수 있는 주소가 없습니다.')
    return
  }
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  const openers = isWindows ? [['explorer.exe', url]] : [['xdg-open', url], ['open', url]]
  for (const argv of openers) {
    try {
      const { exitCode } = await $.process.run(argv)
      // explorer.exe는 주소를 넘긴 뒤에도 종료 코드 1을 돌려줄 수 있어 Windows에서는 보지 않는다.
      if (isWindows || exitCode === 0) return
    } catch {
      // 다음 방법으로 연다
    }
  }
  $.ui.toast('브라우저를 열지 못했습니다.')
}

async function askSummary($: EngineInterface, task: Task): Promise<void> {
  const text = `매티 Task #${task.taskNo} (${task.title}) 메일과 TaskURL 내용 요약해줘`
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (!filled.isFilled) $.ui.toast('지금은 입력창에 넣을 수 없습니다.')
}

function statusText(state: FetchStatus, now: number, settings: Settings): string {
  const range = `최근 ${settings.days}일`
  if (state.state === 'idle') return `${range} · 아직 확인 전`
  if (state.state === 'loading') return `${range} · 메일 확인 중…`
  if (state.state === 'error') return `${range} · ${timeText(state.at, now)} 확인 실패`

  return `${range} · ${timeText(state.at, now)} 확인`
}

// ── 주간 보고 ──────────────────────────────────────────────
// 기간 안에 나에게 온 새 작업 등록·작업자 지정·멘션을 프로젝트별로 모은다(주간회의용).

type WeeklyLabel = 'new' | 'assigned' | 'mention'

type WeeklyItem = {
  taskNo: string
  title: string
  label: WeeklyLabel
  // 기간 안에 받은 멘션 수
  mentions: number
  // 기간 안에 처음 받은 내 메일
  firstAt: number
  author: string
  // 완료 메일을 받았는지(지금까지)
  isDone: boolean
  taskUrl?: string
}

type WeeklyGroup = { project: string; items: WeeklyItem[] }

type Weekly = {
  start: number
  // 이 시각 전까지(끝 요일 다음 날 0시)
  end: number
  groups: WeeklyGroup[]
  total: number
  counts: Record<WeeklyLabel, number>
}

const WEEKLY_LABEL: Record<WeeklyLabel, string> = {
  new: '신규 등록',
  assigned: UPDATE_LABEL,
  mention: '멘션',
}
const WEEKLY_SHORT: Record<WeeklyLabel, string> = { new: '신규', assigned: '지정', mention: '멘션' }
const WEEKLY_COLOR: Record<WeeklyLabel, string> = { new: 'suggestion', assigned: 'warning', mention: 'warning' }
const NO_PROJECT = '프로젝트 미상'

function addDays(ms: number, days: number): number {
  const at = new Date(ms)
  at.setDate(at.getDate() + days)

  return at.getTime()
}

// 그 주 월요일 0시(로컬 시간)
function mondayOf(ms: number): number {
  const at = new Date(ms)
  at.setHours(0, 0, 0, 0)
  at.setDate(at.getDate() - ((at.getDay() + 6) % 7))

  return at.getTime()
}

function dayText(ms: number): string {
  const at = new Date(ms)

  return `${at.getMonth() + 1}/${at.getDate()}(${DAY_NAMES[(at.getDay() + 6) % 7]})`
}

function isoDay(ms: number): string {
  const at = new Date(ms)

  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

// 매티 프로젝트명 앞의 연도([2026])는 묶을 때 뗀다.
function projectName(project: string | undefined): string {
  const name = (project ?? '').replace(/^\s*\[\d{4}\]\s*/, '').trim()

  return name === '' ? NO_PROJECT : name
}

function weeklyBounds(now: number, range: WeeklyRange, offset: number): { start: number; end: number } {
  const monday = addDays(mondayOf(now), offset * 7)

  return { start: addDays(monday, range.from - 1), end: addDays(monday, range.to) }
}

function buildWeekly(list: MattyMail[], start: number, end: number): Weekly {
  const groups = new Map<string, MattyMail[]>()
  for (const mail of list) {
    const group = groups.get(mail.taskNo) ?? []
    group.push(mail)
    groups.set(mail.taskNo, group)
  }
  const byProject = new Map<string, WeeklyItem[]>()
  const counts: Record<WeeklyLabel, number> = { new: 0, assigned: 0, mention: 0 }
  for (const [taskNo, group] of groups) {
    const sorted = [...group].sort((a, b) => a.at - b.at)
    const inRange = sorted.filter(mail => RELEVANT.has(mail.kind) && mail.at >= start && mail.at < end)
    const first = inRange[0]
    if (first === undefined) continue
    const register = inRange.find(mail => mail.kind === 'register')
    // 목록의 분류와 같은 기준: 같은 작업의 이전 메일이 없고 작업명 날짜도 지나지 않았으면 신규 등록
    const isNew = register !== undefined && !register.hasOldDate && !sorted.some(mail => mail.at < register.at)
    const label: WeeklyLabel = isNew ? 'new' : register !== undefined ? 'assigned' : 'mention'
    const named = sorted.find(mail => mail.kind === 'register') ?? sorted.find(mail => mail.kind !== 'other') ?? first
    const project = projectName(sorted.find(mail => mail.project !== undefined)?.project)
    const taskUrl = sorted.find(mail => mail.taskUrl !== undefined)?.taskUrl
    counts[label] += 1
    const items = byProject.get(project) ?? []
    items.push({
      taskNo,
      title: named.title,
      label,
      mentions: inRange.filter(mail => mail.kind === 'mention').length,
      firstAt: first.at,
      author: first.author,
      isDone: sorted.some(mail => mail.kind === 'done'),
      ...(taskUrl === undefined ? {} : { taskUrl }),
    })
    byProject.set(project, items)
  }
  // 작업이 많은 프로젝트부터, 프로젝트 안에서는 받은 순서대로
  const ordered = [...byProject.entries()]
    .map(([project, items]): WeeklyGroup => ({ project, items: items.sort((a, b) => a.firstAt - b.firstAt) }))
    .sort((a, b) => b.items.length - a.items.length || a.project.localeCompare(b.project, 'ko'))

  return {
    start,
    end,
    groups: ordered,
    total: counts.new + counts.assigned + counts.mention,
    counts,
  }
}

function labelText(item: WeeklyItem): string {
  if (item.label === 'mention') return item.mentions > 1 ? `멘션 ${item.mentions}회` : '멘션'

  return item.mentions > 0 ? `${WEEKLY_LABEL[item.label]} · 멘션 ${item.mentions}회` : WEEKLY_LABEL[item.label]
}

function rangeText(weekly: Weekly): string {
  return `${dayText(weekly.start)} ~ ${dayText(weekly.end - 1)}`
}

function summaryText(weekly: Weekly): string {
  const { counts } = weekly

  return `프로젝트 ${weekly.groups.length}개 · 작업 ${weekly.total}건 (신규 ${counts.new} · 지정 ${counts.assigned} · 멘션 ${counts.mention})`
}

// 주간회의에 붙여 넣을 마크다운
function weeklyReport(weekly: Weekly, settings: Settings): string {
  const rows = [`## 매티 주간 작업 보고 · ${rangeText(weekly)}`, `${settings.myName} · ${summaryText(weekly)}`]
  if (weekly.total === 0) rows.push('', '이 기간에 나에게 온 새 작업·지정·멘션이 없습니다.')
  for (const group of weekly.groups) {
    rows.push('', `### ${group.project} (${group.items.length}건)`)
    for (const item of group.items) {
      const tags = [labelText(item).replace(UPDATE_LABEL, '지정'), ...(item.isDone ? ['완료'] : [])]
      rows.push(`- [${tags.join(' · ')}] #${item.taskNo} ${item.title} — ${dayText(item.firstAt)} ${item.author}`)
    }
  }
  rows.push('', '※ 매티 알림 메일 기준입니다. 현재 진행 상태는 매티에서 확인하세요.')

  return rows.join('\n')
}

async function weeklyRange($: EngineInterface, settings: Settings): Promise<WeeklyRange> {
  const custom = await read($, weeklyCustom)

  return custom.from > 0 ? custom : settings.weekly
}

async function saveRange($: EngineInterface, range: WeeklyRange | undefined): Promise<void> {
  if (range === undefined) {
    await update($, weeklyCustom, () => NO_RANGE)
    await $.store.delete(STORE_WEEKLY_RANGE)
    return
  }
  const fixed = fixRange(range)
  await update($, weeklyCustom, () => fixed)
  await $.store.set(STORE_WEEKLY_RANGE, fixed)
}

// 다른 세션이 바꾸거나 기본값으로 돌린 기간을 따라간다. 저장된 기간이 없으면 기본 기간으로 돌아간다.
async function loadRange($: EngineInterface): Promise<void> {
  const saved = await $.store.get(STORE_WEEKLY_RANGE)
  const isValid = isRecord(saved) && typeof saved.from === 'number' && typeof saved.to === 'number'
  const next = isValid ? fixRange({ from: Number(saved.from), to: Number(saved.to) }) : NO_RANGE
  const current = await read($, weeklyCustom)
  if (current.from !== next.from || current.to !== next.to) await update($, weeklyCustom, () => next)
}

// 시작 요일을 하루 뒤로(일요일 다음은 월요일). 끝 요일이 앞서게 되면 같이 민다.
async function shiftFrom($: EngineInterface, settings: Settings): Promise<void> {
  const range = await weeklyRange($, settings)
  const from = (range.from % 7) + 1
  await saveRange($, { from, to: Math.max(from, range.to) })
}

// 끝 요일을 하루 뒤로. 일요일 다음은 시작 요일로 돌아간다.
async function shiftTo($: EngineInterface, settings: Settings): Promise<void> {
  const range = await weeklyRange($, settings)
  await saveRange($, { from: range.from, to: range.to >= 7 ? range.from : range.to + 1 })
}

async function moveWeek($: EngineInterface, step: number): Promise<void> {
  await update($, weeklyOffset, offset => Math.min(0, Math.max(-WEEKLY_BACK, offset + step)))
}

async function copyReport($: EngineInterface, text: string, surface: RenderSurface): Promise<void> {
  const copied = await $.ui.copy({ text, surface })
  $.ui.toast(copied.isCopied ? '주간 보고를 복사했습니다.' : '복사하지 못했습니다.')
}

// 메일만으로는 현재 상태를 모르므로, TaskURL까지 읽어 정리하도록 스킬에 넘긴다.
async function askWeekly($: EngineInterface, weekly: Weekly): Promise<void> {
  const tasks = weekly.groups.flatMap(group => group.items.map(item => `#${item.taskNo}`))
  const text = `/matty-task-reader 주간 보고 ${isoDay(weekly.start)} ~ ${isoDay(weekly.end - 1)} (${tasks.join(', ')})`
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (!filled.isFilled) $.ui.toast('지금은 입력창에 넣을 수 없습니다.')
}

async function openWeekly($: EngineInterface, isFocus: boolean): Promise<void> {
  await $.ui.open({ id: WEEKLY_PANE, title: WEEKLY_TITLE, ...(isFocus ? { focus: true } : {}) })
}

async function toggleWeekly($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()
  if (panes.some(pane => pane.id === WEEKLY_PANE && pane.isPlaced)) {
    await $.ui.close({ id: WEEKLY_PANE })
    return false
  }
  await update($, weeklyOffset, () => 0)
  await openWeekly($, true)

  return true
}

// 끝 요일의 알림 시각이 지나면 그 주에 한 번 알리고 주간 보고 탭을 연다.
// 그 시각에 Claude Code가 꺼져 있었으면 그 주(일요일까지) 처음 메일을 확인할 때 알린다.
async function checkWeekly($: EngineInterface, settings: Settings): Promise<void> {
  if ((await read($, status)).state !== 'ok') return
  const now = await $.clock.now()
  const range = await weeklyRange($, settings)
  const monday = mondayOf(now)
  const due = addDays(monday, range.to - 1) + settings.weeklyHour * 3_600_000
  if (now < due) return
  const week = String(monday)
  if ((await $.store.get(STORE_WEEKLY_ALERTED)) === week) return
  await $.store.set(STORE_WEEKLY_ALERTED, week)
  const { start, end } = weeklyBounds(now, range, 0)
  const weekly = buildWeekly(await read($, mails), start, end)
  const text =
    weekly.total === 0
      ? `매티 주간 보고 · ${rangeText(weekly)} 나에게 온 작업이 없습니다.`
      : `매티 주간 보고 · ${rangeText(weekly)} ${summaryText(weekly)}`
  $.ui.toast(clip(text, 200))
  await quietly(() => $.ui.notify(clip(text, 200), { title: WEEKLY_TITLE }))
  if (weekly.total > 0) {
    await update($, weeklyOffset, () => 0)
    await quietly(() => openWeekly($, false))
  }
}

async function refreshAll($: EngineInterface, settings: Settings): Promise<void> {
  await fetchMails($, settings)
  // 기간은 세션들이 함께 쓰므로 알림 시각을 정하기 전에 저장된 값을 다시 읽는다.
  await quietly(() => loadRange($))
  await quietly(() => checkWeekly($, settings))
}

export const register: Register = (on, options) => {
  const settings = readSettings(options)

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: '매티 알림 패널을 열거나 닫기' })
    await $.command.register({
      name: WEEKLY_COMMAND,
      description: '매티 주간 보고(기간 안에 나에게 온 작업을 프로젝트별로) 열거나 닫기',
    })
    await quietly(() => loadSaved($, settings))
    await quietly(() => loadRange($))
    const wantsPane = (await $.store.get(STORE_PANE)) !== false
    await update($, isPaneOpen, () => wantsPane)
    if (wantsPane) void quietly(async () => $.ui.open({ id: PANE, title: await paneTitle($) }))
    // 다시 로드되기 전에 보지 않은 알림이 남아 있었으면 이어서 깜빡인다.
    if ((await read($, alert)) > 0) ensureBlinking($)
    void quietly(() => refreshAll($, settings))
    // 새 메일 알림과 주간 보고 알림을 띄우려면 패널이 닫혀 있어도 주기적으로 확인해야 한다.
    $.clock.every(settings.pollMs, () => void quietly(() => refreshAll($, settings)))

    return next(e)
  })

  on('command.run', { command: WEEKLY_COMMAND }, async $ => {
    const isOpen = await toggleWeekly($)

    return { text: isOpen ? '매티 주간 보고를 열었습니다.' : '매티 주간 보고를 닫았습니다.' }
  })

  on('command.run', { command: COMMAND }, async $ => {
    await togglePane($)
    const isOpen = await read($, isPaneOpen)

    return { text: isOpen ? '매티 알림 패널을 열었습니다.' : '매티 알림 패널을 닫았습니다.' }
  })

  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    if (await read($, isPaneOpen)) await quietly(async () => $.ui.open({ id: PANE, title: await paneTitle($) }))
    $.ui.invalidate('ui.render')

    return attached
  })

  on('ui.close', async ($, e, next) => {
    const closed = await next(e)
    if (e.id === PANE) {
      await quietly(async () => {
        await update($, isPaneOpen, () => false)
        await $.store.set(STORE_PANE, false)
      })
    }

    return closed
  })

  // 확인하지 않은 알림이 있을 때만 입력창 위에 한 줄을 보이고, 다른 mod의 띠는 한 줄 띄워 그 아래에 둔다.
  // 버튼은 오른쪽 끝에 붙여 아래 띠의 버튼과 세로로 맞춘다.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const tasks = buildTasks(await read($, mails), await read($, checked)).filter(
      task => task.isUnread && !task.isDone && task.section !== 'comments',
    )
    await read($, isPaneOpen)
    // 보지 않은 새 알림이 있으면 점이 깜빡인다(blinkOn이 바뀔 때마다 다시 그린다).
    const isAlerting = (await read($, alert)) > 0
    const isDimDot = isAlerting && !(await read($, blinkOn))
    if (tasks.length === 0) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const registers = tasks.filter(task => task.section === 'new').length
    const mine = tasks.length - registers
    const isOpen = await isPaneShown($)
    const below = await next(e)

    return (
      <Box flexDirection="column" gap={1}>
        <Box justifyContent="space-between" columnGap={1}>
          <Box flexShrink={1}>
            <Text color={isDimDot ? 'subtle' : 'warning'}>{isDimDot ? '○ ' : '● '}</Text>
            <Text wrap="truncate-end" bold={isAlerting}>
              매티 새 작업 {registers} · 지정·멘션 {mine}
            </Text>
          </Box>
          <Button
            key="matty-toggle"
            label={isOpen ? '매티 닫기' : '매티 열기'}
            onPress={() => togglePane($)}
          />
        </Box>
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, mails)
    const seen = await read($, checked)
    const state = await read($, status)
    const open = await read($, expanded)
    const now = Date.now()
    const tasks = buildTasks(list, seen)
    const live = tasks.filter(task => !task.isDone)
    const mineOrNew = live.filter(task => task.section !== 'comments')
    const registers = mineOrNew.filter(task => task.isUnread && task.section === 'new')
    const mine = mineOrNew.filter(task => task.isUnread && task.section === 'mine')
    const done = mineOrNew.filter(task => !task.isUnread)
    const comments = live.filter(task => task.section === 'comments')
    const closed = tasks.filter(task => task.isDone)
    const unread = [...registers, ...mine]

    const card = (task: Task, isDim: boolean) => {
      const isOpenCard = open.includes(`task:${task.taskNo}`)
      const lead = task.lead
      const isTracked = task.section !== 'comments'
      const isFresh = isTracked && task.isUnread && !task.isDone

      // 카드끼리 구분되도록 옅은 테두리를 두르고, 간격은 섹션 Box의 gap으로 띄운다.
      return (
        <Box
          key={`card:${task.taskNo}`}
          flexDirection="column"
          borderStyle="round"
          borderColor="subtle"
          borderDimColor
          paddingX={1}
        >
          <Box>
            <Text color={isFresh ? 'warning' : 'subtle'}>{isFresh ? '● ' : '○ '}</Text>
            <Text bold dimColor={isDim} wrap="wrap">
              #{task.taskNo} {task.title}
            </Text>
          </Box>
          <Text dimColor wrap="wrap">
            <Text color={task.leadLabel === UPDATE_LABEL ? 'warning' : KIND_COLOR[lead.kind]}>{task.leadLabel}</Text>{' '}
            {lead.author} · {timeText(lead.at, now)}
            {task.isDone ? ' · 완료됨' : ''}
            {task.project === undefined ? '' : ` · ${task.project}`}
          </Text>
          {lead.excerpt !== '' && (
            <Text dimColor={isDim} wrap="wrap">
              {lead.excerpt}
            </Text>
          )}
          {isOpenCard &&
            task.mails.map(mail => (
              <Box key={`mail:${mail.id}`} flexDirection="column" marginLeft={2} marginTop={1}>
                <Text dimColor wrap="wrap">
                  <Text color={KIND_COLOR[mail.kind]}>{KIND_LABEL[mail.kind]}</Text> {mail.author} ·{' '}
                  {timeText(mail.at, now)}
                </Text>
                <Text wrap="wrap">{mail.excerpt || mail.subject}</Text>
                {mail.mailUrl !== undefined && (
                  <Button
                    key={`gmail:${mail.id}`}
                    plain
                    dimColor
                    label="메일 열기"
                    onPress={() => openUrl($, mail.mailUrl, GMAIL_URL)}
                  />
                )}
              </Box>
            ))}
          <Box marginTop={1}>
            <Button
              key={`open:${task.taskNo}`}
              label="Task 열기"
              onPress={() => openUrl($, task.mails.find(mail => mail.taskUrl)?.taskUrl, TASK_URL)}
            />
            <Text> </Text>
            <Button key={`ask:${task.taskNo}`} label="요약 요청" onPress={() => askSummary($, task)} />
            <Text> </Text>
            {isTracked && !task.isDone && (
              <Button
                key={`check:${task.taskNo}`}
                label={task.isUnread ? '확인' : '다시 표시'}
                onPress={() => setChecked($, task, task.isUnread)}
              />
            )}
            {isTracked && !task.isDone && <Text> </Text>}
            <Button
              key={`more:${task.taskNo}`}
              plain
              dimColor
              label={isOpenCard ? '접기' : `메일 ${task.mails.length}통 보기`}
              onPress={() => toggleExpanded($, `task:${task.taskNo}`)}
            />
          </Box>
        </Box>
      )
    }

    const section = (title: string, items: Task[], empty: string) => (
      <Box key={`section:${title}`} flexDirection="column" marginTop={1} gap={1}>
        <Text bold>
          {title} ({items.length})
        </Text>
        {items.length === 0 && <Text dimColor>{empty}</Text>}
        {items.map(task => card(task, false))}
      </Box>
    )

    // 접힌 섹션은 펼쳐도 최근 FOLDED_SHOWN건만 보이고, 나머지는 더 보기로 펼친다.
    const folded = (key: string, title: string, items: Task[]) => {
      const isOpenSection = open.includes(key)
      const isAll = open.includes(`all:${key}`)
      const shown = isAll ? items : items.slice(0, FOLDED_SHOWN)
      const rest = items.length - FOLDED_SHOWN

      return (
        <Box key={key} flexDirection="column" marginTop={1} gap={1}>
          <Button
            key={`toggle:${key}`}
            plain
            label={`${isOpenSection ? '▾' : '▸'} ${title} (${items.length})`}
            onPress={() => toggleExpanded($, key)}
          />
          {isOpenSection && shown.map(task => card(task, true))}
          {isOpenSection && rest > 0 && (
            <Button
              key={`all:${key}`}
              plain
              dimColor
              label={isAll ? `최근 ${FOLDED_SHOWN}건만 보기` : `더 보기 (${rest}건)`}
              onPress={() => toggleExpanded($, `all:${key}`)}
            />
          )}
        </Box>
      )
    }

    // 이번 주 주간 보고 건수. 상단 둘째 줄에서 주간 보고 탭으로 넘어간다.
    const custom = await read($, weeklyCustom)
    const range = custom.from > 0 ? custom : settings.weekly
    const bounds = weeklyBounds(await $.clock.now(), range, 0)
    const thisWeek = buildWeekly(list, bounds.start, bounds.end)

    // 줄마다 한 가지 일만 둔다: 메일 확인 상태와 새로고침 / 주간 보고 / 확인할 작업과 모두 확인
    return (
      <Box flexDirection="column">
        <Box>
          <Text dimColor wrap="truncate-end">
            {statusText(state, now, settings)}{' '}
          </Text>
          <Button key="refresh" plain dimColor label="새로고침" onPress={() => refreshAll($, settings)} />
        </Box>
        {state.state === 'error' && (
          <Text color="error" wrap="wrap">
            {state.message}
          </Text>
        )}
        <Box>
          <Text dimColor wrap="truncate-end">
            주간 보고 {rangeText(thisWeek)} · 작업 {thisWeek.total}건{' '}
          </Text>
          <Button key="weekly" plain dimColor label="주간 보고 열기" onPress={() => openWeekly($, true)} />
        </Box>
        {unread.length > 0 && (
          <Box>
            <Text dimColor wrap="truncate-end">
              확인할 작업 {unread.length}건{' '}
            </Text>
            <Button key="check-all" plain dimColor label="모두 확인" onPress={() => checkAll($, unread)} />
          </Box>
        )}
        {section('새 작업 등록', registers, '새로 등록된 작업이 없습니다.')}
        {section('나를 지정·멘션', mine, '나를 지정하거나 멘션한 작업이 없습니다.')}
        {folded('section:checked', '확인함', done)}
        {folded('section:comments', '기타 댓글 (나를 멘션하지 않은 작업)', comments)}
        {folded('section:closed', '완료됨', closed)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: WEEKLY_PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const now = await $.clock.now()
    const offset = await read($, weeklyOffset)
    const custom = await read($, weeklyCustom)
    const range = custom.from > 0 ? custom : settings.weekly
    const state = await read($, status)
    const { start, end } = weeklyBounds(now, range, offset)
    const weekly = buildWeekly(await read($, mails), start, end)
    const which = offset === 0 ? '이번 주' : offset === -1 ? '지난주' : `${-offset}주 전`
    const isDefault = custom.from === 0 || (custom.from === settings.weekly.from && custom.to === settings.weekly.to)
    const defaultText = `${DAY_NAMES[settings.weekly.from - 1]}~${DAY_NAMES[settings.weekly.to - 1]}`
    // 가져오는 기간(최근 N일)보다 앞선 날이 기간에 들어가면 빠진 메일이 있을 수 있다.
    const isPartial = start < now - settings.days * DAY_MS

    const card = (item: WeeklyItem) => (
      <Box
        key={`weekly:${item.taskNo}`}
        flexDirection="column"
        borderStyle="round"
        borderColor="subtle"
        borderDimColor
        paddingX={1}
      >
        <Text bold wrap="wrap">
          #{item.taskNo} {item.title}
        </Text>
        <Text dimColor wrap="wrap">
          <Text color={WEEKLY_COLOR[item.label]}>{labelText(item)}</Text> {dayText(item.firstAt)} · {item.author}
          {item.isDone ? ' · ' : ''}
          {item.isDone && <Text color="success">완료</Text>}
        </Text>
        <Box marginTop={1}>
          <Button key={`wopen:${item.taskNo}`} label="Task 열기" onPress={() => openUrl($, item.taskUrl, TASK_URL)} />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column">
        <Text bold wrap="wrap">
          {which} · {rangeText(weekly)}
        </Text>
        {/* 조건부 버튼을 <>…</>로 묶으면 데스크톱에서 그 묶음이 아래로 처져 보여서, 요소마다 따로 조건을 건다. */}
        <Box>
          <Button key="weekly:prev" plain dimColor label="◀ 이전 주" onPress={() => moveWeek($, -1)} />
          {offset < 0 && <Text> </Text>}
          {offset < 0 && (
            <Button key="weekly:next" plain dimColor label="다음 주 ▶" onPress={() => moveWeek($, 1)} />
          )}
        </Box>
        <Box>
          <Text dimColor>기간 </Text>
          <Button
            key="weekly:from"
            plain
            dimColor
            label={`시작 ${DAY_NAMES[range.from - 1]}요일`}
            onPress={() => shiftFrom($, settings)}
          />
          <Text> </Text>
          <Button
            key="weekly:to"
            plain
            dimColor
            label={`끝 ${DAY_NAMES[range.to - 1]}요일`}
            onPress={() => shiftTo($, settings)}
          />
          {!isDefault && <Text> </Text>}
          {!isDefault && (
            <Button
              key="weekly:reset"
              plain
              dimColor
              label={`기본값(${defaultText})`}
              onPress={() => saveRange($, undefined)}
            />
          )}
        </Box>
        <Text dimColor wrap="wrap">
          {statusText(state, now, settings)} · 알림 {DAY_NAMES[range.to - 1]}요일 {settings.weeklyHour}시
        </Text>
        {isPartial && (
          <Text color="warning" wrap="wrap">
            가져오는 기간(최근 {settings.days}일)보다 앞선 날은 메일이 빠졌을 수 있습니다.
          </Text>
        )}
        <Box marginTop={1}>
          <Text wrap="wrap">{summaryText(weekly)}</Text>
        </Box>
        <Box>
          <Button
            key="weekly:copy"
            label="보고서 복사"
            onPress={press => copyReport($, weeklyReport(weekly, settings), press.surface)}
          />
          {weekly.total > 0 && <Text> </Text>}
          {weekly.total > 0 && (
            <Button key="weekly:ask" label="상세 보고서 요청" onPress={() => askWeekly($, weekly)} />
          )}
        </Box>
        {weekly.total === 0 && (
          <Box marginTop={1}>
            <Text dimColor>이 기간에 나에게 온 새 작업·지정·멘션이 없습니다.</Text>
          </Box>
        )}
        {weekly.groups.map(group => (
          <Box key={`project:${group.project}`} flexDirection="column" marginTop={1} gap={1}>
            <Text bold>
              {group.project} ({group.items.length})
            </Text>
            {group.items.map(card)}
          </Box>
        ))}
      </Box>
    )
  })
}
