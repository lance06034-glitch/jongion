// 오피스·한컴 문서 속 XML을 읽는 작은 파서. 프로그램이 만든 올바른 XML만 다루면 되므로 간단하게 둔다.

export interface El {
  /** 접두어를 뗀 이름 (hp:p → p) */
  n: string
  /** 속성 (접두어 포함 그대로: r:id, xml:space) */
  a: Record<string, string>
  c: (El | string)[]
  /** 원문에서 여는 태그가 시작하는 자리와, 닫는 태그가 끝난 다음 자리 (원본을 고쳐 쓸 때 쓴다) */
  o: number
  e: number
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
export const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
  }
  return ENT[e] ?? m
})

const local = (q: string) => q.slice(q.indexOf(':') + 1)
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

export function parseXml(src: string): El {
  const root: El = { n: '#root', a: {}, c: [], o: 0, e: src.length }
  const stack: El[] = [root]
  TOKEN.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TOKEN.exec(src))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.c.push(m[1])
    else if (m[2] !== undefined) { if (stack.length > 1) stack.pop()!.e = TOKEN.lastIndex }
    else if (m[3] !== undefined) {
      const a: Record<string, string> = {}
      if (m[4]) for (const x of m[4].matchAll(ATTR)) a[x[1]] = decode(x[2] ?? x[3] ?? '')
      const el: El = { n: local(m[3]), a, c: [], o: m.index, e: TOKEN.lastIndex }
      top.c.push(el)
      if (!m[5]) stack.push(el)
    } else if (m[6] !== undefined && stack.length > 1) top.c.push(decode(m[6]))
  }
  return (root.c.find(x => typeof x !== 'string') as El | undefined) ?? root
}

export const isEl = (x: El | string): x is El => typeof x !== 'string'

/** 바로 아래 자식 중 이름이 맞는 것 */
export function kids(e: El | undefined, name?: string): El[] {
  if (!e) return []
  const out: El[] = []
  for (const c of e.c) if (typeof c !== 'string' && (!name || c.n === name)) out.push(c)
  return out
}
export const kid = (e: El | undefined, name: string): El | undefined => kids(e, name)[0]

/** 이름이 맞는 모든 자손 (문서 순서). stop에 든 이름 아래로는 내려가지 않는다 */
export function all(e: El | undefined, name: string, stop?: Set<string>): El[] {
  const out: El[] = []
  const walk = (x: El) => {
    for (const c of x.c) {
      if (typeof c === 'string') continue
      if (c.n === name) out.push(c)
      if (!stop?.has(c.n)) walk(c)
    }
  }
  if (e) walk(e)
  return out
}
export const find = (e: El | undefined, name: string): El | undefined => all(e, name)[0]

/** 안에 든 글을 모두 이어 붙인다 */
export function textOf(e: El | undefined): string {
  if (!e) return ''
  let s = ''
  for (const c of e.c) s += typeof c === 'string' ? c : textOf(c)
  return s
}

/** a:path처럼 이어진 자식 경로를 따라간다 */
export function path(e: El | undefined, ...names: string[]): El | undefined {
  let cur = e
  for (const n of names) cur = kid(cur, n)
  return cur
}
