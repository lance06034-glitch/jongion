// 파워포인트(PPTX) → 블록 목록. 슬라이드마다 제목·본문 목록·표·그림을 위치 순서로 읽고, 발표자 노트를 붙인다.
import type { Block, Cell, Para, Run, StructDoc, Table } from '../../shared/blocks.ts'
import { formatNumber, normColor, ommlToLatex } from './common.ts'
import { sameStyle } from './hwpx.ts'
import { type El, all, kid, kids, parseXml, path, textOf } from './xml.ts'
import { type Zip, resolvePath } from './zip.ts'

type Style = Omit<Run, 't'>
interface Shape { y: number; x: number; order: number; blocks: Block[] }

const relsOf = (zip: Zip, part: string): Map<string, { type: string; target: string }> => {
  const dir = part.split('/').slice(0, -1).join('/')
  const name = part.split('/').pop()!
  const xml = zip.text(`${dir}/_rels/${name}.rels`)
  const out = new Map<string, { type: string; target: string }>()
  if (xml) for (const r of kids(parseXml(xml), 'Relationship')) out.set(r.a.Id, { type: r.a.Type ?? '', target: resolvePath(part, r.a.Target ?? '') })
  return out
}

const styleOf = (rPr: El | undefined): Style => {
  const st: Style = {}
  if (!rPr) return st
  const color = normColor(path(rPr, 'solidFill', 'srgbClr')?.a.val)
  if (color) st.color = color
  if (rPr.a.b === '1' || rPr.a.b === 'true') st.b = true
  if (rPr.a.u && rPr.a.u !== 'none') st.u = true
  if (rPr.a.strike && rPr.a.strike !== 'noStrike') st.s = true
  const hl = normColor(path(rPr, 'highlight', 'srgbClr')?.a.val)
  if (hl) st.mark = hl
  return st
}

/** 지금 읽는 슬라이드 파일 (글 조각의 원본 자리 표시용) */
let PART = ''

/** 텍스트 상자 하나: 문단마다 자동 번호를 세면서 읽는다 */
function textBody(body: El | undefined, role?: 'title' | 'body'): Block[] {
  const out: Block[] = []
  const count: Record<number, { type: string; n: number }> = {}
  for (const p of kids(body, 'p')) {
    const pPr = kid(p, 'pPr')
    const lvl = Number(pPr?.a.lvl ?? 0)
    const runs: Run[] = []
    const add = (t: string, st: Style) => {
      if (!t) return
      const r: Run = { t, ...st }
      const prev = runs[runs.length - 1]
      if (prev && sameStyle(prev, r)) prev.t += t
      else runs.push(r)
    }
    for (const x of kids(p)) {
      if (x.n === 'r') add(textOf(kid(x, 't')), { ...styleOf(kid(x, 'rPr')), ref: `${PART}@${x.o}` })
      else if (x.n === 'fld') add(textOf(kid(x, 't')), styleOf(kid(x, 'rPr')))
      else if (x.n === 'br') add('\n', {})
      else if (x.n === 'm' || x.n === 'oMathPara' || x.n === 'oMath') add(all(x, 'oMath').map(ommlToLatex).join(' ') || ommlToLatex(x), { eq: true })
      else if (x.n === 'AlternateContent') {
        // 파워포인트 수식은 mc:Choice 안에 a14:m으로 들어 있다
        const ch = kid(x, 'Choice')
        const m = ch && all(ch, 'oMath')
        if (m?.length) add(m.map(ommlToLatex).join(' '), { eq: true })
        else for (const r of all(kid(x, 'Fallback'), 'r')) add(textOf(kid(r, 't')), styleOf(kid(r, 'rPr')))
      }
    }
    const auto = kid(pPr, 'buAutoNum'), char = kid(pPr, 'buChar'), none = kid(pPr, 'buNone')
    const text = runs.map(r => r.t).join('')
    if (!text.trim()) { delete count[lvl]; continue }
    const b: Para = { k: 'p', runs }
    if (role) b.role = role
    if (auto) {
      const type = auto.a.type ?? 'arabicPeriod'
      const prev = count[lvl]
      const n = prev && prev.type === type ? prev.n + 1 : Number(auto.a.startAt ?? 1)
      count[lvl] = { type, n }
      const v = formatNumber(n, type)
      b.label = /ParenBoth$/.test(type) ? `(${v})` : /ParenR$/.test(type) ? `${v})` : /Period$/.test(type) ? `${v}.` : v
      b.list = true
    } else if (char) { b.label = char.a.char || '•'; b.list = true }
    else if (!none && role === 'body') b.list = true // 본문 개체 틀은 기본이 글머리표
    out.push(b)
  }
  return out
}

