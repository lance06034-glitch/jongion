// 형식별 읽기가 함께 쓰는 것: 색 정리, 자동 번호 글자, 수식 → LaTeX
import { type El, kid, kids, textOf } from './xml.ts'

/** '#FF0000', 'FF0000', 'FFFF0000'(ARGB) → '#FF0000'. 검정·자동은 없음으로 본다 */
export function normColor(v: string | undefined): string | undefined {
  if (!v) return undefined
  let h = v.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{8}$/.test(h)) h = h.slice(2)
  if (!/^[0-9A-F]{6}$/.test(h) || h === '000000') return undefined
  return '#' + h
}

// ---------- 자동 번호 ----------
const SEQ: Record<string, string> = {
  hangul: '가나다라마바사아자차카타파하',
  jamo: 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ',
  circledHangul: '㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻',
  circledJamo: '㉠㉡㉢㉣㉤㉥㉦㉧㉨㉩㉪㉫㉬㉭',
  hanNum: '일이삼사오육칠팔구십',
  ideo: '一二三四五六七八九十',
}
const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
const roman = (n: number) => { let s = ''; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v } return s }
const pick = (set: string, n: number) => [...set][(n - 1) % [...set].length] ?? String(n)

/** 한컴(DIGIT, CIRCLED_DIGIT…)과 워드(decimal, decimalEnclosedCircle…)의 번호 모양을 글자로 */
export function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case 'CIRCLED_DIGIT': case 'decimalEnclosedCircle': case 'decimalEnclosedCircleChinese': case 'circleNumDbPlain': case 'circleNumWdBlackPlain': case 'circleNumWdWhitePlain':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : String(n)
    case 'decimalEnclosedParen': return n >= 1 && n <= 20 ? String.fromCodePoint(0x2474 + n - 1) : `(${n})`
    case 'HANGUL_SYLLABLE': case 'ganada': case 'koreanLegal': return pick(SEQ.hangul, n)
    case 'HANGUL_JAMO': case 'chosung': return pick(SEQ.jamo, n)
    case 'CIRCLED_HANGUL_SYLLABLE': return pick(SEQ.circledHangul, n)
    case 'CIRCLED_HANGUL_JAMO': return pick(SEQ.circledJamo, n)
    case 'HANGUL_PHONETIC': case 'koreanCounting': case 'koreanDigital': case 'koreanDigital2': return pick(SEQ.hanNum, n)
    case 'IDEOGRAPH': case 'ideographDigital': case 'chineseCounting': return pick(SEQ.ideo, n)
    case 'LATIN_SMALL': case 'lowerLetter': case 'alphaLcPeriod': case 'alphaLcParenR': case 'alphaLcParenBoth': return String.fromCharCode(97 + (n - 1) % 26)
    case 'LATIN_CAPITAL': case 'upperLetter': case 'alphaUcPeriod': case 'alphaUcParenR': case 'alphaUcParenBoth': return String.fromCharCode(65 + (n - 1) % 26)
    case 'CIRCLED_LATIN_SMALL': return String.fromCodePoint(0x24d0 + (n - 1) % 26)
    case 'CIRCLED_LATIN_CAPITAL': return String.fromCodePoint(0x24b6 + (n - 1) % 26)
    case 'ROMAN_SMALL': case 'lowerRoman': case 'romanLcPeriod': case 'romanLcParenR': case 'romanLcParenBoth': return roman(n)
    case 'ROMAN_CAPITAL': case 'upperRoman': case 'romanUcPeriod': case 'romanUcParenR': case 'romanUcParenBoth': return roman(n).toUpperCase()
    case 'decimalZero': return String(n).padStart(2, '0')
    case 'none': case 'NONE': return ''
    default: return String(n)
  }
}

