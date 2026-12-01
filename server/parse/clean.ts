// 교사용 원본(정답 표시가 있는 파일) → 학생용 원본. 정답 표시가 있는 글 조각의 모양만 고치고 나머지는 한 글자도 건드리지 않는다.
// 글 조각 자리는 읽을 때 붙인 "압축 안 파일@글자 위치"(Run.ref)로 찾는다. 자리가 맞지 않으면 그 조각은 건너뛴다.
import { EDIT_ACTIONS, type Edit, type EditAction } from '../../shared/blocks.ts'
import { readZip, rezip } from './zip.ts'

export const MAX_EDITS = 20_000
export type CleanFormat = 'hwpx' | 'docx' | 'pptx'

export interface CleanResult { bytes: Uint8Array; applied: number; skipped: number }

const COLOR: Partial<Record<EditAction, string>> = { hide: 'FFFFFF', ink: '000000' }

/** 들어온 고칠 목록을 검사한다 (형식이 틀리면 버린다) */
export function validEdits(input: unknown): Edit[] {
  if (!Array.isArray(input)) return []
  return input.slice(0, MAX_EDITS).filter((e): e is Edit =>
    !!e && typeof e.ref === 'string' && /^[\w./\-]+@\d+$/.test(e.ref) && e.ref.length < 300 && EDIT_ACTIONS.includes(e.action))
}

export function cleanDocument(input: Uint8Array, format: CleanFormat, edits: Edit[]): CleanResult {
  const zip = readZip(input)
  const byPart = new Map<string, { at: number; action: EditAction }[]>()
  let skipped = 0
  for (const e of edits.slice(0, MAX_EDITS)) {
    const m = /^(.+)@(\d+)$/.exec(e.ref)
    if (!m || !zip.has(m[1])) { skipped++; continue }
    byPart.set(m[1], [...(byPart.get(m[1]) ?? []), { at: Number(m[2]), action: e.action }])
  }
  const changed = new Map<string, Buffer>()
  const header = format === 'hwpx' ? hwpxHeader(zip.text('Contents/header.xml') ?? '') : null
  let applied = 0
  for (const [part, list] of byPart) {
    let xml = zip.text(part)!
    // 뒤쪽부터 고쳐야 앞쪽 자리가 밀리지 않는다. 한 조각의 고침은 그 조각의 머리 부분만 바꾸므로 시작 자리는 그대로다
    list.sort((a, b) => b.at - a.at)
    for (const { at, action } of list) {
      const next = format === 'hwpx' ? hwpxRun(xml, at, action, header!) : format === 'docx' ? docxRun(xml, at, action) : pptxRun(xml, at, action)
      if (next === null) { skipped++; continue }
      xml = next
      applied++
    }
    changed.set(part, Buffer.from(xml, 'utf8'))
  }
  if (header?.dirty()) changed.set('Contents/header.xml', Buffer.from(header.xml(), 'utf8'))
  return { bytes: changed.size ? rezip(zip, changed) : input, applied, skipped }
}

