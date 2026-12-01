// 스캔·사진 속 답안지를 읽는다. 화면과 무관한 순수 함수 (시험은 tests/omr.test.ts)
import jsQRModule from 'jsqr'
import { BUBBLE, MARKER, QR_BOX, SHEET, parseOmrUrl, type OmrPage } from '../../shared/omr-layout.ts'

const jsQR = ((jsQRModule as any).default ?? jsQRModule) as (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: string }) => { data: string } | null

export interface GrayImage { w: number; h: number; data: Uint8Array }
type Pt = { x: number; y: number }
type H = number[] // 3x3, 종이(mm) → 그림(px)

export interface RowRead { qid: string; no: string; picked: number[]; dark: number[]; warn?: 'multi' | 'weak' }
export interface SheetRead {
  ok: true
  code: string
  key: string | null
  page: number
  v: string
  H: H
  number: string | null
  rows: RowRead[]
  boxes: { qid: string; no: string; ink: boolean; rect: { x: number; y: number; w: number; h: number } }[]
}
export interface SheetFail { ok: false; reason: 'markers' | 'qr' | 'layout'; code?: string; page?: number; H?: H }

// ---------- 그림 도우미 ----------
export function resize(img: GrayImage, w: number): GrayImage {
  if (img.w <= w) return img
  const s = img.w / w, h = Math.max(1, Math.round(img.h / s))
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * s), y1 = Math.max(y0 + 1, Math.min(img.h, Math.floor((y + 1) * s)))
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * s), x1 = Math.max(x0 + 1, Math.min(img.w, Math.floor((x + 1) * s)))
      let sum = 0, n = 0
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { sum += img.data[yy * img.w + xx]; n++ }
      out[y * w + x] = sum / n
    }
  }
  return { w, h, data: out }
}

/** 조명 차이를 견디는 이진화: 주변 평균보다 뚜렷이 어두운 화소 */
function binarize(img: GrayImage, ratio = 0.68): Uint8Array {
  const { w, h, data } = img
  const integral = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) { row += data[y * w + x]; integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row }
  }
  const r = Math.round(w / 14)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1)
      const sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0]
      out[y * w + x] = data[y * w + x] < (sum / ((y1 - y0) * (x1 - x0))) * ratio ? 1 : 0
    }
  }
  return out
}

interface Blob { x: number; y: number; w: number; h: number; n: number; cx: number; cy: number }
function blobs(bin: Uint8Array, w: number, h: number): Blob[] {
  const seen = new Uint8Array(w * h), out: Blob[] = []
  const stack = new Int32Array(w * h)
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || seen[i]) continue
    let top = 0, n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0
    stack[top++] = i
    seen[i] = 1
    while (top) {
      const p = stack[--top], x = p % w, y = (p / w) | 0
      n++
      sx += x
      sy += y
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (x > 0 && bin[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1 }
      if (x < w - 1 && bin[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1 }
      if (y > 0 && bin[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[top++] = p - w }
      if (y < h - 1 && bin[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[top++] = p + w }
    }
    if (n > 40) out.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, n, cx: sx / n, cy: sy / n })
  }
  return out
}

// ---------- 투영 변환 ----------
export function homography(src: Pt[], dst: Pt[]): H {
  const A: number[][] = []
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i]
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v])
  }
  for (let c = 0; c < 8; c++) {
    let p = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    ;[A[c], A[p]] = [A[p], A[c]]
    const d = A[c][c]
    if (Math.abs(d) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
    for (let k = c; k < 9; k++) A[c][k] /= d
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c]; if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k] }
  }
  return [...A.map(r => r[8]), 1]
}
export function project(H: H, x: number, y: number): Pt {
  const d = H[6] * x + H[7] * y + H[8]
  return { x: (H[0] * x + H[1] * y + H[2]) / d, y: (H[3] * x + H[4] * y + H[5]) / d }
}
function at(img: GrayImage, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y)
  if (x0 < 0 || y0 < 0 || x0 >= img.w - 1 || y0 >= img.h - 1) return 255
  const fx = x - x0, fy = y - y0, o = y0 * img.w + x0, d = img.data
  return (d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + img.w] * (1 - fx) + d[o + img.w + 1] * fx) * fy
}
const read = (img: GrayImage, H: H, x: number, y: number) => { const p = project(H, x, y); return at(img, p.x, p.y) }

