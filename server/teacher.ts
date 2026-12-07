import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { writeFile, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from 'hono'
import type { Answers, Assignment, ClassRoom, Exam, ExamSummary, Marks, Source, Student, Submission } from '../shared/types.ts'
import { cleanName, cleanNumber, gradeAll, needsKey } from '../shared/grade.ts'
import {
  FILES, all, assignState, checkPass, finalizeExpired, getAssignment, getClass, getExam, getSubmission, hashPass, listAssignments,
  listSubmissions, newCode, newId, one, regrade, run, saveExam, saveSubmission, tx,
} from './db.ts'
import { capabilities, convert, ConvertError } from './convert.ts'
import { ParseError, STRUCT_EXTS, parseStructure } from './parse/index.ts'
import { cleanDocument, validEdits, type CleanFormat } from './parse/clean.ts'
import { lanUrls } from './net.ts'
import { AiError, GRADE_LIMIT, getAi, gradeAnswers, publicAi, setAi, suggest } from './ai.ts'

type Env = { Variables: { teacher: { id: string; name: string; login: string } } }
export const teacher = new Hono<Env>()

const COOKIE = 'jongion'
const DAY = 86_400_000
const bad = (c: Context, message: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 501 = 400) => c.json({ error: message }, status)

function isLoopback(c: Context): boolean {
  const addr: string = (c.env as any)?.incoming?.socket?.remoteAddress ?? ''
  const forwarded = c.req.header('x-forwarded-for') ?? c.req.header('cf-connecting-ip')
  return !forwarded && (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1')
}

const fails = new Map<string, { n: number; until: number }>()
function tooMany(key: string, limit = 8): boolean {
  const f = fails.get(key)
  return !!f && f.until > Date.now() && f.n >= limit
}
function countFail(key: string) {
  const f = fails.get(key)
  fails.set(key, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 10 * 60_000 })
}

function startSession(c: Context, id: string) {
  const token = newId(24)
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now())
  run('INSERT INTO sessions (token, teacher_id, expires_at) VALUES (?,?,?)', token, id, Date.now() + 30 * DAY)
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 30 * 86400 })
}

// ---- 로그인 ----
teacher.get('/me', c => {
  const token = getCookie(c, COOKIE)
  const t = token ? one('SELECT t.id, t.name, t.login FROM sessions s JOIN teachers t ON t.id = s.teacher_id WHERE s.token = ? AND s.expires_at > ?', token, Date.now()) : undefined
  const count = one<{ n: number }>('SELECT count(*) n FROM teachers')!.n
  return c.json({ teacher: t ?? null, needSetup: count === 0, canSignUp: isLoopback(c) })
})

teacher.post('/signup', async c => {
  if (!isLoopback(c)) return bad(c, '교사 계정은 프로그램이 실행 중인 PC에서만 만들 수 있습니다.', 403)
  const { name, login, password } = await c.req.json()
  if (!name?.trim() || !login?.trim()) return bad(c, '이름과 아이디를 입력해 주세요.')
  if (String(password ?? '').length < 6) return bad(c, '비밀번호는 6자 이상으로 정해 주세요.')
  if (one('SELECT 1 FROM teachers WHERE login = ?', login.trim())) return bad(c, '이미 있는 아이디입니다.', 409)
  const id = newId()
  run('INSERT INTO teachers (id, login, name, pass, created_at) VALUES (?,?,?,?,?)', id, login.trim(), name.trim(), hashPass(password), Date.now())
  startSession(c, id)
  return c.json({ ok: true })
})

teacher.post('/login', async c => {
  const { login, password } = await c.req.json()
  const key = 'login:' + String(login).slice(0, 60)
  if (tooMany(key)) return bad(c, '여러 번 틀려 잠시 막았습니다. 10분 뒤 다시 시도해 주세요.', 429)
  const t = one('SELECT id, pass FROM teachers WHERE login = ?', String(login ?? '').trim())
  if (!t || !checkPass(String(password ?? ''), t.pass)) { countFail(key); return bad(c, '아이디 또는 비밀번호가 맞지 않습니다.', 401) }
  fails.delete(key)
  startSession(c, t.id)
  return c.json({ ok: true })
})

