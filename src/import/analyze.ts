// 문항 나누기의 판단 부분 (화면·서버와 무관한 순수 함수).
// 앱의 가져오기(build.ts)와 인식 정확도 평가(tests/eval)가 같은 함수를 써서, 평가가 실제 앱 동작을 그대로 잰다.
import type { Passage, Question, Region } from '../../shared/types.ts'
import { applyKey, matchKey, parseKeyLines, parseKeyTable, type KeyMap } from './answerkey.ts'
import type { Detected } from './detect.ts'
import { type MergeOutcome, mergeDrafts } from './merge.ts'
import { buildRows, segment, trimRegion, type PageData, type SegmentOptions, type SegmentResult } from './segment.ts'
import { locateDrafts } from './locate.ts'
import { fillPoints, uid } from './textmode.ts'

export const hasKey = (q: Question) => !!(q.answer.correct || q.answer.blanks || q.answer.model)

/** 슬라이드 한 장 전체(여백 제외)를 문항 그림 자리로 */
export function slideRegions(pages: PageData[], det: Detected | null) {
  if (det?.mode !== 'slides' || !pages.length) return undefined
  return (slide: number): Region | null => {
    const p = pages[slide]
    return p ? trimRegion(p, slide, 0, 0, p.w, p.h, 6) : null
  }
}

/** 쪽 그림에서 찾은 영역 + (있으면) 원본 글자 구조의 문항 초안 → 문항 */
export function fromSegments(r: SegmentResult, det: Detected | null = null, slideRegion?: (slide: number) => Region | null, cleaned = false, pages?: PageData[]): { questions: Question[]; passages: Passage[]; merge: MergeOutcome } {
  const passages: Passage[] = r.passages.map(p => ({ id: uid(), label: p.label, regions: p.regions, text: p.text }))
  const key = r.key.size || !det ? r.key : det.key
  const found = r.questions.map((f, i) => {
    let q: Question = {
      id: uid(), no: f.no, type: f.type, points: f.points ?? 0, choices: f.choices, answer: {}, regions: f.regions, text: f.text,
      passageId: f.passage !== null ? passages[f.passage]?.id : undefined, flags: f.flags,
    }
    const v = f.key ?? matchKey(key, q, i, r.questions.length)
    if (v) q = applyKey(q, v)
    return q
  })
  // 슬라이드는 종이처럼 나누면 선지 번호를 문항으로 잘못 잡는다: 한 장 = 한 문항으로 만든다
  let merge = det?.mode === 'slides' && slideRegion && det.questions.length
    ? mergeDrafts({ questions: [], passages: [] }, det, slideRegion, { cleaned })
    : mergeDrafts({ questions: found, passages }, det, slideRegion, { cleaned })
  // 쪽 그림 나누기가 원본 구조와 크게 어긋나면(번호가 뒤섞인 기출 인쇄본, "1. 2. 3." 선지 등)
  // 원본 문항의 첫 글을 쪽에서 찾아 그 자리를 자른다
  if (det?.mode === 'lines' && pages?.length && det.questions.length >= 3) {
    const nos = new Set(det.questions.map(d => d.no.replace(/\s/g, '')))
    const matched = found.filter(q => nos.has(q.no.replace(/\s/g, ''))).length
    if (found.length < det.questions.length * 0.6 || matched < found.length * 0.6) {
      const regions = locateDrafts(det.questions, pages)
      if (regions.filter(Boolean).length >= det.questions.length * 0.7) merge = mergeDrafts({ questions: [], passages: [] }, det, undefined, { cleaned, regions })
    }
  }
  fillPoints(merge.questions)
  return { questions: merge.questions, passages: merge.passages, merge }
}

export interface Analysis { questions: Question[]; passages: Passage[]; note?: string }

