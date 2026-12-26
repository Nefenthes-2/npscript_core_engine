import { fail, identifier } from './errors.js'
import { parseExpression } from './parser.js'
import { depthLimit, limits } from './limits.js'
import {
  accepts,
  bare,
  collection,
  element,
  expectType,
  literalType,
  measure,
  reference,
  schema,
  sameValue,
} from './types.js'
import { arity, asBool, asNumber, dice, math, selectors } from './operators.js'

const literal = (value, type = literalType(value)) => ({ type, value, constant: true, run: () => value })
const computed = (type, run) => ({ type, run })
const own = (obj, key) => obj != null && Object.hasOwn(obj, key)

export function toTree(node, path = '$') {
  return typeof node === 'string' ? parseExpression(node, path) : structuredClone(node)
}

export function compilation(model = schema(), settings = {}) {
  return {
    model,
    open: false,
    random: false,
    calls: new Set(),
    reads: new Set(),
    touched: new Set(),
    folded: 0,
    ...settings,
  }
}

function sameType(a, b, model, path) {
  if (a === 'Null' && b !== 'Null') return bare(b) + '?'
  if (b === 'Null' && a !== 'Null') return bare(a) + '?'
  if (accepts(a, b, model)) return a
  if (accepts(b, a, model)) return b
  fail('TYPE', path, 'несовместимые типы ' + a + ' и ' + b)
}

function member(parent, key, state, path, source = key) {
  const { model } = state
  const type = bare(parent.type)
  identifier(key, path)
  let resultType, slot
  if (model.types.has(type)) {
    state.touched.add(type)
    const field = model.types.get(type).fields.get(key)
    if (!field && key !== 'id') fail('FIELD', path, 'у ' + type + ' нет поля "' + key + '"')
    slot = field?.slot
    resultType = field?.type ?? 'String'
  } else if (model.structs.has(type)) {
    resultType = model.structs.get(type).get(key)
    if (!resultType) fail('FIELD', path, 'у ' + type + ' нет поля "' + key + '"')
  } else if (type === 'Any') {
    resultType = 'Any'
  } else {
    fail('FIELD', path, 'у ' + type + ' нет поля "' + key + '"')
  }

  return computed(resultType, (ctx) => {
    const obj = parent.run(ctx)
    if (obj == null) fail('MISSING_REF', path, 'нельзя получить "' + key + '" по пустой ссылке', [source])
    if (obj[reference]) {
      if (slot !== undefined) return ctx.read(obj, slot)
      if (key === 'id') return obj.id
      fail('FIELD', path, 'поле не связано с типом')
    }
    if (!own(obj, key)) fail('FIELD', path, 'нет поля "' + key + '"')
    return obj[key]
  })
}

export function bindPath(ref, env, state, path) {
  if (typeof ref !== 'string') fail('NAME', path, 'ожидался путь через точку')
  if (ref.length > limits.formula) fail('LIMIT', path, 'слишком длинный путь')
  const [name, ...parts] = ref.split('.')
  depthLimit(parts.length, path)
  identifier(name, path)
  if (state.model.enums.has(name)) {
    if (parts.length !== 1 || !state.model.enumSets.get(name).has(parts[0]))
      fail('ENUM', path, 'неизвестное значение ' + ref)
    return literal(parts[0], name)
  }
  if (!env.has(name) && !state.open) fail('NAME', path, 'неизвестное имя "' + name + '"')
  let read = computed(env.get(name) ?? 'Any', (ctx) => {
    ctx.spend(path, parts.length + 1)
    if (!own(ctx.vars, name)) fail('NAME', path, 'не задано значение "' + name + '"')
    return ctx.vars[name]
  })
  for (const key of parts) read = member(read, key, state, path, ref)
  state.reads.add(ref)
  return state.present?.has(ref) ? { ...read, type: bare(read.type) } : read
}

