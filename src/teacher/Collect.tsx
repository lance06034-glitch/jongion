import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { api, type BulkItem, type Desk } from '../api.ts'
import { SOURCE_LABEL, type Answers, type Question, type Submission } from '../../shared/types.ts'
import { cleanName, cleanNumber } from '../../shared/grade.ts'
import { parseChoice, parseOx } from '../import/answerkey.ts'
import { readSheets } from '../import/load.ts'
import { scanFiles, toAnswers, type ScanItem } from '../omr/scan.ts'
import { Bubble, Btn, Check, FileButton, Modal, Waiting, choiceLabel, fmt, useAsk, useLoad, useToast } from '../ui.tsx'
import { SubmissionModal } from './SubmissionModal.tsx'

const WAYS = [['status', '제출 현황'], ['scan', '답안지 스캔'], ['type', '직접 입력'], ['excel', '엑셀로 가져오기']] as const
type Way = typeof WAYS[number][0]

export function Collect({ id, reloadRuns }: { id: string; reloadRuns: () => Promise<void> }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  const [way, setWay] = useState<Way>('status')
  useEffect(() => {
    if (way !== 'status') return
    const t = setInterval(() => { if (!document.hidden) void reload() }, 5000)
    return () => clearInterval(t)
  }, [way, reload])
  if (!data) return <Waiting error={error} onRetry={reload} />
  const after = async () => { await reload(); await reloadRuns() }
  return <>
    <div className="ways" role="group" aria-label="답안을 모으는 방법">{WAYS.map(([k, l]) => <button key={k} type="button" className={`pill ${way === k ? 'on' : ''}`} aria-pressed={way === k} onClick={() => setWay(k)}>{l}</button>)}</div>
    {way === 'status' ? <Status desk={data} reload={after} /> : way === 'scan' ? <Scan desk={data} done={after} /> : way === 'type' ? <TypeIn desk={data} done={after} /> : <ExcelIn desk={data} done={async () => { await after(); setWay('status') }} />}
  </>
}

