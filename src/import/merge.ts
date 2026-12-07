// 원본 글자 구조에서 찾은 문항 초안(detect.ts)을 쪽 그림에서 자른 문항(segment.ts)과 합친다.
// 그림은 종이 모양 그대로, 글자·선지·정답·배점은 원본 문서에서 읽은 쪽을 믿는다.
import type { Passage, Question, Region } from '../../shared/types.ts'
import { applyKey } from './answerkey.ts'
import type { Detected, Draft } from './detect.ts'
import { readQuestionText } from './segment.ts'
import { esc, uid } from './textmode.ts'

export const SHOWN_FLAG = '정답 표시(빨간 글씨·밑줄 등)가 문제 그림에 보입니다'

const norm = (no: string) => no.replace(/\s/g, '').replace(/서[·ㆍ‧]?논술형/, '서논술형')
const isOx = (c: string[]) => c.length === 2 && /^(O|○|◯)$/i.test(c[0].trim()) && /^(X|×|✕|╳)$/i.test(c[1].trim())
const hasKey = (q: Question) => !!(q.answer.correct || q.answer.blanks || q.answer.model || q.answer.rule)
const toHtml = (s: string) => s.split('\n').filter(l => l.trim()).map(l => `<p>${esc(l)}</p>`).join('')

export interface MergeOutcome {
  questions: Question[]
  passages: Passage[]
  /** 원본 문서에서 채운 정답 수 */
  answers: number
  /** 정답 표시가 그림에 보이는 문항 수 */
  shown: number
  /** 쪽 그림이 아니라 원본 글자로 만든 문항 수 */
  textOnly: number
}

function typeOf(d: Draft) {
  const info = readQuestionText(d.text)
  let { type, choices } = info
  let flags = info.flags
  if (d.choices.length >= 2) {
    if (isOx(d.choices)) { type = 'ox'; choices = 2 } else { type = 'choice'; choices = d.choices.length }
    flags = flags.filter(f => !/선지|유형/.test(f))
  }
  return { type, choices, flags, points: d.points ?? info.points }
}

/** 초안 하나 → 문항. region이 있으면 그 자리를 잘라 그림으로 쓰고, 없으면 글로 보여 준다 */
export function draftToQuestion(d: Draft, passages: Passage[], region?: Region | Region[] | null): Question {
  const regions = Array.isArray(region) ? region : region ? [region] : []
  const t = typeOf(d)
  let q: Question = {
    id: uid(), no: d.no, type: t.type, points: t.points ?? 0, choices: t.choices, answer: {}, regions, text: d.text,
    html: region ? undefined : toHtml(d.stem || d.text),
    choiceHtml: !region && t.type === 'choice' && d.choices.length >= 2 ? d.choices.map(esc) : undefined,
    choiceText: d.choices.length >= 2 ? d.choices : undefined,
    passageId: d.passage !== null ? passages[d.passage]?.id : undefined,
    explain: d.explain, flags: t.flags,
  }
  if (d.answer) q = { ...applyKey(q, { raw: d.answer, explain: d.explain }), flags: t.flags.filter(f => !/유형/.test(f)) } // 정답이 유형을 정해 준다
  if (region && d.shown && d.answer) q.flags = [...(q.flags ?? []), SHOWN_FLAG]
  return q
}

/** 쪽 그림에서 자른 문항에 원본의 글자·선지·정답을 덧입힌다 */
function enrich(q: Question, d: Draft): Question {
  const t = typeOf(d)
  let next: Question = { ...q, text: d.text || q.text, choiceText: d.choices.length >= 2 ? d.choices : q.choiceText }
  if (d.choices.length >= 2) {
    next.type = t.type
    next.choices = t.choices
    next.flags = (q.flags ?? []).filter(f => !/선지|유형/.test(f))
  }
  if (!q.points && t.points) next.points = t.points
  if (d.answer) {
    const mine = applyKey({ ...next, answer: {} }, { raw: d.answer, explain: d.explain })
    if (!hasKey(q)) next = { ...mine, flags: (next.flags ?? []).filter(f => !/유형/.test(f)) }
    else if (JSON.stringify(mine.answer) !== JSON.stringify(q.answer)) next.flags = [...(next.flags ?? []), `원본의 정답 표시(${d.answer})와 정답표가 다릅니다`]
    if (d.shown) next.flags = [...(next.flags ?? []), SHOWN_FLAG]
  }
  if (d.explain && !next.explain) next.explain = d.explain
  return next
}

