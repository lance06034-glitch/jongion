// 인식 정확도 평가: eval-data의 시험지마다 앱과 같은 과정으로 문항을 나누고 기준과 비교해 형식별로 몇 %를 맞혔는지 보여 준다.
//   npm run eval                     모두 평가
//   npm run eval -- 건축             이름에 "건축"이 든 것만
//   npm run eval -- --detail         틀린 곳을 모두 보여 준다
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extOf, runExam } from './pipeline.ts'
import { EVAL_DIR_PATH as EVAL_DIR } from './paths.ts'
import { type CaseScore, FIELDS, FIELD_LABEL, type Gold, type Tally, addTally, emptyTally, scoreCase } from './score.ts'

interface CaseReport extends CaseScore { format: string; checked: boolean; ms: number; questions: number; failed?: string }
interface Report { at: string; cases: Record<string, CaseReport> }

const args = process.argv.slice(2)
const detail = args.includes('--detail')
const filter = args.filter(a => !a.startsWith('--'))

/** 한글은 두 칸으로 세어 줄을 맞춘다 */
const width = (s: string) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0)
const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)))
const pct = (t: { ok: number; all: number }) => t.all ? `${Math.round(t.ok / t.all * 100)}%` : '-'
const cell = (t: { ok: number; all: number }) => t.all ? `${pct(t)} (${t.ok}/${t.all})` : '-'

function table(rows: [string, number, Tally][]) {
  const head = ['형식', '시험지', ...FIELDS.map(f => FIELD_LABEL[f])]
  const body = rows.map(([name, n, t]) => [name, String(n), ...FIELDS.map(f => cell(t[f]))])
  const w = head.map((h, i) => Math.max(width(h), ...body.map(r => width(r[i]))) + 2)
  console.log(head.map((h, i) => pad(h, w[i])).join(''))
  for (const r of body) console.log(r.map((c, i) => pad(c, w[i])).join(''))
}

async function main() {
  if (!existsSync(EVAL_DIR)) {
    console.log(`평가 자료가 없습니다: ${EVAL_DIR}\n먼저 npm run eval:add 로 검수한 시험을 기준으로 저장하세요.`)
    return
  }
  const cases = readdirSync(EVAL_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(EVAL_DIR, d.name, 'gold.json')) && (!filter.length || filter.some(f => d.name.includes(f))))
    .map(d => d.name).sort()
  if (!cases.length) { console.log('평가할 시험지가 없습니다.'); return }

  const report: Report = { at: new Date().toISOString(), cases: {} }
  for (const name of cases) {
    const dir = join(EVAL_DIR, name)
    const gold: Gold = JSON.parse(readFileSync(join(dir, 'gold.json'), 'utf8'))
    const format = extOf(gold.exam)
    process.stdout.write(`${pad(name, 36)} `)
    try {
      const got = await runExam(join(dir, gold.exam), gold.key ? join(dir, gold.key) : undefined)
      const s = scoreCase(gold, got)
      report.cases[name] = { ...s, format, checked: gold.checked, ms: got.ms, questions: got.questions.length }
      console.log(`${pct(s.tally.found)} 찾음, 정답 ${pct(s.tally.answer)}  ${(got.ms / 1000).toFixed(1)}초${gold.checked ? '' : '  (임시 기준)'}`)
    } catch (e) {
      report.cases[name] = { tally: emptyTally(), extra: 0, errors: [], format, checked: gold.checked, ms: 0, questions: 0, failed: (e as Error).message }
      console.log(`실패: ${(e as Error).message}`)
    }
  }

  // 형식별 표: 사람이 검수한 기준과 임시 기준을 따로 센다
  for (const checked of [true, false]) {
    const list = Object.values(report.cases).filter(c => c.checked === checked)
    if (!list.length) continue
    console.log(`\n${checked ? '■ 검수한 기준 (맞힌 비율)' : '■ 임시 기준 (앱 결과를 기준으로 저장한 것: 바뀐 곳만 알 수 있음)'}`)
    const by = new Map<string, { n: number; t: Tally }>()
    const all = { n: 0, t: emptyTally() }
    for (const c of list) {
      const g = by.get(c.format) ?? { n: 0, t: emptyTally() }
      g.n++; addTally(g.t, c.tally); by.set(c.format, g)
      all.n++; addTally(all.t, c.tally)
    }
    table([...[...by].sort().map(([f, g]) => [f, g.n, g.t] as [string, number, Tally]), ['전체', all.n, all.t]])
  }

  // 지난번과 비교
  const reports = join(EVAL_DIR, 'reports')
  mkdirSync(reports, { recursive: true })
  const lastPath = join(reports, 'last.json')
  if (existsSync(lastPath) && !filter.length) {
    const last: Report = JSON.parse(readFileSync(lastPath, 'utf8'))
    const changes: string[] = []
    for (const [name, c] of Object.entries(report.cases)) {
      const p = last.cases[name]
      if (!p) { changes.push(`새로 추가: ${name}`); continue }
      for (const f of FIELDS) {
        if (c.tally[f].ok !== p.tally[f].ok || c.tally[f].all !== p.tally[f].all) changes.push(`${name} ${FIELD_LABEL[f]}: ${p.tally[f].ok}/${p.tally[f].all} → ${c.tally[f].ok}/${c.tally[f].all}`)
      }
    }
    console.log(`\n■ 지난번(${last.at.slice(0, 16).replace('T', ' ')})과 비교`)
    console.log(changes.length ? changes.map(s => '  ' + s).join('\n') : '  달라진 곳 없음')
  }

  // 틀린 곳
  console.log('\n■ 틀린 곳' + (detail ? '' : ' (시험지마다 5개까지, 모두 보려면 --detail)'))
  for (const [name, c] of Object.entries(report.cases)) {
    if (c.failed) { console.log(`  ${name}: 실패 - ${c.failed}`); continue }
    if (!c.errors.length) continue
    console.log(`  ${name}`)
    for (const e of detail ? c.errors : c.errors.slice(0, 5)) console.log(`    - ${e}`)
    if (!detail && c.errors.length > 5) console.log(`    … ${c.errors.length - 5}개 더`)
  }

  if (!filter.length) {
    writeFileSync(lastPath, JSON.stringify(report, null, 1))
    writeFileSync(join(reports, report.at.slice(0, 19).replace(/[:T]/g, '-') + '.json'), JSON.stringify(report, null, 1))
  }
}

await main()
