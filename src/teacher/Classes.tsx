import { useState } from 'react'
import { api } from '../api.ts'
import { readSheets } from '../import/load.ts'
import type { Student } from '../../shared/types.ts'
import { Btn, Empty, Field, FileButton, Link, Modal, Waiting, fmt, go, useAsk, useLoad, useToast } from '../ui.tsx'

/** "1 홍길동", "1<탭>홍길동", "홍길동" 을 모두 읽는다 */
export function parseRoster(text: string): { number: string; name: string }[] {
  const out: { number: string; name: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^(번호|이름|성명|순번|학번)/.test(line)) continue
    const cells = line.split(/[\t,]|\s{2,}/).map(s => s.trim()).filter(Boolean)
    let number = '', name = ''
    const nameCell = cells.find(c => /^[가-힣A-Za-z][가-힣A-Za-z ·.]{1,29}$/.test(c))
    const numCell = cells.find(c => /^\d{1,6}$/.test(c))
    if (nameCell) { name = nameCell; number = numCell ?? '' }
    else {
      const m = /^(\d{1,6})\s*[.)번]?\s*([가-힣A-Za-z].*)$/.exec(line)
      if (!m) continue
      number = m[1]
      name = m[2].trim()
    }
    out.push({ number: number || String(out.length + 1), name })
  }
  return out
}

export function Classes() {
  const { data, error, reload } = useLoad(api.classes, [])
  const [adding, setAdding] = useState(false)
  if (!data) return <Waiting error={error} onRetry={reload} />
  return <div className="page">
    <h1>학급</h1>
    <div className="classes">
      {data.map(c => <Link key={c.id} to={`/classes/${c.id}`} className="class-row"><b>{c.name}</b><span>{c.students.length}명</span></Link>)}
      {!data.length && <Empty title="아직 학급이 없습니다"><p>명렬을 붙여넣으면 이름이 인쇄된 답안지와 성적표를 만들 수 있습니다.</p></Empty>}
    </div>
    <div style={{ marginTop: 20 }}><Btn kind="fill" onClick={() => setAdding(true)}>학급 만들기</Btn></div>
    {adding && <RosterModal title="학급 만들기" withName onClose={() => setAdding(false)} onSave={async (name, list) => { const c = await api.createClass({ name, students: list }); go(`/classes/${c.id}`) }} />}
  </div>
}

function RosterModal({ title, withName, onClose, onSave }: { title: string; withName?: boolean; onClose: () => void; onSave: (name: string, list: { number: string; name: string }[]) => Promise<void> }) {
  const [name, setName] = useState(''), [text, setText] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const list = parseRoster(text)
  const fromFile = async (f: File) => {
    try {
      if (/\.xlsx$/i.test(f.name)) {
        const sheets = await readSheets(await f.arrayBuffer())
        const best = sheets.map(s => s.rows.map(r => r.join('\t')).join('\n')).sort((a, b) => parseRoster(b).length - parseRoster(a).length)[0]
        setText(parseRoster(best).map(s => `${s.number}\t${s.name}`).join('\n'))
      } else setText(await f.text())
    } catch { setError('파일을 읽을 수 없습니다. .xlsx 또는 .csv 파일인지 확인해 주세요.') }
  }
  return <Modal title={title} onClose={onClose} foot={<><Btn onClick={onClose}>취소</Btn><Btn kind="fill" busy={busy} disabled={(withName && !name.trim()) || !list.length} onClick={async () => { setBusy(true); try { await onSave(name, list) } catch (e) { setError((e as Error).message); setBusy(false) } }}>{list.length ? `${list.length}명 저장` : '저장'}</Btn></>}>
    {withName && <Field label="학급 이름"><input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="예: 2학년 3반" /></Field>}
    <Field label="명렬" hint="나이스나 엑셀에서 번호와 이름을 복사해 붙이세요. 한 줄에 한 명입니다."><textarea rows={9} value={text} onChange={e => setText(e.target.value)} placeholder={'1  김가온\n2  이나래\n3  박다온'} /></Field>
    <div className="actions"><FileButton small accept=".xlsx,.csv,.txt" onFiles={f => fromFile(f[0])}>엑셀에서 가져오기</FileButton><small>{list.length ? `${list.length}명을 읽었습니다.` : ''}</small></div>
    {error && <p className="error">{error}</p>}
  </Modal>
}

