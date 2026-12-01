import { useEffect, useState, type ReactNode } from 'react'
import QRCode from 'qrcode'
import { api, type Desk } from '../api.ts'
import { omrLayout, omrUrl } from '../../shared/omr-layout.ts'
import type { Exam, Question } from '../../shared/types.ts'
import { Btn, Waiting, fmt, useLoad } from '../ui.tsx'
import { QuestionBody } from '../student/QuestionBody.tsx'
import { OmrSheet } from './OmrSheet.tsx'
import './print.css'

export function Print({ kind, id, query }: { kind: string; id: string; query: URLSearchParams }) {
  const base = query.get('base') || location.origin
  if (kind === 'omr') return <OmrPrint id={id} base={base} blank={query.get('blank') === '1'} />
  if (kind === 'slips') return <Slips id={id} base={base} />
  if (kind === 'board') return <BoardView id={id} base={base} />
  if (kind === 'paper') return <PaperPrint id={id} base={base} run={query.get('a')} />
  if (kind === 'wrong') return <WrongPrint id={id} only={query.get('s')} />
  return <p>알 수 없는 인쇄물입니다.</p>
}

function Bar({ note, children }: { note: string; children?: ReactNode }) {
  return <div className="printbar"><Btn kind="fill" onClick={() => window.print()}>인쇄하기</Btn>{children}<span>{note}</span></div>
}

function OmrPrint({ id, base, blank }: { id: string; base: string; blank: boolean }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  const [qrs, setQrs] = useState<Map<string, string> | null>(null)
  const layout = data ? omrLayout(data.exam.questions) : null
  useEffect(() => {
    if (!data || !layout) return
    let off = false
    void (async () => {
      await api.saveLayout(id, layout) // 나중에 문항이 바뀌어도 이 인쇄본을 읽을 수 있게 좌표를 남긴다
      const who = blank || !data.class ? [null] : data.class.students
      const map = new Map<string, string>()
      for (const s of who) for (const p of layout.pages) map.set(`${s?.id ?? ''}:${p.page}`, await QRCode.toDataURL(omrUrl(base, data.assignment.code, s?.key ?? null, p.page, layout.v), { margin: 1, scale: 6, errorCorrectionLevel: 'M' }))
      if (!off) setQrs(map)
    })()
    return () => { off = true }
  }, [data?.assignment.id, layout?.v, base, blank]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!data || !layout || !qrs) return <Waiting error={error} onRetry={reload} />
  const who = blank || !data.class ? [null] : data.class.students
  return <div className="printroot">
    <Bar note={`${who.length * layout.pages.length}장. 인쇄 설정에서 용지 A4, 배율 100%(실제 크기), 여백 없음으로 두세요.`} />
    {who.map(s => layout.pages.map(p => <div className="a4" key={(s?.id ?? '') + p.page}>
      <OmrSheet page={p} total={layout.pages.length} qr={qrs.get(`${s?.id ?? ''}:${p.page}`)!} title={data.exam.title} className={data.assignment.className} code={data.assignment.code} student={s ?? undefined} />
    </div>))}
  </div>
}

function Slips({ id, base }: { id: string; base: string }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  const [qrs, setQrs] = useState<string[] | null>(null)
  useEffect(() => {
    if (data?.class) void Promise.all(data.class.students.map(s => QRCode.toDataURL(`${base}/s/${data.assignment.code}?k=${s.key}`, { margin: 1, scale: 5 }))).then(setQrs)
  }, [data, base])
  if (!data || !qrs) return <Waiting error={error} onRetry={reload} />
  return <div className="printroot">
    <Bar note="선을 따라 잘라 나눠 주세요. 남의 쪽지로 들어가지 않도록 본인에게만 줍니다." />
    <div className="a4 flow"><div className="slips">{data.class!.students.map((s, i) => <div className="slip" key={s.id}><img src={qrs[i]} alt="" /><div><b>{s.number}번 {s.name}</b><span>{data.exam.title}</span><span>코드 {data.assignment.code}</span><span>확인번호 {s.pin}</span></div></div>)}</div></div>
  </div>
}

