// 평가용: 앱의 가져오기(src/import/build.ts importExam)와 같은 순서로, Node에서 시험지 → 문항을 만든다.
// 판단은 앱과 같은 함수(src/import/analyze.ts)를 쓰고, 화면에서 하던 일(PDF 그리기, 서버 호출)만 Node로 바꿨다.
import { readFileSync } from 'node:fs'
import type { Passage, Question } from '../../shared/types.ts'
import { capabilities, convert } from '../../server/convert.ts'
import { cleanDocument, type CleanFormat } from '../../server/parse/clean.ts'
import { parseStructure } from '../../server/parse/index.ts'
import { analyzeDrafts, analyzePages, keyFromDetected, keyFromPages, keyFromSheets, mergeKey } from '../../src/import/analyze.ts'
import type { KeyMap } from '../../src/import/answerkey.ts'
import { type Detected, detect } from '../../src/import/detect.ts'
import { readSheets } from '../../src/import/load.ts'
import { bankToQuestions, looksLikeBank } from '../../src/import/textmode.ts'
import type { Canvas } from '@napi-rs/canvas'
import { loadPdf } from '../pdf-node.ts'

const STRUCT = new Set(['hwp', 'hwpx', 'docx', 'pptx', 'xlsx'])
const OFFICE = new Set(['hwp', 'hwpx', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx'])
export const extOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase()

export interface RunResult {
  questions: Question[]
  passages: Passage[]
  note?: string
  /** 어떤 길로 읽었는지 (보고용) */
  via: 'bank' | 'pages' | 'drafts' | 'none'
  cleaned: boolean
  structure: boolean
  ms: number
  /** 쪽 그림 (검수표를 만들 때만) */
  canvases?: Canvas[]
}

async function structureOf(bytes: Uint8Array, ext: string): Promise<Detected | null> {
  const caps = capabilities()
  if (!STRUCT.has(ext) || (ext === 'hwp' && !caps.hwp)) return null
  try { return detect(await parseStructure(bytes, ext, b => convert(b, 'hwp', 'hwpx'))) } catch { return null }
}

function canClean(ext: string) {
  const caps = capabilities()
  return ext === 'hwp' || ext === 'hwpx' ? caps.hwp : ext === 'docx' ? caps.word || caps.hwp : ext === 'pptx' ? caps.ppt : false
}

/** 시험지 PDF 만들기: 학생용 원본(정답 표시를 지움)이 되면 그것, 아니면 원본을 변환 */
async function pdfOf(bytes: Uint8Array, ext: string, det: Detected | null): Promise<{ pdf: Uint8Array | null; cleaned: boolean }> {
  if (det?.edits.length && canClean(ext)) {
    try {
      const src = ext === 'hwp' ? await convert(bytes, 'hwp', 'hwpx') : bytes
      const kind = (ext === 'hwp' ? 'hwpx' : ext) as CleanFormat
      const r = cleanDocument(src, kind, det.edits)
      if (r.applied) return { pdf: await convert(r.bytes, kind, 'pdf'), cleaned: true }
    } catch { /* 원본 그대로 */ }
  }
  if (ext === 'pdf') return { pdf: bytes, cleaned: false }
  if (OFFICE.has(ext)) {
    try { return { pdf: await convert(bytes, ext, 'pdf'), cleaned: false } } catch { /* 변환 프로그램 없음 */ }
  }
  return { pdf: null, cleaned: false }
}

export async function runExam(examPath: string, keyPath?: string, opts: { keepPages?: boolean } = {}): Promise<RunResult> {
  const t0 = Date.now()
  const ext = extOf(examPath)
  const bytes = new Uint8Array(readFileSync(examPath))
  let out: Omit<RunResult, 'ms'> = { questions: [], passages: [], via: 'none', cleaned: false, structure: false }

  // 엑셀 문제은행 표는 그대로 문항이 된다
  if (ext === 'xlsx' || ext === 'xls') {
    const xlsx = ext === 'xls' ? await convert(bytes, 'xls', 'xlsx') : bytes
    const sheet = (await readSheets(xlsx.slice().buffer as ArrayBuffer)).find(s => looksLikeBank(s.rows) >= 0)
    if (sheet) out = { ...out, questions: bankToQuestions(sheet.rows), via: 'bank' }
  }
  if (out.via !== 'bank') {
    const det = await structureOf(bytes, ext)
    const { pdf, cleaned } = await pdfOf(bytes, ext, det)
    if (pdf) {
      const { pages, canvases } = await loadPdf(pdf)
      out = { ...analyzePages(pages, det, cleaned), via: 'pages', cleaned, structure: !!det, canvases: opts.keepPages ? canvases : undefined }
    } else if (det?.questions.length) out = { ...analyzeDrafts(det, ext === 'pptx'), via: 'drafts', cleaned: false, structure: true }
  }
  if (keyPath) {
    const key = await readKey(keyPath)
    out.questions = mergeKey(out.questions, key).questions
  }
  return { ...out, ms: Date.now() - t0 }
}

/** 앱의 readKeyFile과 같은 순서: 엑셀 표 → 원본 구조 → 쪽 그림의 글자 위치 */
export async function readKey(path: string): Promise<KeyMap> {
  const ext = extOf(path)
  const bytes = new Uint8Array(readFileSync(path))
  if (ext === 'xlsx' || ext === 'xls') {
    const xlsx = ext === 'xls' ? await convert(bytes, 'xls', 'xlsx') : bytes
    const map = keyFromSheets(await readSheets(xlsx.slice().buffer as ArrayBuffer))
    if (map.size) return map
  }
  const det = await structureOf(bytes, ext)
  if (det) {
    const map = keyFromDetected(det)
    if (map.size) return map
  }
  const { pdf } = await pdfOf(bytes, ext, null)
  return pdf ? keyFromPages((await loadPdf(pdf)).pages) : new Map()
}
