// 시험지 쪽(글자 위치 + 흑백 그림)에서 문항의 영역을 찾아낸다. 화면과 무관한 순수 함수.
import type { QType, Region } from '../../shared/types.ts'
import { type KeyMap, type KeyValue, parseKeyLines } from './answerkey.ts'

export interface TextItem { s: string; x: number; y: number; w: number; h: number }
/** 흑백 그림: 값이 작을수록 어둡다. px = 한 pt당 화소 수 */
export interface Gray { w: number; h: number; px: number; data: Uint8Array }
export interface PageData { w: number; h: number; items: TextItem[]; gray: Gray }

export interface FoundQuestion {
  no: string
  regions: Region[]
  text: string
  type: QType
  choices: number
  points: number | null
  passage: number | null
  key?: KeyValue
  flags: string[]
}
export interface FoundPassage { label: string; regions: Region[]; text: string }
export interface SegmentResult {
  questions: FoundQuestion[]
  passages: FoundPassage[]
  key: KeyMap
  layout: 'columns' | 'table' | 'none'
  columns: 1 | 2
}
export interface SegmentOptions { columns?: 'auto' | 1 | 2 }

interface Row { page: number; x0: number; x1: number; y0: number; y1: number; text: string; segs: { x0: number; x1: number }[] }
interface Line { a: number; b: number; at: number } // 가로줄: at=y, a~b=x / 세로줄: at=x, a~b=y
interface Seg { page: number; col: number; left: number; right: number; top: number; bottom: number; rows: Row[] }

const DARK = 225

// ---------- 글줄 만들기 ----------
export function buildRows(items: TextItem[], page: number): Row[] {
  const list = items.filter(i => i.s.trim() && i.h > 0).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2))
  const groups: TextItem[][] = []
  for (const it of list) {
    let best: TextItem[] | null = null
    for (let g = groups.length - 1; g >= 0 && g >= groups.length - 6; g--) {
      const y0 = Math.min(...groups[g].map(i => i.y)), y1 = Math.max(...groups[g].map(i => i.y + i.h))
      const overlap = Math.min(y1, it.y + it.h) - Math.max(y0, it.y)
      if (overlap >= 0.5 * Math.min(y1 - y0, it.h)) { best = groups[g]; break }
    }
    if (best) best.push(it)
    else groups.push([it])
  }
  return groups.map(g => {
    g.sort((a, b) => a.x - b.x)
    let text = ''
    const segs: { x0: number; x1: number }[] = []
    let end = -Infinity
    for (const i of g) {
      const gap = i.x - end
      if (text && gap > Math.max(1, i.h * 0.18)) text += gap > i.h * 1.6 ? '  ' : ' '
      text += i.s
      const last = segs[segs.length - 1]
      if (last && gap < Math.max(10, i.h * 1.1)) last.x1 = Math.max(last.x1, i.x + i.w)
      else segs.push({ x0: i.x, x1: i.x + i.w })
      end = Math.max(end, i.x + i.w)
    }
    return {
      page, text: text.replace(/ /g, ' ').trim(), segs,
      x0: g[0].x, x1: end, y0: Math.min(...g.map(i => i.y)), y1: Math.max(...g.map(i => i.y + i.h)),
    }
  }).filter(r => r.text).sort((a, b) => a.y0 - b.y0)
}

// ---------- 괘선 찾기 ----------
function horizontalLines(g: Gray, minFrac = 0.3): Line[] {
  const out: Line[] = []
  const minRun = g.w * minFrac
  for (let y = 0; y < g.h; y++) {
    const o = y * g.w
    let run = 0, gap = 0, start = 0, best = 0, bs = 0, be = 0
    for (let x = 0; x < g.w; x++) {
      if (g.data[o + x] < 205) { if (run === 0) start = x; run += gap + 1; gap = 0 }
      else if (run && ++gap > 2) { if (run > best) { best = run; bs = start; be = x - gap }; run = 0; gap = 0 }
    }
    if (run > best) { best = run; bs = start; be = g.w - 1 }
    if (best < minRun) continue
    const last = out[out.length - 1]
    if (last && y / g.px - last.at < 3) { last.a = Math.min(last.a, bs / g.px); last.b = Math.max(last.b, be / g.px) }
    else out.push({ at: y / g.px, a: bs / g.px, b: be / g.px })
  }
  return out
}
function verticalLines(g: Gray, minFrac = 0.12): Line[] {
  const raw: Line[] = []
  const minRun = g.h * minFrac
  for (let x = 0; x < g.w; x++) {
    let run = 0, gap = 0, start = 0
    const push = (end: number) => { if (run >= minRun) raw.push({ at: x / g.px, a: start / g.px, b: end / g.px }) }
    for (let y = 0; y < g.h; y++) {
      if (g.data[y * g.w + x] < 205) { if (run === 0) start = y; run += gap + 1; gap = 0 }
      else if (run && ++gap > 2) { push(y - gap); run = 0; gap = 0 }
    }
    push(g.h - 1)
  }
  const out: Line[] = []
  for (const l of raw) {
    const last = out.find(o => Math.abs(o.at - l.at) < 3 && l.a < o.b + 4 && l.b > o.a - 4)
    if (last) { last.a = Math.min(last.a, l.a); last.b = Math.max(last.b, l.b) } else out.push({ ...l })
  }
  return out.sort((a, b) => a.at - b.at)
}

