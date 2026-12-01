// 종이 모양이 없는 원고(엑셀 문제은행, 붙여넣은 글, 오피스 없이 읽은 워드)를 문항으로 만든다.
import type { Passage, Question } from '../../shared/types.ts'
import { applyKey, parseKeyLines, matchKey, type KeyMap } from './answerkey.ts'
import { readQuestionText } from './segment.ts'

export const uid = () => crypto.getRandomValues(new Uint32Array(2)).reduce((s, n) => s + n.toString(36), '')
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const lines = (s: string) => esc(s.trim()).replace(/\n/g, '<br>')

// ---------- 엑셀 문제은행 ----------
const HEAD = {
  no: /^(번호|문항|문항\s*번호|no\.?|순번)$/i,
  q: /^(문제|문항\s*내용|질문|발문|문제\s*내용|내용|question)$/i,
  ans: /^(정답|답|답안|answer)$/i,
  pts: /^(배점|점수|points?)$/i,
  type: /^(유형|문항\s*유형|type)$/i,
  ex: /^(해설|풀이|설명)$/,
  area: /(영역|단원|성취\s*기준)/,
  level: /난이도/,
  choice: /^(?:보기|선지|선택지|답지|choice)?\s*[①②③④⑤⑥]?\s*([1-6①②③④⑤⑥])?\s*번?$/i,
}

export function looksLikeBank(rows: string[][]): number {
  for (let r = 0; r < Math.min(rows.length, 12); r++) {
    const h = rows[r].map(c => c.trim())
    if (h.some(c => HEAD.q.test(c)) && (h.some(c => HEAD.ans.test(c)) || h.filter(c => /^(보기|선지|선택지)|^[①②③④⑤]$/.test(c)).length >= 2)) return r
  }
  return -1
}

export function bankToQuestions(rows: string[][]): Question[] {
  const hr = looksLikeBank(rows)
  if (hr < 0) return []
  const h = rows[hr].map(c => c.trim())
  const col = (re: RegExp) => h.findIndex(c => re.test(c))
  const qc = col(HEAD.q), ac = col(HEAD.ans), pc = col(HEAD.pts), nc = col(HEAD.no), tc = col(HEAD.type), xc = col(HEAD.ex), arc = col(HEAD.area), lc = col(HEAD.level)
  const taken = new Set([qc, ac, pc, nc, tc, xc, arc, lc])
  const cc = h.map((c, j) => !taken.has(j) && c && HEAD.choice.test(c) ? j : -1).filter(j => j >= 0)
  const out: Question[] = []
  for (let r = hr + 1; r < rows.length; r++) {
    const row = rows[r]
    const text = (row[qc] ?? '').trim()
    if (!text) continue
    const choices = cc.map(j => (row[j] ?? '').trim())
    while (choices.length && !choices[choices.length - 1]) choices.pop()
    const kind = (row[tc] ?? '').trim()
    const info = readQuestionText(text)
    let type = choices.length >= 2 ? 'choice' as const : info.type
    if (/서술|논술/.test(kind)) type = 'essay'
    else if (/단답|주관|서답/.test(kind)) type = 'short'
    else if (/ox/i.test(kind)) type = 'ox'
    const inlineChoices = type === 'choice' && choices.length < 2
    let q: Question = {
      id: uid(), no: nc >= 0 && row[nc]?.trim() ? row[nc].trim().replace(/[.번]$/, '') : String(out.length + 1),
      type, points: pc >= 0 ? Number((row[pc] ?? '').replace(/[^\d.]/g, '')) || 0 : info.points ?? 0,
      choices: type === 'choice' ? (inlineChoices ? info.choices || 5 : choices.length) : type === 'ox' ? 2 : 0,
      answer: {}, regions: [], text: [text, ...choices].join('\n'), html: lines(text), choiceHtml: !inlineChoices && choices.length >= 2 ? choices.map(lines) : undefined,
      explain: xc >= 0 ? (row[xc] ?? '').trim() || undefined : undefined, area: arc >= 0 ? row[arc]?.trim() || undefined : undefined, level: lc >= 0 ? row[lc]?.trim() || undefined : undefined, flags: [],
    }
    const raw = (row[ac] ?? '').trim()
    if (raw) {
      // 정답 칸에 선지 글을 그대로 쓴 경우
      const same = choices.findIndex(c => c && c === raw)
      q = applyKey(q, { raw: same >= 0 && !/^[1-5]$/.test(raw) ? String(same + 1) : raw })
    }
    out.push(q)
  }
  fillPoints(out)
  return out
}

// ---------- 글 원고 ----------
interface Block { text: string; html: string }
const START = /^(?:(\d{1,3})\s*[.．)](?!\d)|(\d{1,3})\s*번[.\s]|(?:문제|문항|문)\s*(\d{1,3})[.):\s]|[[<【]?\s*(서답형|서술형|논술형|단답형|주관식)\s*(\d{1,2})\s*번?[\]>】]?\s*[.:)]?)/
const PASS = /^[[【〔<(]\s*(\d{1,3})\s*[~∼～\-–]\s*(\d{1,3})\s*[\]】〕>)]/
const ANS = /^[[<【※\s]*(정답|정답표|정답\s*(및|과)\s*해설|모범\s*답안)[\]>】\s]*$/
const INL = /^[[<【]?\s*(정답|모범\s*답안|해설|풀이)\s*[\]>】]?\s*[:：]\s*(.+)$/

