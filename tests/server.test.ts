// 서버를 빈 자료로 띄워 배포 → 응시 → 채점 흐름과 접근 제한을 확인한다
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 5297, base = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'jongion-test-'))
let server: ChildProcess
let cookie = ''

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], { cwd: join(import.meta.dirname, '..'), env: { ...process.env, PORT: String(PORT), JONGION_DATA: dir }, stdio: 'ignore' })
  for (let i = 0; i < 60; i++) { try { await fetch(base + '/api/me'); return } catch { await new Promise(r => setTimeout(r, 100)) } }
})
after(async () => {
  server.kill()
  await new Promise(r => setTimeout(r, 300))
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + '/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  const text = await r.text()
  return { status: r.status, body: text ? JSON.parse(text) : null, raw: text, cookie: r.headers.get('set-cookie') }
}
const teacher = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie })
const pupil = (m: string, p: string, token: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` })

const Q = (id: string, o: object) => ({ id, no: id, type: 'choice', points: 5, choices: 5, answer: { correct: [2], rule: 'all' }, regions: [], text: '비밀본문', html: '<p>문제</p>', ...o })
const questions = [Q('1', {}), Q('2', { type: 'ox', choices: 2, answer: { correct: [1], rule: 'all' } }), Q('3', { type: 'short', choices: 0, answer: { blanks: [['전도']] }, explain: '비밀해설' }), Q('4', { type: 'essay', points: 10, choices: 0, answer: { model: '비밀모범' } })]
let exam: any, cls: any, run: any

test('로그인하지 않으면 교사 기능을 쓸 수 없다', async () => {
  for (const [m, p] of [['GET', '/exams'], ['GET', '/classes'], ['POST', '/exams'], ['GET', '/env'], ['POST', '/convert?ext=hwp'], ['GET', '/files/abc'], ['POST', '/assets']] as const) assert.equal((await call(m, p, m === 'POST' ? {} : undefined)).status, 401, p)
})
test('계정은 이 PC에서만 만들 수 있다', async () => {
  const remote = await call('POST', '/signup', { name: 'x', login: 'x', password: 'abcdef' }, { 'x-forwarded-for': '1.2.3.4' })
  assert.equal(remote.status, 403)
  assert.equal((await call('POST', '/signup', { name: '가', login: 'a', password: '123' })).status, 400)
  const ok = await call('POST', '/signup', { name: '교사', login: 't', password: 'test-pass' })
  assert.equal(ok.status, 200)
  cookie = ok.cookie!.split(';')[0]
  assert.equal((await call('POST', '/login', { login: 't', password: 'wrong' })).status, 401)
})
test('다른 사이트에서 온 요청은 막는다', async () => {
  assert.equal((await call('POST', '/exams', { title: 'x' }, { cookie, origin: 'https://evil.example' })).status, 403)
})
test('시험·학급·배포를 만든다', async () => {
  exam = (await teacher('POST', '/exams', { title: '시험', questions })).body
  cls = (await teacher('POST', '/classes', { name: '1반', students: [{ number: '1', name: '김 하나' }, { number: '2', name: '이두리' }, { number: '3', name: '박세찬' }] })).body
  assert.equal(cls.students.length, 3)
  run = (await teacher('POST', `/exams/${exam.id}/assignments`, { classId: cls.id, resultDetail: 'full', resultWhen: 'now' })).body
  assert.match(run.code, /^[2-9A-HJKMNP-Z]{5}$/)
})
test('다른 교사는 내 자료를 볼 수 없다', async () => {
  const other = (await call('POST', '/signup', { name: '다른', login: 'u', password: 'test-pass' })).cookie!.split(';')[0]
  for (const p of [`/exams/${exam.id}`, `/assignments/${run.id}`, `/classes/${cls.id}/history`]) assert.equal((await call('GET', p, undefined, { cookie: other })).status, 404, p)
  assert.equal((await call('DELETE', `/exams/${exam.id}`, undefined, { cookie: other })).status, 404)
})

let sid = '', token = ''
test('학생이 들어와 풀고 제출한다: 정답은 새지 않는다', async () => {
  assert.equal((await call('GET', '/s/ZZZZZ')).status, 404)
  assert.equal((await call('POST', `/s/${run.code}/start`, { number: '1', name: '이두리', mode: 'online' })).status, 404)
  const s = await call('POST', `/s/${run.code}/start`, { number: '01', name: '김하나', mode: 'online' })
  assert.equal(s.status, 200)
  ;({ id: sid, token } = s.body)
  const take = await pupil('GET', `/s/sub/${sid}`, token)
  assert.equal(take.body.questions.length, 4)
  assert.ok(!/비밀|correct|blanks":\[\[|전도/.test(take.raw), take.raw)
  assert.equal((await pupil('GET', `/s/sub/${sid}`, 'bad')).status, 401)
  assert.equal((await pupil('GET', `/s/sub/${sid}/result`, token)).status, 409)
  await pupil('PUT', `/s/sub/${sid}`, token, { answers: { 1: { c: [2, 2, 99] }, 2: { c: [1] }, hack: { c: [1] } }, leaves: 2, seconds: { 1: 30 } })
  await pupil('PUT', `/s/sub/${sid}`, token, { answers: { 3: { t: [' 전 도 '] }, 4: { t: ['내 생각'], p: ['stolen-id'] } } })
  assert.equal((await pupil('POST', `/s/sub/${sid}/submit`, token)).status, 200)
  assert.equal((await pupil('PUT', `/s/sub/${sid}`, token, { answers: { 1: { c: [1] } } })).status, 409)
  const r = await pupil('GET', `/s/sub/${sid}/result`, token)
  assert.equal(r.body.score, 15)
  assert.equal(r.body.pending, 1)
  assert.equal((await call('POST', `/s/${run.code}/start`, { number: '1', name: '김하나', mode: 'online' })).status, 409)
})
test('다른 기기에서 이어서 풀면 앞 기기는 끊긴다', async () => {
  const a = (await call('POST', `/s/${run.code}/start`, { number: '2', name: '이두리', mode: 'online' })).body
  await pupil('PUT', `/s/sub/${a.id}`, a.token, { answers: { 1: { c: [3] } } })
  const b = (await call('POST', `/s/${run.code}/start`, { k: cls.students[1].key, mode: 'card' })).body
  assert.equal(b.id, a.id)
  assert.equal((await pupil('PUT', `/s/sub/${a.id}`, a.token, { answers: {} })).status, 401)
  const take = (await pupil('GET', `/s/sub/${b.id}`, b.token)).body
  assert.deepEqual(take.answers['1'], { c: [3] })
  assert.ok(take.questions.every((q: any) => !q.html && !q.image), '모바일 답안지에는 문제가 나가지 않는다')
})
test('교사가 서술형을 채점하고, 정답을 바꾸면 다시 채점된다', async () => {
  const m = (await teacher('PUT', `/submissions/${sid}/marks`, { marks: { 4: { score: 99, comment: '좋아요' } } })).body
  assert.equal(m.score, 25)
  const s = await teacher('PUT', `/exams/${exam.id}`, { questions: questions.map(q => q.id === '1' ? { ...q, answer: { correct: [4], rule: 'all' } } : q) })
  assert.equal(s.body.regraded, 1)
  const desk = (await teacher('GET', `/assignments/${run.id}`)).body
  const sub = desk.submissions.find((x: any) => x.id === sid)
  assert.equal(sub.score, 20)
  assert.equal(sub.marks['4'].score, 10)
  assert.equal(sub.meta.leaves, 2)
  assert.deepEqual(sub.answers['4'].p, [])
  assert.equal(sub.answers.hack, undefined)
})
test('스캔·직접 입력: 다른 방법으로 낸 답은 허락 없이 덮어쓰지 않는다', async () => {
  const items = [{ studentId: cls.students[0].id, source: 'omr', answers: { 1: { c: [4] } } }, { studentId: cls.students[2].id, source: 'omr', answers: { 1: { c: [4] }, 2: { c: [1] } }, merge: true }]
  const r = (await teacher('POST', `/assignments/${run.id}/bulk`, { items })).body
  assert.equal(r.saved, 1)
  assert.equal(r.conflicts.length, 1)
  // 두 번째 쪽을 나중에 스캔해도 첫 쪽 답이 남는다
  await teacher('POST', `/assignments/${run.id}/bulk`, { items: [{ studentId: cls.students[2].id, source: 'omr', answers: { 3: { t: ['전도'] } }, merge: true }] })
  const desk = (await teacher('GET', `/assignments/${run.id}`)).body
  assert.equal(desk.submissions.find((x: any) => x.studentId === cls.students[2].id).score, 15)
})
test('마감하면 새로 들어올 수 없고, 풀던 답은 제출된다', async () => {
  await teacher('PUT', `/assignments/${run.id}`, { closed: true, resultDetail: 'score' })
  const desk = (await teacher('GET', `/assignments/${run.id}`)).body
  assert.ok(desk.submissions.every((s: any) => s.status === 'submitted'))
  const r = (await pupil('GET', `/s/sub/${sid}/result`, token)).body
  assert.equal(r.detail, 'score')
  assert.equal(r.items.length, 0)
})
test('결과를 마감 뒤에 공개하면 그 전에는 점수가 나가지 않는다', async () => {
  const run2 = (await teacher('POST', `/exams/${exam.id}/assignments`, { classId: null, resultDetail: 'full', resultWhen: 'closed' })).body
  const s = (await call('POST', `/s/${run2.code}/start`, { number: '7', name: '손님', mode: 'online' })).body
  await pupil('POST', `/s/sub/${s.id}/submit`, s.token)
  const hidden = await pupil('GET', `/s/sub/${s.id}/result`, s.token)
  assert.equal(hidden.body.detail, 'none')
  assert.equal(hidden.body.score, undefined)
  await teacher('PUT', `/assignments/${run2.id}`, { closed: true })
  assert.equal((await pupil('GET', `/s/sub/${s.id}/result`, s.token)).body.max, 25)
})
test('확인번호를 여러 번 틀리면 막힌다', async () => {
  const run3 = (await teacher('POST', `/exams/${exam.id}/assignments`, { classId: cls.id, requirePin: true })).body
  const go = (pin: string) => call('POST', `/s/${run3.code}/start`, { number: '1', name: '김하나', pin, mode: 'online' })
  for (let i = 0; i < 6; i++) assert.equal((await go('xxxx')).status, 403)
  assert.equal((await go(cls.students[0].pin)).status, 429)
})
test('학급에 배포가 남아 있으면 지울 수 없고, 시험을 지우면 답안도 지워진다', async () => {
  assert.equal((await teacher('DELETE', `/classes/${cls.id}`)).status, 409)
  assert.equal((await teacher('DELETE', `/exams/${exam.id}`)).status, 200)
  assert.equal((await teacher('GET', `/assignments/${run.id}`)).status, 404)
  assert.equal((await teacher('DELETE', `/classes/${cls.id}`)).status, 200)
})
