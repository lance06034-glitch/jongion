// 정답표·이원목적분류표·정답 파일에서 문항별 정답을 읽는다.
import type { Question } from '../../shared/types.ts'

export interface KeyValue { raw: string; points?: number; area?: string; level?: string; explain?: string }
/** 열쇠: "1", "서답형 1" 같은 문항 번호 */
export type KeyMap = Map<string, KeyValue>

const CIRC = '①②③④⑤⑥⑦⑧⑨⑩'
const WRITTEN = /^(서\s*[·ㆍ‧]?\s*논술형|서답형|서술형|논술형|단답형|주관식)\s*(?:문항|문제)?\s*[-_]?\s*(\d{1,2})\s*번?\s*[.):：\]]?\s*(.*)$/
const VALUE = `[${CIRC}](?:\\s*[,/·、]?\\s*[${CIRC}])*|[1-5](?![\\d.])(?:\\s*,\\s*[1-5](?![\\d.]))*|[OX○×✕](?![A-Za-z])`

export function parseChoice(raw: string): number[] {
  const s = raw.normalize('NFC').trim()
  const circ = [...s].map(ch => CIRC.indexOf(ch) + 1).filter(n => n > 0)
  if (circ.length) return [...new Set(circ)].sort((a, b) => a - b)
  if (/^[1-9]\s*번?(\s*[,/·、]\s*[1-9]\s*번?)*$/.test(s)) return [...new Set([...s.matchAll(/\d/g)].map(m => Number(m[0])))].sort((a, b) => a - b)
  return []
}
export function parseOx(raw: string): number | null {
  const s = raw.trim()
  if (/^(O|o|○|◯|맞음|참|T|true)$/i.test(s)) return 1
  if (/^(X|x|×|✕|╳|틀림|거짓|F|false)$/i.test(s)) return 2
  return null
}

export function normalizeNo(s: string): string | null {
  const t = s.normalize('NFKC').trim().replace(/^[[(<]|[\])>]$/g, '').trim()
  const m = /^(?:문항|문제|문|No\.?)?\s*(\d{1,3})\s*(?:번|\.|\))?$/i.exec(t)
  if (m) return String(Number(m[1]))
  const w = /^(서[·ㆍ‧]?논술형|서답형|서술형|논술형|단답형|주관식|서답|서술|논술|단답)\s*(?:문항|문제)?\s*[-_]?\s*(\d{1,2})\s*(?:번|\.|\))?$/.exec(t)
  if (w) return `${w[1].endsWith('형') || w[1] === '주관식' ? w[1] : w[1] + '형'} ${Number(w[2])}`
  return null
}

/** 글줄로 된 정답 (PDF·한글 본문, 붙여넣은 글) */
export function parseKeyLines(lines: string[]): KeyMap {
  const out: KeyMap = new Map()
  let last: string | null = null
  const put = (no: string, raw: string) => { out.set(no, { ...(out.get(no) ?? {}), raw: raw.trim() }); last = no }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/ /g, ' ').trim()
    if (!line) continue
    // "문항 1 2 3 4 5" 다음 줄 "정답 ③ ① ..."
    const head = /^(?:문항|번호|문항\s*번호|문제)\s*[:：|]?\s+(.+)$/.exec(line)
    const nextLine = lines[i + 1]?.trim() ?? ''
    const body = /^(?:정답|답)\s*[:：|]?\s+(.+)$/.exec(nextLine)
    if (head && body) {
      const nos = head[1].split(/[\s|]+/).map(normalizeNo), vals = body[1].split(/[\s|]+/)
      if (nos.length === vals.length && nos.every(Boolean)) { nos.forEach((n, k) => put(n!, vals[k])); i++; last = null; continue }
    }
    const w = WRITTEN.exec(line)
    if (w) { put(`${w[1].replace(/\s/g, '')} ${Number(w[2])}`, w[3]); continue }
    // 한 줄에 여러 문항: "1. ③  2. ①  3 ⑤"
    const multi = [...line.matchAll(new RegExp(`(?:^|[\\s,|/])(\\d{1,3})\\s*(?:번|[.)\\]:：])?\\s*[-:：]?\\s*(${VALUE})(?=$|[\\s,|/(])`, 'g'))]
    const covered = multi.reduce((n, m) => n + m[0].trim().length, 0)
    if (multi.length && covered >= line.replace(/\s+/g, ' ').length * 0.5) {
      for (const m of multi) put(String(Number(m[1])), m[2])
      if (multi.length > 1) last = null
      continue
    }
    const single = /^(?:문항|문제|문)?\s*(\d{1,3})\s*(?:번|[.)\]:：])\s*[:：]?\s*(.+)$/.exec(line)
    if (single && (last === null || !/^\d+$/.test(last) || Number(single[1]) > Number(last) || !line.match(/^\d+\)/))) {
      put(String(Number(single[1])), single[2].replace(/^(정답|답)\s*[:：]\s*/, ''))
      continue
    }
    const ex = /^[[【(〔<〈]?\s*(?:해\s*설|풀\s*이)\s*[\]】)〕>〉]?\s*[:：]?\s*(.*)$/.exec(line)
    if (last && ex) { out.get(last)!.explain = ex[1]; continue }
    if (last) {
      const v = out.get(last)!
      if (v.explain !== undefined) v.explain += '\n' + line
      else v.raw += '\n' + line
    }
  }
  // 번호만 있고 값이 없는 것은 버린다
  for (const [k, v] of out) if (!v.raw.trim()) out.delete(k)
  if (out.size === 0) {
    // "③①②④⑤" 처럼 답만 죽 이어진 경우
    const only = lines.join(' ').replace(/[\s,]/g, '')
    if (only.length >= 3 && [...only].every(ch => CIRC.includes(ch))) [...only].forEach((ch, k) => out.set(String(k + 1), { raw: ch }))
  }
  return out
}