teacher.post('/logout', c => {
  const token = getCookie(c, COOKIE)
  if (token) run('DELETE FROM sessions WHERE token = ?', token)
  deleteCookie(c, COOKIE, { path: '/' })
  return c.json({ ok: true })
})

// ---- 여기부터 로그인 필요 ----
teacher.use('*', async (c, next) => {
  const token = getCookie(c, COOKIE)
  const t = token ? one('SELECT t.id, t.name, t.login FROM sessions s JOIN teachers t ON t.id = s.teacher_id WHERE s.token = ? AND s.expires_at > ?', token, Date.now()) : undefined
  if (!t) return bad(c, '로그인이 필요합니다.', 401)
  c.set('teacher', t as any)
  await next()
})

const own = <T extends { ownerId: string }>(c: Context<Env>, x: T | null): T | null => x && x.ownerId === c.get('teacher').id ? x : null

teacher.get('/env', c => {
  const saved = one<{ value: string }>("SELECT value FROM settings WHERE key = 'baseUrl'")?.value ?? ''
  return c.json({ caps: capabilities(), urls: lanUrls(), baseUrl: saved })
})
teacher.put('/env', async c => {
  const { baseUrl } = await c.req.json()
  const v = String(baseUrl ?? '').trim().replace(/\/+$/, '')
  if (v && !/^https?:\/\/[^\s]+$/.test(v)) return bad(c, 'http:// 또는 https:// 로 시작하는 주소를 입력해 주세요.')
  run("INSERT INTO settings (key, value) VALUES ('baseUrl', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", v)
  return c.json({ ok: true })
})
teacher.put('/password', async c => {
  const { current, next } = await c.req.json()
  const t = one('SELECT pass FROM teachers WHERE id = ?', c.get('teacher').id)!
  if (!checkPass(String(current ?? ''), t.pass)) return bad(c, '현재 비밀번호가 맞지 않습니다.', 401)
  if (String(next ?? '').length < 6) return bad(c, '비밀번호는 6자 이상으로 정해 주세요.')
  run('UPDATE teachers SET pass = ? WHERE id = ?', hashPass(next), c.get('teacher').id)
  return c.json({ ok: true })
})

// ---- 문서 변환 ----
teacher.post('/convert', async c => {
  const ext = (c.req.query('ext') ?? '').toLowerCase()
  const to = c.req.query('to') === 'xlsx' ? 'xlsx' : 'pdf'
  const buf = new Uint8Array(await c.req.arrayBuffer())
  if (buf.length > 80_000_000) return bad(c, '파일이 80MB를 넘습니다.', 413)
  try {
    const out = await convert(buf, ext, to)
    return c.body(out as any, 200, { 'content-type': to === 'pdf' ? 'application/pdf' : 'application/octet-stream' })
  } catch (e) {
    if (e instanceof ConvertError) return bad(c, e.message, e.status)
    throw e
  }
})

// 원본 문서의 글자 구조(문단·표·글자색·자동 번호…) 읽기
teacher.post('/parse', async c => {
  const ext = (c.req.query('ext') ?? '').toLowerCase()
  if (!STRUCT_EXTS.includes(ext)) return bad(c, `.${ext} 파일은 글자 구조를 읽을 수 없습니다.`, 415)
  const buf = new Uint8Array(await c.req.arrayBuffer())
  if (buf.length > 80_000_000) return bad(c, '파일이 80MB를 넘습니다.', 413)
  try {
    return c.json(await parseStructure(buf, ext, b => convert(b, 'hwp', 'hwpx')))
  } catch (e) {
    if (e instanceof ConvertError) return bad(c, e.message, e.status)
    if (e instanceof ParseError) return bad(c, e.message, 415)
    console.warn('구조 읽기 실패', e)
    return bad(c, '문서의 글자 구조를 읽지 못했습니다.', 500)
  }
})

