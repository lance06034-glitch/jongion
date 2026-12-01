import { useState, type FormEvent } from 'react'
import { api } from '../api.ts'
import { Btn, Field, Link } from '../ui.tsx'

export function Login({ needSetup, canSignUp, onDone }: { needSetup: boolean; canSignUp: boolean; onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>(needSetup && canSignUp ? 'signup' : 'login')
  const [f, set] = useState({ name: '', login: '', password: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try { await (mode === 'signup' ? api.signup(f) : api.login(f)); onDone() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return <div className="gate">
    <form className="gate-card" onSubmit={submit}>
      <div className="gate-marks" aria-hidden>{Array.from({ length: 12 }, (_, i) => <i key={i} />)}</div>
      <h1 className="gate-brand">종이온</h1>
      <p className="gate-lead">{mode === 'signup' ? '처음 쓰는 PC입니다. 교사 계정을 만들어 주세요. 자료는 모두 이 PC에 저장됩니다.' : '시험지를 올리고, 나눠 주고, 답안을 모으세요.'}</p>
      {mode === 'signup' && <Field label="이름"><input autoFocus required value={f.name} onChange={e => set({ ...f, name: e.target.value })} autoComplete="name" /></Field>}
      <Field label="아이디"><input required autoFocus={mode === 'login'} value={f.login} onChange={e => set({ ...f, login: e.target.value })} autoComplete="username" /></Field>
      <Field label="비밀번호" hint={mode === 'signup' ? '6자 이상' : undefined}><input required type="password" value={f.password} onChange={e => set({ ...f, password: e.target.value })} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></Field>
      {error && <p className="error" role="alert">{error}</p>}
      <Btn kind="fill" type="submit" busy={busy}>{mode === 'signup' ? '계정 만들기' : '로그인'}</Btn>
      {canSignUp && !needSetup && <button type="button" className="textlink" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>{mode === 'login' ? '다른 교사 계정 만들기' : '이미 계정이 있습니다'}</button>}
      <Link to="/s" className="textlink">학생이라면 시험 코드 입력하기</Link>
    </form>
  </div>
}
