import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpToolResult, Register, RenderSurface } from 'claude-code'

import type { FetchStatus, MailKind, MailRole, MattyMail, WeeklyRange } from '../types'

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
const PARSER_VERSION = 5

// 세션이 바뀌어도 남겨 둘 값. 메일 요약은 다음 세션에서 본문을 다시 읽지 않도록 캐시로 쓴다.
// 키에 분류 규칙 버전을 붙인다. 업데이트 뒤에도 켜져 있는 예전 버전 세션이 같은 키에 쓰면,
// 예전 규칙으로 버린 메일의 id가 처리한 것으로 남아 새 버전이 그 메일을 읽지 않게 된다.
const STORE_MAILS = `mails-${PARSER_VERSION}`
// 바로 앞 버전이 남긴 알림 요약. 4에서 5로는 읽는 메일 형식만 늘었고 알림의 모양과 분류는 같아서 이어받는다.
// 다음에 버전을 올릴 때는 이어받아도 되는지 다시 본다.
const STORE_MAILS_BEFORE = `mails-${PARSER_VERSION - 1}`
// 이어받은 알림 가운데 아직 이 버전으로 다시 읽지 못한 메일의 id
const STORE_CARRIED = `carried-${PARSER_VERSION}`
// 본문을 읽어 처리한 메시지 id(화면 캐시에서 빠진 메일도 다시 읽지 않도록 따로 둔다)
const STORE_PROCESSED = `processed-${PARSER_VERSION}`
const STORE_META = `meta-${PARSER_VERSION}`
const STORE_CHECKED = 'checked'
const STORE_PANE = 'paneOpen'
// 주간 보고 탭에서 직접 바꾼 기간(요일). 없으면 설정의 기본 기간을 쓴다.
const STORE_WEEKLY_RANGE = 'weeklyRange'
// 주간 보고 알림을 띄운 차수(그 차수 첫날 0시). 세션이 여러 개여도 한 차수에 한 번만 알린다.
// 예전 버전은 'weeklyAlerted'에 그 주 월요일을 적었다. 뜻이 달라 키를 따로 쓴다.
const STORE_WEEKLY_ALERTED = 'weeklyAlertedPeriod'
// 알림 시각에 Claude Code가 꺼져 있었으면 이만큼 지나기 전까지는 처음 메일을 확인할 때 알린다.
const WEEKLY_LATE_MS = 3 * 86_400_000

const WEEKLY_PANE = 'matty-weekly'
const WEEKLY_TITLE = '매티 주간 보고'
const WEEKLY_COMMAND = 'matty-weekly'
// 지난주로 넘겨 볼 수 있는 한도. 그 전 메일은 가져오는 기간 밖이라 거의 비어 있다.
const WEEKLY_BACK = 4
// 월요일이 1, 일요일이 7
const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'] as const