// ---------- 한글(HWPX): 글자 모양(charPr)을 복사해 고친 뒤 조각이 그것을 가리키게 한다 ----------
interface HwpxHeader { charPrFor(base: string, action: EditAction): string | null; xml(): string; dirty(): boolean }
function hwpxHeader(src: string): HwpxHeader {
  const memo = new Map<string, string>()
  const added: string[] = []
  const ids = [...src.matchAll(/<hh:charPr\b[^>]*\bid="(\d+)"/g)].map(m => Number(m[1]))
  let nextId = (ids.length ? Math.max(...ids) : -1) + 1
  const find = (id: string) => {
    const own = new RegExp(`<hh:charPr\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</hh:charPr>`).exec(src)
    if (own) return own[0]
    const k = added.find(x => new RegExp(`^<hh:charPr\\b[^>]*\\bid="${id}"`).test(x))
    return k ?? null
  }
  return {
    charPrFor(base, action) {
      const key = `${base}:${action}`
      if (memo.has(key)) return memo.get(key)!
      const orig = find(base)
      if (!orig) return null
      const id = String(nextId++)
      let x = orig.replace(/\bid="\d+"/, `id="${id}"`)
      if (COLOR[action]) x = x.replace(/\btextColor="[^"]*"/, `textColor="#${COLOR[action]}"`)
      if (action === 'nounder') x = x.replace(/(<hh:underline\b[^>]*\btype=")[^"]*"/, '$1NONE"')
      if (action === 'nobold') x = x.replace(/<hh:bold\s*\/>|<hh:bold>\s*<\/hh:bold>/g, '')
      if (action === 'unmark') x = x.replace(/\bshadeColor="[^"]*"/, 'shadeColor="none"')
      added.push(x)
      memo.set(key, id)
      return id
    },
    dirty: () => added.length > 0,
    xml() {
      let out = src.replace(/<\/hh:charProperties>/, added.join('') + '</hh:charProperties>')
      out = out.replace(/(<hh:charProperties\b[^>]*\bitemCnt=")(\d+)"/, (_, a: string, n: string) => `${a}${Number(n) + added.length}"`)
      return out
    },
  }
}

function hwpxRun(xml: string, at: number, action: EditAction, header: HwpxHeader): string | null {
  const tag = /^<hp:run\b[^>]*>/.exec(xml.slice(at, at + 600))?.[0]
  if (!tag) return null
  const base = /\bcharPrIDRef="(\d+)"/.exec(tag)?.[1] ?? '0'
  const id = header.charPrFor(base, action)
  if (id === null) return null
  const nextTag = /\bcharPrIDRef="/.test(tag) ? tag.replace(/\bcharPrIDRef="\d+"/, `charPrIDRef="${id}"`) : tag.replace(/^<hp:run\b/, `<hp:run charPrIDRef="${id}"`)
  let out = xml.slice(0, at) + nextTag + xml.slice(at + tag.length)
  if (action === 'unmark' && !nextTag.endsWith('/>')) {
    // 형광펜은 글자 안의 표시로도 들어 있다. 안쪽 표·글상자로 들어가기 전까지만 지운다
    const from = at + nextTag.length
    const tail = out.slice(from)
    const stop = Math.min(...['</hp:run>', '<hp:tbl', '<hp:subList'].map(s => { const i = tail.indexOf(s); return i < 0 ? tail.length : i }))
    out = out.slice(0, from) + tail.slice(0, stop).replace(/<hp:markpen(?:Begin|End)\b[^>]*\/>/g, '') + tail.slice(stop)
  }
  return out
}

// ---------- 워드(DOCX): 조각 맨 앞의 <w:rPr>만 고친다 ----------
// rPr 안 요소는 순서가 정해져 있다. 색은 이 요소들보다 앞에 와야 한다
const AFTER_COLOR = ['spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange']
const el = (name: string) => new RegExp(`<w:${name}(?=[\\s/>])[^>]*?(?:/>|>[\\s\\S]*?</w:${name}>)`, 'g')

function docxRPr(inner: string, action: EditAction): string {
  if (COLOR[action]) {
    const color = `<w:color w:val="${COLOR[action]}"/>`
    if (el('color').test(inner)) return inner.replace(el('color'), color)
    let at = inner.length
    for (const name of AFTER_COLOR) { const m = new RegExp(`<w:${name}(?=[\\s/>])`).exec(inner); if (m && m.index < at) at = m.index }
    return inner.slice(0, at) + color + inner.slice(at)
  }
  if (action === 'nounder') return inner.replace(el('u'), '')
  if (action === 'nobold') return inner.replace(el('b'), '').replace(el('bCs'), '')
  if (action === 'unmark') return inner.replace(el('highlight'), '').replace(el('shd'), '')
  return inner
}

function docxRun(xml: string, at: number, action: EditAction): string | null {
  const tag = /^<w:r(?=[\s>])[^>]*>/.exec(xml.slice(at, at + 400))?.[0]
  if (!tag || tag.endsWith('/>')) return null
  const start = at + tag.length
  const rest = xml.slice(start, start + 8000)
  const rp = /^\s*(?:<w:rPr\s*\/>|<w:rPr>([\s\S]*?)<\/w:rPr>)/.exec(rest)
  const inner = docxRPr(rp?.[1] ?? '', action)
  const next = inner ? `<w:rPr>${inner}</w:rPr>` : ''
  return xml.slice(0, start) + next + xml.slice(start + (rp ? rp[0].length : 0))
}

// ---------- 파워포인트(PPTX): 조각 맨 앞의 <a:rPr>만 고친다 ----------
const FILL = /<a:(solidFill|noFill|gradFill|pattFill|grpFill)\b[^>]*?(?:\/>|>[\s\S]*?<\/a:\1>)/

function pptxRun(xml: string, at: number, action: EditAction): string | null {
  const tag = /^<a:r(?=[\s>])[^>]*>/.exec(xml.slice(at, at + 200))?.[0]
  if (!tag || tag.endsWith('/>')) return null
  const start = at + tag.length
  const rest = xml.slice(start, start + 8000)
  const rp = /^\s*<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/.exec(rest)
  let attrs = rp?.[1] ?? '', inner = rp?.[2] ?? ''
  if (COLOR[action]) {
    const fill = `<a:solidFill><a:srgbClr val="${COLOR[action]}"/></a:solidFill>`
    if (FILL.test(inner)) inner = inner.replace(FILL, fill)
    else {
      const ln = /^\s*<a:ln\b[^>]*?(?:\/>|>[\s\S]*?<\/a:ln>)/.exec(inner)
      inner = ln ? inner.slice(0, ln[0].length) + fill + inner.slice(ln[0].length) : fill + inner
    }
  } else if (action === 'nounder') attrs = attrs.replace(/\s+u="[^"]*"/, '')
  else if (action === 'nobold') attrs = attrs.replace(/\bb="(?:1|true)"/, 'b="0"')
  else if (action === 'unmark') inner = inner.replace(/<a:highlight\b[^>]*?(?:\/>|>[\s\S]*?<\/a:highlight>)/, '')
  const next = inner ? `<a:rPr${attrs}>${inner}</a:rPr>` : `<a:rPr${attrs}/>`
  return xml.slice(0, start) + next + xml.slice(start + (rp ? rp[0].length : 0))
}
