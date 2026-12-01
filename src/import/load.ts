// 올린 파일(한글·워드·엑셀·PDF·그림)을 쪽 그림 + 글자 위치로 바꾼다.
import type { PageData, TextItem } from './segment.ts'
import { toGray } from './gray.ts'
import { api } from '../api.ts'

export interface LoadedPage { blob: Blob; w: number; h: number; data: PageData }
export interface LoadedDoc {
  name: string
  ext: string
  file: File
  pages: LoadedPage[]
  /** 인쇄용 PDF (있으면 QR을 찍어 다시 인쇄할 수 있다) */
  pdf?: Uint8Array
  /** 엑셀 표 */
  sheets?: { name: string; rows: string[][] }[]
  /** 오피스 없이 워드를 읽은 경우의 본문 */
  html?: string
  /** struct: 쪽 그림 없이 원본 글자 구조만 읽음 (PowerPoint가 없는 PC의 pptx) */
  via: 'pdf' | 'office' | 'rhwp' | 'text' | 'image' | 'sheet' | 'struct'
}
export type Progress = (message: string, ratio?: number) => void

export const ACCEPT = '.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.pdf,.png,.jpg,.jpeg,.webp'
export type Caps = { hwp: boolean; word: boolean; excel: boolean; ppt?: boolean }
const PX = 2 // 분석용 그림: 1pt당 2화소
const MAX_SIDE = 3600

export const extOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase()

export class ImportError extends Error { }

export async function loadDocument(file: File, progress: Progress, caps: Caps): Promise<LoadedDoc> {
  const ext = extOf(file.name)
  const base = { name: file.name.replace(/\.[^.]+$/, ''), ext, file }
  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    progress('그림을 읽는 중')
    return { ...base, via: 'image', pages: [await imagePage(file)] }
  }
  if (ext === 'pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer())
    return { ...base, via: 'pdf', pdf: bytes, pages: await pdfPages(bytes, progress) }
  }
  if (ext === 'hwp' || ext === 'hwpx') {
    if (caps.hwp) {
      try {
        progress('한컴오피스로 변환하는 중 (몇 초 걸립니다)')
        const pdf = await api.convert(file, ext, 'pdf')
        return { ...base, via: 'office', pdf, pages: await pdfPages(pdf, progress) }
      } catch (e) { console.warn('한컴 변환 실패, 내장 뷰어로 전환', e) }
    }
    progress('한글 문서를 읽는 중')
    return { ...base, via: 'rhwp', pages: await hwpPages(new Uint8Array(await file.arrayBuffer()), progress) }
  }
  if (ext === 'doc' || ext === 'docx') {
    if (caps.word || caps.hwp) {
      try {
        progress(caps.word ? 'Word로 변환하는 중 (몇 초 걸립니다)' : '한컴오피스로 변환하는 중 (몇 초 걸립니다)')
        const pdf = await api.convert(file, ext, 'pdf')
        return { ...base, via: 'office', pdf, pages: await pdfPages(pdf, progress) }
      } catch (e) { if (ext === 'doc') throw e; console.warn('Word 변환 실패, 본문만 읽음', e) }
    }
    if (ext === 'doc') throw new ImportError('.doc 파일은 이 PC에 Word나 한컴오피스가 있어야 열 수 있습니다. .docx로 저장해서 올려 주세요.')
    progress('워드 본문을 읽는 중')
    const mammoth = (await import('mammoth')).default as any
    const r = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() }, { ignoreEmptyParagraphs: true })
    return { ...base, via: 'text', html: r.value, pages: [] }
  }
  if (ext === 'pptx' || ext === 'ppt') {
    if (caps.ppt) {
      try {
        progress('PowerPoint로 변환하는 중 (몇 초 걸립니다)')
        const pdf = await api.convert(file, ext, 'pdf')
        return { ...base, via: 'office', pdf, pages: await pdfPages(pdf, progress) }
      } catch (e) { if (ext === 'ppt') throw e; console.warn('PowerPoint 변환 실패, 글자만 읽음', e) }
    }
    if (ext === 'ppt') throw new ImportError('.ppt 파일은 이 PC에 PowerPoint가 있어야 열 수 있습니다. .pptx로 저장해서 올려 주세요.')
    return { ...base, via: 'struct', pages: [] }
  }
  if (ext === 'xlsx' || ext === 'xls') {
    let buf = await file.arrayBuffer()
    if (ext === 'xls') {
      progress('Excel로 변환하는 중')
      buf = (await api.convert(file, 'xls', 'xlsx')).buffer as ArrayBuffer
    }
    progress('엑셀 표를 읽는 중')
    return { ...base, via: 'sheet', sheets: await readSheets(buf), pages: [] }
  }
  throw new ImportError(`.${ext} 파일은 지원하지 않습니다. 한글, 워드, 엑셀, 파워포인트, PDF, 그림 파일을 올려 주세요.`)
}

