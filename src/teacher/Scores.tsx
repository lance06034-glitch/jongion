import { useMemo, useState } from 'react'
import { api, type Desk } from '../api.ts'
import { CIRCLED, QTYPE_LABEL, SOURCE_LABEL, type Question, type Submission } from '../../shared/types.ts'
import { examStats, ranks, type ExamStat, type ItemStat } from '../stats.ts'
import { Btn, Empty, Waiting, copyText, download, fmt, useLoad, useToast, when } from '../ui.tsx'
import { SubmissionModal } from './SubmissionModal.tsx'

const answerText = (q: Question, s: Submission) => {
  const a = s.answers[q.id]
  if (q.type === 'ox') return a?.c?.length ? (a.c[0] === 1 ? 'O' : 'X') : ''
  if (q.type === 'choice') return a?.c?.join(',') ?? ''
  return a?.t?.filter(Boolean).join(' / ') || (a?.p?.length ? '사진' : '')
}

export function Scores({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api.desk(id), [id])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const subs = useMemo(() => data?.submissions.filter(s => s.status === 'submitted').sort((a, b) => Number(a.number) - Number(b.number) || a.name.localeCompare(b.name)) ?? [], [data])
  const stat = useMemo(() => data ? examStats(data.exam.questions, subs) : null, [data, subs])
  if (!data || !stat) return <Waiting error={error} onRetry={reload} />
  if (!subs.length) return <Empty title="아직 제출한 학생이 없습니다"><p>답안이 모이면 점수와 문항 분석이 나타납니다.</p></Empty>
  const qs = data.exam.questions
  const pending = subs.reduce((n, s) => n + s.pending, 0)
  const rank = ranks(subs)
  // 명렬 순서대로, 미응시는 빈 줄로: 나이스 점수 칸에 그대로 붙이기 위한 값
  const column = () => (data.class ? data.class.students.map(st => subs.find(s => s.studentId === st.id)) : subs).map(s => s ? fmt(s.score) : '').join('\n')
  return <div className="scores">
    <div className="actions">
      <Btn kind="fill" busy={busy} onClick={async () => { setBusy(true); try { await exportExcel(data, subs, stat) } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) } }}>엑셀로 내려받기</Btn>
      <Btn onClick={async () => { await copyText(column()); toast('점수를 명렬 순서로 복사했습니다. 나이스나 엑셀에 붙여넣으세요') }}>점수 열 복사</Btn>
      <Btn onClick={() => window.open(`/print/wrong/${id}`, '_blank')}>학생별 오답지 인쇄</Btn>
      {pending > 0 && <span className="warn">채점하지 않은 답이 {pending}개 있어 점수가 바뀔 수 있습니다</span>}
    </div>
    <dl className="stats">
      <div><dt>응시</dt><dd>{stat.n}<small>명{data.class ? ` / ${data.class.students.length}명` : ''}</small></dd></div>
      <div><dt>평균</dt><dd>{fmt(Math.round(stat.mean * 10) / 10)}</dd></div>
      <div><dt>중앙값</dt><dd>{fmt(stat.median)}</dd></div>
      <div><dt>표준편차</dt><dd>{fmt(Math.round(stat.sd * 10) / 10)}</dd></div>
      <div><dt>최고, 최저</dt><dd>{fmt(stat.max)}, {fmt(stat.min)}</dd></div>
      {stat.alpha !== null && <div title="크론바흐 알파. 0.7 이상이면 문항들이 고르게 측정하고 있다고 봅니다"><dt>신뢰도</dt><dd>{stat.alpha.toFixed(2)}</dd></div>}
    </dl>
    <div className="two">
      <Histogram stat={stat} />
      <Weak stat={stat} />
    </div>
    <section>
      <h2 className="sub" style={{ marginBottom: 8 }}>문항 분석</h2>
      <div className="gridwrap" style={{ maxHeight: 'none' }}><table className="itemtable">
        <thead><tr><th>문항</th><th>유형</th><th>정답</th><th>정답률</th><th title="상위 27%와 하위 27% 학생의 정답률 차이. 0.3 이상이면 양호, 0.2 미만이면 점검이 필요합니다">변별도</th><th>반응</th>{stat.items.some(i => i.seconds !== null) && <th>평균 시간</th>}</tr></thead>
        <tbody>{stat.items.map(i => <tr key={i.q.id} className={i.rate < 0.4 || (i.disc !== null && i.disc < 0.1 && i.rate < 0.9) ? 'weak' : ''}>
          <td><b>{i.q.no}</b>{i.q.area && <small> {i.q.area}</small>}</td>
          <td>{QTYPE_LABEL[i.q.type]}</td>
          <td>{i.q.answer.rule === 'bonus' ? '모두' : i.q.type === 'ox' ? i.q.answer.correct?.map(n => n === 1 ? 'O' : 'X').join('') : i.q.type === 'choice' ? i.q.answer.correct?.map(n => CIRCLED[n]).join(' ') : i.q.type === 'short' ? i.q.answer.blanks?.map(b => b[0]).join(', ') : ''}</td>
          <td><span style={{ display: 'flex', gap: 8, alignItems: 'center' }} title={`${i.q.no}번 정답률 ${Math.round(i.rate * 100)}%`}><span className="ratebar"><i style={{ width: `${i.rate * 100}%` }} /></span>{Math.round(i.rate * 100)}%</span></td>
          <td>{i.disc === null ? <span className="hint" title="10명 이상 제출하면 계산합니다">–</span> : <span className={i.disc < 0.2 ? 'warn' : ''}>{i.disc.toFixed(2)}</span>}</td>
          <td><Dist i={i} n={stat.n} /></td>
          {stat.items.some(x => x.seconds !== null) && <td>{i.seconds !== null ? `${Math.round(i.seconds)}초` : ''}</td>}
        </tr>)}</tbody>
      </table></div>
    </section>
    <section>
      <h2 className="sub" style={{ marginBottom: 8 }}>학생별 점수</h2>
      <div className="gridwrap"><table className="sheetgrid">
        <thead><tr><th className="stick">학생</th><th>점수</th><th>등수</th>{qs.map(q => <th key={q.id}>{q.no}<small>{fmt(q.points)}</small></th>)}<th>방법</th></tr></thead>
        <tbody>{subs.map(s => <tr key={s.id}>
          <td className="stick"><button type="button" onClick={() => setOpen(s.id)}>{s.number} {s.name}</button></td><td className={`score ${s.pending ? 'pending' : ''}`}>{fmt(s.score)}</td><td>{rank.get(s.id)}</td>
          {qs.map(q => { const m = s.marks[q.id]; const t = q.type === 'choice' || q.type === 'ox' ? answerText(q, s) || '–' : m?.state === 'pending' ? '?' : m?.state === 'blank' ? '–' : fmt(m?.score ?? 0); return <td key={q.id} className={m?.state ?? ''} title={`${q.no}번: ${answerText(q, s) || '무응답'} (${fmt(m?.score ?? 0)}점)`}>{t}</td> })}
          <td><small>{SOURCE_LABEL[s.source]}</small></td>
        </tr>)}</tbody>
      </table></div>
    </section>
    {open && subs.find(s => s.id === open) && <SubmissionModal exam={data.exam} sub={subs.find(s => s.id === open)!} onClose={() => setOpen(null)} onChanged={reload} />}
  </div>
}