/** 쪽 그림(+원본 구조)이 있을 때 */
export function analyzePages(pages: PageData[], det: Detected | null, cleaned = false, opt: SegmentOptions = {}): Analysis {
  const r = fromSegments(segment(pages, opt), det, slideRegions(pages, det), cleaned, pages)
  const { questions, passages } = r
  let note: string | undefined
  if (cleaned) note = `교사용 파일에서 정답 ${questions.filter(hasKey).length}개를 읽고, 학생에게 보일 그림과 인쇄용 PDF에서는 정답 표시를 지웠습니다.`
  else if (r.merge.shown) note = `원본에 표시된 정답을 읽었습니다. 다만 문제 그림 ${r.merge.shown}개에 정답 표시(빨간 글씨·밑줄 등)가 보입니다. 학생용 파일을 문제지로, 이 파일을 정답 파일로 올리면 학생에게 보이지 않습니다.`
  else if (!questions.length) note = pages.some(p => p.items.length)
    ? '문항 번호를 찾지 못했습니다. 시험지 위에서 문항을 끌어서 지정해 주세요.'
    : '글자 정보가 없는 스캔·사진입니다. 시험지 위에서 문항을 끌어서 지정해 주세요.'
  return { questions, passages, note }
}

/** 쪽 그림을 만들 수 없을 때: 원본 글자로만 문항을 만든다 */
export function analyzeDrafts(det: Detected, slidesOnly: boolean): Analysis {
  const r = mergeDrafts({ questions: [], passages: [] }, det)
  fillPoints(r.questions)
  return {
    questions: r.questions, passages: r.passages,
    note: slidesOnly
      ? '이 PC에 PowerPoint가 없어 슬라이드 글자만 읽었습니다. 그림이 필요한 문항은 직접 확인해 주세요.'
      : '이 PC에 변환 프로그램이 없어 원본 글자로 문항을 만들었습니다. 종이 모양 그대로 쓰려면 PDF로 저장해서 올려 주세요.',
  }
}

// ---------- 정답 파일 ----------
/** 교사용 원본(빨간 정답·밑줄·답 칸·발표자 노트·"정답:" 줄)의 글자 구조에서 정답을 모은다 */
export function keyFromDetected(det: Detected): KeyMap {
  const map: KeyMap = new Map(det.key)
  for (const d of det.questions) if (d.answer) map.set(d.no, { raw: d.answer, points: d.points ?? undefined, explain: d.explain })
  return map
}

export function keyFromSheets(sheets: { rows: string[][] }[]): KeyMap {
  for (const s of sheets) {
    const k = parseKeyTable(s.rows)
    if (k.size) return k
  }
  return parseKeyLines(sheets.flatMap(s => s.rows.map(r => r.join(' '))))
}

/** 쪽 그림의 글자 위치에서 정답 읽기: 문제지와 같은 모양의 정답지, 정답표·이원목적분류표 */
export function keyFromPages(pages: PageData[]): KeyMap {
  const seg = segment(pages)
  if (seg.key.size >= 1 && seg.questions.length) return seg.key
  // 칸 위치로 표를 되살린다
  const table: string[][] = [], lines: string[] = []
  pages.forEach((p, i) => {
    for (const row of buildRows(p.items, i)) {
      lines.push(row.text)
      const cells = row.segs.map(s => p.items.filter(it => it.x >= s.x0 - 0.5 && it.x + it.w <= s.x1 + 0.5 && it.y + it.h / 2 >= row.y0 - 1 && it.y + it.h / 2 <= row.y1 + 1).sort((a, b) => a.x - b.x).map(it => it.s).join('').trim())
      table.push(cells)
    }
  })
  const t = parseKeyTable(table)
  return t.size ? t : parseKeyLines(lines)
}

export function readKeyText(text: string): KeyMap {
  const rows = text.split(/\r?\n/)
  if (rows.some(r => r.includes('\t'))) {
    const t = parseKeyTable(rows.map(r => r.split('\t')))
    if (t.size) return t
  }
  return parseKeyLines(rows.map(r => r.replace(/\t/g, ' ')))
}

export function mergeKey(questions: Question[], key: KeyMap): { questions: Question[]; matched: number } {
  let matched = 0
  const next = questions.map((q, i) => {
    const v = matchKey(key, q, i, questions.length)
    if (!v) return q
    matched++
    return applyKey(q, v)
  })
  return { questions: next, matched }
}
