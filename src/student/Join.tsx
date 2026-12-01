import { useEffect, useState, type FormEvent } from 'react'
import { studentApi } from '../api.ts'
import { Btn, Field, Link, Waiting, fmt, go, useLoad, when } from '../ui.tsx'

export interface Ticket { id: string; token: string; code: string; title: string; mode: 'online' | 'card' }
const KEY = 'jongion:tickets'
export function tickets(): Ticket[] { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') } catch { return [] } }
export function ticketOf(id: string) { return tickets().find(t => t.id === id) }
export function saveTicket(t: Ticket) { try { localStorage.setItem(KEY, JSON.stringify([t, ...tickets().filter(x => x.id !== t.id)].slice(0, 30))) } catch { /* 저장 공간 없음 */ } }

export function EnterCode() {
  const [code, set] = useState('')
  const recent = tickets()
  return <div className="gate"><form className="gate-card" onSubmit={e => { e.preventDefault(); if (code.trim()) go(`/s/${code.trim().toUpperCase()}`) }}>
    <div className="gate-marks" aria-hidden>{Array.from({ length: 10 }, (_, i) => <i key={i} />)}</div>
    <h1 className="gate-brand">시험 코드</h1>
    <p className="gate-lead">시험지나 칠판에 적힌 코드를 입력하세요.</p>
    <input className="codebox" aria-label="시험 코드" autoFocus autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={8} value={code} onChange={e => set(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())} />
    <Btn kind="fill" type="submit" disabled={code.length < 4}>들어가기</Btn>
    {recent.length > 0 && <div className="modepick"><small>이 기기에서 본 시험</small>{recent.slice(0, 3).map(t => <Link key={t.id} to={`/take/${t.id}`} className="textlink">{t.title}</Link>)}</div>}
    <Link to="/login" className="textlink">교사 로그인</Link>
  </form></div>
}

export function Join({ code, k, mode: wanted }: { code: string; k: string | null; mode: string | null }) {
  const { data: info, error, reload } = useLoad(() => studentApi.join(code, k), [code, k])
  const [f, set] = useState({ number: '', name: '', pin: '' })
  const [mode, setMode] = useState<'online' | 'card'>('online')
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { if (info) setMode(wanted === 'card' && info.card ? 'card' : info.online ? 'online' : 'card') }, [info, wanted])
  if (!info) return error ? <div className="gate"><div className="gate-card"><h1 className="gate-brand">시험을 찾을 수 없습니다</h1><p>{error}</p><Link to="/s" className="btn fill">코드 다시 입력</Link></div></div> : <Waiting error={error} onRetry={reload} />
  const mine = tickets().find(t => t.code === code)
  const start = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const r = await studentApi.start(code, { k, ...f, mode, token: mine?.token })
      saveTicket({ id: r.id, token: r.token, code, title: info.title, mode })
      go(r.done ? `/result/${r.id}` : `/take/${r.id}`, true)
    } catch (x) { setErr((x as Error).message) } finally { setBusy(false) }
  }
  return <div className="gate"><form className="gate-card" onSubmit={start}>
    <div className="gate-marks" aria-hidden>{Array.from({ length: 14 }, (_, i) => <i key={i} />)}</div>
    <h1 className="gate-exam">{info.title}</h1>
    <dl className="join-info">
      {info.className && <div><dt>학급</dt><dd>{info.className}</dd></div>}
      <div><dt>문항</dt><dd>{info.count}문항, {fmt(info.total)}점</dd></div>
      <div><dt>시간</dt><dd>{info.minutes ? `${info.minutes}분` : '제한 없음'}{info.closeAt ? `, ${when(info.closeAt)} 마감` : ''}</dd></div>
    </dl>
    {info.state === 'before' ? <p className="notice">{info.openAt ? `${when(info.openAt)}에 시작합니다.` : '아직 시작 전입니다.'}</p>
      : <>
        {info.state === 'closed' && <p className="notice">응시가 마감되었습니다. 제출한 사람은 결과를 볼 수 있습니다.</p>}
        {info.me ? <p><b>{info.me.number}번 {info.me.name}</b> 학생으로 들어갑니다. 본인이 아니면 선생님께 말하세요.</p> : <>
          <div style={{ display: 'grid', gridTemplateColumns: '6em 1fr', gap: 10 }}>
            <Field label="번호"><input inputMode="numeric" required={info.roster} value={f.number} onChange={e => set({ ...f, number: e.target.value })} /></Field>
            <Field label="이름"><input required value={f.name} autoComplete="name" onChange={e => set({ ...f, name: e.target.value })} /></Field>
          </div>
          {info.requirePin && <Field label="확인번호" hint="선생님께 받은 네 자리 번호"><input inputMode="numeric" maxLength={4} required value={f.pin} onChange={e => set({ ...f, pin: e.target.value })} /></Field>}
        </>}
        {info.online && info.card && info.state === 'open' && <div className="modepick" role="radiogroup" aria-label="응시 방법">
          <button type="button" className={mode === 'online' ? 'on' : ''} aria-pressed={mode === 'online'} onClick={() => setMode('online')}><b>화면으로 풀기</b><small>문제를 한 문항씩 봅니다</small></button>
          <button type="button" className={mode === 'card' ? 'on' : ''} aria-pressed={mode === 'card'} onClick={() => setMode('card')}><b>종이로 풀고 답만 칠하기</b><small>시험지를 받았다면 이 방법을 고르세요</small></button>
        </div>}
        {err && <p className="error" role="alert">{err}</p>}
        <Btn kind="fill" type="submit" busy={busy}>{info.state === 'closed' ? '결과 보기' : '시작하기'}</Btn>
      </>}
  </form></div>
}
