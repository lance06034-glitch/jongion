// PDF를 화면에서 그리는 데 필요한 글꼴·문자표 파일을 public 으로 복사한다
import { cpSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  mkdirSync(join(root, 'public', 'pdfjs', d), { recursive: true })
  cpSync(join(root, 'node_modules', 'pdfjs-dist', d), join(root, 'public', 'pdfjs', d), { recursive: true })
}
console.log('pdfjs 자료 복사 완료')
