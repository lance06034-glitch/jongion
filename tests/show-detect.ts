// 개발용: 원본 문서에서 찾은 문항 초안을 출력한다. node tests/show-detect.ts <파일>
import { readFileSync } from 'node:fs'
import { parseStructure } from '../server/parse/index.ts'
import { detect } from '../src/import/detect.ts'

const file = process.argv[2]
const doc = await parseStructure(new Uint8Array(readFileSync(file)), file.split('.').pop()!)
const r = detect(doc)
console.log(`mode=${r.mode} questions=${r.questions.length} passages=${r.passages.length} key=${r.key.size}`)
for (const p of r.passages) console.log(`  지문 ${p.label} ${JSON.stringify(p.text.slice(0, 60))}`)
for (const q of r.questions) {
  console.log(`[${q.no}] ${JSON.stringify(q.stem.slice(0, 70))}${q.points !== null ? ` (${q.points}점)` : ''}${q.passage !== null ? ` 지문${q.passage}` : ''} slide${q.slide}${q.image ? ` img${q.image}` : ''}${q.table ? ' table' : ''}${q.equation ? ' eq' : ''}`)
  if (q.choices.length) console.log(`     선지 ${q.choices.length}: ${q.choices.map(c => c.slice(0, 14)).join(' | ')}`)
  if (q.answer) console.log(`     정답 ${JSON.stringify(q.answer)} ← ${q.from}${q.shown ? ' (인쇄면에 보임)' : ''}`)
  if (q.explain) console.log(`     해설 ${JSON.stringify(q.explain.slice(0, 40))}`)
}
for (const [k, v] of r.key) console.log(`  key ${k}: ${v.raw}`)
