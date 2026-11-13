// 줄 단위·단어 단위 비교. 화면(app.js)과 테스트(node --test)가 함께 쓴다.

// 이보다 많은 줄이 서로 다르면 가운데를 통째로 하나의 변경으로 본다(메모리 상한).
const MAX_LINE_EDITS = 3000
const MAX_WORD_EDITS = 400
const MAX_WORD_TOKENS = 2000
// 두 줄이 이만큼도 닮지 않았으면 단어 강조 없이 줄 전체만 칠한다.
const MIN_SIMILARITY = 0.3

// 줄 끝 문자(CRLF/LF)는 비교에서 빼고, 마지막 줄바꿈은 빈 줄로 세지 않는다.
export function splitLines(text) {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()

  return lines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

// Myers 알고리즘으로 a[aLo..aHi)와 b[bLo..bHi)에서 바뀐 자리를 표시한다. 상한을 넘으면 false.
function mark(a, b, aLo, aHi, bLo, bHi, removed, added, maxEdits) {
  const n = aHi - aLo
  const m = bHi - bLo
  const max = Math.min(n + m, maxEdits)
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace = []

  for (let d = 0; d <= max; d++) {
    // 이번 단계 직전 상태 중 대각선 -d..d 구간만 남긴다.
    trace.push(v.slice(off - d, off + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[aLo + x] === b[bLo + y]) {
        x++
        y++
      }
      v[off + k] = x
      if (x < n || y < m) continue

      // 끝에 닿았으면 지나온 길을 거슬러 가며 삭제·추가를 표시한다.
      for (let step = d; step > 0; step--) {
        const prev = trace[step]
        const at = x - y
        const from = at === -step || (at !== step && prev[at - 1 + step] < prev[at + 1 + step]) ? at + 1 : at - 1
        const prevX = prev[from + step]
        const prevY = prevX - from
        while (x > prevX && y > prevY) {
          x--
          y--
        }
        if (x === prevX) added[bLo + --y] = 1
        else removed[aLo + --x] = 1
      }

      return true
    }
  }

  return false
}

// 두 배열의 차이를 블록 목록으로 준다. 블록은 a[a1..a2)가 b[b1..b2)로 바뀌었다는 뜻이다.
export function diffSeq(a, b, maxEdits = MAX_LINE_EDITS) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let aEnd = a.length
  let bEnd = b.length
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--
    bEnd--
  }
  if (aEnd === start && bEnd === start) return []

  const removed = new Uint8Array(a.length)
  const added = new Uint8Array(b.length)
  const isExact =
    aEnd > start && bEnd > start && mark(a, b, start, aEnd, start, bEnd, removed, added, maxEdits)
  if (!isExact) return [{ a1: start, a2: aEnd, b1: start, b2: bEnd }]

  const blocks = []
  let i = start
  let j = start
  while (i < aEnd || j < bEnd) {
    if (!removed[i] && !added[j]) {
      i++
      j++
      continue
    }
    const block = { a1: i, a2: i, b1: j, b2: j }
    while ((i < aEnd && removed[i]) || (j < bEnd && added[j])) {
      if (i < aEnd && removed[i]) i++
      else j++
    }
    block.a2 = i
    block.b2 = j
    blocks.push(block)
  }

  return blocks
}

function ids(lines, table, ignoreSpace) {
  return lines.map(line => {
    const key = ignoreSpace ? line.replace(/\s+/g, ' ').trim() : line
    let id = table.get(key)
    if (id === undefined) {
      id = table.size
      table.set(key, id)
    }

    return id
  })
}

export function diffLines(before, after, { ignoreSpace = false } = {}) {
  const table = new Map()

  return diffSeq(ids(before, table, ignoreSpace), ids(after, table, ignoreSpace))
}

export function blockKind(block) {
  if (block.a1 === block.a2) return 'ins'
  if (block.b1 === block.b2) return 'del'

  return 'mod'
}

function tokens(line) {
  const out = []
  for (const found of line.matchAll(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu)) {
    out.push({ text: found[0], at: found.index })
  }

  return out
}

function ranges(list, blocks, from, to) {
  const out = []
  for (const block of blocks) {
    if (block[from] === block[to]) continue
    const first = list[block[from]]
    const last = list[block[to] - 1]
    const range = [first.at, last.at + last.text.length]
    const prev = out[out.length - 1]
    if (prev !== undefined && prev[1] === range[0]) prev[1] = range[1]
    else out.push(range)
  }

  return out
}

// 수정된 한 줄에서 실제로 바뀐 글자 범위를 준다. 너무 다르거나 길면 null(줄 전체만 칠함).
export function diffWords(before, after) {
  if (before === after) return null
  const left = tokens(before)
  const right = tokens(after)
  if (left.length > MAX_WORD_TOKENS || right.length > MAX_WORD_TOKENS) return null
  const blocks = diffSeq(
    left.map(token => token.text),
    right.map(token => token.text),
    MAX_WORD_EDITS,
  )
  let changed = 0
  for (const block of blocks) {
    for (let i = block.a1; i < block.a2; i++) changed += left[i].text.length
  }
  const same = before.length - changed
  if (same / Math.max(before.length, after.length, 1) < MIN_SIMILARITY) return null

  return { before: ranges(left, blocks, 'a1', 'a2'), after: ranges(right, blocks, 'b1', 'b2') }
}
