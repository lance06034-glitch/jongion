// AI가 낸 정답·해설 초안을 문항에 넣는다. 선생님이 넣은 정답은 절대 덮어쓰지 않고, 다르면 확인 표시만 남긴다.
import type { Question } from '../../shared/types.ts'
import { applyKey } from './answerkey.ts'

export interface AiSuggestion { answer: string; keywords: string[]; explanation: string; confident: boolean }

export const AI_FLAG = 'AI가 제안한 정답입니다. 확인해 주세요'
export const AI_UNSURE = 'AI도 확신하지 못한 정답입니다. 꼭 확인해 주세요'

export const hasAnswer = (q: Question) => !!(q.answer.correct?.length || q.answer.blanks?.length || q.answer.model || q.answer.rule)
const same = (a: Question['answer'], b: Question['answer']) =>
  JSON.stringify(a.correct ?? null) === JSON.stringify(b.correct ?? null) &&
  JSON.stringify((a.blanks ?? []).map(x => x.map(s => s.replace(/\s/g, '')))) === JSON.stringify((b.blanks ?? []).map(x => x.map(s => s.replace(/\s/g, ''))))

export function applySuggestion(q: Question, s: AiSuggestion): Question {
  const explain = q.explain?.trim() ? q.explain : s.explanation || undefined
  const flags = (q.flags ?? []).filter(f => f !== AI_FLAG && f !== AI_UNSURE && !f.startsWith('원본 정답과 AI 답'))
  if (!s.answer) return { ...q, explain, flags }
  const mine = applyKey({ ...q, answer: {} }, { raw: s.answer })
  if (mine.type === 'essay' && s.keywords.length) mine.answer = { ...mine.answer, keywords: s.keywords }
  if (!hasAnswer(q)) {
    // 정답이 정해지면 유형·선지 경고는 풀린다
    return { ...mine, explain, flags: [...flags.filter(f => !/유형|선지/.test(f)), s.confident ? AI_FLAG : AI_UNSURE] }
  }
  // 서술형 모범 답안은 표현이 달라도 되므로 대조하지 않는다
  const differs = q.type !== 'essay' && mine.type === q.type && q.answer.rule !== 'bonus' && !same(mine.answer, q.answer)
  return { ...q, explain, flags: differs ? [...flags, `원본 정답과 AI 답(${s.answer.replace(/\n/g, ', ')})이 다릅니다`] : flags }
}