function Dist({ i, n }: { i: ItemStat; n: number }) {
  if (!i.counts.length) return <span className="dist"><span>무응답 {i.blank}</span>{i.pending > 0 && <span>대기 {i.pending}</span>}</span>
  return <span className="dist">{i.counts.map((c, k) => <span key={k} className={i.q.answer.correct?.includes(k + 1) ? 'key' : i.trap === k + 1 ? 'trap' : ''} title={`${c}명 (${Math.round(c / n * 100)}%)`}>{i.q.type === 'ox' ? (k ? 'X' : 'O') : CIRCLED[k + 1]} {c}</span>)}{i.blank > 0 && <span>무응답 {i.blank}</span>}</span>
}

function Histogram({ stat }: { stat: ExamStat }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 460, H = 210, pad = { l: 8, r: 8, t: 24, b: 30 }
  const top = Math.max(1, ...stat.bins.map(b => b.names.length))
  const bw = (W - pad.l - pad.r) / stat.bins.length
  const y = (v: number) => H - pad.b - v / top * (H - pad.t - pad.b)
  const h = hover !== null ? stat.bins[hover] : null
  return <figure className="chart"><h3>점수 분포</h3>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`점수 분포: ${stat.bins.map(b => `${fmt(b.from)}점대 ${b.names.length}명`).join(', ')}`}>
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="#c9d0d7" />
      {stat.bins.map((b, i) => {
        const x = pad.l + i * bw + 1, w = bw - 2, v = b.names.length, yy = y(v), r = Math.min(4, (H - pad.b - yy))
        return <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
          <rect x={x} y={pad.t} width={w} height={H - pad.t - pad.b} fill="transparent" />
          {v > 0 && <path d={`M${x} ${H - pad.b}V${yy + r}Q${x} ${yy} ${x + r} ${yy}H${x + w - r}Q${x + w} ${yy} ${x + w} ${yy + r}V${H - pad.b}Z`} fill={hover === i ? '#3a4a60' : '#16202e'} />}
          {v > 0 && <text x={x + w / 2} y={yy - 6} textAnchor="middle" style={{ fill: 'var(--ink)', fontWeight: 650 }}>{v}</text>}
          <text x={x - 1} y={H - 12} textAnchor="middle">{i === 0 ? '' : fmt(b.from)}</text>
        </g>
      })}
    </svg>
    <p className="hint" style={{ minHeight: '1.6em' }}>{h ? `${fmt(h.from)}점 이상 ${fmt(h.to)}점 ${hover === stat.bins.length - 1 ? '이하' : '미만'}: ${h.names.length ? h.names.join(', ') : '없음'}` : '막대에 마우스를 올리면 학생 이름이 보입니다.'}</p>
  </figure>
}

