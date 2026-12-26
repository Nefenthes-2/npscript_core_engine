import { fail, identifier, fields, object } from '../language/errors.js'
import {
  primitive,
  schema,
  declareValues,
  literalType,
  parseType,
  containsRef,
  collection,
  bare,
  optional,
  element,
  decode,
} from '../language/types.js'
import { operators } from '../language/operators.js'
import { commands } from '../language/effects.js'
import { budget, depthLimit, inputCounter, limits } from '../language/limits.js'

export function entries(value, path) {
  return Object.entries(object(value === undefined ? {} : value, path))
}

export function visitGraph(keys, children, where) {
  const depths = new Map(),
    active = new Set(),
    trace = []
  function visit(key) {
    if (depths.has(key)) return depths.get(key)
    if (active.has(key))
      fail('CYCLE', where(key), 'цикл зависимостей', [...trace.slice(trace.indexOf(key)), key])
    depthLimit(trace.length + 1, where(key))
    active.add(key)
    trace.push(key)
    let depth = 1
    for (const child of children(key)) depth = Math.max(depth, 1 + visit(child))
    // Учитываем и уже проверенные поддеревья, независимо от порядка ключей в JSON.
    depthLimit(depth, where(key))
    trace.pop()
    active.delete(key)
    depths.set(key, depth)
    return depth
  }
  for (const key of keys) visit(key)
  return [...depths.keys()]
}

export function parameters(raw, model, path) {
  const result = new Map()
  for (const [name, t] of entries(raw, path)) {
    identifier(name, path)
    if (['self', 'source', 'stacks', 'event'].includes(name) || model.enums.has(name))
      fail('NAME', path, 'занято имя ' + name)
    result.set(name, parseType(t, model, path + '.' + name))
  }
  return result
}

function define(type, name, spec, relation, model, defaults) {
  const path = type.path + (relation ? '.relations.' : '.fields.') + name
  identifier(name, path)
  if (name === 'id') fail('NAME', path, 'id принадлежит экземпляру')
  const base = type.fields.get(name)
  const raw = relation ? { type: spec } : literalType(spec) ? { default: spec } : object(spec, path)
  fields(raw, ['default', 'type', 'calc', 'min', 'max', 'constant'], path)
  const options = { ...base?.options, ...raw }
  const t = parseType(options.type ?? literalType(options.default) ?? 'Number', model, path)
  if (base && (base.type !== t || base.relation !== relation))
    fail('OVERRIDE', path, 'тип унаследованного поля должен остаться ' + base.type)
  if (containsRef(t, model) !== relation)
    fail('TYPE', path, relation ? 'связь должна ссылаться на тип сущности' : 'объявите ссылку в relations')
  if (relation && collection(t) && (!/^(List|Set)</.test(t) || optional(t) || !model.types.has(element(t)))) {
    fail('TYPE', path, 'для нескольких ссылок нужен List<T> или Set<T>')
  }
  const computed = options.calc !== undefined
  if (computed && options.default !== undefined) fail('SHAPE', path, 'укажите либо calc, либо default')
  if (options.constant !== undefined && (!computed || typeof options.constant !== 'boolean'))
    fail('SHAPE', path, 'constant применим только к calc')
  if ((options.min !== undefined || options.max !== undefined) && t !== 'Number')
    fail('TYPE', path, 'пределы доступны только для Number')
  if (options.default !== undefined) decode(options.default, t, model, path + '.default', undefined, defaults)
  const slot = base?.slot ?? type.fields.size
  const paths = { ...base?.paths }
  for (const key of Object.keys(raw)) paths[key] = relation || literalType(spec) ? path : path + '.' + key
  type.fields.set(name, {
    name,
    type: t,
    slot,
    relation,
    options,
    paths,
    path,
    constant: !!options.constant,
    calc: computed ? options.calc : undefined,
  })
}

