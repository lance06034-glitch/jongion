// 올린 스캔 파일(사진, 여러 쪽 PDF)을 한 장씩 판독해서 학생 답안으로 만든다
import { api, type Desk } from '../api.ts'
import type { Answers, Student } from '../../shared/types.ts'
import { cleanNumber } from '../../shared/grade.ts'
import { omrLayout, type OmrLayout, type OmrPage } from '../../shared/omr-layout.ts'
import { openPdf, toBlob } from '../import/load.ts'
import { toGray } from '../import/gray.ts'
import { FULL, flatten, readSheet, toRgba, type GrayImage, type SheetRead } from './reader.ts'

export interface ScanItem {
  id: string
  file: string
  /** 반듯하게 편 답안지 (실패하면 원본) */
  preview: string
  previewBlob: Blob
  read: SheetRead | null
  error?: string
  student: Student | null
  number: string
  name: string
  /** 교사가 화면에서 고친 답 */
  picks: Record<string, number[]>
  crops: Record<string, { url: string; blob: Blob }>
  checks: string[]
}

const REASON = {
  markers: '네 모서리의 검은 네모가 보이지 않습니다. 답안지 전체가 나오게 다시 찍어 주세요.',
  qr: 'QR을 읽지 못했습니다. 더 가까이, 흔들리지 않게 찍어 주세요.',
  layout: '이 시험에서 인쇄한 답안지가 아니거나 예전 답안지입니다.',
}

function grayCanvas(g: GrayImage): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = g.w
  c.height = g.h
  c.getContext('2d')!.putImageData(new ImageData(toRgba(g) as Uint8ClampedArray<ArrayBuffer>, g.w, g.h), 0, 0)
  return c
}

/** 그늘진 사진도 종이가 희게 보이도록 밝기를 맞춘다 */
function brighten(g: GrayImage): GrayImage {
  const sorted = [...g.data].sort((a, b) => a - b)
  const paper = Math.max(60, sorted[Math.floor(sorted.length * 0.6)])
  return { ...g, data: g.data.map(v => Math.min(255, v * 248 / paper)) }
}

async function* images(file: File): AsyncGenerator<{ canvas: HTMLCanvasElement; label: string }> {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const doc = await openPdf(new Uint8Array(await file.arrayBuffer()))
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const v1 = page.getViewport({ scale: 1 })
      const v = page.getViewport({ scale: Math.min(3, 2300 / Math.max(v1.width, v1.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(v.width)
      canvas.height = Math.ceil(v.height)
      await page.render({ canvas, viewport: v }).promise
      page.cleanup()
      yield { canvas, label: `${file.name} ${n}쪽` }
    }
    return
  }
  const bmp = await createImageBitmap(file)
  const s = Math.min(1, 2600 / Math.max(bmp.width, bmp.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * s)
  canvas.height = Math.round(bmp.height * s)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  yield { canvas, label: file.name }
}

export async function scanFiles(files: File[], desk: Desk, onItem: (i: ScanItem) => void, onProgress: (text: string) => void): Promise<void> {
  const saved = await api.layouts(desk.assignment.id)
  const all: OmrLayout[] = [...saved, omrLayout(desk.exam.questions)]
  const layoutOf = (code: string, v: string, page: number): OmrPage | null => code === desk.assignment.code ? all.find(l => l.v === v)?.pages.find(p => p.page === page) ?? null : null
  let n = 0
  for (const f of files) {
    try {
      for await (const { canvas, label } of images(f)) {
        onProgress(`${++n}장째 읽는 중 (${label})`)
        await new Promise(r => setTimeout(r))
        const img = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        const gray: GrayImage = toGray(img.data, canvas.width, canvas.height, 1)
        const r = readSheet(gray, layoutOf)
        const flat = r.H ? grayCanvas(flatten(gray, r.H, FULL, 5)) : canvas
        const previewBlob = await toBlob(flat, 'image/jpeg', 0.8)
        const item: ScanItem = { id: crypto.randomUUID?.() ?? String(Math.random()), file: label, preview: URL.createObjectURL(previewBlob), previewBlob, read: r.ok ? r : null, student: null, number: '', name: '', picks: {}, crops: {}, checks: [] }
        if (!r.ok) item.error = r.reason === 'layout' && r.code && r.code !== desk.assignment.code ? `다른 배포(코드 ${r.code})의 답안지입니다.` : REASON[r.reason]
        else {
          const students = desk.class?.students ?? []
          item.student = (r.key ? students.find(s => s.key === r.key) : r.number ? students.find(s => cleanNumber(s.number) === r.number) : undefined) ?? null
          item.number = item.student?.number ?? r.number ?? ''
          item.name = item.student?.name ?? ''
          const multiOk = new Set(desk.exam.questions.filter(q => (q.answer.correct?.length ?? 0) > 1 && q.answer.rule !== 'any').map(q => q.id))
          for (const row of r.rows) {
            item.picks[row.qid] = row.picked
            if (row.warn === 'weak' || (row.warn === 'multi' && !multiOk.has(row.qid))) item.checks.push(row.qid)
          }
          for (const b of r.boxes) if (b.ink) {
            const blob = await toBlob(grayCanvas(brighten(flatten(gray, r.H, b.rect, 7))), 'image/jpeg', 0.85)
            item.crops[b.qid] = { blob, url: URL.createObjectURL(blob) }
          }
        }
        onItem(item)
      }
    } catch (e) { console.warn('스캔 실패', f.name, e); onProgress(`${f.name}을(를) 열 수 없습니다`) }
  }
}

/** 판독 결과를 서버에 올릴 답안으로 */
export async function toAnswers(item: ScanItem, examId: string): Promise<{ answers: Answers; scan: string }> {
  const answers: Answers = {}
  for (const row of item.read!.rows) answers[row.qid] = { c: item.picks[row.qid] ?? [] }
  for (const b of item.read!.boxes) {
    const crop = item.crops[b.qid]
    answers[b.qid] = crop ? { p: [(await api.upload(crop.blob, 'answer', examId)).id] } : {}
  }
  const { id } = await api.upload(item.previewBlob, 'answer', examId)
  return { answers, scan: id }
}