// 교사용 원본에서 정답 표시를 지운 학생용 원본을 만들어 PDF로 돌려준다
teacher.post('/clean', async c => {
  const form = await c.req.parseBody()
  const file = form.file, ext = String(form.ext ?? '').toLowerCase()
  if (!(file instanceof File)) return bad(c, '파일이 없습니다.')
  if (!['hwp', 'hwpx', 'docx', 'pptx'].includes(ext)) return bad(c, `.${ext} 파일은 학생용으로 바꿀 수 없습니다.`, 415)
  if (file.size > 80_000_000) return bad(c, '파일이 80MB를 넘습니다.', 413)
  let edits
  try { edits = validEdits(JSON.parse(String(form.edits ?? '[]'))) } catch { return bad(c, '고칠 목록이 올바르지 않습니다.') }
  try {
    let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer())
    let kind = ext as CleanFormat
    if (ext === 'hwp') { bytes = await convert(bytes, 'hwp', 'hwpx'); kind = 'hwpx' }
    const r = cleanDocument(bytes, kind, edits)
    if (!r.applied) return bad(c, '지울 정답 표시를 찾지 못했습니다.', 400)
    const pdf = await convert(r.bytes, kind, 'pdf')
    return c.body(pdf as any, 200, { 'content-type': 'application/pdf' })
  } catch (e) {
    if (e instanceof ConvertError) return bad(c, e.message, e.status)
    console.warn('학생용 원본 만들기 실패', e)
    return bad(c, '학생용 원본을 만들지 못했습니다.', 500)
  }
})

