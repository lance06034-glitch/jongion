// 워드(DOCX) → 블록 목록. 글자색·밑줄·진하게·형광펜, 자동 번호, 수식(OMML), 표 병합, 글상자, 메모, 숨김 글을 읽는다.
import type { Block, Cell, Para, Run, StructDoc, Table } from '../../shared/blocks.ts'
import { formatNumber, normColor, ommlToLatex } from './common.ts'
import { sameStyle } from './hwpx.ts'
import { type El, all, kid, kids, parseXml, textOf } from './xml.ts'
import type { Zip } from './zip.ts'

type Style = Omit<Run, 't'>
interface Level { fmt: string; text: string; start: number }

const HIGHLIGHT: Record<string, string> = { yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000', darkYellow: '#808000', lightGray: '#C0C0C0', darkGray: '#808080' }
const on = (e: El | undefined) => !!e && !/^(0|false|off|none)$/i.test(e.a['w:val'] ?? 'true')
const val = (e: El | undefined, name: string) => kid(e, name)?.a['w:val']

export function parseDocx(zip: Zip): StructDoc {
  const doc = parseXml(zip.text('word/document.xml') ?? '<document/>')

  // 자동 번호 정의
  const abstract = new Map<string, Map<number, Level>>()
  const nums = new Map<string, { abs: string; starts: Map<number, number> }>()
  const numXml = zip.text('word/numbering.xml')
  if (numXml) {
    const n = parseXml(numXml)
    for (const a of kids(n, 'abstractNum')) {
      const lv = new Map<number, Level>()
      for (const l of kids(a, 'lvl')) lv.set(Number(l.a['w:ilvl'] ?? 0), { fmt: val(l, 'numFmt') ?? 'decimal', text: val(l, 'lvlText') ?? '', start: Number(val(l, 'start') ?? 1) })
      abstract.set(a.a['w:abstractNumId'], lv)
    }
    for (const m of kids(n, 'num')) {
      const starts = new Map<number, number>()
      for (const o of kids(m, 'lvlOverride')) { const s = val(o, 'startOverride'); if (s) starts.set(Number(o.a['w:ilvl'] ?? 0), Number(s)) }
      nums.set(m.a['w:numId'], { abs: val(m, 'abstractNumId') ?? '', starts })
    }
  }
  // 문단 스타일에 걸린 자동 번호
  const styleNum = new Map<string, { id: string; ilvl: number }>()
  const stylesXml = zip.text('word/styles.xml')
  if (stylesXml) {
    for (const s of kids(parseXml(stylesXml), 'style')) {
      const np = kid(kid(s, 'pPr'), 'numPr')
      if (np) styleNum.set(s.a['w:styleId'], { id: val(np, 'numId') ?? '0', ilvl: Number(val(np, 'ilvl') ?? 0) })
    }
  }
  // 메모
  const comments = new Map<string, string>()
  const comXml = zip.text('word/comments.xml')
  if (comXml) for (const c of kids(parseXml(comXml), 'comment')) comments.set(c.a['w:id'], all(c, 'p').map(p => all(p, 't').map(textOf).join('')).join('\n').trim())

  const counters = new Map<string, number[]>()
  const used = new Set<string>()
  const label = (numId: string, ilvl: number): string | undefined => {
    const n = nums.get(numId)
    const lv = n && abstract.get(n.abs)
    if (!n || !lv) return undefined
    const c = counters.get(n.abs) ?? []
    counters.set(n.abs, c)
    if (!used.has(numId)) { used.add(numId); for (const [l, s] of n.starts) c[l] = s - 1 }
    const def = lv.get(ilvl)
    if (!def || def.fmt === 'none') return undefined
    if (def.fmt === 'bullet') return def.text || '•'
    c[ilvl] = (c[ilvl] ?? def.start - 1) + 1
    c.length = ilvl + 1
    return def.text.replace(/%(\d)/g, (_, d: string) => {
      const L = Number(d) - 1
      return formatNumber(c[L] ?? lv.get(L)?.start ?? 1, lv.get(L)?.fmt ?? 'decimal')
    })
  }

  const styleOf = (rPr: El | undefined): Style => {
    const st: Style = {}
    if (!rPr) return st
    const color = normColor(val(rPr, 'color'))
    if (color) st.color = color
    if (on(kid(rPr, 'b'))) st.b = true
    const u = val(rPr, 'u')
    if (u && u !== 'none') st.u = true
    if (on(kid(rPr, 'strike')) || on(kid(rPr, 'dstrike'))) st.s = true
    const hl = val(rPr, 'highlight')
    const shd = normColor(kid(rPr, 'shd')?.a['w:fill'])
    if (hl && hl !== 'none') st.mark = HIGHLIGHT[hl] ?? '#FFFF00'
    else if (shd && shd !== '#FFFFFF') st.mark = shd
    return st
  }

  function para(p: El): Block[] {
    const pPr = kid(p, 'pPr')
    const np = kid(pPr, 'numPr')
    const sn = styleNum.get(val(pPr, 'pStyle') ?? '')
    const numId = np ? val(np, 'numId') ?? '0' : sn?.id ?? '0'
    const ilvl = np ? Number(val(np, 'ilvl') ?? 0) : sn?.ilvl ?? 0
    const lab = numId !== '0' ? label(numId, ilvl) : undefined
    const runs: Run[] = [], after: Block[] = [], notes: string[] = []
    let img = 0
    const add = (t: string, st: Style) => {
      if (!t) return
      const r: Run = { t, ...st }
      const prev = runs[runs.length - 1]
      if (prev && sameStyle(prev, r)) prev.t += t
      else runs.push(r)
    }
    const drawing = (d: El) => {
      img++
      for (const box of all(d, 'txbxContent', new Set(['txbxContent', 'Fallback']))) after.push(...body(box))
    }
    const run = (r: El) => {
      const rPr = kid(r, 'rPr')
      const st: Style = { ...styleOf(rPr), ref: `word/document.xml@${r.o}` }
      const hidden = on(kid(rPr, 'vanish'))
      let hiddenText = ''
      for (const x of kids(r)) {
        let t = ''
        if (x.n === 't') t = textOf(x)
        else if (x.n === 'tab' || x.n === 'ptab') t = '\t'
        else if (x.n === 'br' || x.n === 'cr') t = '\n'
        else if (x.n === 'noBreakHyphen') t = '-'
        else if (x.n === 'sym') { const ch = parseInt(x.a['w:char'] ?? '', 16); if (ch) t = String.fromCodePoint(ch >= 0xf000 ? ch - 0xf000 : ch) }
        else if (x.n === 'drawing' || x.n === 'pict' || x.n === 'object') drawing(x)
        else if (x.n === 'AlternateContent') { const ch = kid(x, 'Choice') ?? kid(x, 'Fallback'); if (ch) for (const y of kids(ch)) if (y.n === 'drawing' || y.n === 'pict') drawing(y) }
        else if (x.n === 'commentReference') { const c = comments.get(x.a['w:id']); if (c && !notes.includes(c)) notes.push(c) }
        if (!t) continue
        if (hidden) hiddenText += t
        else add(t, st)
      }
      if (hiddenText.trim()) notes.push(hiddenText.trim())
    }
    const walk = (e: El) => {
      for (const x of kids(e)) {
        if (x.n === 'r') run(x)
        else if (x.n === 'oMath') add(ommlToLatex(x), { eq: true })
        else if (x.n === 'oMathPara') for (const m of kids(x, 'oMath')) add(ommlToLatex(m), { eq: true })
        else if (x.n === 'hyperlink' || x.n === 'ins' || x.n === 'smartTag' || x.n === 'fldSimple' || x.n === 'customXml' || x.n === 'moveTo') walk(x)
        else if (x.n === 'sdt') walk(kid(x, 'sdtContent') ?? x)
        else if (x.n === 'commentRangeStart') { const c = comments.get(x.a['w:id']); if (c && !notes.includes(c)) notes.push(c) }
      }
    }
    walk(p)
    const out: Block[] = []
    if (runs.some(r => r.t.trim()) || lab || img || notes.length) {
      const b: Para = { k: 'p', runs }
      if (lab) { b.label = lab; b.list = true }
      if (img) b.img = img
      if (notes.length) b.notes = notes
      out.push(b)
    }
    out.push(...after)
    return out
  }

  function table(t: El): Table {
    const cells: Cell[] = []
    const open = new Map<number, Cell>() // 세로 병합 중인 칸 (열 → 칸)
    let cols = 0
    kids(t, 'tr').forEach((tr, r) => {
      let c = 0
      for (const tc of kids(tr, 'tc')) {
        const pr = kid(tc, 'tcPr')
        const span = Number(val(pr, 'gridSpan') ?? 1) || 1
        const vm = kid(pr, 'vMerge')
        if (vm && (vm.a['w:val'] ?? 'continue') === 'continue' && open.has(c)) {
          open.get(c)!.rs++
        } else {
          const cell: Cell = { r, c, rs: 1, cs: span, body: body(tc) }
          cells.push(cell)
          if (vm) open.set(c, cell)
          else open.delete(c)
        }
        c += span
      }
      cols = Math.max(cols, c)
    })
    return { k: 'table', rows: kids(t, 'tr').length, cols, cells }
  }

  function body(e: El): Block[] {
    const out: Block[] = []
    for (const x of kids(e)) {
      if (x.n === 'p') out.push(...para(x))
      else if (x.n === 'tbl') out.push(table(x))
      else if (x.n === 'sdt') out.push(...body(kid(x, 'sdtContent') ?? x))
      else if (x.n === 'customXml') out.push(...body(x))
    }
    return out
  }

  return { format: 'docx', blocks: body(kid(doc, 'body') ?? doc) }
}
