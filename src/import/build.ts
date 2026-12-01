// 읽은 문서 → 시험(문항·지문·쪽 그림) 만들기, 문항 그림 잘라내기
import type { Exam, ImageRef, Passage, Question, Region } from '../../shared/types.ts'
import { api } from '../api.ts'
import { applyKey, matchKey, parseKeyLines, parseKeyTable, type KeyMap } from './answerkey.ts'
import { type Detected, detect } from './detect.ts'
import { type Caps, type LoadedDoc, type Progress, extOf, loadDocument, pdfDocument, sheetAsPages, toBlob } from './load.ts'
import { type MergeOutcome, mergeDrafts } from './merge.ts'
import { buildRows, segment, trimRegion, type SegmentOptions, type SegmentResult } from './segment.ts'
import { bankToQuestions, blocksFromHtml, blocksFromText, blocksToQuestions, fillPoints, looksLikeBank, uid } from './textmode.ts'

// ---------- 원본 글자 구조 ----------
const STRUCT = new Set(['hwp', 'hwpx', 'docx', 'pptx', 'xlsx'])

/** 원본 문서(한글·워드·파워포인트·엑셀)의 글자 구조에서 문항 초안을 찾는다. 못 읽으면 null (쪽 그림만으로 진행) */
export async function readStructure(file: File, caps: Caps): Promise<Detected | null> {
  const ext = extOf(file.name)
  if (!STRUCT.has(ext) || (ext === 'hwp' && !caps.hwp)) return null
  try { return detect(await api.parse(file, ext)) } catch (e) { console.warn('원본 글자 구조를 읽지 못함', e); return null }
}

/** 슬라이드 한 장 전체(여백 제외)를 문항 그림 자리로 */
function slideRegions(doc: LoadedDoc, det: Detected | null) {
  if (det?.mode !== 'slides' || !doc.pages.length) return undefined
  return (slide: number): Region | null => {
    const p = doc.pages[slide]?.data
    return p ? trimRegion(p, slide, 0, 0, p.w, p.h, 6) : null
  }
}

// ---------- 문항 그림 ----------
export type PageSource = (index: number) => Promise<ImageBitmap>

const MARGIN = 14
/** 여러 조각을 위에서 아래로 이어 붙인 한 장의 그림 */
export async function cropRegions(regions: Region[], page: PageSource): Promise<{ blob: Blob; w: number; h: number } | null> {
  if (!regions.length) return null
  const parts: { bmp: ImageBitmap; sx: number; sy: number; sw: number; sh: number }[] = []
  for (const r of regions) {
    const bmp = await page(r.page)
    parts.push({ bmp, sx: Math.round(r.x * bmp.width), sy: Math.round(r.y * bmp.height), sw: Math.max(1, Math.round(r.w * bmp.width)), sh: Math.max(1, Math.round(r.h * bmp.height)) })
  }
  const w = Math.max(...parts.map(p => p.sw)) + MARGIN * 2, h = parts.reduce((n, p) => n + p.sh, 0) + MARGIN * 2
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  let y = MARGIN
  for (const p of parts) { ctx.drawImage(p.bmp, p.sx, p.sy, p.sw, p.sh, MARGIN, y, p.sw, p.sh); y += p.sh }
  return { blob: await toBlob(c), w, h }
}

export async function cropAndUpload(regions: Region[], page: PageSource, examId: string): Promise<ImageRef | undefined> {
  const c = await cropRegions(regions, page)
  if (!c) return undefined
  const { id } = await api.upload(c.blob, 'crop', examId)
  return { id, w: c.w, h: c.h }
}

/** 서버에 저장된 쪽 그림에서 읽기 (가까운 몇 쪽만 기억) */
export function serverPages(exam: Pick<Exam, 'pages'>): PageSource {
  const cache = new Map<number, Promise<ImageBitmap>>()
  return i => {
    if (!cache.has(i)) {
      if (cache.size > 4) cache.delete(cache.keys().next().value!)
      cache.set(i, fetch(`/api/files/${exam.pages[i].id}`).then(r => r.blob()).then(b => createImageBitmap(b)))
    }
    return cache.get(i)!
  }
}

