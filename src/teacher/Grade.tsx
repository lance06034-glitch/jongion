import { useMemo, useState } from 'react'
import { api, type AiGrade, type AiInfo, type ApiError, type Desk } from '../api.ts'
import { QTYPE_LABEL, type Question, type Submission } from '../../shared/types.ts'
import { normalizeText } from '../../shared/grade.ts'
import { Btn, Check, Empty, Modal, NumberInput, RedMark, answerLabel, fmt, useAsk, useLoad, useToast, Waiting } from '../ui.tsx'
import { QuestionBody } from '../student/QuestionBody.tsx'

export function Grade({ id, onExamChange }: { id: string; onExamChange: () => Promise<void> }) {
  const { data, error, reload, set } = useLoad(() => api.desk(id), [id])
  const ai = useLoad(api.ai, [])
  const [sel, setSel] = useState<string | null>(null)
  if (!data) return <Waiting error={error} onRetry={reload} />
  const subs = data.submissions.filter(s => s.status === 'submitted').sort((a, b) => Number(a.number) - Number(b.number))
  const count = (q: Question) => subs.filter(s => s.marks[q.id]?.state === 'pending').length
  const list = data.exam.questions.filter(q => q.type === 'short' || q.type === 'essay' || count(q) > 0)
  if (!list.length) return <Empty title="직접 채점할 문항이 없습니다"><p>선택형과 OX는 정답에 따라 자동으로 채점됩니다.</p></Empty>
  if (!subs.length) return <Empty title="아직 제출한 학생이 없습니다" />
  const q = list.find(x => x.id === sel) ?? list.find(x => count(x) > 0) ?? list[0]
  const put = (s: Submission) => set(d => d && { ...d, submissions: d.submissions.map(x => x.id === s.id ? s : x) })
  return <div className="grade">
    <nav className="gnav" aria-label="채점할 문항">{list.map(x => <button key={x.id} type="button" className={x.id === q.id ? 'on' : ''} aria-current={x.id === q.id} onClick={() => setSel(x.id)}><span>{x.no} <small>{QTYPE_LABEL[x.type]}</small></span>{count(x) ? <em>{count(x)}</em> : <small>완료</small>}</button>)}</nav>
    <Panel key={q.id} q={q} desk={data} subs={subs} put={put} ai={ai.data?.enabled ? ai.data : null} reload={async () => { await reload(); await onExamChange() }} />
  </div>
}

interface Group { key: string; text: string; list: Submission[] }

