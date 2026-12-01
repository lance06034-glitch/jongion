// 시험지 → 문항 분리, 정답 읽기
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { segment, readQuestionText } from '../src/import/segment.ts'
import { applyKey, parseKeyLines, parseKeyTable, splitBlanks } from '../src/import/answerkey.ts'
import { bankToQuestions, blocksFromText, blocksToQuestions } from '../src/import/textmode.ts'
import { loadPdf } from './pdf-node.ts'
import type { Question } from '../shared/types.ts'

const fixture = (n: string) => join(import.meta.dirname, 'fixtures', n)
const ALL = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '서답형 1', '서답형 2', '서술형 3']

for (const name of ['two-column-word.pdf', 'two-column-hancom.pdf']) {
  test(`2단 시험지: ${name}`, async () => {
    const { pages } = await loadPdf(fixture(name))
    const r = segment(pages)
    assert.equal(r.columns, 2)
    assert.deepEqual(r.questions.map(q => q.no), ALL)
    assert.deepEqual(r.questions.map(q => q.points), [4, 5, 4, 4, 5, 4, 4, 5, 3, 4, 4, 4, 6, 6, 10])
    assert.deepEqual(r.questions.map(q => q.type), [...Array(8).fill('choice'), 'ox', 'choice', 'choice', 'choice', 'short', 'short', 'essay'])
    assert.equal(r.passages.length, 1)
    assert.deepEqual(r.questions.filter(q => q.passage === 0).map(q => q.no), ['4', '5'])
    assert.ok(r.questions.every(q => q.regions.length > 0))
    // 같은 쪽의 영역끼리 겹치지 않는다
    const all = [...r.questions, ...r.passages].flatMap(q => q.regions)
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j]
      if (a.page !== b.page) continue
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      assert.ok(w <= 0.002 || h <= 0.002, `겹침 ${JSON.stringify([a, b])}`)
    }
  })
}
test('문제 | 답란 표: 왼쪽은 문항, 오른쪽은 정답', async () => {
  const { pages } = await loadPdf(fixture('table-answers.pdf'))
  const r = segment(pages)
  assert.equal(r.layout, 'table')
  assert.deepEqual(r.questions.map(q => q.no), ['1', '2', '3', '4', '5'])
  assert.equal(r.key.get('2')!.raw, '대류')
  assert.equal(r.key.get('4')!.raw, '가\n나')
  assert.ok(r.questions.every(q => q.regions.length === 1 && q.regions[0].x + q.regions[0].w < 0.62), '답란은 문항 그림에 들어가지 않는다')
})

test('유형·배점 읽기', () => {
  assert.deepEqual(readQuestionText('옳은 것은? [3.5점]\n① 가 ② 나 ③ 다 ④ 라').points, 3.5)
  assert.equal(readQuestionText('옳은 것은?\n① 가 ② 나 ③ 다 ④ 라').choices, 4)
  assert.equal(readQuestionText('맞으면 O, 틀리면 X').type, 'ox')
  assert.equal(readQuestionText('이 공법의 명칭을 쓰시오').type, 'short')
  assert.equal(readQuestionText('까닭을 서술하시오').type, 'essay')
  assert.equal(readQuestionText('장점을 3가지 쓰시오').type, 'essay')
})

test('정답 글 읽기', () => {
  const a = parseKeyLines(['1. ③  2. ①  3. ⑤', '4) ②,④', '서답형 1. 2 g/cm³', '서술형 2. 비열이', '작기 때문이다'])
  assert.deepEqual([...a].map(([k, v]) => [k, v.raw]), [['1', '③'], ['2', '①'], ['3', '⑤'], ['4', '②,④'], ['서답형 1', '2 g/cm³'], ['서술형 2', '비열이\n작기 때문이다']])
  const b = parseKeyLines(['문항 1 2 3 4 5', '정답 3 1 2 5 4'])
  assert.deepEqual([...b.values()].map(v => v.raw), ['3', '1', '2', '5', '4'])
  assert.equal(parseKeyLines(['③①②④⑤']).get('5')!.raw, '⑤')
})
test('정답 표 읽기: 세로, 가로, 옆으로 되풀이', () => {
  const t = parseKeyTable([['문항정보표'], ['문항번호', '내용 영역', '난이도', '정답', '배점'], ['1', '운동', '하', '②', '4'], ['서답형 1', '열', '상', '전도 | 열전도', '6점']])
  assert.deepEqual(t.get('서답형 1'), { raw: '전도 | 열전도', points: 6, level: '상', area: '열' })
  const h = parseKeyTable([['문항', '1', '2', '3'], ['정답', '4', '1', '2'], ['배점', '3', '4', '5']])
  assert.deepEqual(h.get('3'), { raw: '2', points: 5 })
  const r = parseKeyTable([['번호', '정답', '번호', '정답'], ['1', '3', '3', '5'], ['2', '4', '4', '1']])
  assert.deepEqual([...r].map(([k, v]) => k + v.raw).sort(), ['13', '24', '35', '41'])
})
test('정답 적용: 유형을 정답에 맞춘다', () => {
  const q = (o: Partial<Question>): Question => ({ id: 'q', no: '1', type: 'choice', points: 4, choices: 5, answer: {}, regions: [], text: '', ...o })
  assert.deepEqual(applyKey(q({}), { raw: '③, ⑤' }).answer.correct, [3, 5])
  assert.deepEqual(applyKey(q({ type: 'short', choices: 0 }), { raw: 'X' }).answer.correct, [2])
  assert.equal(applyKey(q({ type: 'short', choices: 0, text: '( )은 ( )이다' }), { raw: '1tf 1/6' }).answer.blanks!.length, 2)
  assert.equal(applyKey(q({ type: 'short', choices: 0 }), { raw: '발주자의 대리인으로 실시설계부터 시공단계까지 관리하는 방식이다' }).type, 'essay')
  assert.equal(applyKey(q({ text: '① 가 ② 나' }), { raw: '해설 참조' }).type, 'choice')
  assert.deepEqual(splitBlanks('급열양생, 단열양생\n5MPa'), [['급열양생'], ['단열양생'], ['5MPa']])
})
test('엑셀 문제은행', () => {
  const qs = bankToQuestions([['번호', '문제', '보기1', '보기2', '보기3', '정답', '배점', '해설'], ['1', '수도는?', '서울', '부산', '대구', '1', '5', ''], ['2', '이유를 서술하시오.', '', '', '', '모범', '10', ''], ['3', '단위는?', 'm', 'kg', 's', 'kg', '5', '']])
  assert.deepEqual(qs.map(q => [q.type, q.points, q.answer.correct?.[0] ?? q.answer.model]), [['choice', 5, 1], ['essay', 10, '모범'], ['choice', 5, 2]])
})
test('붙여넣은 글', () => {
  const r = blocksToQuestions(blocksFromText('[1~2] 다음을 읽고 답하시오.\n지문입니다.\n1. 옳은 것은? [4점]\n① 가\n② 나\n정답: ②\n해설: 나이므로\n2. 명칭을 쓰시오.\n정답: 보\n3. <b>꺾쇠</b> 확인\n① 1 ② 2'))
  assert.deepEqual(r.questions.map(q => q.no), ['1', '2', '3'])
  assert.deepEqual(r.questions[0].answer.correct, [2])
  assert.equal(r.questions[0].explain, '나이므로')
  assert.equal(r.questions[0].passageId, r.passages[0].id)
  assert.equal(r.questions[2].passageId, undefined)
  assert.ok(r.questions[2].html!.includes('&lt;b&gt;'))
})