// ---------- 시험 만들기 ----------
/** 쪽 그림에서 찾은 영역 + (있으면) 원본 글자 구조의 문항 초안 → 문항 */
export function fromSegments(r: SegmentResult, det: Detected | null = null, slideRegion?: (slide: number) => Region | null, cleaned = false): { questions: Question[]; passages: Passage[]; merge: MergeOutcome } {
  const passages: Passage[] = r.passages.map(p => ({ id: uid(), label: p.label, regions: p.regions, text: p.text }))
  const key = r.key.size || !det ? r.key : det.key
  const found = r.questions.map((f, i) => {
    let q: Question = {
      id: uid(), no: f.no, type: f.type, points: f.points ?? 0, choices: f.choices, answer: {}, regions: f.regions, text: f.text,
      passageId: f.passage !== null ? passages[f.passage]?.id : undefined, flags: f.flags,
    }
    const v = f.key ?? matchKey(key, q, i, r.questions.length)
    if (v) q = applyKey(q, v)
    return q
  })
  // 슬라이드는 종이처럼 나누면 선지 번호를 문항으로 잘못 잡는다: 한 장 = 한 문항으로 만든다
  const merge = det?.mode === 'slides' && slideRegion && det.questions.length
    ? mergeDrafts({ questions: [], passages: [] }, det, slideRegion, { cleaned })
    : mergeDrafts({ questions: found, passages }, det, slideRegion, { cleaned })
  fillPoints(merge.questions)
  return { questions: merge.questions, passages: merge.passages, merge }
}

const hasKey = (q: Question) => !!(q.answer.correct || q.answer.blanks || q.answer.model)

export interface ImportOutcome { exam: Exam; via: LoadedDoc['via']; keyCount: number; note?: string }

/** 이 PC의 프로그램으로 학생용 원본을 PDF로 만들 수 있는 형식인지 */
function canClean(ext: string, caps: Caps) {
  return ext === 'hwp' || ext === 'hwpx' ? caps.hwp : ext === 'docx' ? caps.word || caps.hwp : ext === 'pptx' ? !!caps.ppt : false
}

