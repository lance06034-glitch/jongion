// 평가 기준 저장
//   npm run eval:add                         앱에 있는 시험 목록 보기
//   npm run eval:add -- 3                    목록의 3번 시험(검수 화면에서 고친 결과)을 기준으로 저장
//   npm run eval:add -- 기말                 이름에 "기말"이 든 시험을 기준으로 저장
//   npm run eval:add -- --draft 시험지.hwp [정답.hwp]
//                                            앱 결과를 임시 기준으로 저장 (나중에 검수한 기준으로 바꾸세요)
// 시험지·정답 파일과 기준(gold.json)은 eval-data/에 들어가며 git에 올라가지 않는다.
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Exam } from '../../shared/types.ts'
import { extOf, runExam } from './pipeline.ts'
import { EVAL_DIR_PATH } from './paths.ts'
import { goldFrom } from './score.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const DATA = process.env.JONGION_DATA ?? join(ROOT, 'data')
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 40)

function caseDir(title: string) {
  mkdirSync(EVAL_DIR_PATH, { recursive: true })
  let name = safe(title) || '시험'
  for (let i = 2; existsSync(join(EVAL_DIR_PATH, name)); i++) name = `${safe(title)} (${i})`
  const dir = join(EVAL_DIR_PATH, name)
  mkdirSync(dir)
  return { dir, name }
}

function listExams(): Exam[] {
  const file = join(DATA, 'jongion.db')
  if (!existsSync(file)) throw new Error(`앱 자료가 없습니다: ${file}`)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return (db.prepare('SELECT data FROM exams ORDER BY updated_at DESC').all() as { data: string }[]).map(r => JSON.parse(r.data) as Exam)
  } finally { db.close() }
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--draft') {
    let [exam, key]: (string | undefined)[] = args.slice(1)
    // 숫자면 앱 목록의 그 시험 원본(과 정답 파일)으로 임시 기준을 만든다
    if (/^\d+$/.test(exam ?? '')) {
      const e = listExams()[Number(exam) - 1]
      if (!e?.sourceId) throw new Error('그런 시험이 없거나 원본 파일이 없습니다.')
      const files = join(DATA, 'files')
      const tmp = join(EVAL_DIR_PATH, '.tmp')
      mkdirSync(tmp, { recursive: true })
      exam = join(tmp, e.sourceName)
      copyFileSync(join(files, e.sourceId), exam)
      key = e.keyId && e.keyName && existsSync(join(files, e.keyId)) ? join(tmp, e.keyName) : undefined
      if (key) copyFileSync(join(files, e.keyId!), key)
    }
    if (!exam || !existsSync(exam)) throw new Error('시험지 파일을 찾을 수 없습니다.')
    const { dir, name } = caseDir(basename(exam).replace(/\.[^.]+$/, ''))
    const examName = `문제.${extOf(exam)}`, keyName = key ? `정답.${extOf(key)}` : undefined
    copyFileSync(exam, join(dir, examName))
    if (key) copyFileSync(key, join(dir, keyName!))
    console.log('앱과 같은 과정으로 문항을 나누는 중…')
    const got = await runExam(join(dir, examName), keyName ? join(dir, keyName) : undefined)
    const gold = goldFrom(got.questions, got.passages, { checked: false, exam: examName, key: keyName, title: basename(exam), createdAt: new Date().toISOString() })
    writeFileSync(join(dir, 'gold.json'), JSON.stringify(gold, null, 1))
    console.log(`임시 기준 저장: ${name} (${got.questions.length}문항). 앱에서 검수한 뒤 npm run eval:add 로 다시 저장하면 검수한 기준이 됩니다.`)
    return
  }

  const exams = listExams()
  if (!args.length) {
    console.log('앱에 있는 시험 (검수 화면에서 고친 결과가 기준이 됩니다)')
    exams.forEach((e, i) => console.log(`  ${String(i + 1).padStart(2)}. ${e.title}  [${e.sourceName}] ${e.questions.length}문항${e.keyName ? `, 정답 파일: ${e.keyName}` : ''}  ${new Date(e.updatedAt).toLocaleDateString('ko-KR')}`))
    console.log('\n저장: npm run eval:add -- <번호 또는 이름 일부>')
    return
  }
  const pick = /^\d+$/.test(args[0]) ? exams[Number(args[0]) - 1] : exams.find(e => e.title.includes(args[0]) || e.sourceName.includes(args[0]))
  if (!pick) throw new Error('그런 시험이 없습니다. npm run eval:add 로 목록을 보세요.')
  if (!pick.sourceId) throw new Error('원본 파일이 없는 시험입니다 (붙여넣은 글 등).')
  const files = join(DATA, 'files')
  const { dir, name } = caseDir(pick.title)
  const examName = `문제.${extOf(pick.sourceName)}`
  copyFileSync(join(files, pick.sourceId), join(dir, examName))
  let keyName: string | undefined
  if (pick.keyId && pick.keyName && existsSync(join(files, pick.keyId))) {
    keyName = `정답.${extOf(pick.keyName)}`
    copyFileSync(join(files, pick.keyId), join(dir, keyName))
  }
  const gold = goldFrom(pick.questions, pick.passages, { checked: true, exam: examName, key: keyName, title: pick.title, createdAt: new Date().toISOString() })
  writeFileSync(join(dir, 'gold.json'), JSON.stringify(gold, null, 1))
  console.log(`검수한 기준 저장: ${name} (${pick.questions.length}문항${keyName ? ', 정답 파일 포함' : ''})`)
  if (!keyName && pick.questions.some(q => q.answer.correct || q.answer.blanks)) console.log('  참고: 이 시험은 정답 파일이 보관되어 있지 않아, 평가할 때 시험지만으로 정답을 읽습니다. 정답 파일이 따로 있었다면 eval-data의 이 폴더에 넣고 gold.json의 "key"에 파일 이름을 적으세요.')
}

main().catch(e => { console.error((e as Error).message); process.exitCode = 1 }).finally(() => rmSync(join(EVAL_DIR_PATH, ".tmp"), { recursive: true, force: true }))
