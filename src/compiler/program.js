import { display, fail, identifier, fields } from '../language/errors.js'
import { bare, collection } from '../language/types.js'
import { writable } from '../language/effects.js'
import { compilation } from '../language/expression.js'
import { defineSchema, entries, parameters, visitGraph } from './schema.js'
import { Units } from './units.js'

export const ordered = (a, b) => a.priority - b.priority

function positiveInt(n, path) {
  if (!Number.isSafeInteger(n) || n < 1) fail('TYPE', path, 'нужно целое число от 1')
  return n
}

function priorities(raw) {
  const values = new Map(entries(raw, 'priorities'))
  for (const [name, n] of values) {
    identifier(name, 'priorities')
    if (!Number.isFinite(n)) fail('PRIORITY', 'priorities.' + name, 'приоритет должен быть числом')
  }
  return (key = 0, path) => {
    const n = typeof key === 'string' ? values.get(key) : key
    if (!Number.isFinite(n)) fail('PRIORITY', path, 'неизвестный приоритет ' + display(key))
    return n
  }
}

function compileFields(type, units) {
  const env = new Map([['self', type.name]])
  const local = new Map()
  for (const def of type.slots) {
    const path = type.path + '.fields.' + def.name
    const reads = new Set()
    for (const name of ['calc', 'min', 'max']) {
      const value = def.options[name]
      if (value === undefined) continue
      const fn = units.build(
        'expression',
        value,
        env,
        def.paths[name],
        name === 'calc' ? def.type : 'Number',
        path + '.' + name,
      )
      def[name] = fn
      for (const ref of fn.reads) {
        const [root, first] = ref.split('.')
        if (root === 'self' && type.fields.has(first)) reads.add(first)
      }
    }
    local.set(def.name, reads)
  }
  visitGraph(
    local.keys(),
    (name) => local.get(name),
    (name) => type.fields.get(name).path,
  )
}

function compileAction(input, env, path, units) {
  fields(input, ['params', 'when', 'cost', 'do'], path)
  const params = parameters(input.params, units.model, path + '.params')
  const vars = new Map([...env, ...params])
  const when = input.when === undefined ? null : units.build('predicate', input.when, vars, path + '.when')
  const costs = entries(input.cost, path + '.cost').map(([name, value]) => {
    const ref = name.includes('.') ? name : 'self.' + name
    const at = path + '.cost.' + name
    const link = writable(ref, vars, compilation(units.model), at)
    if (link.type !== 'Number') fail('COST', at, 'стоимость вычитается из числового поля')
    const amount = units.build('expression', value, vars, at, 'Number')
    return { ...link, amount, path: at }
  })
  const effect = units.build('effect', input.do, vars, path + '.do')
  return { params, when, costs, effect, path }
}

function actions(raw, env, path, units, origins) {
  return new Map(
    [...raw].map(([key, value]) => {
      key.split('.').forEach((part) => identifier(part, path))
      const effective = path + '.' + key
      const at = origins?.get(key) ?? effective
      const scoped = origins ? units.scope(at, effective) : units
      return [key, compileAction(value, env, at, scoped)]
    }),
  )
}

function triggers(raw, env, path, units, priority, fallback, origins) {
  const result = []
  const vars = new Map(env).set('event', '$event')
  for (const [key, value] of raw) {
    const effective = path + '.' + key
    const at = origins?.get(key) ?? effective
    const scoped = origins ? units.scope(at, effective) : units
    identifier(key, at)
    fields(value, ['event', 'field', 'when', 'priority', 'do'], at)
    const event = identifier(value.event, at + '.event')
    if (value.field !== undefined) {
      const type = units.model.types.get(env.get('self'))
      if (event !== 'change' || !type.fields.has(value.field))
        fail('FIELD', at + '.field', 'ожидалось поле self для события change')
    }
    const when = value.when === undefined ? null : scoped.build('predicate', value.when, vars, at + '.when')
    const effect = scoped.build('effect', value.do, vars, at + '.do')
    result.push({
      key,
      event,
      field: value.field,
      when,
      effect,
      path: at,
      priority: priority(value.priority ?? fallback, at + '.priority'),
    })
  }
  return result
}

