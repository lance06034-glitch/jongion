import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, studentApi, type TakeInfo } from '../api.ts'
import type { AnswerValue, Answers, StudentQuestion } from '../../shared/types.ts'
import { isBlank } from '../../shared/grade.ts'
import { Bubble, Btn, FileButton, Link, Waiting, choiceLabel, fmt, go, useAsk, useToast } from '../ui.tsx'
import { QuestionBody } from './QuestionBody.tsx'
import { ticketOf } from './Join.tsx'

const localKey = (id: string) => `jongion:draft:${id}`

export function Take({ id }: { id: string }) {
  const ticket = ticketOf(id)
  const [info, setInfo] = useState<TakeInfo | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    if (!ticket) { setError('이 기기에는 응시 정보가 없습니다. 시험 코드로 다시 들어와 주세요.'); return }
    try {
      const r = await studentApi.take(id, ticket.token)
      if (r.status === 'submitted') { go(`/result/${id}`, true); return }
      setInfo(r)
      setError('')
    } catch (e) { setError((e as Error).message) }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [load])
  if (error) return <div className="gate"><div className="gate-card"><p>{error}</p><Btn kind="fill" onClick={load}>다시 연결</Btn><Link to="/s" className="textlink">코드 다시 입력</Link></div></div>
  if (!info) return <Waiting />
  return <Exam info={info} token={ticket!.token} />
}

/** 답 저장: 바로 화면에 반영하고, 기기에 적어 두고, 서버로 보낸다. 끊겨도 잃어버리지 않는다 */
function useAnswers(info: TakeInfo, token: string) {
  const [answers, setAnswers] = useState<Answers>(() => {
    try { const d = JSON.parse(localStorage.getItem(localKey(info.id)) ?? 'null'); return d ? { ...info.answers, ...d } : info.answers } catch { return info.answers }
  })
  const [net, setNet] = useState<'ok' | 'saving' | 'off'>('ok')
  const [lost, setLost] = useState('')
  const dirty = useRef<Answers>({})
  const meta = useRef({ leaves: 0, seconds: {} as Record<string, number> })
  const metaDirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const busy = useRef<Promise<boolean> | null>(null)

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    if (busy.current) await busy.current
    const send = dirty.current
    if (!Object.keys(send).length && !metaDirty.current) return true
    dirty.current = {}
    metaDirty.current = false
    setNet('saving')
    const job = (async () => {
      try {
        await studentApi.save(info.id, token, { answers: send, ...meta.current })
        setNet('ok')
        if (!Object.keys(dirty.current).length) localStorage.removeItem(localKey(info.id))
        return true
      } catch (e) {
        dirty.current = { ...send, ...dirty.current }
        setNet('off')
        if (e instanceof ApiError && e.status === 409) go(`/result/${info.id}`, true)
        else if (e instanceof ApiError && e.status === 401) setLost(e.message)
        else timer.current = setTimeout(flush, 4000)
        return false
      }
    })()
    busy.current = job
    const ok = await job
    busy.current = null
    return ok
  }, [info.id, token])

  const setAnswer = useCallback((qid: string, v: AnswerValue) => {
    dirty.current[qid] = v
    try { const d = JSON.parse(localStorage.getItem(localKey(info.id)) ?? '{}'); localStorage.setItem(localKey(info.id), JSON.stringify({ ...d, [qid]: v })) } catch { /* 저장 공간 없음 */ }
    setAnswers(a => ({ ...a, [qid]: v }))
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 500)
  }, [flush, info.id])

  // 기기에만 남아 있던 답이 있으면 다시 보낸다
  useEffect(() => {
    try { const d = JSON.parse(localStorage.getItem(localKey(info.id)) ?? 'null'); if (d) { dirty.current = { ...d }; void flush() } } catch { /* 무시 */ }
    const online = () => void flush()
    const hide = () => {
      if (document.visibilityState === 'hidden') { meta.current.leaves++; metaDirty.current = true; void flush() }
    }
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', hide)
    const beat = setInterval(() => { if (metaDirty.current) void flush() }, 20_000)
    return () => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', hide); clearInterval(beat) }
  }, [flush, info.id])

  const addSeconds = useCallback((qid: string, s: number) => { meta.current.seconds[qid] = (meta.current.seconds[qid] ?? 0) + s; metaDirty.current = true }, [])
  return { answers, setAnswer, net, flush, lost, addSeconds }
}