/** 종이의 한 부분을 반듯하게 편 흑백 그림 */
export function flatten(img: GrayImage, H: H, r: { x: number; y: number; w: number; h: number }, pxPerMm: number): GrayImage {
  const w = Math.round(r.w * pxPerMm), h = Math.round(r.h * pxPerMm)
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = read(img, H, r.x + (x + 0.5) / pxPerMm, r.y + (y + 0.5) / pxPerMm)
  return { w, h, data }
}
export function toRgba(g: GrayImage): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.w * g.h * 4)
  for (let i = 0, j = 0; i < g.data.length; i++, j += 4) { out[j] = out[j + 1] = out[j + 2] = g.data[i]; out[j + 3] = 255 }
  return out
}

// ---------- 기준점 ----------
function cornerSets(img: GrayImage): Pt[][] {
  const small = resize(img, 760)
  const s = img.w / small.w
  const list = blobs(binarize(small), small.w, small.h).filter(b => {
    const size = Math.sqrt(b.w * b.h) / Math.min(small.w, small.h), aspect = b.w / b.h
    return size > 0.012 && size < 0.06 && aspect > 0.6 && aspect < 1.65 && b.n / (b.w * b.h) > 0.56
  })
  if (list.length < 4) return []
  const pickBy = (f: (b: Blob) => number) => [...list].sort((a, b) => f(a) - f(b)).slice(0, 5)
  const tl = pickBy(b => b.cx + b.cy), tr = pickBy(b => -b.cx + b.cy), br = pickBy(b => -b.cx - b.cy), bl = pickBy(b => b.cx - b.cy)
  const dist = (a: Blob, b: Blob) => Math.hypot(a.cx - b.cx, a.cy - b.cy)
  const found: { pts: Pt[]; bad: number }[] = []
  for (const a of tl) for (const b of tr) for (const c of br) for (const d of bl) {
    if (new Set([a, b, c, d]).size < 4) continue
    const top = dist(a, b), bottom = dist(d, c), lt = dist(a, d), rt = dist(b, c)
    const W = (top + bottom) / 2, L = (lt + rt) / 2
    if (W < small.w * 0.25 || L < small.h * 0.25) continue
    const ideal = (MARKER.x1 - MARKER.x0) / (MARKER.y1 - MARKER.y0)
    const shape = Math.min(Math.abs(Math.log(W / L / ideal)), Math.abs(Math.log(L / W / ideal)))
    const skew = Math.abs(Math.log(top / bottom)) + Math.abs(Math.log(lt / rt))
    const side = [a, b, c, d].map(x => Math.sqrt(x.n))
    const even = Math.log(Math.max(...side) / Math.min(...side))
    const expect = MARKER.size / (MARKER.x1 - MARKER.x0) * Math.min(W, L)
    const scale = Math.abs(Math.log(side.reduce((p, q) => p + q, 0) / 4 / expect))
    if (shape > 0.45 || skew > 0.7 || even > 0.55 || scale > 0.5) continue
    const solid = [a, b, c, d].reduce((n, x) => n + Math.abs(Math.log(x.w / x.h)), 0)
    found.push({ pts: [a, b, c, d].map(p => ({ x: (p.cx + 0.5) * s, y: (p.cy + 0.5) * s })), bad: shape * 2 + skew + even * 1.5 + scale * 2 + solid * 0.6 })
  }
  return found.sort((x, y) => x.bad - y.bad).slice(0, 14).map(f => f.pts)
}

