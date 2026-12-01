// 원본 문서(HWPX·워드·파워포인트·엑셀)를 형식과 상관없이 같은 모양으로 읽은 결과.
// 서버가 파일을 이 블록 목록으로 바꾸고, 화면 쪽 문항 찾기 규칙(src/import/detect.ts)이 한 번만 해석한다.

/** 같은 모양이 이어지는 글 조각 */
export interface Run {
  t: string
  /** 검정·자동이 아닌 글자색 (#RRGGBB) */
  color?: string
  b?: true
  u?: true
  /** 취소선 */
  s?: true
  /** 형광펜·음영 색 */
  mark?: string
  /** 수식 (t는 LaTeX에 가까운 글) */
  eq?: true
  /** 원본 속 자리 ("압축 안 파일@글자 위치"). 학생용 원본을 만들 때 이 조각의 모양을 고친다 */
  ref?: string
}

export interface Para {
  k: 'p'
  runs: Run[]
  /** 자동 번호·글머리표로 붙은 글 ("1.", "①", "•") */
  label?: string
  /** 목록 항목 (글머리표나 번호가 붙은 문단, 파워포인트 본문 개체 틀) */
  list?: true
  /** 파워포인트 개체 틀 종류 */
  role?: 'title' | 'body'
  /** 이 문단에 붙은 그림·도형 수 */
  img?: number
  /** 메모·숨은 설명·주석 */
  notes?: string[]
}

export interface Cell { r: number; c: number; rs: number; cs: number; body: Block[] }
export interface Table { k: 'table'; rows: number; cols: number; cells: Cell[] }

/** 쪽·슬라이드·시트가 바뀌는 곳 */
export interface Break { k: 'break'; kind: 'slide' | 'sheet' | 'section'; n: number; name?: string }

/** 슬라이드 노트처럼 인쇄되지 않는 글 */
export interface Note { k: 'note'; text: string }

export type Block = Para | Table | Break | Note

/**
 * 학생용 원본을 만들 때 글 조각에 할 일
 * hide: 흰 글씨로 가림(자리는 그대로) / ink: 검정으로 / unmark: 형광펜·음영 지움 / nounder: 밑줄 지움 / nobold: 진하게 지움
 */
export type EditAction = 'hide' | 'ink' | 'unmark' | 'nounder' | 'nobold'
export interface Edit { ref: string; action: EditAction }
export const EDIT_ACTIONS: EditAction[] = ['hide', 'ink', 'unmark', 'nounder', 'nobold']

export interface StructDoc {
  format: 'hwpx' | 'docx' | 'pptx' | 'xlsx'
  blocks: Block[]
}

export const runText = (p: Para) => p.runs.map(r => r.t).join('')

/** 문단·표 안의 글을 모두 이어 붙인다 */
export function blockText(b: Block): string {
  if (b.k === 'p') return runText(b)
  if (b.k === 'table') return b.cells.map(c => c.body.map(blockText).join('\n')).join('\n')
  if (b.k === 'note') return b.text
  return ''
}
