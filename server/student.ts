import { Hono } from 'hono'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from 'hono'
import type { Answers, Submission, Student } from '../shared/types.ts'
import { cleanName, cleanNumber, findStudent, shuffledOrder, toStudentQuestion } from '../shared/grade.ts'
import {
  FILES, assignState, deadlineOf, finalizeExpired, getAssignment, getAssignmentByCode, getClass, getExam, getSubmission, listSubmissions,
  newId, one, regrade, run, saveSubmission, submissionToken,
} from './db.ts'

export const student = new Hono()
const bad = (c: Context, message: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 = 400, extra: object = {}) => c.json({ error: message, ...extra }, status)

// 확인번호를 잇달아 틀리면 잠시 막는다
const pinFails = new Map<string, { n: number; until: number }>()

function context(code: string) {
  const a = getAssignmentByCode(code)
  if (!a) return null
  const exam = getExam(a.examId)
  return exam ? { a, exam, cls: getClass(a.classId) } : null
}

student.get('/:code', c => {
  const x = context(c.req.param('code'))
  if (!x) return bad(c, '시험 코드를 찾을 수 없습니다. 코드를 다시 확인해 주세요.', 404)
  const key = c.req.query('k')
  const who = key ? x.cls?.students.find(s => s.key === key) : undefined
  return c.json({
    code: x.a.code, title: x.exam.title, subject: x.exam.subject, className: x.cls?.name ?? '', state: assignState(x.a),
    openAt: x.a.openAt, closeAt: x.a.closeAt, minutes: x.a.minutes, online: x.a.online, card: x.a.card,
    count: x.exam.questions.length, total: x.exam.questions.reduce((n, q) => n + q.points, 0),
    roster: !!x.cls, requirePin: x.a.requirePin && !!x.cls, me: who ? { number: who.number, name: who.name } : null,
  })
})

student.post('/:code/start', async c => {
  const x = context(c.req.param('code'))
  if (!x) return bad(c, '시험 코드를 찾을 수 없습니다.', 404)
  const b = await c.req.json() as { k?: string; number?: string; name?: string; pin?: string; mode?: 'online' | 'card'; token?: string }
  const { a, exam, cls } = x
  const mode = b.mode === 'card' ? 'card' : 'online'
  if (mode === 'card' ? !a.card : !a.online) return bad(c, '선생님이 이 방식의 응시를 열지 않았습니다.', 403)

  let st: Student | undefined
  if (cls) {
    st = b.k ? cls.students.find(s => s.key === b.k) : findStudent(cls.students, b.number ?? '', b.name ?? '')
    if (!st) return bad(c, `${cls.name} 명렬에서 찾을 수 없습니다. 번호와 이름을 다시 확인해 주세요.`, 404)
    if (a.requirePin && !b.k) {
      const key = `${a.id}:${st.id}`, f = pinFails.get(key)
      if (f && f.until > Date.now() && f.n >= 6) return bad(c, '확인번호를 여러 번 틀렸습니다. 10분 뒤에 다시 하거나 선생님께 말해 주세요.', 429)
      if (String(b.pin ?? '') !== st.pin) {
        pinFails.set(key, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 600_000 })
        return bad(c, '확인번호가 맞지 않습니다.', 403)
      }
      pinFails.delete(key)
    }
  } else if (!b.name?.trim()) return bad(c, '이름을 입력해 주세요.')

  const number = st?.number ?? cleanNumber(b.number ?? ''), name = st?.name ?? b.name!.trim().slice(0, 30)
  let cur = listSubmissions(a.id).find(s => st ? s.studentId === st.id : !s.studentId && cleanNumber(s.number) === number && cleanName(s.name) === cleanName(name))
  if (cur) cur = finalizeExpired(a, exam, cur)
  if (cur?.status === 'submitted') {
    const mine = b.token && b.token === submissionToken(cur.id)
    if (mine) return c.json({ id: cur.id, token: b.token, done: true })
    // 개인 QR·확인번호로 본인임이 확인되면 결과를 다시 볼 수 있다
    if (st && (b.k || a.requirePin) && cur.source !== 'omr' && cur.source !== 'manual') {
      const token = submissionToken(cur.id) ?? newId(18)
      saveSubmission(cur, token)
      return c.json({ id: cur.id, token, done: true })
    }
    return bad(c, '이미 제출한 시험입니다. 다시 봐야 한다면 선생님께 말해 주세요.', 409)
  }
  const state = assignState(a)
  if (state === 'before') return bad(c, '아직 시작 시간이 되지 않았습니다.', 403)
  if (state === 'closed') return bad(c, '응시가 마감되었습니다.', 403)

  const token = newId(18)
  const sub: Submission = cur ?? {
    id: newId(), assignmentId: a.id, studentId: st?.id ?? null, number, name, source: mode, status: 'progress',
    startedAt: Date.now(), submittedAt: null, answers: {}, marks: {}, score: 0, max: 0, pending: 0, meta: {},
  }
  sub.source = mode
  if (a.shuffle && mode === 'online' && !sub.meta.order) sub.meta.order = shuffledOrder(exam.questions, sub.id)
  saveSubmission(sub, token)
  return c.json({ id: sub.id, token })
})

