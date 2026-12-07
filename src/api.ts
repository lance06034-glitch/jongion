import type { Answers, Assignment, AssignState, ClassRoom, Exam, ExamSummary, Source, Student, Submission } from '../shared/types.ts'
import type { OmrLayout } from '../shared/omr-layout.ts'
import type { Edit, StructDoc } from '../shared/blocks.ts'
import type { AiSuggestion } from './import/aikey.ts'

export interface AiInfo { enabled: boolean; hasKey: boolean; keyTail: string; model: string }
export interface AiGrade { id: string; score: number; verdict: 'correct' | 'partial' | 'wrong'; reason: string; accept: boolean; confident: boolean }

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response
  const raw = body instanceof Blob || body instanceof Uint8Array
  try {
    res = await fetch('/api' + path, {
      method, body: body === undefined ? undefined : raw ? body as BodyInit : JSON.stringify(body),
      headers: { ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    })
  } catch { throw new ApiError('서버에 연결할 수 없습니다. 네트워크를 확인해 주세요.', 0) }
  if (!res.ok) {
    let message = '요청을 처리하지 못했습니다.'
    try { message = (await res.json()).error ?? message } catch { /* 본문 없음 */ }
    throw new ApiError(message, res.status)
  }
  const type = res.headers.get('content-type') ?? ''
  return (type.includes('json') ? res.json() : res.arrayBuffer()) as Promise<T>
}

export type AssignmentX = Assignment & { state: AssignState }
export interface Desk { assignment: AssignmentX; exam: Exam; class: ClassRoom | null; submissions: Submission[] }
export interface BulkItem { studentId?: string; number?: string; name?: string; source: Source; answers: Answers; merge?: boolean; warn?: string[]; scans?: string[] }
export interface EnvInfo { caps: { hwp: boolean; word: boolean; excel: boolean; ppt: boolean }; urls: { name: string; url: string }[]; baseUrl: string }

export const api = {
  me: () => call<{ teacher: { id: string; name: string; login: string } | null; needSetup: boolean; canSignUp: boolean }>('GET', '/me'),
  signup: (b: { name: string; login: string; password: string }) => call('POST', '/signup', b),
  login: (b: { login: string; password: string }) => call('POST', '/login', b),
  logout: () => call('POST', '/logout', {}),
  password: (b: { current: string; next: string }) => call('PUT', '/password', b),
  env: () => call<EnvInfo>('GET', '/env'),
  setEnv: (baseUrl: string) => call('PUT', '/env', { baseUrl }),

  /** 교사용 원본에서 정답 표시를 지운 학생용 PDF */
  clean: async (file: Blob, ext: string, edits: Edit[]) => {
    const form = new FormData()
    form.set('file', file)
    form.set('ext', ext)
    form.set('edits', JSON.stringify(edits))
    const res = await fetch('/api/clean', { method: 'POST', body: form })
    if (!res.ok) throw new ApiError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? '학생용 원본을 만들지 못했습니다.', res.status)
    return new Uint8Array(await res.arrayBuffer())
  },
  ai: () => call<AiInfo>('GET', '/ai'),
  setAi: (b: { enabled?: boolean; key?: string }) => call<AiInfo>('PUT', '/ai', b),
  aiGrade: (assignmentId: string, questionId: string, items: { id: string; text: string }[]) => call<{ results: AiGrade[] }>('POST', `/ai/assignments/${assignmentId}/questions/${questionId}/grade`, { items }),
  aiSuggest: (examId: string, questionId: string) => call<AiSuggestion>('POST', `/ai/exams/${examId}/questions/${questionId}`, {}),
  parse: (file: Blob, ext: string) => call<StructDoc>('POST', `/parse?ext=${ext}`, file, { 'content-type': 'application/octet-stream' }),
  convert: async (file: Blob, ext: string, to: 'pdf' | 'xlsx') => new Uint8Array(await call<ArrayBuffer>('POST', `/convert?ext=${ext}&to=${to}`, file, { 'content-type': 'application/octet-stream' })),
  upload: (blob: Blob, kind: 'crop' | 'page' | 'source' | 'pdf' | 'answer' | 'key', examId?: string, name?: string) => {
    const q = new URLSearchParams({ kind })
    if (examId) q.set('exam', examId)
    if (name) q.set('name', name)
    const mime = /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(blob.type) ? blob.type : 'application/octet-stream'
    return call<{ id: string }>('POST', `/assets?${q}`, blob, { 'content-type': mime })
  },
  file: async (id: string) => new Uint8Array(await call<ArrayBuffer>('GET', `/files/${id}`)),

  exams: () => call<ExamSummary[]>('GET', '/exams'),
  exam: (id: string) => call<Exam>('GET', `/exams/${id}`),
  createExam: (b: Partial<Exam>) => call<Exam>('POST', '/exams', b),
  saveExam: (id: string, b: Partial<Exam>) => call<{ exam: Exam; regraded: number }>('PUT', `/exams/${id}`, b),
  copyExam: (id: string) => call<Exam>('POST', `/exams/${id}/copy`, {}),
  deleteExam: (id: string) => call('DELETE', `/exams/${id}`),

  classes: () => call<ClassRoom[]>('GET', '/classes'),
  createClass: (b: { name: string; students: Partial<Student>[] }) => call<ClassRoom>('POST', '/classes', b),
  saveClass: (id: string, b: { name?: string; students?: Partial<Student>[] }) => call<ClassRoom>('PUT', `/classes/${id}`, b),
  deleteClass: (id: string) => call('DELETE', `/classes/${id}`),
  history: (id: string) => call<{ class: ClassRoom; tests: { assignmentId: string; examId: string; title: string; max: number; scores: Record<string, { score: number; pending: number }> }[] }>('GET', `/classes/${id}/history`),

  assignments: (examId: string) => call<AssignmentX[]>('GET', `/exams/${examId}/assignments`),
  createAssignment: (examId: string, b: Partial<Assignment>) => call<AssignmentX>('POST', `/exams/${examId}/assignments`, b),
  saveAssignment: (id: string, b: Partial<Assignment>) => call<AssignmentX>('PUT', `/assignments/${id}`, b),
  deleteAssignment: (id: string) => call('DELETE', `/assignments/${id}`),
  desk: (id: string) => call<Desk>('GET', `/assignments/${id}`),
  saveLayout: (id: string, layout: OmrLayout) => call('PUT', `/assignments/${id}/layout`, layout),
  layouts: (id: string) => call<OmrLayout[]>('GET', `/assignments/${id}/layouts`),
  bulk: (id: string, items: BulkItem[], overwrite = false) => call<{ saved: number; conflicts: { number: string; name: string; source: Source }[] }>('POST', `/assignments/${id}/bulk`, { items, overwrite }),

  marks: (id: string, marks: Record<string, { score?: number; comment?: string; auto?: boolean }>) => call<Submission>('PUT', `/submissions/${id}/marks`, { marks }),
  answers: (id: string, answers: Answers) => call<Submission>('PUT', `/submissions/${id}/answers`, { answers }),
  reopen: (id: string) => call('POST', `/submissions/${id}/reopen`, {}),
  deleteSubmission: (id: string) => call('DELETE', `/submissions/${id}`),
}

