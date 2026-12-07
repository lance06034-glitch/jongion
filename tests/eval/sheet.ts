// 검수표: 임시 기준(앱 결과를 기준으로 저장한 것)을 문항 그림과 나란히 보여 주는 HTML을 만든다.
// 선생님은 틀린 곳만 알려 주면 되고, 그대로 기준을 바로잡아 '검수한 기준'으로 바꾼다.
//   npm run eval:sheet              임시 기준 모두
//   npm run eval:sheet -- 건축       이름에 "건축"이 든 것만
import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CIRCLED, QTYPE_LABEL, type Region } from '../../shared/types.ts'
import { EVAL_DIR_PATH as DIR } from './paths.ts'
import { runExam } from './pipeline.ts'
import { type Gold, type GoldQuestion, normNo } from './score.ts'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function crop(regions: Region[], pages: Canvas[]): Buffer | null {
  const parts = regions.filter(r => pages[r.page]).map(r => {
    const c = pages[r.page]
    return { c, sx: Math.round(r.x * c.width), sy: Math.round(r.y * c.height), sw: Math.max(1, Math.round(r.w * c.width)), sh: Math.max(1, Math.round(r.h * c.height)) }
  })
  if (!parts.length) return null
  const out = createCanvas(Math.max(...parts.map(p => p.sw)) + 16, parts.reduce((n, p) => n + p.sh, 0) + 16)
  const ctx = out.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  let y = 8
  for (const p of parts) { ctx.drawImage(p.c, p.sx, p.sy, p.sw, p.sh, 8, y, p.sw, p.sh); y += p.sh }
  return out.toBuffer('image/png')
}

const answerText = (g: GoldQuestion) => {
  const a = g.answer
  if (!a) return '<span class="none">없음</span>'
  if (a.rule === 'bonus') return '모두 정답'
  if (a.correct) return g.type === 'ox' ? (a.correct[0] === 1 ? 'O' : 'X') : a.correct.map(n => CIRCLED[n] ?? n).join(', ')
  if (a.blanks) return a.blanks.map(b => esc(b.join(' / '))).join('<br>')
  if (a.model) return esc(a.model).replace(/\n/g, '<br>')
  return '<span class="none">없음</span>'
}

async function main() {
  const filter = process.argv.slice(2).filter(a => !a.startsWith('--'))
  const cases = readdirSync(DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(DIR, d.name, 'gold.json')) && (!filter.length || filter.some(f => d.name.includes(f))))
    .map(d => d.name).sort()
    .filter(name => filter.length || !(JSON.parse(readFileSync(join(DIR, name, 'gold.json'), 'utf8')) as Gold).checked)
  const sections: string[] = []
  for (const name of cases) {
    const gold: Gold = JSON.parse(readFileSync(join(DIR, name, 'gold.json'), 'utf8'))
    process.stdout.write(`${name} … `)
    const got = await runExam(join(DIR, name, gold.exam), gold.key ? join(DIR, name, gold.key) : undefined, { keepPages: true })
    const flags = new Map(got.questions.map(q => [normNo(q.no), q.flags ?? []]))
    const texts = new Map(got.questions.map(q => [normNo(q.no), q.text]))
    const imgDir = join(DIR, name, '검수')
    rmSync(imgDir, { recursive: true, force: true })
    mkdirSync(imgDir, { recursive: true })
    const rows = gold.questions.map((g, i) => {
      const png = g.regions?.length && got.canvases ? crop(g.regions, got.canvases) : null
      if (png) writeFileSync(join(imgDir, `q${i + 1}.png`), png)
      const fl = flags.get(normNo(g.no)) ?? []
      const body = png ? `<img src="${encodeURIComponent(name)}/%EA%B2%80%EC%88%98/q${i + 1}.png" loading="lazy" alt="${esc(g.no)}번 문항">` : `<pre>${esc((texts.get(normNo(g.no)) ?? '').slice(0, 400))}</pre>`
      return `<tr${fl.length ? ' class="warn"' : ''}><th>${esc(g.no)}</th><td class="pic">${body}</td>
        <td>${g.type ? QTYPE_LABEL[g.type] : '-'}${g.type === 'choice' && g.choices ? ` ${g.choices}지` : ''}</td><td>${g.points ?? '-'}</td><td class="ans">${answerText(g)}</td>
        <td class="flag">${[...(g.passage ? [`지문 ${esc(g.passage)}`] : []), ...fl.map(esc)].join('<br>')}</td></tr>`
    })
    const keyed = gold.questions.filter(g => g.answer).length
    sections.push(`<section><h2>${esc(name)}</h2>
      <p class="meta">원본 <b>${esc(gold.title ?? gold.exam)}</b>${gold.key ? ` · 정답 파일 있음` : ''} · ${gold.questions.length}문항 · 정답 있는 문항 ${keyed}개 · 쪽 ${got.canvases?.length ?? 0}</p>
      <table><thead><tr><th>번호</th><th>문항 그림</th><th>유형</th><th>배점</th><th>정답</th><th>확인할 점</th></tr></thead><tbody>${rows.join('')}</tbody></table></section>`)
    console.log(`${gold.questions.length}문항`)
  }
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>인식 결과 검수표</title><style>
  body{font-family:'SUIT','Malgun Gothic',sans-serif;margin:0;background:#f4f2ee;color:#1e1d1b}
  header{padding:28px 32px 8px;max-width:1100px;margin:auto}h1{font-size:24px;margin:0 0 8px}
  header p{margin:4px 0;line-height:1.6}code{background:#e9e5dd;padding:1px 6px;border-radius:4px}
  section{max-width:1100px;margin:24px auto;background:#fff;border-radius:10px;padding:20px 24px;box-shadow:0 1px 3px #0001}
  h2{font-size:19px;margin:0 0 4px}.meta{color:#5d5a55;margin:0 0 14px}
  table{width:100%;border-collapse:collapse}th,td{border-top:1px solid #e6e2da;padding:10px 8px;vertical-align:top;text-align:left;font-size:14px}
  thead th{position:sticky;top:0;background:#fff;color:#5d5a55;font-weight:600;border-top:0}
  tbody th{font-size:15px;white-space:nowrap}.pic{width:560px}.pic img{max-width:560px;border:1px solid #ece8e0;border-radius:4px}
  pre{white-space:pre-wrap;margin:0;font:inherit;color:#3d3a36}.ans{max-width:220px}.none{color:#a8a39b}
  .flag{color:#9a5b00;max-width:200px}tr.warn{background:#fff9ec}
  </style></head><body><header><h1>인식 결과 검수표</h1>
  <p>앱이 읽은 결과를 문항 그림과 나란히 놓았습니다. <b>틀린 곳만</b> 알려 주세요. 예: <code>건축 시공 3번 서술형</code>, <code>7번 정답 ③</code>, <code>12번 그림이 잘림</code></p>
  <p>노란 줄은 앱이 스스로 확인이 필요하다고 표시한 문항입니다. 다 맞으면 "다 맞아요"라고만 해 주셔도 됩니다.</p></header>
  ${sections.join('\n')}</body></html>`
  writeFileSync(join(DIR, '검수표.html'), html)
  console.log(`\n검수표: ${join(DIR, '검수표.html')}`)
}

await main()