function Exam({ info, token }: { info: TakeInfo; token: string }) {
  const { answers, setAnswer, net, flush, lost, addSeconds } = useAnswers(info, token)
  const [i, setI] = useState(0)
  const [flags, setFlags] = useState<Set<string>>(new Set())
  const [zoom, setZoom] = useState(1)
  const [submitting, setSubmitting] = useState(false)
  const ask = useAsk(), toast = useToast()
  const card = info.source === 'card'
  const qs = info.questions
  const left = qs.filter(q => isBlank(answers[q.id]))
  const strip = useRef<HTMLDivElement>(null)

  const finish = useCallback(async (force: boolean) => {
    if (!force) {
      const body = left.length ? `아직 답하지 않은 문항이 ${left.length}개 있습니다. (${left.slice(0, 8).map(q => q.no).join(', ')}${left.length > 8 ? ' …' : ''})\n제출하면 고칠 수 없습니다.` : '모든 문항에 답했습니다.\n제출하면 고칠 수 없습니다.'
      if (!await ask({ title: '답안을 제출할까요?', body, ok: '제출하기' })) return
    }
    setSubmitting(true)
    for (let n = 0; n < (force ? 1 : 2); n++) if (await flush()) break
    try {
      await studentApi.submit(info.id, token)
      localStorage.removeItem(localKey(info.id))
      go(`/result/${info.id}`, true)
    } catch (e) { toast((e as Error).message + ' 답은 이 기기에 남아 있습니다.', true); setSubmitting(false) }
  }, [ask, flush, info.id, left, toast, token])

  // 문항별로 머문 시간
  useEffect(() => {
    if (card) return
    const qid = qs[i]?.id
    const t0 = Date.now()
    return () => { const s = Math.round((Date.now() - t0) / 1000); if (qid && s > 0 && s < 3600) addSeconds(qid, s) }
  }, [i, card, qs, addSeconds])
  useEffect(() => { strip.current?.querySelector('.cur')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }) }, [i])

  const clock = useClock(info, () => { toast('시간이 끝나 자동으로 제출합니다'); void finish(true) })

  useEffect(() => {
    if (card) return
    const on = (e: globalThis.KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,dialog')) return
      const q = qs[i]
      if (e.key === 'ArrowRight') setI(n => Math.min(qs.length - 1, n + 1))
      if (e.key === 'ArrowLeft') setI(n => Math.max(0, n - 1))
      const n = Number(e.key)
      if (q && (q.type === 'choice' || q.type === 'ox') && n >= 1 && n <= q.choices) pick(q, n)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })
  const pick = (q: StudentQuestion, n: number) => {
    const cur = answers[q.id]?.c ?? []
    const next = q.multi ? (cur.includes(n) ? cur.filter(x => x !== n) : [...cur, n].sort()) : cur.includes(n) ? [] : [n]
    setAnswer(q.id, { ...answers[q.id], c: next })
  }

  if (lost) return <div className="gate"><div className="gate-card"><p>{lost}</p><Link to="/s" className="btn fill">처음 화면으로</Link></div></div>
  const top = <header className="take-top">
    <span className="t">{info.title}</span><span className="who">{info.number && `${info.number}번 `}{info.name}</span><span className="grow" />
    <span className={`net ${net === 'off' ? 'off' : ''}`}>{net === 'off' ? '연결 끊김, 기기에 저장 중' : net === 'saving' ? '저장 중' : '저장됨'}</span>
    {clock !== null && <span className={`clock ${clock < 300 ? 'low' : ''}`} role="timer">{Math.floor(clock / 60)}:{String(clock % 60).padStart(2, '0')}</span>}
  </header>

  if (card) return <div className="take">
    {top}
    <div className="card-body">
      <p className="hint" style={{ marginBottom: 8 }}>종이에 푼 답을 그대로 칠하세요. 칠하는 대로 저장됩니다.</p>
      {qs.map(q => <div key={q.id} className={`card-row ${q.type === 'short' || q.type === 'essay' ? 'written' : ''}`}>
        <b>{q.no}</b>
        <AnswerInput q={q} value={answers[q.id]} onPick={n => pick(q, n)} onChange={v => setAnswer(q.id, v)} info={info} token={token} compact />
      </div>)}
    </div>
    <footer className="take-foot"><div className="take-foot-in" style={{ gridTemplateColumns: '1fr auto' }}><span>{left.length ? `남은 문항 ${left.length}개` : '모두 답했습니다'}</span><Btn kind="fill" busy={submitting} onClick={() => finish(false)}>제출하기</Btn></div></footer>
  </div>

  const q = qs[i]
  const passage = info.passages.find(p => p.id === q.passageId)
  return <div className="take">
    {top}
    <div className={`take-body ${passage ? 'split' : ''}`}>
      {passage && <div className="passage"><QuestionBody q={passage} zoom={zoom} /></div>}
      <div style={{ display: 'grid', gap: 18, alignContent: 'start' }}>
        <div className="qhead">
          <b>{q.no}번</b><span className="hint">{fmt(q.points)}점{q.multi ? ', 답을 모두 고르세요' : ''}</span><span className="grow" />
          <span className="zooms"><button type="button" aria-label="작게 보기" onClick={() => setZoom(z => Math.max(0.8, z - 0.2))}>−</button><button type="button" aria-label="크게 보기" onClick={() => setZoom(z => Math.min(2.4, z + 0.2))}>＋</button></span>
          <button type="button" className={`flagbtn ${flags.has(q.id) ? 'on' : ''}`} aria-pressed={flags.has(q.id)} onClick={() => setFlags(f => { const n = new Set(f); if (n.has(q.id)) n.delete(q.id); else n.add(q.id); return n })}>다시 볼 문항</button>
        </div>
        <QuestionBody key={q.id} q={q} zoom={zoom} hideChoices={!!q.choiceHtml} />
        <div className="answer-area"><AnswerInput key={q.id} q={q} value={answers[q.id]} onPick={n => pick(q, n)} onChange={v => setAnswer(q.id, v)} info={info} token={token} /></div>
      </div>
    </div>
    <footer className="take-foot"><div className="take-foot-in">
      <Btn disabled={i === 0} onClick={() => setI(i - 1)}>이전</Btn>
      <div className="strip" ref={strip} role="group" aria-label="문항 바로 가기">{qs.map((x, n) => <button key={x.id} type="button" className={`${isBlank(answers[x.id]) ? '' : 'done'} ${n === i ? 'cur' : ''} ${flags.has(x.id) ? 'flag' : ''} ${x.no.length > 3 ? 'w' : ''}`} aria-label={`${x.no}번${isBlank(answers[x.id]) ? '' : ' 답함'}`} aria-current={n === i} onClick={() => setI(n)}>{x.no}</button>)}</div>
      {i < qs.length - 1 ? <Btn kind="fill" onClick={() => setI(i + 1)}>다음</Btn> : <Btn kind="fill" busy={submitting} onClick={() => finish(false)}>제출하기</Btn>}
    </div>{i < qs.length - 1 && left.length === 0 && <div style={{ textAlign: 'center', marginTop: 6 }}><button type="button" className="textlink" onClick={() => finish(false)}>모두 답했습니다. 제출하기</button></div>}</footer>
  </div>
}