const mails = atom({ plugin: 'matty-inbox', key: 'mails' } as const, [], { shape: 'mails-5' })
// 이 세션이 처음 메일을 가져온 시각. 그 뒤에 온 메일만 토스트로 알린다.
const baseline = atom({ plugin: 'matty-inbox', key: 'baseline' } as const, 0)
// 아직 매티 알림 탭에서 보지 않은 새 알림 건수. 0이 아니면 깜빡인다.
const alert = atom({ plugin: 'matty-inbox', key: 'alert' } as const, 0)
const blinkOn = atom({ plugin: 'matty-inbox', key: 'blinkOn' } as const, false)
const IDLE: FetchStatus = { state: 'idle' }
const status = atom({ plugin: 'matty-inbox', key: 'status' } as const, IDLE, {
  shape: 'status-2',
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

// 매티 Task 주소만 연다. 메일 본문에 있는 다른 주소는 열지 않는다.
//   메일의 바로가기  https://tty.easymedia.me/project/<프로젝트ID>/kanban/task/<작업ID>[?comment=<댓글ID>]
//   My 칸반보드      https://tty.easymedia.me/project/my-kanban/<프로젝트ID>/task/<작업ID>
const TASK_URL =
  /https:\/\/tty\.easymedia\.me\/project\/(?:(\d+)\/kanban|my-kanban\/(\d+))\/task\/(\d+)(?:\?comment=\d+)?/i
// 주소 전체가 Task 주소인지 볼 때 쓴다(바로가기 줄의 주소, 브라우저로 넘기기 직전의 주소).
const TASK_LINK = new RegExp(`^${TASK_URL.source}$`, 'i')
const GMAIL_URL = /^https:\/\/mail\.google\.com\//
// 매티 알림 메일은 리뉴얼 뒤 며칠 사이에 형식이 세 번 바뀌었다(2026-12-01 ~ 12-04, Gmail과 매티 알림센터에서 확인).
//   1) 머리말 '홍길동님이 회원님을 참여자로 추가했습니다 / 담당자로 지정했습니다 / 언급했습니다',
//      다음 줄에 작업명 또는 '[작업명] 댓글', 그다음 '[바로가기](주소)'. 한 통에 여러 알림이 든다.
//   2) 머리말 '[참여] 홍길동 — 작업명', '[언급] 홍길동 — 댓글'(작업명은 다음 줄의 '[작업명] 댓글')
//   3) 머리말 '[언급] [[2026] 프로젝트:작업명] 댓글…', 날짜 줄, 댓글 줄, '댓글 보러 가기:' 다음 줄에 주소.
//      알림을 만든 사람은 발신자 표시 이름('[메티] 홍길동')에 있다.
// 그래서 문구 하나에 맞추지 않고, 덜 바뀌는 것으로 읽는다: Task 주소가 있는 줄에서 알림을 끊고,
// 분류는 머리말의 꼬리표·문구와 주소의 ?comment=로 정한다. 댓글은 …로 잘려서 @내이름이 없을 수 있다.
const HEADLINE = /^(.+?)님이\s*회원님을\s*(.+)$/
const PARTICIPANT_ACTION = /참여자로\s*추가/
const ASSIGNEE_ACTION = /담당자로\s*지정/
const MENTION_ACTION = /언급/
// 머리말 앞의 꼬리표: [언급], [참여], [담당] …
const HEAD_TAG = /^\[(언급|멘션|참여|참여자|담당|담당자|배정)\]\s*/
// '홍길동 — 내용'(2번 형식). 이름에는 대괄호나 @가 없다.
const NAME_DASH = /^([^[\]@—–\s][^[\]@—–]{0,19}?)\s+[—–]\s+(.+)$/
// 프로젝트 이름 앞의 연도: [2026], [2025~2026]
const PROJECT_YEAR = /^\[\d{4}(?:\s*[~-]\s*\d{4})?\]\s*/
// 발신자 표시 이름 앞의 [메티]
const SENDER_TAG = /^\[?[매메]티\]?\s*/
// 작업명 끝의 _MMDD는 매티에서 작업을 등록한 날짜다.
const TITLE_DATE = /_(\d{2})(\d{2})\s*$/
// 작업명 앞의 [고객사]. 앞에 🚨, ★급건★ 같은 표시가 붙기도 한다.
const TITLE_CLIENT = /^[^[\]]{0,12}\[([^\]]+)\]/

const KIND_LABEL: Record<MailKind, string> = {
  register: '배정',
  mention: '멘션',
  other: '알림',
}
const KIND_COLOR: Record<MailKind, string> = {
  register: 'suggestion',
  mention: 'warning',
  other: 'subtle',
}
const ROLE_LABEL: Record<MailRole, string> = { participant: '참여자 추가', assignee: '담당자 지정' }
const NEW_LABEL = '신규 등록'
const UPDATE_LABEL = '기존 작업 배정'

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

// new: 처음 등록된 작업, mine: 기존 작업에 배정되었거나 나를 멘션, others: 그 밖의 알림만 있는 작업
type Section = 'new' | 'mine' | 'others'

type Task = {
  taskNo: string
  title: string
  // 최신순. 알림 항목 하나가 한 건이다(메일 한 통에 여러 건이 들어 있을 수 있다).
  mails: MattyMail[]
  // 섹션을 정한 알림. 내 일과 관련된 알림(배정·멘션) 중 가장 최근 것, 없으면 가장 최근 알림
  lead: MattyMail
  leadLabel: string
  // 예전에 등록된 작업에 배정된 것
  isUpdate: boolean
  section: Section
  lastAt: number
  isUnread: boolean
}

type ThreadRef = { id: string; messageIds: string[]; messageCount?: number }

class GmailError extends Error {}
// 어느 서버에도 닿지 못한 경우. 세션이 막 시작되어 커넥터가 아직 연결 중일 때 난다.
// 서버가 오류를 돌려준 경우(로그인 만료 등)와 달리 잠시 뒤에 다시 하면 된다.
class GmailUnreachable extends GmailError {}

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
    // 기본 기간은 목요일부터 다음 주 수요일까지다(수요일에 주간 보고).
    weekly: fixRange({ from: dayNo(options.weeklyFrom, 4), to: dayNo(options.weeklyTo, 3) }),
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

// 요일 번호를 1~7로 맞춘다. 끝 요일이 시작 요일보다 앞이어도 된다(다음 주로 넘어가는 기간).
function fixRange(range: WeeklyRange): WeeklyRange {
  const day = (value: number) => Math.min(7, Math.max(1, Math.trunc(value)))

  return { from: day(range.from), to: day(range.to) }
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

// 알림 항목 하나: 머리말, 그 아래 줄들(작업명, 댓글 등), Task 주소
type Item = {
  headline: string
  more: string[]
  taskNo: string
  projectId: string
  taskUrl: string
  // 주소에 댓글 위치(?comment=)가 있다. 댓글로 가는 알림이다.
  hasComment: boolean
}

// 굵은 글씨로 된 목록 줄(* *머리말*)
const HEADLINE_ROW = /^[*•-]\s*\*.+\*$/
// 주소로 끝나는 줄: [바로가기](주소), '라벨: 주소', '바로가기 주소', 주소만 있는 줄. 꺾쇠(<주소>)도 받는다.
const LINK_ROW = /^(\[[^\]]*\]\(\s*|[^[\]:：]{1,20}[:：]\s*|[^[\]:：]{0,16}가기\s*)?<?(https?:\/\/[^\s)>]+)[)>]?$/
// 주소 앞줄에 따로 오는 라벨: '댓글 보러 가기:'
const LABEL_ROW = /^[^[\]:：]{1,20}[:：]$/
// 구분선(---)과 날짜 줄(2026.12.04 오전 11:56)은 알림의 글이 아니다.
const RULE_ROW = /^[-–—_=*\s]{3,}$/
const TIME_ROW = /^\d{4}[.\-/]\s?\d{1,2}[.\-/]\s?\d{1,2}\.?\s+(?:오전|오후)?\s*\d{1,2}:\d{2}$/

// 메일이 알림을 어떤 줄로 시작하는지는 첫 줄로 정한다: 굵은 목록 줄(1번 형식), 꼬리표([언급] …, 2·3번 형식).
// 댓글 안에도 굵은 목록 줄이 있을 수 있으므로, 그 메일이 쓰는 방식의 줄만 알림의 시작으로 본다.
type HeadStyle = 'bullet' | 'tag' | 'none'

function headStyle(rows: string[]): HeadStyle {
  const first = rows[0] ?? ''

  return HEADLINE_ROW.test(first) ? 'bullet' : HEAD_TAG.test(first) ? 'tag' : 'none'
}

function isHeadRow(row: string, style: HeadStyle): boolean {
  return style === 'bullet' ? HEADLINE_ROW.test(row) : style === 'tag' ? HEAD_TAG.test(row) : false
}