// Проверка ссылки действует только в выбранной ветви чистого выражения.
// Нельзя переносить её через do: команды могут успеть заменить владельца.
function guardedPaths(condition, truth) {
  if (!condition || typeof condition !== 'object') return []
  if (Array.isArray(condition.not)) return guardedPaths(condition.not[0], !truth)
  const all = condition[truth ? 'and' : 'or']
  if (Array.isArray(all)) return all.flatMap((x) => guardedPaths(x, truth))
  const args = condition[truth ? '!=' : '==']
  if (!Array.isArray(args)) return []
  const checked = args[0] === null ? args[1] : args[1] === null ? args[0] : null
  return checked?.var ? [checked.var] : []
}

function selector(op, args, env, state, path) {
  const { model } = state
  arity(args, ['sum', 'count'].includes(op) ? 1 : 2, 2, path)
  const list = expression(args[0], env, state, path + '[0]')
  if (list.type !== 'Any' && !/^(List|Set)</.test(list.type)) fail('TYPE', path, 'нужен List или Set')
  const item = list.type === 'Any' ? 'Any' : element(list.type)
  let key, body
  if (args.length === 2) {
    const lambda = args[1]?.lambda
    if (!Array.isArray(lambda) || lambda.length !== 2 || Object.keys(args[1]).length !== 1) {
      fail('LAMBDA', path + '[1]', 'ожидалась лямбда вида x => x.value')
    }
    key = identifier(lambda[0], path + '[1]')
    if (env.has(key) || state.model.enums.has(key)) fail('NAME', path, 'имя параметра уже занято: ' + key)
    body = expression(lambda[1], new Map(env).set(key, item), state, path + '[1].lambda[1]')
  }
  const test = ['filter', 'all', 'any', 'count'].includes(op)
  if (body && test) expectType('Boolean', body.type, model, path)
  if (['sum', 'min_by', 'max_by', 'sort_by'].includes(op))
    expectType('Number', body?.type ?? item, model, path)
  const choice = item === 'Any' ? 'Any' : bare(item) + '?'
  const result = {
    filter: 'List<' + item + '>',
    map: 'List<' + body?.type + '>',
    sort_by: 'List<' + item + '>',
    count: 'Number',
    sum: 'Number',
    any: 'Boolean',
    all: 'Boolean',
    min_by: choice,
    max_by: choice,
  }[op]

  return computed(result, (ctx) => {
    const rows = list.run(ctx)
    if (!Array.isArray(rows)) fail('TYPE', path, 'ожидалась коллекция')
    const itemCost = body ? 1 + Object.keys(ctx.vars).length : 1
    const project = (x) => {
      ctx.spend(path, itemCost)
      return body ? body.run({ ...ctx, vars: { ...ctx.vars, [key]: x } }) : x
    }
    const check = (x) => asBool(project(x), path)
    const number = (x) => asNumber(project(x), path)
    switch (op) {
      case 'filter':
        return rows.filter(check)
      case 'map':
        return rows.map(project)
      case 'count':
        return body ? rows.reduce((acc, x) => acc + Number(check(x)), 0) : rows.length
      case 'any':
        return rows.some(check)
      case 'all':
        return rows.every(check)
      case 'sum':
        return asNumber(
          rows.reduce((acc, x) => acc + number(x), 0),
          path,
        )
      case 'sort_by':
        return rows
          .map((x) => [x, number(x)])
          .sort((a, b) => a[1] - b[1])
          .map(([x]) => x)
      default: {
        let best = null,
          score = op === 'min_by' ? Infinity : -Infinity
        for (const x of rows) {
          const n = number(x)
          if (op === 'min_by' ? n < score : n > score) {
            best = x
            score = n
          }
        }
        return best
      }
    }
  })
}

export function expression(node, env, state, path) {
  const result = buildExpression(node, env, state, path)
  // Считаем реально посещённые узлы. Свёрнутые константы и пропущенные ветви бесплатны.
  if (result.constant) return result
  return computed(result.type, (ctx) => ctx.spend.run(path, result.run, ctx))
}

