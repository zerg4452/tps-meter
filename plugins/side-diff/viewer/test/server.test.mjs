import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'side-diff-test-'))
const mine = path.join(tmp, 'mine')
let child
let base
let token

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function commit(cwd, file, message) {
  fs.writeFileSync(path.join(cwd, file), `${message}\n`)
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-q', '-m', message)
}

async function api(name, query = {}, headers = { 'x-side-diff-token': token }) {
  const res = await fetch(`${base}/api/${name}?${new URLSearchParams(query)}`, { headers })

  return { status: res.status, body: await res.json() }
}

// 원격 저장소 하나와 그것을 받은 두 작업 폴더를 만든다. mine은 받을 커밋 2개, 보낼 커밋 1개인 상태다.
before(async () => {
  const remote = path.join(tmp, 'remote.git')
  const other = path.join(tmp, 'other')
  git(tmp, 'init', '-q', '--bare', '-b', 'main', remote)
  git(tmp, 'clone', '-q', remote, mine)
  git(mine, 'checkout', '-q', '-B', 'main')
  commit(mine, 'a.txt', 'first')
  git(mine, 'push', '-q', '-u', 'origin', 'main')
  git(tmp, 'clone', '-q', remote, other)
  commit(other, 'b.txt', 'remote one')
  commit(other, 'c.txt', 'remote two')
  git(other, 'push', '-q')
  commit(mine, 'd.txt', 'local only')
  git(mine, 'fetch', '-q')
  git(mine, 'branch', 'side')
  fs.mkdirSync(path.join(mine, 'sub', 'inner'), { recursive: true })

  child = spawn(process.execPath, [SERVER, 'serve', '--root', mine, '--history', path.join(tmp, 'history')], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const line = await new Promise((resolve, reject) => {
    let text = ''
    child.stdout.on('data', chunk => {
      text += chunk
      if (text.includes('\n')) resolve(text.split('\n')[0])
    })
    child.on('exit', () => reject(new Error('서버가 시작되지 않았습니다.')))
  })
  const started = JSON.parse(line)
  token = started.token
  base = `http://127.0.0.1:${started.port}`
})

after(() => {
  child?.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('브랜치 목록은 로컬·원격 브랜치와 현재 브랜치를 준다', async () => {
  const { body } = await api('branches')
  assert.equal(body.current, 'refs/heads/main')
  assert.deepEqual(
    body.branches.map(one => `${one.kind}:${one.name}`),
    ['local:main', 'local:side', 'remote:origin/main'],
  )
  assert.equal(body.branches[0].upstream, 'origin/main')
})

test('받을 커밋과 보낼 커밋을 나눠 준다', async () => {
  const { body } = await api('sync')
  assert.equal(body.upstream, 'origin/main')
  assert.equal(typeof body.fetchedAt, 'number')
  assert.deepEqual(
    body.incoming.commits.map(one => one.subject),
    ['remote two', 'remote one'],
  )
  assert.deepEqual(
    body.outgoing.commits.map(one => one.subject),
    ['local only'],
  )
})

test('업스트림이 없는 브랜치와 원격 브랜치는 받을·보낼 커밋이 없다', async () => {
  for (const ref of ['refs/heads/side', 'refs/remotes/origin/main']) {
    const { body } = await api('sync', { ref })
    assert.equal(body.upstream, null)
    assert.deepEqual(body.incoming.commits, [])
    assert.deepEqual(body.outgoing.commits, [])
  }
})

test('이력은 고른 브랜치의 커밋을 준다', async () => {
  const head = await api('log')
  assert.deepEqual(
    head.body.commits.map(one => one.subject),
    ['local only', 'first'],
  )
  const remote = await api('log', { ref: 'refs/remotes/origin/main' })
  assert.deepEqual(
    remote.body.commits.map(one => one.subject),
    ['remote two', 'remote one', 'first'],
  )
})

test('브랜치 이름이 아닌 값은 받지 않는다', async () => {
  for (const ref of ['--all', 'main', 'refs/heads/a..b', 'refs/heads/main@{u}', 'refs/tags/v1', 'refs/heads/a b', 'refs/heads/-x^']) {
    for (const name of ['log', 'sync']) {
      const { status } = await api(name, { ref })
      assert.equal(status, 400, `${name} ${ref}`)
    }
  }
  assert.equal((await api('log', { ref: 'refs/heads/none' })).status, 404)
})

test('폴더 목록은 하위 폴더만 준다', async () => {
  const { body } = await api('dirs', { dir: mine })
  assert.equal(body.dir, mine)
  assert.equal(body.parent, tmp)
  assert.deepEqual(
    body.entries.map(one => one.name),
    ['.git', 'sub'],
  )
  assert.equal(body.entries[1].path, path.join(mine, 'sub'))
  // 파일을 넘기면 그 파일이 든 폴더를 연다.
  assert.equal((await api('dirs', { dir: path.join(mine, 'a.txt') })).body.dir, mine)
})

test('폴더 목록은 전체 경로만 받고 접속 키를 확인한다', async () => {
  assert.equal((await api('dirs', { dir: 'sub' })).status, 400)
  assert.equal((await api('dirs', { dir: '\\\\server\\share' })).status, 400)
  assert.equal((await api('dirs', { dir: path.join(mine, 'none') })).status, 404)
  assert.equal((await api('dirs', { dir: mine }, {})).status, 401)
})