export async function importExam(files: { exam: File; key?: File | null }, caps: Caps, progress: Progress): Promise<ImportOutcome> {
  // 원본 글자 구조를 먼저 읽는다 (한글 파일은 서버가 이때 한 번 열어 PDF도 함께 만들어 둔다)
  const ext = extOf(files.exam.name)
  const structure = readStructure(files.exam, caps)
  const first = await structure
  // 교사용 원본(정답 표시가 있음)이면 표시를 지운 학생용 원본으로 쪽 그림과 인쇄용 PDF를 만든다
  let doc: LoadedDoc | null = null
  let cleaned = false
  if (first?.edits.length && canClean(ext, caps)) {
    try {
      progress('정답 표시를 지운 학생용 그림을 만드는 중 (몇 초 걸립니다)')
      doc = await pdfDocument(files.exam, await api.clean(files.exam, ext, first.edits), progress)
      cleaned = true
    } catch (e) { console.warn('학생용 원본을 만들지 못해 원본 그대로 씀', e) }
  }
  doc ??= await loadDocument(files.exam, progress, caps)
  let questions: Question[] = [], passages: Passage[] = []
  let note: string | undefined
  let bank = false
  if (doc.via === 'sheet') {
    const sheet = doc.sheets!.find(s => looksLikeBank(s.rows) >= 0)
    if (sheet) { questions = bankToQuestions(sheet.rows); bank = true }
    else if (caps.excel) doc = await sheetAsPages(doc, progress)
  }
  progress('문항을 나누는 중')
  const det = bank ? null : await structure
  await new Promise(r => setTimeout(r))
  if (bank) { /* 문제은행 표는 위에서 끝났다 */ }
  else if (doc.pages.length) {
    const r = fromSegments(segment(doc.pages.map(p => p.data)), det, slideRegions(doc, det), cleaned)
    questions = r.questions
    passages = r.passages
    if (cleaned) note = `교사용 파일에서 정답 ${questions.filter(hasKey).length}개를 읽고, 학생에게 보일 그림과 인쇄용 PDF에서는 정답 표시를 지웠습니다.`
    else if (r.merge.shown) note = `원본에 표시된 정답을 읽었습니다. 다만 문제 그림 ${r.merge.shown}개에 정답 표시(빨간 글씨·밑줄 등)가 보입니다. 학생용 파일을 문제지로, 이 파일을 정답 파일로 올리면 학생에게 보이지 않습니다.`
    else if (!questions.length) note = doc.pages.some(p => p.data.items.length)
      ? '문항 번호를 찾지 못했습니다. 시험지 위에서 문항을 끌어서 지정해 주세요.'
      : '글자 정보가 없는 스캔·사진입니다. 시험지 위에서 문항을 끌어서 지정해 주세요.'
  } else if (det?.questions.length) {
    // 쪽 그림을 만들 수 없는 PC: 원본 글자로 문항을 만든다
    const r = mergeDrafts({ questions: [], passages: [] }, det)
    questions = r.questions
    passages = r.passages
    fillPoints(questions)
    note = doc.via === 'struct'
      ? '이 PC에 PowerPoint가 없어 슬라이드 글자만 읽었습니다. 그림이 필요한 문항은 직접 확인해 주세요.'
      : '이 PC에 변환 프로그램이 없어 원본 글자로 문항을 만들었습니다. 종이 모양 그대로 쓰려면 PDF로 저장해서 올려 주세요.'
  } else if (doc.via === 'text') {
    const r = blocksToQuestions(blocksFromHtml(doc.html!))
    questions = r.questions
    passages = r.passages
    note = '이 PC에 Word가 없어 글자와 그림만 읽었습니다. 종이 모양 그대로 쓰려면 PDF로 저장해서 올려 주세요.'
  } else if (doc.via === 'sheet') {
    throw new Error('문제·정답 머리줄이 있는 문제은행 표를 찾지 못했습니다. 첫 줄에 "문제", "정답", "보기1"… 을 넣거나 PDF로 저장해서 올려 주세요.')
  } else if (doc.via === 'struct') {
    throw new Error('슬라이드에서 문항을 찾지 못했습니다. PDF로 저장해서 올려 주세요.')
  }
  let keyCount = questions.filter(hasKey).length
  if (files.key) {
    progress('정답 파일을 읽는 중')
    const key = await readKeyFile(files.key, caps, progress)
    const r = mergeKey(questions, key)
    questions = r.questions
    keyCount = r.matched
    if (!r.matched) note = '정답 파일에서 문항과 맞는 정답을 찾지 못했습니다. 문항 화면에서 직접 표시해 주세요.'
  }

  progress('시험을 저장하는 중')
  const exam = await api.createExam({ title: doc.name, sourceName: files.exam.name })
  const [source, pdf] = await Promise.all([
    api.upload(files.exam, 'source', exam.id, files.exam.name),
    doc.pdf && doc.via !== 'pdf' ? api.upload(new Blob([doc.pdf as BlobPart], { type: 'application/pdf' }), 'pdf', exam.id) : null,
  ])
  const pages: ImageRef[] = []
  for (const [i, p] of doc.pages.entries()) {
    progress(`쪽 그림을 저장하는 중 (${i + 1}/${doc.pages.length})`, i / doc.pages.length)
    const { id } = await api.upload(p.blob, 'page', exam.id)
    pages.push({ id, w: p.w, h: p.h })
  }
  const src: PageSource = cached(i => createImageBitmap(doc.pages[i].blob))
  const todo = [...passages, ...questions].filter(x => x.regions.length)
  for (const [i, x] of todo.entries()) {
    progress(`문항 그림을 자르는 중 (${i + 1}/${todo.length})`, i / todo.length)
    x.image = await cropAndUpload(x.regions, src, exam.id)
  }
  const saved = await api.saveExam(exam.id, { questions, passages, pages, sourceId: source.id, pdfId: doc.via === 'pdf' ? source.id : pdf?.id, cleaned: cleaned || undefined })
  return { exam: saved.exam, via: doc.via, keyCount, note }
}

