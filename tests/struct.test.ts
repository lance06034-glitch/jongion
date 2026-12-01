// 원본 문서 구조 읽기(HWPX·DOCX·PPTX·XLSX) → 문항 찾기 → 쪽 그림 결과와 합치기
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Block, Para, StructDoc } from '../shared/blocks.ts'
import type { Question } from '../shared/types.ts'
import { formatNumber, hwpEquationToLatex } from '../server/parse/common.ts'
import { ParseError, parseStructure } from '../server/parse/index.ts'
import { cleanDocument, validEdits } from '../server/parse/clean.ts'
import { parseXml, textOf } from '../server/parse/xml.ts'
import { detect } from '../src/import/detect.ts'
import { SHOWN_FLAG, mergeDrafts } from '../src/import/merge.ts'

const dir = new URL('./fixtures/struct/', import.meta.url)
const load = (name: string) => parseStructure(new Uint8Array(readFileSync(new URL(name, dir))), name.split('.').pop()!)
const paras = (doc: StructDoc): Para[] => {
  const out: Para[] = []
  const walk = (bs: Block[]) => { for (const b of bs) { if (b.k === 'p') out.push(b); else if (b.k === 'table') b.cells.forEach(c => walk(c.body)) } }
  walk(doc.blocks)
  return out
}
const text = (p: Para) => p.runs.map(r => r.t).join('')

test('XML: 접두어를 뗀 이름, 속성, 글자 참조를 읽는다', () => {
  const x = parseXml('<?xml version="1.0"?><w:p a:b="1"><w:t xml:space="preserve">A &amp; &#xD55C;</w:t><w:br/></w:p>')
  assert.equal(x.n, 'p')
  assert.equal(x.a['a:b'], '1')
  assert.equal(textOf(x), 'A & 한')
})

test('한글 수식과 자동 번호 글자', () => {
  assert.equal(hwpEquationToLatex('x = {-b +- sqrt {b^2 - 4ac}} over {2a}'), 'x = \\frac{-b \\pm \\sqrt{b^{2} - 4ac}}{2a}')
  assert.equal(hwpEquationToLatex('alpha TIMES 3'), '\\alpha \\times 3')
  assert.equal(formatNumber(3, 'CIRCLED_DIGIT'), '③')
  assert.equal(formatNumber(2, 'ganada'), '나')
  assert.equal(formatNumber(4, 'upperRoman'), 'IV')
})

test('HWPX: 자동 번호를 계산하고 글자색·밑줄·진하게, 표 칸 주소를 읽는다', async () => {
  const doc = await load('probe.hwpx')
  const ps = paras(doc)
  assert.deepEqual(ps.filter(p => p.label).map(p => p.label), ['1.', '2.'])
  assert.equal(ps.find(p => text(p).startsWith('정답'))!.runs[0].color, '#FF0000')
  const styled = ps.flatMap(p => p.runs).find(r => r.t.includes('② right'))!
  assert.ok(styled.b && styled.u)
  const table = doc.blocks.find(b => b.k === 'table')
  assert.ok(table && table.k === 'table' && table.rows === 2 && table.cols === 3)
  assert.ok(ps.some(p => p.img))
})

test('HWPX: 한글 수식을 LaTeX로 읽는다', async () => {
  const eq = paras(await load('native.hwpx')).flatMap(p => p.runs).find(r => r.eq)
  assert.equal(eq?.t, 'x = \\frac{-b \\pm \\sqrt{b^{2} - 4ac}}{2a}')
})

test('교사용 한글 파일: 답 칸, 빨간 단답, 빨간 선지, "정답:" 줄에서 정답을 찾는다', async () => {
  const r = detect(await load('teacher.hwpx'))
  assert.deepEqual(r.questions.map(q => [q.no, q.answer, q.from]), [
    ['1', '헌치', 'cell'], ['2', '5일', 'color'], ['3', '③', 'color'], ['4', '습윤양생', 'inline'],
  ])
  assert.deepEqual(r.questions.map(q => q.points), [5, 3, 4, 4])
  assert.deepEqual(r.questions[2].choices, ['말뚝 기초', '케이슨 기초', '트래블러폼', '온통 기초'])
  // 글로 보여 줄 때 빨간 정답은 빈칸으로 바뀌고, 인쇄면에 보이는 표시만 경고한다
  assert.ok(!r.questions[1].stem.includes('5일'))
  assert.deepEqual(r.questions.map(q => q.shown), [false, true, true, false])
  assert.ok(!r.questions[3].text.includes('습윤양생'))
})

