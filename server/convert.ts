// 이 PC에 설치된 한컴오피스·Word·Excel·PowerPoint로 문서를 PDF(또는 xlsx, hwpx)로 바꾼다.
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from './db.ts'

export interface Capabilities { hwp: boolean; word: boolean; excel: boolean; ppt: boolean }
let caps: Capabilities | null = null

export function capabilities(): Capabilities {
  if (caps) return caps
  const has = (id: string) => {
    if (process.platform !== 'win32') return false
    try { execFileSync('reg', ['query', `HKCR\\${id}\\CLSID`], { stdio: 'ignore' }); return true } catch { return false }
  }
  caps = { hwp: has('HWPFrame.HwpObject'), word: has('Word.Application'), excel: has('Excel.Application'), ppt: has('PowerPoint.Application') }
  return caps
}

export type Format = 'pdf' | 'xlsx' | 'hwpx'
const KIND: Record<string, { kind: 'hwp' | 'word' | 'excel' | 'ppt'; need: (keyof Capabilities)[] }> = {
  hwp: { kind: 'hwp', need: ['hwp'] }, hwpx: { kind: 'hwp', need: ['hwp'] },
  doc: { kind: 'word', need: ['word', 'hwp'] }, docx: { kind: 'word', need: ['word', 'hwp'] }, rtf: { kind: 'word', need: ['word', 'hwp'] },
  xls: { kind: 'excel', need: ['excel'] }, xlsx: { kind: 'excel', need: ['excel'] },
  ppt: { kind: 'ppt', need: ['ppt'] }, pptx: { kind: 'ppt', need: ['ppt'] },
}

export class ConvertError extends Error {
  status: 415 | 501 | 500
  constructor(message: string, status: 415 | 501 | 500) { super(message); this.status = status }
}

// 오피스 자동화는 한 번에 하나씩만 돌린다
let queue: Promise<unknown> = Promise.resolve()

// 같은 파일을 PDF(쪽 그림)와 HWPX(글자 구조)로 거의 동시에 요청하므로, 한글을 한 번만 열고 결과를 잠깐 보관한다
const CACHE_MS = 10 * 60_000
const cache = new Map<string, { at: number; out: Partial<Record<Format, Uint8Array>> }>()
const keyOf = (bytes: Uint8Array, ext: string) => createHash('sha1').update(bytes).digest('hex') + '.' + ext

export function convert(bytes: Uint8Array, ext: string, format: Format): Promise<Uint8Array> {
  ext = ext.toLowerCase()
  const job = queue.then(async () => {
    const key = keyOf(bytes, ext)
    const now = Date.now()
    for (const [k, v] of cache) if (now - v.at > CACHE_MS) cache.delete(k)
    const hit = cache.get(key)?.out[format]
    if (hit) return hit
    const out = await convertNow(bytes, ext, format)
    if (cache.size >= 6) cache.delete(cache.keys().next().value!)
    cache.set(key, { at: now, out: { ...cache.get(key)?.out, ...out } })
    return out[format]!
  })
  queue = job.catch(() => undefined)
  return job
}

async function convertNow(bytes: Uint8Array, ext: string, format: Format): Promise<Partial<Record<Format, Uint8Array>>> {
  const spec = KIND[ext]
  if (!spec) throw new ConvertError(`.${ext} 파일은 변환할 수 없습니다.`, 415)
  const c = capabilities()
  const program = spec.need.find(n => c[n])
  if (!program) throw new ConvertError('이 PC에 변환할 프로그램(한컴오피스 또는 MS Office)이 없습니다.', 501)
  if (format === 'hwpx' && program !== 'hwp') throw new ConvertError('HWPX로 바꾸려면 한컴오피스가 있어야 합니다.', 501)
  const dir = await mkdtemp(join(tmpdir(), 'jongion-'))
  const input = join(dir, `in.${ext}`), output = join(dir, `out.${format}`)
  // 한글 파일은 한 번 열 때 PDF와 HWPX를 함께 만든다
  const other: Format | null = program === 'hwp' && ext === 'hwp' && (format === 'pdf' || format === 'hwpx') ? (format === 'pdf' ? 'hwpx' : 'pdf') : null
  const extra = other ? join(dir, `out.${other}`) : ''
  try {
    await writeFile(input, bytes)
    const kind = program === 'hwp' ? 'hwp' : spec.kind
    const log = await runScript(['-Kind', kind, '-In', input, '-Out', output, '-Format', format, ...(other ? ['-Extra', extra, '-ExtraFormat', other] : [])])
    const out: Partial<Record<Format, Uint8Array>> = {}
    try { out[format] = await readFile(output) } catch {
      throw new ConvertError(`문서를 변환하지 못했습니다. ${log.includes('open failed') ? '암호가 걸려 있거나 손상된 파일인지 확인해 주세요.' : ''}`.trim(), 500)
    }
    if (other) { try { out[other] = await readFile(extra) } catch { /* 하나만 만들어졌으면 그것만 쓴다 */ } }
    return out
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined)
  }
}

function runScript(args: string[]): Promise<string> {
  return new Promise(resolve => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'server', 'convert.ps1'), ...args], { windowsHide: true })
    let out = ''
    p.stdout.on('data', d => { out += d })
    p.stderr.on('data', d => { out += d })
    const timer = setTimeout(() => {
      p.kill()
      // 변환하려고 우리가 새로 띄운 한글만 닫는다. 열려 있던 문서는 건드리지 않는다
      for (const m of out.matchAll(/^PID (\d+)/gm)) { try { process.kill(Number(m[1])) } catch { /* 이미 종료됨 */ } }
    }, 120_000)
    p.on('close', () => { clearTimeout(timer); resolve(out) })
    p.on('error', e => { clearTimeout(timer); resolve(String(e)) })
  })
}
