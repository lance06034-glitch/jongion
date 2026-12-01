// 개발용: 교사용 원본 → 학생용 원본 → 오피스로 PDF → 첫 쪽 그림. node tests/check-clean.ts <원본> <결과폴더>
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { convert } from '../server/convert.ts'
import { cleanDocument, type CleanFormat } from '../server/parse/clean.ts'
import { parseStructure } from '../server/parse/index.ts'
import { detect } from '../src/import/detect.ts'
import { loadPdf } from './pdf-node.ts'

const [file, out] = process.argv.slice(2)
let ext = file.split('.').pop()!.toLowerCase()
let bytes: Uint8Array = new Uint8Array(readFileSync(file))
const det = detect(await parseStructure(bytes, ext, b => convert(b, 'hwp', 'hwpx')))
if (ext === 'hwp') { bytes = await convert(bytes, 'hwp', 'hwpx'); ext = 'hwpx' }
const r = cleanDocument(bytes, ext as CleanFormat, det.edits)
console.log(basename(file), `questions ${det.questions.length}, answers ${det.questions.filter(q => q.answer).length}, edits ${det.edits.length}, applied ${r.applied}, skipped ${r.skipped}`)
for (const [tag, b] of [['before', bytes], ['after', r.bytes]] as const) {
  const t0 = Date.now()
  const pdf = await convert(b, ext, 'pdf')
  const p = join(out, `${basename(file)}.${tag}.pdf`)
  writeFileSync(p, pdf)
  const { canvases } = await loadPdf(p)
  canvases.forEach((c, i) => writeFileSync(join(out, `${basename(file)}.${tag}.${i + 1}.png`), c.toBuffer("image/png")))
  console.log(`  ${tag}: office opened it, ${canvases.length} pages, ${Date.now() - t0}ms`)
}