export function ClassPage({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api.history(id), [id])
  const [edit, setEdit] = useState<Partial<Student>[] | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const toast = useToast(), ask = useAsk()
  if (!data) return <Waiting error={error} onRetry={reload} />
  const list = edit ?? data.class.students
  const save = async () => { try { await api.saveClass(id, { name: name ?? undefined, students: list }); setEdit(null); setName(null); await reload(); toast('저장했습니다') } catch (e) { toast((e as Error).message, true) } }
  const set = (i: number, p: Partial<Student>) => setEdit(list.map((s, k) => k === i ? { ...s, ...p } : s))
  return <div className="page wide">
    <div className="actions"><Link to="/classes" className="textlink">학급 목록</Link></div>
    <div className="exam-head"><input className="exam-title" aria-label="학급 이름" value={name ?? data.class.name} onChange={e => setName(e.target.value)} /><span className="exam-sum">{data.class.students.length}명</span>{(edit || name !== null) && <Btn kind="fill" onClick={save}>저장</Btn>}</div>
    {data.tests.length > 0 && <section className="section" style={{ marginTop: 8 }}>
      <h2>누적 성적</h2>
      <div className="gridwrap"><table className="sheetgrid"><thead><tr><th className="stick">학생</th>{data.tests.map(t => <th key={t.assignmentId}><Link to={`/exam/${t.examId}/scores?a=${t.assignmentId}`}>{t.title}</Link><small>{fmt(t.max)}점 만점</small></th>)}<th>평균(백분율)</th></tr></thead>
        <tbody>{data.class.students.map(s => {
          const rates = data.tests.map(t => t.scores[s.id] ? t.scores[s.id].score / (t.max || 1) * 100 : null).filter((v): v is number => v !== null)
          return <tr key={s.id}><td className="stick">{s.number} {s.name}</td>{data.tests.map(t => { const v = t.scores[s.id]; return <td key={t.assignmentId} className={v?.pending ? 'pending' : ''}>{v ? fmt(v.score) : <span className="blank">–</span>}</td> })}<td className="score">{rates.length ? fmt(Math.round(rates.reduce((a, b) => a + b, 0) / rates.length * 10) / 10) : ''}</td></tr>
        })}</tbody></table></div>
    </section>}
    <section className="section">
      <h2>명렬</h2>
      <div className="gridwrap" style={{ maxHeight: 'none' }}><table className="roster"><thead><tr><th style={{ width: 90 }}>번호</th><th>이름</th><th style={{ width: 120 }}>확인번호</th><th style={{ width: 70 }} /></tr></thead>
        <tbody>{list.map((s, i) => <tr key={s.id ?? i}><td><input aria-label="번호" value={s.number ?? ''} onChange={e => set(i, { number: e.target.value })} /></td><td><input aria-label="이름" value={s.name ?? ''} onChange={e => set(i, { name: e.target.value })} /></td><td><input aria-label="확인번호" value={s.pin ?? ''} maxLength={4} onChange={e => set(i, { pin: e.target.value.replace(/\D/g, '') })} /></td><td><Btn small kind="plain" onClick={() => setEdit(list.filter((_, k) => k !== i))}>빼기</Btn></td></tr>)}</tbody></table></div>
      <div className="actions">
        <Btn small onClick={() => setEdit([...list, { number: String(list.length + 1), name: '' }])}>한 명 추가</Btn>
        <Btn small onClick={() => setAdding(true)}>명렬 붙여넣어 추가</Btn>
        {edit && <><Btn small kind="fill" onClick={save}>저장</Btn><Btn small kind="plain" onClick={() => setEdit(null)}>되돌리기</Btn></>}
        <Btn small kind="danger" onClick={async () => {
          if (!await ask({ title: '학급을 삭제할까요?', body: `${data.class.name}의 명렬이 지워집니다.`, ok: '삭제', danger: true })) return
          try { await api.deleteClass(id); go('/classes') } catch (e) { toast((e as Error).message, true) }
        }}>학급 삭제</Btn>
      </div>
    </section>
    {adding && <RosterModal title="명렬 붙여넣어 추가" onClose={() => setAdding(false)} onSave={async (_, add) => { await api.saveClass(id, { students: [...data.class.students, ...add] }); setAdding(false); await reload() }} />}
  </div>
}
