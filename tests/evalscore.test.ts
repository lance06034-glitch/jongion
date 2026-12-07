// 인식 정확도 평가의 채점 규칙
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Passage, Question } from '../shared/types.ts'
import { goldFrom, regionIoU, sameAnswer, scoreCase } from './eval/score.ts'

const q = (no: string, extra: Partial<Question> = {}): Question => ({ id: no, no, type: 'choice', points: 4, choices: 5, answer: { correct: [2], rule: 'all' }, regions: [{ page: 0, x: 0.1, y: 0.1, w: 0.4, h: 0.2 }], text: '', ...extra })

test('정답 비교: 선택형 번호, 단답형 빈칸, 서술형 글', () => {
  assert.ok(sameAnswer({ correct: [3, 1] }, { correct: [1, 3] }))
  assert.ok(!sameAnswer({ correct: [3] }, { correct: [2] }))
  assert.ok(sameAnswer({ blanks: [['헌치', '헌취']] }, { blanks: [['헌 치']] }))
  assert.ok(!sameAnswer({ blanks: [['5일'], ['24시간']] }, { blanks: [['5일']] }))
  assert.ok(sameAnswer({ model: '재료 분리' }, { model: '재료분리' }))
})

test('그림 자리: 같은 쪽에서 겹친 비율', () => {
  const a = [{ page: 0, x: 0, y: 0, w: 1, h: 0.5 }]
  assert.equal(regionIoU(a, a), 1)
  assert.equal(regionIoU(a, [{ page: 1, x: 0, y: 0, w: 1, h: 0.5 }]), 0)
  assert.equal(Math.round(regionIoU(a, [{ page: 0, x: 0, y: 0.25, w: 1, h: 0.5 }]) * 100), 33)
})

test('채점: 항목마다 맞힌 수를 세고 틀린 곳을 알려 준다', () => {
  const passages: Passage[] = [{ id: 'p', label: '[4~5]', regions: [], text: '' }]
  const gold = goldFrom([q('1'), q('2', { answer: { correct: [4] } }), q('3', { type: 'short', choices: 0, answer: { blanks: [['보']] } }), q('4', { passageId: 'p' })], passages, { checked: true, exam: '문제.hwp' })
  const got = [q('1'), q('2'), q('3', { type: 'essay', choices: 0, answer: { model: '보' } }), q('9')]
  const s = scoreCase(gold, { questions: got, passages: [] })
  assert.deepEqual(s.tally.found, { ok: 3, all: 4 })
  assert.deepEqual(s.tally.type, { ok: 2, all: 3 })
  assert.deepEqual(s.tally.answer, { ok: 1, all: 3 })
  assert.equal(s.extra, 1)
  assert.ok(s.errors.some(e => e.startsWith('4번 문항 찾기')))
  assert.ok(s.errors.some(e => e.includes('2번 정답: 4번인데 2번')))
})
