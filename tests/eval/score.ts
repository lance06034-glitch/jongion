// 평가용: 앱이 만든 문항과 기준(검수한 결과)을 비교해 항목별로 맞힌 수를 센다.
import type { AnswerKey, Passage, QType, Question, Region } from '../../shared/types.ts'
import { QTYPE_LABEL } from '../../shared/types.ts'

/** 기준 문항. 없는 항목은 채점하지 않는다 */
export interface GoldQuestion {
  no: string
  type?: QType
  choices?: number
  points?: number
  answer?: AnswerKey
  regions?: Region[]
  /** 공통 지문 이름 ([4~5]) */
  passage?: string
}
export interface Gold {
  /** 사람이 검수한 기준이면 true. 앱이 만든 결과를 임시로 기준 삼았으면 false (바뀐 것만 알려 준다) */
  checked: boolean
  exam: string
  key?: string
  title?: string
  createdAt?: string
  questions: GoldQuestion[]
}

export const FIELDS = ['found', 'type', 'choices', 'points', 'answer', 'region', 'passage'] as const
export type Field = typeof FIELDS[number]
export const FIELD_LABEL: Record<Field, string> = { found: '문항 찾기', type: '유형', choices: '선지 수', points: '배점', answer: '정답', region: '그림 자리', passage: '공통 지문' }

/** 맞힌 수 / 채점한 수 */
export type Tally = Record<Field, { ok: number; all: number }>
export const emptyTally = (): Tally => Object.fromEntries(FIELDS.map(f => [f, { ok: 0, all: 0 }])) as Tally
export function addTally(a: Tally, b: Tally) { for (const f of FIELDS) { a[f].ok += b[f].ok; a[f].all += b[f].all } }

export interface CaseScore { tally: Tally; extra: number; errors: string[] }

export const normNo = (no: string) => no.normalize('NFKC').replace(/\s/g, '').replace(/서[·ㆍ‧]?논술형/, '서논술형')
const normText = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase()

/** 같은 쪽의 조각끼리 겹친 넓이 / 합친 넓이 */
export function regionIoU(a: Region[], b: Region[]): number {
  const area = (r: Region) => r.w * r.h
  let inter = 0
  for (const x of a) for (const y of b) {
    if (x.page !== y.page) continue
    const w = Math.min(x.x + x.w, y.x + y.w) - Math.max(x.x, y.x)
    const h = Math.min(x.y + x.h, y.y + y.h) - Math.max(x.y, y.y)
    if (w > 0 && h > 0) inter += w * h
  }
  const union = a.reduce((s, r) => s + area(r), 0) + b.reduce((s, r) => s + area(r), 0) - inter
  return union > 0 ? inter / union : 0
}

const hasAnswer = (a?: AnswerKey) => !!(a && (a.correct?.length || a.blanks?.length || a.model || a.rule === 'bonus'))

/** 정답이 같은가: 선택형은 번호, 단답형은 빈칸마다 인정 답이 하나라도 겹치는지, 서술형은 모범 답안 글 */
export function sameAnswer(gold: AnswerKey, got: AnswerKey): boolean {
  if (gold.rule === 'bonus') return got.rule === 'bonus'
  if (gold.correct?.length) return !!got.correct && [...gold.correct].sort().join() === [...got.correct].sort().join()
  if (gold.blanks?.length) {
    if (!got.blanks || got.blanks.length !== gold.blanks.length) return false
    return gold.blanks.every((opts, i) => opts.some(o => got.blanks![i].some(g => normText(g) === normText(o))))
  }
  if (gold.model) return !!got.model && normText(got.model) === normText(gold.model)
  return !hasAnswer(got)
}

const showAnswer = (a?: AnswerKey) => !a || !hasAnswer(a) ? '없음' : a.correct ? a.correct.join(',') + '번' : a.blanks ? a.blanks.map(b => b[0]).join(' / ') : a.model ? (a.model.length > 16 ? a.model.slice(0, 16) + '…' : a.model) : '모두 정답'

export function scoreCase(gold: Gold, got: { questions: Question[]; passages: Passage[] }): CaseScore {
  const tally = emptyTally(), errors: string[] = []
  const byNo = new Map(got.questions.map(q => [normNo(q.no), q]))
  const passageLabel = (q: Question) => got.passages.find(p => p.id === q.passageId)?.label.replace(/\s/g, '')
  const check = (f: Field, ok: boolean, no: string, msg: () => string) => {
    tally[f].all++
    if (ok) tally[f].ok++
    else errors.push(`${no}번 ${FIELD_LABEL[f]}: ${msg()}`)
  }
  for (const g of gold.questions) {
    const q = byNo.get(normNo(g.no))
    check('found', !!q, g.no, () => '찾지 못함')
    if (!q) continue
    if (g.type) check('type', q.type === g.type, g.no, () => `${QTYPE_LABEL[g.type!]}인데 ${QTYPE_LABEL[q.type]}`)
    if (g.type === 'choice' && g.choices) check('choices', q.choices === g.choices, g.no, () => `${g.choices}개인데 ${q.choices}개`)
    if (g.points) check('points', q.points === g.points, g.no, () => `${g.points}점인데 ${q.points}점`)
    if (hasAnswer(g.answer)) check('answer', sameAnswer(g.answer!, q.answer), g.no, () => `${showAnswer(g.answer)}인데 ${showAnswer(q.answer)}`)
    if (g.regions?.length) { const iou = regionIoU(g.regions, q.regions); check('region', iou >= 0.6, g.no, () => `겹침 ${Math.round(iou * 100)}%`) }
    if (g.passage) check('passage', passageLabel(q) === g.passage.replace(/\s/g, ''), g.no, () => `${g.passage}에 붙지 않음`)
  }
  const goldNos = new Set(gold.questions.map(g => normNo(g.no)))
  const extra = got.questions.filter(q => !goldNos.has(normNo(q.no))).length
  if (extra) errors.push(`기준에 없는 문항 ${extra}개 (${got.questions.filter(q => !goldNos.has(normNo(q.no))).map(q => q.no).join(', ')})`)
  return { tally, extra, errors }
}

/** 검수한 시험(또는 앱 결과) → 기준 */
export function goldFrom(questions: Question[], passages: Passage[], base: Omit<Gold, 'questions'>): Gold {
  return {
    ...base,
    questions: questions.map(q => ({
      no: q.no, type: q.type, choices: q.type === 'choice' ? q.choices : undefined, points: q.points || undefined,
      answer: hasAnswer(q.answer) ? q.answer : undefined, regions: q.regions.length ? q.regions : undefined,
      passage: passages.find(p => p.id === q.passageId)?.label,
    })),
  }
}
