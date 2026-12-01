import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { CIRCLED } from '../shared/types.ts'

// ---------- 주소 이동 ----------
const NAV = 'jongion:nav'
export function go(to: string, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', to)
  window.dispatchEvent(new Event(NAV))
  window.scrollTo(0, 0)
}
export function useLocation() {
  const [loc, set] = useState(location.pathname + location.search)
  useEffect(() => {
    const on = () => set(location.pathname + location.search)
    window.addEventListener('popstate', on)
    window.addEventListener(NAV, on)
    return () => { window.removeEventListener('popstate', on); window.removeEventListener(NAV, on) }
  }, [])
  return loc
}
export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; 'aria-current'?: 'page' | undefined; title?: string }) {
  return <a href={to} className={className} {...rest} onClick={e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return
    e.preventDefault()
    go(to)
  }}>{children}</a>
}

// ---------- 버튼 ----------
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'fill' | 'line' | 'plain' | 'danger'; small?: boolean; busy?: boolean }
export function Btn({ kind = 'line', small, busy, className = '', children, disabled, ...rest }: BtnProps) {
  return <button type="button" className={`btn ${kind} ${small ? 'small' : ''} ${className}`} disabled={disabled || busy} {...rest}>{busy ? <span className="spin" aria-hidden /> : null}{children}</button>
}

/** OMR 칸 하나. 이 앱에서 고르는 행동은 모두 이 모양을 쓴다 */
export function Bubble({ on, label, onClick, size = 'm', disabled, mark }: { on: boolean; label: string; onClick?: () => void; size?: 's' | 'm' | 'l'; disabled?: boolean; mark?: 'right' | 'wrong' }) {
  return <button type="button" className={`bubble ${size} ${on ? 'on' : ''} ${mark ?? ''}`} aria-pressed={on} disabled={disabled || !onClick} onClick={onClick}>{label}</button>
}
export function choiceLabel(type: string, n: number) { return type === 'ox' ? (n === 1 ? 'O' : 'X') : String(n) }
export function answerLabel(type: string, list: number[] | undefined) {
  if (!list?.length) return '–'
  return list.map(n => type === 'ox' ? (n === 1 ? 'O' : 'X') : CIRCLED[n] ?? n).join(', ')
}

// ---------- 알림 ----------
interface ToastItem { id: number; text: string; bad?: boolean }
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => undefined)
export const useToast = () => useContext(ToastCtx)
export function ToastHost({ children }: { children: ReactNode }) {
  const [items, set] = useState<ToastItem[]>([])
  const push = useCallback((text: string, bad = false) => {
    const id = Date.now() + Math.random()
    set(l => [...l.slice(-2), { id, text, bad }])
    setTimeout(() => set(l => l.filter(t => t.id !== id)), bad ? 6000 : 3200)
  }, [])
  // 대화 상자가 열려 있어도 그 위에 보이도록 맨 위 층에 다시 올린다
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el?.showPopover) return
    if (el.matches(':popover-open')) el.hidePopover()
    if (items.length) el.showPopover()
  }, [items])
  return <ToastCtx.Provider value={push}>
    {children}
    <div ref={ref} popover="manual" className="toasts" role="status" aria-live="polite">{items.map(t => <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>{t.text}</div>)}</div>
  </ToastCtx.Provider>
}

// ---------- 대화 상자 ----------
export function Modal({ title, onClose, children, wide, foot }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; foot?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    return () => d.close()
  }, [])
  return <dialog ref={ref} className={`modal ${wide ? 'wide' : ''}`} onCancel={e => { e.preventDefault(); onClose() }} onMouseDown={e => { if (e.target === ref.current) onClose() }}>
    <div className="modal-in">
      <header><h2>{title}</h2><button type="button" className="x" aria-label="닫기" onClick={onClose}>✕</button></header>
      <div className="modal-body">{children}</div>
      {foot && <footer>{foot}</footer>}
    </div>
  </dialog>
}

