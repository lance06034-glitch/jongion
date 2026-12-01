import { useEffect, useRef, useState } from 'react'
import { api, type AssignmentX } from '../api.ts'
import type { Exam } from '../../shared/types.ts'
import { needsKey } from '../../shared/grade.ts'
import { Empty, Link, Waiting, fmt, go, useLoad, useToast } from '../ui.tsx'
import { Questions } from './Questions.tsx'
import { Share } from './Share.tsx'
import { Collect } from './Collect.tsx'
import { Grade } from './Grade.tsx'
import { Scores } from './Scores.tsx'

const TABS = [['questions', '문항·정답'], ['share', '배포·인쇄'], ['collect', '답안 모으기'], ['grade', '채점'], ['scores', '성적']] as const

export function ExamDesk({ id, tab, assignmentId }: { id: string; tab: string; assignmentId: string | null }) {
  const { data: exam, error, reload, set } = useLoad(() => api.exam(id), [id])
  const runs = useLoad(() => api.assignments(id), [id])
  const [save, setSave] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef<Exam | null>(null)
  const toast = useToast()

  const flush = async () => {
    clearTimeout(timer.current)
    const e = latest.current
    if (!e) return
    latest.current = null
    setSave('saving')
    try {
      const r = await api.saveExam(id, { title: e.title, subject: e.subject, questions: e.questions, passages: e.passages })
      setSave(latest.current ? 'dirty' : 'saved')
      if (r.regraded) toast(`제출된 답안 ${r.regraded}개를 다시 채점했습니다`)
    } catch (err) { latest.current ??= e; setSave('error'); toast((err as Error).message, true) }
  }
  const change = (e: Exam) => {
    set(e)
    latest.current = e
    setSave('dirty')
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 900)
  }
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(() => () => { if (latest.current) void flushRef.current() }, [])
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => { if (latest.current) { void flushRef.current(); e.preventDefault() } }
    window.addEventListener('beforeunload', on)
    return () => window.removeEventListener('beforeunload', on)
  }, [])

  if (!exam) return <Waiting error={error} onRetry={reload} />
  const total = exam.questions.reduce((n, q) => n + q.points, 0)
  const missing = exam.questions.filter(needsKey).length
  const list = runs.data ?? []
  const current: AssignmentX | undefined = list.find(a => a.id === assignmentId) ?? list[list.length - 1]
  const needRun = tab === 'collect' || tab === 'grade' || tab === 'scores'

  return <div className="page wide">
    <header className="exam-head">
      <input className="exam-title" aria-label="시험 이름" value={exam.title} onChange={e => change({ ...exam, title: e.target.value })} />
      <input className="exam-subject" aria-label="과목" placeholder="과목" value={exam.subject} onChange={e => change({ ...exam, subject: e.target.value })} />
      <span className="exam-sum">{exam.questions.length}문항, {fmt(total)}점{missing > 0 && <em className="warn"> 정답 {missing}개 비어 있음</em>}</span>
      <span className={`save ${save}`}>{save === 'saved' ? '저장됨' : save === 'error' ? <button type="button" onClick={flush}>저장 실패, 다시 저장</button> : '저장 중'}</span>
    </header>
    <nav className="tabs" aria-label="시험 단계">
      {TABS.map(([key, label], i) => <Link key={key} to={`/exam/${id}/${key}${current && key !== 'questions' && key !== 'share' ? `?a=${current.id}` : ''}`} className={tab === key ? 'on' : ''} aria-current={tab === key ? 'page' : undefined}><i className="step" aria-hidden>{i + 1}</i>{label}</Link>)}
    </nav>
    {needRun && list.length > 0 && <div className="runs-pick" role="group" aria-label="배포 고르기">
      {list.map(a => <Link key={a.id} to={`/exam/${id}/${tab}?a=${a.id}`} className={`run-pick ${a.id === current?.id ? 'on' : ''}`}>{a.className || a.title || a.code}<small>{a.state === 'open' ? '진행 중' : a.state === 'before' ? '시작 전' : '마감'}</small></Link>)}
    </div>}
    {tab === 'questions' ? <Questions exam={exam} onChange={change} locked={list.length > 0} flush={flush} />
      : tab === 'share' ? <Share exam={exam} runs={list} reload={runs.reload} flush={flush} />
        : !runs.data ? <Waiting error={runs.error} onRetry={runs.reload} />
          : !current ? <Empty title="아직 배포하지 않은 시험입니다"><p>학급에 배포하면 답안을 모을 수 있습니다.</p><button type="button" className="btn fill" onClick={() => go(`/exam/${id}/share`)}>배포하러 가기</button></Empty>
            : tab === 'collect' ? <Collect key={current.id} id={current.id} reloadRuns={runs.reload} />
              : tab === 'grade' ? <Grade key={current.id} id={current.id} onExamChange={reload} />
                : <Scores key={current.id} id={current.id} />}
  </div>
}