/** 기준점 중심을 큰 그림에서 다시 정밀하게 구한다 */
function refine(img: GrayImage, p: Pt, half: number): Pt {
  let lo = 255, hi = 0
  const x0 = Math.max(0, Math.floor(p.x - half * 1.7)), x1 = Math.min(img.w - 1, Math.ceil(p.x + half * 1.7))
  const y0 = Math.max(0, Math.floor(p.y - half * 1.7)), y1 = Math.min(img.h - 1, Math.ceil(p.y + half * 1.7))
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const v = img.data[y * img.w + x]; if (v < lo) lo = v; if (v > hi) hi = v }
  const mid = (lo + hi) / 2
  let n = 0, sx = 0, sy = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (img.data[y * img.w + x] < mid) { n++; sx += x + 0.5; sy += y + 0.5 }
  return n > 20 ? { x: sx / n, y: sy / n } : p
}

const SHEET_PTS: Pt[] = [{ x: MARKER.x0, y: MARKER.y0 }, { x: MARKER.x1, y: MARKER.y0 }, { x: MARKER.x1, y: MARKER.y1 }, { x: MARKER.x0, y: MARKER.y1 }]

function decodeQr(img: GrayImage, H: H): string | null {
  const m = 4
  for (const px of [9, 7]) {
    const crop = flatten(img, H, { x: QR_BOX.x - m, y: QR_BOX.y - m, w: QR_BOX.size + m * 2, h: QR_BOX.size + m * 2 }, px)
    const hit = jsQR(toRgba(crop), crop.w, crop.h, { inversionAttempts: 'dontInvert' })
    if (hit && parseOmrUrl(hit.data)) return hit.data
  }
  return null
}

// ---------- 판독 ----------
export function readSheet(source: GrayImage, layoutOf: (code: string, v: string, page: number) => OmrPage | null): SheetRead | SheetFail {
  const img = resize(source, 1700)
  const scale = source.w / img.w
  const sets = cornerSets(img)
  if (!sets.length) return { ok: false, reason: 'markers' }
  for (const pts of sets) {
    const half = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) / (MARKER.x1 - MARKER.x0) * MARKER.size / 2
    const fine = pts.map(p => refine(img, p, Math.max(4, half)))
    for (let r = 0; r < 4; r++) {
      const H = homography(SHEET_PTS, [0, 1, 2, 3].map(k => fine[(k + r) % 4]))
      const url = decodeQr(img, H)
      if (!url) continue
      const q = parseOmrUrl(url)!
      const layout = layoutOf(q.code, q.v, q.page)
      const bigH = homography(SHEET_PTS, [0, 1, 2, 3].map(k => ({ x: fine[(k + r) % 4].x * scale, y: fine[(k + r) % 4].y * scale })))
      if (!layout) return { ok: false, reason: 'layout', code: q.code, page: q.page, H: bigH }
      return { ok: true, ...q, H: bigH, ...readMarks(img, H, layout) }
    }
  }
  return { ok: false, reason: 'qr' }
}

function darkness(img: GrayImage, H: H, x: number, y: number, paper: number): number {
  let sum = 0, n = 0
  for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
    const u = i / 3, v = j / 3
    if (u * u + v * v > 1.05) continue
    sum += read(img, H, x + u * BUBBLE.w * 0.36, y + v * BUBBLE.h * 0.36)
    n++
  }
  return Math.max(0, 1 - sum / n / paper)
}
function paperNear(img: GrayImage, H: H, x: number, y: number): number {
  const v: number[] = []
  for (const dx of [-BUBBLE.w * 0.84, BUBBLE.w * 0.84]) for (const dy of [-2.2, -1.1, 0, 1.1, 2.2]) v.push(read(img, H, x + dx, y + dy))
  v.sort((a, b) => a - b)
  return Math.max(30, v[Math.floor(v.length * 0.7)])
}

