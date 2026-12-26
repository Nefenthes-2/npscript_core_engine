import { fail, ScriptSyntaxError } from './errors.js'
import { depthLimit, limits, validateInput } from './limits.js'

// Строковый синтаксис NP Script и его JSON-дерево.
// Приоритеты от слабого к сильному: ?: , || , && , сравнения , + - , * / % , унарные ! - , доступ к полю и вызов.

const IDENT_START = /[\p{L}_]/u
const IDENT_PART = /[\p{L}\p{N}_]/u
const TWO_CHAR = new Set(['==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '=>'])
const ONE_CHAR = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '!',
  '?',
  ':',
  '(',
  ')',
  ',',
  '.',
  '=',
  '[',
  ']',
])
const ASSIGN = new Set(['=', '+=', '-=', '*='])
const LITERALS = { true: true, false: false, null: null }

export const BINARY = {
  '||': { prec: 2, name: 'or' },
  '&&': { prec: 3, name: 'and' },
  '==': { prec: 4, name: '==' },
  '!=': { prec: 4, name: '!=' },
  '<': { prec: 4, name: '<' },
  '<=': { prec: 4, name: '<=' },
  '>': { prec: 4, name: '>' },
  '>=': { prec: 4, name: '>=' },
  '+': { prec: 5, name: '+' },
  '-': { prec: 5, name: '-' },
  '*': { prec: 6, name: '*' },
  '/': { prec: 6, name: '/' },
  '%': { prec: 6, name: '%' },
}

function tokenize(src, path) {
  const tokens = []
  let i = 0
  while (i < src.length) {
    if (tokens.length >= limits.tokens) fail('LIMIT', path, 'слишком много лексем в формуле')
    const ch = src[i]
    if (/\s/.test(ch)) {
      i += 1
    } else if (/[0-9]/.test(ch)) {
      const start = i
      while (i < src.length && /[0-9]/.test(src[i])) i += 1
      if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
        i += 1
        while (i < src.length && /[0-9]/.test(src[i])) i += 1
      }
      if (src[i] === 'e' || src[i] === 'E') {
        i++
        if (src[i] === '-' || src[i] === '+') i++
        if (!/[0-9]/.test(src[i] ?? '')) throw new ScriptSyntaxError('ожидалась степень числа', i, path)
        while (i < src.length && /[0-9]/.test(src[i])) i++
      }
      if (i < src.length && IDENT_START.test(src[i])) {
        throw new ScriptSyntaxError(`неожиданный символ "${src[i]}" после числа`, i, path)
      }
      tokens.push({ type: 'num', value: Number(src.slice(start, i)), pos: start })
    } else if (IDENT_START.test(ch)) {
      const start = i
      while (i < src.length && IDENT_PART.test(src[i])) i += 1
      tokens.push({ type: 'ident', value: src.slice(start, i), pos: start })
    } else if (ch === "'" || ch === '"') {
      const start = i
      let text = ''
      i += 1
      for (;;) {
        if (i >= src.length) throw new ScriptSyntaxError('строка не закрыта кавычкой', start, path)
        if (src[i] === '\\' && (src[i + 1] === ch || src[i + 1] === '\\')) {
          text += src[i + 1]
          i += 2
        } else if (src[i] === ch) {
          i += 1
          break
        } else {
          text += src[i]
          i += 1
        }
      }
      tokens.push({ type: 'str', value: text, pos: start })
    } else if (TWO_CHAR.has(src.slice(i, i + 2))) {
      tokens.push({ type: 'op', value: src.slice(i, i + 2), pos: i })
      i += 2
    } else if (ONE_CHAR.has(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i })
      i += 1
    } else {
      throw new ScriptSyntaxError(`неожиданный символ "${ch}"`, i, path)
    }
  }
  tokens.push({ type: 'eof', value: 'конец строки', pos: src.length })
  return tokens
}

class Parser {
  constructor(src, path) {
    this.path = path
    this.tokens = tokenize(src, path)
    this.index = 0
    this.depth = 0
  }

  peek() {
    return this.tokens[this.index]
  }

  next() {
    const token = this.tokens[this.index]
    this.index += 1
    return token
  }

  isOp(value) {
    const t = this.peek()
    return t.type === 'op' && t.value === value
  }

  fail(detail, token = this.peek()) {
    throw new ScriptSyntaxError(detail, token.pos, this.path)
  }

  expectOp(value) {
    if (!this.isOp(value)) this.fail(`ожидалось "${value}", найдено "${this.peek().value}"`)
    return this.next()
  }

  expectEnd() {
    const t = this.peek()
    if (t.type !== 'eof') this.fail(`лишнее "${t.value}"`)
  }

  parseExpr(minPrec = 1) {
    depthLimit(++this.depth, this.path)
    const node = this.parseBinary(minPrec)
    this.depth--
    return node
  }

