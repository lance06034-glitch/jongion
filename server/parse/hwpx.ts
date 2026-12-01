// 한글(HWPX = ZIP + OWPML XML) → 블록 목록. 글자색·밑줄·진하게·형광펜, 표 칸 주소, 자동 번호, 한글 수식, 숨은 설명을 읽는다.
import type { Block, Cell, Para, Run, StructDoc, Table } from '../../shared/blocks.ts'
import { formatNumber, hwpEquationToLatex, normColor } from './common.ts'
import { type El, all, find, kid, kids, parseXml, textOf } from './xml.ts'
import type { Zip } from './zip.ts'

type Style = Omit<Run, 't'>
interface Heading { type: string; id: string; level: number }
interface NumHead { fmt: string; text: string; start: number }

const SHAPES = new Set(['container', 'rect', 'ellipse', 'polygon', 'curve', 'arc', 'line', 'connectLine', 'textart'])
const STOP_SUBLIST = new Set(['subList'])

/** 모양과 원본 자리가 같은 조각만 하나로 합친다 */
export const sameStyle = (a: Style, b: Style) => a.color === b.color && a.b === b.b && a.u === b.u && a.s === b.s && a.mark === b.mark && a.eq === b.eq && a.ref === b.ref

export function parseHwpx(zip: Zip): StructDoc {
  const head = parseXml(zip.text('Contents/header.xml') ?? '<head/>')

  const chars = new Map<string, Style>()
  for (const cp of all(head, 'charPr')) {
    const st: Style = {}
    const color = normColor(cp.a.textColor)
    if (color) st.color = color
    if (kid(cp, 'bold')) st.b = true
    const ul = kid(cp, 'underline')?.a.type
    if (ul && ul !== 'NONE') st.u = true
    const so = kid(cp, 'strikeout')?.a.shape
    if (so && so !== 'NONE') st.s = true
    const shade = normColor(cp.a.shadeColor)
    if (shade && shade !== '#FFFFFF') st.mark = shade
    chars.set(cp.a.id, st)
  }
  const numbering = new Map<string, Map<number, NumHead>>()
  for (const nb of all(head, 'numbering')) {
    const heads = new Map<number, NumHead>()
    for (const ph of kids(nb, 'paraHead')) heads.set(Number(ph.a.level), { fmt: ph.a.numFormat ?? 'DIGIT', text: textOf(ph), start: Number(ph.a.start ?? 1) })
    numbering.set(nb.a.id, heads)
  }
  const bullets = new Map<string, string>()
  for (const b of all(head, 'bullet')) bullets.set(b.a.id, b.a.char || '•')
  const headings = new Map<string, Heading>()
  for (const pp of all(head, 'paraPr')) {
    const h = find(pp, 'heading')
    if (h && h.a.type && h.a.type !== 'NONE') headings.set(pp.a.id, { type: h.a.type, id: h.a.idRef ?? '', level: Number(h.a.level ?? 0) + 1 })
  }

  const counters = new Map<string, number[]>()
  let outline = '', part = ''
  const label = (h: Heading): string | undefined => {
    if (h.type === 'BULLET') return bullets.get(h.id) ?? '•'
    const id = h.type === 'OUTLINE' ? outline : h.id
    const heads = numbering.get(id)
    if (!heads) return undefined
    const lv = Math.min(Math.max(h.level, 1), 10)
    const c = counters.get(id) ?? []
    counters.set(id, c)
    c[lv] = (c[lv] ?? (heads.get(lv)?.start ?? 1) - 1) + 1
    c.length = lv + 1
    const text = heads.get(lv)?.text || `^${lv}.`
    return text.replace(/\^(\d|N)/g, (_, d: string) => {
      const L = d === 'N' ? lv : Number(d)
      return formatNumber(c[L] ?? heads.get(L)?.start ?? 1, heads.get(L)?.fmt ?? 'DIGIT')
    })
  }

  const subParas = (e: El): Block[] => all(e, 'subList', STOP_SUBLIST).flatMap(sl => kids(sl, 'p').flatMap(para))
  const plain = (e: El) => all(e, 'subList', STOP_SUBLIST).flatMap(sl => kids(sl, 'p')).map(p => all(p, 't').map(textOf).join('')).join('\n').trim()

  function para(p: El): Block[] {
    const h = headings.get(p.a.paraPrIDRef)
    const lab = h ? label(h) : undefined
    const runs: Run[] = [], after: Block[] = [], notes: string[] = []
    let img = 0, mark: string | undefined
    let field: { dir: string; at: number } | null = null
    const length = () => runs.reduce((n, r) => n + r.t.length, 0)
    const add = (t: string, st: Style, extra?: Style) => {
      if (!t) return
      const r: Run = { t, ...st, ...(mark && !st.mark ? { mark } : {}), ...extra }
      const prev = runs[runs.length - 1]
      if (prev && sameStyle(prev, r)) prev.t += t
      else runs.push(r)
    }
    const cut = (from: number) => {
      // 누름틀 안내문처럼 인쇄되지 않는 글을 덜어 낸다
      let keep = from
      for (let k = 0; k < runs.length; k++) {
        if (keep >= runs[k].t.length) { keep -= runs[k].t.length; continue }
        runs[k].t = runs[k].t.slice(0, keep)
        runs.length = keep ? k + 1 : k
        return
      }
    }
    for (const run of kids(p, 'run')) {
      const st: Style = { ...chars.get(run.a.charPrIDRef), ref: `${part}@${run.o}` }
      for (const x of kids(run)) {
        if (x.n === 't') {
          for (const c of x.c) {
            if (typeof c === 'string') add(c, st)
            else if (c.n === 'tab') add('\t', st)
            else if (c.n === 'lineBreak') add('\n', st)
            else if (c.n === 'nbSpace' || c.n === 'fwSpace' || c.n === 'hyphen') add(c.n === 'hyphen' ? '-' : ' ', st)
            else if (c.n === 'markpenBegin') mark = normColor(c.a.color) ?? '#FFFF00'
            else if (c.n === 'markpenEnd') mark = undefined
          }
        } else if (x.n === 'tbl') after.push(table(x))
        else if (x.n === 'equation') add(hwpEquationToLatex(textOf(kid(x, 'script'))), st, { eq: true, ref: undefined })
        else if (x.n === 'pic' || x.n === 'ole' || x.n === 'chart' || x.n === 'video') img++
        else if (SHAPES.has(x.n)) { img++; after.push(...subParas(x)) }
        else if (x.n === 'ctrl') {
          for (const y of kids(x)) {
            if (y.n === 'hiddenComment') { const t = plain(y); if (t) notes.push(t) }
            else if (y.n === 'fieldBegin' && y.a.type === 'CLICK_HERE') {
              const dir = all(y, 'stringParam').find(s => s.a.name === 'Direction')
              field = { dir: textOf(dir).trim(), at: length() }
            } else if (y.n === 'fieldEnd' && field) {
              const inside = runs.map(r => r.t).join('').slice(field.at).trim()
              if (field.dir && inside === field.dir) cut(field.at)
              field = null
            }
          }
        }
      }
    }
    const out: Block[] = []
    const text = runs.map(r => r.t).join('')
    if (text.trim() || lab || img || notes.length) {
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
    for (const tr of kids(t, 'tr')) {
      for (const tc of kids(tr, 'tc')) {
        const addr = kid(tc, 'cellAddr'), span = kid(tc, 'cellSpan')
        const body = kids(tc, 'subList').flatMap(sl => kids(sl, 'p').flatMap(para))
        cells.push({ r: Number(addr?.a.rowAddr ?? 0), c: Number(addr?.a.colAddr ?? 0), rs: Number(span?.a.rowSpan ?? 1) || 1, cs: Number(span?.a.colSpan ?? 1) || 1, body })
      }
    }
    const rows = Number(t.a.rowCnt) || Math.max(0, ...cells.map(c => c.r + c.rs))
    const cols = Number(t.a.colCnt) || Math.max(0, ...cells.map(c => c.c + c.cs))
    return { k: 'table', rows, cols, cells }
  }

  const blocks: Block[] = []
  const sections = zip.names.filter(n => /^Contents\/section\d+\.xml$/i.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/i.exec(a)![1]) - Number(/(\d+)\.xml$/i.exec(b)![1]))
  for (const [i, name] of sections.entries()) {
    const sec = parseXml(zip.text(name) ?? '<sec/>')
    part = name
    outline = find(sec, 'secPr')?.a.outlineShapeIDRef ?? outline
    if (i > 0) blocks.push({ k: 'break', kind: 'section', n: i })
    for (const p of kids(sec, 'p')) blocks.push(...para(p))
  }
  return { format: 'hwpx', blocks }
}