/** 왼쪽 타이밍 마크로 종이가 휘어 생긴 위아래 밀림을 잰다 */
function rowShift(img: GrayImage, H: H, y: number): number | null {
  const paper = Math.max(30, read(img, H, 17.6, y))
  let best = 0, sum = 0, weight = 0
  for (let d = -2.6; d <= 2.6; d += 0.2) {
    let v = 0
    for (const x of [11.8, 13, 14.2]) v += read(img, H, x, y + d)
    const dark = Math.max(0, 1 - v / 3 / paper)
    if (dark > best) best = dark
    if (dark > 0.45) { sum += dark * d; weight += dark }
  }
  return best > 0.5 && weight ? sum / weight : null
}

function readMarks(img: GrayImage, H: H, layout: OmrPage): Pick<SheetRead, 'rows' | 'number' | 'boxes'> {
  const ys = [...new Set(layout.rows.map(r => r.y))].sort((a, b) => a - b)
  const raw = ys.map(y => rowShift(img, H, y))
  const shift = new Map(ys.map((y, i) => {
    const near = raw.slice(Math.max(0, i - 2), i + 3).filter((v): v is number => v !== null).sort((a, b) => a - b)
    return [y, near.length ? near[Math.floor(near.length / 2)] : 0]
  }))
  const value = (x: number, y: number) => darkness(img, H, x, y, paperNear(img, H, x, y))
  const rows = layout.rows.map(r => ({ qid: r.qid, no: r.no, values: r.bubbles.map(b => b.v), dark: r.bubbles.map(b => value(b.x, b.y + (shift.get(r.y) ?? 0))) }))
  const digits = layout.digits.map(d => ({ values: d.bubbles.map(b => b.v), dark: d.bubbles.map(b => value(b.x, b.y)) }))

  // 칠하지 않은 칸의 밝기를 기준으로 문턱값을 정한다
  const all = [...rows, ...digits].flatMap(r => r.dark).sort((a, b) => a - b)
  const base = all.length ? all[Math.floor(all.length * 0.4)] : 0
  const top = all.length ? all[Math.floor(all.length * 0.97)] : 0
  const thr = Math.min(0.46, Math.max(base + 0.16, base + (top - base) * 0.45, 0.24))
  const near = 0.07
  const pick = (r: { values: number[]; dark: number[] }) => {
    const on = r.values.filter((_, i) => r.dark[i] >= thr)
    const unsure = r.dark.some(d => Math.abs(d - thr) < near)
    return { on, unsure }
  }
  const outRows: RowRead[] = rows.map(r => {
    const { on, unsure } = pick(r)
    return { qid: r.qid, no: r.no, picked: on, dark: r.dark.map(d => Math.round(d * 100) / 100), warn: on.length > 1 ? 'multi' : unsure ? 'weak' : undefined }
  })
  const nums = digits.map(d => pick(d).on)
  const number = nums.length === 2 && nums.every(n => n.length <= 1) && nums.some(n => n.length) ? String(Number(nums.map(n => n[0] ?? 0).join(''))) : null

  const boxes = layout.boxes.map(b => {
    const rect = { x: b.x + 15, y: b.y + 1, w: b.w - 16, h: b.h - 2 }
    // 연필이나 펜 자국이 있는지: 옅은 분홍 줄보다 어두운 점의 수
    const g = flatten(img, H, { x: rect.x + 0.6, y: rect.y + 0.6, w: rect.w - 1.2, h: rect.h - 1.2 }, 4)
    const sorted = [...g.data].sort((a, c) => a - c)
    const paper = sorted[Math.floor(sorted.length * 0.8)]
    const ink = g.data.reduce((n, v) => n + (v < paper * 0.66 ? 1 : 0), 0)
    return { qid: b.qid, no: b.no, ink: ink > Math.max(14, g.data.length * 0.0012), rect }
  })
  return { rows: outRows, number, boxes }
}

export const FULL = { x: 0, y: 0, w: SHEET.w, h: SHEET.h }