function auth(c: Context) {
  const s = getSubmission(c.req.param('id')!)
  const token = c.req.header('authorization')?.replace(/^Bearer /, '')
  if (!s || !token || submissionToken(s.id) !== token) return null
  const a = getAssignment(s.assignmentId)
  const exam = a && getExam(a.examId)
  return a && exam ? { s: finalizeExpired(a, exam, s), a, exam } : null
}

const gone = (c: Context) => bad(c, '다른 기기에서 다시 접속했거나 응시 정보가 사라졌습니다. 처음 화면에서 다시 들어와 주세요.', 401)

student.get('/sub/:id', c => {
  const x = auth(c)
  if (!x) return gone(c)
  const { s, a, exam } = x
  const by = new Map(exam.questions.map(q => [q.id, q]))
  const order = s.meta.order?.filter(id => by.has(id)) ?? []
  const ids = [...order, ...exam.questions.map(q => q.id).filter(id => !order.includes(id))]
  const card = s.source === 'card'
  return c.json({
    id: s.id, number: s.number, name: s.name, source: s.source, status: s.status, answers: s.answers,
    title: exam.title, subject: exam.subject, deadline: deadlineOf(a, s), now: Date.now(),
    questions: s.status === 'submitted' ? [] : ids.map(id => {
      const q = toStudentQuestion(by.get(id)!)
      return card ? { ...q, image: undefined, html: undefined, choiceHtml: undefined } : q
    }),
    passages: card || s.status === 'submitted' ? [] : exam.passages.map(p => ({ id: p.id, label: p.label, image: p.image, html: p.html })),
  })
})

function cleanAnswers(raw: any, ids: Set<string>, owned: (id: string) => boolean): Answers {
  const out: Answers = {}
  for (const [qid, v] of Object.entries(raw ?? {}) as [string, any][]) {
    if (!ids.has(qid) || !v || typeof v !== 'object') continue
    const a: Answers[string] = {}
    if (Array.isArray(v.c)) a.c = [...new Set<number>(v.c.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 10))].sort((x, y) => x - y)
    if (Array.isArray(v.t)) a.t = v.t.slice(0, 20).map((s: unknown) => String(s ?? '').slice(0, 5000))
    if (Array.isArray(v.p)) a.p = v.p.slice(0, 5).map(String).filter(owned)
    out[qid] = a
  }
  return out
}

student.put('/sub/:id', async c => {
  const x = auth(c)
  if (!x) return gone(c)
  if (x.s.status !== 'progress') return bad(c, '이미 제출되었습니다.', 409)
  const b = await c.req.json() as { answers?: unknown; leaves?: number; seconds?: Record<string, number> }
  const ids = new Set(x.exam.questions.map(q => q.id))
  const owned = (id: string) => !!one("SELECT 1 FROM assets WHERE id = ? AND kind = 'answer' AND name = ?", id, x.s.id)
  const answers = { ...x.s.answers, ...cleanAnswers(b.answers, ids, owned) }
  const meta = { ...x.s.meta }
  if (typeof b.leaves === 'number') meta.leaves = Math.max(meta.leaves ?? 0, Math.min(999, b.leaves))
  if (b.seconds) {
    meta.seconds = { ...meta.seconds }
    for (const [k, v] of Object.entries(b.seconds)) if (ids.has(k) && Number.isFinite(v)) meta.seconds[k] = Math.min(36000, Math.max(0, Math.round(Number(v))))
  }
  saveSubmission({ ...x.s, answers, meta })
  return c.json({ ok: true, now: Date.now() })
})

