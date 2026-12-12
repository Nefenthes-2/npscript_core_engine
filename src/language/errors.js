export class NPScriptError extends Error {
  constructor(code, path, message, trace = []) {
    const chain = trace.length
      ? ' (' + trace.slice(0, 4).join(' → ') + (trace.length > 4 ? ' …' : '') + ')'
      : ''
    super(path + ': ' + message + chain)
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

export function fields(obj, allowed, path) {
  for (const key of Object.keys(object(obj, path))) {
    if (!allowed.includes(key)) fail('KEY', path + '.' + key, 'неизвестное поле')
  }
}

export function identifier(name, path) {
  if (
    typeof name !== 'string' ||
    !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ||
    ['true', 'false', 'null', '__proto__', 'constructor', 'prototype'].includes(name)
  ) {
    fail('NAME', path, 'недопустимое имя "' + name + '"')
  }
  return name
}