// ---------- 한컴 수식 → LaTeX ----------
const GREEK = new Set('alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'.split(' '))
const GREEK_UPPER = new Set('gamma delta theta lambda xi pi sigma upsilon phi psi omega'.split(' '))
const WORDS: Record<string, string> = {
  times: '\\times', div: '\\div', cdot: '\\cdot', le: '\\le', leq: '\\le', ge: '\\ge', geq: '\\ge', ne: '\\ne', neq: '\\ne',
  inf: '\\infty', infty: '\\infty', infinity: '\\infty', approx: '\\approx', sim: '\\sim', simeq: '\\simeq', equiv: '\\equiv', therefore: '\\therefore', because: '\\because',
  angle: '\\angle', triangle: '\\triangle', perp: '\\perp', deg: '^{\\circ}', cdots: '\\cdots', ldots: '\\ldots', in: '\\in', notin: '\\notin',
  subset: '\\subset', supset: '\\supset', subseteq: '\\subseteq', cup: '\\cup', cap: '\\cap', emptyset: '\\emptyset', smallinter: '\\cap', smallunion: '\\cup',
  rarrow: '\\rightarrow', larrow: '\\leftarrow', lrarrow: '\\leftrightarrow', uparrow: '\\uparrow', downarrow: '\\downarrow',
  sin: '\\sin', cos: '\\cos', tan: '\\tan', log: '\\log', ln: '\\ln', exp: '\\exp', lim: '\\lim', sum: '\\sum', int: '\\int', oint: '\\oint',
  prod: '\\prod', partial: '\\partial', prime: "'", circ: '\\circ', pm: '\\pm', mp: '\\mp', nabla: '\\nabla', forall: '\\forall', exist: '\\exists',
}
const UPPER_WORDS: Record<string, string> = { RARROW: '\\Rightarrow', LARROW: '\\Leftarrow', LRARROW: '\\Leftrightarrow' }
const OPS: Record<string, string> = { '+-': '\\pm', '-+': '\\mp', '<=': '\\le', '>=': '\\ge', '!=': '\\ne', '->': '\\rightarrow' }
const UNARY: Record<string, string> = { sqrt: '\\sqrt', bar: '\\overline', vec: '\\vec', hat: '\\hat', dot: '\\dot', ddot: '\\ddot', tilde: '\\tilde', under: '\\underline', rm: '\\mathrm', bold: '\\mathbf', it: '' }
const ENV: Record<string, string> = { matrix: 'matrix', pmatrix: 'pmatrix', bmatrix: 'bmatrix', dmatrix: 'vmatrix', cases: 'cases', pile: 'matrix', lpile: 'matrix', rpile: 'matrix', eqalign: 'aligned' }

const unwrap = (s: string) => {
  const t = s.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return t
  let d = 0
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '{') d++
    else if (t[i] === '}' && --d === 0 && i < t.length - 1) return t
  }
  return t.slice(1, -1).trim()
}

