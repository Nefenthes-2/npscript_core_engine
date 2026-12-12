import { fail, identifier, NPScriptError } from './language/errors.js'
import { encode } from './language/types.js'
import { describeLambda } from './language/index.js'
import { compileProgram } from './compiler/program.js'
import { World } from './runtime/world.js'
import {
  applyStatus,
  removeStatus,
  tick,
  prepareAction,
  resolveActions,
  runAction,
  enqueue,
} from './runtime/events.js'

export class Engine {
  #world

  constructor(project, { state, seed, maxSteps } = {}) {
    const source = structuredClone(project)
    this.#world = new World(compileProgram(source), state?.entities ?? source.entities ?? {}, {
      seed: seed ?? state?.seed,
      maxSteps,
    })
  }

  get build() {
    return structuredClone(this.#world.program.report)
  }
  get warnings() {
    return structuredClone(this.#world.warnings)
  }
  get ids() {
    return this.#world.rows.filter(Boolean).map((row) => row.id)
  }

  // Кандидат получает собственное состояние. Живая версия заменяется только
  // после проверки типов, всех экземпляров и связей.
  reload(project) {
    const old = this.#world
    const program = compileProgram(structuredClone(project), old.program)
    this.#world = new World(program, old.save().entities, { seed: old.seed, maxSteps: old.maxSteps })
    return this.build
  }

  save() {
    return this.#world.save()
  }
  get(id, name) {
    return encode(this.#world.field(id, name).value)
  }
  priorityOf(id) {
    return this.#world.row(id).type.turnPriority
  }

  describe(id, name) {
    const cell = this.#world.field(id, name)
    const { def } = cell
    const result = { type: def.type, value: encode(cell.value), inputs: [...cell.inputs].map((x) => x.label) }
    if (def.calc) result.calc = describeLambda(def.calc)
    if (def.min) result.min = cell.min
    if (def.max) result.max = cell.max
    return result
  }

  lambda(path) {
    const compiled = this.#world.program.units.get(path)
    if (!compiled) fail('PATH', path, 'нет такой функции')
    return describeLambda(compiled.fn)
  }

  set(id, name, value) {
    return this.update([{ id, field: name, value }])
  }
  update(changes) {
    const w = this.#world
    return w.atomic(() => {
      for (const { id, field, value } of changes) w.write(w.field(id, field), value)
    })
  }
  insert(entities) {
    const w = this.#world
    return w.atomic(() => w.insert(entities))
  }
  remove(id, { replaceWith } = {}) {
    const w = this.#world
    return w.atomic(() => w.detach(id, replaceWith))
  }

  actions(id) {
    return [...resolveActions(this.#world.row(id))].map(([name, { action, via }]) => ({
      name,
      params: Object.fromEntries(action.params),
      via,
    }))
  }
  check(id, name, args = {}) {
    const w = this.#world
    try {
      const { costs } = prepareAction(w, w.row(id), name, args)
      return {
        ok: true,
        costs: [...costs].map(([field, amount]) => ({ id: field.row.id, field: field.def.name, amount })),
      }
    } catch (e) {
      if (!(e instanceof NPScriptError)) throw e
      return { ok: false, reason: e.message, ...e.toJSON() }
    }
  }
  run(id, name, args = {}) {
    const w = this.#world
    return w.atomic(() => runAction(w, w.row(id), name, args))
  }
  apply(id, name, stacks = 1) {
    const w = this.#world
    return w.atomic(() => applyStatus(w, w.row(id), name, stacks))
  }
  clear(id, name) {
    const w = this.#world
    return w.atomic(() => removeStatus(w, w.row(id), name))
  }
  emit(id, name, value = null) {
    identifier(name, 'event')
    const w = this.#world
    return w.atomic(() => enqueue(w, w.row(id), { name, value: structuredClone(value) }))
  }
  tick(id) {
    const w = this.#world
    return w.atomic(() => tick(w, id === undefined ? w.rows.filter(Boolean) : [w.row(id)]))
  }
}

export function compileProject(project, options) {
  return new Engine(project, options)
}
