import { useState } from 'react'
import { api, type AiInfo } from '../api.ts'
import { Btn, Field, Waiting, useLoad, useToast } from '../ui.tsx'

export function Settings({ me }: { me: { name: string; login: string }; onChange: () => void }) {
  const { data, error, reload } = useLoad(api.env, [])
  const ai = useLoad(api.ai, [])
  const [pw, setPw] = useState({ current: '', next: '' })
  const toast = useToast()
  if (!data) return <Waiting error={error} onRetry={reload} />
  const cap = (on: boolean, yes: string, no: string) => <li><i className={on ? 'on' : ''} aria-hidden />{on ? yes : no}</li>
  return <div className="page">
    <h1>설정</h1>
    <section className="section"><h2>이 PC에서 읽을 수 있는 파일</h2>
      <ul className="capable">
        {cap(data.caps.hwp, '한글(hwp, hwpx): 한컴오피스로 원본 모양 그대로 변환', '한글(hwp, hwpx): 내장 뷰어로 읽음 (한컴오피스를 설치하면 더 정확합니다)')}
        {cap(data.caps.word || data.caps.hwp, `워드(doc, docx): ${data.caps.word ? 'Word' : '한컴오피스'}로 원본 모양 그대로 변환`, '워드(docx): 글자와 그림만 읽음')}
        {cap(data.caps.excel, '엑셀(xls, xlsx): 문제은행 표 읽기, 종이 모양 변환', '엑셀(xlsx): 문제은행 표 읽기')}
        {cap(!!data.caps.ppt, '파워포인트(ppt, pptx): PowerPoint로 슬라이드 모양 그대로 변환', '파워포인트(pptx): 슬라이드 글자만 읽음')}
        {cap(true, 'PDF와 사진(png, jpg)', '')}
      </ul>
    </section>
    {ai.data && <AiSection ai={ai.data} onChange={ai.set} />}
    <section className="section"><h2>학생 접속 주소</h2>
      <p>{data.baseUrl ? data.baseUrl : data.urls.length ? data.urls.map(u => u.url).join(', ') : '연결된 네트워크가 없습니다.'}</p>
      <p className="hint">시험의 "배포·인쇄" 화면에서 바꿀 수 있습니다. 학생 기기에서 열리지 않으면 이 PC를 학생들과 같은 와이파이에 연결하고 프로그램을 다시 켜 보세요. Windows 방화벽이 켜져 있다면 Node.js 접속도 허용해야 합니다.</p>
    </section>
    <section className="section"><h2>비밀번호 바꾸기 ({me.login})</h2>
      <form className="grid2" onSubmit={async e => { e.preventDefault(); try { await api.password(pw); setPw({ current: '', next: '' }); toast('비밀번호를 바꾸었습니다') } catch (err) { toast((err as Error).message, true) } }}>
        <Field label="현재 비밀번호"><input type="password" autoComplete="current-password" value={pw.current} onChange={e => setPw({ ...pw, current: e.target.value })} /></Field>
        <Field label="새 비밀번호"><input type="password" autoComplete="new-password" value={pw.next} onChange={e => setPw({ ...pw, next: e.target.value })} /></Field>
        <div style={{ alignSelf: 'end' }}><Btn type="submit" disabled={!pw.current || !pw.next}>바꾸기</Btn></div>
      </form>
    </section>
    <section className="section"><h2>자료 보관</h2><p>시험지, 명렬, 답안은 모두 이 PC의 프로그램 폴더 안 data 폴더에 저장됩니다. 이 폴더를 통째로 복사해 두면 백업이 됩니다.</p></section>
  </div>
}

/** AI 정답·해설: 기본은 꺼짐. 켜도 문항 화면에서 버튼을 누를 때만 전송한다 */
function AiSection({ ai, onChange }: { ai: AiInfo; onChange: (v: AiInfo) => void }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const save = async (b: { enabled?: boolean; key?: string }, done: string) => {
    setBusy(true)
    try { onChange(await api.setAi(b)); toast(done) } catch (e) { toast((e as Error).message, true) } finally { setBusy(false) }
  }
  return <section className="section ai-set"><h2>AI 정답·해설</h2>
    <label className="check switch">
      <input type="checkbox" role="switch" aria-label="AI 정답·해설 사용" checked={ai.enabled} disabled={busy} onChange={e => save({ enabled: e.target.checked }, e.target.checked ? 'AI 정답·해설을 켰습니다' : 'AI 정답·해설을 껐습니다')} />
      <span><b>{ai.enabled ? '켜짐' : '꺼짐'}</b><small>켜면 문항 화면에 "AI 정답·해설" 버튼이 생깁니다. 버튼을 누를 때만 그 시험의 문제 글과 그림이 Anthropic(Claude) 서버로 전송되고, 학생 정보는 보내지 않습니다. 끄면 버튼이 사라지고 아무것도 전송되지 않습니다.</small></span>
    </label>
    {ai.enabled && <form className="ai-key" onSubmit={e => { e.preventDefault(); void save({ key }, 'API 키를 저장했습니다').then(() => setKey('')) }}>
      <Field label="API 키" hint={ai.hasKey ? `저장된 키 끝자리 …${ai.keyTail}. 바꾸려면 새 키를 넣으세요.` : 'Anthropic 콘솔에서 만든 키를 붙여 넣으세요. 쓴 만큼 요금이 나갑니다.'}>
        <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)} placeholder={ai.hasKey ? '새 키로 바꾸기' : 'sk-ant-…'} />
      </Field>
      <div className="ai-key-act">
        <Btn type="submit" disabled={!key.trim() || busy}>저장</Btn>
        {ai.hasKey && <Btn kind="plain" disabled={busy} onClick={() => save({ key: '' }, 'API 키를 지웠습니다')}>키 지우기</Btn>}
      </div>
    </form>}
    <p className="hint">키는 이 PC의 data 폴더에만 저장되고 화면으로 다시 보내지 않습니다. AI가 낸 정답은 "AI 제안" 표시가 붙으니 검수 화면에서 확인해 주세요. 사용 모델: {ai.model}</p>
  </section>
}
