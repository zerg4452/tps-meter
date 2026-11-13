export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed'

// 마지막 커밋(HEAD) 대비 바뀐 파일 하나. file은 저장소 루트 기준 경로다.
export type ChangedFile = { file: string; kind: ChangeKind }

export type ChangeList =
  | { state: 'ok'; files: ChangedFile[]; total: number; fetchedAt: number }
  | { state: 'unavailable'; reason: string; fetchedAt: number }

declare module 'claude-code' {
  interface PluginState {
    'side-diff': {
      isPaneOpen: boolean
      changes: Shaped<ChangeList | null>
    }
  }
}
