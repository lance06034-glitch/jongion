import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas, type Canvas } from '@napi-rs/canvas'
import QRCode from 'qrcode'
import { BUBBLE, MARKER, QR_BOX, SHEET, omrLayout, omrUrl, type OmrPage } from '../shared/omr-layout.ts'
import { homography, project, readSheet, type GrayImage } from '../src/omr/reader.ts'
import { toGray } from '../src/import/gray.ts'

const questions = [
  ...Array.from({ length: 25 }, (_, i) => ({ id: `q${i + 1}`, no: String(i + 1), type: i === 9 ? 'ox' as const : 'choice' as const, choices: i === 9 ? 2 : 5, points: 3 })),
  { id: 's1', no: '서답형 1', type: 'short' as const, choices: 0, points: 5 },
  { id: 's2', no: '서답형 2', type: 'short' as const, choices: 0, points: 5 },
  { id: 'e1', no: '서술형 3', type: 'essay' as const, choices: 0, points: 10 },
]
const layout = omrLayout(questions)

/** 인쇄본과 같은 좌표로 답안지를 그린다 */
function drawSheet(page: OmrPage, url: string, marks: Record<string, number[]>, opt: { number?: string; ink?: string[]; pen?: string; jitter?: () => number } = {}): Canvas {
  const s = 8
  const c = createCanvas(SHEET.w * s, SHEET.h * s)
  const x = c.getContext('2d')
  x.scale(s, s)
  x.fillStyle = '#fff'
  x.fillRect(0, 0, SHEET.w, SHEET.h)
  x.fillStyle = '#000'
  for (const mx of [MARKER.x0, MARKER.x1]) for (const my of [MARKER.y0, MARKER.y1]) x.fillRect(mx - MARKER.size / 2, my - MARKER.size / 2, MARKER.size, MARKER.size)
  for (const y of new Set(page.rows.map(r => r.y))) x.fillRect(11, y - 0.9, 4.2, 1.8)
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' })
  const n = qr.modules.size, cell = QR_BOX.size / (n + 2)
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.modules.get(r, k)) x.fillRect(QR_BOX.x + (k + 1) * cell, QR_BOX.y + (r + 1) * cell, cell * 1.02, cell * 1.02)
  x.font = 'bold 6px sans-serif'
  x.fillText('TEST EXAM 2026', 20, 30)
  const pill = (px: number, py: number, label: string, on: boolean) => {
    x.strokeStyle = '#e0718b'
    x.lineWidth = 0.3
    x.beginPath()
    x.roundRect(px - BUBBLE.w / 2, py - BUBBLE.h / 2, BUBBLE.w, BUBBLE.h, BUBBLE.w / 2)
    x.stroke()
    x.fillStyle = '#f3c3cf'
    x.font = '3px sans-serif'
    x.textAlign = 'center'
    x.fillText(label, px, py + 1.1)
    if (on) {
      x.fillStyle = opt.pen ?? '#222'
      x.beginPath()
      const j = opt.jitter ?? (() => 0)
      x.ellipse(px + j(), py + j(), BUBBLE.w * 0.46, BUBBLE.h * 0.45, 0, 0, 7)
      x.fill()
    }
    x.textAlign = 'left'
  }
  for (const r of page.rows) {
    x.fillStyle = '#16202e'
    x.font = 'bold 4px sans-serif'
    x.fillText(r.no, r.x + 3, r.y + 1.4)
    for (const b of r.bubbles) pill(b.x, b.y, String(b.v), !!marks[r.qid]?.includes(b.v))
  }
  const num = opt.number?.padStart(2, '0')
  for (const d of page.digits) for (const b of d.bubbles) pill(b.x, b.y, String(b.v), num !== undefined && Number(num[d.digit]) === b.v)
  for (const b of page.boxes) {
    x.strokeStyle = '#e0718b'
    x.strokeRect(b.x, b.y, b.w, b.h)
    if (opt.ink?.includes(b.qid)) { x.strokeStyle = '#333'; x.lineWidth = 0.5; x.beginPath(); for (let k = 0; k < 14; k++) x.lineTo(b.x + 20 + k * 2, b.y + 6 + (k % 2) * 3); x.stroke() }
  }
  return c
}

/** 사진처럼 만들기: 원근, 배경, 그림자, 흐림, 잡음 */
function photo(sheet: Canvas, w: number, h: number, corners: [number, number][], o: { shade?: number; noise?: number; blur?: boolean; bend?: number } = {}): GrayImage {
  const src = sheet.getContext('2d').getImageData(0, 0, sheet.width, sheet.height)
  const g = toGray(src.data as any, sheet.width, sheet.height, 1)
  const inv = homography(corners.map(([x, y]) => ({ x, y })), [{ x: 0, y: 0 }, { x: g.w, y: 0 }, { x: g.w, y: g.h }, { x: 0, y: g.h }])
  const data = new Uint8Array(w * h)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2
  const ss = 3
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const p = project(inv, x + (i + 0.5) / ss, y + (j + 0.5) / ss)
      const yy = p.y + (o.bend ?? 0) * Math.sin(p.y / g.h * Math.PI) * g.h
      const a = Math.floor(p.x), b = Math.floor(yy)
      sum += a < 0 || b < 0 || a >= g.w || b >= g.h ? (p.x < 0 || p.x > g.w || p.y < 0 || p.y > g.h ? 110 : 255) : g.data[b * g.w + a]
    }
    let v = sum / (ss * ss)
    v *= 1 - (o.shade ?? 0) * (x / w) - (o.shade ?? 0) * 0.5 * (y / h)
    v = v * 0.9 + 12 + rnd() * (o.noise ?? 0)
    data[y * w + x] = Math.max(0, Math.min(255, v))
  }
  if (o.blur) {
    const out = new Uint8Array(data)
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += data[(y + j) * w + x + i]; out[y * w + x] = s / 9 }
    return { w, h, data: out }
  }
  return { w, h, data }
}