function tableOf(tbl: El): Table {
  const cells: Cell[] = []
  let cols = 0
  kids(tbl, 'tr').forEach((tr, r) => {
    let c = 0
    for (const tc of kids(tr, 'tc')) {
      if (tc.a.hMerge === '1' || tc.a.vMerge === '1') { c++; continue }
      const cs = Number(tc.a.gridSpan ?? 1) || 1, rs = Number(tc.a.rowSpan ?? 1) || 1
      cells.push({ r, c, rs, cs, body: textBody(kid(tc, 'txBody')) })
      c += cs
    }
    cols = Math.max(cols, c)
  })
  return { k: 'table', rows: kids(tbl, 'tr').length, cols, cells }
}

function shapes(tree: El, out: Shape[], dx = 0, dy = 0) {
  for (const s of kids(tree)) {
    const off = path(s, s.n === 'grpSp' ? 'grpSpPr' : s.n === 'graphicFrame' ? 'xfrm' : 'spPr', ...(s.n === 'graphicFrame' ? ['off'] : ['xfrm', 'off']))
    const ph = path(s, s.n === 'pic' ? 'nvPicPr' : 'nvSpPr', 'nvPr', 'ph')
    const phType = ph ? ph.a.type ?? 'body' : ''
    const title = phType === 'title' || phType === 'ctrTitle'
    // 위치가 없는 개체 틀(레이아웃에서 물려받음)은 제목을 맨 위, 본문을 그 다음에 둔다
    const y = off ? Number(off.a.y) + dy : title ? -2 : phType ? -1 : 0
    const x = off ? Number(off.a.x) + dx : 0
    const order = out.length
    if (s.n === 'sp') {
      if (['sldNum', 'dt', 'ftr', 'hdr'].includes(phType)) continue
      const role = title ? 'title' : phType === 'body' || phType === 'subTitle' || phType === 'obj' ? 'body' : undefined
      const blocks = textBody(kid(s, 'txBody'), role)
      if (blocks.length) out.push({ y, x, order, blocks })
    } else if (s.n === 'pic') out.push({ y, x, order, blocks: [{ k: 'p', runs: [], img: 1 }] })
    else if (s.n === 'graphicFrame') {
      const tbl = all(s, 'tbl')[0]
      out.push({ y, x, order, blocks: tbl ? [tableOf(tbl)] : [{ k: 'p', runs: [], img: 1 }] })
    } else if (s.n === 'grpSp') shapes(s, out, dx, dy)
    else if (s.n === 'AlternateContent') { const ch = kid(s, 'Choice'); if (ch) shapes(ch, out, dx, dy) }
  }
}

export function parsePptx(zip: Zip): StructDoc {
  const pres = parseXml(zip.text('ppt/presentation.xml') ?? '<presentation/>')
  const rels = relsOf(zip, 'ppt/presentation.xml')
  const slides = kids(kid(pres, 'sldIdLst'), 'sldId').map(s => rels.get(s.a['r:id'])?.target).filter((t): t is string => !!t && zip.has(t))
  const blocks: Block[] = []
  slides.forEach((part, i) => {
    const sld = parseXml(zip.text(part)!)
    PART = part
    if (sld.a.show === '0') return // 숨긴 슬라이드
    blocks.push({ k: 'break', kind: 'slide', n: i })
    const list: Shape[] = []
    const tree = path(sld, 'cSld', 'spTree')
    if (tree) shapes(tree, list)
    // 위에서 아래로, 같은 줄이면 왼쪽부터 (EMU: 1cm = 360000)
    list.sort((a, b) => Math.abs(a.y - b.y) > 180_000 ? a.y - b.y : a.x - b.x || a.order - b.order)
    for (const s of list) blocks.push(...s.blocks)
    const notes = [...relsOf(zip, part).values()].find(r => r.type.endsWith('/notesSlide'))
    if (notes && zip.has(notes.target)) {
      const ns = parseXml(zip.text(notes.target)!)
      const text = all(ns, 'sp').filter(sp => path(sp, 'nvSpPr', 'nvPr', 'ph')?.a.type === 'body')
        .map(sp => kids(kid(sp, 'txBody'), 'p').map(p => all(p, 't').map(textOf).join('')).join('\n')).join('\n').trim()
      if (text) blocks.push({ k: 'note', text })
    }
  })
  return { format: 'pptx', blocks }
}
