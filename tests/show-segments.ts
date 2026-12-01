// 개발용: node tests/show-segments.ts 시험지.pdf [결과폴더] → 찾은 영역을 그려서 보여 준다
import { writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { segment } from '../src/import/segment.ts'
import { loadPdf } from './pdf-node.ts'

const [file, outDir] = process.argv.slice(2)
const { pages, canvases } = await loadPdf(file)
const r = segment(pages)
console.log(basename(file), `쪽 ${pages.length}`, `배치 ${r.layout}`, `단 ${r.columns}`, `문항 ${r.questions.length}`, `지문 ${r.passages.length}`, `정답 ${r.key.size}`)
for (const q of r.questions) console.log(`  ${q.no} | ${q.type}${q.choices ? q.choices : ''} | ${q.points ?? '-'}점 | 조각 ${q.regions.map(x => x.page + 1).join(',')}${q.passage !== null ? ' | 지문 ' + r.passages[q.passage].label : ''} | ${q.text.replace(/\n/g, ' ').slice(0, 34)}${q.key ? ' | 정답: ' + q.key.raw.replace(/\n/g, ' / ').slice(0, 30) : ''}${q.flags.length ? ' | ! ' + q.flags.join(', ') : ''}`)
if (outDir) {
  canvases.forEach((c, i) => {
    const ctx = c.getContext('2d')
    ctx.lineWidth = 3
    ctx.font = '22px sans-serif'
    const draw = (reg: any, label: string, color: string) => {
      if (reg.page !== i) return
      ctx.strokeStyle = color
      ctx.fillStyle = color
      ctx.strokeRect(reg.x * c.width, reg.y * c.height, reg.w * c.width, reg.h * c.height)
      ctx.fillText(label, reg.x * c.width + reg.w * c.width - 60, reg.y * c.height + 22)
    }
    r.questions.forEach(q => q.regions.forEach(x => draw(x, q.no.replace(/\D+/, 'W'), '#d6336c')))
    r.passages.forEach(p => p.regions.forEach(x => draw(x, p.label, '#1f5fbf')))
    writeFileSync(join(outDir, basename(file, '.pdf') + `_seg${i + 1}.png`), c.toBuffer('image/png'))
  })
}
