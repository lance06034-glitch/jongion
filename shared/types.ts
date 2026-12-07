// 서버와 화면이 함께 쓰는 데이터 모양

export type QType = 'choice' | 'ox' | 'short' | 'essay'

export const QTYPE_LABEL: Record<QType, string> = { choice: '선택형', ox: 'OX', short: '단답형', essay: '서술형' }

/** 원본 시험지에서 잘라낼 위치. 쪽 크기에 대한 비율(0~1) */
export interface Region { page: number; x: number; y: number; w: number; h: number }

export interface ImageRef { id: string; w: number; h: number }

export interface AnswerKey {
  /** 선택형·OX의 정답 번호 (OX: 1=O, 2=X) */
  correct?: number[]
  /** all: 모두 맞게 골라야 정답 / any: 하나만 골라도 인정 / bonus: 모두 정답 처리 */
  rule?: 'all' | 'any' | 'bonus'
  /** 단답형: 빈칸마다 인정할 답 목록 */
  blanks?: string[][]
  /** 빈칸 순서를 바꿔 써도 인정 */
  anyOrder?: boolean
  /** 서술형 채점 참고: 모범 답안과 핵심어 */
  model?: string
  keywords?: string[]
}

export interface Question {
  id: string
  no: string
  type: QType
  points: number
  choices: number
  answer: AnswerKey
  regions: Region[]
  image?: ImageRef
  html?: string
  choiceHtml?: string[]
  /** 원본 문서에서 읽은 선지 글 (그림 문항도 함께 둔다) */
  choiceText?: string[]
  passageId?: string
  text: string
  explain?: string
  area?: string
  level?: string
  /** 자동 인식이 불확실한 항목 (검수 화면에서 표시) */
  flags?: string[]
}

export interface Passage {
  id: string
  label: string
  regions: Region[]
  image?: ImageRef
  html?: string
  text: string
}

export interface Exam {
  id: string
  title: string
  subject: string
  createdAt: number
  updatedAt: number
  sourceName: string
  sourceId?: string
  pdfId?: string
  /** 교사용 원본에서 정답 표시를 지운 학생용 원본으로 쪽 그림·인쇄용 PDF를 만들었다 */
  cleaned?: boolean
  /** 함께 올린 정답 파일 */
  keyId?: string
  keyName?: string
  pages: ImageRef[]
  questions: Question[]
  passages: Passage[]
}

export interface ExamSummary {
  id: string; title: string; subject: string; sourceName: string; updatedAt: number
  questionCount: number; totalPoints: number; missingKeys: number
  assignments: { id: string; className: string; code: string; state: AssignState; submitted: number; pending: number; size: number }[]
}

export interface Student { id: string; number: string; name: string; pin: string; key: string }
export interface ClassRoom { id: string; name: string; students: Student[] }

export type ResultDetail = 'none' | 'score' | 'marks' | 'full'
export type AssignState = 'before' | 'open' | 'closed'

export interface Assignment {
  id: string
  examId: string
  classId: string | null
  className: string
  code: string
  title: string
  online: boolean
  card: boolean
  openAt: number | null
  closeAt: number | null
  closed: boolean
  minutes: number | null
  shuffle: boolean
  requirePin: boolean
  resultDetail: ResultDetail
  resultWhen: 'now' | 'closed'
  createdAt: number
}

/** 학생이 낸 답. c: 고른 번호, t: 적은 글, p: 사진(자산 번호) */
export interface AnswerValue { c?: number[]; t?: string[]; p?: string[] }
export type Answers = Record<string, AnswerValue>

export type MarkState = 'correct' | 'partial' | 'wrong' | 'blank' | 'pending'
export interface Mark { score: number; max: number; state: MarkState; auto: boolean; comment?: string }
export type Marks = Record<string, Mark>

export type Source = 'online' | 'card' | 'omr' | 'manual'
export const SOURCE_LABEL: Record<Source, string> = { online: '온라인', card: '모바일 답안지', omr: '스캔', manual: '직접 입력' }

export interface SubmissionMeta {
  order?: string[]; leaves?: number; seconds?: Record<string, number>; warn?: string[]; scans?: string[]
}

export interface Submission {
  id: string
  assignmentId: string
  studentId: string | null
  number: string
  name: string
  source: Source
  status: 'progress' | 'submitted'
  startedAt: number
  submittedAt: number | null
  answers: Answers
  marks: Marks
  score: number
  max: number
  pending: number
  meta: SubmissionMeta
}

/** 학생 화면으로 나가는 문항: 정답이 들어 있지 않다 */
export interface StudentQuestion {
  id: string; no: string; type: QType; points: number; choices: number; multi: boolean; blanks: number
  image?: ImageRef; html?: string; choiceHtml?: string[]; passageId?: string
}

export const CIRCLED = ['', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']
