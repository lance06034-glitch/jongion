// AI 정답·해설: 기본은 꺼짐, 켜고 키를 넣어야만 전송, 키는 화면으로 나가지 않음. 실제 AI 대신 이 PC 안의 가짜 응답 서버로 확인한다
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Question } from '../shared/types.ts'
import { AI_FLAG, AI_UNSURE, applySuggestion } from '../src/import/aikey.ts'

const PORT = 5298, MOCK = 5299, base = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'jongion-ai-'))
let server: ChildProcess, mock: Server, cookie = ''
const seen: { key: string; body: any }[] = []
let reply: { status: number; json: unknown } = { status: 200, json: null }

before(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', d => { raw += d })
    req.on('end', () => {
      seen.push({ key: String(req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '') ?? ''), body: JSON.parse(raw || '{}') })
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply.json))
    })
  }).listen(MOCK, '127.0.0.1')
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], {
    cwd: join(import.meta.dirname, '..'), stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), JONGION_DATA: dir, ANTHROPIC_BASE_URL: `http://127.0.0.1:${MOCK}` },
  })
  for (let i = 0; i < 60; i++) { try { await fetch(base + '/api/me'); break } catch { await new Promise(r => setTimeout(r, 100)) } }
})
after(async () => {
  server.kill()
  mock.close()
  await new Promise(r => setTimeout(r, 300))
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(base + '/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', cookie } })
  const text = await r.text()
  const set = r.headers.get('set-cookie')
  if (set) cookie = set.split(';')[0]
  return { status: r.status, body: text ? JSON.parse(text) : null, raw: text }
}
const message = (out: object) => ({
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 10, output_tokens: 10 },
})
const q = (o: Partial<Question>): Question => ({ id: 'q', no: '1', type: 'choice', points: 4, choices: 5, answer: {}, regions: [], text: '1. 열의 이동 방법이 나머지와 다른 하나는?', ...o })

test('AI는 기본이 꺼져 있고, 켜고 키를 넣어야만 AI 서비스로 보낸다. 키는 화면으로 다시 나가지 않는다', async () => {
  await call('POST', '/signup', { name: '교사', login: 't1', password: 'test-pass-1' })
  await call('POST', '/login', { login: 't1', password: 'test-pass-1' })
  const exam = (await call('POST', '/exams', { title: '과학', questions: [q({ id: 'a', choiceText: ['전도', '대류', '복사', '전도', '전도'] }), q({ id: 'b', no: '2', type: 'short', choices: 0, text: '2. 고체에서 열이 이동하는 방법을 쓰시오.' })] })).body

  assert.deepEqual((await call('GET', '/ai')).body, { enabled: false, hasKey: false, keyTail: '', model: 'claude-opus-5-5' })
  assert.equal((await call('POST', `/ai/exams/${exam.id}/questions/a`, {})).status, 403)
  await call('PUT', '/ai', { enabled: true })
  assert.equal((await call('POST', `/ai/exams/${exam.id}/questions/a`, {})).status, 400) // 키 없음
  assert.equal(seen.length, 0)

  const saved = await call('PUT', '/ai', { key: 'sk-test-secret-1234' })
  assert.equal(saved.body.hasKey, true)
  assert.equal(saved.body.keyTail, '1234')
  assert.ok(!saved.raw.includes('secret') && !(await call('GET', '/ai')).raw.includes('secret'))

  reply = { status: 200, json: message({ answer: '③', keywords: [], explanation: '복사는 물질 없이 열이 이동합니다.', confident: true }) }
  const r = await call('POST', `/ai/exams/${exam.id}/questions/a`, {})
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { answer: '③', keywords: [], explanation: '복사는 물질 없이 열이 이동합니다.', confident: true })
  const sent = seen[seen.length - 1]
  assert.equal(sent.key, 'sk-test-secret-1234')
  assert.equal(sent.body.model, 'claude-opus-5-5')
  assert.equal(sent.body.output_config.format.type, 'json_schema')
  const text = JSON.stringify(sent.body.messages)
  assert.ok(text.includes('열의 이동 방법') && text.includes('② 대류'))

  // 끄면 다시 아무것도 보내지 않는다 (저장한 키는 남는다)
  await call('PUT', '/ai', { enabled: false })
  const before = seen.length
  assert.equal((await call('POST', `/ai/exams/${exam.id}/questions/a`, {})).status, 403)
  assert.equal(seen.length, before)
  assert.equal((await call('GET', '/ai')).body.hasKey, true)

  // 키가 틀리면 알아듣기 쉬운 말로
  await call('PUT', '/ai', { enabled: true })
  reply = { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }
  const bad = await call('POST', `/ai/exams/${exam.id}/questions/b`, {})
  assert.equal(bad.status, 401)
  assert.match(bad.body.error, /API 키/)
})

