import { optional, collection } from '../language/types.js'
import { formatVersions } from '../formats.js'

const record = (entries, describe) =>
  Object.fromEntries([...entries].map(([key, value]) => [key, describe(value, key)]))

function origin(path) {
  return { path, declaredIn: path.split('.')[1] }
}

// В path хранится место правки. Путь единицы компиляции может принадлежать потомку.
function describeField(def) {
  const { type, relation, constant, path, paths, options } = def
  const computed = !!def.calc
  const automatic = optional(type) || type === 'Null' || collection(type) || options.default !== undefined
  return {
    ...options,
    ...origin(path),
    type,
    relation,
    constant,
    computed,
    writable: !computed,
    required: !computed && !automatic && !def.max,
    paths,
  }
}

function describeAction({ path, params, effect, when, costs }) {
  const result = { ...origin(path), params: Object.fromEntries(params), do: effect.path }
  if (when) result.when = when.path
  const prefix = path + '.cost.'
  result.cost = Object.fromEntries(costs.map(({ path: at }) => [at.slice(prefix.length), at]))
  return result
}

function describeTriggers(listeners) {
  return Object.fromEntries(
    listeners.map(({ key, path, event, field, priority, when, effect }) => {
      const result = { ...origin(path), event, priority, do: effect.path }
      if (field !== undefined) result.field = field
      if (when) result.when = when.path
      return [key, result]
    }),
  )
}

function describeType(type) {
  const { abstract, path, turnPriority } = type
  return {
    path,
    abstract,
    extends: type.raw.extends ?? null,
    turnPriority,
    fields: record(type.fields, describeField),
    actions: record(type.actions, describeAction),
    grantTo: type.grantTo ?? null,
    grants: record(type.grants, describeAction),
    triggers: describeTriggers(type.listeners),
    statuses: record(type.statuses, (status) => {
      const { path, priority, duration, maxStacks, reapply, grants, modifiers } = status
      return {
        ...origin(path),
        priority,
        duration,
        maxStacks,
        reapply,
        handlers: record(Object.entries(status.handlers), (handler) => handler.path),
        triggers: describeTriggers(status.listeners),
        modifiers: modifiers.map(({ slot, priority, op, path }) => ({
          field: type.slots[slot].name,
          priority,
          op,
          path,
        })),
        grants: record(grants, describeAction),
      }
    }),
  }
}

export function describeProgram({ model }) {
  return structuredClone({
    schemaVersion: formatVersions.schema,
    types: record(model.types, describeType),
    enums: Object.fromEntries(model.enums),
    structs: record([...model.structs].filter(([key]) => key !== '$event'), Object.fromEntries),
    functions: record(model.functions, ({ params, returns, path, run }) => ({
      params: Object.fromEntries(params),
      returns,
      path,
      category: run.category,
      body: run.path,
    })),
  })
}
