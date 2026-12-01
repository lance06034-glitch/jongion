// 개발용: 한글(.hwp)을 한컴오피스로 HWPX로 바꿔 문항 초안을 출력한다. node tests/show-hwp.ts <파일.hwp>
import { readFileSync } from 'node:fs'
import { convert } from '../server/convert.ts'
import { parseStructure } from '../server/parse/index.ts'
import { detect } from '../src/import/detect.ts'

const file = process.argv[2]
const t0 = Date.now()
const doc = await parseStructure(new Uint8Array(readFileSync(file)), 'hwp', b => convert(b, 'hwp', 'hwpx'))
const t1 = Date.now()
const pdf = await convert(new Uint8Array(readFileSync(file)), 'hwp', 'pdf') // 같은 파일이면 다시 열지 않는다
console.log(`hwpx ${t1 - t0}ms, pdf(cache) ${Date.now() - t1}ms ${pdf.length}B`)
const r = detect(doc)
console.log(`questions=${r.questions.length} key=${r.key.size}`)
for (const q of r.questions) console.log(`[${q.no}] ${q.stem.slice(0, 40).replace(/\n/g, ' ')}${q.answer ? ` → ${JSON.stringify(q.answer.slice(0, 50))} (${q.from})` : ''}`)
for (const [k, v] of r.key) console.log(`  key ${k}: ${v.raw.slice(0, 50)}`)
