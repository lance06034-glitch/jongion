import type { AnswerValue, Answers, Exam, Mark, Marks, Question, Student, StudentQuestion } from './types.ts'

/** 띄어쓰기·전각·대소문자·끝 문장부호 차이를 무시하고 비교하기 위한 정규화 */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[“”‘’"'`]/g, '')
    .replace(/[∼～]/g, '~')
    .replace(/[.,;:]+$/g, '')
}

function asNumber(s: string): number | null {
  const t = s.replace(/,/g, '')
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null
}

export function textMatches(given: string, accepted: string): boolean {
  const a = normalizeText(given), b = normalizeText(accepted)
  if (!a || !b) return false
  if (a === b) return true
  const na = asNumber(a), nb = asNumber(b)
  return na !== null && nb !== null && Math.abs(na - nb) < 1e-9
}

const round = (n: number) => Math.round(n * 100) / 100

export function isBlank(a: AnswerValue | undefined): boolean {
  if (!a) return true
  return !(a.c?.length) && !(a.t?.some(s => s.trim())) && !(a.p?.length)
}

/** 정답이 아직 입력되지 않은 문항인가 (서술형은 사람이 채점하므로 해당 없음) */
export function needsKey(q: Question): boolean {
  if (q.answer.rule === 'bonus' || q.type === 'essay') return false
  if (q.type === 'choice' || q.type === 'ox') return !q.answer.correct?.length
  return !q.answer.blanks?.some(b => b.some(s => s.trim()))
}

export function gradeOne(q: Question, a: AnswerValue | undefined): Mark {
  const max = q.points
  const mark = (score: number, state: Mark['state']): Mark => ({ score: round(score), max, state, auto: true })
  if (q.answer.rule === 'bonus') return mark(max, 'correct')
  if (isBlank(a)) return mark(0, 'blank')
  if (q.type === 'essay') return mark(0, 'pending')
  if (needsKey(q)) return mark(0, 'pending')
  if (q.type === 'choice' || q.type === 'ox') {
    const key = new Set(q.answer.correct), given = new Set(a!.c ?? [])
    const ok = q.answer.rule === 'any'
      ? given.size > 0 && [...given].every(n => key.has(n))
      : given.size === key.size && [...given].every(n => key.has(n))
    return ok ? mark(max, 'correct') : mark(0, 'wrong')
  }
  const texts = a!.t ?? []
  if (!texts.some(s => s.trim())) return mark(0, 'pending') // 사진만 있으면 사람이 본다
  const blanks = (q.answer.blanks ?? []).filter(b => b.some(s => s.trim()))
  let hit = 0
  if (q.answer.anyOrder) {
    const left = [...blanks]
    for (const t of texts) {
      const i = left.findIndex(b => b.some(s => textMatches(t, s)))
      if (i >= 0) { hit++; left.splice(i, 1) }
    }
  } else {
    blanks.forEach((b, i) => { if (b.some(s => textMatches(texts[i] ?? '', s))) hit++ })
  }
  if (hit === blanks.length) return mark(max, 'correct')
  if (hit === 0) return mark(0, 'wrong')
  return mark(max * hit / blanks.length, 'partial')
}

/** 전체 채점. 교사가 손으로 준 점수(auto=false)는 그대로 둔다 */
export function gradeAll(exam: Pick<Exam, 'questions'>, answers: Answers, prev: Marks = {}) {
  const marks: Marks = {}
  let score = 0, max = 0, pending = 0
  for (const q of exam.questions) {
    const old = prev[q.id]
    let m: Mark
    if (old && !old.auto) {
      const s = Math.min(Math.max(old.score, 0), q.points)
      m = { ...old, max: q.points, score: s, state: s >= q.points ? 'correct' : s > 0 ? 'partial' : 'wrong' }
    } else {
      m = gradeOne(q, answers[q.id])
      if (old?.comment) m.comment = old.comment
    }
    marks[q.id] = m
    score += m.score
    max += q.points
    if (m.state === 'pending') pending++
  }
  return { marks, score: round(score), max: round(max), pending }
}

export function toStudentQuestion(q: Question): StudentQuestion {
  return {
    id: q.id, no: q.no, type: q.type, points: q.points, choices: q.choices,
    multi: q.type === 'choice' && (q.answer.rule ?? 'all') === 'all' && (q.answer.correct?.length ?? 0) > 1,
    blanks: q.type === 'short' ? Math.max(1, q.answer.blanks?.length ?? 1) : 0,
    image: q.image, html: q.html, choiceHtml: q.choiceHtml, passageId: q.passageId,
  }
}

/** 지문을 공유하는 문항은 묶은 채로, 씨앗값에 따라 문항 순서를 섞는다 */
export function shuffledOrder(questions: Question[], seed: string): string[] {
  const groups: string[][] = []
  let last: string | undefined
  for (const q of questions) {
    if (q.passageId && q.passageId === last) groups[groups.length - 1].push(q.id)
    else groups.push([q.id])
    last = q.passageId
  }
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  const rnd = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    h ^= h >>> 16
    return (h >>> 0) / 4294967296
  }
  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [groups[i], groups[j]] = [groups[j], groups[i]]
  }
  return groups.flat()
}

export const cleanName = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')
export const cleanNumber = (s: string) => s.normalize('NFKC').replace(/\D/g, '').replace(/^0+(?=\d)/, '')

export function findStudent(students: Student[], number: string, name: string): Student | undefined {
  return students.find(s => cleanNumber(s.number) === cleanNumber(number) && cleanName(s.name) === cleanName(name))
}
