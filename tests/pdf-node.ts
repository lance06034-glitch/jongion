// 테스트용: Node에서 PDF를 읽어 화면과 같은 모양의 PageData를 만든다
import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PageData, TextItem } from '../src/import/segment.ts'
import { toGray } from '../src/import/gray.ts'

const root = join(import.meta.dirname, '..', 'node_modules', 'pdfjs-dist')

export async function loadPdf(path: string, px = 2): Promise<{ pages: PageData[]; canvases: Canvas[] }> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const url = (d: string) => join(root, d).replace(/\\/g, '/') + '/'
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), cMapUrl: url('cmaps'), cMapPacked: true, standardFontDataUrl: url('standard_fonts'), wasmUrl: url('wasm'), verbosity: 0 }).promise
  const pages: PageData[] = [], canvases: Canvas[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n)
    const v1 = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: px })
    const canvas = createCanvas(Math.ceil(v.width), Math.ceil(v.height))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas: canvas as any, canvasContext: ctx as any, viewport: v }).promise
    const text = await page.getTextContent()
    const items: TextItem[] = text.items.filter((i: any) => i.str).map((i: any) => {
      const t = pdfjs.Util.transform(v1.transform, i.transform)
      const h = Math.hypot(t[2], t[3])
      return { s: i.str, x: t[4], y: t[5] - h * 0.85, w: i.width, h }
    })
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
    pages.push({ w: v1.width, h: v1.height, items, gray: toGray(img.data as any, canvas.width, canvas.height, px) })
    canvases.push(canvas)
  }
  return { pages, canvases }
}