student.post('/sub/:id/submit', c => {
  const x = auth(c)
  if (!x) return gone(c)
  if (x.s.status === 'progress') saveSubmission({ ...regrade(x.s, x.exam), status: 'submitted', submittedAt: Date.now() })
  return c.json({ ok: true })
})

student.post('/sub/:id/photo', async c => {
  const x = auth(c)
  if (!x) return gone(c)
  if (x.s.status !== 'progress') return bad(c, '이미 제출되었습니다.', 409)
  const buf = new Uint8Array(await c.req.arrayBuffer())
  if (buf.length > 8_000_000) return bad(c, '사진이 8MB를 넘습니다.', 413)
  const jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50
  if (!jpg && !png) return bad(c, '사진 파일만 올릴 수 있습니다.', 415)
  const n = one<{ n: number }>("SELECT count(*) n FROM assets WHERE kind = 'answer' AND name = ?", x.s.id)!.n
  if (n >= 60) return bad(c, '사진을 더 올릴 수 없습니다.', 429)
  const id = newId(18)
  await writeFile(join(FILES, id), buf)
  run('INSERT INTO assets (id, owner_id, exam_id, kind, mime, name, created_at) VALUES (?,?,?,?,?,?,?)', id, x.exam.ownerId, x.exam.id, 'answer', jpg ? 'image/jpeg' : 'image/png', x.s.id, Date.now())
  return c.json({ id })
})

student.get('/sub/:id/photo/:pid', async c => {
  const s = getSubmission(c.req.param('id'))
  const token = c.req.query('t')
  if (!s || !token || submissionToken(s.id) !== token) return gone(c)
  const a = one("SELECT id, mime FROM assets WHERE id = ? AND kind = 'answer' AND name = ?", c.req.param('pid'), s.id)
  if (!a) return bad(c, '사진이 없습니다.', 404)
  return c.body(await readFile(join(FILES, a.id)) as any, 200, { 'content-type': a.mime, 'cache-control': 'private, max-age=86400' })
})

student.get('/sub/:id/result', c => {
  const x = auth(c)
  if (!x) return gone(c)
  const { s, a, exam } = x
  if (s.status !== 'submitted') return bad(c, '아직 제출하지 않았습니다.', 409)
  const base = { number: s.number, name: s.name, title: exam.title, subject: exam.subject, submittedAt: s.submittedAt, answered: Object.values(s.answers).filter(v => v.c?.length || v.t?.some(t => t.trim()) || v.p?.length).length, count: exam.questions.length }
  const shown = a.resultDetail !== 'none' && (a.resultWhen === 'now' || assignState(a) === 'closed')
  if (!shown) return c.json({ ...base, detail: 'none', later: a.resultDetail !== 'none' })
  const detail = a.resultDetail
  return c.json({
    ...base, detail, score: s.score, max: s.max, pending: s.pending,
    items: detail === 'score' ? [] : exam.questions.map(q => {
      const m = s.marks[q.id], mine = s.answers[q.id]
      const item: any = { id: q.id, no: q.no, type: q.type, points: q.points, mark: m && { score: m.score, max: m.max, state: m.state, comment: m.comment }, mine: mine && { c: mine.c, t: mine.t } }
      if (detail === 'full') {
        item.image = q.image; item.html = q.html; item.choiceHtml = q.choiceHtml; item.explain = q.explain
        item.answer = { correct: q.answer.correct, blanks: q.answer.blanks?.map(b => b[0] ?? ''), rule: q.answer.rule, model: q.answer.model }
      }
      return item
    }),
  })
})