// ---------- 현황 ----------
function Status({ desk, reload }: { desk: Desk; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<Submission | null>(null)
  const ask = useAsk(), toast = useToast()
  const subs = desk.submissions
  const seats = desk.class
    ? [...desk.class.students.map(s => ({ key: s.id, number: s.number, name: s.name, sub: subs.find(x => x.studentId === s.id) })), ...subs.filter(s => !desk.class!.students.some(t => t.id === s.studentId)).map(s => ({ key: s.id, number: s.number, name: s.name, sub: s }))]
    : subs.map(s => ({ key: s.id, number: s.number, name: s.name, sub: s }))
  const done = subs.filter(s => s.status === 'submitted')
  const absent = seats.filter(s => !s.sub)
  return <>
    <div className="tally">
      <span><b>{done.length}</b>명 제출</span><span><b>{subs.length - done.length}</b>명 응시 중</span>{desk.class && <span><b>{absent.length}</b>명 미응시</span>}
      {(['online', 'card', 'omr', 'manual'] as const).map(k => { const n = done.filter(s => s.source === k).length; return n ? <span key={k} className="hint">{SOURCE_LABEL[k]} {n}</span> : null })}
    </div>
    <div className="seats">
      {seats.map(({ key, number, name, sub }) => {
        const answered = sub ? Object.values(sub.answers).filter(a => a.c?.length || a.t?.some(t => t.trim()) || a.p?.length).length : 0
        return <button key={key} type="button" className={`seat ${sub?.status ?? ''}`} disabled={!sub} onClick={() => sub && setOpen(sub)}>
          <span className="seat-no">{number || '–'}</span><b>{name || '이름 없음'}</b>
          <small>{!sub ? '아직 없음' : sub.status === 'progress' ? `${answered}/${desk.exam.questions.length} 푸는 중` : `${fmt(sub.score)}점${sub.pending ? `, 대기 ${sub.pending}` : ''}`}</small>
          {sub && <small>{sub.status === 'submitted' ? `${SOURCE_LABEL[sub.source]}${sub.meta.leaves ? `, 화면 이탈 ${sub.meta.leaves}회` : ''}` : sub.meta.leaves ? `화면 이탈 ${sub.meta.leaves}회` : ''}</small>}
        </button>
      })}
    </div>
    {!seats.length && <p className="hint">아직 들어온 학생이 없습니다. 배포·인쇄 화면의 코드나 QR을 알려 주세요.</p>}
    {open && <SubmissionModal exam={desk.exam} sub={subs.find(s => s.id === open.id) ?? open} onClose={() => setOpen(null)} onChanged={reload} extra={<>
      <Btn small onClick={async () => { if (await ask({ title: '다시 풀게 할까요?', body: `${open.name} 학생이 지금 답을 이어서 고칠 수 있게 됩니다. 제한 시간은 지금부터 다시 셉니다.${desk.assignment.state === 'closed' ? '\n\n지금은 마감된 배포입니다. 배포·인쇄 화면에서 먼저 다시 열어 주세요.' : ''}`, ok: '다시 열기' })) { await api.reopen(open.id); setOpen(null); await reload(); toast('다시 풀 수 있게 열었습니다') } }}>다시 풀게 하기</Btn>
      <Btn small kind="danger" onClick={async () => { if (await ask({ title: '답안을 삭제할까요?', body: `${open.name} 학생의 답과 점수가 지워지고, 처음부터 다시 응시할 수 있습니다. 되돌릴 수 없습니다.`, ok: '삭제', danger: true })) { await api.deleteSubmission(open.id); setOpen(null); await reload() } }}>답안 삭제</Btn>
    </>} />}
  </>
}

// ---------- 스캔 ----------
function Scan({ desk, done }: { desk: Desk; done: () => Promise<void> }) {
  const [items, setItems] = useState<ScanItem[]>([])
  const [busy, setBusy] = useState('')
  const [over, setOver] = useState(false)
  const [overwrite, setOverwrite] = useState(false)
  const [zoom, setZoom] = useState<string | null>(null)
  const [only, setOnly] = useState(false)
  const toast = useToast()
  const add = async (files: File[]) => {
    setBusy('읽는 중')
    await scanFiles(files, desk, i => setItems(l => [...l, i]), setBusy)
    setBusy('')
  }
  const upd = (id: string, p: Partial<ScanItem>) => setItems(l => l.map(i => i.id === id ? { ...i, ...p } : i))
  const q = useMemo(() => new Map(desk.exam.questions.map(x => [x.id, x])), [desk.exam])
  const ready = items.filter(i => i.read && (i.student || (!desk.class && (i.number || i.name))))
  const needs = (i: ScanItem) => !i.read || i.checks.length > 0 || !(i.student || (!desk.class && (i.number || i.name)))
  // 같은 학생의 같은 쪽이 두 번 들어온 경우
  const dup = (i: ScanItem) => !!i.read && items.some(o => o !== i && o.read && o.read.page === i.read!.page && o.student && o.student.id === i.student?.id)
  const save = async () => {
    setBusy('저장하는 중')
    try {
      const by = new Map<string, BulkItem>()
      for (const [n, i] of ready.entries()) {
        setBusy(`저장하는 중 (${n + 1}/${ready.length})`)
        const { answers, scan } = await toAnswers(i, desk.exam.id)
        const key = i.student?.id ?? `${i.number}|${i.name}`
        const cur = by.get(key)
        if (cur) { Object.assign(cur.answers, answers); cur.scans!.push(scan) }
        else by.set(key, { studentId: i.student?.id, number: i.number, name: i.name, source: 'omr', answers, merge: true, scans: [scan] })
      }
      const r = await api.bulk(desk.assignment.id, [...by.values()], overwrite)
      const clash = new Set(r.conflicts.map(c => `${cleanNumber(c.number)}|${cleanName(c.name)}`))
      setItems(l => l.filter(i => !ready.includes(i) || clash.has(`${cleanNumber(i.number)}|${cleanName(i.name)}`)))
      toast(r.conflicts.length ? `${r.saved}명 저장. ${r.conflicts.length}명은 이미 다른 방법으로 낸 답안이 있어 남겨 두었습니다` : `${r.saved}명의 답안을 채점했습니다`, r.conflicts.length > 0)
      await done()
    } catch (e) { toast((e as Error).message, true) } finally { setBusy('') }
  }
  const shown = only ? items.filter(needs) : items
  return <div className="panel">
    <div className={`scanbox ${over ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]) }}>
      <b>걷은 답안지를 복합기로 스캔한 PDF나 휴대폰 사진을 놓으세요</b>
      <p className="hint">여러 장을 한꺼번에 넣어도 QR로 학생을 찾습니다. 돌아가거나 기울어져도 괜찮습니다.</p>
      <div className="actions"><FileButton kind="fill" multiple accept=".pdf,image/*" busy={!!busy} onFiles={add}>{busy || '파일 고르기'}</FileButton><FileButton accept="image/*" capture onFiles={add}>카메라로 찍기</FileButton></div>
    </div>
    {items.length > 0 && <>
      <div className="actions">
        <Btn kind="fill" disabled={!ready.length || !!busy} onClick={save}>{ready.length}장 채점해서 저장</Btn>
        <Check label={`확인할 것만 보기 (${items.filter(needs).length})`} checked={only} onChange={setOnly} />
        <Check label="이미 낸 답안이 있으면 덮어쓰기" checked={overwrite} onChange={setOverwrite} />
        <Btn kind="plain" small onClick={() => setItems([])}>목록 비우기</Btn>
      </div>
      <div className="scanlist">{shown.map(i => <article key={i.id} className={`scan ${needs(i) ? 'bad' : ''}`}>
        <div className="scan-img"><img src={i.preview} alt="읽은 답안지" onClick={() => setZoom(i.preview)} /></div>
        <div>
          <div className="scan-head">
            {i.read && (desk.class ? <select aria-label="학생" value={i.student?.id ?? ''} onChange={e => { const s = desk.class!.students.find(x => x.id === e.target.value) ?? null; upd(i.id, { student: s, number: s?.number ?? '', name: s?.name ?? '' }) }}><option value="">학생을 고르세요</option>{desk.class.students.map(s => <option key={s.id} value={s.id}>{s.number} {s.name}</option>)}</select>
              : <><input style={{ width: 80 }} placeholder="번호" value={i.number} onChange={e => upd(i.id, { number: e.target.value })} /><input style={{ width: 130 }} placeholder="이름" value={i.name} onChange={e => upd(i.id, { name: e.target.value })} /></>)}
            {i.read && i.read.page > 1 && <small>{i.read.page}쪽</small>}
            <small>{i.file}</small>
            {dup(i) && <em className="warn">같은 학생이 두 번 있습니다</em>}
            {i.checks.length > 0 && <em className="warn">확인할 칸 {i.checks.length}개</em>}
            <Btn small kind="plain" onClick={() => setItems(l => l.filter(x => x.id !== i.id))}>빼기</Btn>
          </div>
          {i.error && <p className="error">{i.error}</p>}
          {i.read && <div className="scan-rows">{i.read.rows.map(r => {
            const question = q.get(r.qid)
            const picks = i.picks[r.qid] ?? []
            const check = i.checks.includes(r.qid)
            return <div key={r.qid} className={`scan-row ${check ? 'check' : ''}`}><b>{question?.no ?? r.no}</b>{r.dark.map((_, k) => <Bubble key={k} size="s" on={picks.includes(k + 1)} label={choiceLabel(question?.type ?? 'choice', k + 1)} onClick={() => upd(i.id, { picks: { ...i.picks, [r.qid]: picks.includes(k + 1) ? picks.filter(x => x !== k + 1) : [...picks, k + 1].sort() }, checks: i.checks.filter(x => x !== r.qid) })} />)}{check && <button type="button" className="textlink" onClick={() => upd(i.id, { checks: i.checks.filter(x => x !== r.qid) })}>맞음</button>}</div>
          })}</div>}
          {Object.keys(i.crops).length > 0 && <div className="scan-writes">{Object.entries(i.crops).map(([qid, c]) => <figure key={qid}>{q.get(qid)?.no}<img src={c.url} alt="쓴 답" onClick={() => setZoom(c.url)} /></figure>)}</div>}
        </div>
      </article>)}</div>
    </>}
    {zoom && <Modal title="답안지" wide onClose={() => setZoom(null)}><img className="zoomimg" src={zoom} alt="" /></Modal>}
  </div>
}

// ---------- 직접 입력 ----------
/** 칸에 친 글자를 답으로: 선택형은 숫자(여러 개는 쉼표나 붙여 쓰기), OX는 o/x, 글 문항은 그대로 */
export function parseCell(q: Question, raw: string): { value: Answers[string]; ok: boolean } {
  const s = raw.trim()
  if (!s || s === '-' || (s === '0' && q.type !== 'short' && q.type !== 'essay')) return { value: {}, ok: true }
  if (q.type === 'ox') { const v = parseOx(s) ?? (s === '1' ? 1 : s === '2' ? 2 : null); return { value: v ? { c: [v] } : {}, ok: v !== null } }
  if (q.type === 'choice') {
    const c = /^[1-9]{2,}$/.test(s) ? [...new Set([...s].map(Number))].sort() : parseChoice(s)
    return { value: { c }, ok: c.length > 0 && c.every(n => n >= 1 && n <= q.choices) }
  }
  if (q.type === 'short') return { value: { t: (q.answer.blanks?.length ?? 1) > 1 ? s.split(/\s*[/;]\s*/) : [s] }, ok: true }
  return { value: { t: [s] }, ok: true }
}
function cellText(q: Question, a: Answers[string] | undefined): string {
  if (!a) return ''
  if (q.type === 'ox') return a.c?.length ? (a.c[0] === 1 ? 'O' : 'X') : ''
  if (q.type === 'choice') return a.c?.join(',') ?? ''
  return a.t?.filter(Boolean).join(' / ') ?? ''
}

function TypeIn({ desk, done }: { desk: Desk; done: () => Promise<void> }) {
  const qs = desk.exam.questions
  interface Line { key: string; studentId?: string; number: string; name: string; sub?: Submission }
  const build = (): Line[] => desk.class
    ? desk.class.students.map(s => ({ key: s.id, studentId: s.id, number: s.number, name: s.name, sub: desk.submissions.find(x => x.studentId === s.id) }))
    : [...desk.submissions.map(s => ({ key: s.id, number: s.number, name: s.name, sub: s })), ...Array.from({ length: 5 }, (_, i) => ({ key: 'new' + i, number: '', name: '' }))]
  const [lines, setLines] = useState<Line[]>(build)
  const [cells, setCells] = useState<Record<string, Record<string, string>>>(() => Object.fromEntries(build().map(l => [l.key, Object.fromEntries(qs.map(q => [q.id, cellText(q, l.sub?.answers[q.id])]))])))
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const table = useRef<HTMLTableElement>(null)
  const toast = useToast(), ask = useAsk()
  const set = (row: string, qid: string, v: string) => { setCells(c => ({ ...c, [row]: { ...c[row], [qid]: v } })); setTouched(t => new Set(t).add(row)) }
  const focus = (r: number, c: number) => { const el = table.current?.querySelector<HTMLInputElement>(`[data-r="${r}"][data-c="${c}"]`); el?.focus(); el?.select() }
  const locked = (l: Line) => !!l.sub && l.sub.status === 'progress'
  const onKey = (e: KeyboardEvent, r: number, c: number) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); focus(r + 1, c) }
    if (e.key === 'ArrowUp') { e.preventDefault(); focus(r - 1, c) }
    const el = e.target as HTMLInputElement
    if (e.key === 'ArrowRight' && el.selectionEnd === el.value.length) { e.preventDefault(); focus(r, c + 1) }
    if (e.key === 'ArrowLeft' && el.selectionStart === 0) { e.preventDefault(); focus(r, c - 1) }
  }
  const onChange = (r: number, c: number, v: string) => {
    const q = qs[c], l = lines[r]
    const single = (x: Question | undefined) => !!x && (x.type === 'choice' || x.type === 'ox') && (x.answer.correct?.length ?? 1) <= 1
    // "24313"처럼 이어서 친 답은 한 칸에 하나씩 나눠 넣는다
    if (single(q) && /^[0-9oxOX]{2,}$/.test(v)) {
      let n = 0
      for (const ch of v) { if (!single(qs[c + n])) break; set(l.key, qs[c + n].id, ch); n++ }
      if (c + n < qs.length) focus(r, c + n)
      else focus(r + 1, 0)
      return
    }
    set(l.key, q.id, v)
    // 답이 하나인 선택형은 한 글자 치면 다음 칸으로
    if (single(q) && v.length === 1) {
      if (c + 1 < qs.length) focus(r, c + 1)
      else focus(r + 1, 0)
    }
  }
  const onPaste = (e: ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return
    e.preventDefault()
    const grid = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(x => x.split('\t'))
    setCells(old => {
      const next = { ...old }
      grid.forEach((row, i) => { const l = lines[r + i]; if (!l || locked(l)) return; next[l.key] = { ...next[l.key] }; row.forEach((v, j) => { const q = qs[c + j]; if (q) next[l.key][q.id] = v.trim() }) })
      return next
    })
    setTouched(t => { const n = new Set(t); grid.forEach((_, i) => { const l = lines[r + i]; if (l && !locked(l)) n.add(l.key) }); return n })
  }
  const bad = (l: Line) => qs.filter(q => !parseCell(q, cells[l.key]?.[q.id] ?? '').ok)
  const save = async () => {
    const targets = lines.filter(l => touched.has(l.key) && (l.studentId || l.number || l.name))
    const wrong = targets.filter(l => bad(l).length)
    if (wrong.length) { toast(`${wrong[0].number} ${wrong[0].name}의 ${bad(wrong[0])[0].no}번 칸을 확인해 주세요`, true); return }
    const others = targets.filter(l => l.sub && l.sub.source !== 'manual')
    if (others.length && !await ask({ title: '이미 낸 답안을 바꿀까요?', body: `${others.map(l => l.name).slice(0, 6).join(', ')}${others.length > 6 ? ' 등' : ''} ${others.length}명은 다른 방법으로 낸 답안이 있습니다. 입력한 답으로 바뀝니다.`, ok: '바꾸기' })) return
    setBusy(true)
    try {
      const items: BulkItem[] = targets.map(l => {
        const answers: Answers = {}
        for (const q of qs) {
          const old = l.sub?.answers[q.id], text = cells[l.key]?.[q.id] ?? ''
          // 손대지 않은 칸은 사진 답까지 그대로 둔다
          answers[q.id] = old && text === cellText(q, old) ? old : parseCell(q, text).value
        }
        return { studentId: l.studentId, number: l.number, name: l.name, source: 'manual', answers }
      })
      const r = await api.bulk(desk.assignment.id, items, true)
      setTouched(new Set())
      toast(`${r.saved}명의 답안을 채점했습니다`)
      await done()
    } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  return <>
    <div className="actions" style={{ marginBottom: 10 }}>
      <Btn kind="fill" busy={busy} disabled={!touched.size} onClick={save}>{touched.size ? `${touched.size}명 저장` : '저장'}</Btn>
      <span className="hint">번호를 치면 옆 칸으로 넘어갑니다. 무응답은 0, 답이 여러 개면 2,4처럼 적습니다. 엑셀에서 복사해 붙여도 됩니다.</span>
      {!desk.class && <Btn small onClick={() => setLines(l => [...l, { key: 'new' + l.length, number: '', name: '' }])}>줄 추가</Btn>}
    </div>
    <div className="gridwrap"><table className="sheetgrid" ref={table}>
      <thead><tr><th className="stick">학생</th>{qs.map(q => <th key={q.id}>{q.no}<small>{fmt(q.points)}</small></th>)}</tr></thead>
      <tbody>{lines.map((l, r) => <tr key={l.key}>
        <td className="stick">{l.studentId || l.sub ? `${l.number} ${l.name}` : <span className="actions"><input style={{ width: 56, minHeight: 28, padding: 2 }} aria-label="번호" placeholder="번호" value={l.number} onChange={e => setLines(x => x.map((y, k) => k === r ? { ...y, number: e.target.value } : y))} /><input style={{ width: 90, minHeight: 28, padding: 2 }} aria-label="이름" placeholder="이름" value={l.name} onChange={e => setLines(x => x.map((y, k) => k === r ? { ...y, name: e.target.value } : y))} /></span>}{locked(l) && <small> 응시 중</small>}</td>
        {qs.map((q, c) => { const v = cells[l.key]?.[q.id] ?? ''; return <td key={q.id} className={`cell ${q.type === 'short' || q.type === 'essay' ? 'wide' : ''} ${parseCell(q, v).ok ? '' : 'bad'}`}><input data-r={r} data-c={c} aria-label={`${l.name} ${q.no}번`} inputMode={q.type === 'choice' ? 'numeric' : 'text'} autoComplete="off" disabled={locked(l)} value={v} placeholder={l.sub?.answers[q.id]?.p?.length ? '사진' : ''} onFocus={e => e.target.select()} onChange={e => onChange(r, c, e.target.value)} onKeyDown={e => onKey(e, r, c)} onPaste={e => onPaste(e, r, c)} /></td> })}
      </tr>)}</tbody>
    </table></div>
  </>
}

// ---------- 엑셀 ----------
function ExcelIn({ desk, done }: { desk: Desk; done: () => Promise<void> }) {
  const [found, setFound] = useState<{ items: BulkItem[]; unknown: string[]; bad: string[]; cols: number } | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const qs = desk.exam.questions
  const read = async (f: File) => {
    try {
      const sheets = await readSheets(await f.arrayBuffer())
      for (const s of sheets) {
        // 머리줄: 이름(또는 번호) + 문항 번호들
        const hr = s.rows.findIndex(r => r.some(c => /^(이름|성명)$/.test(c.trim())) || r.some(c => /^(번호|학번)$/.test(c.trim())))
        if (hr < 0) continue
        const head = s.rows[hr].map(c => c.trim())
        const nameCol = head.findIndex(c => /^(이름|성명)$/.test(c)), numCol = head.findIndex(c => /^(번호|학번)$/.test(c))
        const norm = (x: string) => x.replace(/\s|번$|문항/g, '')
        const map = qs.map(q => head.findIndex((c, i) => i !== nameCol && i !== numCol && norm(c) === norm(q.no)))
        if (map.every(i => i < 0)) continue
        const items: BulkItem[] = [], unknown: string[] = [], bad: string[] = []
        for (const row of s.rows.slice(hr + 1)) {
          const name = nameCol >= 0 ? (row[nameCol] ?? '').trim() : '', number = numCol >= 0 ? (row[numCol] ?? '').trim() : ''
          if (!name && !number) continue
          const st = desk.class?.students.find(x => (!name || cleanName(x.name) === cleanName(name)) && (!number || cleanNumber(x.number) === cleanNumber(number) || cleanNumber(x.number) === cleanNumber(number).slice(-2).replace(/^0/, '')))
          if (desk.class && !st) { unknown.push(`${number} ${name}`.trim()); continue }
          const answers: Answers = {}
          qs.forEach((q, i) => { if (map[i] < 0) return; const p = parseCell(q, row[map[i]] ?? ''); if (!p.ok) bad.push(`${name || number} ${q.no}번`); answers[q.id] = p.value })
          items.push({ studentId: st?.id, number, name, source: 'manual', answers })
        }
        setFound({ items, unknown, bad, cols: map.filter(i => i >= 0).length })
        return
      }
      toast('"번호", "이름"과 문항 번호가 있는 줄을 찾지 못했습니다', true)
    } catch { toast('파일을 읽을 수 없습니다. .xlsx 파일인지 확인해 주세요', true) }
  }
  return <div className="panel">
    <p>OMR 판독기나 다른 프로그램에서 받은 응답 엑셀을 올리세요. 첫 줄에 <b>번호, 이름, 1, 2, 3 …</b>이 있고 아래에 학생별 답이 있으면 됩니다.</p>
    <div><FileButton accept=".xlsx" kind="fill" onFiles={f => read(f[0])}>엑셀 파일 고르기</FileButton></div>
    {found && <>
      <p><b>{found.items.length}명</b>, 문항 {found.cols}개를 찾았습니다.</p>
      {found.unknown.length > 0 && <p className="notice">명렬에 없는 학생 {found.unknown.length}명은 빠집니다: {found.unknown.slice(0, 10).join(', ')}</p>}
      {found.bad.length > 0 && <p className="notice">읽을 수 없는 답 {found.bad.length}개는 무응답으로 처리합니다: {found.bad.slice(0, 10).join(', ')}</p>}
      <Check label="이미 낸 답안이 있으면 덮어쓰기" checked={overwrite} onChange={setOverwrite} />
      <div><Btn kind="fill" busy={busy} disabled={!found.items.length} onClick={async () => {
        setBusy(true)
        try { const r = await api.bulk(desk.assignment.id, found.items, overwrite); toast(r.conflicts.length ? `${r.saved}명 저장, ${r.conflicts.length}명은 이미 낸 답안이 있어 건너뛰었습니다` : `${r.saved}명의 답안을 채점했습니다`); await done() } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
      }}>채점해서 저장</Btn></div>
    </>}
  </div>
}