export function hwpEquationToLatex(src: string): string {
  const t = src.match(/\{|\}|\^|_|#|&|[A-Za-z]+|\d+(?:\.\d+)?|\+-|-\+|<=|>=|!=|->|\s+|[~`]|[^\s]/g) ?? []
  let i = 0
  const blank = (k: string | undefined) => k !== undefined && (/^\s+$/.test(k) || k === '~' || k === '`')
  const skip = () => { let s = false; while (blank(t[i])) { i++; s = true } return s }
  const atom = (): string | null => {
    skip()
    const k = t[i]
    if (k === undefined || k === '}' || k === '#' || k === '&') return null
    i++
    if (k === '{') { const s = seq(); if (t[i] === '}') i++; return `{${s}}` }
    if (OPS[k]) return ` ${OPS[k]} `
    if (!/^[A-Za-z]+$/.test(k)) return k
    const w = k.toLowerCase()
    if (w === 'root') { const n = atom() ?? ''; skip(); if (t[i]?.toLowerCase() === 'of') i++; return `\\sqrt[${unwrap(n)}]{${unwrap(atom() ?? '')}}` }
    if (w in UNARY) { const a = unwrap(atom() ?? ''); return UNARY[w] ? `${UNARY[w]}{${a}}` : a }
    if (w === 'left' || w === 'right') { skip(); const d = t[i++] ?? '.'; return `\\${w}${d === '{' ? '\\{' : d === '}' ? '\\}' : d} ` }
    if (w in ENV) {
      skip()
      if (t[i] !== '{') return ''
      i++
      const body = seq()
      if (t[i] === '}') i++
      return `\\begin{${ENV[w]}}${body}\\end{${ENV[w]}}`
    }
    if (UPPER_WORDS[k]) return ` ${UPPER_WORDS[k]} `
    if (GREEK.has(w)) return k === w ? `\\${w} ` : GREEK_UPPER.has(w) ? `\\${w[0].toUpperCase()}${w.slice(1)} ` : w[0].toUpperCase()
    if (WORDS[w]) return ` ${WORDS[w]} `
    return k
  }
  const seq = (): string => {
    const out: string[] = []
    const last = () => { while (out.length && out[out.length - 1] === ' ') out.pop(); return out.pop() ?? '' }
    for (;;) {
      if (skip() && out.length) out.push(' ')
      const k = t[i]
      if (k === undefined || k === '}') break
      const w = k.toLowerCase()
      if (k === '#') { i++; out.push(' \\\\ '); continue }
      if (k === '&') { i++; out.push(' & '); continue }
      if (w === 'over') { i++; const num = last(); out.push(`\\frac{${unwrap(num)}}{${unwrap(atom() ?? '')}}`); continue }
      if (k === '^' || k === '_' || w === 'sup' || w === 'sub' || w === 'from' || w === 'to') {
        i++
        const op = k === '^' || w === 'sup' || w === 'to' ? '^' : '_'
        const base = last()
        out.push(`${base}${op}{${unwrap(atom() ?? '')}}`)
        continue
      }
      const a = atom()
      if (a === null) { i++; continue }
      out.push(a)
    }
    return out.join('').replace(/\s+/g, ' ').trim()
  }
  return seq()
}

// ---------- 워드 수식(OMML) → LaTeX ----------
const NARY: Record<string, string> = { '∑': '\\sum', '∫': '\\int', '∏': '\\prod', '∬': '\\iint', '∮': '\\oint' }
export function ommlToLatex(e: El | undefined): string {
  if (!e) return ''
  const sub = (name: string) => ommlToLatex(kid(e, name))
  const inner = () => kids(e).filter(c => !c.n.endsWith('Pr')).map(ommlToLatex).join('')
  const prop = (pr: string, name: string) => kid(kid(e, pr), name)?.a['m:val']
  switch (e.n) {
    case 'r': return kids(e, 't').map(textOf).join('')
    case 'f': return `\\frac{${sub('num')}}{${sub('den')}}`
    case 'sSup': return `{${sub('e')}}^{${sub('sup')}}`
    case 'sSub': return `{${sub('e')}}_{${sub('sub')}}`
    case 'sSubSup': return `{${sub('e')}}_{${sub('sub')}}^{${sub('sup')}}`
    case 'sPre': return `{}_{${sub('sub')}}^{${sub('sup')}}${sub('e')}`
    case 'rad': { const d = sub('deg'); return d ? `\\sqrt[${d}]{${sub('e')}}` : `\\sqrt{${sub('e')}}` }
    case 'd': {
      const beg = prop('dPr', 'begChr') ?? '(', end = prop('dPr', 'endChr') ?? ')', sep = prop('dPr', 'sepChr') ?? ','
      return `${beg}${kids(e, 'e').map(ommlToLatex).join(sep)}${end}`
    }
    case 'nary': {
      const chr = prop('naryPr', 'chr') ?? '∫'
      const lo = sub('sub'), hi = sub('sup')
      return `${NARY[chr] ?? chr}${lo ? `_{${lo}}` : ''}${hi ? `^{${hi}}` : ''} ${sub('e')}`
    }
    case 'func': return `${sub('fName')} ${sub('e')}`
    case 'acc': return `\\hat{${sub('e')}}`
    case 'bar': return `\\overline{${sub('e')}}`
    case 'limLow': return `${sub('e')}_{${sub('lim')}}`
    case 'limUpp': return `${sub('e')}^{${sub('lim')}}`
    case 'm': return `\\begin{matrix}${kids(e, 'mr').map(r => kids(r, 'e').map(ommlToLatex).join(' & ')).join(' \\\\ ')}\\end{matrix}`
    case 'eqArr': return kids(e, 'e').map(ommlToLatex).join(' \\\\ ')
    default: return inner()
  }
}
