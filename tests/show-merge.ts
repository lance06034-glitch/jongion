// 개발용: 원본(구조) + 같은 문서의 PDF(쪽 그림)를 합친 결과를 출력한다. node tests/show-merge.ts <원본> <PDF>
import { readFileSync } from 'node:fs'
import { parseStructure } from '../server/parse/index.ts'
import { fromSegments } from '../src/import/build.ts'
import { detect } from '../src/import/detect.ts'
import { segment, trimRegion } from '../src/import/segment.ts'
import { loadPdf } from './pdf-node.ts'

const [src, pdf] = process.argv.slice(2)
const det = detect(await parseStructure(new Uint8Array(readFileSync(src)), src.split('.').pop()!))
const { pages } = await loadPdf(pdf)
const slide = det.mode === 'slides' ? (i: number) => pages[i] ? trimRegion(pages[i], i, 0, 0, pages[i].w, pages[i].h, 6) : null : undefined
const r = fromSegments(segment(pages), det, slide)
console.log(`answers=${r.merge.answers} shown=${r.merge.shown} textOnly=${r.merge.textOnly}`)
for (const q of r.questions) console.log(`${q.no} ${q.type}${q.choices || ''} ${q.points}점 regions=${q.regions.map(g => `p${g.page}`).join(',') || '-'} ans=${JSON.stringify(q.answer)} ch=${JSON.stringify(q.choiceText ?? [])}${q.flags?.length ? ' !' + q.flags.join('/') : ''}`)