  parseBinary(minPrec) {
    if (
      minPrec === 1 &&
      this.peek().type === 'ident' &&
      this.tokens[this.index + 1]?.type === 'op' &&
      this.tokens[this.index + 1].value === '=>'
    ) {
      const param = this.next().value
      this.next()
      return { lambda: [param, this.parseExpr()] }
    }
    let left = this.parseUnary()
    for (;;) {
      const t = this.peek()
      const binary = t.type === 'op' ? BINARY[t.value] : undefined
      if (binary && binary.prec >= minPrec) {
        this.next()
        const right = this.parseExpr(binary.prec + 1)
        left = { [binary.name]: [left, right] }
      } else if (this.isOp('?') && minPrec <= 1) {
        this.next()
        const yes = this.parseExpr(1)
        this.expectOp(':')
        const no = this.parseExpr(1)
        left = { if: [left, yes, no] }
      } else {
        return left
      }
    }
  }

  parseUnary() {
    const prefix = []
    while (this.isOp('!') || this.isOp('-')) {
      prefix.push(this.next().value)
      depthLimit(prefix.length, this.path)
    }
    let node = this.parsePrimary()
    while (this.isOp('[') || this.isOp('.')) {
      if (this.next().value === '[') {
        const key = this.parseExpr()
        this.expectOp(']')
        node = { get: [node, key] }
      } else {
        const key = this.next()
        if (key.type !== 'ident') this.fail('ожидалось имя поля', key)
        node = { get: [node, key.value] }
      }
    }
    while (prefix.length) {
      if (prefix.pop() === '!') node = { not: [node] }
      else node = typeof node === 'number' ? -node : { '-': [node] }
    }
    return node
  }

  parsePrimary() {
    const t = this.next()
    if (t.type === 'num' || t.type === 'str') return t.value
    if (t.type === 'op' && t.value === '(') {
      const inner = this.parseExpr(1)
      this.expectOp(')')
      return inner
    }
    if (t.type === 'op' && t.value === '[') {
      const items = []
      while (!this.isOp(']')) {
        items.push(this.parseExpr())
        if (!this.isOp(',')) break
        this.next()
      }
      this.expectOp(']')
      return items
    }
    if (t.type === 'ident') {
      if (Object.hasOwn(LITERALS, t.value) && !this.isOp('.') && !this.isOp('(')) return LITERALS[t.value]
      return this.parsePath(t)
    }
    if (t.type === 'eof') this.fail('выражение оборвано', t)
    return this.fail(`неожиданное "${t.value}"`, t)
  }

  parsePath(first) {
    const segments = [first.value]
    while (this.isOp('.')) {
      this.next()
      const seg = this.next()
      if (seg.type !== 'ident') this.fail('после точки ожидалось имя поля', seg)
      segments.push(seg.value)
    }
    if (!this.isOp('(')) return { var: segments.join('.') }

    // f(x) и запись через точку: items.count() равно count(items).
    const open = this.next()
    const name = segments.pop()
    if (name === 'var') this.fail('"var" нельзя вызывать как функцию', open)
    const args = segments.length ? [{ var: segments.join('.') }] : []
    if (!this.isOp(')')) {
      for (;;) {
        args.push(this.parseExpr(1))
        if (this.isOp(',')) this.next()
        else break
      }
    }
    this.expectOp(')')
    return { [name]: args }
  }
}

function isVarNode(node) {
  return node !== null && typeof node === 'object' && !Array.isArray(node) && typeof node.var === 'string'
}

function requireString(src, path) {
  if (typeof src === 'string' && src.length > limits.formula) fail('LIMIT', path, 'слишком длинная формула')
  if (typeof src !== 'string' || src.trim() === '') {
    throw new ScriptSyntaxError('пустое выражение', 0, path)
  }
}

export function parseExpression(src, path = '$') {
  requireString(src, path)
  const parser = new Parser(src, path)
  const tree = parser.parseExpr(1)
  const t = parser.peek()
  if (t.type === 'op' && ASSIGN.has(t.value)) {
    parser.fail('присваивание допустимо только в эффектах')
  }
  parser.expectEnd()
  return validateInput(tree, path)
}

// Строка эффекта: присваивание (=, +=, -=, *=) или вызов функции-эффекта.
export function parseStatement(src, path = '$') {
  requireString(src, path)
  const parser = new Parser(src, path)
  const left = validateInput(parser.parseExpr(1), path)
  const t = parser.peek()
  if (t.type === 'op' && ASSIGN.has(t.value)) {
    if (!isVarNode(left)) parser.fail('слева от присваивания должен быть путь вида target.value')
    parser.next()
    const right = validateInput(parser.parseExpr(1), path)
    parser.expectEnd()
    if (t.value === '=') return { set: [left, right] }
    if (t.value === '+=') return { add: [left, right] }
    if (t.value === '-=') return { sub: [left, right] }
    return { set: [left, { '*': [left, right] }] }
  }
  parser.expectEnd()
  return left
}
