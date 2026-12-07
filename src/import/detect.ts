// 블록 목록(형식과 무관) → 문항 초안. 번호·공통 지문·선지·배점·정답 단서를 이곳 한 군데에서만 정한다.
import type { Block, Cell, Edit, EditAction, Para, Run, StructDoc, Table } from '../../shared/blocks.ts'
import { type KeyMap, parseChoice, parseKeyLines, parseKeyTable, parseOx } from './answerkey.ts'
import { ANSWERS, ENDING, INLINE, PASSAGE, PASSAGE_TAIL, SECTION, WRITTEN, readQuestionText } from './segment.ts'

/** 정답을 어디서 읽었는지 */
export type AnswerFrom = 'color' | 'mark' | 'underline' | 'bold' | 'cell' | 'inline' | 'notes' | 'comment'

export interface Draft {
  no: string
  /** 번호와 선지를 뺀 문제 글 */
  stem: string
  /** 선지 글 (①… 표시는 뺌) */
  choices: string[]
  /** 인쇄된 모양 그대로의 글 (번호·선지 포함, "정답:" 줄 제외) */
  text: string
  points: number | null
  answer?: string
  explain?: string
  from?: AnswerFrom
  /** 정답 표시가 인쇄면에 그대로 보인다 (빨간 글씨·밑줄·답 칸·"정답:" 줄) */
  shown: boolean
  passage: number | null
  /** 슬라이드·시트 순번 (0부터) */
  slide: number
  image: number
  table: boolean
  equation: boolean
}
export interface DraftPassage { label: string; from: number; to: number; text: string; slide: number }
export interface Detected {
  questions: Draft[]
  passages: DraftPassage[]
  key: KeyMap
  mode: 'lines' | 'slides'
  /** 학생용 원본을 만들 때 지우거나 고칠 정답 표시 */
  edits: Edit[]
}

// ---------- 줄 ----------
interface Line {
  runs: Run[]
  /** 자동 번호를 앞에 붙인 글 */
  text: string
  /** 자동 번호를 뺀 글 */
  plain: string
  label?: string
  list: boolean
  role?: 'title' | 'body'
  img: number
  notes: string[]
  slide: number
  eq: boolean
  inTable: boolean
  /** 문제 표의 답 칸·배점 칸 */
  answerCell?: Run[]
  pointsCell?: string
  /** 표가 시작되는 자리 (정답표 읽기용) */
  rows?: string[][]
  /** [번호 | 내용] 두 칸 줄에서 합친 줄의 번호 (기출문제 사이트 인쇄본) */
  numCell?: number
}

const NUM_START = /^\s*(?:(?:문제|문항)\s*)?(\d{1,3})\s*(?:번(?![호째])\s*[.):]?|[.．)](?!\d))/
const NUM_ONLY = /^\s*(\d{1,3})\s*(?:번|\.)?\s*$/
const ANSWER_HEAD = /^(정답|답|답란|답안|답\s*쓰는\s*곳|정답\s*및\s*해설|answer)$/i
const POINTS_HEAD = /^(배점|점수|points?)$/i
const QUESTION_HEAD = /^(문제|문항|질문|발문|문항\s*내용|문제\s*내용|내용)$/

const paraText = (p: Para) => p.runs.map(r => r.t).join('')

function lineOf(p: Para, slide: number, inTable: boolean): Line {
  const plain = paraText(p).replace(/\s+$/, '')
  const label = p.label?.trim()
  return {
    runs: p.runs, plain, label, text: label && !/^[•·▪◦‣○●■□◆◇▶►\-–]$/.test(label) ? `${label} ${plain.trimStart()}` : plain,
    list: !!p.list, role: p.role, img: p.img ?? 0, notes: p.notes ?? [], slide, eq: p.runs.some(r => r.eq), inTable,
  }
}

/** 줄바꿈으로 나뉜 문단은 줄마다 따로 본다 (번호·그림·메모는 첫 줄에) */
function splitPara(p: Para): Para[] {
  if (!p.runs.some(r => r.t.includes('\n'))) return [p]
  const out: Para[] = []
  let cur: Run[] = []
  const push = () => { out.push(out.length ? { k: 'p', runs: cur, ...(p.role ? { role: p.role } : {}) } : { ...p, runs: cur }); cur = [] }
  for (const r of p.runs) r.t.split('\n').forEach((t, k) => { if (k > 0) push(); if (t) cur.push({ ...r, t }) })
  push()
  return out
}