test('워드: 자동 번호 문항, 밑줄 친 선지, 빨간 "정답:" 줄, 수식', async () => {
  const r = detect(await load('probe.docx'))
  assert.deepEqual(r.questions.map(q => q.no), ['1', '2', '3'])
  assert.equal(r.questions[0].answer, '③')
  assert.equal(r.questions[0].from, 'inline')
  assert.equal(r.questions[0].points, 4)
  assert.equal(r.questions[1].answer, '②')
  assert.equal(r.questions[1].from, 'underline')
  assert.ok(r.questions[1].equation)
  assert.ok(r.questions[2].table && r.questions[2].image === 1)
})

test('파워포인트: 슬라이드 한 장이 한 문항, 목록은 선지, 발표자 노트는 정답', async () => {
  const r = detect(await load('probe.pptx'))
  assert.equal(r.mode, 'slides')
  assert.deepEqual(r.questions.map(q => [q.no, q.slide, q.answer ?? null]), [['1', 0, '2'], ['2', 1, 'O'], ['3', 2, 'beam'], ['4', 3, null]])
  assert.deepEqual(r.questions[0].choices, ['choice A', 'choice B', 'choice C', 'choice D'])
  assert.ok(r.questions[0].shown) // 빨간 선지가 슬라이드에 보인다
  assert.equal(r.questions[1].image, 1)
})

test('엑셀: 병합 칸, 칸 메모, 칸에 붙은 그림, 서식 있는 글의 색', async () => {
  const doc = await load('probe.xlsx')
  const t = doc.blocks.find(b => b.k === 'table')
  assert.ok(t && t.k === 'table')
  const at = (r: number, c: number) => t.cells.find(x => x.r === r && x.c === c)!
  assert.equal(at(2, 1).cs, 4)
  assert.deepEqual((at(1, 1).body[0] as Para).notes, ['정답 해설: 보는 수평 부재'])
  assert.equal((at(1, 5).body[0] as Para).runs[0].color, '#FF0000')
  assert.equal((at(1, 6).body[0] as Para).img, 1)
})

test('압축 파일이 아니면 알기 쉬운 오류를 낸다', async () => {
  await assert.rejects(parseStructure(new TextEncoder().encode('not a zip'), 'docx'), ParseError)
  await assert.rejects(parseStructure(new Uint8Array(4), 'hwp'), ParseError) // 한컴오피스 없이 hwp
})

const q = (no: string, extra: Partial<Question> = {}): Question => ({ id: no, no, type: 'short', points: 0, choices: 0, answer: {}, regions: [{ page: 0, x: 0, y: 0, w: 1, h: 0.1 }], text: `${no}. ...`, flags: ['문항 유형을 확인해 주세요'], ...extra })

test('합치기: 쪽 그림 문항에 원본의 선지·정답을 덧입히고, 놓친 문항은 글 문항으로 끼워 넣는다', async () => {
  const det = detect(await load('teacher.hwpx'))
  const r = mergeDrafts({ questions: [q('1'), q('3'), q('4')], passages: [] }, det)
  assert.deepEqual(r.questions.map(x => x.no), ['1', '2', '3', '4'])
  const [a, b, c, d] = r.questions
  assert.deepEqual(a.answer.blanks, [['헌치']])
  assert.ok(b.html && !b.regions.length && !b.html.includes('5일'))
  assert.equal(c.type, 'choice')
  assert.equal(c.choices, 4)
  assert.deepEqual(c.answer.correct, [3])
  assert.deepEqual(c.choiceText, ['말뚝 기초', '케이슨 기초', '트래블러폼', '온통 기초'])
  assert.ok(c.flags?.includes(SHOWN_FLAG))
  assert.ok(!c.flags?.some(f => /유형/.test(f)))
  assert.deepEqual(d.answer.blanks, [['습윤양생']])
  assert.equal(r.textOnly, 1)
  assert.equal(r.shown, 1)
})

test('합치기: 정답표와 원본 표시가 다르면 확인 표시를 남긴다', async () => {
  const det = detect(await load('teacher.hwpx'))
  const r = mergeDrafts({ questions: [q('1'), q('2'), q('3', { type: 'choice', choices: 4, answer: { correct: [2], rule: 'all' } }), q('4')], passages: [] }, det)
  assert.deepEqual(r.questions[2].answer.correct, [2])
  assert.ok(r.questions[2].flags?.some(f => f.includes('정답표가 다릅니다')))
})

