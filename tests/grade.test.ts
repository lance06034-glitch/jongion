import test from 'node:test'
import assert from 'node:assert/strict'
import { gradeAll, gradeOne, shuffledOrder, textMatches, toStudentQuestion } from '../shared/grade.ts'
import type { Question } from '../shared/types.ts'

const q = (o: Partial<Question>): Question => ({ id: 'q', no: '1', type: 'choice', points: 4, choices: 5, answer: {}, regions: [], text: '', ...o })

test('선택형: 복수 정답을 모두 골라야 맞는다', () => {
  const m = q({ answer: { correct: [3, 5] } })
  assert.equal(gradeOne(m, { c: [5, 3] }).state, 'correct')
  assert.equal(gradeOne(m, { c: [3] }).state, 'wrong')
  assert.equal(gradeOne(m, { c: [3, 4, 5] }).state, 'wrong')
})
test('선택형: 하나만 골라도 인정, 모두 정답', () => {
  const m = q({ answer: { correct: [2, 4], rule: 'any' } })
  assert.equal(gradeOne(m, { c: [4] }).score, 4)
  assert.equal(gradeOne(m, { c: [1] }).score, 0)
  assert.equal(gradeOne(q({ answer: { rule: 'bonus' } }), undefined).score, 4)
})
test('무응답과 정답 미입력을 구분한다', () => {
  assert.equal(gradeOne(q({ answer: { correct: [1] } }), { c: [] }).state, 'blank')
  assert.equal(gradeOne(q({ answer: {} }), { c: [1] }).state, 'pending')
})
test('단답형: 띄어쓰기·대소문자·숫자 표기 차이를 무시한다', () => {
  assert.ok(textMatches(' SPS 공법 ', 'sps공법'))
  assert.ok(textMatches('５ MPa', '5Mpa'))
  assert.ok(textMatches('2.0', '2'))
  assert.ok(textMatches('1,000', '1000'))
  assert.ok(!textMatches('', ''))
  assert.ok(!textMatches('전도율', '전도'))
})
test('단답형: 빈칸별 부분 점수와 순서 무관', () => {
  const m = q({ type: 'short', points: 6, answer: { blanks: [['급열양생'], ['단열양생'], ['5MPa', '5메가파스칼']] } })
  assert.equal(gradeOne(m, { t: ['급열 양생', '단열양생', '5 메가파스칼'] }).score, 6)
  assert.equal(gradeOne(m, { t: ['단열양생', '급열양생', '5MPa'] }).score, 2)
  assert.equal(gradeOne({ ...m, answer: { ...m.answer, anyOrder: true } }, { t: ['단열양생', '급열양생', '5MPa'] }).score, 6)
})
test('손으로 준 점수는 다시 채점해도 유지되고 배점을 넘지 않는다', () => {
  const e = { questions: [q({ id: 'a', type: 'essay', points: 5 }), q({ id: 'b', answer: { correct: [1] } })] }
  const g = gradeAll(e, { a: { t: ['글'] }, b: { c: [1] } }, { a: { score: 9, max: 10, state: 'partial', auto: false, comment: '좋아요' } })
  assert.equal(g.score, 9)
  assert.equal(g.marks.a.score, 5)
  assert.equal(g.marks.a.comment, '좋아요')
  assert.equal(g.pending, 0)
})
test('학생에게 정답이 나가지 않는다', () => {
  const s = JSON.stringify(toStudentQuestion(q({ text: '비밀', answer: { correct: [2], model: '비밀', blanks: [['비밀']] }, explain: '비밀' })))
  assert.ok(!s.includes('비밀') && !s.includes('correct'))
})
test('문항 섞기: 같은 지문 문항은 붙어 있다', () => {
  const qs = ['1', '2', '3', '4', '5', '6'].map(n => q({ id: n, passageId: n === '3' || n === '4' ? 'p' : undefined }))
  for (const seed of ['a', 'b', 'c', 'd', 'e']) {
    const o = shuffledOrder(qs, seed)
    assert.equal(new Set(o).size, 6)
    assert.equal(o.indexOf('4'), o.indexOf('3') + 1)
  }
})