/** 다시 가르쳐야 할 문항: 정답률이 낮은 순 */
function Weak({ stat }: { stat: ExamStat }) {
  const list = [...stat.items].filter(i => i.q.answer.rule !== 'bonus').sort((a, b) => a.rate - b.rate).slice(0, 6)
  return <figure className="chart"><h3>많이 틀린 문항</h3>
    <table className="itemtable"><tbody>{list.map(i => <tr key={i.q.id}>
      <td><b>{i.q.no}</b></td><td style={{ whiteSpace: 'nowrap' }}><span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="ratebar"><i style={{ width: `${i.rate * 100}%` }} /></span>{Math.round(i.rate * 100)}%</span></td>
      <td className="hint">{i.trap !== null ? `정답보다 ${i.q.type === 'ox' ? (i.trap === 1 ? 'O' : 'X') : CIRCLED[i.trap]}번을 고른 학생이 더 많습니다` : i.blank > stat.n * 0.3 ? `무응답 ${i.blank}명` : i.q.text.replace(/\s+/g, ' ').slice(0, 34)}</td>
    </tr>)}</tbody></table>
  </figure>
}

async function exportExcel(desk: Desk, subs: Submission[], stat: ExamStat) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  const qs = desk.exam.questions
  const rank = ranks(subs)
  const bold = (ws: any, n = 1) => { const r = ws.getRow(n); r.font = { bold: true }; r.alignment = { horizontal: 'center', vertical: 'middle' }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDF2F4' } }; ws.views = [{ state: 'frozen', ySplit: n, xSplit: 2 }] }

  const a = wb.addWorksheet('성적')
  a.addRow(['번호', '이름', '점수', '등수', ...qs.map(q => q.no), '제출 방법', '제출 시각', '화면 이탈'])
  const people = desk.class ? desk.class.students.map(st => ({ number: st.number, name: st.name, s: subs.find(x => x.studentId === st.id) })) : subs.map(s => ({ number: s.number, name: s.name, s }))
  for (const { number, name, s } of people) a.addRow([Number(number) || number, name, s ? s.score : '미응시', s ? rank.get(s.id) : '', ...qs.map(q => s ? s.marks[q.id]?.state === 'pending' ? '채점 대기' : s.marks[q.id]?.score ?? 0 : ''), s ? SOURCE_LABEL[s.source] : '', s ? when(s.submittedAt) : '', s?.meta.leaves ?? ''])
  a.addRow(['', '배점', qs.reduce((n, q) => n + q.points, 0), '', ...qs.map(q => q.points)]).font = { italic: true }
  bold(a)
  a.getColumn(2).width = 12
  a.getColumn(qs.length + 5).width = 14
  a.getColumn(qs.length + 6).width = 18

  const b = wb.addWorksheet('학생 답')
  b.addRow(['번호', '이름', ...qs.map(q => q.no)])
  b.addRow(['', '정답', ...qs.map(q => q.type === 'ox' ? q.answer.correct?.map(n => n === 1 ? 'O' : 'X').join('') : q.type === 'choice' ? q.answer.correct?.join(',') : q.answer.blanks?.map(x => x[0]).join(' / ') ?? '')]).font = { color: { argb: 'FFD92D20' }, bold: true }
  for (const { number, name, s } of people) {
    const r = b.addRow([Number(number) || number, name, ...qs.map(q => s ? answerText(q, s) : '')])
    qs.forEach((q, i) => { if (s && ['wrong', 'partial'].includes(s.marks[q.id]?.state)) r.getCell(i + 3).font = { color: { argb: 'FFD92D20' } } })
  }
  bold(b)
  b.getColumn(2).width = 12

  const c = wb.addWorksheet('문항 분석')
  const maxC = Math.max(0, ...stat.items.map(i => i.counts.length))
  c.addRow(['문항', '유형', '배점', '영역', '난이도', '정답', '정답률(%)', '변별도', ...Array.from({ length: maxC }, (_, i) => `${i + 1}번 선택`), '무응답'])
  for (const i of stat.items) c.addRow([i.q.no, QTYPE_LABEL[i.q.type], i.q.points, i.q.area ?? '', i.q.level ?? '', i.q.type === 'ox' ? i.q.answer.correct?.map(n => n === 1 ? 'O' : 'X').join('') : i.q.type === 'choice' ? i.q.answer.correct?.join(',') : i.q.answer.blanks?.map(x => x[0]).join(' / ') ?? '', Math.round(i.rate * 1000) / 10, i.disc === null ? '' : Math.round(i.disc * 100) / 100, ...Array.from({ length: maxC }, (_, k) => i.counts[k] ?? ''), i.blank])
  bold(c)
  c.getColumn(6).width = 18
  const buf = await wb.xlsx.writeBuffer()
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${desk.exam.title}_${desk.assignment.className || desk.assignment.code}_성적.xlsx`)
}