// ---- 파일 보관 ----
const MIME_OK = /^(image\/(png|jpeg|webp)|application\/pdf|application\/octet-stream)$/
teacher.post('/assets', async c => {
  const kind = c.req.query('kind') ?? 'crop'
  const examId = c.req.query('exam') ?? null
  const mime = c.req.header('content-type')?.split(';')[0] ?? 'application/octet-stream'
  if (!['crop', 'page', 'source', 'pdf', 'answer', 'key'].includes(kind) || !MIME_OK.test(mime)) return bad(c, '저장할 수 없는 파일입니다.', 415)
  const buf = new Uint8Array(await c.req.arrayBuffer())
  if (buf.length > 80_000_000) return bad(c, '파일이 80MB를 넘습니다.', 413)
  const id = newId(18)
  await writeFile(join(FILES, id), buf)
  run('INSERT INTO assets (id, owner_id, exam_id, kind, mime, name, created_at) VALUES (?,?,?,?,?,?,?)', id, c.get('teacher').id, examId, kind, mime, c.req.query('name') ?? null, Date.now())
  return c.json({ id })
})
teacher.get('/files/:id', async c => {
  const a = one('SELECT * FROM assets WHERE id = ? AND owner_id = ?', c.req.param('id'), c.get('teacher').id)
  if (!a) return bad(c, '파일이 없습니다.', 404)
  const buf = await readFile(join(FILES, a.id))
  const h: Record<string, string> = { 'content-type': a.mime, 'cache-control': 'private, max-age=31536000, immutable' }
  if (a.kind === 'source') h['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(a.name ?? 'file')}`
  return c.body(buf as any, 200, h)
})

// ---- AI 정답·해설 (선택 기능, 기본은 꺼짐) ----
teacher.get('/ai', c => c.json(publicAi(getAi(c.get('teacher').id))))
teacher.put('/ai', async c => {
  const id = c.get('teacher').id
  const b = await c.req.json() as { enabled?: unknown; key?: unknown }
  const cur = getAi(id)
  const next = { ...cur }
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled
  if (typeof b.key === 'string') {
    const key = b.key.trim()
    if (key.length > 400 || /\s/.test(key)) return bad(c, 'API 키 형식이 아닙니다. 복사한 키를 그대로 붙여 넣어 주세요.')
    next.key = key
  }
  setAi(id, next)
  return c.json(publicAi(next))
})
teacher.post('/ai/exams/:id/questions/:qid', async c => {
  const t = c.get('teacher')
  const exam = own(c, getExam(c.req.param('id')))
  if (!exam) return bad(c, '시험이 없습니다.', 404)
  const q = exam.questions.find(x => x.id === c.req.param('qid'))
  if (!q) return bad(c, '문항이 없습니다.', 404)
  try {
    return c.json(await suggest(getAi(t.id), t.id, exam, q))
  } catch (e) {
    if (e instanceof AiError) return c.json({ error: e.message }, e.status)
    console.warn('AI 정답·해설 실패', e)
    return bad(c, 'AI 정답·해설을 받지 못했습니다.', 500)
  }
})

// 학생 답 채점 제안: 화면이 답 글만 보낸다 (이름·번호 없음)
teacher.post('/ai/assignments/:id/questions/:qid/grade', async c => {
  const t = c.get('teacher')
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  const exam = getExam(a.examId)
  const q = exam?.questions.find(x => x.id === c.req.param('qid'))
  if (!exam || !q) return bad(c, '문항이 없습니다.', 404)
  const b = await c.req.json() as { items?: unknown }
  const items = Array.isArray(b.items) ? b.items.filter((x): x is { id: string; text: string } => !!x && typeof x.id === 'string' && typeof x.text === 'string') : []
  if (!items.length) return bad(c, '채점할 답이 없습니다.')
  if (items.length > GRADE_LIMIT.items) return bad(c, `한 번에 ${GRADE_LIMIT.items}개까지 보낼 수 있습니다.`)
  try {
    return c.json({ results: await gradeAnswers(getAi(t.id), t.id, exam, q, items) })
  } catch (e) {
    if (e instanceof AiError) return c.json({ error: e.message }, e.status)
    console.warn('AI 채점 제안 실패', e)
    return bad(c, 'AI 채점 제안을 받지 못했습니다.', 500)
  }
})

// ---- 학급 ----
teacher.get('/classes', c => {
  const rows = all('SELECT data FROM classes WHERE owner_id = ? ORDER BY created_at', c.get('teacher').id)
  return c.json(rows.map(r => JSON.parse(r.data)))
})
function fillStudents(list: Partial<Student>[]): Student[] {
  return list.filter(s => s.name?.trim()).map(s => ({
    id: s.id || newId(8), number: String(s.number ?? '').trim(), name: s.name!.trim(),
    pin: s.pin || String(1000 + Math.floor(Math.random() * 9000)), key: s.key || newId(8),
  }))
}
teacher.post('/classes', async c => {
  const b = await c.req.json()
  if (!b.name?.trim()) return bad(c, '학급 이름을 입력해 주세요.')
  const cls: ClassRoom = { id: newId(), name: b.name.trim(), students: fillStudents(b.students ?? []) }
  run('INSERT INTO classes (id, owner_id, data, created_at) VALUES (?,?,?,?)', cls.id, c.get('teacher').id, JSON.stringify(cls), Date.now())
  return c.json(cls)
})
teacher.put('/classes/:id', async c => {
  const cur = own(c, getClass(c.req.param('id')))
  if (!cur) return bad(c, '학급이 없습니다.', 404)
  const b = await c.req.json()
  const cls: ClassRoom = { id: cur.id, name: b.name?.trim() || cur.name, students: fillStudents(b.students ?? cur.students) }
  run('UPDATE classes SET data = ? WHERE id = ?', JSON.stringify(cls), cls.id)
  return c.json(cls)
})
teacher.delete('/classes/:id', c => {
  const cur = own(c, getClass(c.req.param('id')))
  if (!cur) return bad(c, '학급이 없습니다.', 404)
  const n = one<{ n: number }>('SELECT count(*) n FROM assignments WHERE class_id = ?', cur.id)!.n
  if (n) return bad(c, `이 학급에 배포한 시험이 ${n}개 있어 지울 수 없습니다. 배포를 먼저 삭제해 주세요.`, 409)
  run('DELETE FROM classes WHERE id = ?', cur.id)
  return c.json({ ok: true })
})
/** 학생별 누적 성적: 학급에 배포한 모든 시험의 점수 */
teacher.get('/classes/:id/history', c => {
  const cls = own(c, getClass(c.req.param('id')))
  if (!cls) return bad(c, '학급이 없습니다.', 404)
  const rows = all('SELECT a.id, a.exam_id, e.data exam FROM assignments a JOIN exams e ON e.id = a.exam_id WHERE a.class_id = ? ORDER BY a.created_at', cls.id)
  const tests = rows.map(r => {
    const exam = JSON.parse(r.exam) as Exam
    const subs = listSubmissions(r.id).filter(s => s.status === 'submitted')
    return {
      assignmentId: r.id, examId: r.exam_id, title: exam.title, max: exam.questions.reduce((n, q) => n + q.points, 0),
      scores: Object.fromEntries(subs.filter(s => s.studentId).map(s => [s.studentId!, { score: s.score, pending: s.pending }])),
    }
  })
  return c.json({ class: cls, tests })
})

// ---- 시험 ----
teacher.get('/exams', c => {
  const rows = all('SELECT data FROM exams WHERE owner_id = ? ORDER BY updated_at DESC', c.get('teacher').id)
  const list: ExamSummary[] = rows.map(r => {
    const e = JSON.parse(r.data) as Exam
    return {
      id: e.id, title: e.title, subject: e.subject, sourceName: e.sourceName, updatedAt: e.updatedAt,
      questionCount: e.questions.length, totalPoints: Math.round(e.questions.reduce((n, q) => n + q.points, 0) * 100) / 100,
      missingKeys: e.questions.filter(needsKey).length,
      assignments: listAssignments(e.id).map(a => {
        const s = one<{ n: number; p: number }>("SELECT count(*) n, COALESCE(sum(pending > 0),0) p FROM submissions WHERE assignment_id = ? AND status = 'submitted'", a.id)!
        return { id: a.id, className: a.className || a.title, code: a.code, state: assignState(a), submitted: s.n, pending: s.p, size: getClass(a.classId)?.students.length ?? 0 }
      }),
    }
  })
  return c.json(list)
})
teacher.post('/exams', async c => {
  const b = await c.req.json()
  const now = Date.now()
  const exam: Exam = {
    id: newId(), title: b.title?.trim() || '제목 없는 시험', subject: b.subject?.trim() ?? '', createdAt: now, updatedAt: now,
    sourceName: b.sourceName ?? '', sourceId: b.sourceId, pdfId: b.pdfId, pages: b.pages ?? [], questions: b.questions ?? [], passages: b.passages ?? [],
  }
  saveExam(c.get('teacher').id, exam)
  return c.json(exam)
})
teacher.get('/exams/:id', c => {
  const e = own(c, getExam(c.req.param('id')))
  return e ? c.json(e) : bad(c, '시험이 없습니다.', 404)
})
teacher.put('/exams/:id', async c => {
  const cur = own(c, getExam(c.req.param('id')))
  if (!cur) return bad(c, '시험이 없습니다.', 404)
  const b = await c.req.json()
  const exam: Exam = { ...cur, updatedAt: Date.now() }
  for (const k of ['title', 'subject', 'questions', 'passages', 'pages', 'sourceName', 'sourceId', 'pdfId', 'cleaned', 'keyId', 'keyName'] as const) if (b[k] !== undefined) (exam as any)[k] = b[k]
  let regraded = 0
  tx(() => {
    saveExam(cur.ownerId, exam)
    if (b.questions) for (const a of listAssignments(exam.id)) for (const s of listSubmissions(a.id)) {
      if (s.status !== 'submitted') continue
      saveSubmission(regrade(s, exam))
      regraded++
    }
  })
  return c.json({ exam, regraded })
})
teacher.post('/exams/:id/copy', c => {
  const cur = own(c, getExam(c.req.param('id')))
  if (!cur) return bad(c, '시험이 없습니다.', 404)
  const exam: Exam = { ...cur, id: newId(), title: cur.title + ' 사본', createdAt: Date.now(), updatedAt: Date.now() }
  saveExam(cur.ownerId, exam)
  return c.json(exam)
})
teacher.delete('/exams/:id', async c => {
  const cur = own(c, getExam(c.req.param('id')))
  if (!cur) return bad(c, '시험이 없습니다.', 404)
  // 사본이 같은 그림을 함께 쓸 수 있으므로, 다른 시험이 쓰는 파일은 남긴다
  const others = all('SELECT data FROM exams WHERE id <> ?', cur.id).map(r => r.data as string).join('\n')
  const assets = all<{ id: string }>('SELECT id FROM assets WHERE exam_id = ?', cur.id).filter(a => !others.includes(a.id))
  tx(() => {
    run('DELETE FROM submissions WHERE assignment_id IN (SELECT id FROM assignments WHERE exam_id = ?)', cur.id)
    run('DELETE FROM omr_layouts WHERE assignment_id IN (SELECT id FROM assignments WHERE exam_id = ?)', cur.id)
    run('DELETE FROM assignments WHERE exam_id = ?', cur.id)
    for (const a of assets) run('DELETE FROM assets WHERE id = ?', a.id)
    run('DELETE FROM exams WHERE id = ?', cur.id)
  })
  await Promise.all(assets.map(a => unlink(join(FILES, a.id)).catch(() => undefined)))
  return c.json({ ok: true })
})

// ---- 배포 ----
const DEFAULT: Omit<Assignment, 'id' | 'examId' | 'classId' | 'className' | 'code' | 'createdAt'> = {
  title: '', online: true, card: true, openAt: null, closeAt: null, closed: false, minutes: null, shuffle: false, requirePin: false, resultDetail: 'marks', resultWhen: 'closed',
}
function pickOptions(b: any, cur = DEFAULT) {
  const o: any = {}
  for (const k of Object.keys(DEFAULT)) o[k] = b[k] !== undefined ? b[k] : (cur as any)[k]
  return o as typeof DEFAULT
}
teacher.get('/exams/:id/assignments', c => {
  const e = own(c, getExam(c.req.param('id')))
  if (!e) return bad(c, '시험이 없습니다.', 404)
  return c.json(listAssignments(e.id).map(a => ({ ...a, state: assignState(a) })))
})
teacher.post('/exams/:id/assignments', async c => {
  const e = own(c, getExam(c.req.param('id')))
  if (!e) return bad(c, '시험이 없습니다.', 404)
  const b = await c.req.json()
  if (b.classId && !own(c, getClass(b.classId))) return bad(c, '학급이 없습니다.', 404)
  let code = newCode()
  while (one('SELECT 1 FROM assignments WHERE code = ?', code)) code = newCode()
  const id = newId()
  run('INSERT INTO assignments (id, owner_id, exam_id, class_id, code, data, created_at) VALUES (?,?,?,?,?,?,?)',
    id, c.get('teacher').id, e.id, b.classId ?? null, code, JSON.stringify(pickOptions(b)), Date.now())
  const a = getAssignment(id)!
  return c.json({ ...a, state: assignState(a) })
})
teacher.put('/assignments/:id', async c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  run('UPDATE assignments SET data = ? WHERE id = ?', JSON.stringify(pickOptions(await c.req.json(), a)), a.id)
  const next = getAssignment(a.id)!
  return c.json({ ...next, state: assignState(next) })
})
teacher.delete('/assignments/:id', c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  tx(() => {
    run('DELETE FROM submissions WHERE assignment_id = ?', a.id)
    run('DELETE FROM omr_layouts WHERE assignment_id = ?', a.id)
    run('DELETE FROM assignments WHERE id = ?', a.id)
  })
  return c.json({ ok: true })
})
/** 배포 하나의 전체 현황: 시험·명렬·제출 */
teacher.get('/assignments/:id', c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  const exam = getExam(a.examId)!
  const submissions = listSubmissions(a.id).map(s => finalizeExpired(a, exam, s))
  return c.json({ assignment: { ...a, state: assignState(a) }, exam, class: getClass(a.classId), submissions })
})
teacher.put('/assignments/:id/layout', async c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  const b = await c.req.json()
  run('INSERT INTO omr_layouts (assignment_id, v, data) VALUES (?,?,?) ON CONFLICT(assignment_id, v) DO NOTHING', a.id, String(b.v), JSON.stringify(b))
  return c.json({ ok: true })
})
teacher.get('/assignments/:id/layouts', c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  return c.json(all('SELECT data FROM omr_layouts WHERE assignment_id = ?', a.id).map(r => JSON.parse(r.data)))
})

