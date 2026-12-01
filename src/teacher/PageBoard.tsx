import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { Exam, Region } from '../../shared/types.ts'

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'
interface Drag { page: number; mode: 'draw' | Handle; id?: string; index?: number; start: { x: number; y: number }; orig?: Region; now: Region }
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const clamp = (v: number) => Math.min(1, Math.max(0, v))

interface Props {
  exam: Exam
  selected: string | null
  onSelect: (id: string) => void
  onRegions: (id: string, regions: Region[]) => void
  onAdd: (r: Region) => string
  onAppend: (id: string, r: Region) => void
  onToPassage: (id: string) => void
  onRemove: (id: string, quiet?: boolean) => void
}

/** 원본 시험지 위에 문항 영역을 겹쳐 보여 주고 고치는 판 */
export function PageBoard({ exam, selected, onSelect, onRegions, onAdd, onAppend, onToPassage, onRemove }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [fresh, setFresh] = useState<{ id: string; prev: string | null } | null>(null)
  const [zoom, setZoom] = useState(1)
  const board = useRef<HTMLDivElement>(null)
  const items = [...exam.passages.map(p => ({ id: p.id, label: p.label, regions: p.regions, passage: true })), ...exam.questions.map(q => ({ id: q.id, label: q.no, regions: q.regions, passage: false }))]
  const sel = items.find(i => i.id === selected)

  // 고른 문항이 보이도록 시험지를 굴린다
  useEffect(() => {
    const r = sel?.regions[0], b = board.current
    if (!r || !b) return
    const el = b.querySelector<HTMLElement>(`[data-page="${r.page}"]`)
    if (!el) return
    const top = el.offsetTop + r.y * el.offsetHeight
    if (top < b.scrollTop + 10 || top > b.scrollTop + b.clientHeight - 160) b.scrollTo({ top: Math.max(0, top - 60), behavior: 'smooth' })
  }, [selected]) // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: PointerEvent, el: Element) => { const r = el.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) } }
  const down = (e: PointerEvent, page: number, mode: Drag['mode'], id?: string, index?: number) => {
    if (e.button) return
    const host = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-page]')!
    const p = at(e, host)
    const orig = id !== undefined ? items.find(i => i.id === id)!.regions[index!] : undefined
    if (mode !== 'draw') e.stopPropagation()
    if (id && id !== selected) { onSelect(id); setFresh(null); if (mode === 'move') return }
    host.setPointerCapture(e.pointerId)
    setDrag({ page, mode, id, index, start: p, orig, now: orig ?? { page, x: p.x, y: p.y, w: 0, h: 0 } })
  }
  const move = (e: PointerEvent) => {
    if (!drag) return
    const p = at(e, e.currentTarget)
    if (drag.mode === 'draw') {
      setDrag({ ...drag, now: { page: drag.page, x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(p.x - drag.start.x), h: Math.abs(p.y - drag.start.y) } })
      return
    }
    const o = drag.orig!, dx = p.x - drag.start.x, dy = p.y - drag.start.y
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h
    if (drag.mode === 'move') { const mx = Math.min(1 - x1, Math.max(-x0, dx)), my = Math.min(1 - y1, Math.max(-y0, dy)); x0 += mx; x1 += mx; y0 += my; y1 += my }
    else {
      if (drag.mode.includes('w')) x0 = clamp(Math.min(x1 - 0.01, x0 + dx))
      if (drag.mode.includes('e')) x1 = clamp(Math.max(x0 + 0.01, x1 + dx))
      if (drag.mode.includes('n')) y0 = clamp(Math.min(y1 - 0.005, y0 + dy))
      if (drag.mode.includes('s')) y1 = clamp(Math.max(y0 + 0.005, y1 + dy))
    }
    setDrag({ ...drag, now: { page: drag.page, x: x0, y: y0, w: x1 - x0, h: y1 - y0 } })
  }
  const up = () => {
    if (!drag) return
    const d = drag
    setDrag(null)
    if (d.mode === 'draw') {
      if (d.now.w < 0.02 || d.now.h < 0.008) { setFresh(null); return }
      const prev = selected
      setFresh({ id: onAdd(d.now), prev })
      return
    }
    const o = d.orig!
    if (Math.abs(o.x - d.now.x) + Math.abs(o.y - d.now.y) + Math.abs(o.w - d.now.w) + Math.abs(o.h - d.now.h) < 0.002) return
    const list = items.find(i => i.id === d.id)!.regions
    onRegions(d.id!, list.map((r, i) => i === d.index ? d.now : r))
  }
  const pct = (r: Region) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` })
  const prevItem = fresh && items.find(i => i.id === fresh.prev)

  return <section className="board" aria-label="원본 시험지">
    <div className="board-bar">
      <span>빈 곳을 끌면 새 문항, 네모를 끌면 영역을 고칩니다</span>
      <span className="zoom"><button type="button" aria-label="작게" onClick={() => setZoom(z => Math.max(0.6, z - 0.2))}>−</button>{Math.round(zoom * 100)}%<button type="button" aria-label="크게" onClick={() => setZoom(z => Math.min(2.4, z + 0.2))}>＋</button></span>
    </div>
    <div className="board-scroll" ref={board}>
      {exam.pages.map((pg, i) => <div key={pg.id} className="sheet" data-page={i} style={{ width: `${zoom * 100}%`, aspectRatio: `${pg.w} / ${pg.h}` }}
        onPointerDown={e => down(e, i, 'draw')} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
        <img src={`/api/files/${pg.id}`} alt={`${i + 1}쪽`} draggable={false} loading="lazy" />
        {items.map(it => it.regions.map((r, k) => {
          if (r.page !== i) return null
          const on = it.id === selected
          const live = drag && drag.id === it.id && drag.index === k ? drag.now : r
          return <div key={it.id + k} className={`zone ${it.passage ? 'passage' : ''} ${on ? 'on' : ''}`} style={pct(live)} onPointerDown={e => down(e, i, 'move', it.id, k)}>
            {k === 0 && <span className="zone-no">{it.label}</span>}
            {on && HANDLES.map(h => <i key={h} className={`h ${h}`} onPointerDown={e => down(e, i, h, it.id, k)} />)}
            {on && <span className="zone-acts" onPointerDown={e => e.stopPropagation()}>
              {fresh?.id === it.id && prevItem && <button type="button" onClick={() => { const reg = it.regions[0]; onRemove(it.id, true); setFresh(null); onAppend(prevItem.id, reg); onSelect(prevItem.id) }}>{prevItem.label}번에 이어 붙이기</button>}
              {fresh?.id === it.id && <button type="button" onClick={() => { onToPassage(it.id); setFresh(null) }}>지문으로</button>}
              {it.regions.length > 1 && <button type="button" onClick={() => onRegions(it.id, it.regions.filter((_, j) => j !== k))}>이 조각 빼기</button>}
              {(it.passage || fresh?.id === it.id) && <button type="button" onClick={() => { onRemove(it.id, fresh?.id === it.id); setFresh(null) }}>삭제</button>}
            </span>}
          </div>
        }))}
        {drag?.mode === 'draw' && drag.page === i && <div className="zone drawing" style={pct(drag.now)} />}
      </div>)}
    </div>
  </section>
}