// 본문을 알림마다 끊는다. 알림은 머리말 줄에서 시작해 Task 주소가 있는 줄에서 끝난다.
// 댓글 글 안에 든 Task 주소는 알림의 끝이 아니므로, 주소로 끝나는 줄만 본다.
// Task 주소가 없는 알림(결재 등)과 로그인 인증 코드 메일은 Task 알림이 아니므로 버린다.
function splitItems(rows: string[]): Item[] {
  // 라벨 줄 다음에 주소를 두는 메일이면 라벨 없이 주소만 있는 줄은 댓글에 든 주소일 수 있어 끊지 않는다.
  const usesLabels = rows.some((row, at) => LABEL_ROW.test(row) && LINK_ROW.test(rows[at + 1] ?? ''))
  const links = rows.map((row, at) => {
    const link = LINK_ROW.exec(row)
    const isBare = link !== null && link[1] === undefined

    return isBare && usesLabels && !LABEL_ROW.test(rows[at - 1] ?? '') ? null : link
  })
  // 주소 줄 가운데 Task 주소인 것. 꼬리말의 수신 설정 주소 같은 다른 주소는 알림의 끝이 아니다.
  const tasks = links.map(link => (link === null ? null : TASK_LINK.exec(link[2] ?? '')))
  const style = headStyle(rows)
  // 머리말로 알림이 나뉘는 메일이면 한 알림 안의 Task 주소 줄 가운데 마지막 것만 바로가기다.
  // 그 앞의 것은 댓글에 든 참고 주소다('참고:' 다음 줄의 주소처럼 라벨이 붙어 있어도).
  const isLastTask = (at: number): boolean => {
    if (style === 'none') return true
    for (let n = at + 1; n < rows.length; n += 1) {
      if (isHeadRow(rows[n] ?? '', style)) return true
      if (tasks[n] !== null && tasks[n] !== undefined) return false
    }

    return true
  }
  const items: Item[] = []
  let pending: string[] = []
  rows.forEach((row, at) => {
    // 새 알림이 시작되면 앞 알림에서 남은 줄(Task 주소가 없던 알림의 줄)은 버린다.
    if (isHeadRow(row, style)) pending = []
    const url = tasks[at] ?? null
    if (url === null) {
      // 머리말을 모르는 메일에서는 다른 주소로 가는 알림이 끝난 것으로 보고 그 줄들을 버린다.
      if (style === 'none' && links[at] !== null) pending = []
      else pending.push(row)
      return
    }
    if (!isLastTask(at)) {
      pending.push(row)
      return
    }
    const block = pending.filter(line => !LABEL_ROW.test(line) && !RULE_ROW.test(line) && !TIME_ROW.test(line))
    pending = []
    const taskNo = url[3]
    if (taskNo === undefined) return
    const [first = '', ...more] = block
    items.push({
      // 목록 표시(*, -)와 굵은 글씨 표시(*…*)를 뗀다.
      headline: first.replace(/^[\s*•-]+/, '').replace(/[\s*]+$/, ''),
      more,
      taskNo,
      projectId: url[1] ?? url[2] ?? '',
      taskUrl: url[0],
      hasComment: url[0].includes('?comment='),
    })
  })

  return items
}

// 멘션 글 [<작업명>] <댓글>에서 바깥 대괄호를 깊이로 찾아 작업명에 든 대괄호도 살린다.
function splitMention(text: string): { title: string; comment: string } | undefined {
  if (!text.startsWith('[')) return undefined
  let depth = 0
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (char === '[') depth += 1
    else if (char === ']') depth -= 1
    if (depth !== 0) continue
    const title = text.slice(1, at).trim()

    return title === '' ? undefined : { title, comment: text.slice(at + 1).trim() }
  }

  return undefined
}

// '<프로젝트>:<작업명>'을 나눈다(3번 형식). 작업명에도 :이 들 수 있어(1:1문의),
// 앞쪽이 연도로 시작하거나 뒤쪽이 [고객사]로 시작할 때만 프로젝트 이름으로 본다.
function splitProject(text: string): { project?: string; title: string } {
  const at = text.indexOf(':')
  const before = at < 0 ? '' : text.slice(0, at).trim()
  const after = at < 0 ? '' : text.slice(at + 1).trim()
  if (before === '' || after === '') return { title: text }
  // 연도가 없는 프로젝트 이름(파주놀이구름 운영)은 대괄호가 없을 때만 인정한다.
  // '[KAP] 문의: [긴급] 수정'처럼 작업명 안의 :을 프로젝트로 자르지 않으려는 것이다.
  const isPlainName = !/[[\]]/.test(before) && after.startsWith('[')
  if (!PROJECT_YEAR.test(before) && !isPlainName) return { title: text }

  return { project: before, title: after }
}

// 머리말이 무슨 알림인지 읽는다. rest는 꼬리표를 뗀 나머지 글이다.
type Signal = { kind: MailKind; role?: MailRole; author: string; rest: string }

function readSignal(item: Item): Signal {
  const tag = HEAD_TAG.exec(item.headline)
  if (tag !== null) {
    const word = tag[1] ?? ''
    const rest = item.headline.slice(tag[0].length).trim()
    if (word === '언급' || word === '멘션') return { kind: 'mention', author: '', rest }

    return { kind: 'register', role: word.startsWith('담당') ? 'assignee' : 'participant', author: '', rest }
  }
  const phrase = HEADLINE.exec(item.headline)
  const author = phrase?.[1]?.trim() ?? ''
  const action = phrase?.[2] ?? ''
  if (ASSIGNEE_ACTION.test(action)) return { kind: 'register', role: 'assignee', author, rest: '' }
  if (PARTICIPANT_ACTION.test(action)) return { kind: 'register', role: 'participant', author, rest: '' }
  if (MENTION_ACTION.test(action)) return { kind: 'mention', author, rest: '' }
  // 꼬리표도 문구도 없으면 주소로 판단한다. 댓글로 가는 알림은 나를 언급한 것이다.
  if (phrase === null && item.hasComment) return { kind: 'mention', author: '', rest: item.headline }

  return { kind: 'other', author, rest: phrase === null ? item.headline : '' }
}

// 머리말의 댓글은 짧게 잘려 온다. 아래 줄에 같은 댓글이 더 길게 있으면 그것을 쓴다.
// 아래 줄은 '[작업명] 댓글'이거나, 작업명 앞부분이 잘린 '…작업명] 댓글'이다.
function longerComment(more: string[], title: string, short: string): string {
  // 머리말의 댓글 앞부분(끝의 …는 뗀다). 아래 줄의 댓글이 이것으로 시작하면 같은 댓글이다.
  const lead = short.replace(/…$/, '').trim().slice(0, 12)
  for (const row of more) {
    const whole = splitMention(row)
    if (whole !== undefined && whole.comment.length > short.length) return whole.comment
    const cut = outerClose(row)
    if (cut <= 0) continue
    const tail = row.slice(0, cut).replace(/^…/, '').trim()
    const comment = row.slice(cut + 1).trim()
    if (comment.length <= short.length) continue
    // 작업명의 뒷부분으로 끝나는 줄이거나, 머리말의 댓글로 시작하는 줄이다.
    // 머리말이 작업명 중간에서 잘려 댓글이 없으면(short가 빈 글) 짝 없는 닫는 대괄호만으로 판단한다.
    if (title.endsWith(tail) || lead === '' || comment.startsWith(lead)) return comment
  }

  return short
}