const marks: Record<string, number[]> = {}
questions.slice(0, 25).forEach((q, i) => { marks[q.id] = i === 9 ? [2] : i === 12 ? [] : i === 17 ? [2, 4] : [(i * 3) % 5 + 1] })
const layoutOf = (_: string, v: string, p: number) => v === layout.v ? layout.pages[p - 1] ?? null : null

function check(img: GrayImage, key: string | null, number: string | null) {
  const r = readSheet(img, layoutOf)
  assert.ok(r.ok, r.ok ? '' : r.reason)
  assert.equal(r.code, 'AB3K9')
  assert.equal(r.key, key)
  if (number) assert.equal(r.number, number)
  for (const row of r.rows) assert.deepEqual(row.picked, marks[row.qid], `${row.no}번: ${row.dark}`)
  assert.equal(r.rows.find(x => x.qid === 'q18')!.warn, 'multi')
  assert.equal(r.boxes.find(b => b.qid === 's1')!.ink, true)
  assert.equal(r.boxes.find(b => b.qid === 's2')!.ink, false)
  return r
}
const sheet = (key: string | null, o = {}) => drawSheet(layout.pages[0], omrUrl('http://192.168.0.12:5180', 'AB3K9', key, 1, layout.v), marks, { number: '27', ink: ['s1', 'e1'], ...o })

test('스캐너로 반듯하게 읽은 답안지', () => {
  check(photo(sheet('aB3-x_9zK1Q'), 1240, 1754, [[0, 0], [1240, 0], [1240, 1754], [0, 1754]]), 'aB3-x_9zK1Q', '27')
})
test('180도 돌아간 스캔', () => {
  check(photo(sheet(null), 1240, 1754, [[1240, 1754], [0, 1754], [0, 0], [1240, 0]]), null, '27')
})
test('가로로 누운 스캔', () => {
  check(photo(sheet(null), 1754, 1240, [[1754, 0], [1754, 1240], [0, 1240], [0, 0]]), null, '27')
})
test('비스듬히 찍은 휴대폰 사진 (그림자, 잡음, 흐림)', () => {
  check(photo(sheet('k1k2k3k4k5k', { jitter: () => (Math.random() - 0.5) * 0.7 }), 1500, 2000, [[170, 120], [1345, 175], [1420, 1860], [95, 1800]], { shade: 0.35, noise: 14, blur: true }), 'k1k2k3k4k5k', '27')
})
test('연필로 옅게 칠한 답안지', () => {
  check(photo(sheet(null, { pen: '#8a8a8a' }), 1500, 2000, [[120, 90], [1400, 110], [1390, 1900], [110, 1920]], { shade: 0.2, noise: 10, blur: true }), null, '27')
})
test('살짝 휜 종이', () => {
  check(photo(sheet(null), 1500, 2000, [[120, 90], [1400, 110], [1390, 1900], [110, 1920]], { noise: 8, bend: 0.006 }), null, '27')
})
test('작게 찍혀 옆으로 누운 사진', () => {
  check(photo(sheet('k1k2k3k4k5k'), 1500, 2000, [[1490, 480], [1470, 1530], [10, 1510], [30, 460]], { shade: 0.2, noise: 6, blur: true }), 'k1k2k3k4k5k', '27')
})
test('답안지가 아닌 그림은 실패로 알린다', () => {
  const c = createCanvas(800, 1100), x = c.getContext('2d')
  x.fillStyle = '#fff'
  x.fillRect(0, 0, 800, 1100)
  x.fillStyle = '#000'
  for (let i = 0; i < 30; i++) x.fillText('not an answer sheet', 40, 40 + i * 30)
  const img = x.getImageData(0, 0, 800, 1100)
  assert.equal(readSheet(toGray(img.data as any, 800, 1100, 1), layoutOf).ok, false)
})
test('배치: 모든 칸이 종이 안에 있고 서로 겹치지 않는다', () => {
  for (const n of [1, 5, 20, 33, 45, 60, 90, 130]) for (const ch of [4, 5]) {
    const qs = Array.from({ length: n }, (_, i) => ({ id: 'q' + i, no: String(i + 1), type: 'choice' as const, choices: ch, points: 2 }))
    const all = omrLayout([...qs, { id: 'w', no: '서술형 1', type: 'essay', choices: 0, points: 10 }])
    assert.equal(all.pages.reduce((m, p) => m + p.rows.length, 0), n)
    for (const pg of all.pages) {
    const b = pg.rows.flatMap(r => r.bubbles)
    assert.ok(b.every(k => k.x > 18 && k.x < 192 && k.y > (pg.page === 1 ? 90 : 55) && k.y < 278), `${n}문항 ${ch}지`)
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) assert.ok(Math.abs(b[i].x - b[j].x) > 5 || Math.abs(b[i].y - b[j].y) > 6.5)
    }
    const box = all.pages.flatMap(p => p.boxes)
    assert.equal(box.length, 1)
  }
})
