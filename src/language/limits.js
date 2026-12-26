import { fail } from './errors.js'

export const limits = Object.freeze({
  fileBytes: 16 * 1024 * 1024,
  depth: 96,
  nodes: 100000,
  characters: 4000000,
  key: 1024,
  formula: 16384,
  tokens: 4096,
  members: 20000,
  cells: 50000,
  evaluations: 250000,
  steps: 10000,
})

export function depthLimit(depth, path) {
  if (depth > limits.depth) fail('LIMIT', path, 'превышена глубина вложенности')
}

// Проверяем до клонирования. Повторные вхождения считаются отдельно, как при записи JSON.
export function inputCounter(size = { nodes: 0, characters: 0 }) {
  function visit(item, at, depth) {
    depthLimit(depth, at)
    if (typeof item === 'string') size.characters += item.length
    if (++size.nodes > limits.nodes || size.characters > limits.characters)
      fail('LIMIT', at, 'превышен размер входных данных')
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)) return
    if (typeof item !== 'object') fail('TYPE', at, 'ожидалось значение JSON')
    const array = Array.isArray(item)
    const proto = Object.getPrototypeOf(item)
    if (!array && proto !== null && proto !== Object.prototype) fail('TYPE', at, 'ожидался объект JSON')
    if (array && item.length > limits.nodes) fail('LIMIT', at, 'слишком длинный список')
    const keys = Object.keys(item)
    if (array && (keys.length !== item.length || keys.some((key, i) => key !== String(i))))
      fail('TYPE', at, 'нужен плотный массив JSON')
    for (const key of keys) {
      if (key.length > limits.key) fail('LIMIT', at, 'слишком длинный ключ')
      size.characters += key.length
      const desc = Object.getOwnPropertyDescriptor(item, key)
      if (!Object.hasOwn(desc, 'value')) fail('TYPE', at, 'ожидалось свойство данных')
      const child = array ? at + '[' + key + ']' : (at === '$' ? '' : at + '.') + key
      visit(desc.value, child, depth + 1)
    }
  }
  return (value, path = '$', depth = 0) => {
    visit(value, path, depth)
    return value
  }
}

export function validateInput(value, path) {
  return inputCounter()(value, path)
}

export function budget(max = limits.evaluations) {
  if (!Number.isSafeInteger(max) || max < 1)
    fail('LIMIT', 'maxEvaluations', 'нужен целый положительный предел')
  let remaining = max
  let depth = 0
  function spend(path, amount = 1) {
    remaining -= amount
    if (remaining < 0) fail('LIMIT', path, 'превышен бюджет вычислений')
  }
  // Локально короткие функции могут вызывать друг друга из глубоко вложенных выражений.
  spend.run = (path, fn, ctx) => {
    spend(path)
    depthLimit(depth + 1, path)
    depth++
    try {
      return fn(ctx)
    } finally {
      depth--
    }
  }
  return spend
}