function Panel({ q, desk, subs, put, reload, ai }: { q: Question; desk: Desk; subs: Submission[]; put: (s: Submission) => void; reload: () => Promise<void>; ai: AiInfo | null }) {
  const [onlyPending, setOnly] = useState(false)
  const [sugg, setSugg] = useState<Map<string, AiGrade>>(new Map())
  const [aiBusy, setAiBusy] = useState('')
  const [zoom, setZoom] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast(), ask = useAsk()
  const passage = desk.exam.passages.find(p => p.id === q.passageId)

  // 단답형은 같은 답끼리 묶어 한 번에 채점한다. 사진 답과 서술형은 한 명씩
  const groups = useMemo<Group[]>(() => {
    const map = new Map<string, Group>()
    for (const s of subs) {
      const a = s.answers[q.id]
      const text = a?.t?.map(t => t.trim()).filter(Boolean).join(' / ') ?? ''
      const solo = q.type === 'essay' || (!text && !!a?.p?.length)
      const key = solo ? s.id : text ? a!.t!.map(normalizeText).join('/') : ''
      const g = map.get(key) ?? { key, text, list: [] }
      g.list.push(s)
      map.set(key, g)
    }
    const rank = (g: Group) => g.list.some(s => s.marks[q.id]?.state === 'pending') ? 0 : g.key === '' ? 2 : 1
    return [...map.values()].sort((a, b) => q.type === 'essay' ? 0 : rank(a) - rank(b) || b.list.length - a.list.length)
  }, [subs, q])
  const shown = onlyPending ? groups.filter(g => g.list.some(s => s.marks[q.id]?.state === 'pending')) : groups

  const score = async (g: Group, value: number) => {
    setBusy(true)
    try { for (const s of g.list) put(await api.marks(s.id, { [q.id]: { score: value } })) } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  const undo = async (g: Group) => { try { for (const s of g.list) put(await api.marks(s.id, { [q.id]: { auto: true } })) } catch (e) { toast((e as Error).message, true) } }
  const comment = async (s: Submission, text: string) => { try { put(await api.marks(s.id, { [q.id]: { comment: text } })) } catch (e) { toast((e as Error).message, true) } }
  // 채점하다 발견한 맞는 답을 정답 목록에 더한다 → 모든 학급 답안이 다시 채점된다
  const accept = async (g: Group) => {
    setBusy(true)
    try {
      const exam = await api.exam(desk.exam.id)
      const questions = exam.questions.map(x => x.id === q.id ? { ...x, answer: { ...x.answer, blanks: [[...(x.answer.blanks?.[0] ?? []), g.text]] } } : x)
      const r = await api.saveExam(exam.id, { questions })
      toast(`"${g.text}"을(를) 정답으로 인정하고 ${r.regraded}명을 다시 채점했습니다`)
      await reload()
    } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  // AI 채점 제안: 답 글만 묶어서 보낸다 (이름·번호·사진은 보내지 않는다). 점수는 선생님이 적용해야 들어간다
  const waitingOf = (g: Group) => g.list.some(s => s.marks[q.id]?.state === 'pending')
  const askAi = async (onlyWaiting: boolean) => {
    if (!ai?.hasKey) { toast('설정에서 API 키를 먼저 넣어 주세요', true); return }
    const targets = groups.filter(g => g.text && (!onlyWaiting || waitingOf(g)))
    if (!targets.length) { toast('AI에 보낼 글 답이 없습니다'); return }
    const size = q.type === 'essay' ? 8 : 25
    let done = 0
    setAiBusy(`AI가 답을 읽는 중 (0/${targets.length})`)
    try {
      for (let i = 0; i < targets.length; i += size) {
        const part = targets.slice(i, i + size)
        const r = await api.aiGrade(desk.assignment.id, q.id, part.map(g => ({ id: g.key, text: g.text })))
        setSugg(m => { const n = new Map(m); for (const x of r.results) n.set(x.id, x); return n })
        done += part.length
        setAiBusy(`AI가 답을 읽는 중 (${done}/${targets.length})`)
      }
      toast(`AI 채점 제안 ${done}개를 받았습니다. 확인하고 적용해 주세요`)
    } catch (e) { toast((e as ApiError).message, true) } finally { setAiBusy('') }
  }
  const applyAll = async () => {
    const list = groups.filter(g => sugg.has(g.key) && waitingOf(g))
    if (!list.length) { toast('적용할 제안이 없습니다'); return }
    const n = list.reduce((k, g) => k + g.list.length, 0)
    if (!await ask({ title: `AI 제안 점수를 ${n}명에게 적용할까요?`, body: '채점하지 않은 답에만 적용합니다. 이미 준 점수는 바꾸지 않고, 적용한 점수도 하나씩 다시 고칠 수 있습니다.', ok: '모두 적용' })) return
    setBusy(true)
    try { for (const g of list) for (const s of g.list) put(await api.marks(s.id, { [q.id]: { score: sugg.get(g.key)!.score } })) } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  const suggested = groups.filter(g => sugg.has(g.key) && waitingOf(g)).length
  const pending = subs.filter(s => s.marks[q.id]?.state === 'pending').length
  const rest = async () => {
    const list = subs.filter(s => s.marks[q.id]?.state === 'pending')
    if (!await ask({ title: `남은 답 ${list.length}개를 모두 만점으로 줄까요?`, body: '틀린 답을 먼저 채점한 뒤 쓰면 편합니다. 준 점수는 하나씩 다시 고칠 수 있습니다.', ok: `모두 ${fmt(q.points)}점` })) return
    await score({ key: 'rest', text: '', list }, q.points)
  }
  return <div className="gmain">
    <section className="gq">
      <details open><summary>{q.no}번 문제 ({fmt(q.points)}점)</summary><div style={{ marginTop: 10, display: 'grid', gap: 8 }}>{passage && <details><summary>지문</summary><QuestionBody q={passage} /></details>}<QuestionBody q={q} /></div></details>
      {q.type === 'short' && <p className="gkey">{q.answer.blanks?.length ? q.answer.blanks.map(b => b.join(' 또는 ')).join('\n') : '정답이 비어 있습니다. 아래에서 맞는 답을 고르면 정답으로 저장됩니다.'}</p>}
      {q.type === 'essay' && q.answer.model && <p className="gkey">{q.answer.model}</p>}
      {(q.type === 'choice' || q.type === 'ox') && <p className="gkey">정답 {answerLabel(q.type, q.answer.correct)}</p>}
      <div className="actions"><Check label={`채점 안 한 답만 보기 (${pending})`} checked={onlyPending} onChange={setOnly} />{pending > 1 && <Btn small busy={busy} onClick={rest}>남은 답 모두 만점</Btn>}</div>
      {ai && <div className="ai-bar">
        <Btn small disabled={!!aiBusy || busy} onClick={() => askAi(pending > 0)}>{pending > 0 ? `채점 안 한 답 AI 제안 받기` : '모든 답 AI 제안 받기'}</Btn>
        {suggested > 0 && <Btn small kind="fill" disabled={!!aiBusy || busy} onClick={applyAll}>AI 제안 모두 적용 ({suggested})</Btn>}
        {aiBusy ? <span className="busy-text"><span className="spin" aria-hidden />{aiBusy}</span> : <span className="hint">학생 이름과 번호 없이 답 글만 AI(Claude)로 보냅니다. 사진으로 낸 답은 보내지 않습니다.</span>}
      </div>}
    </section>
    {shown.map(g => {
      const m = g.list[0].marks[q.id]
      const a = g.list[0].answers[q.id]
      const waiting = g.list.some(s => s.marks[q.id]?.state === 'pending')
      const canAccept = q.type === 'short' && g.text && (q.answer.blanks?.length ?? 0) <= 1 && m?.state !== 'correct'
      return <article key={g.key || 'blank'} className={`gitem ${waiting ? 'pending' : ''}`}>
        <div>
          <p className="gwho"><RedMark state={m?.state ?? 'blank'} size={20} />{g.list.length > 1 ? <span title={g.list.map(s => s.name).join(', ')}>{g.list.length}명: {g.list.slice(0, 8).map(s => s.name).join(', ')}{g.list.length > 8 ? ' 등' : ''}</span> : <span>{g.list[0].number} {g.list[0].name}</span>}{m && !m.auto && <button type="button" className="textlink" onClick={() => undo(g)}>채점 되돌리기</button>}</p>
          <p className="gtext">{g.text ? <Keywords text={g.text} words={q.answer.keywords ?? []} /> : a?.p?.length ? '' : <span className="hint">무응답</span>}</p>
          {a?.p && a.p.length > 0 && <div className="gphotos">{a.p.map(p => <img key={p} src={`/api/files/${p}`} alt="학생이 쓴 답" onClick={() => setZoom(p)} />)}</div>}
        </div>
        <div className="gscore">
          <div className="steps">{steps(q.points).map(v => <button key={v} type="button" disabled={busy} className={m && !waiting && m.score === v ? 'on' : ''} onClick={() => score(g, v)}>{fmt(v)}</button>)}</div>
          <span className="qpoints"><NumberInput label="점수" value={m?.score ?? 0} max={q.points} onChange={v => { if (v !== m?.score) void score(g, v) }} /> / {fmt(q.points)}점</span>
          {canAccept && <Btn small busy={busy} onClick={() => accept(g)}>정답으로 인정</Btn>}
        </div>
        {sugg.has(g.key) && (() => {
          const s = sugg.get(g.key)!
          const applied = !waiting && m?.score === s.score
          return <div className={`gai ${s.confident ? '' : 'unsure'}`}>
            <b>AI 제안 {fmt(s.score)}점</b>
            <span>{s.reason}{s.confident ? '' : ' (AI도 확신하지 못했습니다)'}</span>
            <span className="gai-act">
              {applied ? <small>적용함</small> : <Btn small disabled={busy} onClick={() => score(g, s.score)}>이 점수 적용</Btn>}
              {s.accept && canAccept && <Btn small disabled={busy} onClick={() => accept(g)}>정답 목록에 더하기</Btn>}
            </span>
          </div>
        })()}
        {q.type === 'essay' && g.list.length === 1 && <div className="gcomment"><input aria-label="의견" placeholder="학생에게 남길 말 (선택)" defaultValue={m?.comment ?? ''} onBlur={e => { if (e.target.value !== (m?.comment ?? '')) void comment(g.list[0], e.target.value) }} /></div>}
      </article>
    })}
    {!shown.length && <Empty title="채점할 답이 없습니다" />}
    {zoom && <Modal wide title="학생이 쓴 답" onClose={() => setZoom(null)}><img className="zoomimg" src={`/api/files/${zoom}`} alt="" /></Modal>}
  </div>
}

function steps(max: number): number[] {
  const step = max <= 10 ? 1 : max <= 20 ? 2 : Math.ceil(max / 10)
  const out: number[] = []
  for (let v = 0; v < max; v += step) out.push(v)
  return [...out, max]
}

function Keywords({ text, words }: { text: string; words: string[] }) {
  const list = words.filter(Boolean).sort((a, b) => b.length - a.length)
  if (!list.length) return <>{text}</>
  const re = new RegExp(`(${list.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')).join('|')})`, 'gi')
  const hit = list.filter(w => normalizeText(text).includes(normalizeText(w))).length
  return <>{text.split(re).map((p, i) => i % 2 ? <mark key={i}>{p}</mark> : p)} <small>핵심어 {hit}/{list.length}</small></>
}
