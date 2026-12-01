import { BUBBLE, MARKER, OMR_ROW, QR_BOX, SHEET, type OmrPage } from '../../shared/omr-layout.ts'

const PINK = '#e0718b', PALE = '#f3c3cf', DEEP = '#a92f51'

interface Props {
  page: OmrPage
  total: number
  qr: string
  title: string
  className: string
  code: string
  student?: { number: string; name: string }
}

/** A4 답안지 한 쪽 (mm 좌표의 SVG). 판독기는 같은 OmrPage 좌표를 읽는다 */
export function OmrSheet({ page, total, qr, title, className, code, student }: Props) {
  const m = MARKER, h = m.size / 2
  return <svg xmlns="http://www.w3.org/2000/svg" className="omr-sheet" viewBox={`0 0 ${SHEET.w} ${SHEET.h}`} width={`${SHEET.w}mm`} height={`${SHEET.h}mm`} fontFamily="'SUIT Variable','Malgun Gothic',sans-serif">
    <rect width={SHEET.w} height={SHEET.h} fill="#fff" />
    {[[m.x0, m.y0], [m.x1, m.y0], [m.x0, m.y1], [m.x1, m.y1]].map(([x, y]) => <rect key={`${x}${y}`} x={x - h} y={y - h} width={m.size} height={m.size} fill="#000" />)}
    {/* 왼쪽 타이밍 마크 */}
    {page.rows.filter((r, i, a) => a.findIndex(x => x.y === r.y) === i).map(r => <rect key={r.y} x={11} y={r.y - 0.9} width={4.2} height={1.8} fill="#000" />)}
    <text x={20} y={30} fontSize={6.4} fontWeight={800} fill="#16202e">{title.length > 26 ? title.slice(0, 25) + '…' : title}</text>
    <text x={20} y={37.4} fontSize={3.7} fill="#4d5867">{[className, total > 1 ? `${page.page}/${total}쪽` : ''].filter(Boolean).join('   ')}</text>
    <rect x={20} y={41} width={132} height={12} fill="none" stroke={PINK} strokeWidth={0.35} rx={1} />
    <line x1={58} x2={58} y1={41} y2={53} stroke={PINK} strokeWidth={0.25} />
    <text x={22.5} y={45} fontSize={2.9} fill={DEEP}>번호</text>
    <text x={60.5} y={45} fontSize={2.9} fill={DEEP}>이름</text>
    {student && <><text x={39} y={50.6} fontSize={6} fontWeight={700} textAnchor="middle" fill="#16202e">{student.number}</text><text x={105} y={50.6} fontSize={6} fontWeight={700} textAnchor="middle" fill="#16202e">{student.name}</text></>}
    <image href={qr} x={QR_BOX.x} y={QR_BOX.y} width={QR_BOX.size} height={QR_BOX.size} style={{ imageRendering: 'pixelated' }} />
    <text x={QR_BOX.x + QR_BOX.size / 2} y={QR_BOX.y + QR_BOX.size + 4} fontSize={3.6} fontWeight={700} textAnchor="middle" fill="#16202e">{code}</text>

    {page.page === 1 && <>
      <rect x={20} y={60.5} width={170} height={27} fill="none" stroke={PALE} strokeWidth={0.3} rx={1} />
      {page.digits.map(d => <g key={d.digit}>
        <text x={22.5} y={d.bubbles[0].y + 1.1} fontSize={2.7} fill={student ? PALE : DEEP}>{d.digit === 0 ? '번호 십의 자리' : '번호 일의 자리'}</text>
        {d.bubbles.map(b => <Pill key={b.v} x={b.x} y={b.y} label={String(b.v)} pale={!!student} />)}
      </g>)}
      <text x={122} y={69} fontSize={3} fill="#4d5867">{student ? '번호는 칠하지 않아도 됩니다.' : '예) 7번은 0과 7을 칠합니다.'}</text>
      <text x={122} y={74} fontSize={3} fill="#4d5867">검정 펜으로 칸을 가득 칠하세요.</text>
      <text x={122} y={79} fontSize={3} fill="#4d5867">고칠 때는 수정테이프를 쓰세요.</text>
      <Pill x={166} y={83} label="" filled /><text x={170} y={84.2} fontSize={3} fill="#4d5867">바른 표시</text>
    </>}

    {page.blocks.map(b => { const first = page.rows.find(r => r.x === b.x); const label = first ? first.bubbles[0].x - b.x - (first.bubbles[1].x - first.bubbles[0].x) / 2 : 10; return <g key={b.x}>
      {Array.from({ length: Math.ceil(Math.round(b.h / OMR_ROW) / 5) }, (_, i) => i).filter(i => i % 2 === 0).map(i => <rect key={i} x={b.x} y={b.y + i * 5 * OMR_ROW} width={b.w} height={Math.min(5 * OMR_ROW, b.h - i * 5 * OMR_ROW)} fill="#fdf2f4" />)}
      <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="none" stroke={PINK} strokeWidth={0.35} />
      <line x1={b.x + label} x2={b.x + label} y1={b.y} y2={b.y + b.h} stroke={PINK} strokeWidth={0.25} />
    </g> })}
    {page.rows.map(r => <g key={r.qid}>
      <text x={r.x + 4.6} y={r.y + 1.4} fontSize={r.no.length > 3 ? 2.6 : 4} fontWeight={700} textAnchor="middle" fill="#16202e">{r.no}</text>
      {r.bubbles.map(b => <Pill key={b.v} x={b.x} y={b.y} label={r.ox ? (b.v === 1 ? 'O' : 'X') : String(b.v)} />)}
    </g>)}
    {page.boxes.map(b => <g key={b.qid}>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="#fff" stroke={PINK} strokeWidth={0.35} />
      <line x1={b.x + 14} x2={b.x + 14} y1={b.y} y2={b.y + b.h} stroke={PINK} strokeWidth={0.25} />
      <text x={b.x + 7} y={b.y + 5.6} fontSize={b.no.length > 4 ? 2.7 : 3.8} fontWeight={700} textAnchor="middle" fill="#16202e">{b.no}</text>
      <text x={b.x + 7} y={b.y + 10} fontSize={2.7} textAnchor="middle" fill={DEEP}>{b.points}점</text>
      {b.h > 24 && Array.from({ length: Math.floor((b.h - 4) / 8) }, (_, i) => <line key={i} x1={b.x + 17} x2={b.x + b.w - 3} y1={b.y + 9 + i * 8} y2={b.y + 9 + i * 8} stroke={PALE} strokeWidth={0.2} />)}
    </g>)}
  </svg>
}

function Pill({ x, y, label, filled, pale }: { x: number; y: number; label: string; filled?: boolean; pale?: boolean }) {
  return <>
    <rect x={x - BUBBLE.w / 2} y={y - BUBBLE.h / 2} width={BUBBLE.w} height={BUBBLE.h} rx={BUBBLE.w / 2} fill={filled ? '#16202e' : '#fff'} stroke={filled ? '#16202e' : pale ? PALE : PINK} strokeWidth={0.3} />
    {label && <text x={x} y={y + 1.1} fontSize={3} textAnchor="middle" fill={PALE}>{label}</text>}
  </>
}