function useClock(info: TakeInfo, onEnd: () => void): number | null {
  const skew = useMemo(() => info.now - Date.now(), [info])
  const calc = () => info.deadline === null ? null : Math.max(0, Math.ceil((info.deadline - (Date.now() + skew)) / 1000))
  const [left, set] = useState(calc)
  const ended = useRef(false)
  const cb = useRef(onEnd)
  cb.current = onEnd
  useEffect(() => {
    if (info.deadline === null) return
    const t = setInterval(() => { const v = calc(); set(v); if (v === 0 && !ended.current) { ended.current = true; cb.current() } }, 500)
    return () => clearInterval(t)
  }, [info]) // eslint-disable-line react-hooks/exhaustive-deps
  return left
}

function AnswerInput({ q, value, onPick, onChange, info, token, compact }: { q: StudentQuestion; value?: AnswerValue; onPick: (n: number) => void; onChange: (v: AnswerValue) => void; info: TakeInfo; token: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  if (q.type === 'choice' && q.choiceHtml && !compact) return <div className="choice-list">{q.choiceHtml.map((c, k) => <button key={k} type="button" className={value?.c?.includes(k + 1) ? 'on' : ''} aria-pressed={!!value?.c?.includes(k + 1)} onClick={() => onPick(k + 1)}><span className={`bubble m ${value?.c?.includes(k + 1) ? 'on' : ''}`}>{k + 1}</span><span dangerouslySetInnerHTML={{ __html: c }} /></button>)}</div>
  if (q.type === 'choice' || q.type === 'ox') return <div className="bubbles">{Array.from({ length: q.choices }, (_, k) => <Bubble key={k} size={compact ? 'm' : 'l'} on={!!value?.c?.includes(k + 1)} label={choiceLabel(q.type, k + 1)} onClick={() => onPick(k + 1)} />)}</div>
  if (q.type === 'short') {
    const t = value?.t ?? []
    return <>{Array.from({ length: q.blanks }, (_, k) => <label key={k} className="short-in"><span>{q.blanks > 1 ? `(${k + 1})` : '답'}</span><input value={t[k] ?? ''} autoComplete="off" onChange={e => { const n = Array.from({ length: q.blanks }, (_, j) => t[j] ?? ''); n[k] = e.target.value; onChange({ ...value, t: n }) }} /></label>)}</>
  }
  const photos = value?.p ?? []
  const add = async (f: File) => {
    setBusy(true)
    try { const { id } = await studentApi.photo(info.id, token, await shrink(f)); onChange({ ...value, p: [...photos, id] }) } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  return <div style={{ display: 'grid', gap: 10 }}>
    <textarea aria-label="답" rows={compact ? 3 : 6} value={value?.t?.[0] ?? ''} placeholder="답을 적으세요" onChange={e => onChange({ ...value, t: [e.target.value] })} />
    <div className="photos">
      {photos.map(p => <figure key={p}><img src={`/api/s/sub/${info.id}/photo/${p}?t=${encodeURIComponent(token)}`} alt="올린 풀이 사진" /><button type="button" aria-label="사진 빼기" onClick={() => onChange({ ...value, p: photos.filter(x => x !== p) })}>✕</button></figure>)}
      {photos.length < 5 && <FileButton small accept="image/*" busy={busy} onFiles={f => add(f[0])}>종이에 쓴 답 사진 올리기</FileButton>}
    </div>
  </div>
}

async function shrink(f: File): Promise<Blob> {
  const bmp = await createImageBitmap(f)
  const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * s)
  c.height = Math.round(bmp.height * s)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('사진을 읽을 수 없습니다.')), 'image/jpeg', 0.82))
}
