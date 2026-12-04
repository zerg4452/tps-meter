# kims-mods

Claude Code mods, published as one marketplace (`kims-mods`). Install only the ones you want.

| Mod | What it does |
|---|---|
| `tps-meter` | Live generation speed and total elapsed time in the status line |
| `subagent-panel` | Your other Claude Code sessions, subagent and Codex runs (model, effort, usage, edited files) and Codex availability in a side pane |
| `prompt-notes` | Sticky notes for prompts in a side pane, put into the prompt box with one click |
| `matty-inbox` | 매티 (Matty) notification mail from Gmail in a side pane, grouped by Task: new registrations, tasks you were assigned to or mentioned in, plus a weekly report by project |
| `side-diff` | Files changed since the last commit in a side pane, opened in a separate IntelliJ-style side-by-side diff window with git history by commit and a local history of Claude's edits |

## tps-meter

Shows live generation speed and total elapsed time in the status line under the prompt.

- While the model streams: `⚡ ~NN t/s · ⏱ 12.3s` (t/s is estimated from characters, ~4 chars per token)
- After the turn: `⚡ 52.3 t/s · ⏱ 총 1m 24s` (t/s from the API's real output token count of the last model request; total time runs from your prompt to turn completion, tool time included)

## subagent-panel

Opens a pane (`에이전트 현황`) beside the transcript. The top shows what is running now; the bottom keeps a history of recent work, one entry per prompt, newest first.

```
Codex 사용 한도 초과 · 9:00 PM 이후 가능 → Claude 자체 검토로 대체

실행 중 (1)
[진행] worker [구현]
sonnet-5-5 · 추론 medium
로그인 기능 구현
토큰 입력 45.2k · 출력 3.1k · 도구 18회 (Read 9 · Edit 5 · Bash 4)
▸ 수정 파일 2개

작업 이력
▾ 18:24  일단 푸시까지 해줘
  완료 4/4 · 정상 종료 · 2분 13초
    ✓ 저장소에 복사
    ✓ marketplace.json·README 갱신
    ✓ 검증·테스트
    ✓ 커밋·push
    백그라운드 작업
    ✓ dev 서버 실행 · 완료 · 41초
    서브에이전트 · Codex
    ✓ codex task [보안검토] · gpt-6-astra · 추론 high · 3분 12초
      Codex 보안 검토
    결과: main으로 push했습니다.
▸ 18:12  텍스트 박스 영역이 너무 좁아졌어
  완료 1/2 · 중단됨 · 41초 · 도구 오류·거부 1회
                                           [ 이력 지우기 ]
```

- **Claude Code 세션** (desktop app only): your other sessions in the app, from its `list_sessions` tool, refreshed every 15 seconds while the pane is shown (or with 새로고침). A green ● 진행 중 session is running a turn now; a blue ● 완료 session is idle. Running sessions come first, then the most recently active, and the first 5 are shown (the rest as a count); archived sessions and this session are left out. Clicking a session hands its `claude://` link to the OS (`explorer.exe` on Windows, `xdg-open` or `open` elsewhere) so the app opens it. In the terminal, or when the lookup is denied, the section says so and stops refreshing until you press 새로고침.
- **실행 중**: subagents and Codex runs that have not finished.
- **작업 이력**: each prompt you send starts an entry; turns that a background task's completion notice starts are added to the same entry. Folded, it shows the time, the prompt's first line, steps done, how the turn ended (정상 종료, 중단됨, 오류) and how long it took, plus failed or denied tool calls. Unfolded, it lists the steps from the desktop app's task list (✓ done, ▶ in progress, · not started; steps left when the entry ended are marked 미완료), the background Bash commands it started, the subagents and Codex runs it started, and the closing recap. The last 20 entries are kept for the session. The task list has no failed state, so a step shows only whether it was completed; the entry's ending and tool errors tell whether things went wrong.

- **Codex availability**: read from the last Codex run's output. A `Codex error:` line about a usage limit, rate limit or quota shows as 사용 한도 초과, with the time it can run again when the error names one.
- **Subagents**: type, the model and effort of their first model request, and a category taken from the agent type, or from words in the task description (보안, 리뷰, 화면/UI, 테스트, 조사). Tokens are summed over the subagent's model requests (input includes cache reads and writes). Tool calls are counted per tool, top three shown. Files it changed with `Edit`, `Write` or `NotebookEdit` are listed under a toggle (▸ / ▾).
- **Codex runs**: Bash commands that run `node <...>codex-companion.mjs adversarial-review | review | task`, with `--model` and `--effort` read from the command. Background runs finish when their completion notice arrives.

A band above the prompt shows a summary, including the desktop app's task list progress, and a button that opens or closes the pane:

```
에이전트 진행 1 · 끝남 2 · 완료 1/3 · 역할분배     [ 패널 닫기 ]
```

`/agents-panel` does the same as the button.

## prompt-notes

Opens a pane (`프롬프트 메모`) for prompts you want to keep at hand.

```
                                      [ + 새 메모 ]
▾ /ez-task 로그인 화면 버그 고쳐줘
  최종 수정일 : 2026-10-29 18:05:08
  ┌──────────────────────────────────┐
  │ /ez-task 로그인 화면 버그 고쳐줘 │
  └──────────────────────────────────┘
                           [ 넣기 ] [ 삭제 ]

▸ 적대적 리뷰 돌려줘
  최종 수정일 : 2026-10-29 16:10:33
```

- Add as many notes as you need (up to 30). Each folds open or closed; its first line is the title.
- Text is saved as you type, and kept across sessions on this machine. A session that is already open picks up changes from another session when you reopen the pane.
- 최종 수정일 is the last time the note's text changed. It updates when you press Enter or another button, not on every keystroke, so the cursor stays where you type.
- `넣기` replaces the prompt box's text with the note. You send it yourself.
- `삭제` asks once more (`삭제 확인`) before it deletes.
- A slash command runs only when it is at the very start of the message, so begin the note with it (`/ez-task ...`).

`/notes` opens or closes the pane.

## matty-inbox

Opens a pane (`매티 알림`) that reads 매티 notification mail (from `matty@easymedia.net`) through the session's Gmail connector and groups it by Task number, so every notification shows under the task it belongs to. It follows the mail of the renewed 매티 (`tty.easymedia.me`, 2026-12), whose wording changed three times in its first days; the pane reads all three forms.

```
최근 14일 · 10:03 확인 새로고침
새 작업 등록 (1)
● #1116455 [자동차부품] 회원 본인인증 실패 확인_1201
  신규 등록 · 담당자 지정 주경희 · 16:54
  [Task 열기] [요약 요청] [확인] 알림 1건 보기
기존 작업 배정·멘션 (1)
● #1047301 [자생한방병원] 이용후기 적용 요청_1027
  멘션 임하은 · 14:39
  @주경희 과장님 수정완료되어 하단 댓글에 내용추가해뒀습니다 …
▸ 확인함 (3)
▸ 기타 알림 (배정·멘션이 아닌 것) (0)
```

- A notification ends at a line that is a task link (`https://tty.easymedia.me/project/<project id>/kanban/task/<task id>`, with `?comment=<id>` for a comment), alone or after a label such as `바로가기`. The lines before it are its headline and text. One mail can carry several notifications, also for different tasks, and mail with the same subject lands in one Gmail thread, so every message of a thread is read.
- The kind is read from the front of the headline, then from the link: `[참여]`, `[담당]`, `참여자로 추가했습니다` and `담당자로 지정했습니다` are 배정; `[언급]`, `언급했습니다`, or a comment link with neither, is a mention. 매티 cuts the comment text, so your name can be missing from a mention.
- The task name comes from `[<task name>] <comment>` or, in the current mail, `[<project>:<task name>] <comment>`. Who made the notification comes from the headline or the sender's display name (`[메티] 홍길동`).
- **새 작업 등록**: a 배정 notification for a task not seen before, whose name date (`_MMDD`) is the mail's own day.
- **기존 작업 배정·멘션**: a mention, or a 배정 notification for an existing task (an earlier notification for it, or a name date before the mail's day), shown as `기존 작업 배정`.
- **기타 알림**: tasks that only have other notifications with a task link (마감임박 and the like), shown with their headline as is. Notifications without a task link (결재) and the login code mail are not read.
- Each task is a card with a faint rounded border, one line apart. 확인함 and 기타 알림 are folded; opened, they show the 5 most recent tasks and `더 보기 (N건)` for the rest.
- `확인` moves a task to 확인함 until a newer 배정 or mention for it arrives. `모두 확인` does it for every new one.
- `Task 열기` opens the task in your default browser (only `tty.easymedia.me` task addresses). `요약 요청` puts a prompt for the `matty-task-reader` skill into the prompt box. `알림 N건 보기` lists every notification of the task, each with `메일 열기` (Gmail).
- 매티 does not send mail for every notification, so the pane can miss some. The full list is the 알림센터 in 매티 (`/notifications`).
- Mail is fetched when a session starts and every 3 minutes, pane open or not. Each session shows a toast for a registration or mention that arrives after its own first fetch; mail already there is not announced. A band above the prompt counts the unchecked ones while there are any.
- While another pane's tab is shown, a new registration or mention makes the tab title blink (`● 매티 새 알림 N` / `○ 매티 새 알림 N`, every 0.8s) until you look at the 매티 알림 tab; the dot of the band above the prompt blinks with it. Otherwise the tab reads `매티 알림 (N)`, N being the unchecked tasks. A pane you closed is not reopened. With one pane open the app draws no tab title, so only the band blinks.
- 확인 state is shared by all sessions on this machine, one stored entry per task, so one session does not undo another's.
- The Gmail server is looked for in this order: the `gmailServer` option when set, a server whose name or `search_threads` description says Gmail, a server that has the Gmail connector's tools together (`search_threads`, `get_thread`, `list_labels`, `create_draft`), then `claude.ai Gmail`, `Gmail` and `gmail`. Among those, the one that answered last time goes first (remembered across sessions); a remembered name that is no longer among them is not called. The desktop app can register the connector under an id, so its name alone may not say Gmail. A server with only some of those tools is never tried, so the mail query does not go to another service. A server that answers with an error (sign-in expired, say) is passed over for the next one and not remembered. When none answers, the pane shows the names it tried. A connector that cannot be reached at all is usually still connecting, as when a session has just started: the pane then reads `Gmail 연결 대기 중…` and tries again after 15, 30 and 60 seconds before it shows the failure. A connector that answers with an error is not retried.
- Changing `myName` (or a new version of the mail rules) drops the cached mail and reads it again.
- Only the Gmail connector's read tools (`search_threads`, `get_thread`) are called. Mail bodies are not stored, only the task number, title, project id, client name, author, time and a short excerpt.
- Options (`/plugin` → matty-inbox): `myName` (default 김학규), `pollMinutes` (3), `days` (14), `weeklyFrom` (목), `weeklyTo` (수), `weeklyHour` (15), `gmailServer` (empty; the Gmail connector's server name or id as `/mcp` lists it, only when it is not found by itself).

`/matty-inbox` opens or closes the pane.

### 주간 보고

A second pane (`매티 주간 보고`) gathers, for the weekly meeting, the tasks that came to you in a period: new registrations, 기존 작업 배정, and mentions.
- Tasks are grouped by project id, the project with the most tasks first, and each task shows its kind, how many mentions came in the period, and the day it first came. A group takes the project name from the mail when the mail has one (its year prefix dropped). Otherwise it is named after the `[고객사]` at the front of its task names (`[전체]` left out, up to three names), or `프로젝트 <id>` when there is none. Other notifications are left out.
- The default period runs from Thursday to the next Wednesday, for a weekly report on Wednesday. A period whose last day comes before its first day in the week runs into the following week. The period shown as `이번 주` is the one that starts on the most recent first day, today included.
- `시작 ○요일` / `끝 ○요일` move the period's first or last day by one, each on its own. The period you set is kept for every session until you press `기본값(…)`, which goes back to `weeklyFrom`–`weeklyTo`. `◀ 이전 주` / `다음 주 ▶` look up to four weeks back.
- `보고서 복사` copies a Markdown roll-up to paste into the meeting notes. `상세 보고서 요청` puts `/matty-task-reader 주간 보고 <기간> (#번호, …)` into the prompt box. The skill then opens each task page in 매티 for the live status and the real project name, and writes `reports/주간/주간보고_<end date>.md`.
- Once `weeklyHour` o'clock on the last day has passed (Wednesday 15:00 by default), the next mail check shows a toast and opens the pane, once per period across all sessions. If Claude Code was closed then, it happens at the first check within three days, and the pane opens on that period.
- Days are cut by this computer's local time.

`/matty-weekly` opens or closes it, and so does `주간 보고` at the top of the 매티 알림 pane.

## side-diff

Opens a pane (`변경 파일`) that lists the files changed since the last commit, and a separate window that shows a file's before and after side by side, the way IntelliJ's diff does. Read-only. Needs `git` and Node.js 18 or newer on the PATH; the window opens in Edge or Chrome app mode on Windows (no tabs or address bar), otherwise in the default browser.

```
[ 비교 창 열기 ]                        새로고침
마지막 커밋 대비 변경 3개 · 14:02 확인
M register.tsx  plugins/side-diff/hooks/
A 새 문서.md  docs/
D old.ts  src/
```

- Clicking a file opens the window on that file. `비교 창 열기` (or `/side-diff`) opens it without picking one. The list is read again when a turn that edited files ends, or with 새로고침.
- **경로**: the box at the top of the window takes any folder or file path on this computer; the three tabs then cover that path. It starts at the session's folder. `찾아보기` opens a folder picker (drives, the session's folder, your home folder, and the folders under each) for choosing the path without typing it. `☆` saves the current path as a shortcut and `바로가기` lists the saved ones to jump to or remove; they are remembered in the viewer's browser storage on this computer.
- **변경점**: files changed against the last commit (`HEAD`), untracked files included.
- **깃 이력**: commits that touched the path (hash, tags and branches, author, time), 50 at a time. Picking a commit lists its files below, compared with its first parent; picking a file shows the diff. The branch box at the top picks whose history to show (local and remote branches; it only reads, the checkout stays as it is). `↓ 받을` lists the commits that are on the branch's upstream but not on the branch (what a pull would bring in) and `↑ 보낼` the commits not pushed yet. The viewer never fetches, so both are as of the last `git fetch` or `git pull`, whose time is shown under the buttons; a branch with no upstream has neither.
- **로컬 히스토리**: every `Edit`, `Write` or `NotebookEdit` Claude made in a session with this mod on, newest first, with the file's content before and after. Edits you make yourself in an editor are not recorded.
- **Diff**: before on the left, after on the right, changed blocks tinted (modified blue, added green, deleted gray) and joined by a ribbon in the middle; inside a modified line the changed words are darker. The two sides scroll together. `↑ 이전` / `↓ 다음` (Shift+F7 / F7) move between changes, the strip at the right edge marks where they are, and `공백 무시` compares lines without whitespace. Line endings (CRLF or LF) are never counted as a change. Files over 3 MB and binary files are not compared.
- **트리로 / 목록으로**: the button above a file list (변경점, and a commit's files) switches between one line per file and a folder tree like IntelliJ's. A folder that holds only one folder is joined with it on one line (`docs/2026-11/…`), each folder shows how many files are under it, and clicking a folder folds it.
- **설정** (top right): code font (any font installed on this computer), font size (9–28, the line height follows it) and theme (system, light or dark). Changes apply at once and are remembered on this computer; `기본값으로` puts them back.
- Drag the bar between the list and the diff to change the list's width.
- The viewer is a small Node server that listens on `127.0.0.1` only and answers only requests that carry a key made anew each time it starts; it runs `git` read commands, reads files and lists folder names for the folder picker, and changes nothing. It starts the first time the window is opened and ends with the session.
- Local history is kept outside the project, in `~/.claude/side-diff/history` on this computer, and is never sent anywhere. Each entry holds a copy of the file's text before and after, so files likely to hold secrets (`.env*`, `*.pem`, `*.key`, `credentials`, `.npmrc` and the like) and files over about 1 MB are not recorded. Entries older than `keepDays` are deleted when a session starts, and at most 2000 are kept.
- The viewer runs `git` in the folder you give it, with signature checks, external diff tools, the pager and the file-system monitor turned off. A repository can still name its own content filters in its git settings, which git runs when it compares files, so point the window only at folders you trust, as you would before running `git status` in them.
- Options (`/plugin` → side-diff): `recordHistory` (on; turn it off to stop keeping local history), `keepDays` (14).

`/side-diff-panel` opens or closes the pane.

## Install

Requires the `claude` CLI. Add the marketplace once:

```bash
claude plugin marketplace add zerg4452/tps-meter
```

Then install the ones you want:

```bash
claude plugin install tps-meter@kims-mods --scope user
```

```bash
claude plugin install subagent-panel@kims-mods --scope user
```

```bash
claude plugin install prompt-notes@kims-mods --scope user
```

```bash
claude plugin install matty-inbox@kims-mods --scope user
```

```bash
claude plugin install side-diff@kims-mods --scope user
```

They then load in every new session, including local sessions in the desktop app's Code tab.

## Update

```bash
claude plugin marketplace update kims-mods
```

```bash
claude plugin update tps-meter
```

```bash
claude plugin update subagent-panel
```

```bash
claude plugin update prompt-notes
```

```bash
claude plugin update matty-inbox
```

```bash
claude plugin update side-diff
```

Then run `/reload-plugins` in an open session, or start a new one.

## Uninstall

```bash
claude plugin uninstall tps-meter
```

```bash
claude plugin uninstall subagent-panel
```

```bash
claude plugin uninstall prompt-notes
```

```bash
claude plugin uninstall matty-inbox
```

```bash
claude plugin uninstall side-diff
```