interface Ask { title: string; body: string; ok: string; danger?: boolean; done: (v: boolean) => void }
const AskCtx = createContext<(a: Omit<Ask, 'done'>) => Promise<boolean>>(async () => false)
export const useAsk = () => useContext(AskCtx)
export function AskHost({ children }: { children: ReactNode }) {
  const [a, set] = useState<Ask | null>(null)
  const ask = useCallback((x: Omit<Ask, 'done'>) => new Promise<boolean>(res => set({ ...x, done: v => { set(null); res(v) } })), [])
  return <AskCtx.Provider value={ask}>
    {children}
    {a && <Modal title={a.title} onClose={() => a.done(false)} foot={<><Btn onClick={() => a.done(false)}>취소</Btn><Btn kind={a.danger ? 'danger' : 'fill'} onClick={() => a.done(true)}>{a.ok}</Btn></>}>
      <p className="pre">{a.body}</p>
    </Modal>}
  </AskCtx.Provider>
}

// ---------- 자료 불러오기 ----------
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; reload: () => Promise<void>; set: Dispatch<SetStateAction<T | null>> } {
  const [data, set] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const n = ++seq.current
    try { const v = await fn(); if (n === seq.current) { set(v); setError(null) } } catch (e) { if (n === seq.current) setError((e as Error).message) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { void reload() }, [reload])
  return { data, error, reload, set }
}
export function Waiting({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  return error ? <div className="empty"><p>{error}</p>{onRetry && <Btn onClick={onRetry}>다시 불러오기</Btn>}</div> : <div className="empty"><span className="spin" aria-label="불러오는 중" /></div>
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><p className="empty-title">{title}</p>{children}</div>
}

// ---------- 입력 ----------
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}
export function Check({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return <label className={`check ${disabled ? 'off' : ''}`}><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span>{label}{hint && <small>{hint}</small>}</span></label>
}
/** 숫자를 지우고 다시 쓰는 동안 값이 튀지 않는 점수 칸 */
export function NumberInput({ value, onChange, min = 0, max = 1000, step = 0.5, className, label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; className?: string; label: string }) {
  const [text, set] = useState(String(value))
  useEffect(() => { if (Number(text) !== value) set(String(value)) }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  return <input className={`num ${className ?? ''}`} aria-label={label} type="number" inputMode="decimal" min={min} max={max} step={step} value={text}
    onChange={e => { set(e.target.value); const n = Number(e.target.value); if (e.target.value !== '' && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n))) }}
    onBlur={() => set(String(value))} />
}
export function FileButton({ accept, multiple, onFiles, children, kind, small, capture, busy }: { accept: string; multiple?: boolean; onFiles: (f: File[]) => void; children: ReactNode; kind?: BtnProps['kind']; small?: boolean; capture?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  return <>
    <Btn kind={kind} small={small} busy={busy} onClick={() => ref.current?.click()}>{children}</Btn>
    <input ref={ref} type="file" hidden accept={accept} multiple={multiple} {...(capture ? { capture: 'environment' as const } : {})} onChange={e => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) onFiles(f) }} />
  </>
}

// ---------- 표시 도우미 ----------
export const fmt = (n: number) => String(Math.round(n * 100) / 100)
export function when(t: number | null) {
  if (!t) return ''
  const d = new Date(t)
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
export const toLocalInput = (t: number | null) => {
  if (!t) return ''
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60000)
  return d.toISOString().slice(0, 16)
}
export function download(data: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text) } catch {
    const t = document.createElement('textarea')
    t.value = text
    document.body.append(t)
    t.select()
    document.execCommand('copy')
    t.remove()
  }
}

/** 빨간 채점펜 표시 */
export function RedMark({ state, size = 22 }: { state: string; size?: number }) {
  const label = { correct: '맞음', partial: '부분 점수', wrong: '틀림', blank: '무응답', pending: '채점 대기' }[state] ?? ''
  return <svg className={`redmark ${state}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label}>
    {state === 'correct' && <path d="M13 3.2C7 2.6 3 7 3.2 12.4 3.4 18 8 21.2 13 20.6c5-.6 8.2-4.6 7.8-9.6C20.4 6.4 16.6 2.8 11 3.8" />}
    {state === 'partial' && <path d="M12 4 L21 20 L3.5 19.6 Z" />}
    {state === 'wrong' && <path d="M19.5 3.5 L4.5 20.5" />}
    {state === 'blank' && <path d="M6 12 H18" />}
    {state === 'pending' && <path d="M8 8.5c.4-5.4 9-5 8 .4-.6 2.8-4 3-4 6.1 M12 19.5v.4" />}
  </svg>
}