// 앞이 잘린 '…작업명] 댓글'에서 작업명을 닫는 대괄호의 위치. 작업명 안의 [긴급] 같은 쌍은 건너뛴다.
function outerClose(row: string): number {
  let depth = 0
  for (let at = 0; at < row.length; at += 1) {
    const char = row[at]
    if (char === '[') depth += 1
    else if (char === ']') {
      if (depth === 0) return at
      depth -= 1
    }
  }

  return -1
}

// 작업명은 자르지 않은 채로 돌려준다. 끝의 _MMDD 날짜를 판단한 뒤에 화면용으로 줄인다.
type Parsed = { kind: MailKind; role?: MailRole; title: string; project?: string; author: string; excerpt: string }

function parseItem(item: Item): Parsed {
  const signal = readSignal(item)
  const below = item.more.join(' ').trim()
  // '홍길동 — 내용'(2번 형식)이면 이름을 떼어 둔다.
  const dash = NAME_DASH.exec(signal.rest)
  const author = signal.author || dash?.[1]?.trim() || ''
  const content = dash?.[2]?.trim() ?? signal.rest
  const base = { kind: signal.kind, ...(signal.role === undefined ? {} : { role: signal.role }), author }

  if (signal.kind === 'mention') {
    // 작업명은 '[작업명] 댓글'의 바깥 대괄호 안에 있다.
    // 머리말이 '홍길동 — 댓글'이면 댓글이 [로 시작할 수 있으므로 아래 줄을 먼저 본다.
    const found = dash === null ? (splitMention(content) ?? splitMention(below)) : (splitMention(below) ?? splitMention(content))
    // 작업명이 길어 닫는 대괄호 전에 잘린 머리말('[[2026] 프로젝트:작업명 앞부분…')은 남은 부분만 쓴다.
    const open = found === undefined && content.startsWith('[') ? content.slice(1).replace(/…$/, '').trim() : ''
    const named =
      found !== undefined
        ? splitProject(found.title)
        : open !== ''
          ? splitProject(open)
          : { title: below || content || '(제목 없음)' }
    const short = found?.comment ?? (open === '' ? content : '')

    return {
      ...base,
      title: named.title,
      ...(named.project === undefined ? {} : { project: named.project }),
      excerpt: clip(longerComment(item.more, named.title, short), 160),
    }
  }
  if (signal.kind === 'register') {
    // 배정 알림에는 요청 내용이 없다. 작업명만 온다(머리말에 없으면 아래 줄).
    const text = content || below || '(제목 없음)'
    const inner = text.startsWith('[[') ? (splitMention(text)?.title ?? text) : text
    const named = splitProject(inner)

    return {
      ...base,
      title: named.title,
      ...(named.project === undefined ? {} : { project: named.project }),
      excerpt: '',
    }
  }
  // 마감임박처럼 아직 형식을 모르는 알림. 머리말을 그대로 보인다.
  // 글이 작업명만인지 [작업명] 뒤에 다른 글이 붙는지 모르므로, [[로 시작할 때만 바깥 대괄호를 벗긴다.
  const text = below || content || '(제목 없음)'
  const inner = text.startsWith('[[') ? (splitMention(text)?.title ?? text) : text
  const titled = splitProject(inner)

  return {
    ...base,
    title: titled.title,
    ...(titled.project === undefined ? {} : { project: titled.project }),
    excerpt: clip(item.headline, 160),
  }
}

// 알림을 만든 사람이 머리말에 없으면 발신자 표시 이름('[메티] 홍길동')에서 읽는다.
function senderName(message: Record<string, unknown>): string {
  const names = Array.isArray(message.addressDisplayNames) ? message.addressDisplayNames : []
  for (const entry of names) {
    if (!isRecord(entry) || !str(entry.emailAddress).toLowerCase().includes(SENDER)) continue

    return plain(str(entry.displayName)).replace(SENDER_TAG, '').trim()
  }

  return ''
}