/** 서버가 만들어 준 PDF(예: 정답 표시를 지운 학생용)를 원본 대신 쪽 그림으로 쓴다 */
export async function pdfDocument(file: File, pdf: Uint8Array, progress: Progress): Promise<LoadedDoc> {
  return { name: file.name.replace(/\.[^.]+$/, ''), ext: extOf(file.name), file, via: 'office', pdf, pages: await pdfPages(pdf, progress) }
}

/** 엑셀로 만든 시험지(문제은행 표가 아닌 것)를 종이 모양 그대로 읽는다 */
export async function sheetAsPages(doc: LoadedDoc, progress: Progress): Promise<LoadedDoc> {
  progress('Excel로 인쇄 모양을 만드는 중')
  const pdf = await api.convert(doc.file, doc.ext, 'pdf')
  return { ...doc, via: 'office', pdf, pages: await pdfPages(pdf, progress) }
}

// ---------- PDF ----------
let pdfjsReady: Promise<typeof import('pdfjs-dist')> | null = null
export function pdfjs() {
  pdfjsReady ??= (async () => {
    const lib = await import('pdfjs-dist')
    const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    lib.GlobalWorkerOptions.workerSrc = worker
    return lib
  })()
  return pdfjsReady
}

export async function openPdf(bytes: Uint8Array) {
  const lib = await pdfjs()
  const base = new URL('/pdfjs/', location.href).href
  return lib.getDocument({
    data: bytes.slice(), cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
  }).promise
}

async function pdfPages(bytes: Uint8Array, progress: Progress): Promise<LoadedPage[]> {
  const lib = await pdfjs()
  let doc
  try { doc = await openPdf(bytes) } catch (e: any) {
    throw new ImportError(e?.name === 'PasswordException' ? '암호가 걸린 PDF입니다. 암호를 풀고 다시 올려 주세요.' : 'PDF를 열 수 없습니다. 파일이 손상되었는지 확인해 주세요.')
  }
  const out: LoadedPage[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    progress(`쪽을 읽는 중 (${n}/${doc.numPages})`, (n - 1) / doc.numPages)
    const page = await doc.getPage(n)
    const v1 = page.getViewport({ scale: 1 })
    const scale = Math.min(3, MAX_SIDE / Math.max(v1.width, v1.height))
    const v = page.getViewport({ scale })
    const canvas = newCanvas(v.width, v.height)
    await page.render({ canvas, viewport: v }).promise
    const text = await page.getTextContent()
    const items: TextItem[] = []
    for (const i of text.items as any[]) {
      if (!i.str) continue
      const t = lib.Util.transform(v1.transform, i.transform)
      const h = Math.hypot(t[2], t[3])
      if (Math.abs(t[1]) > Math.abs(t[0])) continue // 세로로 돌린 글자
      items.push({ s: i.str, x: t[4], y: t[5] - h * 0.85, w: i.width, h })
    }
    out.push(await finishPage(canvas, v1.width, v1.height, items))
    page.cleanup()
  }
  return out
}

