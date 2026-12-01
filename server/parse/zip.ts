// HWPX·DOCX·PPTX·XLSX는 모두 ZIP 묶음이다. 압축을 풀고 다시 묶는 작은 도구 (외부 라이브러리 없음)
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

export class ZipError extends Error { }

/** 압축 안 파일 하나의 원래 정보와 압축된 그대로의 바이트 */
export interface ZipEntry { name: string; method: number; flags: number; time: number; date: number; crc: number; size: number; raw: Buffer }

export interface Zip {
  names: string[]
  has(name: string): boolean
  bytes(name: string): Buffer | null
  text(name: string): string | null
  /** 원래 순서 그대로의 목록 (다시 묶을 때 쓴다) */
  entries(): ZipEntry[]
}

const MAX_ENTRY = 120_000_000

export function readZip(input: Uint8Array): Zip {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError('압축 파일 형식이 아닙니다.')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const entries = new Map<string, { method: number; size: number; comp: number; local: number; flags: number; time: number; date: number; crc: number }>()
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('압축 목록이 손상되었습니다.')
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10)
    const time = buf.readUInt16LE(p + 12), date = buf.readUInt16LE(p + 14), crc = buf.readUInt32LE(p + 16)
    const comp = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/').replace(/^\//, '')
    entries.set(name, { method, size, comp, local, flags, time, date, crc })
    p += 46 + nameLen + extraLen + commentLen
  }
  const rawOf = (e: { local: number; comp: number }) => {
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28)
    return buf.subarray(start, start + e.comp)
  }
  const bytes = (name: string): Buffer | null => {
    const e = entries.get(name) ?? entries.get([...entries.keys()].find(k => k.toLowerCase() === name.toLowerCase()) ?? '')
    if (!e) return null
    if (e.flags & 1) throw new ZipError('암호가 걸린 파일입니다.')
    if (e.size > MAX_ENTRY) throw new ZipError('압축 안의 파일이 너무 큽니다.')
    const data = rawOf(e)
    if (e.method === 0) return Buffer.from(data)
    if (e.method === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY })
    throw new ZipError('지원하지 않는 압축 방식입니다.')
  }
  return {
    names: [...entries.keys()],
    has: name => entries.has(name),
    bytes,
    text: name => { const b = bytes(name); return b ? b.toString('utf8').replace(/^﻿/, '') : null },
    entries: () => [...entries].map(([name, e]) => ({ name, method: e.method, flags: e.flags, time: e.time, date: e.date, crc: e.crc, size: e.size, raw: Buffer.from(rawOf(e)) })),
  }
}

/** 목록을 ZIP으로 묶는다. raw는 method대로 이미 압축된 바이트 */
export function writeZip(list: ZipEntry[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const e of list) {
    const name = Buffer.from(e.name, 'utf8')
    const flags = (e.flags & ~0x0008) | 0x0800 // 크기를 머리에 적으므로 뒤따르는 기록은 없다, 이름은 UTF-8
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(e.method, 8)
    head.writeUInt16LE(e.time, 10); head.writeUInt16LE(e.date, 12); head.writeUInt32LE(e.crc >>> 0, 14)
    head.writeUInt32LE(e.raw.length, 18); head.writeUInt32LE(e.size, 22); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(0, 28)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags, 8); cd.writeUInt16LE(e.method, 10)
    cd.writeUInt16LE(e.time, 12); cd.writeUInt16LE(e.date, 14); cd.writeUInt32LE(e.crc >>> 0, 16); cd.writeUInt32LE(e.raw.length, 20)
    cd.writeUInt32LE(e.size, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42)
    parts.push(head, name, e.raw)
    central.push(cd, name)
    offset += head.length + name.length + e.raw.length
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10)
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cdBuf, end])
}

/** 바뀐 파일만 다시 압축하고, 나머지는 원래 압축 그대로 같은 순서로 묶는다 (mimetype이 맨 앞·무압축인 것도 그대로) */
export function rezip(zip: Zip, changed: Map<string, Buffer>): Buffer {
  return writeZip(zip.entries().map(e => {
    const data = changed.get(e.name)
    if (!data) return e
    const method = e.method === 0 ? 0 : 8
    return { ...e, method, crc: crc32(data), size: data.length, raw: method === 0 ? data : deflateRawSync(data) }
  }))
}

/** 관계 파일(_rels/*.rels)의 상대 경로를 압축 안 경로로 푼다 */
export function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}
