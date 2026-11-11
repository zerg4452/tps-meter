// register: [작업등록] 메일(새 작업 등록이거나 기존 작업에 작업자 지정·수정), mention: 댓글에서 @내이름,
// comment: 그 밖의 댓글(다른 사람 멘션, 멘션 없음), done: [작업완료] 알림, other: 형식을 모르는 매티 메일
export type MailKind = 'register' | 'mention' | 'comment' | 'done' | 'other'

// 매티 메일 한 통. 본문은 저장하지 않고 화면에 필요한 요약만 남긴다.
export type MattyMail = {
  id: string
  threadId: string
  taskNo: string
  kind: MailKind
  subject: string
  title: string
  // 작업명 끝 _MMDD가 메일 날짜보다 앞선다(예전에 등록된 작업). 줄이기 전 작업명으로 판단한다.
  hasOldDate: boolean
  // 매티 프로젝트(예: [2026] 자동차부품재단)
  project?: string
  author: string
  at: number
  excerpt: string
  taskUrl?: string
  mailUrl?: string
}

// 주간 보고 기간: 요일 번호(월 1 ~ 일 7)
export type WeeklyRange = { from: number; to: number }

export type FetchStatus =
  | { state: 'idle' }
  | { state: 'loading'; at?: number }
  | { state: 'ok'; at: number }
  | { state: 'error'; at: number; message: string }

declare module 'claude-code' {
  interface PluginState {
    'matty-inbox': {
      mails: Shaped<MattyMail[]>
      baseline: number
      alert: number
      blinkOn: boolean
      status: Shaped<FetchStatus>
      // 작업 번호 → 확인 처리한 시점까지의 마지막 메일 시각
      checked: Shaped<Record<string, number>>
      expanded: Shaped<string[]>
      isPaneOpen: boolean
      // 주간 보고 탭에서 직접 바꾼 기간. from이 0이면 설정의 기본 기간
      weeklyCustom: Shaped<WeeklyRange>
      weeklyOffset: number
    }
  }
}
