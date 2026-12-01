import { useRef, useState, type DragEvent } from 'react'
import { api } from '../api.ts'
import { importExam, importText } from '../import/build.ts'
import { ACCEPT } from '../import/load.ts'
import { Btn, Empty, Field, Link, Modal, Waiting, go, useAsk, useLoad, useToast, when, fmt } from '../ui.tsx'

const KEYNAME = /정답|답안|답지|이원|정보표|해설|answer/i

export function Home() {
  const { data: exams, error, reload } = useLoad(api.exams, [])
  const toast = useToast(), ask = useAsk()
  const [paste, setPaste] = useState(false)
  return <div className="page">
    <Intake onPaste={() => setPaste(true)} onDone={id => go(`/exam/${id}/questions`)} />
    {!exams ? <Waiting error={error} onRetry={reload} /> : exams.length === 0
      ? <Empty title="아직 만든 시험이 없습니다"><p>위에 시험지 파일을 놓으면 첫 시험이 만들어집니다.</p></Empty>
      : <section className="list">
        <h2 className="list-title">내 시험</h2>
        <ul className="exam-list">
          {exams.map(e => <li key={e.id} className="exam-row">
            <Link to={`/exam/${e.id}/questions`} className="exam-main">
              <span className="exam-name">{e.title}</span>
              <span className="exam-meta">{e.questionCount}문항, {fmt(e.totalPoints)}점{e.missingKeys > 0 && <em className="warn"> 정답 {e.missingKeys}개 비어 있음</em>}</span>
            </Link>
            <div className="exam-runs">
              {e.assignments.map(a => <Link key={a.id} to={`/exam/${e.id}/${a.pending ? 'grade' : 'collect'}?a=${a.id}`} className={`run ${a.state}`}>
                <b>{a.className || a.code}</b>
                <span>{a.state === 'open' ? '진행 중' : a.state === 'before' ? '시작 전' : '마감'} {a.submitted}{a.size ? `/${a.size}` : ''}명{a.pending ? `, 채점 대기 ${a.pending}` : ''}</span>
              </Link>)}
              {!e.assignments.length && <Link to={`/exam/${e.id}/share`} className="run none">배포하기</Link>}
            </div>
            <span className="exam-date">{when(e.updatedAt)}</span>
            <details className="more"><summary aria-label="더 보기">⋯</summary><div className="menu">
              <button type="button" onClick={async () => { const c = await api.copyExam(e.id); toast('사본을 만들었습니다'); go(`/exam/${c.id}/questions`) }}>사본 만들기</button>
              <button type="button" className="danger" onClick={async () => {
                const n = e.assignments.reduce((s, a) => s + a.submitted, 0)
                if (!await ask({ title: '시험을 삭제할까요?', body: `"${e.title}"과 배포 ${e.assignments.length}개, 제출 답안 ${n}개가 모두 지워집니다. 되돌릴 수 없습니다.`, ok: '삭제', danger: true })) return
                await api.deleteExam(e.id)
                toast('삭제했습니다')
                await reload()
              }}>삭제</button>
            </div></details>
          </li>)}
        </ul>
      </section>}
    {paste && <PasteModal onClose={() => setPaste(false)} />}
  </div>
}