test('AI 제안: 빈 정답은 채우고 확인 표시, 선생님 정답은 덮어쓰지 않고 다르면 알린다', () => {
  const filled = applySuggestion(q({ flags: ['선지를 찾지 못해 5지선다로 두었습니다'] }), { answer: '③', keywords: [], explanation: '해설', confident: true })
  assert.deepEqual(filled.answer.correct, [3])
  assert.equal(filled.explain, '해설')
  assert.deepEqual(filled.flags, [AI_FLAG])

  const kept = applySuggestion(q({ answer: { correct: [2], rule: 'all' }, explain: '선생님 해설' }), { answer: '③', keywords: [], explanation: 'AI 해설', confident: true })
  assert.deepEqual(kept.answer.correct, [2])
  assert.equal(kept.explain, '선생님 해설')
  assert.ok(kept.flags?.some(f => f.startsWith('원본 정답과 AI 답(③)')))

  const agree = applySuggestion(q({ answer: { correct: [3], rule: 'all' } }), { answer: '3', keywords: [], explanation: '해설', confident: true })
  assert.deepEqual(agree.flags, [])
  assert.equal(agree.explain, '해설')

  const essay = applySuggestion(q({ type: 'essay', choices: 0 }), { answer: '바다는 비열이 커서 천천히 데워진다.', keywords: ['비열', '기압'], explanation: '', confident: false })
  assert.equal(essay.answer.model, '바다는 비열이 커서 천천히 데워진다.')
  assert.deepEqual(essay.answer.keywords, ['비열', '기압'])
  assert.deepEqual(essay.flags, [AI_UNSURE])

  const short = applySuggestion(q({ type: 'short', choices: 0 }), { answer: '전도 | 열전도', keywords: [], explanation: '', confident: true })
  assert.deepEqual(short.answer.blanks, [['전도', '열전도']])
})

test('AI 채점 제안: 답 글만 A1, A2로 보내고, 점수는 배점 안으로, 정답 인정은 만점 단답형만', async () => {
  const exam = (await call('POST', '/exams', { title: '시공', questions: [
    q({ id: 's', no: '1', type: 'short', choices: 0, points: 5, text: '1. 보의 단부를 크게 한 부분은?', answer: { blanks: [['헌치']] } }),
    q({ id: 'e', no: '2', type: 'essay', choices: 0, points: 10, text: '2. 재료분리의 정의를 쓰시오.', answer: { model: '비중이 다른 재료가 섞이지 않고 분리되는 현상', keywords: ['비중', '분리'] } }),
    q({ id: 'c', no: '3', answer: { correct: [1], rule: 'all' } }),
  ] })).body
  const run = (await call('POST', `/exams/${exam.id}/assignments`, { title: '1반' })).body
  await call('PUT', '/ai', { enabled: true, key: 'sk-test-secret-1234' })

  reply = { status: 200, json: message({ results: [
    { item: 'A1', score: 5, reason: '정답과 같습니다.', accept: true, confident: true },
    { item: 'A2', score: 7, reason: '배점보다 큼', accept: true, confident: false },
    { item: 'A9', score: 5, reason: '없는 답', accept: false, confident: true },
  ] }) }
  const r = await call('POST', `/ai/assignments/${run.id}/questions/s/grade`, { items: [{ id: 'grp-헌치', text: '헌치' }, { id: 'grp-2', text: '헌치 보강' }] })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.results, [
    { id: 'grp-헌치', score: 5, verdict: 'correct', reason: '정답과 같습니다.', accept: true, confident: true },
    { id: 'grp-2', score: 5, verdict: 'correct', reason: '배점보다 큼', accept: true, confident: false },
  ])
  const sent = JSON.stringify(seen[seen.length - 1].body)
  assert.ok(sent.includes('A1: 헌치') && sent.includes('빈칸 1: 헌치') && !sent.includes('grp-'))

  reply = { status: 200, json: message({ results: [{ item: 'A1', score: 3.3, reason: '비중만 씀', accept: true, confident: true }] }) }
  const e = await call('POST', `/ai/assignments/${run.id}/questions/e/grade`, { items: [{ id: 'sub1', text: '비중 때문에 생긴다' }] })
  assert.deepEqual(e.body.results, [{ id: 'sub1', score: 3.5, verdict: 'partial', reason: '비중만 씀', accept: false, confident: true }])
  assert.ok(JSON.stringify(seen[seen.length - 1].body).includes('핵심어: 비중, 분리'))

  assert.equal((await call('POST', `/ai/assignments/${run.id}/questions/c/grade`, { items: [{ id: 'x', text: '1' }] })).status, 400)
  assert.equal((await call('POST', `/ai/assignments/${run.id}/questions/s/grade`, { items: Array.from({ length: 31 }, (_, k) => ({ id: String(k), text: 'a' })) })).status, 400)
  await call('PUT', '/ai', { enabled: false })
  assert.equal((await call('POST', `/ai/assignments/${run.id}/questions/s/grade`, { items: [{ id: 'x', text: '헌치' }] })).status, 403)
})
