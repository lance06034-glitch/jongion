// 올린 원본 문서를 형식에 맞는 읽기로 보내 블록 목록을 만든다.
import type { StructDoc } from '../../shared/blocks.ts'
import { readZip, ZipError } from './zip.ts'

export const STRUCT_EXTS = ['hwp', 'hwpx', 'docx', 'pptx', 'xlsx']

export class ParseError extends Error { }

/** hwp는 한컴오피스로 HWPX로 바꾼 뒤 읽는다 (toHwpx를 넘겨받는다) */
export async function parseStructure(bytes: Uint8Array, ext: string, toHwpx?: (b: Uint8Array) => Promise<Uint8Array>): Promise<StructDoc> {
  ext = ext.toLowerCase()
  if (ext === 'hwp') {
    if (!toHwpx) throw new ParseError('한글(.hwp) 파일은 한컴오피스가 있어야 글자를 읽을 수 있습니다.')
    bytes = await toHwpx(bytes)
    ext = 'hwpx'
  }
  let zip
  try { zip = readZip(bytes) } catch (e) {
    throw new ParseError(e instanceof ZipError ? e.message : '문서를 열 수 없습니다.')
  }
  switch (ext) {
    case 'hwpx': return (await import('./hwpx.ts')).parseHwpx(zip)
    case 'docx': return (await import('./docx.ts')).parseDocx(zip)
    case 'pptx': return (await import('./pptx.ts')).parsePptx(zip)
    case 'xlsx': return (await import('./xlsx.ts')).parseXlsx(zip)
    default: throw new ParseError(`.${ext} 파일은 글자 구조를 읽을 수 없습니다.`)
  }
}