// ---- 학생 ----
import type { ImageRef, Mark, QType, StudentQuestion } from '../shared/types.ts'
export interface JoinInfo { code: string; title: string; subject: string; className: string; state: AssignState; openAt: number | null; closeAt: number | null; minutes: number | null; online: boolean; card: boolean; count: number; total: number; roster: boolean; requirePin: boolean; me: { number: string; name: string } | null }
export interface TakeInfo { id: string; number: string; name: string; source: Source; status: 'progress' | 'submitted'; answers: Answers; title: string; subject: string; deadline: number | null; now: number; questions: StudentQuestion[]; passages: { id: string; label: string; image?: ImageRef; html?: string }[] }
export interface ResultItem { id: string; no: string; type: QType; points: number; mark?: Pick<Mark, 'score' | 'max' | 'state' | 'comment'>; mine?: { c?: number[]; t?: string[] }; image?: ImageRef; html?: string; choiceHtml?: string[]; explain?: string; answer?: { correct?: number[]; blanks?: string[]; rule?: string; model?: string } }
export interface ResultInfo { number: string; name: string; title: string; subject: string; submittedAt: number; answered: number; count: number; detail: 'none' | 'score' | 'marks' | 'full'; later?: boolean; score?: number; max?: number; pending?: number; items?: ResultItem[] }

const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
export const studentApi = {
  join: (code: string, k?: string | null) => call<JoinInfo>('GET', `/s/${encodeURIComponent(code)}${k ? '?k=' + encodeURIComponent(k) : ''}`),
  start: (code: string, b: { k?: string | null; number?: string; name?: string; pin?: string; mode: 'online' | 'card'; token?: string }) => call<{ id: string; token: string; done?: boolean }>('POST', `/s/${encodeURIComponent(code)}/start`, b),
  take: (id: string, t: string) => call<TakeInfo>('GET', `/s/sub/${id}`, undefined, bearer(t)),
  save: (id: string, t: string, b: { answers: Answers; leaves?: number; seconds?: Record<string, number> }) => call<{ ok: true; now: number }>('PUT', `/s/sub/${id}`, b, bearer(t)),
  submit: (id: string, t: string) => call('POST', `/s/sub/${id}/submit`, {}, bearer(t)),
  photo: (id: string, t: string, b: Blob) => call<{ id: string }>('POST', `/s/sub/${id}/photo`, b, { ...bearer(t), 'content-type': b.type || 'image/jpeg' }),
  result: (id: string, t: string) => call<ResultInfo>('GET', `/s/sub/${id}/result`, undefined, bearer(t)),
}
