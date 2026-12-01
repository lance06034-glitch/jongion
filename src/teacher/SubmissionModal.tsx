import { useState, type ReactNode } from 'react'
import { api } from '../api.ts'
import { SOURCE_LABEL, type Exam, type Submission } from '../../shared/types.ts'
import { Bubble, Modal, NumberInput, RedMark, answerLabel, choiceLabel, fmt, useToast, when } from '../ui.tsx'

/** 학생 한 명의 답안: 채점 표시, 점수·답 고치기 */
export function SubmissionModal({ exam, sub, onClose, onChanged, extra }: { exam: Exam; sub: Submission; onClose: () => void; onChanged: () => Promise<void>; extra?: ReactNode }) {
  const [s, setS] = useState(sub)
  const [edit, setEdit] = useState<string | null>(null)
  const [zoom, setZoom] = useState<string | null>(null)
  const toast = useToast()
  const apply = async (job: Promise<Submission>) => { try { setS(await job); await onChanged() } catch (e) { toast((e as Error).message, true) } }
  const done = s.status === 'submitted'
  return <Modal wide title={`${s.number} ${s.name}`} onClose={onClose} foot={extra}>
    <p className="hint">{SOURCE_LABEL[s.source]}{s.submittedAt ? `, ${when(s.submittedAt)} 제출` : ', 푸는 중'}{s.meta.leaves ? `, 화면 이탈 ${s.meta.leaves}회` : ''}</p>
    {done && <div className="bigscore"><b>{fmt(s.score)}</b><span>/ {fmt(s.max)}점{s.pending ? ` (채점 대기 ${s.pending})` : ''}</span></div>}
    {s.meta.scans && s.meta.scans.length > 0 && <div className="actions">{s.meta.scans.map((id, i) => <button key={id} type="button" className="textlink" onClick={() => setZoom(id)}>스캔한 답안지{s.meta.scans!.length > 1 ? ` ${i + 1}` : ''} 보기</button>)}</div>}
    {zoom && <img className="zoomimg" src={`/api/files/${zoom}`} alt="스캔한 답안지" onClick={() => setZoom(null)} />}
    <div className="answer-card">{exam.questions.map(q => {
      const m = s.marks[q.id], a = s.answers[q.id]
      return <div key={q.id} className="acard-row">
        {done && m ? <RedMark state={m.state} /> : <span />}
        <b>{q.no}</b>
        <span className="mine">
          {q.type === 'choice' || q.type === 'ox'
            ? edit === q.id ? <span className="bubbles">{Array.from({ length: q.choices }, (_, k) => k + 1).map(n => <Bubble key={n} size="s" on={!!a?.c?.includes(n)} label={choiceLabel(q.type, n)} onClick={() => apply(api.answers(s.id, { [q.id]: { ...a, c: a?.c?.includes(n) ? a.c.filter(x => x !== n) : [...(a?.c ?? []), n].sort() } }))} />)}</span> : answerLabel(q.type, a?.c)
            : a?.t?.filter(Boolean).join(' / ') || (a?.p?.length ? '' : '–')}
          {a?.p?.map(p => <img key={p} src={`/api/files/${p}`} alt="쓴 답" style={{ maxHeight: 60, display: 'block', cursor: 'zoom-in' }} onClick={() => setZoom(p)} />)}
          {done && m && m.state !== 'correct' && q.type !== 'essay' && <span className="keyed"> 정답 {q.type === 'short' ? q.answer.blanks?.map(b => b[0]).join(', ') || '없음' : answerLabel(q.type, q.answer.correct)}</span>}
          {(q.type === 'choice' || q.type === 'ox') && done && <button type="button" className="textlink" style={{ marginLeft: 8 }} onClick={() => setEdit(edit === q.id ? null : q.id)}>{edit === q.id ? '닫기' : '답 고치기'}</button>}
        </span>
        {done && m ? <span className="qpoints"><NumberInput label={`${q.no}번 점수`} value={m.score} max={q.points} onChange={v => apply(api.marks(s.id, { [q.id]: { score: v } }))} />/{fmt(q.points)}{!m.auto && <button type="button" className="textlink" title="자동 채점으로 되돌리기" onClick={() => apply(api.marks(s.id, { [q.id]: { auto: true } }))}>되돌리기</button>}</span> : <span />}
      </div>
    })}</div>
  </Modal>
}
