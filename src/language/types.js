import { display, fail, object, fields, identifier } from './errors.js'
import { budget, depthLimit, limits } from './limits.js'

export const primitive = new Set(['Number', 'Boolean', 'String', 'Null'])
export const optional = (t) => t.endsWith('?')
export const bare = (t) => (optional(t) ? t.slice(0, -1) : t)
export const collection = (t) => /^(List|Set|Map)</.test(bare(t))
export const element = (t) => bare(t).slice(t.startsWith('Map<') ? 11 : t.indexOf('<') + 1, -1)
export const reference = Symbol('NP Script entity')

// Считаем развёрнутый размер перед копированием. map может вернуть одну коллекцию много раз.
export function measure(value, spend, path, depth = 0) {
  depthLimit(depth, path)
  if (value?.[reference]) value = value.id
  spend(path, typeof value === 'string' ? 1 + Math.floor(value.length / 64) : 1)
  if (Array.isArray(value)) {
    for (const item of value) measure(item, spend, path, depth + 1)
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      spend(path, 1 + Math.floor(key.length / 64))
      measure(value[key], spend, path, depth + 1)
    }
  }
}

// Ссылки сравниваются по экземпляру, данные в разных копиях JSON — по содержимому.
export function sameValue(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || a[reference] || b[reference]) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
  )
}

export function schema() {
  return {
    types: new Map(),
    structs: new Map(),
    enums: new Map(),
    enumSets: new Map(),
    functions: new Map(),
  }
}

export function literalType(value) {
  if (value === null) return 'Null'
  if (typeof value === 'number') return 'Number'
  if (typeof value === 'string') return 'String'
  if (typeof value === 'boolean') return 'Boolean'
}

export function parseType(spec, model, path, depth = 0) {
  if (typeof spec !== 'string') fail('TYPE', path, 'укажите тип')
  depthLimit(depth, path)
  if (spec.length > limits.formula) fail('LIMIT', path, 'слишком длинная запись типа')
  const t = spec.replaceAll(/\s/g, '')
  if (optional(t)) {
    const base = parseType(bare(t), model, path, depth + 1)
    if (optional(base) || base === 'Null') fail('TYPE', path, 'лишний ? в типе ' + t)
    return base + '?'
  }
  if (primitive.has(t) || model.types.has(t) || model.structs.has(t) || model.enums.has(t)) return t
  if (t.startsWith('EntityRef<') && t.endsWith('>') && model.types.has(t.slice(10, -1)))
    return t.slice(10, -1)
  if (/^(List<|Set<|Map<String,).+>$/.test(t)) {
    const item = parseType(element(t), model, path, depth + 1)
    if (t.startsWith('Set<') && (model.structs.has(bare(item)) || collection(item))) {
      fail('TYPE', path, 'для Set нужны простые значения или ссылки')
    }
    const prefix = t.startsWith('Map<') ? 'Map<String,' : t.slice(0, t.indexOf('<') + 1)
    return prefix + item + '>'
  }
  fail('TYPE', path, 'неизвестный тип "' + spec + '"')
}

export function containsRef(t, model) {
  while (collection(t)) t = element(t)
  return model.types.has(bare(t))
}

export function accepts(expected, actual, model) {
  if (expected === actual || expected === 'Any' || actual === 'Any') return true
  if (actual === 'Null') return optional(expected)
  if (optional(actual) && !optional(expected)) return false
  const to = bare(expected),
    from = bare(actual)
  if (to === from) return true
  if (model.enums.has(to) && from === 'String') return true
  if (collection(to) && collection(from) && to.split('<')[0] === from.split('<')[0]) {
    return accepts(element(to), element(from), model)
  }
  return !!model.types.get(from)?.ancestors.includes(to)
}

export function expectType(expected, actual, model, path) {
  if (!accepts(expected, actual, model)) fail('TYPE', path, 'ожидался ' + expected + ', получен ' + actual)
}

// Граница между JSON и данными выполнения. Ссылки разрешаются после регистрации всех ID.
export function decode(value, t, model, path, resolve, spend = budget()) {
  if (value === null && (optional(t) || t === 'Null')) return null
  const type = bare(t)
  if (model.types.has(type)) {
    const row = value?.[reference] ? value : resolve?.(value, path)
    if (!row) fail('MISSING_REF', path, 'отсутствует ссылка на ' + type, [path, display(value)])
    if (!row.type.ancestors.includes(type))
      fail('REF_TYPE', path, 'нужен ' + type + ', получен ' + row.type.name, [path, row.id])
    return row
  }
  if (type.startsWith('Map<')) {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(object(value, path)).map(([k, v]) => [
          k,
          decode(v, element(type), model, path + '.' + k, resolve, spend),
        ]),
      ),
    )
  }
  if (collection(type)) {
    if (!Array.isArray(value)) fail('TYPE', path, 'ожидался массив для ' + type)
    const result = value.map((v, i) => decode(v, element(type), model, path + '[' + i + ']', resolve, spend))
    return Object.freeze(type.startsWith('Set<') ? [...new Set(result)] : result)
  }
  if (model.structs.has(type)) {
    const defs = model.structs.get(type)
    // Даже пустая запись разворачивается в поля со значением null.
    spend(path, defs.size)
    fields(value, [...defs.keys()], path)
    return Object.freeze(
      Object.fromEntries(
        [...defs].map(([key, fieldType]) => {
          const field = Object.hasOwn(value, key) ? value[key] : optional(fieldType) ? null : undefined
          return [key, decode(field, fieldType, model, path + '.' + key, resolve, spend)]
        }),
      ),
    )
  }
  if (model.enums.has(type)) {
    const allowed = model.enums.get(type)
    if (!model.enumSets.get(type).has(value))
      fail('ENUM', path, 'нужно одно из ' + allowed.slice(0, 8).join(', ') + (allowed.length > 8 ? '…' : ''))
    return value
  }
  if (literalType(value) !== type || (type === 'Number' && !Number.isFinite(value))) {
    fail('TYPE', path, 'ожидался ' + t + ', получено ' + display(value))
  }
  return value
}

export function encode(v) {
  if (v?.[reference]) return v.id
  if (Array.isArray(v)) return v.map(encode)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]))
  return v
}

export function declareValues(raw, model) {
  for (const [name, values] of Object.entries(object(raw.enums ?? {}, 'enums'))) {
    const path = 'enums.' + name
    identifier(name, path)
    if (
      primitive.has(name) ||
      model.types.has(name) ||
      !Array.isArray(values) ||
      !values.length ||
      new Set(values).size !== values.length
    )
      fail('ENUM', path, 'нужны новое имя типа и уникальные варианты')
    for (const value of values) identifier(value, path)
    model.enums.set(name, values)
    model.enumSets.set(name, new Set(values))
  }
  const structs = object(raw.structs ?? {}, 'structs')
  for (const name of Object.keys(structs)) {
    identifier(name, 'structs')
    if (primitive.has(name) || model.types.has(name) || model.enums.has(name))
      fail('NAME', 'structs.' + name, 'тип уже определён')
    model.structs.set(name, new Map())
  }
  for (const [name, spec] of Object.entries(structs)) {
    const path = 'structs.' + name
    for (const [field, t] of Object.entries(object(spec, path))) {
      identifier(field, path)
      const parsed = parseType(t, model, path + '.' + field)
      if (containsRef(parsed, model)) fail('TYPE', path + '.' + field, 'ссылки объявляются в relations')
      model.structs.get(name).set(field, parsed)
    }
  }
}