const isNoHead = (s: string) => /^(문항|번호|문항\s*번호|문제\s*번호|문번|no\.?|순번)$/i.test(s.trim())
const isAnsHead = (s: string) => /^(정답|답|답안|모범\s*답안|정답\s*번호|정답\(.*\))$/.test(s.trim())

/** 표로 된 정답 (엑셀 정답표, 이원목적분류표) */
export function parseKeyTable(rows: string[][]): KeyMap {
  const out: KeyMap = new Map()
  const grid = rows.map(r => r.map(c => (c ?? '').toString().replace(/\s+/g, ' ').trim()))
  // 가로로 놓인 표: 첫 칸이 "문항", 그 아래 줄 첫 칸이 "정답"
  for (let r = 0; r < grid.length - 1; r++) {
    const c0 = grid[r].findIndex(isNoHead)
    if (c0 < 0) continue
    const nums = grid[r].slice(c0 + 1).map(normalizeNo)
    if (nums.filter(Boolean).length < 2) continue
    for (let k = r + 1; k < Math.min(grid.length, r + 6); k++) {
      const label = grid[k][c0] ?? ''
      if (!isAnsHead(label) && !/배점|점수|난이도|영역|성취/.test(label)) continue
      nums.forEach((no, j) => {
        const v = grid[k][c0 + 1 + j] ?? ''
        if (!no || !v) return
        const cur = out.get(no) ?? { raw: '' }
        if (isAnsHead(label)) cur.raw = v
        else if (/배점|점수/.test(label)) cur.points = Number(v.replace(/[^\d.]/g, '')) || undefined
        else if (/난이도/.test(label)) cur.level = v
        else cur.area = v
        out.set(no, cur)
      })
    }
  }
  if ([...out.values()].some(v => v.raw)) return out
  out.clear()

  // 세로로 놓인 표: 머리줄에 문항·정답 칸 (옆으로 되풀이될 수 있다)
  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    const head = grid[r].map((c, j) => c || (r + 1 < grid.length ? grid[r + 1][j] ?? '' : ''))
    const noCols = head.map((c, j) => isNoHead(c) ? j : -1).filter(j => j >= 0)
    const ansAny = head.some(isAnsHead)
    if (!noCols.length || !ansAny) continue
    noCols.forEach((nc, gi) => {
      const end = noCols[gi + 1] ?? head.length
      const find = (t: (s: string) => boolean) => { for (let j = nc + 1; j < end; j++) if (t(head[j])) return j; return -1 }
      const ac = find(isAnsHead), pc = find(s => /배점|점수/.test(s)), lc = find(s => /난이도/.test(s)), xc = find(s => /내용\s*영역|영역|단원|성취\s*기준|평가\s*요소/.test(s)), ec = find(s => /해설|풀이/.test(s))
      let miss = 0
      for (let k = r + 1; k < grid.length && miss < 6; k++) {
        const no = normalizeNo(grid[k][nc] ?? '')
        if (!no) { miss++; continue }
        const v: KeyValue = { raw: ac >= 0 ? (rows[k][ac] ?? '').toString().trim() : '' }
        if (pc >= 0) v.points = Number((grid[k][pc] ?? '').replace(/[^\d.]/g, '')) || undefined
        // 난이도가 상·중·하 세 칸으로 나뉜 이원목적분류표
        if (lc >= 0) {
          v.level = grid[k][lc]
          if (!/[상중하]|쉬움|보통|어려움/.test(v.level)) {
            const sub = grid[r + 1] ?? []
            for (let j = lc; j < lc + 3; j++) if (/^[○O●◯v✓√]$/i.test(grid[k][j] ?? '') && /[상중하]|쉬움|보통|어려움/.test(sub[j] ?? '')) v.level = sub[j]
          }
        }
        if (xc >= 0) v.area = grid[k][xc]
        if (ec >= 0) v.explain = grid[k][ec]
        if (v.raw || v.points) out.set(no, v)
      }
    })
    if (out.size) return out
  }
  return out
}

