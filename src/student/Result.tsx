import { studentApi } from '../api.ts'
import { Btn, Link, RedMark, Waiting, answerLabel, fmt, go, useLoad, when } from '../ui.tsx'
import { QuestionBody } from './QuestionBody.tsx'
import { ticketOf } from './Join.tsx'

export function Result({ id }: { id: string }) {
  const ticket = ticketOf(id)
  const { data: r, error, reload } = useLoad(() => ticket ? studentApi.result(id, ticket.token) : Promise.reject(new Error('이 기기에는 응시 정보가 없습니다. 시험 코드로 다시 들어와 주세요.')), [id])
  if (!r) return error ? <div className="gate"><div className="gate-card"><p>{error}</p>{ticket && <Btn kind="fill" onClick={() => go(`/take/${id}`)}>응시 화면으로</Btn>}<Link to="/s" className="textlink">코드 다시 입력</Link></div></div> : <Waiting />
  return <div className="donepage"><div className="done-card">
    <div><h1 style={{ fontSize: '1.35rem' }}>{r.title}</h1><p className="hint">{r.number && `${r.number}번 `}{r.name}, {when(r.submittedAt)} 제출</p></div>
    {r.detail === 'none' ? <>
      <p style={{ fontSize: '1.15rem', fontWeight: 700 }}>답안을 제출했습니다.</p>
      <p>{r.count}문항 가운데 {r.answered}문항에 답했습니다. {r.later ? '결과는 선생님이 시험을 마감하면 볼 수 있습니다.' : ''}</p>
      {r.later && <div><Btn onClick={reload}>결과가 나왔는지 확인</Btn></div>}
    </> : <>
      <div className="bigscore"><b>{fmt(r.score!)}</b><span>/ {fmt(r.max!)}점</span></div>
      {!!r.pending && <p className="notice">아직 선생님이 채점하지 않은 문항이 {r.pending}개 있어 점수가 달라질 수 있습니다.</p>}
      {r.items && r.items.length > 0 && <div>
        {r.items.map(it => <div className="result-item" key={it.id}>
          <div className="result-line">
            <RedMark state={it.mark?.state ?? 'blank'} />
            <b>{it.no}번</b>
            <span>내 답: {it.type === 'choice' || it.type === 'ox' ? answerLabel(it.type, it.mine?.c) : it.mine?.t?.filter(Boolean).join(', ') || '–'}</span>
            <span>{fmt(it.mark?.score ?? 0)}/{fmt(it.points)}</span>
          </div>
          {it.mark?.comment && <p className="explain">{it.mark.comment}</p>}
          {r.detail === 'full' && <details><summary>문제와 정답 보기</summary><div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
            <QuestionBody q={it} />
            <p><b>정답</b> {it.answer?.rule === 'bonus' ? '모두 정답' : it.answer?.correct?.length ? answerLabel(it.type, it.answer.correct) : it.answer?.blanks?.length ? it.answer.blanks.join(', ') : it.answer?.model || '선생님이 채점합니다'}</p>
            {it.explain && <p className="explain">{it.explain}</p>}
          </div></details>}
        </div>)}
      </div>}
    </>}
    <Link to="/s" className="textlink">다른 시험 들어가기</Link>
  </div></div>
}