// ---------- 단 나누기 ----------
function findSplit(page: PageData, rows: Row[]): number | null {
  const body = rows.filter(r => r.y0 > page.h * 0.05 && r.y1 < page.h * 0.95)
  if (body.length < 8) return null
  const cross = (x: number) => body.filter(r => r.segs.some(s => s.x0 < x - 1 && s.x1 > x + 1)).length
  const limit = Math.max(2, body.length * 0.08)
  const lo = page.w * 0.36, hi = page.w * 0.64
  const samples: { x: number; n: number }[] = []
  for (let x = lo; x <= hi; x += 1.5) samples.push({ x, n: cross(x) })
  // 가로지르는 줄이 가장 적은 곳 가운데 가장 넓은 빈 띠를 단 경계로 본다
  const least = Math.min(...samples.map(k => k.n))
  if (least > limit) return null
  let best: { x: number; w: number } | null = null
  let start = -1
  samples.forEach((k, i) => {
    if (k.n === least && start < 0) start = i
    const end = start >= 0 && (k.n !== least || i === samples.length - 1)
    if (!end) return
    const from = samples[start].x, to = samples[k.n === least ? i : i - 1].x
    if (!best || to - from > best.w) best = { x: (from + to) / 2, w: to - from }
    start = -1
  })
  const band = best as { x: number; w: number } | null
  if (!band || band.w < 5) return null
  // 왼쪽 단의 상자 테두리는 글보다 오른쪽까지 나오므로, 빈 띠의 가운데보다 조금 오른쪽을 경계로 삼는다
  const mid = band.x + band.w * 0.2
  const left = body.filter(r => r.segs.some(s => s.x1 <= mid)).length
  const right = body.filter(r => r.segs.some(s => s.x0 >= mid)).length
  return left >= 4 && right >= Math.max(4, body.length * 0.15) ? mid : null
}

// ---------- 문항 번호 찾기 ----------
type Style = 'dot' | 'beon' | 'word' | 'paren' | 'box' | 'bare'
interface Cand { style: Style; n: number; seg: number; row: Row; rel: number; order: number }