/** 찾아낸 정답을 문항에 넣는다. 유형이 안 맞으면 정답에 맞춰 바꾼다 */
export function applyKey(q: Question, v: KeyValue): Question {
  const next: Question = { ...q, answer: { ...q.answer } }
  if (v.points) next.points = v.points
  if (v.area) next.area = v.area
  if (v.level) next.level = v.level
  if (v.explain) next.explain = v.explain
  const raw = v.raw.replace(/^[:：\s]+/, '').trim()
  if (!raw) return next
  if (/^(모두\s*정답|전원\s*정답|정답\s*없음)$/.test(raw)) { next.answer.rule = 'bonus'; return next }
  const ch = parseChoice(raw), ox = parseOx(raw)
  if (ox !== null && (q.type === 'ox' || q.type !== 'choice')) { next.type = 'ox'; next.choices = 2; next.answer = { correct: [ox], rule: 'all' }; return next }
  if (ch.length && (q.type === 'choice' || /[①-⑩]/.test(raw))) {
    next.type = 'choice'
    next.choices = Math.max(q.choices || 0, ...ch, q.type === 'choice' ? 0 : 5)
    next.answer = { correct: ch, rule: /또는|or/.test(raw) ? 'any' : 'all' }
    return next
  }
  if (q.type === 'choice' && q.choices >= 2 && /[①-⑩]/.test(q.text)) return next // 선지가 있는 문항에 글 답이 오면 무시
  if (q.type === 'essay') { next.answer = { ...q.answer, model: raw }; return next }
  const blanks = fitBlanks(raw, (q.text.match(/\(\s*\)/g) ?? []).length)
  // 긴 글로 된 답은 똑같이 맞추어 쓸 수 없으니 서술형으로 본다
  if (blanks.some(b => b.some(s => s.replace(/\s/g, '').length > 24))) {
    next.type = 'essay'
    next.choices = 0
    next.answer = { model: raw }
    return next
  }
  next.type = 'short'
  next.choices = 0
  next.answer = { ...q.answer, correct: undefined, blanks }
  return next
}

/** 줄바꿈과 쉼표로 빈칸을, | 나 "또는"으로 같은 답을 나눈다 */
export function splitBlanks(raw: string): string[][] {
  const lines = raw.split(/\n+/).map(s => s.trim().replace(/^\(?\d\)\s*(?=\S)/, '')).filter(Boolean)
  const parts = lines.flatMap(l => {
    const c = l.split(/\s*,\s+|\s*、\s*/).map(s => s.trim()).filter(Boolean)
    return c.length > 1 && c.every(s => s.length <= 18) ? c : [l]
  })
  return parts.map(p => p.split(/\s*\|\s*|\s+또는\s+/).map(s => s.trim()).filter(Boolean)).filter(b => b.length)
}

/** 문제의 ( ) 개수와 맞아떨어지는 쪽으로 정답을 나눈다 */
function fitBlanks(raw: string, gaps: number): string[][] {
  const base = splitBlanks(raw)
  if (gaps < 2 || base.length === gaps) return base
  for (const re of [/\s*[\n,、]\s*/, /[\s,、]+/]) {
    const parts = raw.split(re).map(s => s.trim().replace(/^\(?\d\)\s*(?=\S)/, '')).filter(Boolean)
    if (parts.length === gaps) return parts.map(p => p.split(/\s*\|\s*/).filter(Boolean))
  }
  return base
}

export function matchKey(key: KeyMap, q: { no: string }, index: number, total: number): KeyValue | undefined {
  const exact = key.get(q.no)
  if (exact) return exact
  const norm = (s: string) => s.replace(/\s/g, '').replace(/서[·ㆍ‧]논술형/, '서논술형')
  for (const [k, v] of key) if (norm(k) === norm(q.no)) return v
  // "서답형 1"과 "서술형 1"처럼 이름만 다른 경우, 글 문항끼리 번호로 맞춘다
  const w = /^\D+\s*(\d+)$/.exec(q.no)
  if (w) for (const [k, v] of key) { const m = /^\D+\s*(\d+)$/.exec(k); if (m && m[1] === w[1]) return v }
  // 정답표가 전체를 이어서 번호 매긴 경우 (25문항 중 21번 = 서답형 1)
  if (w && key.size >= total) return key.get(String(index + 1))
  return undefined
}