function buildExpression(node, env, state, path) {
  const { model } = state
  const primitive = literalType(node)
  if (primitive) {
    if (primitive === 'Number') asNumber(node, path)
    return literal(node)
  }
  if (Array.isArray(node)) {
    const items = node.map((item, i) => expression(item, env, state, path + '[' + i + ']'))
    const type =
      items.map((i) => i.type).reduce((a, b) => (a ? sameType(a, b, model, path) : b), null) ?? 'Any'
    return computed('List<' + type + '>', (ctx) => {
      ctx.spend(path, items.length)
      return items.map((i) => i.run(ctx))
    })
  }
  if (!node || typeof node !== 'object' || Object.keys(node).length !== 1) {
    fail('AST', path, 'у узла дерева должен быть один ключ')
  }
  const [op] = Object.keys(node)
  const args = node[op]
  if (op === 'var') return bindPath(args, env, state, path)
  const at = path + '.' + op
  if (selectors.includes(op)) return selector(op, args, env, state, at)
  if (!Array.isArray(args)) fail('AST', at, 'ожидался массив аргументов')
  if (args.length > limits.tokens) fail('LIMIT', at, 'слишком много аргументов')
  const present = new Set(state.present)
  const nodes = args.map((arg, i) => {
    const here = at + '[' + i + ']'
    if (!i || !['if', 'and', 'or'].includes(op)) return expression(arg, env, state, here)
    if (op === 'if') present.clear()
    const guards = op === 'if' ? guardedPaths(args[0], i === 1) : guardedPaths(args[i - 1], op === 'and')
    for (const ref of guards) present.add(ref)
    const inner = { ...state, present: new Set([...(state.present ?? []), ...present]) }
    const result = expression(arg, env, inner, here)
    state.folded = inner.folded
    return result
  })
  const check = (i, type) => expectType(type, nodes[i].type, model, at + '[' + i + ']')
  const [a, b, c] = nodes
  if (Object.hasOwn(math, op)) {
    const [min, max, apply] = math[op]
    arity(nodes, min, max, at)
    nodes.forEach((_, i) => check(i, 'Number'))
    const result = ['<', '>', '<=', '>='].includes(op) ? 'Boolean' : 'Number'
    const divide = op === '/' || op === '%'
    // Оставляем деление на ноль до исполнения: невыбранная ветка не предупреждает.
    if (nodes.every((n) => n.constant) && !(divide && b.value === 0)) {
      const value = apply(...nodes.map((n) => n.value))
      if (result === 'Boolean' || Number.isFinite(value)) {
        state.folded++
        return literal(value)
      }
    }
    return computed(result, (ctx) => {
      ctx.spend(at, nodes.length)
      const values = nodes.map((n) => asNumber(n.run(ctx), at))
      if (divide && values[1] === 0) {
        ctx.warn?.(at, 'деление на ноль, результат 0')
        return 0
      }
      const value = apply(...values)
      return result === 'Number' ? asNumber(value, at) : value
    })
  }
  if (op === '==' || op === '!=') {
    arity(args, 2, 2, at)
    sameType(a.type, b.type, model, at)
    return computed('Boolean', (ctx) => {
      const left = a.run(ctx)
      const right = b.run(ctx)
      if (left !== right) {
        measure(left, ctx.spend, at)
        measure(right, ctx.spend, at)
      }
      return sameValue(left, right) === (op === '==')
    })
  }
  if (op === 'and' || op === 'or' || op === 'not') {
    arity(nodes, op === 'not' ? 1 : 2, op === 'not' ? 1 : Infinity, at)
    nodes.forEach((_, i) => check(i, 'Boolean'))
    if (op === 'not') return computed('Boolean', (ctx) => !asBool(a.run(ctx), at))
    return computed('Boolean', (ctx) => {
      for (const n of nodes) {
        ctx.spend(at)
        if (asBool(n.run(ctx), at) === (op === 'or')) return op === 'or'
      }
      return op === 'and'
    })
  }
  if (op === 'if') {
    arity(nodes, 3, 3, at)
    check(0, 'Boolean')
    const type = sameType(b.type, c.type, model, at)
    if (a.constant) {
      state.folded++
      return a.value ? b : c
    }
    return computed(type, (ctx) => (asBool(a.run(ctx), at) ? b.run(ctx) : c.run(ctx)))
  }
  if (op === 'roll') {
    arity(nodes, 1, 1, at)
    if (!state.random) fail('RANDOM', at, 'бросок допустим только в do, сохраните его через let')
    if (!a.constant) fail('DICE', at, 'запись кубиков должна быть строковым литералом')
    const spec = dice(a.value, at)
    return computed('Number', (ctx) => {
      if (!ctx.roll) fail('RANDOM', at, 'не задан генератор случайных чисел')
      return ctx.roll(spec)
    })
  }
  if (op === 'has' || op === 'get') {
    arity(nodes, 2, op === 'has' ? 2 : 3, at)
    if (
      op === 'get' &&
      b.constant &&
      typeof b.value === 'string' &&
      (model.types.has(bare(a.type)) || model.structs.has(bare(a.type)))
    ) {
      if (c) fail('ARITY', at, 'для поля нужен только ключ')
      return member(a, b.value, state, at)
    }
    const map = a.type.startsWith('Map<')
    if (!collection(a.type) && a.type !== 'Any') fail('TYPE', at, 'ожидалась коллекция')
    const item = a.type === 'Any' ? 'Any' : element(a.type)
    if (a.type !== 'Any') check(1, map ? 'String' : op === 'has' ? item : 'Number')
    if (c) check(2, item)
    return computed(op === 'has' ? 'Boolean' : item, (ctx) => {
      const obj = a.run(ctx),
        key = b.run(ctx)
      if (obj == null || typeof obj !== 'object' || obj[reference]) fail('TYPE', at, 'нужна коллекция')
      const array = Array.isArray(obj)
      if (op === 'has' && array) {
        return obj.some((v) => {
          measure(v, ctx.spend, at)
          measure(key, ctx.spend, at)
          return sameValue(v, key)
        })
      }
      if (!array && typeof key !== 'string') fail('TYPE', at, 'ключ словаря должен быть строкой')
      if (op === 'has') return own(obj, key)
      if (array && !Number.isInteger(key)) fail('TYPE', at, 'индекс должен быть целым')
      if (own(obj, key)) return obj[key]
      if (c) return c.run(ctx)
      fail('KEY', at, 'нет ключа или индекса "' + key + '"')
    })
  }
  const fn = model.functions.get(op)
  if (fn) {
    arity(args, fn.params.size, fn.params.size, at)
    const keys = [...fn.params.keys()]
    ;[...fn.params.values()].forEach((type, i) => check(i, type))
    state.calls.add(op)
    return computed(fn.returns, (ctx) => {
      ctx.spend(at, keys.length)
      const vars = Object.fromEntries(keys.map((name, i) => [name, nodes[i].run(ctx)]))
      return ctx.call(op, vars)
    })
  }
  fail('OPERATOR', at, 'неизвестная операция "' + op + '"')
}

export function compileValue(
  source,
  {
    env = new Map(),
    state = compilation(schema(), { open: true }),
    path = '$',
    predicate = false,
    tree = false,
    expected,
  } = {},
) {
  const ast = tree ? structuredClone(source) : toTree(source, path)
  const expr = expression(ast, env, state, path)
  if (predicate || expected) expectType(predicate ? 'Boolean' : expected, expr.type, state.model, path)
  const run = (ctx) => (predicate ? asBool(expr.run(ctx), path) : expr.run(ctx))
  return Object.assign(run, {
    category: predicate ? 'predicate' : 'expression',
    tree: ast,
    type: expr.type,
    path,
  })
}