export async function importText(title: string, text: string): Promise<Exam> {
  const r = blocksToQuestions(blocksFromText(text))
  if (!r.questions.length) throw new Error('"1. 문제" 처럼 번호로 시작하는 문항을 찾지 못했습니다.')
  return api.createExam({ title: title || '붙여넣은 시험', sourceName: '붙여넣은 글', questions: r.questions, passages: r.passages })
}

function cached(load: PageSource): PageSource {
  const m = new Map<number, Promise<ImageBitmap>>()
  return i => {
    if (!m.has(i)) {
      if (m.size > 3) { const k = m.keys().next().value!; m.get(k)!.then(b => b.close()); m.delete(k) }
      m.set(i, load(i))
    }
    return m.get(i)!
  }
}

// ---------- 정답 ----------
export async function readKeyFile(file: File, caps: Caps, progress: Progress): Promise<KeyMap> {
  // 교사용 원본(빨간 정답·밑줄·답 칸·발표자 노트·"정답:" 줄)이면 글자 구조에서 바로 읽는다
  const det = await readStructure(file, caps)
  if (det) {
    const map: KeyMap = new Map(det.key)
    for (const d of det.questions) if (d.answer) map.set(d.no, { raw: d.answer, points: d.points ?? undefined, explain: d.explain })
    if (map.size) return map
  }
  const doc = await loadDocument(file, progress, caps)
  if (doc.via === 'sheet') {
    for (const s of doc.sheets!) {
      const k = parseKeyTable(s.rows)
      if (k.size) return k
    }
    return parseKeyLines(doc.sheets!.flatMap(s => s.rows.map(r => r.join(' '))))
  }
  if (doc.via === 'text') return parseKeyLines(blocksFromHtml(doc.html!).map(b => b.text))
  // 문제지와 같은 모양의 정답지(문제 | 답 표, 문항 아래 정답)라면 그대로 읽는다
  const seg = segment(doc.pages.map(p => p.data))
  if (seg.key.size >= 1 && seg.questions.length) return seg.key
  // 정답표·이원목적분류표: 칸 위치로 표를 되살린다
  const table: string[][] = [], lines: string[] = []
  doc.pages.forEach((p, i) => {
    for (const row of buildRows(p.data.items, i)) {
      lines.push(row.text)
      const cells = row.segs.map(s => p.data.items.filter(it => it.x >= s.x0 - 0.5 && it.x + it.w <= s.x1 + 0.5 && it.y + it.h / 2 >= row.y0 - 1 && it.y + it.h / 2 <= row.y1 + 1).sort((a, b) => a.x - b.x).map(it => it.s).join('').trim())
      table.push(cells)
    }
  })
  const t = parseKeyTable(table)
  return t.size ? t : parseKeyLines(lines)
}

export function readKeyText(text: string): KeyMap {
  const rows = text.split(/\r?\n/)
  if (rows.some(r => r.includes('\t'))) {
    const t = parseKeyTable(rows.map(r => r.split('\t')))
    if (t.size) return t
  }
  return parseKeyLines(rows.map(r => r.replace(/\t/g, ' ')))
}

export function mergeKey(questions: Question[], key: KeyMap): { questions: Question[]; matched: number } {
  let matched = 0
  const next = questions.map((q, i) => {
    const v = matchKey(key, q, i, questions.length)
    if (!v) return q
    matched++
    return applyKey(q, v)
  })
  return { questions: next, matched }
}

export function resegment(doc: LoadedDoc, opt: SegmentOptions, det: Detected | null = null, cleaned = false) {
  return fromSegments(segment(doc.pages.map(p => p.data), opt), det, slideRegions(doc, det), cleaned)
}
