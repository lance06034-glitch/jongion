import { lazy, Suspense, useEffect, useState } from 'react'
import { api } from './api.ts'
import { Link, Waiting, useLocation, useLoad, go } from './ui.tsx'
import { Login } from './teacher/Login.tsx'
import { Home } from './teacher/Home.tsx'

const ExamDesk = lazy(() => import('./teacher/ExamDesk.tsx').then(m => ({ default: m.ExamDesk })))
const Classes = lazy(() => import('./teacher/Classes.tsx').then(m => ({ default: m.Classes })))
const ClassPage = lazy(() => import('./teacher/Classes.tsx').then(m => ({ default: m.ClassPage })))
const Settings = lazy(() => import('./teacher/Settings.tsx').then(m => ({ default: m.Settings })))
const Print = lazy(() => import('./print/Print.tsx').then(m => ({ default: m.Print })))
const EnterCode = lazy(() => import('./student/Join.tsx').then(m => ({ default: m.EnterCode })))
const Join = lazy(() => import('./student/Join.tsx').then(m => ({ default: m.Join })))
const Take = lazy(() => import('./student/Take.tsx').then(m => ({ default: m.Take })))
const Result = lazy(() => import('./student/Result.tsx').then(m => ({ default: m.Result })))

export function App() {
  const loc = useLocation()
  const url = new URL(loc, location.origin)
  const parts = url.pathname.split('/').filter(Boolean)
  const wait = <Waiting />
  if (parts[0] === 's') return <Suspense fallback={wait}>{parts[1] ? <Join code={parts[1].toUpperCase()} k={url.searchParams.get('k')} mode={url.searchParams.get('m')} /> : <EnterCode />}</Suspense>
  if (parts[0] === 'take') return <Suspense fallback={wait}><Take id={parts[1]} /></Suspense>
  if (parts[0] === 'result') return <Suspense fallback={wait}><Result id={parts[1]} /></Suspense>
  return <TeacherApp parts={parts} query={url.searchParams} />
}

function TeacherApp({ parts, query }: { parts: string[]; query: URLSearchParams }) {
  const { data: me, error, reload } = useLoad(api.me, [])
  if (!me) return <Waiting error={error} onRetry={reload} />
  if (!me.teacher) {
    // 학생 기기에서 주소만 치고 들어오면 코드 입력 화면을 먼저 보여 준다
    if (!me.canSignUp && parts[0] !== 'login') return <Suspense fallback={<Waiting />}><EnterCode /></Suspense>
    return <Login needSetup={me.needSetup} canSignUp={me.canSignUp} onDone={reload} />
  }
  if (parts[0] === 'login') return <Redirect to="/" />
  if (parts[0] === 'print') return <Suspense fallback={<Waiting />}><Print kind={parts[1]} id={parts[2]} query={query} /></Suspense>
  const section = parts[0] === 'classes' ? 'classes' : parts[0] === 'settings' ? 'settings' : 'exams'
  return <div className="desk">
    <Rail section={section} name={me.teacher.name} onLogout={async () => { await api.logout(); go('/'); await reload() }} />
    <main>
      <Suspense fallback={<Waiting />}>
        {parts[0] === 'exam' && parts[1] ? <ExamDesk key={parts[1]} id={parts[1]} tab={parts[2] ?? 'questions'} assignmentId={query.get('a')} />
          : parts[0] === 'classes' ? (parts[1] ? <ClassPage key={parts[1]} id={parts[1]} /> : <Classes />)
            : parts[0] === 'settings' ? <Settings me={me.teacher} onChange={reload} />
              : <Home />}
      </Suspense>
    </main>
  </div>
}

function Rail({ section, name, onLogout }: { section: string; name: string; onLogout: () => void }) {
  const item = (to: string, key: string, label: string) => <Link to={to} className={`rail-item ${section === key ? 'on' : ''}`} aria-current={section === key ? 'page' : undefined}><i className="bub" aria-hidden />{label}</Link>
  return <nav className="rail" aria-label="주 메뉴">
    <Link to="/" className="brand"><span className="brand-mark" aria-hidden><i /><i className="on" /></span>종이온</Link>
    {item('/', 'exams', '시험')}
    {item('/classes', 'classes', '학급')}
    {item('/settings', 'settings', '설정')}
    <div className="rail-foot"><span>{name} 선생님</span><button type="button" onClick={onLogout}>로그아웃</button></div>
  </nav>
}

function Redirect({ to }: { to: string }) {
  const [done, set] = useState(false)
  useEffect(() => { if (!done) { set(true); go(to, true) } }, [done, to])
  return null
}