/** 스캔·직접 입력으로 모은 답안을 한꺼번에 저장 */
teacher.post('/assignments/:id/bulk', async c => {
  const a = own(c, getAssignment(c.req.param('id')))
  if (!a) return bad(c, '배포가 없습니다.', 404)
  const exam = getExam(a.examId)!, cls = getClass(a.classId)
  const { items, overwrite } = await c.req.json() as { overwrite?: boolean; items: { studentId?: string; number?: string; name?: string; source: Source; answers: Answers; merge?: boolean; warn?: string[]; scans?: string[] }[] }
  const saved: string[] = [], conflicts: { number: string; name: string; source: Source }[] = []
  tx(() => {
    const subs = listSubmissions(a.id)
    for (const it of items) {
      const st = it.studentId ? cls?.students.find(s => s.id === it.studentId) : undefined
      const number = st?.number ?? String(it.number ?? ''), name = st?.name ?? String(it.name ?? '').trim()
      if (!st && !name && !number) continue
      const cur = subs.find(s => st ? s.studentId === st.id : !s.studentId && cleanNumber(s.number) === cleanNumber(number) && cleanName(s.name) === cleanName(name))
      if (cur && cur.source !== it.source && !overwrite) { conflicts.push({ number, name, source: cur.source }); continue }
      const answers = cur && it.merge && cur.source === it.source ? { ...cur.answers, ...it.answers } : it.answers
      // 답이 바뀐 문항은 손으로 준 점수를 풀고 다시 채점한다
      const keep: Marks = {}
      for (const [qid, m] of Object.entries(cur?.marks ?? {})) if (JSON.stringify(cur!.answers[qid]) === JSON.stringify(answers[qid])) keep[qid] = m
      const next: Submission = {
        id: cur?.id ?? newId(), assignmentId: a.id, studentId: st?.id ?? null, number, name, source: it.source, status: 'submitted',
        startedAt: cur?.startedAt ?? Date.now(), submittedAt: Date.now(), answers, marks: {}, score: 0, max: 0, pending: 0,
        meta: { ...(cur?.meta ?? {}), warn: it.warn ?? [], scans: [...new Set([...(it.merge ? cur?.meta.scans ?? [] : []), ...(it.scans ?? [])])] },
      }
      Object.assign(next, gradeAll(exam, answers, keep))
      saveSubmission(next)
      const i = subs.findIndex(s => s.id === next.id)
      if (i >= 0) subs[i] = next
      else subs.push(next)
      saved.push(next.id)
    }
  })
  return c.json({ saved: saved.length, conflicts })
})