function BoardView({ id, base }: { id: string; base: string }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  const [qr, setQr] = useState('')
  const url = data ? `${base}/s/${data.assignment.code}` : ''
  useEffect(() => { if (url) void QRCode.toDataURL(url, { margin: 1, scale: 16 }).then(setQr) }, [url])
  useEffect(() => { const t = setInterval(reload, 4000); return () => clearInterval(t) }, [reload])
  if (!data) return <Waiting error={error} onRetry={reload} />
  const done = data.submissions.filter(s => s.status === 'submitted').length, doing = data.submissions.length - done
  return <div className="boardview">
    <div><h1>{data.exam.title}</h1><p>휴대폰 카메라로 QR을 찍거나 아래 주소로 들어오세요.</p><p className="bv-url">{base.replace(/^https?:\/\//, '')}/s</p><p className="bv-code">{data.assignment.code}</p><p>제출 {done}명{data.class ? ` / ${data.class.students.length}명` : ''}{doing ? `, 응시 중 ${doing}명` : ''}</p></div>
    {qr && <img src={qr} alt="시험 QR" />}
  </div>
}

// ---------- 시험지 조판 ----------
function Blocks({ exam, list, answers }: { exam: Exam; list: Question[]; answers?: boolean }) {
  const shown = new Set<string>()
  return <>{list.map(q => {
    const p = q.passageId && !shown.has(q.passageId) ? exam.passages.find(x => x.id === q.passageId) : undefined
    if (p) shown.add(p.id)
    return <div key={q.id}>
      {p && <div className="pp-passage"><QuestionBody q={p} /></div>}
      <div className={`pp-q ${q.type === 'essay' ? 'essay' : ''}`}>
        {!q.image && <span className="pp-no">{q.no}.</span>}
        <QuestionBody q={q.image ? q : { ...q, html: `${q.html ?? ''}<span class="pp-pt"> [${fmt(q.points)}점]</span>` }} />
        {answers && q.type === 'essay' && <div className="pp-space" />}
      </div>
    </div>
  })}</>
}

function PaperPrint({ id, base, run }: { id: string; base: string; run: string | null }) {
  const { data: exam, error, reload } = useLoad(() => api.exam(id), [id])
  const { data: desk } = useLoad<Desk | null>(() => run ? api.desk(run) : Promise.resolve(null), [run])
  const [qr, setQr] = useState('')
  const [cols, setCols] = useState(2)
  useEffect(() => { if (desk) void QRCode.toDataURL(`${base}/s/${desk.assignment.code}`, { margin: 0, scale: 6 }).then(setQr) }, [desk, base])
  if (!exam) return <Waiting error={error} onRetry={reload} />
  return <div className="printroot">
    <Bar note="용지 A4, 배율 100%로 인쇄하세요."><Btn onClick={() => setCols(cols === 2 ? 1 : 2)}>{cols === 2 ? '1단으로' : '2단으로'}</Btn></Bar>
    <div className="a4 flow paper">
      <header className="pp-head"><div><h1>{exam.title}</h1><p>{exam.subject}</p></div><div className="pp-who">{'　'}학년{'　'}반{'　'}번<br />이름</div>{qr && <figure><img src={qr} alt="" /><figcaption>{desk?.assignment.code}</figcaption></figure>}</header>
      <div className="pp-cols" style={{ columnCount: cols }}><Blocks exam={exam} list={exam.questions} answers /></div>
    </div>
  </div>
}

/** 학생마다 틀린 문항만 모은 맞춤 오답지 */
function WrongPrint({ id, only }: { id: string; only: string | null }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  if (!data) return <Waiting error={error} onRetry={reload} />
  const sheets = data.submissions.filter(s => s.status === 'submitted' && (!only || s.id === only))
    .sort((a, b) => Number(a.number) - Number(b.number))
    .map(s => ({ s, list: data.exam.questions.filter(q => ['wrong', 'blank', 'partial'].includes(s.marks[q.id]?.state)) })).filter(x => x.list.length)
  return <div className="printroot">
    <Bar note={sheets.length ? `${sheets.length}명의 오답지입니다. 다 맞은 학생은 빠집니다.` : '틀린 문항이 있는 학생이 없습니다.'} />
    {sheets.map(({ s, list }) => <div className="a4 flow paper" key={s.id}>
      <header className="pp-head"><div><h1>{data.exam.title} 다시 풀기</h1><p>{s.number}번 {s.name}, 틀린 문항 {list.length}개</p></div><div className="pp-who">{fmt(s.score)} / {fmt(s.max)}점</div></header>
      <div className="pp-cols" style={{ columnCount: 2 }}><Blocks exam={data.exam} list={list} answers /></div>
    </div>)}
  </div>
}
