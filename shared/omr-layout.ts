// 답안지(OMR) 한 장의 모든 좌표를 mm로 계산한다. 인쇄와 스캔 판독이 같은 값을 쓴다.
import type { Question } from './types.ts'

export const SHEET = { w: 210, h: 297 }
/** 네 모서리 기준점(검은 사각형)의 중심과 한 변 길이 */
export const MARKER = { size: 7, x0: 14, x1: 196, y0: 14, y1: 283 }
export const BUBBLE = { w: 4.2, h: 5.6 }
export const QR_BOX = { x: 161, y: 22, size: 27 }

export interface OmrBubble { x: number; y: number; v: number }
export interface OmrChoiceRow { qid: string; no: string; x: number; y: number; bubbles: OmrBubble[]; ox: boolean }
export interface OmrWriteBox { qid: string; no: string; x: number; y: number; w: number; h: number; points: number }
export interface OmrDigitCol { digit: number; bubbles: OmrBubble[] }
export interface OmrPage {
  page: number
  digits: OmrDigitCol[]
  blocks: { x: number; y: number; w: number; h: number }[]
  rows: OmrChoiceRow[]
  boxes: OmrWriteBox[]
}
export interface OmrLayout { v: string; pages: OmrPage[] }

export const OMR_ROW = 7.2
const STEP = 7.1

function hash(s: string): string {
  let h = 2166136261
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return (h >>> 0).toString(36).slice(0, 6)
}

type LayoutQuestion = Pick<Question, 'id' | 'no' | 'type' | 'choices' | 'points'>

export function omrLayout(questions: LayoutQuestion[]): OmrLayout {
  const choice = questions.filter(q => q.type === 'choice' || q.type === 'ox')
  const write = questions.filter(q => q.type === 'short' || q.type === 'essay')
  const left = 20, right = 190, top = 94, bottom = 274
  const blankPage = (page: number): OmrPage => ({ page, digits: [], blocks: [], rows: [], boxes: [] })
  const pages: OmrPage[] = [blankPage(1)]
  const first = pages[0]

  // 번호 칸: 두 자리 (이름이 인쇄된 답안지에서도 예비로 둔다)
  for (let d = 0; d < 2; d++) {
    first.digits.push({ digit: d, bubbles: Array.from({ length: 10 }, (_, v) => ({ x: 44 + v * STEP, y: 67 + d * 8, v })) })
  }

  let y = top
  if (choice.length) {
    const maxChoices = Math.max(2, ...choice.map(q => q.type === 'ox' ? 2 : q.choices))
    // 문항이 많으면 촘촘하게, 한 쪽에 다 안 들어가면 다음 쪽으로 넘긴다
    const roomy = { label: 10, step: STEP, gap: 5, x: left }, tight = { label: 8, step: 6.5, gap: 2, x: 18 }
    const colsOf = (d: typeof roomy) => Math.max(1, Math.min(4, Math.floor((208 - d.x * 2 + d.gap + 2) / (d.label + maxChoices * d.step + 1 + d.gap))))
    const rowsOf = (t: number) => Math.floor((bottom - t) / OMR_ROW)
    const d = choice.length <= colsOf(roomy) * rowsOf(top) ? roomy : tight
    const blockW = d.label + maxChoices * d.step + 1
    const perRow = colsOf(d)
    let rest = choice
    let cur = first
    while (rest.length) {
      const t = cur.page === 1 ? top : 58
      const cap = perRow * rowsOf(t)
      const list = rest.slice(0, cap)
      rest = rest.slice(cap)
      const cols = Math.max(1, Math.min(perRow, Math.ceil(list.length / 10)))
      const rowsPer = Math.min(rowsOf(t), Math.ceil(list.length / cols))
      list.forEach((q, i) => {
        const col = Math.floor(i / rowsPer), row = i % rowsPer
        const x = d.x + col * (blockW + d.gap), yy = t + row * OMR_ROW + OMR_ROW / 2
        const n = q.type === 'ox' ? 2 : q.choices
        cur.rows.push({
          qid: q.id, no: q.no, x, y: yy, ox: q.type === 'ox',
          bubbles: Array.from({ length: n }, (_, k) => ({ x: x + d.label + d.step / 2 + k * d.step, y: yy, v: k + 1 })),
        })
      })
      for (let c = 0; c < Math.ceil(list.length / rowsPer); c++) {
        cur.blocks.push({ x: d.x + c * (blockW + d.gap), y: t, w: blockW, h: Math.min(rowsPer, list.length - c * rowsPer) * OMR_ROW })
      }
      y = t + rowsPer * OMR_ROW + 7
      if (rest.length) { cur = blankPage(pages.length + 1); pages.push(cur) }
    }
  }

  // 글로 쓰는 문항: 단답형은 두 칸씩, 서술형은 한 줄 전체
  let cur = pages[pages.length - 1], half = false
  for (const q of write) {
    const short = q.type === 'short'
    const h = short ? 15 : Math.min(70, Math.max(30, 18 + q.points * 2.4))
    const w = short ? (right - left - 4) / 2 : right - left
    if (short && half) {
      cur.boxes.push({ qid: q.id, no: q.no, x: left + w + 4, y, w, h, points: q.points })
      y += h + 3
      half = false
      continue
    }
    if (half) { y += 15 + 3; half = false }
    if (y + h > bottom) {
      cur = blankPage(pages.length + 1)
      pages.push(cur)
      y = 58
    }
    cur.boxes.push({ qid: q.id, no: q.no, x: left, y, w, h, points: q.points })
    if (short) half = true
    else y += h + 3
  }
  const v = hash(JSON.stringify(questions.map(q => [q.id, q.no, q.type, q.choices, q.type === 'essay' ? q.points : 0])))
  return { v, pages }
}

/** 답안지 QR에 들어가는 주소. 휴대폰으로 찍으면 모바일 답안지가 열린다 */
export function omrUrl(base: string, code: string, key: string | null, page: number, v: string) {
  const q = new URLSearchParams()
  if (key) q.set('k', key)
  q.set('p', String(page))
  q.set('v', v)
  return `${base}/s/${code}?${q}`
}

export function parseOmrUrl(text: string): { code: string; key: string | null; page: number; v: string } | null {
  const m = /\/s\/([A-Z0-9]{4,10})(?:\?(.*))?$/i.exec(text.trim())
  if (!m) return null
  const q = new URLSearchParams(m[2] ?? '')
  return { code: m[1].toUpperCase(), key: q.get('k'), page: Number(q.get('p') ?? 1) || 1, v: q.get('v') ?? '' }
}
