// register: 배정 알림(참여자로 추가·담당자로 지정. 새 작업 등록이거나 기존 작업에 배정), mention: 나를 언급한 댓글,
// other: 그 밖의 Task 알림(마감임박 등 아직 형식을 모르는 것)
export type MailKind = 'register' | 'mention' | 'other'

// 배정 알림의 종류: 참여자로 추가, 담당자로 지정
export type MailRole = 'participant' | 'assignee'

// 매티 알림 한 건. 메일 한 통에 여러 건이 들어 있을 수 있어 id는 <메시지 id>#<항목 순서>다.
// 본문은 저장하지 않고 화면에 필요한 요약만 남긴다.
export type MattyMail = {
  id: string
  threadId: string
  // 매티 작업 ID(Task 주소의 마지막 숫자)
  taskNo: string
  kind: MailKind
  role?: MailRole
  subject: string
  title: string
  // 작업명 끝 _MMDD가 메일 날짜보다 앞선다(예전에 등록된 작업). 줄이기 전 작업명으로 판단한다.
  hasOldDate: boolean
  // 매티 프로젝트 ID(Task 주소에 있다)
  projectId?: string
  // 매티 프로젝트 이름(예: [2026] 자동차부품재단). 메일 형식에 따라 없을 수 있다.
  project?: string
  // 작업명 앞의 [고객사](예: 자동차부품)
  client?: string
  // 알림을 만든 사람(추가·지정·언급한 사람)
  author: string
  at: number
  // 멘션이면 댓글 앞부분. 배정 알림에는 요청 내용이 없어 비어 있다.
  excerpt: string
  taskUrl?: string
  mailUrl?: string
}

// 주간 보고 기간: 요일 번호(월 1 ~ 일 7). to가 from보다 앞이면 다음 주 그 요일까지다(목 4 ~ 수 3은 7일).
export type WeeklyRange = { from: number; to: number }

export type FetchStatus =
  | { state: 'idle' }
  | { state: 'loading'; at?: number }
  | { state: 'ok'; at: number }
  // Gmail 커넥터에 닿지 못해 곧 다시 해 보려고 기다리는 중
  | { state: 'waiting'; at: number }
  | { state: 'error'; at: number; message: string }

declare module 'claude-code' {
  interface PluginState {
    'matty-inbox': {
      mails: Shaped<MattyMail[]>
      baseline: number
      alert: number
      blinkOn: boolean
      status: Shaped<FetchStatus>
      // 작업 번호 → 확인 처리한 시점까지의 마지막 알림 시각
      checked: Shaped<Record<string, number>>
      expanded: Shaped<string[]>
      isPaneOpen: boolean
      // 주간 보고 탭에서 직접 바꾼 기간. from이 0이면 설정의 기본 기간
      weeklyCustom: Shaped<WeeklyRange>
      weeklyOffset: number
    }
  }
}
