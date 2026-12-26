export class NPScriptError extends Error {
  constructor(code, path, message, trace = []) {
    const chain = trace.length
      ? ' (' + trace.slice(0, 4).map(display).join(' → ') + (trace.length > 4 ? ' …' : '') + ')'
      : ''
    super(display(path) + ': ' + display(message) + chain)
    this.name = 'NPScriptError'
    this.code = code
    this.path = path
    this.detail = message
    this.trace = [...trace]
  }

  toJSON() {
    return { code: this.code, path: this.path, message: this.detail, trace: this.trace }
  }
}

export class ScriptSyntaxError extends NPScriptError {
  constructor(message, pos, path) {
    super('SYNTAX', path || '$', 'символ ' + (pos + 1) + ', ' + message)
    this.position = pos
  }

  toJSON() {
    return { ...super.toJSON(), position: this.position }
  }
}

export function fail(code, path, message, trace) {
  throw new NPScriptError(code, path, message, trace)
}

export function diagnostic(error, detailed = false) {
  if (!(error instanceof NPScriptError)) return String(error.message ?? error)
  if (!detailed) return error.message
  return JSON.stringify(error, null, 2)
}

export function object(value, path) {
  if (!value || Array.isArray(value) || typeof value !== 'object') fail('SHAPE', path, 'ожидался объект')
  return value
}

// Не вызываем toString самого значения при диагностике неправильного типа из JSON.
export function display(value) {
  if (Array.isArray(value)) return 'массив'
  if (value !== null && typeof value === 'object') return 'объект'
  const text = String(value)
  return text.length > 120 ? text.slice(0, 120) + '…' : text
}

export function fields(obj, allowed, path) {
  const keys = new Set(allowed)
  for (const key of Object.keys(object(obj, path))) {
    if (!keys.has(key)) fail('KEY', path + '.' + key, 'неизвестное поле')
  }
}

export function identifier(name, path) {
  if (
    typeof name !== 'string' ||
    !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ||
    ['true', 'false', 'null', '__proto__', 'constructor', 'prototype'].includes(name)
  ) {
    fail('NAME', path, typeof name === 'string' ? 'недопустимое имя "' + display(name) + '"' : 'ожидалось имя')
  }
  return name
}
