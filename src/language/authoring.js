import { fail, fields, identifier, object } from './errors.js'
import { limits, validateInput } from './limits.js'
import { BINARY, parseExpression, parseStatement } from './parser.js'
import { sameValue } from './types.js'

const infix = new Map(Object.entries(BINARY).map(([sign, { name, prec }]) => [name, { sign, prec }]))

function checkCategory(category, path) {
  if (!['expression', 'predicate', 'effect'].includes(category))
    fail('CATEGORY', path, 'неизвестная категория функции')
}

// У do сохраняется структура блоков. В тексте let/if/for_each строки — выражения,
// внутри готового дерева они уже литералы. Не разбираем их второй раз.
function mapBlock(list, path, value, command) {
  if (!Array.isArray(list)) fail('SHAPE', path, 'do должен быть списком команд')
  return list.map((item, i) => {
    const at = path + '[' + i + ']'
    if (typeof item === 'string') return command(item, at)
    const node = object(item, at)
    const nested = (key) => mapBlock(node[key], at + '.' + key, value, command)
    if (Object.hasOwn(node, 'if')) {
      fields(node, ['if', 'then', 'else'], at)
      return {
        if: value(node.if, at + '.if'),
        then: nested('then'),
        else: node.else == null ? [] : nested('else'),
      }
    }
    if (Object.hasOwn(node, 'let')) {
      fields(node, ['let', 'do'], at)
      const bindings = Object.entries(object(node.let, at + '.let')).map(([name, source]) => [
        identifier(name, at + '.let'),
        value(source, at + '.let.' + name),
      ])
      return { let: Object.fromEntries(bindings), do: nested('do') }
    }
    if (Object.hasOwn(node, 'for_each')) {
      fields(node, ['for_each', 'as', 'do'], at)
      return {
        for_each: value(node.for_each, at + '.for_each'),
        as: identifier(node.as, at + '.as'),
        do: nested('do'),
      }
    }
    return command(node, at)
  })
}

const readValue = (v, at) => (typeof v === 'string' ? parseExpression(v, at) : structuredClone(v))

export function parseEffectTree(source, path) {
  const command = (v, at) => (typeof v === 'string' ? parseStatement(v, at) : structuredClone(v))
  return mapBlock(source, path, readValue, command)
}

// Синтаксический обмен не требует наличия экземпляров или имён функций проекта.
// Имена, типы и совместимость с конкретным местом проверяет компилятор проекта.
export function parseLambda(category, source, path = '$') {
  checkCategory(category, path)
  validateInput(source, path)
  if (source && typeof source === 'object' && Object.hasOwn(source, 'category')) {
    fields(source, ['category', 'tree'], path)
    if (source.category !== category || !Object.hasOwn(source, 'tree'))
      fail('CATEGORY', path, 'ожидалось дерево категории ' + category)
    return structuredClone(source)
  }
  const tree = category === 'effect' ? parseEffectTree(source, path) : readValue(source, path)
  return { category, tree: validateInput(tree, path) }
}

function render(node, path, parent = 0) {
  if (typeof node === 'string') return "'" + node.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"
  if (node === null || typeof node === 'boolean' || typeof node === 'number') return String(node)
  if (Array.isArray(node))
    return '[' + node.map((item, i) => render(item, path + '[' + i + ']')).join(', ') + ']'

  const keys = Object.keys(object(node, path))
  if (keys.length !== 1) fail('AST', path, 'у узла дерева должен быть один ключ')
  const [op] = keys
  const args = node[op]
  const at = path + '.' + op
  if (op === 'var') {
    if (typeof args !== 'string') fail('AST', at, 'нужен путь к переменной')
    if (args.length > limits.formula) fail('LIMIT', at, 'слишком длинный путь')
    for (const part of args.split('.')) identifier(part, at)
    return args
  }
  if (!Array.isArray(args)) fail('AST', at, 'ожидался массив аргументов')
  const arg = (i, prec = 0) => render(args[i], at + '[' + i + ']', prec)
  const wrap = (text, prec) => prec < parent ? '(' + text + ')' : text
  if (op === 'lambda' && args.length === 2) return identifier(args[0], at) + ' => ' + arg(1)
  if (op === 'if' && args.length === 3) return wrap(arg(0, 2) + ' ? ' + arg(1) + ' : ' + arg(2), 1)
  if ((op === 'not' || op === '-') && args.length === 1)
    return wrap((op === 'not' ? '!' : '-') + arg(0, 7), 7)
  const binary = infix.get(op)
  if (binary && args.length === 2) {
    const { sign, prec } = binary
    // Для a - (b - c) и прочих правых поддеревьев одинакового приоритета скобки существенны.
    return wrap(arg(0, prec) + ' ' + sign + ' ' + arg(1, prec + 1), prec)
  }
  if (binary && op !== 'and' && op !== 'or')
    fail('FORMAT', at, 'для этого числа операндов сохраните дерево')
  identifier(op, at)
  return op + '(' + args.map((_, i) => arg(i)).join(', ') + ')'
}

function renderStatement(node, path) {
  object(node, path)
  const [op] = Object.keys(node)
  const assignments = { set: '=', add: '+=', sub: '-=' }
  const args = node[op]
  if (Object.hasOwn(assignments, op) && Array.isArray(args) && args.length === 2)
    return render(args[0], path) + ' ' + assignments[op] + ' ' + render(args[1], path)
  return render(node, path)
}

export function formatLambda(description, path = '$') {
  validateInput(description, path)
  fields(description, ['category', 'tree'], path)
  const { category, tree } = description
  checkCategory(category, path)
  const source = category === 'effect' ? mapBlock(tree, path, render, renderStatement) : render(tree, path)
  // Преобразование явно запрошено автором. Никогда не теряем неподдерживаемый фрагмент молча.
  const identity = (value) => value
  const expected = category === 'effect' ? mapBlock(tree, path, identity, identity) : tree
  if (!sameValue(parseLambda(category, source, path).tree, expected))
    fail('FORMAT', path, 'дерево не имеет точного текстового представления')
  return source
}