const NUM: [Style, RegExp][] = [
  ['dot', /^(\d{1,3})\s*[.．](?!\d)/],
  ['beon', /^(\d{1,3})\s*번(?![호째])/],
  ['word', /^(?:문제|문항|문|Q)\s*\.?\s*(\d{1,3})(?:\s*[.):번]|\s|$)/i],
  ['paren', /^(\d{1,3})\s*\)/],
  ['box', /^[[【(〔<]\s*(\d{1,3})\s*[\]】)〕>]/],
  ['bare', /^(\d{1,2})(?:\s+(?=[가-힣A-Za-z(<「『“"])|$)/],
]
const WEIGHT: Record<Style, number> = { dot: 1, beon: 1, word: 1, paren: 0.8, box: 0.7, bare: 0.5 }
export const WRITTEN = /^[[【(〔<〈]?\s*(서\s*[·ㆍ‧]?\s*논술형|서답형|서술형|논술형|단답형|주관식)\s*(?:문항|문제)?\s*[-_]?\s*(\d{1,2})\s*번?\s*[\]】)〕>〉]?\s*[.:)]?/
export const PASSAGE = /^[[【〔<〈(※*]*\s*(\d{1,3})\s*(?:번)?\s*[~∼～\-–—]\s*(\d{1,3})\s*(?:번)?\s*[\]】〕>〉)]/
export const PASSAGE_TAIL = /^※.*[[(]\s*(\d{1,3})\s*[~∼～\-–—]\s*(\d{1,3})\s*[\])]\s*$/
export const SECTION = /^[[【(〔<〈※■◆▣●○◎*\s]*(선택형|서답형|서술형|논술형|단답형|주관식|객관식)\s*(문항|문제)?\s*[\]】)〕>〉\s]*$/
export const ENDING = /^[※*<[◎■◆\s-]*(수고\s*하셨|수고\s*많|확인\s*사항|이상입니다|끝\s*[->\]]|문제\s*끝)/
export const ANSWERS = /^[[【(〔<〈※■◆▣●○◎*\s]*(빠른\s*)?(정답|정답표|답지|모범\s*답안|정답\s*(및|과|[·ㆍ,])\s*(해설|풀이))(\s*지)?\s*[\]】)〕>〉\s]*$/
export const INLINE = /^[[【(〔<〈]?\s*(정\s*답|모범\s*답안|예시\s*답안|해\s*설|풀\s*이)\s*[\]】)〕>〉]?\s*[:：.)]?\s*(.*)$/

/** 번호가 1씩 커지면서 왼쪽이 맞는 가장 긴 줄기를 고른다 */
function bestChain(cands: Cand[]): Cand[] {
  let best: Cand[] = [], bestScore = 0
  for (const style of Object.keys(WEIGHT) as Style[]) {
    const list = cands.filter(c => c.style === style)
    const len: number[] = [], prev: number[] = []
    list.forEach((c, i) => {
      len[i] = c.n === 1 ? 1.5 : c.n <= 3 ? 0.9 : 0.6
      prev[i] = -1
      for (let j = i - 1; j >= 0; j--) {
        const d = list[j]
        const step = c.n - d.n
        if (step < 1 || step > 2 || Math.abs(c.rel - d.rel) > 14) continue
        const v = len[j] + (step === 1 ? 1 : 0.4)
        if (v > len[i] + 1e-9) { len[i] = v; prev[i] = j } // 값이 같으면 더 가까운(나중) 것을 남긴다
      }
    })
    let end = -1
    len.forEach((v, i) => { if (end < 0 || v > len[end]) end = i })
    if (end < 0) continue
    const chain: Cand[] = []
    for (let i = end; i >= 0; i = prev[i]) chain.unshift(list[i])
    const score = len[end] * WEIGHT[style]
    if (score > bestScore) { bestScore = score; best = chain }
  }
  return best
}

function candidatesOf(row: Row, seg: number, left: number, order: number): Cand[] {
  if (row.x0 - left > 40) return []
  const out: Cand[] = []
  for (const [style, re] of NUM) {
    const m = re.exec(row.text)
    if (m) { const n = Number(m[1]); if (n >= 1 && n <= 200) out.push({ style, n, seg, row, rel: row.x0 - left, order }) }
  }
  return out
}

// ---------- 글에서 유형·선지·배점 읽기 ----------
export function readQuestionText(text: string): { type: QType; choices: number; points: number | null; flags: string[] } {
  const flags: string[] = []
  let choices = 0
  for (let n = 1; n <= 10; n++) { if (text.includes(String.fromCodePoint(0x2460 + n - 1))) choices = n; else break }
  if (choices < 2) {
    const alt = [/⑴/, /⑵/, /⑶/, /⑷/, /⑸/].filter(r => r.test(text)).length
    if (alt >= 3) choices = alt
  }
  const pm = [...text.matchAll(/[[【(〔<〈]\s*(?:배점\s*[:：]?\s*)?(\d{1,2}(?:\.\d+)?)\s*점\s*[\]】)〕>〉]/g)]
  const points = pm.length ? Number(pm[pm.length - 1][1]) : null
  let type: QType
  if (choices >= 2) type = 'choice'
  else if (/[([]?\s*[O○0]\s*[,/·ㆍ]\s*[X×✕]\s*[)\]]?/.test(text) || /맞으면\s*[O○]/.test(text)) type = 'ox'
  else if (/서술하|설명하|논하|논술하|서술형|논술형|이유를|까닭을|과정을|정의를|근거를|비교하|차이점|공통점|특징을|순서를|장점|단점|목적을|(두|세|네|\d)\s*가지(를|씩)?\s*(쓰|적|설명|서술)/.test(text)) type = 'essay'
  else if (/쓰시오|쓰세요|적으시오|구하시오|구하여라|무엇|명칭|이름은|용어|빈칸|얼마|\(\s{2,}\)|_{3,}|단답형|서답형|주관식|뭐라고|라고\s*하는가/.test(text)) type = 'short'
  else if (/고르|것은\s*\?|옳은|알맞은|적절한/.test(text)) { type = 'choice'; choices = 5; flags.push('선지를 찾지 못해 5지선다로 두었습니다') }
  else { type = 'short'; flags.push('문항 유형을 확인해 주세요') }
  return { type, choices: type === 'choice' ? choices : type === 'ox' ? 2 : 0, points, flags }
}

// ---------- 여백 다듬기 ----------
/** 영역 안의 잉크만 남기고, 위아래 가장자리에 걸린 구분선은 떼어 낸다 */
export function trimRegion(page: PageData, pageIndex: number, x0: number, y0: number, x1: number, y1: number, pad = 5): Region | null {
  const g = page.gray
  let l = Math.max(0, Math.floor(x0 * g.px)), r = Math.min(g.w - 1, Math.ceil(x1 * g.px))
  let t = Math.max(0, Math.floor(y0 * g.px)), b = Math.min(g.h - 1, Math.ceil(y1 * g.px))
  if (r - l < 8 || b - t < 8) return null
  const rowInk = (y: number) => { let n = 0; const o = y * g.w; for (let x = l; x <= r; x++) if (g.data[o + x] < DARK) n++; return n }
  const colInk = (x: number) => { let n = 0; for (let y = t; y <= b; y++) if (g.data[y * g.w + x] < DARK) n++; return n }
  const thin = Math.ceil(2.2 * g.px)
  for (let pass = 0; pass < 3; pass++) {
    while (t < b && rowInk(t) === 0) t++
    while (b > t && rowInk(b) === 0) b--
    while (l < r && colInk(l) === 0) l++
    while (r > l && colInk(r) === 0) r--
    if (b - t < 4 * g.px || r - l < 4 * g.px) return null
    let cut = false
    // 위·아래 가장자리의 얇은 전체 폭 가로줄
    const edge = (from: number, dir: 1 | -1) => {
      let k = 0
      while (k <= thin && rowInk(from + dir * k) > (r - l) * 0.8) k++
      let blank = 0
      while (blank < 4 && rowInk(from + dir * (k + blank)) === 0) blank++ // 상자 테두리라면 옆줄이 이어져 비지 않는다
      return k > 0 && k <= thin && blank >= 3 ? k : 0
    }
    const kt = edge(t, 1), kb = edge(b, -1)
    if (kt) { t += kt; cut = true }
    if (kb) { b -= kb; cut = true }
    if (!cut) break
  }
  const p = pad * g.px
  // 여백은 주어진 범위를 넘지 않는다 (옆 문항이 딸려 오지 않게)
  const X0 = Math.max(0, x0 * g.px, l - p), Y0 = Math.max(0, y0 * g.px, t - p), X1 = Math.min(g.w, x1 * g.px, r + 1 + p), Y1 = Math.min(g.h, y1 * g.px, b + 1 + p)
  return { page: pageIndex, x: X0 / g.w, y: Y0 / g.h, w: (X1 - X0) / g.w, h: (Y1 - Y0) / g.h }
}

const percentile = (a: number[], p: number) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0
const normalizeRunning = (s: string) => s.replace(/\d+/g, '#').replace(/\s+/g, '')

// ---------- 표 형식(문제 | 답란) ----------
interface TableGrid { page: number; xs: number[]; hs: number[] }
function findTable(page: PageData, index: number): TableGrid | null {
  const v = verticalLines(page.gray, 0.1), h = horizontalLines(page.gray, 0.45)
  if (v.length < 2 || h.length < 3) return null
  const spanX0 = percentile(h.map(l => l.a), 0.5), spanX1 = percentile(h.map(l => l.b), 0.5)
  const xs = v.map(l => l.at).filter((x, i, a) => i === 0 || x - a[i - 1] > 4)
  const inner = xs.filter(x => x > spanX0 + 8 && x < spanX1 - 8)
  if (!inner.length) return null
  const hs = h.filter(l => inner.some(x => l.a < x - 8 && l.b > x + 8)).map(l => l.at)
  if (hs.length < 3) return null
  return { page: index, xs: [spanX0, ...inner, spanX1], hs }
}

/** 칸 오른쪽 끝까지 차서 넘어간 줄을 앞줄에 잇는다 */
function joinWrapped(rows: Row[], right: number): string[] {
  const out: string[] = []
  rows.forEach((r, i) => {
    const prev = rows[i - 1]
    const full = prev && right - prev.x1 < (prev.y1 - prev.y0) * 1.1 && !/[.。?!]$/.test(prev.text)
    if (full && !/^(\(?\d{1,2}[).]|[-•·①-⑳가-하]\)|[-•·①-⑳])/.test(r.text)) out[out.length - 1] += r.text
    else out.push(r.text)
  })
  return out
}

function segmentTable(pages: PageData[]): SegmentResult | null {
  const grids = pages.map(findTable)
  if (!grids.some(Boolean)) return null
  // 칸별 글줄에서 번호 줄기를 찾는다
  const cols = new Map<number, Cand[]>()
  const colRows = new Map<number, Row[]>()
  let order = 0
  pages.forEach((p, pi) => {
    const g = grids[pi]
    if (!g) return
    for (let c = 0; c < g.xs.length - 1; c++) {
      const items = p.items.filter(i => i.x + Math.min(i.w, 8) / 2 >= g.xs[c] && i.x + Math.min(i.w, 8) / 2 < g.xs[c + 1])
      const rows = buildRows(items, pi)
      colRows.set(c, [...(colRows.get(c) ?? []), ...rows])
      for (const row of rows) {
        const cs = candidatesOf(row, pi, g.xs[c], order++)
        cols.set(c, [...(cols.get(c) ?? []), ...cs])
      }
    }
  })
  let chain: Cand[] = [], col = 0
  for (const [c, cs] of cols) {
    // 문항은 반드시 칸의 첫 줄에서 시작한다 (칸 안에서 세로 가운데 정렬이어도 된다)
    const cellTop = (k: Cand) => { const g = grids[k.row.page]!, mid = (k.row.y0 + k.row.y1) / 2; return [...g.hs].reverse().find(y => y <= mid) }
    const rowsOf = colRows.get(c)!
    const top = cs.filter(k => { const h = cellTop(k); return h !== undefined && !rowsOf.some(r => r.page === k.row.page && r.y0 < k.row.y0 - 2 && (r.y0 + r.y1) / 2 > h) })
    const ch = bestChain(top)
    if (ch.length > chain.length) { chain = ch; col = c }
  }
  if (chain.length < 2) return null
  const narrow = (g: TableGrid) => g.xs[col + 1] - g.xs[col] < 0.12 * pages[g.page].w
  const out: FoundQuestion[] = []
  const key: KeyMap = new Map()
  chain.forEach((c, i) => {
    const next = chain[i + 1]
    const regions: Region[] = []
    const texts: string[] = [], answers: string[] = []
    for (let pi = c.row.page; pi <= (next?.row.page ?? c.row.page); pi++) {
      const g = grids[pi], p = pages[pi]
      if (!g) continue
      const qCol = narrow(g) && g.xs.length > col + 2 ? col + 1 : col
      const lastCol = g.xs.length - 2
      const aCol = lastCol > qCol ? lastCol : -1
      const topOf = (r: Row) => [...g.hs].reverse().find(h => h <= (r.y0 + r.y1) / 2) ?? r.y0 - 3
      const top = pi === c.row.page ? topOf(c.row) : g.hs[0]
      let bottom = g.hs.find(h => h > top + 6) ?? g.hs[g.hs.length - 1]
      if (next && next.row.page === pi) bottom = topOf(next.row)
      else if (next && pi === c.row.page) bottom = g.hs[g.hs.length - 1]
      if (bottom - top < 6) continue
      const xLeft = g.xs[qCol], xRight = g.xs[qCol + 1]
      const r = trimRegion(p, pi, xLeft + 1.8, top + 1.8, xRight - 1.8, bottom - 1.8, 4)
      if (r) regions.push(r)
      const inside = (i: TextItem, a: number, b: number) => i.y + i.h / 2 > top && i.y + i.h / 2 < bottom && i.x + Math.min(i.w, 8) / 2 >= a && i.x + Math.min(i.w, 8) / 2 < b
      texts.push(...buildRows(p.items.filter(i => inside(i, xLeft, xRight)), pi).map(x => x.text))
      if (aCol > 0) answers.push(...joinWrapped(buildRows(p.items.filter(i => inside(i, g.xs[aCol], g.xs[aCol + 1])), pi), g.xs[aCol + 1]))
    }
    const text = texts.join('\n')
    const info = readQuestionText(text)
    const q: FoundQuestion = { no: String(c.n), regions, text, passage: null, ...info }
    if (answers.length) { q.key = { raw: answers.join('\n') }; key.set(q.no, q.key) }
    out.push(q)
  })
  // 본문이 대부분 표 안에 있을 때만 표 시험지로 본다
  const inTable = out.reduce((n, q) => n + q.text.length, 0)
  const total = pages.reduce((n, p) => n + p.items.reduce((m, i) => m + i.s.trim().length, 0), 0)
  if (inTable < total * 0.35) return null
  return { questions: out, passages: [], key, layout: 'table', columns: 1 }
}

// ---------- 전체 ----------
export function segment(pages: PageData[], opt: SegmentOptions = {}): SegmentResult {
  const empty: SegmentResult = { questions: [], passages: [], key: new Map(), layout: 'none', columns: 1 }
  if (!pages.some(p => p.items.some(i => i.s.trim()))) return empty
  if ((opt.columns ?? 'auto') === 'auto') {
    const t = segmentTable(pages)
    if (t) return t
  }

  // 1) 쪽마다 단 경계
  const fullRows = pages.map((p, i) => buildRows(p.items, i))
  const splits = pages.map((p, i) => opt.columns === 1 ? null : findSplit(p, fullRows[i]))
  const found = splits.filter((s): s is number => s !== null)
  const rich = fullRows.filter(r => r.length >= 8).length
  const two = opt.columns === 2 || (found.length > 0 && found.length >= rich / 2)
  const median = found.length ? percentile(found.map((s, i) => s / pages[splits.indexOf(found[i])].w), 0.5) : 0.5
  const splitOf = (i: number) => two ? splits[i] ?? pages[i].w * median : null

  // 2) 머리말·꼬리말
  const running = new Map<string, number>()
  pages.forEach((p, i) => {
    const seen = new Set<string>()
    for (const r of fullRows[i]) if (r.y1 < p.h * 0.12 || r.y0 > p.h * 0.88) seen.add(normalizeRunning(r.text))
    for (const s of seen) running.set(s, (running.get(s) ?? 0) + 1)
  })
  const isPageNo = (t: string) => /^[-–—<[(\s]*\d{1,3}\s*(?:\/\s*\d{1,3})?[-–—>\])\s]*$|^\d{1,3}\s*(쪽|면|페이지)(\s*\/\s*\d+\s*(쪽|면)?)?$/.test(t.trim())
  const isRunning = (p: PageData, r: Row) => (r.y1 < p.h * 0.12 || r.y0 > p.h * 0.88) && ((running.get(normalizeRunning(r.text)) ?? 0) >= 2 || (r.y0 > p.h * 0.88 && isPageNo(r.text)))

  // 3) 읽는 순서대로 단 조각 만들기
  const segs: Seg[] = []
  pages.forEach((p, pi) => {
    const split = splitOf(pi)
    let top = p.h * 0.02, bottom = p.h * 0.98
    for (const r of fullRows[pi]) if (isRunning(p, r)) { if (r.y0 < p.h / 2) top = Math.max(top, r.y1 + 1); else bottom = Math.min(bottom, r.y0 - 1) }
    if (split !== null) {
      for (const l of horizontalLines(p.gray)) if (l.a < split - 25 && l.b > split + 25) {
        if (l.at < p.h * 0.12) top = Math.max(top, l.at + 2)
        else if (l.at > p.h * 0.9) bottom = Math.min(bottom, l.at - 2)
      }
    }
    // 단 사이 구분선이 있으면 그 선을 기준으로 나눈다
    const divider = split === null ? undefined : verticalLines(p.gray, 0.3).filter(v => Math.abs(v.at - split) < 32).sort((a, b) => (b.b - b.a) - (a.b - a.a))[0]?.at
    const bounds = split === null ? [[0, p.w]] : divider !== undefined ? [[0, divider - 1.6], [divider + 1.6, p.w]] : [[0, split], [split, p.w]]
    bounds.forEach(([left, right], col) => {
      const items = p.items.filter(i => { const cx = i.x + Math.min(i.w, 10) / 2; return cx >= left && cx < right && i.y + i.h / 2 > top && i.y + i.h / 2 < bottom })
      segs.push({ page: pi, col, left, right, top, bottom, rows: buildRows(items, pi) })
    })
  })

  // 4) 번호 줄기
  let order = 0
  const cands: Cand[] = []
  const orderOf = new Map<Row, number>()
  const leftOf = segs.map(s => percentile(s.rows.map(r => r.x0), 0.06))
  segs.forEach((s, si) => s.rows.forEach(r => {
    orderOf.set(r, order)
    cands.push(...candidatesOf(r, si, Math.min(leftOf[si], r.x0 + 40), order++))
  }))
  // "정답" 구역 뒤의 번호는 문항이 아니다
  let answerOrder = Infinity
  segs.forEach(s => s.rows.forEach(r => { const o = orderOf.get(r)!; if (o < answerOrder && o > 3 && ANSWERS.test(r.text)) answerOrder = o }))
  const before = cands.filter(c => c.order < answerOrder)
  const passageRows = new Set<Row>()
  segs.forEach(s => s.rows.forEach(r => { if (PASSAGE.test(r.text) || PASSAGE_TAIL.test(r.text)) passageRows.add(r) }))
  const chain = bestChain(before.filter(c => !passageRows.has(c.row)))
  const chains: { label: string; list: Cand[] }[] = chain.length ? [{ label: '', list: chain }] : []
  // 선택형 뒤에 다시 1번부터 시작하는 서술형 묶음
  if (chain.length >= 2) {
    const last = chain[chain.length - 1]
    const rest = bestChain(before.filter(c => c.order > last.order && c.style === last.style && Math.abs(c.rel - last.rel) < 12))
    if (rest.length >= 2 && rest[0].n === 1) chains.push({ label: '서답형 ', list: rest })
  }

  // 5) 표시점 모으기
  type Mark = { kind: 'q' | 'p' | 'cut' | 'answers'; order: number; seg: number; y: number; row: Row; no?: string; range?: [number, number]; inline?: string }
  const marks: Mark[] = []
  for (const ch of chains) for (const c of ch.list) marks.push({ kind: 'q', order: c.order, seg: c.seg, y: c.row.y0, row: c.row, no: ch.label + c.n })
  const used = new Set(marks.map(m => m.row))
  segs.forEach((s, si) => s.rows.forEach(r => {
    const o = orderOf.get(r)!
    if (o > answerOrder || used.has(r)) return
    if (o === answerOrder) { marks.push({ kind: 'answers', order: o, seg: si, y: r.y0, row: r }); return }
    const w = WRITTEN.exec(r.text)
    if (w && r.x0 - leftOf[si] < 40) {
      const label = w[1].replace(/\s/g, '')
      marks.push({ kind: 'q', order: o, seg: si, y: r.y0, row: r, no: `${label} ${Number(w[2])}` })
      return
    }
    const pm = PASSAGE.exec(r.text) ?? PASSAGE_TAIL.exec(r.text)
    if (pm && r.x0 - leftOf[si] < 60) {
      const a = Number(pm[1]), b = Number(pm[2])
      if (b > a && b - a <= 15) { marks.push({ kind: 'p', order: o, seg: si, y: r.y0, row: r, range: [a, b] }); return }
    }
    if (SECTION.test(r.text) || ENDING.test(r.text)) { marks.push({ kind: 'cut', order: o, seg: si, y: r.y0, row: r }); return }
    const inl = INLINE.exec(r.text)
    if (inl && /[0-9A-Za-z가-힣①-⑩○×]/.test(inl[2] ?? '') && r.x0 - leftOf[si] < 60) marks.push({ kind: 'cut', order: o, seg: si, y: r.y0, row: r, inline: r.text })
  }))
  marks.sort((a, b) => a.order - b.order)
  if (!marks.some(m => m.kind === 'q')) return { ...empty, layout: 'columns', columns: two ? 2 : 1 }

  // 6) 첫 문항 위의 제목 구역은 두 단 모두에서 뺀다
  const first = marks.find(m => m.kind === 'q' || m.kind === 'p')!
  const fp = segs[first.seg].page, fsplit = splitOf(fp)
  if (fsplit !== null && segs[first.seg].col === 0) {
    let head = 0
    for (const r of fullRows[fp]) if (r.y0 < first.y - 1 && r.segs.some(s => s.x0 < fsplit - 6 && s.x1 > fsplit + 6)) head = Math.max(head, r.y1)
    for (const l of horizontalLines(pages[fp].gray)) if (l.at < first.y && l.a < fsplit - 25 && l.b > fsplit + 25) head = Math.max(head, l.at + 1.5)
    for (const s of segs) if (s.page === fp) { s.top = Math.max(s.top, head); s.rows = s.rows.filter(r => r.y1 > head + 1) }
  }

  // 7) 표시점 사이를 영역으로
  const collect = (from: Mark, to: Mark | undefined) => {
    const regions: Region[] = [], texts: string[] = []
    const endSeg = to ? to.seg : segs.length - 1
    for (let si = from.seg; si <= endSeg; si++) {
      const s = segs[si]
      const top = si === from.seg ? from.y - 2.5 : s.top
      const bottom = to && si === to.seg ? to.y - 1.5 : s.bottom
      if (bottom - top < 5) continue
      const r = trimRegion(pages[s.page], s.page, s.left, top, s.right, bottom)
      const rows = s.rows.filter(x => x.y0 >= top - 2 && x.y0 < bottom)
      if (r && (rows.length || r.h * pages[s.page].h > 18)) regions.push(r)
      texts.push(...rows.map(x => x.text))
    }
    return { regions, text: texts.join('\n') }
  }

  const questions: FoundQuestion[] = [], passages: FoundPassage[] = []
  const ranges: { a: number; b: number; i: number }[] = []
  const key: KeyMap = new Map()
  marks.forEach((m, i) => {
    const next = marks[i + 1]
    if (m.kind === 'p') {
      const c = collect(m, next)
      ranges.push({ a: m.range![0], b: m.range![1], i: passages.length })
      passages.push({ label: `[${m.range![0]}~${m.range![1]}]`, ...c })
    } else if (m.kind === 'q') {
      const c = collect(m, next)
      const info = readQuestionText(c.text)
      const num = /^\d+$/.test(m.no!) ? Number(m.no) : null
      const range = num === null ? undefined : ranges.find(r => num >= r.a && num <= r.b)
      const written = !/^\d+$/.test(m.no!)
      if (written && info.type === 'choice' && info.flags.length) { info.type = 'short'; info.choices = 0; info.flags = [] }
      if (/^(서술형|논술형|서논술형|서[·ㆍ‧]논술형)/.test(m.no!)) info.type = 'essay'
      questions.push({ no: m.no!, ...c, ...info, passage: range ? range.i : null })
    } else if (m.kind === 'cut' && m.inline && questions.length) {
      const c = collect(m, next)
      const q = questions[questions.length - 1]
      for (const block of c.text.split(/\n(?=[[【(〔<〈]?\s*(?:해\s*설|풀\s*이))/)) {
        const mm = INLINE.exec(block.split('\n')[0])
        if (!mm) continue
        const value = [mm[2], ...block.split('\n').slice(1)].join('\n').trim()
        q.key ??= { raw: '' }
        if (/해|풀/.test(mm[1])) q.key.explain = value
        else {
          const ex = /^(.*?)\s*[[【(〔<〈]?\s*(?:해\s*설|풀\s*이)\s*[\]】)〕>〉]?\s*[:：]\s*([\s\S]+)$/.exec(value)
          q.key.raw = ex ? ex[1] : value
          if (ex) q.key.explain = ex[2]
        }
      }
      key.set(q.no, q.key!)
    }
  })
  const ans = marks.find(m => m.kind === 'answers')
  if (ans) {
    const lines: string[] = []
    segs.forEach((s, si) => { if (si >= ans.seg) for (const r of s.rows) if (orderOf.get(r)! > ans.order) lines.push(r.text) })
    for (const [no, v] of parseKeyLines(lines)) key.set(no, v)
  }
  for (const q of questions) {
    if (!q.regions.length) q.flags.push('영역을 찾지 못했습니다')
    if (q.regions.length > 1) q.flags.push('단이나 쪽을 넘어가는 문항입니다')
  }
  return { questions, passages, key, layout: 'columns', columns: two ? 2 : 1 }
}
