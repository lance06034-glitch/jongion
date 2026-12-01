// 시험 통계: 평균, 정답률, 변별도, 반응 분포, 신뢰도
import type { Question, Submission } from '../shared/types.ts'

export interface ItemStat { q: Question; rate: number; disc: number | null; counts: number[]; blank: number; pending: number; trap: number | null; seconds: number | null }
export interface ExamStat { n: number; mean: number; sd: number; max: number; min: number; median: number; alpha: number | null; bins: { from: number; to: number; names: string[] }[]; items: ItemStat[] }

const mean = (a: number[]) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0
const variance = (a: number[]) => { const m = mean(a); return a.length > 1 ? a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1) : 0 }

export function examStats(questions: Question[], subs: Submission[]): ExamStat {
  const scores = subs.map(s => s.score)
  const full = questions.reduce((n, q) => n + q.points, 0) || 1
  const sorted = [...scores].sort((a, b) => a - b)
  const n = subs.length

  // 신뢰도(크론바흐 알파)
  const matrix = questions.map(q => subs.map(s => s.marks[q.id]?.score ?? 0))
  const totalVar = variance(scores)
  const k = questions.length
  const alpha = n >= 5 && k >= 2 && totalVar > 0 ? (k / (k - 1)) * (1 - matrix.reduce((t, r) => t + variance(r), 0) / totalVar) : null

  const step = [1, 2, 5, 10, 20, 50, 100].find(v => full / v <= 10) ?? full / 10
  const bins = Array.from({ length: Math.ceil(full / step) }, (_, i) => ({ from: i * step, to: (i + 1) * step, names: [] as string[] }))
  for (const s of subs) bins[Math.min(bins.length - 1, Math.max(0, Math.floor(s.score / step + 1e-9)))]?.names.push(s.name)

  // 상·하위 27% 집단의 정답률 차이
  const ranked = [...subs].sort((a, b) => b.score - a.score)
  const g = Math.max(1, Math.round(n * 0.27))
  const items = questions.map<ItemStat>(q => {
    const ratio = (s: Submission) => (s.marks[q.id]?.score ?? 0) / (q.points || 1)
    const counts = Array.from({ length: q.type === 'choice' || q.type === 'ox' ? q.choices : 0 }, (_, i) => subs.filter(s => s.answers[q.id]?.c?.includes(i + 1)).length)
    const key = q.answer.correct ?? []
    const best = counts.reduce((m, c, i) => key.includes(i + 1) ? m : c > (m === null ? 0 : counts[m]) ? i : m, null as number | null)
    const keyCount = Math.max(0, ...key.map(x => counts[x - 1] ?? 0))
    const sec = subs.map(s => s.meta.seconds?.[q.id]).filter((v): v is number => v !== undefined)
    return {
      q, rate: n ? mean(subs.map(ratio)) : 0,
      disc: n >= 10 ? mean(ranked.slice(0, g).map(ratio)) - mean(ranked.slice(-g).map(ratio)) : null,
      counts, blank: subs.filter(s => s.marks[q.id]?.state === 'blank').length, pending: subs.filter(s => s.marks[q.id]?.state === 'pending').length,
      trap: key.length && best !== null && counts[best] > keyCount ? best + 1 : null,
      seconds: sec.length ? mean(sec) : null,
    }
  })
  return { n, mean: mean(scores), sd: Math.sqrt(variance(scores)), max: sorted[n - 1] ?? 0, min: sorted[0] ?? 0, median: n ? (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2 : 0, alpha, bins, items }
}

/** 동점은 같은 등수 */
export function ranks(subs: Submission[]): Map<string, number> {
  const sorted = [...subs].sort((a, b) => b.score - a.score)
  const out = new Map<string, number>()
  sorted.forEach((s, i) => out.set(s.id, i > 0 && sorted[i - 1].score === s.score ? out.get(sorted[i - 1].id)! : i + 1))
  return out
}