export function blocksFromText(text: string): Block[] {
  return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => ({ text: l, html: `<p>${esc(l)}</p>` }))
}

const ALLOWED = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'SUB', 'SUP', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'IMG', 'UL', 'OL', 'LI', 'SPAN', 'DIV', 'H1', 'H2', 'H3', 'H4'])
function clean(node: Element): string {
  const walk = (el: Element) => {
    for (const c of [...el.children]) {
      walk(c)
      if (!ALLOWED.has(c.tagName)) { c.replaceWith(...c.childNodes); continue }
      for (const a of [...c.attributes]) {
        const ok = (c.tagName === 'IMG' && a.name === 'src' && /^data:image\/(png|jpeg|gif|webp);/.test(a.value)) || a.name === 'colspan' || a.name === 'rowspan'
        if (!ok) c.removeAttribute(a.name)
      }
    }
  }
  walk(node)
  return node.innerHTML
}
export function blocksFromHtml(html: string): Block[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script,style,iframe,object,embed,link').forEach(e => e.remove())
  return [...doc.body.children].flatMap(el => {
    const wrap = doc.createElement('div')
    wrap.append(el.cloneNode(true))
    const h = clean(wrap)
    const text = (wrap.textContent ?? '').trim()
    return text || /<img/.test(h) ? [{ text, html: h }] : []
  })
}

export function blocksToQuestions(blocks: Block[]): { questions: Question[]; passages: Passage[]; key: KeyMap } {
  const questions: Question[] = [], passages: Passage[] = []
  const ranges: { a: number; b: number; id: string }[] = []
  let cur: { html: string[]; text: string[] } | null = null
  let q: Question | null = null, p: Passage | null = null
  let keyLines: string[] | null = null
  let expect = 1
  const close = () => {
    if (q && cur) { Object.assign(q, { html: cur.html.join(''), text: cur.text.join('\n') }); const i = readQuestionText(q.text); Object.assign(q, { type: i.type, choices: i.choices, points: i.points ?? 0, flags: i.flags }) }
    if (p && cur) Object.assign(p, { html: cur.html.join(''), text: cur.text.join('\n') })
    q = null; p = null; cur = null
  }
  const inline = new Map<Question, { raw: string; explain?: string }>()
  for (const b of blocks) {
    if (keyLines) { keyLines.push(b.text); continue }
    if (ANS.test(b.text) && questions.length) { close(); keyLines = []; continue }
    const pm = PASS.exec(b.text)
    if (pm && Number(pm[2]) > Number(pm[1])) {
      close()
      p = { id: uid(), label: `[${pm[1]}~${pm[2]}]`, regions: [], text: '', html: '' }
      passages.push(p)
      ranges.push({ a: Number(pm[1]), b: Number(pm[2]), id: p.id })
      cur = { html: [b.html], text: [b.text] }
      continue
    }
    const m = START.exec(b.text)
    const n = m ? Number(m[1] ?? m[2] ?? m[3] ?? m[5]) : 0
    if (m && (m[4] || n === expect || n === expect + 1)) {
      close()
      const no = m[4] ? `${m[4]} ${n}` : String(n)
      if (!m[4]) expect = n + 1
      q = { id: uid(), no, type: 'short', points: 0, choices: 0, answer: {}, regions: [], text: '', passageId: m[4] ? undefined : ranges.find(r => n >= r.a && n <= r.b)?.id }
      questions.push(q)
      cur = { html: [b.html], text: [b.text] }
      continue
    }
    const im = INL.exec(b.text)
    if (im && q) {
      const v = inline.get(q) ?? { raw: '' }
      if (/해설|풀이/.test(im[1])) v.explain = im[2]
      else v.raw = im[2]
      inline.set(q, v)
      continue
    }
    if (cur) { cur.html.push(b.html); cur.text.push(b.text) }
  }
  close()
  const key = keyLines ? parseKeyLines(keyLines) : new Map()
  const done = questions.map((x, i) => {
    const v = inline.get(x) ?? matchKey(key, x, i, questions.length)
    return v ? applyKey(x, v) : x
  })
  fillPoints(done)
  return { questions: done, passages, key }
}

/** 배점이 하나도 없으면 100점을 나눠 채우고, 일부만 없으면 확인 표시를 남긴다 */
export function fillPoints(questions: Question[]) {
  const missing = questions.filter(q => !q.points)
  if (!missing.length) return
  if (missing.length === questions.length) {
    const base = Math.floor(100 / questions.length)
    let rest = 100 - base * questions.length
    // 남는 점수는 글로 쓰는 뒤쪽 문항부터 1점씩
    const order = [...questions].sort((a, b) => Number(b.type === 'essay') - Number(a.type === 'essay'))
    for (const q of order) { q.points = base + (rest-- > 0 ? 1 : 0) }
  } else {
    const known = questions.filter(q => q.points).map(q => q.points).sort((a, b) => a - b)
    const mid = known[Math.floor(known.length / 2)]
    for (const q of missing) { q.points = mid; q.flags = [...(q.flags ?? []), '배점을 찾지 못했습니다'] }
  }
}