function Intake({ onDone, onPaste }: { onDone: (id: string) => void; onPaste: () => void }) {
  const [examFile, setExam] = useState<File | null>(null)
  const [keyFile, setKey] = useState<File | null>(null)
  const [over, setOver] = useState(false)
  const [step, setStep] = useState<{ text: string; ratio?: number } | null>(null)
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null), keyInput = useRef<HTMLInputElement>(null)

  const take = (files: File[]) => {
    if (!files.length) return
    if (files.length === 1) { setExam(files[0]); return }
    // 두 개를 함께 놓으면 파일 이름으로 시험지와 정답을 가린다
    const key = files.find(f => KEYNAME.test(f.name))
    setKey(key ?? null)
    setExam(files.find(f => f !== key) ?? files[0])
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); take([...e.dataTransfer.files]) }
  const start = async () => {
    if (!examFile) return
    setStep({ text: '파일을 여는 중' })
    void import('./ExamDesk.tsx') // 다음 화면을 미리 받아 둔다
    try {
      const { caps } = await api.env()
      const r = await importExam({ exam: examFile, key: keyFile }, caps, (text, ratio) => setStep({ text, ratio }))
      if (r.note) toast(r.note)
      else toast(`${r.exam.questions.length}문항을 찾았습니다${r.keyCount ? `. 정답 ${r.keyCount}개도 채웠습니다` : ''}`)
      onDone(r.exam.id)
      setStep(null)
      setExam(null)
      setKey(null)
    } catch (e) { toast((e as Error).message, true); setStep(null) }
  }

  if (step) return <section className="intake busy" aria-live="polite">
    <div className="scanline" aria-hidden />
    <p className="intake-title">{step.text}</p>
    <p>{examFile?.name}</p>
    <progress max={1} value={step.ratio} />
  </section>

  if (examFile) return <section className="intake ready">
    <div className="slot"><span>시험지</span><b>{examFile.name}</b><button type="button" onClick={() => setExam(null)}>바꾸기</button></div>
    <div className="slot"><span>정답</span>{keyFile ? <><b>{keyFile.name}</b><button type="button" onClick={() => setKey(null)}>빼기</button></> : <><em>정답표, 이원목적분류표, 교사용 정답지가 있으면 함께 넣으세요</em><button type="button" onClick={() => keyInput.current?.click()}>정답 파일 고르기</button></>}</div>
    <input ref={keyInput} type="file" hidden accept={ACCEPT} onChange={e => { setKey(e.target.files?.[0] ?? null); e.target.value = '' }} />
    <div className="intake-act"><Btn kind="fill" onClick={start}>문항으로 나누기</Btn><Btn kind="plain" onClick={() => { setExam(null); setKey(null) }}>취소</Btn></div>
  </section>

  return <section className={`intake ${over ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
    <p className="intake-title">시험지 파일을 여기에 놓으세요</p>
    <p>한글, 워드, 엑셀, 파워포인트, PDF, 사진을 그대로 읽어 한 문항씩 나눕니다. 정답 파일도 함께 놓을 수 있습니다.</p>
    <div className="intake-act">
      <Btn kind="fill" onClick={() => input.current?.click()}>파일 고르기</Btn>
      <Btn kind="plain" onClick={onPaste}>글로 붙여넣기</Btn>
    </div>
    <input ref={input} type="file" hidden multiple accept={ACCEPT} onChange={e => { take([...(e.target.files ?? [])]); e.target.value = '' }} />
    <ul className="exts" aria-hidden>{['hwp', 'hwpx', 'docx', 'xlsx', 'pptx', 'pdf', 'jpg'].map(x => <li key={x}>{x}</li>)}</ul>
  </section>
}

function PasteModal({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState(''), [text, setText] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  return <Modal title="글로 붙여넣기" wide onClose={onClose} foot={<><Btn onClick={onClose}>취소</Btn><Btn kind="fill" busy={busy} disabled={!text.trim()} onClick={async () => {
    setBusy(true)
    try { const e = await importText(title, text); go(`/exam/${e.id}/questions`) } catch (e) { setError((e as Error).message); setBusy(false) }
  }}>문항으로 나누기</Btn></>}>
    <Field label="시험 이름"><input value={title} onChange={e => setTitle(e.target.value)} placeholder="예: 3단원 형성평가" /></Field>
    <Field label="문제" hint='"1. 문제", "① 선지", "정답: ③" 형태로 쓰면 자동으로 나눕니다.'><textarea rows={14} value={text} onChange={e => setText(e.target.value)} placeholder={'1. 다음 중 …은? [4점]\n① …\n② …\n정답: ②\n\n2. …'} /></Field>
    {error && <p className="error">{error}</p>}
  </Modal>
}
