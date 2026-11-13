// 실행: node --test plugins/side-diff/viewer/test
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blockKind, diffLines, diffSeq, diffWords, splitLines } from '../public/diff.js'

// 블록대로 before를 고치면 after가 나오는지 확인한다.
function patched(before, after, blocks) {
  const out = []
  let at = 0
  for (const block of blocks) {
    out.push(...before.slice(at, block.a1), ...after.slice(block.b1, block.b2))
    at = block.a2
  }

  return [...out, ...before.slice(at)]
}

test('같은 내용은 블록이 없다', () => {
  assert.deepEqual(diffLines(['a', 'b'], ['a', 'b']), [])
  assert.deepEqual(diffLines([], []), [])
})

test('수정·추가·삭제를 종류별 블록으로 나눈다', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f']
  const after = ['a', 'B', 'c', 'x', 'd', 'f']
  const blocks = diffLines(before, after)

  assert.deepEqual(blocks.map(blockKind), ['mod', 'ins', 'del'])
  assert.deepEqual(blocks, [
    { a1: 1, a2: 2, b1: 1, b2: 2 },
    { a1: 3, a2: 3, b1: 3, b2: 4 },
    { a1: 4, a2: 5, b1: 5, b2: 5 },
  ])
  assert.deepEqual(patched(before, after, blocks), after)
})

test('새 파일과 삭제된 파일은 블록 하나다', () => {
  assert.deepEqual(diffLines([], ['a', 'b']), [{ a1: 0, a2: 0, b1: 0, b2: 2 }])
  assert.deepEqual(diffLines(['a', 'b'], []), [{ a1: 0, a2: 2, b1: 0, b2: 0 }])
})

test('무작위 입력에서도 블록을 적용하면 결과가 같다', () => {
  let seed = 7
  const random = max => {
    seed = (seed * 1103515245 + 12345) % 2147483648

    return seed % max
  }
  for (let round = 0; round < 300; round++) {
    const before = Array.from({ length: random(40) }, () => String(random(6)))
    const after = Array.from({ length: random(40) }, () => String(random(6)))
    const blocks = diffSeq(before, after)

    assert.deepEqual(patched(before, after, blocks), after)
    for (const [index, block] of blocks.entries()) {
      assert.ok(block.a2 > block.a1 || block.b2 > block.b1)
      if (index > 0) assert.ok(block.a1 > blocks[index - 1].a2 && block.b1 > blocks[index - 1].b2)
    }
  }
})

test('차이가 상한을 넘으면 가운데를 한 블록으로 묶는다', () => {
  const before = ['same', ...Array.from({ length: 50 }, (_, i) => `a${i}`), 'end']
  const after = ['same', ...Array.from({ length: 60 }, (_, i) => `b${i}`), 'end']

  assert.deepEqual(diffSeq(before, after, 10), [{ a1: 1, a2: 51, b1: 1, b2: 61 }])
})

test('공백 무시를 켜면 들여쓰기만 바뀐 줄은 같다고 본다', () => {
  assert.equal(diffLines(['  a  b'], ['a b']).length, 1)
  assert.deepEqual(diffLines(['  a  b'], ['a b'], { ignoreSpace: true }), [])
})

test('줄 끝 문자는 떼고, 마지막 줄바꿈은 빈 줄로 세지 않는다', () => {
  assert.deepEqual(splitLines('a\r\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLines('a\n\nb'), ['a', '', 'b'])
  assert.deepEqual(splitLines(''), [])
})

test('수정된 줄에서 바뀐 단어의 글자 범위를 준다', () => {
  const found = diffWords('const total = count + 1', 'const total = amount + 1')

  assert.deepEqual(found, { before: [[14, 19]], after: [[14, 20]] })
})

test('거의 닮지 않은 줄은 단어 강조를 하지 않는다', () => {
  assert.equal(diffWords('return next(e)', '한글로 완전히 다른 문장입니다'), null)
  assert.equal(diffWords('same', 'same'), null)
})
