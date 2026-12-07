import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { api, type AiInfo, type ApiError } from '../api.ts'
import { QTYPE_LABEL, type Exam, type Passage, type QType, type Question, type Region } from '../../shared/types.ts'
import { needsKey } from '../../shared/grade.ts'
import { cropAndUpload, mergeKey, readKeyFile, readKeyText, readStructure, resegment, serverPages, type PageSource } from '../import/build.ts'
import { ACCEPT, loadDocument } from '../import/load.ts'
import { splitBlanks } from '../import/answerkey.ts'
import { uid } from '../import/textmode.ts'
import { applySuggestion, hasAnswer } from '../import/aikey.ts'
import { Bubble, Btn, Check, Empty, Field, FileButton, Link, Modal, NumberInput, choiceLabel, fmt, useAsk, useLoad, useToast } from '../ui.tsx'
import { PageBoard } from './PageBoard.tsx'
import { QuestionBody } from '../student/QuestionBody.tsx'

export function Questions({ exam, onChange: emit, locked, flush }: { exam: Exam; onChange: (e: Exam) => void; locked: boolean; flush: () => Promise<void> }) {
  const [sel, setSel] = useState<string | null>(exam.questions[0]?.id ?? null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const [detail, setDetail] = useState(false)
  const [busy, setBusy] = useState('')
  const [aiOpen, setAiOpen] = useState(false)
  const ai = useLoad(api.ai, [])
  const aiOn = !!ai.data?.enabled
  const toast = useToast(), ask = useAsk()
  const ref = useRef(exam)
  ref.current = exam
  // 같은 순간에 두 번 고쳐도 앞의 변경이 사라지지 않게 한다
  const onChange = (e: Exam) => { ref.current = e; emit(e) }
  const pages = useMemo<PageSource>(() => serverPages(exam), [exam.id, exam.pages]) // eslint-disable-line react-hooks/exhaustive-deps
  const listRef = useRef<HTMLDivElement>(null)

  const setQ = (id: string, patch: Partial<Question>) => onChange({ ...ref.current, questions: ref.current.questions.map(q => q.id === id ? { ...q, ...patch } : q) })
  const select = (id: string | null, scroll = false) => {
    setSel(id)
    if (scroll && id) requestAnimationFrame(() => listRef.current?.querySelector(`[data-q="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
  }

  // 영역이 바뀌면 문항 그림을 다시 자른다
  const recrop = async (id: string, regions: Region[]) => {
    try {
      const image = regions.length ? await cropAndUpload(regions, pages, exam.id) : undefined
      const cur = ref.current
      onChange({ ...cur, questions: cur.questions.map(q => q.id === id ? { ...q, image } : q), passages: cur.passages.map(p => p.id === id ? { ...p, image } : p) })
    } catch (e) { toast((e as Error).message, true) }
  }
  const setRegions = (id: string, regions: Region[]) => {
    const cur = ref.current
    onChange({
      ...cur,
      questions: cur.questions.map(q => q.id === id ? { ...q, regions, flags: q.flags?.filter(f => !/영역|넘어가는/.test(f)) } : q),
      passages: cur.passages.map(p => p.id === id ? { ...p, regions } : p),
    })
    void recrop(id, regions)
  }
  const nextNo = () => String(Math.max(0, ...ref.current.questions.map(q => Number(q.no)).filter(Number.isFinite)) + 1)
  const addQuestion = (region?: Region): string => {
    const cur = ref.current
    // 종이 위의 위치 순서대로 끼워 넣는다
    let at = cur.questions.length
    if (region) {
      const pos = (r: Region) => r.page * 10 + (r.x > 0.45 ? 1 : 0) * 5 + r.y
      const i = cur.questions.findIndex(x => x.regions[0] && pos(x.regions[0]) > pos(region))
      if (i >= 0) at = i
    }
    const near = cur.questions[at - 1] ?? cur.questions[at]
    const q: Question = { id: uid(), no: nextNo(), type: near?.type ?? 'choice', points: near?.points ?? 5, choices: near ? near.choices : 5, answer: {}, regions: region ? [region] : [], text: '', html: region ? undefined : '<p>문제를 입력하세요</p>' }
    onChange({ ...cur, questions: [...cur.questions.slice(0, at), q, ...cur.questions.slice(at)] })
    if (region) void recrop(q.id, [region])
    select(q.id, true)
    return q.id
  }
  const toPassage = (id: string) => {
    const cur = ref.current
    const q = cur.questions.find(x => x.id === id)
    if (!q) return
    const i = cur.questions.findIndex(x => x.id === id)
    const p: Passage = { id: uid(), label: `[지문 ${cur.passages.length + 1}]`, regions: q.regions, image: q.image, html: q.image ? undefined : q.html, text: q.text }
    const next = cur.questions[i + 1]
    onChange({ ...cur, passages: [...cur.passages, p], questions: cur.questions.filter(x => x.id !== id).map(x => x.id === next?.id ? { ...x, passageId: p.id } : x) })
    toast('지문으로 바꾸었습니다. 이 지문을 쓰는 문항에서 지문을 골라 주세요')
    select(next?.id ?? null)
  }
  const remove = async (id: string, quiet = false) => {
    const q = ref.current.questions.find(x => x.id === id), p = ref.current.passages.find(x => x.id === id)
    if (locked && !quiet && q && !await ask({ title: `${q.no}번 문항을 삭제할까요?`, body: '이미 배포한 시험입니다. 이 문항의 학생 답과 점수가 성적에서 빠집니다.', ok: '삭제', danger: true })) return
    const cur = ref.current
    const i = cur.questions.findIndex(x => x.id === id)
    onChange({
      ...cur, questions: cur.questions.filter(x => x.id !== id).map(x => x.passageId === id ? { ...x, passageId: undefined } : x),
      passages: cur.passages.filter(x => x.id !== id),
    })
    if (p) toast('지문을 지웠습니다')
    select(cur.questions[i + 1]?.id ?? cur.questions[i - 1]?.id ?? null)
  }
  const renumber = () => { let n = 0; onChange({ ...exam, questions: exam.questions.map(q => /^\d+$/.test(q.no) ? { ...q, no: String(++n) } : q) }) }
  const spread = () => {
    const n = exam.questions.length
    if (!n) return
    const base = Math.floor(100 / n)
    let rest = 100 - base * n
    const extra = new Set([...exam.questions].sort((a, b) => Number(b.type === 'essay') - Number(a.type === 'essay')).filter(() => rest-- > 0).map(q => q.id))
    onChange({ ...exam, questions: exam.questions.map(q => ({ ...q, points: base + (extra.has(q.id) ? 1 : 0) })) })
  }

  const applyKeyMap = (map: Parameters<typeof mergeKey>[1]) => {
    const r = mergeKey(ref.current.questions, map)
    if (!r.matched) { toast('문항과 맞는 정답을 찾지 못했습니다', true); return false }
    onChange({ ...ref.current, questions: r.questions })
    toast(`정답 ${r.matched}개를 채웠습니다`)
    return true
  }
  const keyFile = async (f: File) => {
    setBusy('정답 파일을 읽는 중')
    try { const { caps } = await api.env(); if (applyKeyMap(await readKeyFile(f, caps, setBusy))) setKeyOpen(false) } catch (e) { toast((e as Error).message, true) } finally { setBusy('') }
  }
  const redo = async (columns: 'auto' | 1 | 2) => {
    if (!exam.pdfId && !exam.sourceId) return
    if (!await ask({ title: '문항을 다시 나눌까요?', body: '지금까지 고친 문항 영역과 정답, 배점이 처음 상태로 바뀝니다.', ok: '다시 나누기', danger: true })) return
    setBusy('원본을 다시 읽는 중')
    try {
      const { caps } = await api.env()
      const bytes = await api.file((exam.pdfId ?? exam.sourceId)!)
      const file = new File([bytes as BlobPart], exam.pdfId ? 'source.pdf' : exam.sourceName)
      const doc = await loadDocument(file, setBusy, caps)
      // 원본(한글·워드·파워포인트·엑셀)이 있으면 글자 구조도 다시 읽어 선지·정답을 채운다
      const det = exam.sourceId && exam.sourceId !== exam.pdfId ? await readStructure(new File([await api.file(exam.sourceId) as BlobPart], exam.sourceName), caps) : null
      const r = resegment(doc, { columns }, det, !!exam.cleaned)
      if (!r.questions.length) { toast('문항을 찾지 못해 그대로 두었습니다', true); return }
      for (const [i, x] of [...r.passages, ...r.questions].entries()) { setBusy(`문항 그림을 자르는 중 (${i + 1})`); x.image = await cropAndUpload(x.regions, pages, exam.id) }
      onChange({ ...ref.current, questions: r.questions, passages: r.passages })
      select(r.questions[0]?.id ?? null)
      toast(`${r.questions.length}문항으로 다시 나누었습니다`)
    } catch (e) { toast((e as Error).message, true) } finally { setBusy('') }
  }

  // AI 정답·해설: 서버가 저장된 시험을 읽으므로 먼저 저장하고, 세 문항씩 동시에 묻는다
  const runAi = async (ids: string[]) => {
    if (!ids.length || busy) return
    await flush()
    let done = 0, failed = 0, filled = 0, differ = 0, stop = ''
    const queue = [...ids]
    setBusy(`AI가 문항을 푸는 중 (0/${ids.length})`)
    const worker = async () => {
      while (queue.length && !stop) {
        const id = queue.shift()!
        try {
          const s = await api.aiSuggest(exam.id, id)
          const cur = ref.current
          const q = cur.questions.find(x => x.id === id)
          if (q) {
            const next = applySuggestion(q, s)
            if (!hasAnswer(q) && hasAnswer(next)) filled++
            if (next.flags?.some(f => f.startsWith('원본 정답과 AI 답'))) differ++
            onChange({ ...cur, questions: cur.questions.map(x => x.id === id ? next : x) })
          }
        } catch (e) {
          failed++
          // 키·연결·한도 문제는 다른 문항도 똑같이 실패하므로 멈춘다
          if ([0, 400, 401, 403, 429, 502].includes((e as ApiError).status)) stop = (e as Error).message
        }
        done++
        setBusy(`AI가 문항을 푸는 중 (${done}/${ids.length})`)
      }
    }
    await Promise.all([worker(), worker(), worker()])
    setBusy('')
    if (stop) toast(stop, true)
    else toast(`AI가 ${done - failed}문항을 풀었습니다. 정답 ${filled}개를 채웠습니다${differ ? `. 원본 정답과 다른 문항 ${differ}개` : ''}${failed ? `. ${failed}문항은 실패했습니다` : ''}`, failed > 0)
  }

  // 숫자키로 정답을 찍고 다음 문항으로
  const onKey = (e: KeyboardEvent, q: Question) => {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return
    const i = exam.questions.findIndex(x => x.id === q.id)
    const move = (d: number) => {
      const n = exam.questions[i + d]
      if (!n) return
      select(n.id)
      listRef.current?.querySelector<HTMLElement>(`[data-q="${n.id}"]`)?.focus()
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
    if (q.type === 'choice' || q.type === 'ox') {
      const n = q.type === 'ox' ? ({ o: 1, x: 2, 1: 1, 2: 2 } as Record<string, number>)[e.key.toLowerCase()] : Number(e.key)
      if (n >= 1 && n <= q.choices) {
        e.preventDefault()
        setQ(q.id, { answer: { ...q.answer, correct: [n] } })
        if (!e.shiftKey) move(1)
      }
    }
  }

  const missing = exam.questions.filter(needsKey).length
  const flagged = exam.questions.filter(q => q.flags?.length).length
  const hasPages = exam.pages.length > 0

  return <div className={`review ${hasPages ? '' : 'solo'}`}>
    {hasPages && <PageBoard exam={exam} selected={sel} onSelect={id => select(id, true)} onRegions={setRegions} onAdd={r => addQuestion(r)}
      onAppend={(id, r) => { const x = ref.current.questions.find(q => q.id === id) ?? ref.current.passages.find(p => p.id === id); if (x) setRegions(id, [...x.regions, r]) }}
      onToPassage={toPassage} onRemove={remove} />}
    <section className="qpane">
      <div className="qtools">
        <Btn kind={missing ? 'fill' : 'line'} small onClick={() => setKeyOpen(true)}>정답 한 번에 넣기</Btn>
        {aiOn && <Btn small onClick={() => setAiOpen(true)} disabled={!exam.questions.length || !!busy}>AI 정답·해설</Btn>}
        <Btn small onClick={async () => { await flush(); setPreview(true) }} disabled={!exam.questions.length}>학생 화면 미리 보기</Btn>
        <details className="more"><summary className="btn line small">더 보기</summary><div className="menu">
          <button type="button" onClick={() => addQuestion()}>문항 직접 추가</button>
          <button type="button" onClick={spread}>배점 100점으로 고르게</button>
          <button type="button" onClick={renumber}>번호 다시 매기기</button>
          {hasPages && !locked && <><button type="button" onClick={() => redo('auto')}>문항 다시 나누기 (자동)</button><button type="button" onClick={() => redo(1)}>1단으로 다시 나누기</button><button type="button" onClick={() => redo(2)}>2단으로 다시 나누기</button></>}
          {exam.sourceId && <a href={`/api/files/${exam.sourceId}`}>올린 원본 내려받기</a>}
        </div></details>
        {busy && <span className="busy-text"><span className="spin" aria-hidden />{busy}</span>}
      </div>
      {flagged > 0 && <p className="notice">확인이 필요한 문항이 {flagged}개 있습니다. <button type="button" onClick={() => { const q = exam.questions.find(x => x.flags?.length); if (q) select(q.id, true) }}>처음 문항으로 가기</button></p>}
      <p className="keyhint">문항을 고르고 숫자키를 누르면 정답이 칠해지고 다음 문항으로 넘어갑니다.</p>
      <div className="qlist" ref={listRef}>
        {exam.questions.map((q, i) => <Row key={q.id} q={q} exam={exam} on={sel === q.id} detail={detail} onAi={aiOn && ai.data?.hasKey && !busy ? () => runAi([q.id]) : undefined} onDetail={() => setDetail(!detail)} onSelect={() => select(q.id)} onKey={e => onKey(e, q)} set={p => setQ(q.id, p)} remove={() => remove(q.id)}
          move={d => { const l = [...exam.questions]; const j = i + d; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; onChange({ ...exam, questions: l }) }} />)}
        {!exam.questions.length && <Empty title="문항이 없습니다"><p>{hasPages ? '왼쪽 시험지에서 문항 하나를 끌어 네모로 지정하세요. 지정할 때마다 문항이 하나씩 늘어납니다.' : '위의 "더 보기"에서 문항을 추가하세요.'}</p></Empty>}
      </div>
    </section>
    {keyOpen && <KeyModal busy={busy} onClose={() => setKeyOpen(false)} onFile={keyFile} onText={t => { if (applyKeyMap(readKeyText(t))) setKeyOpen(false) }} />}
    {preview && <PreviewModal exam={exam} start={sel} onClose={() => setPreview(false)} />}
    {aiOpen && ai.data && <AiModal exam={exam} ai={ai.data} onClose={() => setAiOpen(false)} onRun={ids => { setAiOpen(false); void runAi(ids) }} />}
  </div>
}
function Row({ q, exam, on, detail, onDetail, onSelect, onKey, set, remove, move, onAi }: { q: Question; exam: Exam; on: boolean; detail: boolean; onAi?: () => void; onDetail: () => void; onSelect: () => void; onKey: (e: KeyboardEvent) => void; set: (p: Partial<Question>) => void; remove: () => void; move: (d: number) => void }) {
  const toggle = (n: number) => {
    const cur = q.answer.correct ?? []
    const correct = cur.includes(n) ? cur.filter(x => x !== n) : [...cur, n].sort((a, b) => a - b)
    set({ answer: { ...q.answer, correct } })
  }
  const setType = (type: QType) => set({
    type, choices: type === 'choice' ? (q.choices >= 2 && q.type === 'choice' ? q.choices : 5) : type === 'ox' ? 2 : 0,
    answer: type === 'choice' || type === 'ox' ? { correct: undefined, rule: 'all' } : type === 'short' ? { blanks: q.answer.model ? splitBlanks(q.answer.model) : q.answer.blanks } : { model: q.answer.model ?? q.answer.blanks?.map(b => b.join(' | ')).join('\n') },
    flags: q.flags?.filter(f => !/유형|선지/.test(f)),
  })
  return <article className={`qrow ${on ? 'on' : ''} ${needsKey(q) ? 'nokey' : ''}`} data-q={q.id} tabIndex={0} onFocus={onSelect} onClick={onSelect} onKeyDown={onKey}>
    <i className="tick" aria-hidden />
    <div className="qrow-main">
      <input className="qno" aria-label="문항 번호" value={q.no} onChange={e => set({ no: e.target.value })} />
      <select className="qtype" aria-label="문항 유형" value={q.type} onChange={e => setType(e.target.value as QType)}>{(Object.keys(QTYPE_LABEL) as QType[]).map(t => <option key={t} value={t}>{QTYPE_LABEL[t]}</option>)}</select>
      <div className="qanswer">
        {q.answer.rule === 'bonus' ? <span className="bonus">모두 정답 처리</span>
          : q.type === 'choice' || q.type === 'ox'
            ? <div className="bubbles">{Array.from({ length: q.choices }, (_, k) => k + 1).map(n => <Bubble key={n} size="s" on={!!q.answer.correct?.includes(n)} label={choiceLabel(q.type, n)} onClick={() => toggle(n)} />)}</div>
            : q.type === 'short'
              ? <BlankInput value={q.answer.blanks} onChange={blanks => set({ answer: { ...q.answer, blanks } })} />
              : <span className="essay-note">{q.answer.model ? <>모범 답안: {q.answer.model.slice(0, 40)}{q.answer.model.length > 40 ? '…' : ''}</> : '직접 채점'}</span>}
      </div>
      <span className="qpoints"><NumberInput label="배점" value={q.points} onChange={points => set({ points, flags: q.flags?.filter(f => !/배점/.test(f)) })} />점</span>
    </div>
    {q.flags?.length ? <p className="qflag">{q.flags.join(', ')} <button type="button" onClick={() => set({ flags: [] })}>확인함</button></p> : null}
    {on && !detail && !exam.pages.length && <div className="qmore"><QuestionBody q={q} /></div>}
    {on && (q.answer.correct?.length ?? 0) > 1 && <div className="rulepick" role="radiogroup" aria-label="복수 정답 처리">
      {([['all', '모두 골라야 정답'], ['any', '하나만 골라도 정답']] as const).map(([v, l]) => <label key={v}><input type="radio" checked={(q.answer.rule ?? 'all') === v} onChange={() => set({ answer: { ...q.answer, rule: v } })} />{l}</label>)}
    </div>}
    {on && <button type="button" className="textlink qdetail" aria-expanded={detail} onClick={onDetail}>{detail ? '자세히 닫기' : '자세히 (선지 수, 지문, 해설, 순서)'}</button>}
    {on && detail && <div className="qmore">
      {!exam.pages.length && <QuestionBody q={q} />}
      {q.type === 'short' && <div className="inline">
        <span className="hint">빈칸이 여러 개면 줄을 바꿔 적고, 같은 답으로 인정할 표현은 | 로 나눕니다.</span>
        <Check label="빈칸 순서를 바꿔 써도 정답" checked={!!q.answer.anyOrder} onChange={anyOrder => set({ answer: { ...q.answer, anyOrder } })} />
      </div>}
      {q.type === 'essay' && <>
        <Field label="모범 답안, 채점 기준"><textarea rows={3} value={q.answer.model ?? ''} onChange={e => set({ answer: { ...q.answer, model: e.target.value } })} /></Field>
        <Field label="핵심어" hint="쉼표로 나눕니다. 채점할 때 학생 글에서 표시해 줍니다."><input defaultValue={q.answer.keywords?.join(', ') ?? ''} onBlur={e => set({ answer: { ...q.answer, keywords: e.target.value.split(',').map(s => s.trim()).filter(Boolean) } })} /></Field>
      </>}
      <div className="grid2">
        {q.type === 'choice' && <Field label="선지 수"><select value={q.choices} onChange={e => set({ choices: Number(e.target.value) })}>{[2, 3, 4, 5, 6, 7, 8].map(n => <option key={n}>{n}</option>)}</select></Field>}
        {exam.passages.length > 0 && <Field label="함께 볼 지문"><select value={q.passageId ?? ''} onChange={e => set({ passageId: e.target.value || undefined })}><option value="">없음</option>{exam.passages.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>}
        <Field label="영역, 성취기준"><input value={q.area ?? ''} onChange={e => set({ area: e.target.value || undefined })} /></Field>
        <Field label="난이도"><select value={q.level ?? ''} onChange={e => set({ level: e.target.value || undefined })}><option value="">-</option>{['하', '중', '상'].map(l => <option key={l}>{l}</option>)}{q.level && !['하', '중', '상'].includes(q.level) && <option>{q.level}</option>}</select></Field>
      </div>
      {!exam.pages.length || q.html ? <Field label="문제 글"><textarea rows={3} defaultValue={htmlToText(q.html ?? '')} onBlur={e => { const t = e.target.value; if (t !== htmlToText(q.html ?? '')) set({ html: textToHtml(t), text: t }) }} /></Field> : null}
      <Field label="해설" hint="결과를 '정답과 해설까지' 공개하면 학생에게 보입니다."><textarea rows={2} value={q.explain ?? ''} onChange={e => set({ explain: e.target.value || undefined })} /></Field>
      <div className="qacts">
        <Btn small onClick={() => move(-1)}>위로</Btn><Btn small onClick={() => move(1)}>아래로</Btn>
        <Btn small onClick={() => set({ answer: { ...q.answer, rule: q.answer.rule === 'bonus' ? 'all' : 'bonus' } })}>{q.answer.rule === 'bonus' ? '모두 정답 취소' : '모두 정답 처리'}</Btn>
        {onAi && <Btn small onClick={onAi}>이 문항 AI 정답·해설</Btn>}
        <Btn small kind="danger" onClick={remove}>문항 삭제</Btn>
      </div>
    </div>}
  </article>
}

function BlankInput({ value, onChange }: { value?: string[][]; onChange: (v: string[][]) => void }) {
  const join = (v?: string[][]) => (v ?? []).map(b => b.join(' | ')).join('\n')
  const [text, set] = useState(join(value))
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) set(join(value)) }, [value])
  const rows = Math.max(1, Math.min(5, text.split('\n').length))
  return <textarea className="blanks" aria-label="정답" rows={rows} value={text} placeholder="정답" onFocus={() => { focused.current = true }}
    onChange={e => { set(e.target.value); onChange(e.target.value.split('\n').map(l => l.split('|').map(s => s.trim()).filter(Boolean)).filter(b => b.length)) }}
    onBlur={() => { focused.current = false; set(join(value)) }} />
}

const htmlToText = (h: string) => { const d = new DOMParser().parseFromString(h.replace(/<br\s*\/?>/g, '\n').replace(/<\/p>\s*<p>/g, '\n'), 'text/html'); return d.body.textContent ?? '' }
const textToHtml = (t: string) => t.split('\n').map(l => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || '<br>'}</p>`).join('')

/** AI에 물을 문항 고르기. 무엇이 밖으로 나가는지 매번 보여 준다 */
function AiModal({ exam, ai, onClose, onRun }: { exam: Exam; ai: AiInfo; onClose: () => void; onRun: (ids: string[]) => void }) {
  const missing = exam.questions.filter(q => !hasAnswer(q))
  const [mode, setMode] = useState<'missing' | 'all'>(missing.length ? 'missing' : 'all')
  const ids = (mode === 'missing' ? missing : exam.questions).map(q => q.id)
  return <Modal title="AI 정답·해설" onClose={onClose} foot={<><Btn onClick={onClose}>닫기</Btn>{ai.hasKey && <Btn kind="fill" disabled={!ids.length} onClick={() => onRun(ids)}>{ids.length}문항 AI에 묻기</Btn>}</>}>
    {!ai.hasKey ? <p>설정에서 API 키를 먼저 넣어 주세요. <Link to="/settings" className="textlink">설정으로 가기</Link></p> : <>
      <div className="modepick" role="radiogroup" aria-label="물어볼 문항">
        <button type="button" role="radio" aria-checked={mode === 'missing'} className={mode === 'missing' ? 'on' : ''} disabled={!missing.length} onClick={() => setMode('missing')}>
          <b>정답이 빈 문항만 ({missing.length}개)</b><small>정답과 해설을 채웁니다.</small>
        </button>
        <button type="button" role="radio" aria-checked={mode === 'all'} className={mode === 'all' ? 'on' : ''} onClick={() => setMode('all')}>
          <b>모든 문항 ({exam.questions.length}개)</b><small>빈 정답과 해설을 채우고, 이미 넣은 정답은 그대로 둔 채 AI 답과 다르면 표시합니다.</small>
        </button>
      </div>
      <p className="hint">문항마다 문제 글, 선지, 공통 지문, 문제 그림이 Anthropic(Claude) 서버로 전송됩니다. 학생 정보는 보내지 않습니다. 문항 수만큼 요금이 나가고, AI가 채운 정답에는 확인 표시가 붙습니다.</p>
    </>}
  </Modal>
}

function KeyModal({ onClose, onFile, onText, busy }: { onClose: () => void; onFile: (f: File) => void; onText: (t: string) => void; busy: string }) {
  const [text, set] = useState('')
  return <Modal title="정답 한 번에 넣기" onClose={onClose} foot={<><Btn onClick={onClose}>닫기</Btn><Btn kind="fill" disabled={!text.trim()} onClick={() => onText(text)}>붙여넣은 정답 채우기</Btn></>}>
    <div className="keyfile">
      <p>정답표, 이원목적분류표(문항정보표), 교사용 정답지를 그대로 올리세요. 배점, 난이도, 영역이 있으면 함께 읽습니다.</p>
      <FileButton accept={ACCEPT} onFiles={f => onFile(f[0])} busy={!!busy}>{busy || '정답 파일 고르기'}</FileButton>
    </div>
    <Field label="또는 붙여넣기"><textarea rows={7} value={text} onChange={e => set(e.target.value)} placeholder={'1. ③  2. ①  3. ⑤\n서답형 1. 2 g/cm³\n\n엑셀 정답표를 복사해서 붙여도 됩니다.'} /></Field>
  </Modal>
}

function PreviewModal({ exam, start, onClose }: { exam: Exam; start: string | null; onClose: () => void }) {
  const [i, set] = useState(Math.max(0, exam.questions.findIndex(q => q.id === start)))
  const q = exam.questions[i]
  const p = exam.passages.find(x => x.id === q?.passageId)
  if (!q) return null
  return <Modal title={`학생 화면 미리 보기: ${q.no}번 (${fmt(q.points)}점)`} wide onClose={onClose} foot={<><Btn disabled={i === 0} onClick={() => set(i - 1)}>이전 문항</Btn><Btn kind="fill" disabled={i === exam.questions.length - 1} onClick={() => set(i + 1)}>다음 문항</Btn></>}>
    <div className="preview">
      {p && <div className="preview-passage"><QuestionBody q={p} /></div>}
      <QuestionBody q={q} />
      <div className="bubbles center">{(q.type === 'choice' || q.type === 'ox') && Array.from({ length: q.choices }, (_, k) => <Bubble key={k} size="l" on={false} label={choiceLabel(q.type, k + 1)} />)}</div>
      {(q.type === 'short' || q.type === 'essay') && <textarea disabled rows={q.type === 'essay' ? 5 : 1} placeholder="학생이 답을 적는 칸" />}
    </div>
  </Modal>
}
