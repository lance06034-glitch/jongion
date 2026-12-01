// 엑셀(XLSX) → 시트마다 표 하나. 칸 글자의 색·진하게·밑줄(서식 있는 글 포함), 병합 칸, 칸 메모, 칸에 붙은 그림을 읽는다.
import type { Block, Cell, Run, StructDoc } from '../../shared/blocks.ts'
import { normColor } from './common.ts'
import { sameStyle } from './hwpx.ts'
import { type El, all, kid, kids, parseXml, textOf } from './xml.ts'
import { type Zip, resolvePath } from './zip.ts'

type Style = Omit<Run, 't'>
// 엑셀 기본 색상표 중 자주 쓰는 것 (indexed)
const INDEXED: Record<string, string> = { '2': '#FF0000', '10': '#FF0000', '3': '#00FF00', '11': '#00FF00', '4': '#0000FF', '12': '#0000FF', '5': '#FFFF00', '13': '#FFFF00', '6': '#FF00FF', '14': '#FF00FF', '16': '#800000', '17': '#008000', '18': '#000080' }
const MAX_ROWS = 2000, MAX_COLS = 60

const relsOf = (zip: Zip, part: string) => {
  const dir = part.split('/').slice(0, -1).join('/')
  const xml = zip.text(`${dir}/_rels/${part.split('/').pop()}.rels`)
  const out = new Map<string, { type: string; target: string }>()
  if (xml) for (const r of kids(parseXml(xml), 'Relationship')) out.set(r.a.Id, { type: r.a.Type ?? '', target: resolvePath(part, r.a.Target ?? '') })
  return out
}

const fontStyle = (f: El | undefined): Style => {
  const st: Style = {}
  if (!f) return st
  const c = kid(f, 'color')
  const color = normColor(c?.a.rgb) ?? (c?.a.indexed ? INDEXED[c.a.indexed] : undefined)
  if (color) st.color = color
  const b = kid(f, 'b')
  if (b && b.a.val !== '0' && b.a.val !== 'false') st.b = true
  const u = kid(f, 'u')
  if (u && u.a.val !== 'none') st.u = true
  if (kid(f, 'strike')) st.s = true
  return st
}

/** "B3" → 열 1, 행 2 (0부터) */
export function cellRef(ref: string): { r: number; c: number } {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.replace(/\$/g, ''))
  if (!m) return { r: 0, c: 0 }
  let c = 0
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64
  return { r: Number(m[2]) - 1, c: c - 1 }
}