test('합치기: 번호가 거의 맞지 않으면 쪽 그림 결과를 그대로 둔다', async () => {
  const det = detect(await load('teacher.hwpx'))
  const layout = { questions: [q('7'), q('8'), q('9')], passages: [] }
  assert.equal(mergeDrafts(layout, det).questions, layout.questions)
})

test('합치기: 슬라이드는 슬라이드 한 장을 문항 그림 자리로 쓴다', async () => {
  const det = detect(await load('probe.pptx'))
  const r = mergeDrafts({ questions: [], passages: [] }, det, s => ({ page: s, x: 0.05, y: 0.05, w: 0.9, h: 0.9 }))
  assert.deepEqual(r.questions.map(x => [x.type, x.regions[0].page]), [['choice', 0], ['ox', 1], ['short', 2], ['short', 3]])
  assert.deepEqual(r.questions[0].answer.correct, [2])
  assert.deepEqual(r.questions[1].answer.correct, [1])
  assert.deepEqual(r.questions[2].answer.blanks, [['beam']])
})

// ---------- 학생용 원본 ----------
const styledRuns = (doc: StructDoc) => paras(doc).flatMap(p => p.runs).filter(r => r.t.trim())

test('학생용 원본(한글): 답 칸·빨간 단답·"정답:" 줄은 흰 글씨로, 빨간 선지는 검정으로 바꾸고 나머지는 그대로 둔다', async () => {
  const src = new Uint8Array(readFileSync(new URL('teacher.hwpx', dir)))
  const det = detect(await parseStructure(src, 'hwpx'))
  const r = cleanDocument(src, 'hwpx', det.edits)
  assert.equal(r.applied, 4)
  assert.equal(r.skipped, 0)
  const after = await parseStructure(r.bytes, 'hwpx')
  const runs = styledRuns(after)
  const color = (t: string) => runs.find(x => x.t.includes(t))?.color
  assert.equal(color('헌치'), '#FFFFFF')
  assert.equal(color('5일'), '#FFFFFF')
  assert.equal(color('정답: 습윤양생'), '#FFFFFF')
  assert.equal(color('③ 트래블러폼'), undefined)
  // 글자와 줄 수는 그대로라 종이 모양이 바뀌지 않는다
  assert.deepEqual(paras(after).map(text), paras(await parseStructure(src, 'hwpx')).map(text))
  // 다시 읽으면 보이는 정답 표시가 없다 (답 칸·"정답:" 줄은 글자가 남아 있어 읽힌다)
  const again = detect(after)
  assert.ok(again.questions.every(q => !q.shown))
})

test('학생용 원본(워드): 밑줄·진하게 친 정답 선지에서 두 모양을 모두 지운다', async () => {
  const src = new Uint8Array(readFileSync(new URL('probe.docx', dir)))
  const r = cleanDocument(src, 'docx', detect(await parseStructure(src, 'docx')).edits)
  const runs = styledRuns(await parseStructure(r.bytes, 'docx'))
  const right = runs.find(x => x.t.includes('② right'))!
  assert.ok(!right.u && !right.b)
  assert.equal(runs.find(x => x.t.includes('정답: ③'))?.color, '#FFFFFF')
  assert.ok(runs.find(x => x.t.includes('auto-numbered'))) // 다른 글은 남아 있다
})

test('학생용 원본(파워포인트): 빨간 정답 선지를 검정으로', async () => {
  const src = new Uint8Array(readFileSync(new URL('probe.pptx', dir)))
  const r = cleanDocument(src, 'pptx', detect(await parseStructure(src, 'pptx')).edits)
  assert.equal(r.applied, 1)
  const runs = styledRuns(await parseStructure(r.bytes, 'pptx'))
  assert.equal(runs.find(x => x.t === 'choice B')?.color, undefined)
  assert.equal(detect(await parseStructure(r.bytes, 'pptx')).questions[0].answer, '2') // 노트의 정답은 그대로
})

test('학생용 원본: 자리가 맞지 않거나 형식이 틀린 고칠 목록은 건너뛴다', async () => {
  const src = new Uint8Array(readFileSync(new URL('teacher.hwpx', dir)))
  assert.deepEqual(validEdits([{ ref: 'x@1', action: 'drop' }, { ref: 'a b@1', action: 'hide' }, 'x', { ref: 'Contents/section0.xml@5', action: 'hide' }]), [{ ref: 'Contents/section0.xml@5', action: 'hide' }])
  const r = cleanDocument(src, 'hwpx', [{ ref: 'Contents/section0.xml@5', action: 'hide' }, { ref: 'nope.xml@1', action: 'hide' }])
  assert.equal(r.applied, 0)
  assert.equal(r.skipped, 2)
})
