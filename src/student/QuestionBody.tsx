import type { ImageRef } from '../../shared/types.ts'
import { CIRCLED } from '../../shared/types.ts'

/** 문항·지문 본문: 시험지에서 잘라 온 그림이거나, 글로 된 문제 */
export function QuestionBody({ q, zoom = 1, hideChoices }: { q: { image?: ImageRef; html?: string; choiceHtml?: string[]; no?: string }; zoom?: number; hideChoices?: boolean }) {
  if (q.image) {
    // 원본은 216dpi: 화면에서는 절반 크기가 종이와 비슷하다
    const natural = q.image.w / 1.75
    return <div className="paper-img"><img src={`/img/${q.image.id}`} width={q.image.w} height={q.image.h} alt={q.no ? `${q.no}번 문항` : '지문'} style={{ width: natural * zoom, maxWidth: zoom > 1 ? 'none' : '100%' }} draggable={false} /></div>
  }
  return <div className="paper-text" style={{ fontSize: `${1.06 * zoom}rem` }}>
    {q.html && <div dangerouslySetInnerHTML={{ __html: q.html }} />}
    {!hideChoices && q.choiceHtml && <ol className="paper-choices">{q.choiceHtml.map((c, i) => <li key={i}><span>{CIRCLED[i + 1]}</span><span dangerouslySetInnerHTML={{ __html: c }} /></li>)}</ol>}
  </div>
}
