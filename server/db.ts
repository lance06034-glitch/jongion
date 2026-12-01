import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Assignment, ClassRoom, Exam, Submission } from '../shared/types.ts'
import { gradeAll } from '../shared/grade.ts'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA = process.env.JONGION_DATA ?? join(ROOT, 'data')
export const FILES = join(DATA, 'files')
mkdirSync(FILES, { recursive: true })

const db = new DatabaseSync(join(DATA, 'jongion.db'))
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS teachers (id TEXT PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, teacher_id TEXT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS classes (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS exams (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, exam_id TEXT, kind TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, exam_id TEXT NOT NULL, class_id TEXT, code TEXT UNIQUE NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS omr_layouts (assignment_id TEXT NOT NULL, v TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (assignment_id, v));
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, student_id TEXT, number TEXT NOT NULL, name TEXT NOT NULL,
  source TEXT NOT NULL, status TEXT NOT NULL, token TEXT, started_at INTEGER NOT NULL, submitted_at INTEGER,
  answers TEXT NOT NULL, marks TEXT NOT NULL, score REAL NOT NULL, max REAL NOT NULL, pending INTEGER NOT NULL, meta TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sub_asn ON submissions(assignment_id);
CREATE INDEX IF NOT EXISTS asn_exam ON assignments(exam_id);
CREATE INDEX IF NOT EXISTS asset_exam ON assets(exam_id);
`)

type P = string | number | null
export const all = <T = Record<string, any>>(sql: string, ...p: P[]) => db.prepare(sql).all(...p) as T[]
export const one = <T = Record<string, any>>(sql: string, ...p: P[]) => db.prepare(sql).get(...p) as T | undefined
export const run = (sql: string, ...p: P[]) => db.prepare(sql).run(...p)
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e }
}

export const newId = (bytes = 12) => randomBytes(bytes).toString('base64url')
/** 학생이 손으로 치는 코드: 헷갈리는 글자(0 O 1 I L)를 뺐다 */
export function newCode(len = 5): string {
  const abc = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
  return Array.from(randomBytes(len), b => abc[b % abc.length]).join('')
}

export function hashPass(p: string): string {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(p, salt, 32).toString('hex')}`
}
export function checkPass(p: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  return timingSafeEqual(scryptSync(p, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'))
}

// ---- 자주 쓰는 조회 ----
export function getExam(id: string): (Exam & { ownerId: string }) | null {
  const r = one('SELECT owner_id, data FROM exams WHERE id = ?', id)
  return r ? { ...JSON.parse(r.data), ownerId: r.owner_id } : null
}
export function saveExam(ownerId: string, exam: Exam) {
  const { ...clean } = exam as Exam & { ownerId?: string }
  delete clean.ownerId
  run('INSERT INTO exams (id, owner_id, data, updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
    exam.id, ownerId, JSON.stringify(clean), exam.updatedAt)
}
export function getClass(id: string | null): (ClassRoom & { ownerId: string }) | null {
  if (!id) return null
  const r = one('SELECT owner_id, data FROM classes WHERE id = ?', id)
  return r ? { ...JSON.parse(r.data), ownerId: r.owner_id } : null
}
const toAssignment = (r: Record<string, any>): Assignment & { ownerId: string } => {
  const cls = getClass(r.class_id)
  return { ...JSON.parse(r.data), id: r.id, examId: r.exam_id, classId: r.class_id, className: cls?.name ?? '', code: r.code, createdAt: r.created_at, ownerId: r.owner_id }
}
export function getAssignment(id: string) {
  const r = one('SELECT * FROM assignments WHERE id = ?', id)
  return r ? toAssignment(r) : null
}
export function getAssignmentByCode(code: string) {
  const r = one('SELECT * FROM assignments WHERE code = ?', code.toUpperCase())
  return r ? toAssignment(r) : null
}
export function listAssignments(examId: string) {
  return all('SELECT * FROM assignments WHERE exam_id = ? ORDER BY created_at', examId).map(toAssignment)
}
export function assignState(a: Assignment, now = Date.now()): 'before' | 'open' | 'closed' {
  if (a.closed || (a.closeAt && now >= a.closeAt)) return 'closed'
  if (a.openAt && now < a.openAt) return 'before'
  return 'open'
}

const toSubmission = (r: Record<string, any>): Submission => ({
  id: r.id, assignmentId: r.assignment_id, studentId: r.student_id, number: r.number, name: r.name,
  source: r.source, status: r.status, startedAt: r.started_at, submittedAt: r.submitted_at,
  answers: JSON.parse(r.answers), marks: JSON.parse(r.marks), score: r.score, max: r.max, pending: r.pending, meta: JSON.parse(r.meta),
})
export function getSubmission(id: string) {
  const r = one('SELECT * FROM submissions WHERE id = ?', id)
  return r ? toSubmission(r) : null
}
export function submissionToken(id: string): string | null {
  return one<{ token: string | null }>('SELECT token FROM submissions WHERE id = ?', id)?.token ?? null
}
export function listSubmissions(assignmentId: string) {
  return all('SELECT * FROM submissions WHERE assignment_id = ?', assignmentId).map(toSubmission)
}
export function saveSubmission(s: Submission, token?: string | null) {
  run(`INSERT INTO submissions (id, assignment_id, student_id, number, name, source, status, token, started_at, submitted_at, answers, marks, score, max, pending, meta)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET student_id=excluded.student_id, number=excluded.number, name=excluded.name, source=excluded.source, status=excluded.status,
         token=COALESCE(excluded.token, submissions.token), started_at=excluded.started_at, submitted_at=excluded.submitted_at, answers=excluded.answers,
         marks=excluded.marks, score=excluded.score, max=excluded.max, pending=excluded.pending, meta=excluded.meta`,
    s.id, s.assignmentId, s.studentId, s.number, s.name, s.source, s.status, token ?? null, s.startedAt, s.submittedAt,
    JSON.stringify(s.answers), JSON.stringify(s.marks), s.score, s.max, s.pending, JSON.stringify(s.meta))
}
export function regrade(s: Submission, exam: Exam): Submission {
  const g = gradeAll(exam, s.answers, s.marks)
  return { ...s, ...g }
}

/** 응시 마감 시각: 제한 시간과 종료 시각 중 빠른 쪽 */
export function deadlineOf(a: Assignment, s: Submission): number | null {
  const limits = [a.closeAt, a.minutes ? s.startedAt + a.minutes * 60_000 : null].filter((v): v is number => v !== null)
  return limits.length ? Math.min(...limits) : null
}

/** 시간이 지난 응시를 자동 제출 처리한다 */
export function finalizeExpired(a: Assignment, exam: Exam, s: Submission): Submission {
  if (s.status !== 'progress') return s
  const end = a.closed ? 0 : deadlineOf(a, s)
  if (end === null || Date.now() < end + 15_000) return s
  const done: Submission = { ...regrade(s, exam), status: 'submitted', submittedAt: Math.min(Date.now(), end || Date.now()) }
  saveSubmission(done)
  return done
}