// ---------- 한글 (한컴오피스가 없을 때) ----------
let rhwpReady: Promise<any> | null = null
function rhwp() {
  rhwpReady ??= (async () => {
    const ctx = document.createElement('canvas').getContext('2d')!
    let last = ''
      ; (globalThis as any).measureTextWidth = (font: string, text: string) => {
        if (font !== last) { ctx.font = font; last = font }
        return ctx.measureText(text).width
      }
    const lib = await import('@rhwp/core')
    const wasm = (await import('@rhwp/core/rhwp_bg.wasm?url')).default
    await lib.default({ module_or_path: wasm })
    return lib
  })()
  return rhwpReady
}
async function hwpPages(bytes: Uint8Array, progress: Progress): Promise<LoadedPage[]> {
  const lib = await rhwp()
  let doc: any
  try { doc = new lib.HwpDocument(bytes) } catch { throw new ImportError('한글 파일을 열 수 없습니다. 암호가 걸려 있거나 손상된 파일인지 확인하고, PDF로 저장해서 올려 보세요.') }
  const out: LoadedPage[] = []
  const n = doc.pageCount()
  // rhwp는 같은 쪽을 두 번째로 조판할 때 글자 위치가 밀린다. 글자 위치와 그림을 서로 다른 문서 객체로 한 번씩만 얻는다
  const textDoc = new lib.HwpDocument(bytes)
  const layouts = Array.from({ length: n }, (_, p) => JSON.parse(textDoc.getPageTextLayout(p)).runs ?? [])
  textDoc.free?.()
  for (let p = 0; p < n; p++) {
    progress(`쪽을 읽는 중 (${p + 1}/${n})`, p / n)
    const info = JSON.parse(doc.getPageInfo(p)) as { width: number; height: number }
    const toPt = 0.75 // 96dpi 화소 → pt
    const w = info.width * toPt, h = info.height * toPt
    const scale = Math.min(3 * toPt, MAX_SIDE / Math.max(info.width, info.height))
    const canvas = newCanvas(info.width * scale, info.height * scale)
    doc.renderPageToCanvas(p, canvas, scale)
    const runs = layouts[p] as { text: string; x: number; y: number; w: number; h: number }[]
    const items = runs.filter(r => r.text).map(r => ({ s: r.text, x: r.x * toPt, y: r.y * toPt, w: r.w * toPt, h: r.h * toPt }))
    out.push(await finishPage(canvas, w, h, items))
  }
  doc.free?.()
  return out
}

// ---------- 그림 ----------
async function imagePage(file: File): Promise<LoadedPage> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
  const canvas = newCanvas(bmp.width * scale, bmp.height * scale)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  return finishPage(canvas, canvas.width / 3, canvas.height / 3, [])
}

function newCanvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = Math.ceil(w)
  c.height = Math.ceil(h)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  return c
}

export const toBlob = (c: HTMLCanvasElement, type = 'image/webp', q = 0.92) =>
  new Promise<Blob>((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('그림을 만들 수 없습니다.')), type, q))

async function finishPage(canvas: HTMLCanvasElement, w: number, h: number, items: TextItem[]): Promise<LoadedPage> {
  const small = newCanvas(w * PX, h * PX)
  const ctx = small.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, small.width, small.height)
  const img = ctx.getImageData(0, 0, small.width, small.height)
  return {
    blob: await toBlob(canvas), w: canvas.width, h: canvas.height,
    data: { w, h, items, gray: toGray(img.data, small.width, small.height, PX) },
  }
}

// ---------- 엑셀 ----------
export async function readSheets(buf: ArrayBuffer): Promise<{ name: string; rows: string[][] }[]> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)
  return wb.worksheets.map(ws => {
    const rows: string[][] = []
    ws.eachRow({ includeEmpty: true }, (row, r) => {
      const cells: string[] = []
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        // 병합된 칸은 첫 칸에만 값을 둔다
        cells[c - 1] = cell.isMerged && cell.master !== cell ? '' : (cell.text ?? '').toString()
      })
      rows[r - 1] = Array.from(cells, v => v ?? '')
    })
    return { name: ws.name, rows: Array.from(rows, r => r ?? []) }
  })
}