/**
 * 기출문제 사이트(CBT) 인쇄본의 안내 글. 문항 글도 정답도 아니므로 버린다.
 * "입력한 답"은 사이트에서 누군가 고른 답이라 정답이 아니다.
 */
const NOISE = [
  /^정답률\s*[:：]/, /^입력한\s*답\s*[:：]/, /로그인\s*후\s*오류\s*신고/, /^해설이\s*아직\s*작성되지/, /^해설을\s*알고\s*계시다면/,
  /^해설을\s*작성하여\s*다른/, /^\[?\s*포인트\s*모으기/, /^\d{4}년\s*\d{1,2}월\s*\d{1,2}일\s*기출문제$/, /^\[?\s*해설\s*작성자\s*[:：]/,
  /^해설\s*추가\s*\(수정\)/, /^정답\s*보기$/,
]
export const isNoise = (t: string) => NOISE.some(re => re.test(t.trim()))

const cellLines = (c: Cell | undefined, slide: number): Line[] => c ? blocksToLines(c.body, slide, true).lines : []
const linesText = (ls: Line[]) => ls.map(l => l.text).join('\n').trim()

interface QTable { qc: number; nc: number; header: number; answer: number[]; points: number; columns?: true }
/** 문제 표: 한 행이 한 문항이고, 번호가 있는 열·답 칸·배점 칸이 있다. 번호 열이 둘 이상이면 단을 나눈 배치 표로 본다 */
function questionTable(t: Table): QTable | null {
  if (t.rows < 2) return null
  const at = new Map<string, Cell>()
  for (const c of t.cells) at.set(`${c.r}:${c.c}`, c)
  const text = (r: number, c: number) => { const cell = at.get(`${r}:${c}`); return cell ? cell.body.map(b => b.k === 'p' ? lineOf(b, 0, true).text : '').find(s => s.trim()) ?? '' : '' }
  const rising = (nums: number[]) => nums.length >= 2 && nums.every((n, i) => i === 0 || (n > nums[i - 1] && n - nums[i - 1] <= 3))
  let qc = -1, nc = -1
  const numbered: number[] = []
  for (let c = 0; c < t.cols; c++) {
    const only: number[] = [], start: number[] = []
    for (let r = 0; r < t.rows; r++) {
      const s = text(r, c)
      const a = NUM_ONLY.exec(s), b = NUM_START.exec(s)
      if (a) only.push(Number(a[1]))
      else if (b) start.push(Number(b[1]))
    }
    if (rising(only) && only.length >= start.length && c + 1 < t.cols) { if (qc < 0) { nc = c; qc = c + 1 } }
    else if (rising(start)) { numbered.push(c); if (qc < 0) qc = c }
  }
  if (qc < 0) return null
  if (numbered.length >= 2) return { qc, nc, header: -1, answer: [], points: -1, columns: true }
  const head = [...Array(t.cols).keys()].map(c => text(0, c).trim())
  const header = !NUM_START.test(text(0, qc)) && !NUM_ONLY.test(text(0, nc >= 0 ? nc : qc)) && head.some(h => QUESTION_HEAD.test(h) || ANSWER_HEAD.test(h)) ? 0 : -1
  const answer: number[] = []
  let points = -1
  for (let c = 0; c < t.cols; c++) {
    if (c === qc || c === nc) continue
    if (header === 0 && POINTS_HEAD.test(head[c])) { points = c; continue }
    if (header === 0 && ANSWER_HEAD.test(head[c])) { answer.push(c); continue }
    if (header < 0 && c > qc) {
      // 머리줄이 없으면 문제 칸 오른쪽 칸은 답 칸 (숫자만 있으면 배점 칸)
      const vals = [...Array(t.rows).keys()].map(r => text(r, c).trim()).filter(Boolean)
      if (vals.length >= 2 && vals.every(v => /^\d{1,2}(\.\d)?\s*점?$/.test(v)) && points < 0) points = c
      else answer.push(c)
    }
  }
  return { qc, nc, header, answer, points }
}

function tableLines(t: Table, slide: number): Line[] {
  const at = new Map<string, Cell>()
  for (const c of t.cells) at.set(`${c.r}:${c.c}`, c)
  // [번호 | 내용] 한 줄짜리 표: "3. 문제 글", "1. 선지" 한 줄로 합친다
  if (t.rows === 1 && t.cols === 2) {
    const n = NUM_ONLY.exec(linesText(cellLines(at.get('0:0'), slide)))?.[1]
    const ls = n ? cellLines(at.get('0:1'), slide) : []
    if (n && ls.length && !NUM_START.test(ls[0].text)) {
      const head = `${Number(n)}. `
      return ls.map((l, k) => k ? { ...l, inTable: false } : { ...l, inTable: false, numCell: Number(n), text: head + l.text.trimStart(), plain: head + l.plain.trimStart(), runs: [{ t: head }, ...l.runs] })
    }
  }
  const q = questionTable(t)
  const rows: string[][] = []
  for (let r = 0; r < t.rows; r++) rows.push([...Array(t.cols).keys()].map(c => linesText(cellLines(at.get(`${r}:${c}`), slide)).replace(/\n/g, ' ')))
  const marker: Line = { runs: [], text: '', plain: '', list: false, img: 0, notes: [], slide, eq: false, inTable: true, rows }
  if (!q || q.columns) {
    // 내용 표는 왼쪽 위부터 줄 순서로, 단을 나눈 배치 표는 왼쪽 단을 위에서 아래로 읽은 뒤 오른쪽 단으로
    const out = [marker]
    for (const c of [...t.cells].sort((a, b) => q ? a.c - b.c || a.r - b.r : a.r - b.r || a.c - b.c)) out.push(...cellLines(c, slide))
    return out
  }
  const out = [marker]
  for (let r = 0; r < t.rows; r++) {
    if (r === q.header) continue
    const main = cellLines(at.get(`${r}:${q.qc}`), slide).map(l => ({ ...l, inTable: false }))
    const no = q.nc >= 0 ? NUM_ONLY.exec(linesText(cellLines(at.get(`${r}:${q.nc}`), slide)))?.[1] : undefined
    if (no && main[0] && !NUM_START.test(main[0].text)) main[0] = { ...main[0], text: `${no}. ${main[0].text}`, plain: main[0].plain }
    else if (no && !main.length) main.push({ ...marker, rows: undefined, text: `${no}.`, plain: '' })
    const extra: Line[] = []
    for (let c = 0; c < t.cols; c++) {
      if (c === q.qc || c === q.nc) continue
      const cell = at.get(`${r}:${c}`)
      if (!cell || cell.r !== r) continue
      const ls = cellLines(cell, slide)
      if (q.answer.includes(c) && main[0]) {
        const runs = ls.flatMap((l, k) => k ? [{ t: '\n' }, ...l.runs] : l.runs)
        if (runs.some(x => x.t.trim())) main[0].answerCell = [...(main[0].answerCell ?? []), ...runs]
        main[0].notes = [...main[0].notes, ...ls.flatMap(l => l.notes)]
      } else if (c === q.points && main[0]) main[0].pointsCell = linesText(ls)
      else extra.push(...ls)
    }
    out.push(...main, ...extra)
  }
  return out
}

function blocksToLines(blocks: Block[], slide0 = -1, inTable = false): { lines: Line[]; notes: Map<number, string[]> } {
  const lines: Line[] = [], notes = new Map<number, string[]>()
  let slide = slide0
  for (const b of blocks) {
    if (b.k === 'break') { if (b.kind === 'slide' || b.kind === 'sheet') slide++ }
    else if (b.k === 'note') notes.set(Math.max(slide, 0), [...(notes.get(Math.max(slide, 0)) ?? []), b.text])
    else if (b.k === 'p') for (const part of splitPara(b)) { const l = lineOf(part, Math.max(slide, 0), inTable); if (l.text.trim() || l.img || l.notes.length) lines.push(l) }
    else lines.push(...tableLines(b, Math.max(slide, 0)))
  }
  return { lines, notes }
}

// ---------- 번호 줄기 ----------
type Style = 'dot' | 'beon' | 'word' | 'paren' | 'box'
const STARTS: [Style, RegExp][] = [
  ['dot', /^\s*(\d{1,3})\s*[.．](?!\d)/],
  ['beon', /^\s*(\d{1,3})\s*번(?![호째])/],
  ['word', /^\s*(?:문제|문항|Q)\s*\.?\s*(\d{1,3})(?:\s*[.):번]|\s|$)/i],
  ['paren', /^\s*(\d{1,3})\s*\)/],
  ['box', /^\s*[[【]\s*(\d{1,3})\s*[\]】]/],
]
const WEIGHT: Record<Style, number> = { dot: 1, beon: 1, word: 1, paren: 0.75, box: 0.8 }
interface Cand { i: number; n: number; style: Style }