// 작업명 앞의 [고객사]. 프로젝트 이름은 메일에 없어서 주간 보고에서 묶음 이름으로 쓴다.
function clientOf(title: string): string {
  return TITLE_CLIENT.exec(title)?.[1]?.trim() ?? ''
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

// 메일 한 통에 든 알림 항목마다 한 건씩 돌려준다. id는 <메시지 id>#<항목 순서>다.
function toMails(message: unknown, threadId: string): MattyMail[] {
  if (!isRecord(message)) return []
  const messageId = str(message.id)
  if (messageId === '') return []
  const sender = plain(senderText(message.sender ?? message.from))
  if (!sender.toLowerCase().includes(SENDER) && !/[매메]티/.test(sender)) return []
  const subject = plain(str(message.subject))
  const body = str(message.plaintextBody) || str(message.body)
  const viewUrl = str(message.viewUrl)
  const at = parseDate(message.date ?? message.internalDate)
  const from = senderName(message)

  return splitItems(lines(body)).map((item, order): MattyMail => {
    const parsed = parseItem(item)
    const client = clientOf(parsed.title)

    return {
      id: `${messageId}#${order}`,
      threadId,
      taskNo: item.taskNo,
      kind: parsed.kind,
      ...(parsed.role === undefined ? {} : { role: parsed.role }),
      subject: clip(subject, 120),
      title: clip(parsed.title, 120),
      hasOldDate: isOlderTitle(parsed.title, at),
      ...(item.projectId === '' ? {} : { projectId: item.projectId }),
      ...(parsed.project === undefined ? {} : { project: clip(parsed.project, 60) }),
      ...(client === '' ? {} : { client: clip(client, 40) }),
      author: clip(parsed.author || from || '메티', 20),
      at,
      excerpt: parsed.excerpt,
      taskUrl: item.taskUrl,
      ...(GMAIL_URL.test(viewUrl) ? { mailUrl: viewUrl } : {}),
    }
  })
}

// 메일 한 통에서 나온 항목들은 id 앞부분(메시지 id)이 같다.
function messageIdOf(mail: MattyMail): string {
  const cut = mail.id.lastIndexOf('#')

  return cut < 0 ? mail.id : mail.id.slice(0, cut)
}

// 배정 알림은 참여자 추가인지 담당자 지정인지로 보인다.
function mailLabel(mail: MattyMail): string {
  return mail.kind === 'register' && mail.role !== undefined ? ROLE_LABEL[mail.role] : KIND_LABEL[mail.kind]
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
    // 배정 알림은 새 작업을 등록할 때와 기존 작업에 나를 추가·지정할 때 모두 온다.
    // 같은 작업의 이전 알림이 있거나 작업명 날짜가 지난 날이면 기존 작업에 배정된 것으로 본다.
    const isUpdate =
      lead.kind === 'register' &&
      (sorted.some(mail => mail.at < lead.at) || lead.hasOldDate)
    const section: Section = mine === undefined ? 'others' : lead.kind === 'register' && !isUpdate ? 'new' : 'mine'
    const named = sorted.find(mail => mail.kind === 'register') ?? sorted.find(mail => mail.kind !== 'other') ?? lead
    tasks.push({
      taskNo,
      title: named.title,
      mails: sorted,
      lead,
      leadLabel: lead.kind === 'register' ? `${isUpdate ? UPDATE_LABEL : NEW_LABEL} · ${mailLabel(lead)}` : mailLabel(lead),
      isUpdate,
      section,
      lastAt: lead.at,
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
  throw new GmailUnreachable(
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
// Gmail 커넥터에 닿지 못했을 때 다시 해 보기까지 기다리는 시간. 다 쓰면 실패로 보이고 확인 주기를 따른다.
// 한 번 성공하면 처음부터 다시 쓴다.
const RETRY_DELAYS = [15_000, 30_000, 60_000]
let retryStep = 0
let retryTimer: { cancel: () => void } | undefined
let processed: string[] = []
// 앞 버전에서 이어받은 알림의 메시지 id. 이 버전의 규칙으로 다시 읽기 전까지는 읽은 메일로 치지 않는다.
// 메일함에서 사라진 메일은 다시 읽을 수 없어 이어받은 요약 그대로 남는다.
let carried: string[] = []
// 검색 결과에 메시지 id가 없어서, 본문을 읽은 뒤에도 확인할 때마다 다시 읽는 스레드(이 세션에서 읽은 것).
// 값은 마지막으로 읽은 차례다. 한 번에 읽는 수를 넘으면 읽은 지 오래된 것부터 돌아가며 읽는다.
const rereadThreads = new Map<string, number>()
let readTurn = 0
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
  const head = `${mailLabel(first)} #${first.taskNo} ${first.title}`
  const text = unseen.length === 1 ? `매티 ${head}` : `매티 알림 ${unseen.length}건 · ${head} 외`
  $.ui.toast(clip(text, 200))
  await quietly(() => $.ui.notify(clip(first.excerpt || head, 200), { title: `매티 ${mailLabel(first)}` }))
  await startAlert($, unseen.length)
}

// 확인하지 않은(처리할) 작업 수. 탭 제목에 붙인다.
function unreadCount(list: MattyMail[], seen: Record<string, number>): number {
  return buildTasks(list, seen).filter(task => task.isUnread && task.section !== 'others').length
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
  // 예약해 둔 재시도보다 먼저 확인하게 되었으면(새로고침, 확인 주기) 그 재시도는 거둔다.
  retryTimer?.cancel()
  retryTimer = undefined
  const previous = await read($, status)
  await update($, status, (): FetchStatus => ({
    state: 'loading',
    ...('at' in previous && previous.at !== undefined ? { at: previous.at } : {}),
  }))
  try {
    const startedAt = await $.clock.now()
    // 로그인 인증 코드 메일은 본문을 읽지 않도록 검색에서 뺀다.
    const query = `from:${SENDER} -subject:"인증 코드" newer_than:${settings.days}d`
    const current = await read($, mails)
    const stale = new Set(carried)
    const known = new Set([...current.map(messageIdOf).filter(id => !stale.has(id)), ...processed])
    // 검색 결과에 메시지 id가 없는 스레드는 새 메시지가 붙었는지 알 수 없으므로 매번 다시 읽는다.
    // 이미 읽은 메시지는 아래에서 메시지 id로 걸러 두 번 넣지 않는다.
    const isKnown = (thread: ThreadRef) =>
      thread.messageIds.length > 0 && thread.messageIds.every(id => known.has(id))
    // 제목이 같은 메일(새 알림 N건)은 한 스레드로 합쳐지므로, 스레드에 처음 보는 메시지가 있으면 다시 읽는다.
    // 검색은 최신순이라 한 페이지가 모두 읽은 메일이면 그 뒤도 읽은 것이다.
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
      // 메시지 id가 없는 스레드는 읽은 것으로 치지 않으므로, 그런 스레드가 있으면 다음 페이지도 검색한다.
      if (!hasBacklog && found.every(isKnown)) {
        isCaughtUp = true
        break
      }
    }
    // 처음 보는 메시지가 있는 스레드와 아직 읽지 않은 스레드를 먼저 읽는다.
    // 메시지 id가 없어 다시 읽는 스레드는 남는 자리에서 읽은 지 오래된 것부터 읽어, 여러 번에 걸쳐 모두 돌아간다.
    const unread = threads.filter(thread => !isKnown(thread))
    const unseen = unread.filter(thread => !rereadThreads.has(thread.id))
    const again = unread
      .filter(thread => rereadThreads.has(thread.id))
      .sort((a, b) => (rereadThreads.get(a.id) ?? 0) - (rereadThreads.get(b.id) ?? 0))
    const todo = [...unseen, ...again].slice(0, THREADS_PER_FETCH)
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
      if (thread.messageIds.length === 0) {
        readTurn += 1
        rereadThreads.set(thread.id, readTurn)
      }
      for (const message of threadMessages(data)) {
        const id = isRecord(message) ? str(message.id) : ''
        if (id === '' || known.has(id)) continue
        known.add(id)
        done.push(id)
        fresh.push(...toMails(message, thread.id))
      }
    }
    // 페이지 한도에 걸려 끝까지 못 본 경우도 남은 것으로 본다. 다시 읽는 스레드는 남은 것으로 치지 않는다.
    hasBacklog = failure !== undefined || unseen.length > THREADS_PER_FETCH || (pageToken !== '' && !isCaughtUp)
    processed = [...processed, ...done].slice(-PROCESSED_KEEP)
    const now = await $.clock.now()
    const since = now - settings.days * DAY_MS
    // 이어받은 알림 가운데 이번에 다시 읽은 메일의 것은 통째로 새로 읽은 것으로 바꾼다.
    const redone = new Set(done.filter(id => stale.has(id)))
    const merged = [...fresh, ...current.filter(mail => !redone.has(messageIdOf(mail)))]
      .filter((mail, at, all) => all.findIndex(other => other.id === mail.id) === at)
      .filter(mail => mail.at === 0 || mail.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAIL_KEEP)
    const shown = new Set(merged.map(messageIdOf))
    carried = carried.filter(id => !redone.has(id) && shown.has(id))
    await update($, mails, () => merged)
    await $.store.set(STORE_MAILS, merged)
    await $.store.set(STORE_PROCESSED, processed)
    await $.store.set(STORE_CARRIED, carried)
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
    retryStep = 0
    await update($, status, (): FetchStatus => ({ state: 'ok', at: now }))
  } catch (error) {
    const delay = error instanceof GmailUnreachable ? RETRY_DELAYS[retryStep] : undefined
    if (delay !== undefined) {
      // 커넥터에 닿지 못했으면 다음 확인 주기를 기다리지 않고 곧 다시 해 본다. 그동안은 실패로 보이지 않는다.
      retryStep += 1
      retryTimer = $.clock.after(delay, () => void quietly(() => refreshAll($, settings)))
      await update($, status, (): FetchStatus => ({ state: 'waiting', at: Date.now() }))
    } else {
      const message = error instanceof GmailError ? error.message : '메일을 가져오지 못했습니다.'
      await update($, status, (): FetchStatus => ({ state: 'error', at: Date.now(), message }))
    }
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
    // 이 버전으로 처음 올라온 것이면 바로 앞 버전의 알림 요약을 이어받는다. 매티 메일은 메일함에서 사라지기도 해서
    // 다시 읽을 수 없는 알림이 있다. 메일함에 남아 있는 메일은 이 버전의 규칙으로 다시 읽어 요약을 바꾼다.
    const before = isRecord(meta) ? [] : ((await storeList($, STORE_MAILS_BEFORE)) ?? []).filter(isMail)
    carried = [...new Set(before.map(messageIdOf))]
    await $.store.set(STORE_MAILS, before)
    await $.store.set(STORE_PROCESSED, [])
    await $.store.set(STORE_CARRIED, carried)
    await $.store.set(STORE_META, { name: settings.myName, parser: PARSER_VERSION })
    await update($, mails, () => before)
    processed = []
  } else {
    carried = ((await storeList($, STORE_CARRIED)) ?? []).filter((id): id is string => typeof id === 'string')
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
  const text = `매티 Task #${task.taskNo} (${task.title}) 알림 메일과 테스크 내용 요약해줘`
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (!filled.isFilled) $.ui.toast('지금은 입력창에 넣을 수 없습니다.')
}

function statusText(state: FetchStatus, now: number, settings: Settings): string {
  const range = `최근 ${settings.days}일`
  if (state.state === 'idle') return `${range} · 아직 확인 전`
  if (state.state === 'loading') return `${range} · 메일 확인 중…`
  if (state.state === 'waiting') return `${range} · Gmail 연결 대기 중…`
  if (state.state === 'error') return `${range} · ${timeText(state.at, now)} 확인 실패`

  return `${range} · ${timeText(state.at, now)} 확인`
}

// ── 주간 보고 ──────────────────────────────────────────────
// 기간 안에 나에게 온 새 작업 등록·기존 작업 배정·멘션을 프로젝트별로 모은다(주간회의용).

type WeeklyLabel = 'new' | 'assigned' | 'mention'

type WeeklyItem = {
  taskNo: string
  title: string
  label: WeeklyLabel
  // 기간 안에 받은 멘션 수
  mentions: number
  // 기간 안에 처음 받은 내 알림
  firstAt: number
  author: string
  taskUrl?: string
}

// id는 매티 프로젝트 ID(모르면 빈 문자열), project는 화면에 보일 이름
type WeeklyGroup = { id: string; project: string; items: WeeklyItem[] }

type Weekly = {
  start: number
  // 이 시각 전까지(끝 요일 다음 날 0시)
  end: number
  groups: WeeklyGroup[]
  total: number
  counts: Record<WeeklyLabel, number>
}

const WEEKLY_LABEL: Record<WeeklyLabel, string> = {
  new: NEW_LABEL,
  assigned: UPDATE_LABEL,
  mention: '멘션',
}
const WEEKLY_COLOR: Record<WeeklyLabel, string> = { new: 'suggestion', assigned: 'warning', mention: 'warning' }
const NO_PROJECT = '프로젝트 미상'

function addDays(ms: number, days: number): number {
  const at = new Date(ms)
  at.setDate(at.getDate() + days)

  return at.getTime()
}

// 기간의 날 수. 끝 요일이 시작 요일보다 앞이면 다음 주로 넘어간다(목~수는 7일, 월~목은 4일).
function rangeDays(range: WeeklyRange): number {
  return ((range.to - range.from + 7) % 7) + 1
}

function dayText(ms: number): string {
  const at = new Date(ms)

  return `${at.getMonth() + 1}/${at.getDate()}(${DAY_NAMES[(at.getDay() + 6) % 7]})`
}

function isoDay(ms: number): string {
  const at = new Date(ms)

  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

// 주간 보고의 묶음 이름. 메일에 프로젝트 이름이 있으면(3번 형식) 가장 최근 것을 연도를 떼고 쓴다.
// 없으면 같은 프로젝트의 작업명 앞 [고객사]를 모아 이름으로 쓴다.
// 여러 프로젝트에 두루 붙는 [전체]는 빼고, 작업이 많은 고객사부터 세 개까지 잇는다.
const COMMON_CLIENT = '전체'
const CLIENTS_SHOWN = 3

function projectNames(list: MattyMail[]): Map<string, string> {
  const clients = new Map<string, Map<string, Set<string>>>()
  const given = new Map<string, string>()
  for (const mail of [...list].sort((a, b) => a.at - b.at)) {
    if (mail.projectId === undefined) continue
    const name = (mail.project ?? '').replace(PROJECT_YEAR, '').trim()
    if (name !== '') given.set(mail.projectId, name)
    if (mail.client === undefined || mail.client === COMMON_CLIENT) continue
    const byClient = clients.get(mail.projectId) ?? new Map<string, Set<string>>()
    byClient.set(mail.client, (byClient.get(mail.client) ?? new Set<string>()).add(mail.taskNo))
    clients.set(mail.projectId, byClient)
  }
  const names = new Map<string, string>()
  for (const [projectId, byClient] of clients) {
    // 정렬은 순서를 지키므로 작업 수가 같으면 먼저 온 고객사가 앞에 선다.
    const ordered = [...byClient.entries()].sort((a, b) => b[1].size - a[1].size).map(([client]) => client)
    names.set(projectId, ordered.slice(0, CLIENTS_SHOWN).join('·'))
  }
  for (const [projectId, name] of given) names.set(projectId, name)

  return names
}

function projectName(projectId: string | undefined, names: Map<string, string>): string {
  if (projectId === undefined) return NO_PROJECT

  return names.get(projectId) ?? `프로젝트 ${projectId}`
}

// 주간 보고의 한 차수(로컬 시간). offset 0은 오늘이나 그 전의 가장 가까운 시작 요일 0시에 시작하는 차수이고,
// -1은 그 앞 차수다. 목~수면 오늘이 늘 이번 차수 안에 있고, 월~목이면 금~일에는 막 끝난 차수가 이번 차수다.
function weeklyBounds(now: number, range: WeeklyRange, offset: number): { start: number; end: number } {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  // 월요일이 1, 일요일이 7
  const weekday = ((today.getDay() + 6) % 7) + 1
  const start = addDays(today.getTime(), -((weekday - range.from + 7) % 7) + offset * 7)

  return { start, end: addDays(start, rangeDays(range)) }
}

function buildWeekly(list: MattyMail[], start: number, end: number): Weekly {
  const groups = new Map<string, MattyMail[]>()
  for (const mail of list) {
    const group = groups.get(mail.taskNo) ?? []
    group.push(mail)
    groups.set(mail.taskNo, group)
  }
  const names = projectNames(list)
  const byProject = new Map<string, WeeklyItem[]>()
  const counts: Record<WeeklyLabel, number> = { new: 0, assigned: 0, mention: 0 }
  for (const [taskNo, group] of groups) {
    const sorted = [...group].sort((a, b) => a.at - b.at)
    const inRange = sorted.filter(mail => RELEVANT.has(mail.kind) && mail.at >= start && mail.at < end)
    const first = inRange[0]
    if (first === undefined) continue
    const register = inRange.find(mail => mail.kind === 'register')
    // 목록의 분류와 같은 기준: 같은 작업의 이전 알림이 없고 작업명 날짜도 지나지 않았으면 신규 등록
    const isNew = register !== undefined && !register.hasOldDate && !sorted.some(mail => mail.at < register.at)
    const label: WeeklyLabel = isNew ? 'new' : register !== undefined ? 'assigned' : 'mention'
    const named = sorted.find(mail => mail.kind === 'register') ?? sorted.find(mail => mail.kind !== 'other') ?? first
    // 프로젝트 ID로 묶는다. 이름이 같아도 ID가 다르면 다른 프로젝트다.
    const project = sorted.find(mail => mail.projectId !== undefined)?.projectId ?? ''
    // 멘션 알림의 주소에는 댓글 위치(?comment=)가 붙어 있어 뗀다.
    const taskUrl = sorted.find(mail => mail.taskUrl !== undefined)?.taskUrl?.replace(/\?.*$/, '')
    counts[label] += 1
    const items = byProject.get(project) ?? []
    items.push({
      taskNo,
      title: named.title,
      label,
      mentions: inRange.filter(mail => mail.kind === 'mention').length,
      firstAt: first.at,
      author: first.author,
      ...(taskUrl === undefined ? {} : { taskUrl }),
    })
    byProject.set(project, items)
  }
  // 작업이 많은 프로젝트부터, 프로젝트 안에서는 받은 순서대로
  const ordered = [...byProject.entries()]
    .map(
      ([projectId, items]): WeeklyGroup => ({
        id: projectId,
        project: projectName(projectId === '' ? undefined : projectId, names),
        items: items.sort((a, b) => a.firstAt - b.firstAt),
      }),
    )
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

  return `프로젝트 ${weekly.groups.length}개 · 작업 ${weekly.total}건 (신규 ${counts.new} · 배정 ${counts.assigned} · 멘션 ${counts.mention})`
}

// 주간회의에 붙여 넣을 마크다운
function weeklyReport(weekly: Weekly, settings: Settings): string {
  const rows = [`## 매티 주간 작업 보고 · ${rangeText(weekly)}`, `${settings.myName} · ${summaryText(weekly)}`]
  if (weekly.total === 0) rows.push('', '이 기간에 나에게 온 새 작업·배정·멘션이 없습니다.')
  for (const group of weekly.groups) {
    rows.push('', `### ${group.project} (${group.items.length}건)`)
    for (const item of group.items) {
      const tag = labelText(item).replace(UPDATE_LABEL, '배정')
      rows.push(`- [${tag}] #${item.taskNo} ${item.title} — ${dayText(item.firstAt)} ${item.author}`)
    }
  }
  rows.push('', '※ 매티 알림 메일 기준입니다. 메일 없이 온 알림은 빠져 있고, 현재 진행 상태는 매티에서 확인하세요.')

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

// 시작 요일을 하루 뒤로(일요일 다음은 월요일). 끝 요일은 그대로 둔다.
// 끝 요일이 시작 요일보다 앞이 되면 다음 주로 넘어가는 기간이 된다.
async function shiftFrom($: EngineInterface, settings: Settings): Promise<void> {
  const range = await weeklyRange($, settings)
  await saveRange($, { from: (range.from % 7) + 1, to: range.to })
}

// 끝 요일을 하루 뒤로(일요일 다음은 월요일). 시작 요일은 그대로 둔다.
async function shiftTo($: EngineInterface, settings: Settings): Promise<void> {
  const range = await weeklyRange($, settings)
  await saveRange($, { from: range.from, to: (range.to % 7) + 1 })
}

async function moveWeek($: EngineInterface, step: number): Promise<void> {
  await update($, weeklyOffset, offset => Math.min(0, Math.max(-WEEKLY_BACK, offset + step)))
}

async function copyReport($: EngineInterface, text: string, surface: RenderSurface): Promise<void> {
  const copied = await $.ui.copy({ text, surface })
  $.ui.toast(copied.isCopied ? '주간 보고를 복사했습니다.' : '복사하지 못했습니다.')
}

// 메일만으로는 현재 상태를 모르므로, 매티의 Task 화면까지 읽어 정리하도록 스킬에 넘긴다.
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

// 차수 끝 요일의 알림 시각이 지나면 그 차수에 한 번 알리고 주간 보고 탭을 연다.
// 그 시각에 Claude Code가 꺼져 있었으면 사흘 안에 처음 메일을 확인할 때 알린다.
async function checkWeekly($: EngineInterface, settings: Settings): Promise<void> {
  if ((await read($, status)).state !== 'ok') return
  const now = await $.clock.now()
  const range = await weeklyRange($, settings)
  // 차수의 알림 시각: 끝 요일의 weeklyHour시
  const dueOf = (bounds: { end: number }) => addDays(bounds.end, -1) + settings.weeklyHour * 3_600_000
  // 알릴 차수는 알림 시각이 지난 가장 최근 차수다. 이번 차수가 아직이면 지난 차수다.
  const offset = now >= dueOf(weeklyBounds(now, range, 0)) ? 0 : -1
  const { start, end } = weeklyBounds(now, range, offset)
  const period = String(start)
  const alerted = await $.store.get(STORE_WEEKLY_ALERTED)
  if (alerted === period) return
  // 이 방식의 기록이 없는데(업데이트 뒤 처음 확인) 이미 지난 차수라면 뒤늦게 알리지 않고 기록만 남긴다.
  // 얼마나 지났든 기록은 남겨야, 다음 차수부터는 놓친 알림을 뒤늦게라도 챙긴다.
  if (alerted === undefined && offset < 0) {
    await $.store.set(STORE_WEEKLY_ALERTED, period)
    return
  }
  if (now - dueOf({ end }) > WEEKLY_LATE_MS) return
  await $.store.set(STORE_WEEKLY_ALERTED, period)
  const weekly = buildWeekly(await read($, mails), start, end)
  const text =
    weekly.total === 0
      ? `매티 주간 보고 · ${rangeText(weekly)} 나에게 온 작업이 없습니다.`
      : `매티 주간 보고 · ${rangeText(weekly)} ${summaryText(weekly)}`
  $.ui.toast(clip(text, 200))
  await quietly(() => $.ui.notify(clip(text, 200), { title: WEEKLY_TITLE }))
  if (weekly.total > 0) {
    await update($, weeklyOffset, () => offset)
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
      task => task.isUnread && task.section !== 'others',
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
              매티 새 작업 {registers} · 배정·멘션 {mine}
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
    const mineOrNew = tasks.filter(task => task.section !== 'others')
    const registers = mineOrNew.filter(task => task.isUnread && task.section === 'new')
    const mine = mineOrNew.filter(task => task.isUnread && task.section === 'mine')
    const done = mineOrNew.filter(task => !task.isUnread)
    const others = tasks.filter(task => task.section === 'others')
    const unread = [...registers, ...mine]

    const card = (task: Task, isDim: boolean) => {
      const isOpenCard = open.includes(`task:${task.taskNo}`)
      const lead = task.lead
      const isTracked = task.section !== 'others'
      const isFresh = isTracked && task.isUnread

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
            <Text color={task.isUpdate ? 'warning' : KIND_COLOR[lead.kind]}>{task.leadLabel}</Text>{' '}
            {lead.author} · {timeText(lead.at, now)}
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
                  <Text color={KIND_COLOR[mail.kind]}>{mailLabel(mail)}</Text> {mail.author} ·{' '}
                  {timeText(mail.at, now)}
                </Text>
                <Text wrap="wrap">{mail.excerpt || mail.title}</Text>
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
              onPress={() => openUrl($, task.mails.find(mail => mail.taskUrl)?.taskUrl, TASK_LINK)}
            />
            <Text> </Text>
            <Button key={`ask:${task.taskNo}`} label="요약 요청" onPress={() => askSummary($, task)} />
            <Text> </Text>
            {isTracked && (
              <Button
                key={`check:${task.taskNo}`}
                label={task.isUnread ? '확인' : '다시 표시'}
                onPress={() => setChecked($, task, task.isUnread)}
              />
            )}
            {isTracked && <Text> </Text>}
            <Button
              key={`more:${task.taskNo}`}
              plain
              dimColor
              label={isOpenCard ? '접기' : `알림 ${task.mails.length}건 보기`}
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
        {section('기존 작업 배정·멘션', mine, '기존 작업에 배정되거나 멘션된 것이 없습니다.')}
        {folded('section:checked', '확인함', done)}
        {folded('section:others', '기타 알림 (배정·멘션이 아닌 것)', others)}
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
        </Text>
        <Box marginTop={1}>
          <Button key={`wopen:${item.taskNo}`} label="Task 열기" onPress={() => openUrl($, item.taskUrl, TASK_LINK)} />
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
            <Text dimColor>이 기간에 나에게 온 새 작업·배정·멘션이 없습니다.</Text>
          </Box>
        )}
        {weekly.groups.map(group => (
          <Box key={`project:${group.id}`} flexDirection="column" marginTop={1} gap={1}>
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
