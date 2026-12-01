import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { Readable } from 'node:stream'
import { FILES, ROOT, one } from './db.ts'
import { PORT, lanUrls } from './net.ts'
import { teacher } from './teacher.ts'
import { student } from './student.ts'

const app = new Hono()
const DIST = join(ROOT, 'dist')

app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Frame-Options', 'SAMEORIGIN')
})

app.onError((e, c) => {
  if (e instanceof SyntaxError) return c.json({ error: '요청 내용을 읽을 수 없습니다.' }, 400)
  console.error(new Date().toISOString(), c.req.method, c.req.path, e)
  return c.json({ error: '처리 중 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.' }, 500)
})

// 다른 사이트가 교사의 로그인 상태를 빌려 요청하는 것을 막는다
app.use('/api/*', async (c, next) => {
  if (c.req.method !== 'GET') {
    const origin = c.req.header('origin')
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host')
    if (origin && host && new URL(origin).host !== host) return c.json({ error: '허용되지 않은 요청입니다.' }, 403)
  }
  await next()
  c.header('Cache-Control', c.res.headers.get('cache-control') ?? 'no-store')
})

app.route('/api/s', student)
// 문항 그림: 추측할 수 없는 번호로만 열린다
app.get('/img/:id', async c => {
  const a = one("SELECT id, mime FROM assets WHERE id = ? AND kind = 'crop'", c.req.param('id'))
  if (!a) return c.notFound()
  return c.body(await readFile(join(FILES, a.id)) as any, 200, { 'content-type': a.mime, 'cache-control': 'public, max-age=31536000, immutable' })
})
app.route('/api', teacher)

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon',
  '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream', '.icc': 'application/octet-stream',
}
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' data: blob:; object-src 'self' blob:; frame-src 'self' blob:"

app.get('*', async c => {
  let rel = decodeURIComponent(new URL(c.req.url).pathname)
  let file = normalize(join(DIST, rel))
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) { rel = '/index.html'; file = join(DIST, 'index.html') }
  if (!existsSync(file)) return c.text('화면 파일이 없습니다. "npm run build"를 먼저 실행해 주세요.', 503)
  const ext = extname(file)
  const headers: Record<string, string> = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  }
  if (ext === '.html') { headers['content-security-policy'] = CSP; return c.body(await readFile(file) as any, 200, headers) }
  return c.body(Readable.toWeb(createReadStream(file)) as any, 200, headers)
})

const server = serve({ fetch: app.fetch, port: PORT, hostname: '0.0.0.0' }, () => {
  console.log('\n  종이온이 실행 중입니다.\n')
  console.log(`  교사용  : http://localhost:${PORT}`)
  for (const u of lanUrls()) console.log(`  학생용  : ${u.url}   (${u.name})`)
  console.log('\n  이 창을 닫으면 학생 접속이 끊깁니다.\n')
})

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `
  이미 실행 중입니다. http://localhost:${PORT} 로 접속하세요.
` : e)
  process.exit(1)
})
