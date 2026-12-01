import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { api, type AssignmentX, type EnvInfo } from '../api.ts'
import { needsKey } from '../../shared/grade.ts'
import type { Assignment, ClassRoom, Exam } from '../../shared/types.ts'
import { stampedPdf } from '../print/stamp.ts'
import { Btn, Check, Field, Link, NumberInput, Waiting, copyText, download, go, toLocalInput, useAsk, useLoad, useToast, when } from '../ui.tsx'

const STATE = { open: '진행 중', before: '시작 전', closed: '마감' }

export function Share({ exam, runs, reload, flush }: { exam: Exam; runs: AssignmentX[]; reload: () => Promise<void>; flush: () => Promise<void> }) {
  const classes = useLoad(api.classes, [])
  const env = useLoad(api.env, [])
  const [adding, setAdding] = useState(false)
  if (!classes.data || !env.data) return <Waiting error={classes.error ?? env.error} onRetry={() => { void classes.reload(); void env.reload() }} />
  const base = env.data.baseUrl || env.data.urls[0]?.url || location.origin
  const missing = exam.questions.filter(needsKey).length
  return <div className="share">
    {missing > 0 && <p className="notice">정답이 비어 있는 문항이 {missing}개 있습니다. 지금 배포해도 되고, 나중에 정답을 넣으면 자동으로 다시 채점합니다.</p>}
    <AddressLine env={env.data} base={base} reload={env.reload} />
    {runs.map(a => <RunCard key={a.id} a={a} exam={exam} base={base} cls={classes.data!.find(c => c.id === a.classId)} reload={reload} flush={flush} />)}
    {adding || !runs.length
      ? <NewRun exam={exam} classes={classes.data} used={runs.map(r => r.classId)} cancel={runs.length ? () => setAdding(false) : undefined} done={async () => { setAdding(false); await reload() }} flush={flush} />
      : <div><Btn kind="fill" onClick={() => setAdding(true)}>다른 학급에 배포하기</Btn></div>}
  </div>
}

function AddressLine({ env, base, reload }: { env: EnvInfo; base: string; reload: () => Promise<void> }) {
  const [edit, setEdit] = useState(false)
  const [v, set] = useState(env.baseUrl)
  const toast = useToast()
  const save = async (url: string) => { try { await api.setEnv(url); setEdit(false); await reload(); toast('학생 접속 주소를 바꾸었습니다') } catch (e) { toast((e as Error).message, true) } }
  return <div className="linkline">
    <span>학생 접속 주소</span><code>{base}</code>
    <button type="button" className="textlink" onClick={() => setEdit(!edit)}>{edit ? '닫기' : '바꾸기'}</button>
    {!env.baseUrl && <small>이 PC와 같은 교내 망에 있는 기기에서만 열립니다.</small>}
    {edit && <div className="panel" style={{ width: '100%' }}>
      {env.urls.map(u => <label key={u.url} className="check"><input type="radio" name="base" checked={base === u.url} onChange={() => save(u.url)} /><span>{u.url}<small>{u.name}</small></span></label>)}
      <Field label="직접 입력" hint="외부에서 접속하는 주소(도메인, 터널)를 쓰는 경우에만 적습니다."><input value={v} onChange={e => set(e.target.value)} placeholder="https://" /></Field>
      <div className="actions"><Btn small kind="fill" onClick={() => save(v)}>이 주소 쓰기</Btn>{env.baseUrl && <Btn small onClick={() => save('')}>자동으로 되돌리기</Btn>}</div>
    </div>}
  </div>
}

