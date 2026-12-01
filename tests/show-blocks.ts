// 개발용: 문서의 블록 목록을 짧게 출력한다. node tests/show-blocks.ts <파일>
import { readFileSync } from 'node:fs'
import type { Block } from '../shared/blocks.ts'
import { parseStructure } from '../server/parse/index.ts'

const file = process.argv[2]
const doc = await parseStructure(new Uint8Array(readFileSync(file)), file.split('.').pop()!)
const show = (b: Block, d = 0): void => {
  const pad = '  '.repeat(d)
  if (b.k === 'p') {
    const runs = b.runs.map(r => {
      const st = [r.color, r.b && 'b', r.u && 'u', r.s && 's', r.mark && 'mark' + r.mark, r.eq && 'eq'].filter(Boolean).join(',')
      return st ? `[${r.t}]{${st}}` : r.t
    }).join('')
    console.log(`${pad}P${b.label ? ` <${b.label}>` : ''}${b.list ? ' list' : ''}${b.role ? ' ' + b.role : ''}${b.img ? ` img${b.img}` : ''} ${JSON.stringify(runs).slice(1, -1)}${b.notes ? ' notes=' + JSON.stringify(b.notes) : ''}`)
  } else if (b.k === 'table') {
    console.log(`${pad}TABLE ${b.rows}x${b.cols}`)
    for (const c of b.cells) { console.log(`${pad}  cell r${c.r} c${c.c}${c.rs > 1 ? ' rs' + c.rs : ''}${c.cs > 1 ? ' cs' + c.cs : ''}`); for (const x of c.body) show(x, d + 2) }
  } else if (b.k === 'break') console.log(`${pad}---- ${b.kind} ${b.n} ${b.name ?? ''}`)
  else console.log(`${pad}NOTE ${JSON.stringify(b.text)}`)
}
for (const b of doc.blocks) show(b)