/**
 * layout: 쪽 그림에서 찾은 문항. 번호가 대부분 맞으면 덧입히고, 쪽 그림에서 못 찾은 문항은 글 문항으로 끼워 넣는다.
 * 쪽 그림에서 하나도 못 찾았으면 초안으로 모두 만든다 (슬라이드는 슬라이드 한 장을 그림으로).
 */
export function mergeDrafts(layout: { questions: Question[]; passages: Passage[] }, det: Detected | null, slideRegion?: (slide: number) => Region | null, opts: { cleaned?: boolean; regions?: (Region[] | null)[] } = {}): MergeOutcome {
  const { questions, passages } = layout
  const none: MergeOutcome = { questions, passages, answers: 0, shown: 0, textOnly: 0 }
  if (!det?.questions.length) return none
  // 학생용 원본으로 그림을 만들었으면 정답 표시는 그림에 없다
  const drafts = opts.cleaned ? det.questions.map(d => ({ ...d, shown: false })) : det.questions
  const byNo = new Map(drafts.map(d => [norm(d.no), d]))
  const matched = questions.filter(q => byNo.has(norm(q.no))).length

  if (questions.length && matched >= Math.max(1, Math.ceil(questions.length * 0.6))) {
    const out = questions.map(q => { const d = byNo.get(norm(q.no)); return d ? enrich(q, d) : q })
    let answers = out.filter((q, i) => hasKey(q) && !hasKey(questions[i])).length
    // 쪽 그림에서 놓친 문항: 원본 순서 자리에 글 문항으로 넣는다
    const have = new Set(questions.map(q => norm(q.no)))
    let textOnly = 0
    drafts.forEach((d, k) => {
      if (have.has(norm(d.no))) return
      const q = draftToQuestion(d, passages, slideRegion?.(d.slide) ?? null)
      if (!q.regions.length) q.flags = [...(q.flags ?? []), '쪽 그림에서 찾지 못해 글로 만들었습니다. 그림이 필요하면 시험지 위에서 영역을 지정해 주세요']
      const prev = drafts.slice(0, k).reverse().find(x => have.has(norm(x.no)))
      const at = prev ? out.findIndex(x => norm(x.no) === norm(prev.no)) + 1 : 0
      out.splice(at, 0, q)
      have.add(norm(d.no))
      if (hasKey(q)) answers++
      if (!q.regions.length) textOnly++
    })
    return { questions: out, passages, answers, shown: out.filter(q => q.flags?.includes(SHOWN_FLAG)).length, textOnly }
  }
  if (questions.length) return none

  const ps: Passage[] = det.passages.map(p => {
    const region = slideRegion?.(p.slide) ?? null
    return { id: uid(), label: p.label, regions: region ? [region] : [], text: p.text, html: region ? undefined : toHtml(p.text) }
  })
  const qs = drafts.map((d, k) => {
    const q = draftToQuestion(d, ps, opts.regions ? opts.regions[k] : slideRegion?.(d.slide) ?? null)
    if (opts.regions && !q.regions.length) q.flags = [...(q.flags ?? []), '쪽 그림에서 찾지 못해 글로 만들었습니다. 그림이 필요하면 시험지 위에서 영역을 지정해 주세요']
    return q
  })
  return { questions: qs, passages: ps, answers: qs.filter(hasKey).length, shown: qs.filter(q => q.flags?.includes(SHOWN_FLAG)).length, textOnly: qs.filter(q => !q.regions.length).length }
}