function declarations(type, raw, parent, model, defaults) {
  const { path } = type
  fields(
    raw,
    [
      'abstract',
      'extends',
      'fields',
      'relations',
      'actions',
      'statuses',
      'triggers',
      'grantTo',
      'grants',
      'turnPriority',
    ],
    path,
  )
  if (raw.abstract !== undefined && typeof raw.abstract !== 'boolean')
    fail('TYPE', path + '.abstract', 'нужен Boolean')
  type.abstract = !!raw.abstract
  type.ancestors = [type.name, ...(parent?.ancestors ?? [])]
  type.fields = new Map()
  for (const [name, def] of parent?.fields ?? []) type.fields.set(name, { ...def })
  for (const [name, spec] of entries(raw.fields, path + '.fields'))
    define(type, name, spec, false, model, defaults)
  for (const [name, spec] of entries(raw.relations, path + '.relations'))
    define(type, name, spec, true, model, defaults)
  type.slots = [...type.fields.values()]
  type.origins = {}
  for (const key of ['actions', 'statuses', 'triggers', 'grants']) {
    type.origins[key] = new Map(parent?.origins[key])
    type[key] = new Map(parent?.[key])
    for (const [name, def] of entries(raw[key], path + '.' + key)) {
      const at = path + '.' + key + '.' + name
      if (key === 'actions' || key === 'grants') name.split('.').forEach((part) => identifier(part, at))
      else identifier(name, at)
      if (def === null && type[key].has(name)) {
        type[key].delete(name)
        type.origins[key].delete(name)
      } else {
        type[key].set(name, object(def, at))
        type.origins[key].set(name, at)
      }
    }
  }
  type.grantTo = raw.grantTo ?? parent?.grantTo
  type.turnPriority = raw.turnPriority ?? parent?.turnPriority
  type.statusNames = new Set(type.statuses.keys())
  type.layout = JSON.stringify([
    type.ancestors,
    type.slots.map((f) => [f.name, f.type, f.calc !== undefined]),
    [...type.statusNames],
  ])
}

export function defineSchema(project) {
  fields(
    project,
    ['name', 'version', 'priorities', 'enums', 'structs', 'functions', 'types', 'entities'],
    '$',
  )
  const model = schema()
  const types = object(project.types, 'types')
  for (const [name, raw] of Object.entries(types)) {
    const path = 'types.' + name
    identifier(name, path)
    if (primitive.has(name) || ['Any', 'Set', 'List', 'Map', 'EntityRef'].includes(name))
      fail('NAME', path, 'зарезервированное имя типа')
    model.types.set(name, { name, path, raw: object(raw, path) })
  }
  declareValues(project, model)
  model.structs.set(
    '$event',
    new Map([
      ['name', 'String'],
      ['field', 'String'],
      ['before', 'Any'],
      ['after', 'Any'],
      ['value', 'Any'],
    ]),
  )
  const order = visitGraph(
    model.types.keys(),
    (key) => {
      const parent = types[key].extends
      if (parent === undefined) return []
      if (typeof parent !== 'string') fail('TYPE', 'types.' + key + '.extends', 'нужно имя типа')
      if (!model.types.has(parent)) fail('TYPE', 'types.' + key + '.extends', 'нет родителя ' + parent)
      return [parent]
    },
    (key) => 'types.' + key + '.extends',
  )
  // Короткое описание с множеством потомков может развернуться в очень большую схему.
  const count = inputCounter()
  // Счётчик проверки начальных значений живёт только до завершения компиляции.
  const defaults = budget()
  let members = 0
  for (const key of order) {
    const type = model.types.get(key)
    declarations(type, types[key], model.types.get(types[key].extends), model, defaults)
    count(type.ancestors, type.path)
    for (const section of ['fields', 'actions', 'statuses', 'triggers', 'grants']) {
      members += type[section].size
      if (members > limits.members) fail('LIMIT', type.path, 'слишком много унаследованных описаний')
      for (const [name, def] of type[section]) {
        const path = type.path + '.' + section + '.' + name
        count(name, path)
        count(section === 'fields' ? def.options : def, path)
      }
    }
  }
  for (const [name, raw] of entries(project.functions, 'functions')) {
    const path = 'functions.' + name
    identifier(name, path)
    if ([...operators, ...commands, 'let', 'var', 'lambda', 'for_each'].includes(name))
      fail('NAME', path, 'имя зарезервировано')
    fields(raw, ['params', 'returns', 'calc', 'when'], path)
    if ((raw.calc === undefined) === (raw.when === undefined))
      fail('SHAPE', path, 'нужно одно из calc или when')
    const params = parameters(raw.params, model, path + '.params')
    const returns = parseType(
      raw.returns ?? (raw.when === undefined ? 'Number' : 'Boolean'),
      model,
      path + '.returns',
    )
    if (raw.when !== undefined && returns !== 'Boolean') fail('TYPE', path, 'when возвращает Boolean')
    model.functions.set(name, {
      path,
      raw,
      params,
      returns,
      signature: JSON.stringify([[...params], returns]),
    })
  }
  model.valuesKey = JSON.stringify([project.structs, project.enums])
  return model
}