// ---- 채점 ----
function ownSubmission(c: Context<Env>) {
  const s = getSubmission(c.req.param('id')!)
  const a = s && own(c, getAssignment(s.assignmentId))
  return s && a ? { s, a, exam: getExam(a.examId)! } : null
}
teacher.put('/submissions/:id/marks', async c => {
  const x = ownSubmission(c)
  if (!x) return bad(c, '답안이 없습니다.', 404)
  const { marks } = await c.req.json() as { marks: Record<string, { score?: number; comment?: string; auto?: boolean }> }
  const next = structuredClone(x.s.marks)
  for (const [qid, m] of Object.entries(marks)) {
    const q = x.exam.questions.find(q => q.id === qid)
    if (!q) continue
    if (m.auto) { delete next[qid]; continue }
    const cur = next[qid] ?? { score: 0, max: q.points, state: 'pending' as const, auto: true }
    if (m.score !== undefined) { cur.score = Math.min(Math.max(Number(m.score) || 0, 0), q.points); cur.auto = false }
    if (m.comment !== undefined) cur.comment = String(m.comment).slice(0, 1000)
    next[qid] = cur
  }
  const s = regrade({ ...x.s, marks: next }, x.exam)
  saveSubmission(s)
  return c.json(s)
})
teacher.put('/submissions/:id/answers', async c => {
  const x = ownSubmission(c)
  if (!x) return bad(c, '답안이 없습니다.', 404)
  const { answers } = await c.req.json() as { answers: Answers }
  const marks = { ...x.s.marks }
  for (const k of Object.keys(answers)) delete marks[k]
  const s = regrade({ ...x.s, answers: { ...x.s.answers, ...answers }, marks }, x.exam)
  saveSubmission(s)
  return c.json(s)
})
teacher.post('/submissions/:id/reopen', c => {
  const x = ownSubmission(c)
  if (!x) return bad(c, '답안이 없습니다.', 404)
  // 제한 시간이 있으면 지금부터 다시 잰다
  saveSubmission({ ...x.s, status: 'progress', submittedAt: null, startedAt: Date.now() })
  return c.json({ ok: true })
})
teacher.delete('/submissions/:id', c => {
  const x = ownSubmission(c)
  if (!x) return bad(c, '답안이 없습니다.', 404)
  run('DELETE FROM submissions WHERE id = ?', x.s.id)
  return c.json({ ok: true })
})