function status(name, raw, type, units, priority) {
  const path = type.origins.statuses.get(name)
  units = units.scope(path, type.path + '.statuses.' + name)
  fields(
    raw,
    [
      'priority',
      'modifiers',
      'grants',
      'triggers',
      'on_apply',
      'on_expire',
      'on_tick',
      'duration',
      'maxStacks',
      'reapply',
    ],
    path,
  )
  const env = new Map([
    ['self', type.name],
    ['stacks', 'Number'],
  ])
  const order = priority(raw.priority, path + '.priority')
  const maxStacks = positiveInt(raw.maxStacks ?? 1, path + '.maxStacks')
  const duration = raw.duration === undefined ? null : positiveInt(raw.duration, path + '.duration')
  const reapply = raw.reapply ?? 'refresh'
  if (!['add', 'refresh', 'ignore'].includes(reapply))
    fail('STATUS', path + '.reapply', 'ожидалось add, refresh или ignore')
  const handlers = {}
  for (const key of ['on_apply', 'on_tick', 'on_expire']) {
    if (raw[key] !== undefined) handlers[key] = units.build('effect', raw[key], env, path + '.' + key)
  }
  if (raw.modifiers !== undefined && !Array.isArray(raw.modifiers))
    fail('SHAPE', path + '.modifiers', 'ожидался список')
  const modifiers = (raw.modifiers ?? []).map((spec, i) => {
    const at = path + '.modifiers[' + i + ']'
    fields(spec, ['field', 'add', 'mul', 'override', 'priority'], at)
    const field = type.fields.get(spec.field)
    if (field?.type !== 'Number' || field.constant) fail('FIELD', at, 'нужно числовое поле, не константа')
    const keys = ['add', 'mul', 'override'].filter((op) => spec[op] !== undefined)
    if (keys.length !== 1) fail('MODIFIER', at, 'укажите одну операцию add, mul или override')
    const op = keys[0]
    const value = units.build('expression', spec[op], env, at + '.' + op, 'Number')
    if (value.reads.includes('self.' + field.name))
      fail('CYCLE', at, 'модификатор читает изменяемое поле', [field.name, name, field.name])
    return {
      slot: field.slot,
      priority: priority(spec.priority ?? order, at + '.priority'),
      op,
      value,
      path: at,
    }
  })
  const grants = actions(entries(raw.grants, path + '.grants'), env, path + '.grants', units)
  const listeners = triggers(
    entries(raw.triggers, path + '.triggers'),
    env,
    path + '.triggers',
    units,
    priority,
    order,
  )
  return { name, path, priority: order, modifiers, maxStacks, duration, reapply, handlers, grants, listeners }
}

export function compileProgram(project, previous) {
  const model = defineSchema(project)
  const units = new Units(model, previous)
  const priority = priorities(project.priorities)
  for (const fn of model.functions.values()) {
    const predicate = fn.raw.when !== undefined
    const key = predicate ? 'when' : 'calc'
    fn.run = units.build(
      predicate ? 'predicate' : 'expression',
      fn.raw[key],
      fn.params,
      fn.path + '.' + key,
      fn.returns,
    )
  }
  visitGraph(
    model.functions.keys(),
    (n) => model.functions.get(n).run.calls,
    (n) => 'functions.' + n,
  )
  for (const type of model.types.values()) compileFields(type, units)
  for (const type of model.types.values()) {
    const env = new Map([['self', type.name]])
    type.turnPriority = priority(type.turnPriority, type.path + '.turnPriority')
    type.actions = actions(type.actions, env, type.path + '.actions', units, type.origins.actions)
    type.listeners = triggers(
      type.triggers, env, type.path + '.triggers', units, priority, 0, type.origins.triggers,
    )
    type.statuses = new Map(
      [...type.statuses].map(([name, value]) => [name, status(name, value, type, units, priority)]),
    )
    if (type.grants.size || type.grantTo !== undefined) {
      const field = type.fields.get(type.grantTo)
      if (!field?.relation || collection(field.type))
        fail('GRANT', type.path + '.grantTo', 'укажите имя одиночной связи')
      type.grantSlot = field.slot
      const vars = new Map([
        ['self', bare(field.type)],
        ['source', type.name],
      ])
      type.grants = actions(type.grants, vars, type.path + '.grants', units, type.origins.grants)
    }
  }
  return { model, units: units.index, report: units.report, priority }
}