function NewRun({ exam, classes, used, done, cancel, flush }: { exam: Exam; classes: ClassRoom[]; used: (string | null)[]; done: () => Promise<void>; cancel?: () => void; flush: () => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>([])
  const [opt, setOpt] = useState<Partial<Assignment>>({ online: true, card: true, minutes: null, shuffle: false, requirePin: false, resultDetail: 'marks', resultWhen: 'closed', openAt: null, closeAt: null })
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const create = async () => {
    setBusy(true)
    try {
      await flush()
      for (const id of picked) await api.createAssignment(exam.id, { ...opt, classId: id === 'none' ? null : id, title: id === 'none' ? '명렬 없이' : '' })
      toast(`${picked.length}곳에 배포했습니다`)
      await done()
    } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  return <section className="newrun">
    <h2 className="sub">어느 학급에 나눠 줄까요?</h2>
    <div className="classpick">
      {classes.map(c => <button key={c.id} type="button" disabled={used.includes(c.id)} className={`pill ${picked.includes(c.id) ? 'on' : ''}`} onClick={() => setPicked(p => p.includes(c.id) ? p.filter(x => x !== c.id) : [...p, c.id])}>{c.name} ({c.students.length}명){used.includes(c.id) ? ' 배포됨' : ''}</button>)}
      <button type="button" className={`pill ${picked.includes('none') ? 'on' : ''}`} onClick={() => setPicked(p => p.includes('none') ? p.filter(x => x !== 'none') : [...p, 'none'])}>명렬 없이 이름만 받기</button>
      <Link to="/classes" className="textlink">학급 만들기</Link>
    </div>
    <Options value={opt} onChange={p => setOpt({ ...opt, ...p })} />
    <div className="actions"><Btn kind="fill" disabled={!picked.length || !exam.questions.length} busy={busy} onClick={create}>배포하기</Btn>{cancel && <Btn kind="plain" onClick={cancel}>취소</Btn>}{!exam.questions.length && <small>문항이 있어야 배포할 수 있습니다.</small>}</div>
  </section>
}

function Options({ value: v, onChange }: { value: Partial<Assignment>; onChange: (p: Partial<Assignment>) => void }) {
  return <div className="opts">
    <Check label="온라인 응시" hint="휴대폰이나 PC에서 한 문항씩 풉니다" checked={!!v.online} onChange={online => onChange({ online })} />
    <Check label="모바일 답안지" hint="종이로 풀고 답만 휴대폰에 칠합니다" checked={!!v.card} onChange={card => onChange({ card })} />
    <Check label="문항 순서 섞기" hint="온라인 응시에서만. 지문 문항은 묶어 둡니다" checked={!!v.shuffle} onChange={shuffle => onChange({ shuffle })} />
    <Check label="확인번호 받기" hint="학생별 네 자리 번호로 본인을 확인합니다" checked={!!v.requirePin} onChange={requirePin => onChange({ requirePin })} />
    <div className="field"><span>제한 시간</span>
      <span className="actions"><label className="check"><input type="checkbox" aria-label="제한 시간 두기" checked={v.minutes != null} onChange={e => onChange({ minutes: e.target.checked ? 45 : null })} />{v.minutes == null && <span>없음</span>}</label>{v.minutes != null && <><NumberInput label="제한 시간(분)" value={v.minutes} step={5} min={1} max={600} onChange={minutes => onChange({ minutes })} />분</>}</span>
    </div>
    <Field label="시작"><input type="datetime-local" value={toLocalInput(v.openAt ?? null)} onChange={e => onChange({ openAt: e.target.value ? new Date(e.target.value).getTime() : null })} /></Field>
    <Field label="마감"><input type="datetime-local" value={toLocalInput(v.closeAt ?? null)} onChange={e => onChange({ closeAt: e.target.value ? new Date(e.target.value).getTime() : null })} /></Field>
    <Field label="학생에게 보여 줄 결과"><select value={v.resultDetail} onChange={e => onChange({ resultDetail: e.target.value as Assignment['resultDetail'] })}><option value="none">보여 주지 않음</option><option value="score">점수만</option><option value="marks">점수와 맞고 틀림</option><option value="full">정답과 해설까지</option></select></Field>
    {v.resultDetail !== 'none' && <Field label="결과 공개"><select value={v.resultWhen} onChange={e => onChange({ resultWhen: e.target.value as 'now' | 'closed' })}><option value="now">제출하면 바로</option><option value="closed">마감한 뒤</option></select></Field>}
  </div>
}

function RunCard({ a, exam, base, cls, reload, flush }: { a: AssignmentX; exam: Exam; base: string; cls?: ClassRoom; reload: () => Promise<void>; flush: () => Promise<void> }) {
  const [qr, setQr] = useState('')
  const [opts, setOpts] = useState(false)
  const [busy, setBusy] = useState('')
  const toast = useToast(), ask = useAsk()
  const url = `${base}/s/${a.code}`
  useEffect(() => { void QRCode.toDataURL(url, { margin: 1, scale: 6, errorCorrectionLevel: 'M' }).then(setQr) }, [url])
  const patch = async (p: Partial<Assignment>) => { try { await api.saveAssignment(a.id, p); await reload() } catch (e) { toast((e as Error).message, true) } }
  const stamp = async () => {
    setBusy('stamp')
    try {
      const bytes = await api.file(exam.pdfId!)
      download(new Blob([await stampedPdf(bytes, url, a.code) as BlobPart], { type: 'application/pdf' }), `${exam.title}_${a.className || a.code}_QR.pdf`)
    } catch (e) { toast((e as Error).message, true) } finally { setBusy('') }
  }
  const print = async (path: string) => { await flush(); window.open(path, '_blank') }
  return <section className="share-item">
    <div className="share-qr">
      {qr && <img src={qr} alt={`시험 코드 ${a.code} QR`} />}
      <span className="share-code">{a.code}</span>
      <Btn small onClick={async () => { await copyText(url); toast('학생용 주소를 복사했습니다') }}>주소 복사</Btn>
      <Btn small kind="plain" onClick={() => window.open(`/print/board/${a.id}?base=${encodeURIComponent(base)}`, '_blank')}>칠판에 크게 띄우기</Btn>
    </div>
    <div className="share-body">
      <div className="share-head">
        <h2>{a.className || a.title}</h2><span className={`state ${a.state}`}>{STATE[a.state]}</span>
        {a.state === 'before' && a.openAt && <small>{when(a.openAt)} 시작</small>}
        {a.state === 'open' && a.closeAt && <small>{when(a.closeAt)} 마감</small>}
        <span className="grow" />
        <Btn small kind={a.state === 'closed' ? 'line' : 'fill'} onClick={() => patch(a.state === 'closed' ? { closed: false, closeAt: a.closeAt && a.closeAt < Date.now() ? null : a.closeAt } : a.state === 'before' ? { openAt: null } : { closed: true })}>{a.state === 'closed' ? '다시 열기' : a.state === 'before' ? '지금 시작' : '마감하기'}</Btn>
        <Btn small onClick={() => go(`/exam/${exam.id}/collect?a=${a.id}`)}>답안 모으기</Btn>
      </div>
      <div>
        <h3 className="sub" style={{ marginBottom: 8 }}>종이로 나눠 줄 것</h3>
        <div className="prints">
          {exam.pdfId ? <button type="button" className="print-opt" disabled={!!busy} onClick={stamp}><b>QR 찍힌 시험지</b><span>{busy === 'stamp' ? '만드는 중' : '원본 그대로, 첫 쪽 모서리에 QR만 넣은 PDF'}</span></button>
            : <button type="button" className="print-opt" onClick={() => print(`/print/paper/${exam.id}?a=${a.id}&base=${encodeURIComponent(base)}`)}><b>시험지</b><span>2단 시험지로 조판해서 인쇄</span></button>}
          {cls && <button type="button" className="print-opt" onClick={() => print(`/print/omr/${a.id}?base=${encodeURIComponent(base)}`)}><b>이름이 인쇄된 답안지</b><span>{cls.students.length}명. 번호를 칠할 필요가 없습니다</span></button>}
          <button type="button" className="print-opt" onClick={() => print(`/print/omr/${a.id}?blank=1&base=${encodeURIComponent(base)}`)}><b>공용 답안지</b><span>번호를 칠하는 한 장. 복사해서 씁니다</span></button>
          {cls && <button type="button" className="print-opt" onClick={() => print(`/print/slips/${a.id}?base=${encodeURIComponent(base)}`)}><b>개인 QR 쪽지</b><span>찍으면 본인 이름으로 바로 들어갑니다</span></button>}
        </div>
      </div>
      <div className="actions">
        <Btn small kind="plain" onClick={() => setOpts(!opts)}>{opts ? '설정 닫기' : '배포 설정'}</Btn>
        {opts && <Btn small kind="danger" onClick={async () => {
          if (!await ask({ title: '이 배포를 삭제할까요?', body: `${a.className || a.code}에서 모은 답안과 점수가 모두 지워집니다. 되돌릴 수 없습니다.`, ok: '삭제', danger: true })) return
          await api.deleteAssignment(a.id)
          await reload()
        }}>배포 삭제</Btn>}
      </div>
      {opts && <Options value={a} onChange={patch} />}
    </div>
  </section>
}