function bestChain(cands: Cand[]): Cand[] {
  let best: Cand[] = [], bestScore = 0
  for (const style of Object.keys(WEIGHT) as Style[]) {
    const list = cands.filter(c => c.style === style)
    const len: number[] = [], prev: number[] = []
    list.forEach((c, i) => {
      len[i] = c.n === 1 ? 1.5 : c.n <= 3 ? 0.9 : 0.6
      prev[i] = -1
      for (let j = i - 1; j >= 0; j--) {
        const step = c.n - list[j].n
        if (step < 1 || step > 2) continue
        const v = len[j] + (step === 1 ? 1 : 0.4)
        if (v > len[i] + 1e-9) { len[i] = v; prev[i] = j }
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

// ---------- 색·모양 ----------
const rgb = (c: string) => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16))
/** 회색·검정이 아닌 또렷한 색 */
const vivid = (c?: string) => { if (!c) return false; const [r, g, b] = rgb(c); return Math.max(r, g, b) - Math.min(r, g, b) >= 70 }
/** 빨강 계열 (정답 표시에 흔히 쓰는 색) */
export const reddish = (c?: string) => { if (!c) return false; const [r, g, b] = rgb(c); return r >= 0xb0 && g <= 0x90 && b <= 0x90 }
const CIRCLED = /[①-⑩]/
const PAREN_NUM = /[⑴-⑽]/

interface Span { text: string; runs: { t: string; r: Run }[] }
/** 줄을 선지 표시(①…)마다 자른다 */
function splitChoices(l: Line, mark: RegExp): Span[] | null {
  const lead = l.plain.trimStart()
  if (!mark.test(lead[0] ?? '')) return null
  const chars: { ch: string; r: Run }[] = []
  for (const r of l.runs) for (const ch of r.t) chars.push({ ch, r })
  while (chars.length && /\s/.test(chars[0].ch)) chars.shift()
  const out: Span[] = []
  for (const c of chars) {
    if (mark.test(c.ch)) out.push({ text: '', runs: [] })
    const cur = out[out.length - 1]
    cur.text += c.ch
    const last = cur.runs[cur.runs.length - 1]
    if (last && last.r === c.r) last.t += c.ch
    else cur.runs.push({ t: c.ch, r: c.r })
  }
  return out
}

function styleShare(s: Span, test: (r: Run) => boolean): number {
  let all = 0, hit = 0
  for (const x of s.runs) {
    const n = x.t.replace(/\s/g, '').length
    all += n
    if (test(x.r)) hit += n
  }
  return all ? hit / all : 0
}

/** 선지 가운데 모양이 다른 것(빨간 글씨·형광펜·밑줄·진하게)을 정답 표시로 본다 */
const styleTests = (base?: string): [AnswerFrom, (r: Run) => boolean][] => [
  ['color', r => vivid(r.color) && r.color !== base],
  ['mark', r => !!r.mark],
  ['underline', r => !!r.u],
  ['bold', r => !!r.b],
]
function styledAnswer(spans: Span[], base?: string): { idx: number[]; from: AnswerFrom; test: (r: Run) => boolean } | null {
  for (const [from, test] of styleTests(base)) {
    const idx = spans.map((s, i) => (styleShare(s, test) >= 0.6 || test(s.runs[0].r) && from === 'color') ? i : -1).filter(i => i >= 0)
    if (idx.length >= 1 && idx.length <= Math.max(1, Math.floor(spans.length / 2))) return { idx, from, test }
  }
  return null
}

const NOTE_ANSWER = /^\s*[[(<【]?\s*(?:정\s*답|답)\s*[\])>】]?\s*[:：.)]?\s*(.+)$/s
function answerFromNote(text: string): string | null {
  const t = text.trim()
  const m = NOTE_ANSWER.exec(t)
  if (m) return m[1].split(/\n/)[0].trim()
  const first = t.split(/\n/)[0].trim()
  if (first.length <= 12 && (parseChoice(first).length || parseOx(first) !== null)) return first
  return null
}

const FIX: Partial<Record<AnswerFrom, EditAction>> = { color: 'ink', mark: 'unmark', underline: 'nounder', bold: 'nobold' }
const editRuns = (out: Edit[], runs: Run[], action: EditAction) => { for (const r of runs) if (r.ref && r.t.trim()) out.push({ ref: r.ref, action }) }

/** 같은 조각을 여러 번 고치지 않게 정리한다 (가리기가 있으면 가리기만) */
function tidy(edits: Edit[]): Edit[] {
  const by = new Map<string, Set<EditAction>>()
  for (const e of edits) by.set(e.ref, (by.get(e.ref) ?? new Set()).add(e.action))
  return [...by].flatMap(([ref, acts]) => acts.has('hide') ? [{ ref, action: 'hide' as const }] : [...acts].map(action => ({ ref, action })))
}

/** edits: 이 문항에서 학생용 원본을 만들 때 고칠 조각을 여기에 모은다 */
const EXPLAIN_HEAD = /^[<〈[]\s*(문제\s*)?해\s*설\s*[>〉\]]$/
const DOT_NUM = /^\s*(\d{1,2})\s*[.．](?!\d)/
/** 선지로 보지 않을 줄: 묻는 말로 끝나는 줄 */
const ASKS = /[?？]\s*(\[\s*\d+(?:\.\d+)?\s*점\s*\])?\s*$|쓰시오|구하시오|서술하시오|설명하시오|고르시오/

/**
 * 문항 안에서 1부터 차례로 이어지는 "1. 2. 3." 줄을 선지로 고른다.
 * 첫 줄(문항 번호 줄) 뒤에서 1로 시작해야 하고, 사이에 "정답:" 줄이 끼어 있어도 된다.
 */
function numberedChoices(lines: Line[]): Set<Line> {
  const out = new Set<Line>()
  for (let i = 1; i < lines.length; i++) {
    if (Number(DOT_NUM.exec(lines[i].text)?.[1]) !== 1) continue
    const run: Line[] = []
    let want = 1
    for (let j = i; j < lines.length && want <= 6; j++) {
      const t = lines[j].text.trim()
      const n = Number(DOT_NUM.exec(t)?.[1])
      if (n === want && t.length <= 120 && !ASKS.test(t)) { run.push(lines[j]); want++ }
      else if (INLINE.test(t) || !t) continue
      else break
    }
    if (run.length >= 2) { run.forEach(l => out.add(l)); break }
  }
  return out
}

function buildDraft(no: string, lines: Line[], notes: string[], slide: number, slideMode: boolean, edits: Edit[] = []): Draft {
  const d: Draft = { no, stem: '', choices: [], text: '', points: null, shown: false, passage: null, slide, image: 0, table: false, equation: false }
  const textLines: string[] = [], stem: string[] = []
  const stemLines: Line[] = []
  let spans: Span[] = []
  const answers: { raw: string; from: AnswerFrom; shown: boolean }[] = []
  const all = lines.filter(l => !l.rows)
  const circled = all.some(l => CIRCLED.test(l.plain.trimStart()[0] ?? ''))
  const mark = circled ? CIRCLED : PAREN_NUM
  // 슬라이드 본문의 목록 항목은 번호가 붙어 있어도 선지로 본다
  const listChoices = slideMode && !circled ? all.filter(l => l.role === 'body' && l.list) : []
  const useList = listChoices.length >= 2 && listChoices.length <= 10 && listChoices.every(l => l.plain.length <= 120)
  // "1. 2. 3. 4."로 쓴 선지 (기출문제 사이트 인쇄본 등)
  const numbered = !circled && !useList ? numberedChoices(all) : new Set<Line>()
  let explaining = false
  all.forEach((l, k) => {
    if (explaining) { if (l.text.trim()) d.explain = d.explain ? `${d.explain}\n${l.text.trim()}` : l.text.trim(); return }
    if (k > 0 && EXPLAIN_HEAD.test(l.text.trim())) { explaining = true; return }
    d.image += l.img
    if (l.inTable) d.table = true
    if (l.eq) d.equation = true
    for (const n of l.notes) { const a = answerFromNote(n); if (a) answers.push({ raw: a, from: 'comment', shown: false }) }
    if (l.answerCell) {
      const raw = l.answerCell.map(r => r.t).join('').trim()
      if (raw) { answers.push({ raw, from: 'cell', shown: false }); editRuns(edits, l.answerCell, 'hide') }
    }
    if (l.pointsCell) { const p = /(\d+(?:\.\d+)?)/.exec(l.pointsCell); if (p) d.points = Number(p[1]) }
    const im = k > 0 ? INLINE.exec(l.text.trim()) : null
    if (im && im[2].trim()) {
      editRuns(edits, l.runs, 'hide')
      if (/해\s*설|풀\s*이/.test(im[1])) d.explain = im[2].trim()
      else answers.push({ raw: im[2].trim().replace(/^[[(]\s*(.+?)\s*[\])]$/, '$1'), from: 'inline', shown: false })
      return
    }
    if (numbered.has(l)) {
      const m = /^\s*\d{1,2}\s*[.．]\s*/.exec(l.text)!
      let cut = m[0].length
      const runs: { t: string; r: Run }[] = []
      for (const r of l.runs) { if (cut >= r.t.length) { cut -= r.t.length; continue } runs.push({ t: r.t.slice(cut), r }); cut = 0 }
      spans.push({ text: l.text.slice(m[0].length).trim(), runs: runs.length ? runs : [{ t: '', r: { t: '' } }] })
      textLines.push(l.text)
      return
    }
    if (useList && listChoices.includes(l)) {
      spans.push({ text: l.plain.trim(), runs: l.runs.map(r => ({ t: r.t, r })) })
      textLines.push(l.text)
      return
    }
    const sp = splitChoices(l, mark)
    if (sp && sp.length) { spans.push(...sp); textLines.push(l.text); return }
    stemLines.push(l)
    if (l.text.trim()) textLines.push(l.text)
  })
  d.choices = useList || numbered.size ? spans.map(s => s.text) : spans.map(s => s.text.replace(mark, '').replace(/^[\s.)]+/, '').trim())
  d.text = textLines.join('\n').trim()
  const info = readQuestionText(d.text)
  d.points ??= info.points

  // 정답: 표시가 분명한 것부터
  const counts = new Map<string, number>()
  for (const l of all) for (const r of l.runs) counts.set(r.color ?? '', (counts.get(r.color ?? '') ?? 0) + r.t.replace(/\s/g, '').length)
  const base = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || undefined
  const styled = spans.length >= 2 ? styledAnswer(spans, base) : null
  if (styled) {
    answers.unshift({ raw: styled.idx.map(i => String.fromCodePoint(0x2460 + i)).join(','), from: styled.from, shown: true })
    // 정답 선지만 가진 모양(빨간 글씨와 밑줄을 함께 쓴 경우 등)은 모두 지운다
    const others = spans.filter((_, i) => !styled.idx.includes(i))
    for (const [from, test] of styleTests(base)) {
      if (from !== styled.from && others.some(sp => styleShare(sp, test) >= 0.6)) continue
      for (const i of styled.idx) editRuns(edits, spans[i].runs.map(x => x.r).filter(test), FIX[from]!)
    }
  }
  if (!spans.length) {
    // 글로 답하는 문항: 빨간 글씨를 정답으로 본다 (번호 부분 제외)
    const red = stemLines.flatMap(l => l.runs.filter(r => reddish(r.color) && r.t.trim()).map(r => r.t.trim()))
    if (red.length) answers.push({ raw: red.join(', '), from: 'color', shown: true })
  }
  for (const n of notes) {
    const m = /^\s*(?:해\s*설|풀\s*이)\s*[:：]?\s*(.+)$/s.exec(n)
    if (m && !NOTE_ANSWER.test(n)) { d.explain ??= m[1].trim(); continue }
    const a = answerFromNote(n) ?? (slideMode && n.trim().length <= 40 && !/\n/.test(n.trim()) ? n.trim() : null)
    if (a) answers.push({ raw: a, from: 'notes', shown: false })
    const ex = /(?:해\s*설|풀\s*이)\s*[:：]\s*(.+)$/s.exec(n)
    if (ex) d.explain ??= ex[1].trim()
  }
  // 문제 글: 정답으로 쓴 빨간 글씨는 빈칸으로 바꾼다 (글로만 보여 줄 때 정답이 드러나지 않게)
  const maskRed = !spans.length && answers.some(a => a.from === 'color')
  const masked: string[] = []
  for (const l of stemLines) {
    if (maskRed) editRuns(edits, l.runs.filter(r => reddish(r.color)), 'hide')
    const t = maskRed ? l.runs.map(r => reddish(r.color) && r.t.trim() ? ' '.repeat(Math.max(4, r.t.length * 2)) : r.t).join('') : l.plain
    const full = l.label && l.text !== l.plain ? `${l.label} ${t.trimStart()}` : t
    if (full.trim()) { masked.push(full.trimEnd()); stem.push(l === all[0] ? full.replace(NUM_START, '').replace(WRITTEN, '').trim() : full.trim()) }
  }
  d.stem = stem.join('\n').trim()
  // 빈칸 수를 셀 수 있게, 가린 정답을 뺀 글을 문항 글로 쓴다 (글로 답하는 문항이라 선지 줄은 없다)
  if (maskRed) d.text = masked.join('\n').trim()
  const order: AnswerFrom[] = ['inline', 'cell', 'notes', 'color', 'mark', 'underline', 'bold', 'comment']
  answers.sort((a, b) => order.indexOf(a.from) - order.indexOf(b.from))
  if (answers.length) {
    let a = answers[0]
    // 선지 번호를 다른 곳에서도 찾았으면 그것과 맞는 쪽을 쓴다
    if (styled && a.from !== styled.from && parseChoice(a.raw).length === 0 && spans.length >= 2) a = answers.find(x => x.from === styled.from)!
    d.answer = a.raw
    d.from = a.from
    d.shown = answers.some(x => x.shown)
  }
  return d
}

// ---------- 전체 ----------
/** "정답 : [" 와 "2]" 사이에 다른 줄(표로 된 4번 선지 등)이 끼어 갈라진 정답을 한 줄로 */
function joinSplitAnswers(lines: Line[]): Line[] {
  const out = [...lines]
  for (let i = 0; i < out.length; i++) {
    if (!/^정\s*답\s*[:：]\s*[[(]?\s*$/.test(out[i].text.trim())) continue
    for (let j = i + 1; j < Math.min(out.length, i + 4); j++) {
      const v = /^\s*([1-9]|[①-⑩])\s*[\])]?\s*$/.exec(out[j].text)
      if (!v) continue
      const t = `정답 : ${v[1]}`
      out[i] = { ...out[i], text: t, plain: t, runs: [...out[i].runs, ...out[j].runs] }
      out.splice(j, 1)
      break
    }
  }
  return out
}

/** 바로 뒤에 "1. 2. …" 선지가 이어지는 번호 줄(heads)과, 그 선지 줄의 자리(choices) */
function questionsWithChoices(lines: Line[], cands: Cand[], from: number, to: number): { heads: Cand[]; choices: Set<number> } {
  const out: Cand[] = []
  const used = new Set<number>()
  for (const c of cands) {
    if (c.style !== 'dot' || c.i < from || c.i >= to || used.has(c.i)) continue
    let k = c.i + 1
    while (k < to && k < c.i + 6 && Number(DOT_NUM.exec(lines[k].text)?.[1]) !== 1) k++
    if (k >= to || Number(DOT_NUM.exec(lines[k].text)?.[1]) !== 1) continue
    const run = numberedChoices(lines.slice(c.i, Math.min(to, k + 12)))
    if (run.size < 2) continue
    out.push(c)
    for (let j = c.i + 1; j < Math.min(to, k + 12); j++) if (run.has(lines[j])) used.add(j)
  }
  return { heads: out.filter(c => !used.has(c.i)), choices: used }
}

export function detect(doc: StructDoc): Detected {
  const parsed = blocksToLines(doc.blocks)
  const { notes } = parsed
  if (doc.format === 'pptx') return detectSlides(parsed.lines, notes)
  const lines = joinSplitAnswers(parsed.lines.filter(l => l.rows || !isNoise(l.text)))

  // 정답 모음이 시작되는 곳
  let answerAt = lines.length
  const firstStart = lines.findIndex(l => NUM_START.test(l.text))
  for (let i = Math.max(0, firstStart + 1); i < lines.length; i++) if (ANSWERS.test(lines[i].text.trim())) { answerAt = i; break }

  // 번호 줄기: 서답형 머리말이 나오면 따로 센다
  const cuts = [0]
  lines.forEach((l, i) => { if (i < answerAt && SECTION.test(l.text.trim())) cuts.push(i) })
  cuts.push(answerAt)
  const starts = new Map<number, string>()
  let lastN = 0
  for (let s = 0; s + 1 < cuts.length; s++) {
    const cands: Cand[] = []
    for (let i = cuts[s]; i < cuts[s + 1]; i++) {
      const t = lines[i].text
      if (lines[i].rows || CIRCLED.test(t.trimStart()[0] ?? '')) continue
      for (const [style, re] of STARTS) { const m = re.exec(t); if (m) { const n = Number(m[1]); if (n >= 1 && n <= 200) cands.push({ i, n, style }) } }
    }
    // "1. 2. 3."으로 쓴 선지 줄은 문항 번호 후보에서 뺀다
    const boxed = questionsWithChoices(lines, cands, cuts[s], cuts[s + 1])
    let chain = bestChain(cands.filter(c => !boxed.choices.has(c.i)))
    // 번호가 차례대로가 아니어도(틀린 문제를 먼저 모은 기출 인쇄본 등) 문항마다 선지가 따르면 그 번호들이 문항이다
    const heads = boxed.heads
    if (heads.length >= 3 && heads.length >= chain.length * 1.3 && new Set(heads.map(c => c.n)).size === heads.length) chain = heads
    if (chain.length < (s === 0 ? 1 : 2) && !(chain.length && chain[0].n === lastN + 1)) continue
    const head = SECTION.exec(lines[cuts[s]].text.trim())
    const restart = chain.length && chain[0].n <= lastN && head && !/선택형|객관식/.test(head[1])
    for (const c of chain) starts.set(c.i, restart ? `${head![1]} ${c.n}` : String(c.n))
    if (chain.length && !restart) lastN = chain[chain.length - 1].n
  }
  lines.forEach((l, i) => {
    if (i >= answerAt || starts.has(i)) return
    const w = WRITTEN.exec(l.text.trim())
    if (w) starts.set(i, `${w[1].replace(/\s/g, '')} ${Number(w[2])}`)
  })

  const questions: Draft[] = [], passages: DraftPassage[] = []
  const edits: Edit[] = []
  let cur: { no: string; from: number; lines: Line[] } | null = null
  let pass: { label: string; from: number; to: number; lines: Line[]; slide: number } | null = null
  const close = () => {
    if (cur) {
      const d = buildDraft(cur.no, cur.lines, [], cur.lines[0]?.slide ?? 0, false, edits)
      const n = Number(cur.no)
      const pi = passages.findIndex(p => n >= p.from && n <= p.to)
      if (pi >= 0) d.passage = pi
      questions.push(d)
    }
    cur = null
  }
  const closePass = () => {
    if (pass) passages.push({ label: pass.label, from: pass.from, to: pass.to, text: linesText(pass.lines), slide: pass.slide })
    pass = null
  }
  for (let i = 0; i < answerAt; i++) {
    const l = lines[i]
    const t = l.text.trim()
    const no = starts.get(i)
    if (no) { closePass(); close(); cur = { no, from: i, lines: [l] }; continue }
    const pm = PASSAGE.exec(t) ?? PASSAGE_TAIL.exec(t)
    if (pm && Number(pm[2]) > Number(pm[1])) {
      close(); closePass()
      pass = { label: `[${pm[1]}~${pm[2]}]`, from: Number(pm[1]), to: Number(pm[2]), lines: [l], slide: l.slide }
      continue
    }
    if (SECTION.test(t) || ENDING.test(t)) { close(); closePass(); continue }
    if (pass) pass.lines.push(l)
    else if (cur) cur.lines.push(l)
  }
  close(); closePass()
  // 공통 지문은 그 뒤에 오는 문항에 붙인다
  questions.forEach(q => {
    if (q.passage !== null) return
    const n = Number(q.no)
    const pi = passages.findIndex(p => n >= p.from && n <= p.to)
    if (pi >= 0) q.passage = pi
  })

  // 정답 모음 (학생용 원본에서는 통째로 가린다)
  let key: KeyMap = new Map()
  if (answerAt < lines.length) {
    for (const l of lines.slice(answerAt)) editRuns(edits, l.runs, 'hide')
    const rest = lines.slice(answerAt + 1)
    for (const l of rest) if (l.rows) { const k = parseKeyTable(l.rows); for (const [a, b] of k) key.set(a, b) }
    if (!key.size) key = parseKeyLines(rest.filter(l => !l.rows).map(l => l.text))
  }
  return { questions, passages, key, mode: 'lines', edits: tidy(edits) }
}

/** 파워포인트: 슬라이드 한 장이 문항 하나 */
function detectSlides(lines: Line[], notes: Map<number, string[]>): Detected {
  const bySlide = new Map<number, Line[]>()
  for (const l of lines) bySlide.set(l.slide, [...(bySlide.get(l.slide) ?? []), l])
  const slides = [...new Set([...bySlide.keys(), ...notes.keys()])].sort((a, b) => a - b)
  const questions: Draft[] = []
  const edits: Edit[] = []
  let next = 1
  for (const s of slides) {
    const ls = bySlide.get(s) ?? []
    const ns = notes.get(s) ?? []
    const first = ls.find(l => !l.rows && l.text.trim())
    const m = first ? NUM_START.exec(first.text) ?? STARTS.find(([, re]) => re.test(first.text))?.[1].exec(first.text) : null
    const no = m ? String(Number(m[1])) : String(next)
    const mine: Edit[] = []
    const d = buildDraft(no, ls, ns, s, true, mine)
    const looks = !!m || d.choices.length >= 2 || !!d.answer || /[?？]|시오|하세요|무엇|고르|쓰라|구하/.test(d.text)
    if (!looks || !d.text) continue
    questions.push(d)
    edits.push(...mine)
    next = Number(no) + 1
  }
  return { questions, passages: [], key: new Map(), mode: 'slides', edits: tidy(edits) }
}
