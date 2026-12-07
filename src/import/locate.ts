// 원본 구조에서 찾은 문항(초안)의 자리를 쪽 그림에서 찾는다.
// 쪽 그림 나누기가 실패한 시험지(번호가 뒤섞인 기출 인쇄본, 좁은 번호 칸 등)에서, 문항 첫 글을 쪽의 글자에서 찾아
// 그 줄부터 "정답 / 입력한 답 / 해설" 줄 바로 앞(또는 다음 문항 앞)까지를 잘라 낸다. 화면과 무관한 순수 함수.
import type { Region } from '../../shared/types.ts'
import { type Draft, isNoise } from './detect.ts'
import { ANSWERS, INLINE, buildRows, trimRegion, type PageData } from './segment.ts'

const norm = (s: string) => s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')
/** 문항 그림에 넣지 않을 줄 (정답·해설·사이트 안내) */
const END = (t: string) => isNoise(t) || INLINE.test(t.trim()) || ANSWERS.test(t.trim()) || /^정\s*답\s*[:：]/.test(t.trim())

interface Row { page: number; x0: number; x1: number; y0: number; y1: number; text: string }

/** drafts 순서대로 자리를 찾는다. 못 찾은 문항은 null */
export function locateDrafts(drafts: Draft[], pages: PageData[]): (Region[] | null)[] {
  const rows: Row[] = pages.flatMap((p, i) => buildRows(p.items, i).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0))
  // 줄을 이어 붙인 글에서 찾는다 (좁은 칸 때문에 한 문장이 여러 줄로 갈라져도 찾을 수 있게)
  let stream = ''
  const rowAt: number[] = []
  rows.forEach((r, i) => { for (const ch of norm(r.text)) { stream += ch; rowAt.push(i) } })
  let pos = 0
  const starts = drafts.map(d => {
    const key = norm(d.stem.split('\n')[0] ?? '').slice(0, 14)
    if (key.length < 4) return -1
    const k = stream.indexOf(key, pos)
    if (k < 0) return -1
    pos = k + key.length
    return rowAt[k]
  })
  const nextStart = (k: number) => { for (let j = k + 1; j < starts.length; j++) if (starts[j] >= 0) return starts[j]; return rows.length }
  return starts.map((s, k) => {
    if (s < 0) return null
    const stop = nextStart(k)
    let end = s
    for (let j = s + 1; j < stop && !END(rows[j].text); j++) end = j
    // 쪽마다 한 조각
    const out: Region[] = []
    for (let j = s; j <= end;) {
      const page = rows[j].page
      let last = j
      while (last + 1 <= end && rows[last + 1].page === page) last++
      const part = rows.slice(j, last + 1).filter(r => !isNoise(r.text))
      if (part.length) {
        const p = pages[page]
        const x0 = Math.max(0, Math.min(...part.map(r => r.x0)) - 8), x1 = Math.min(p.w, Math.max(...part.map(r => r.x1)) + 8)
        const y0 = Math.max(0, Math.min(...part.map(r => r.y0)) - 6), y1 = Math.min(p.h, Math.max(...part.map(r => r.y1)) + 6)
        const reg = trimRegion(p, page, x0, y0, x1, y1)
        if (reg) out.push(reg)
      }
      j = last + 1
    }
    return out.length ? out : null
  })
}