export function parseXlsx(zip: Zip): StructDoc {
  const wbPart = 'xl/workbook.xml'
  const wb = parseXml(zip.text(wbPart) ?? '<workbook/>')
  const wbRels = relsOf(zip, wbPart)

  const stylesXml = zip.text('xl/styles.xml')
  const fonts: Style[] = [], xfFont: number[] = []
  if (stylesXml) {
    const st = parseXml(stylesXml)
    for (const f of kids(kid(st, 'fonts'), 'font')) fonts.push(fontStyle(f))
    for (const x of kids(kid(st, 'cellXfs'), 'xf')) xfFont.push(Number(x.a.fontId ?? 0))
  }
  const base = fonts[0] ?? {}
  // 기본 글꼴과 다른 모양만 남긴다
  const diff = (s: Style): Style => {
    const o: Style = {}
    if (s.color && s.color !== base.color) o.color = s.color
    if (s.b && !base.b) o.b = true
    if (s.u && !base.u) o.u = true
    if (s.s) o.s = true
    return o
  }
  const richRuns = (si: El, cellStyle: Style): Run[] => {
    const runs: Run[] = []
    const add = (t: string, st: Style) => {
      if (!t) return
      const r: Run = { t, ...st }
      const prev = runs[runs.length - 1]
      if (prev && sameStyle(prev, r)) prev.t += t
      else runs.push(r)
    }
    const rs = kids(si, 'r')
    if (rs.length) for (const r of rs) add(textOf(kid(r, 't')), kid(r, 'rPr') ? diff(fontStyle(kid(r, 'rPr'))) : cellStyle)
    else add(textOf(kid(si, 't')), cellStyle)
    return runs
  }
  const sharedXml = zip.text('xl/sharedStrings.xml')
  const shared = sharedXml ? kids(parseXml(sharedXml), 'si') : []

  const blocks: Block[] = []
  kids(kid(wb, 'sheets'), 'sheet').forEach((sh, i) => {
    if (sh.a.state === 'hidden' || sh.a.state === 'veryHidden') return
    const part = wbRels.get(sh.a['r:id'])?.target
    if (!part || !zip.has(part)) return
    const ws = parseXml(zip.text(part)!)
    const rels = relsOf(zip, part)
    const cells = new Map<string, Cell>()
    const key = (r: number, c: number) => `${r}:${c}`
    for (const row of kids(kid(ws, 'sheetData'), 'row')) {
      for (const c of kids(row, 'c')) {
        const { r, c: col } = cellRef(c.a.r ?? '')
        if (r >= MAX_ROWS || col >= MAX_COLS) continue
        const st = diff(fonts[xfFont[Number(c.a.s ?? 0)] ?? 0] ?? {})
        let runs: Run[] = []
        const v = textOf(kid(c, 'v'))
        if (c.a.t === 's') { const si = shared[Number(v)]; if (si) runs = richRuns(si, st) }
        else if (c.a.t === 'inlineStr') { const is = kid(c, 'is'); if (is) runs = richRuns(is, st) }
        else if (c.a.t === 'b') runs = [{ t: v === '1' ? 'TRUE' : 'FALSE', ...st }]
        else if (v !== '') runs = [{ t: c.a.t === 'str' || c.a.t === 'e' ? v : String(Number(v)), ...st }]
        if (!runs.some(x => x.t.trim())) continue
        cells.set(key(r, col), { r, c: col, rs: 1, cs: 1, body: [{ k: 'p', runs }] })
      }
    }
    for (const m of kids(kid(ws, 'mergeCells'), 'mergeCell')) {
      const [a, b] = (m.a.ref ?? '').split(':')
      if (!a || !b) continue
      const p = cellRef(a), q = cellRef(b)
      const cell = cells.get(key(p.r, p.c))
      if (cell) { cell.rs = q.r - p.r + 1; cell.cs = q.c - p.c + 1 }
    }
    const attach = (r: number, c: number, fn: (cell: Cell) => void) => {
      let cell = cells.get(key(r, c))
      if (!cell) { cell = { r, c, rs: 1, cs: 1, body: [{ k: 'p', runs: [] }] }; cells.set(key(r, c), cell) }
      fn(cell)
    }
    for (const rel of rels.values()) {
      if (!zip.has(rel.target)) continue
      if (rel.type.endsWith('/comments')) {
        for (const cm of all(parseXml(zip.text(rel.target)!), 'comment')) {
          const { r, c } = cellRef(cm.a.ref ?? '')
          const text = all(cm, 't').map(textOf).join('').trim()
          if (text) attach(r, c, cell => { const p = cell.body[0]; if (p.k === 'p') p.notes = [...(p.notes ?? []), text] })
        }
      } else if (rel.type.endsWith('/drawing')) {
        const dr = parseXml(zip.text(rel.target)!)
        for (const anchor of [...kids(dr, 'twoCellAnchor'), ...kids(dr, 'oneCellAnchor')]) {
          if (!all(anchor, 'pic').length && !all(anchor, 'graphicFrame').length) continue
          const from = kid(anchor, 'from')
          const r = Number(textOf(kid(from, 'row'))), c = Number(textOf(kid(from, 'col')))
          attach(r, c, cell => { const p = cell.body[0]; if (p.k === 'p') p.img = (p.img ?? 0) + 1 })
        }
      }
    }
    const list = [...cells.values()].sort((a, b) => a.r - b.r || a.c - b.c)
    if (!list.length) return
    blocks.push({ k: 'break', kind: 'sheet', n: i, name: sh.a.name })
    blocks.push({ k: 'table', rows: Math.max(...list.map(c => c.r + c.rs)), cols: Math.max(...list.map(c => c.c + c.cs)), cells: list })
  })
  return { format: 'xlsx', blocks }
}
