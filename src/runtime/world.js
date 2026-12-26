import { display, fail, fields, object } from '../language/errors.js'
import { budget, limits } from '../language/limits.js'
import { collection, decode, encode, measure, optional, reference } from '../language/types.js'
import { asNumber } from '../language/operators.js'
import { ordered } from '../compiler/program.js'
import { cell, Graph, linkInputs, orderedCells } from './graph.js'
import { dispatch, enqueue } from './events.js'
import { saveWorld, SnapshotSize } from './snapshot.js'

function assignLinks(field, input) {
  const edges = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
  for (const target of edges(field.input)) target.incoming.delete(field)
  for (const target of edges(input)) target.incoming.add(field)
  field.input = input
}

function checkedStacks(value, def, path) {
  if (!Number.isSafeInteger(value) || value < 1 || value > def.maxStacks)
    fail('STACKS', path, 'неверное количество стаков')
  return value
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export class World {
  constructor(program, entities, options = {}) {
    const { seed = 1, maxSteps = limits.steps, maxEvaluations = limits.evaluations, entityOrder } = options
    this.maxEvaluations = maxEvaluations
    this.spend = budget(maxEvaluations)
    this.program = program
    this.model = program.model
    this.index = new Map()
    this.rows = []
    this.graph = new Graph(this)
    if (!Number.isSafeInteger(seed)) fail('SEED', 'seed', 'нужно целое начальное значение')
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1)
      fail('LIMIT', 'maxSteps', 'нужен целый положительный предел')
    this.seed = seed >>> 0
    this.maxSteps = maxSteps
    this.tx = null
    this.warnings = []
    this.snapshotSize = new SnapshotSize()
    this.insert(entities, entityOrder)
    this.snapshotSize.commit(this, this.rows, options.restoring ? entities : null)
  }

  row(id, path = 'entities') {
    if (typeof id !== 'string') fail('MISSING_REF', path, 'ожидался строковый id', [path, display(id)])
    const row = this.rows[this.index.get(id)]
    if (!row) fail('MISSING_REF', path, 'нет сущности с id "' + display(id) + '"', [path, id])
    return row
  }

  field(id, name) {
    const row = this.row(id)
    if (typeof name !== 'string') fail('FIELD', 'entities.' + id, 'нужно имя поля')
    const spec = row.type.fields.get(name)
    if (!spec) fail('FIELD', 'entities.' + id + '.' + name, 'у ' + row.type.name + ' нет этого поля')
    return row.slots[spec.slot]
  }

  decode(value, type, path) {
    measure(value, this.spend, path)
    return decode(value, type, this.model, path, (id, at) => this.row(id, at), this.spend)
  }

  insert(entities, entityOrder) {
    const batch = []
    let cells = this.rows.reduce((n, row) => n + (row?.slots.length ?? 0), 0)
    const ids = Object.keys(object(entities, 'entities'))
    if (entityOrder !== undefined && (
      !Array.isArray(entityOrder) || entityOrder.length !== ids.length ||
      new Set(entityOrder).size !== ids.length ||
      entityOrder.some((id) => typeof id !== 'string' || !Object.hasOwn(entities, id))
    )) fail('STATE', 'state.entityOrder', 'порядок должен перечислять каждый id один раз')
    // Сначала ID всего пакета: обратные ссылки и порядок в файле не ограничивают автора.
    for (const id of entityOrder ?? ids) {
      const input = entities[id]
      const path = 'entities.' + id
      fields(input, ['type', 'fields', 'relations', 'statuses', 'constants'], path)
      if (!id || this.index.has(id)) fail('ID', path, 'нужен уникальный непустой id')
      const type = this.model.types.get(input.type)
      if (!type || type.abstract)
        fail('TYPE', path + '.type', 'нужен конкретный тип, получен ' + display(input.type))
      cells += type.slots.length
      if (cells > limits.cells || this.index.size >= limits.cells) fail('LIMIT', path, 'слишком большой мир')
      const row = {
        [reference]: true,
        id,
        type,
        index: this.rows.length,
        incoming: new Set(),
        statuses: new Map(),
      }
      row.slots = type.slots.map((def) => cell(row, def))
      this.index.set(id, row.index)
      this.rows.push(row)
      this.tx?.modified.add(row)
      this.tx?.undo.push(() => {
        this.index.delete(id)
        this.rows.pop()
      })
      batch.push({ row, input, path })
    }
    for (const { row, input, path } of batch) {
      const normal = input.fields ?? {},
        links = input.relations ?? {},
        saved = input.constants ?? {}
      const allowed = (def) => def.calc === undefined && !def.relation
      fields(
        normal,
        row.type.slots.filter(allowed).map((d) => d.name),
        path + '.fields',
      )
      fields(
        links,
        row.type.slots.filter((d) => d.relation).map((d) => d.name),
        path + '.relations',
      )
      fields(
        saved,
        row.type.slots.filter((d) => d.constant).map((d) => d.name),
        path + '.constants',
      )
      for (const f of row.slots) {
        const d = f.def,
          key = d.name
        this.capture(f)
        if (d.constant && Object.hasOwn(saved, key)) {
          f.value = this.decode(saved[key], d.type, path + '.constants.' + key)
          f.ready = true
          continue
        }
        if (d.calc === undefined) {
          const src = d.relation ? links : normal
          const at = path + (d.relation ? '.relations.' : '.fields.') + key
          let raw = Object.hasOwn(src, key) ? src[key] : d.options.default
          if (raw === undefined && (optional(d.type) || d.type === 'Null')) raw = null
          if (raw === undefined && collection(d.type)) raw = d.type.startsWith('Map<') ? {} : []
          if (raw === undefined && !d.max) {
            fail(d.relation ? 'MISSING_REF' : 'REQUIRED', at, 'не задано обязательное поле ' + d.type, [
              f.label,
              d.type,
            ])
          }
          if (raw !== undefined) {
            const value = this.decode(raw, d.type, at)
            if (d.relation) assignLinks(f, value)
            else f.input = value
          }
        }
        this.graph.mark(f)
      }
      for (const [name, status] of Object.entries(object(input.statuses ?? {}, path + '.statuses'))) {
        const at = path + '.statuses.' + name
        const def = row.type.statuses.get(name)
        if (!def) fail('STATUS', at, 'нет такого статуса у ' + row.type.name)
        fields(status, ['stacks', 'remaining'], at)
        const stacks = checkedStacks(status.stacks ?? 1, def, at)
        const remaining = status.remaining ?? def.duration
        if (remaining !== null && (!Number.isSafeInteger(remaining) || remaining < 1))
          fail('STATUS', at, 'неверный срок')
        row.statuses.set(name, { def, stacks, remaining })
      }
    }
    this.graph.settle()
  }

  context(vars) {
    const ctx = {
      vars,
      spend: this.spend,
      read: (owner, slot) => this.graph.read(owner.slots[slot]),
      warn: (path, message) => (this.tx?.warnings ?? this.warnings).push({ path, message }),
      roll: (spec) => this.roll(spec),
      call: (name, values) => {
        const fn = this.model.functions.get(name)
        const value = fn.run({ ...ctx, vars: values })
        return this.decode(value, fn.returns, fn.path)
      },
    }
    return ctx
  }

  calculate(f) {
    const { row, def } = f
    this.spend(f.label)
    if (def.relation) return f.input
    const ctx = this.context({ self: row })
    const min = def.min ? asNumber(def.min(ctx), def.min.path) : -Infinity
    const max = def.max ? asNumber(def.max(ctx), def.max.path) : Infinity
    if (min > max) fail('BOUNDS', def.path, 'минимум больше максимума', [f.label])
    f.min = min
    f.max = max
    if (!def.calc && def.type === 'Number') f.input = clamp(f.input ?? max, min, max)
    let value = def.calc ? this.decode(def.calc(ctx), def.type, def.calc.path) : f.input
    if (def.type !== 'Number') return value
    const modifiers = []
    for (const { def: status, stacks } of row.statuses.values()) {
      this.spend(f.label, 1 + status.modifiers.length)
      for (const mod of status.modifiers) {
        if (mod.slot === def.slot) modifiers.push({ ...mod, stacks })
      }
    }
    for (const mod of modifiers.sort(ordered)) {
      const amount = asNumber(mod.value({ ...ctx, vars: { self: row, stacks: mod.stacks } }), mod.path)
      value = mod.op === 'add' ? value + amount : mod.op === 'mul' ? value * amount : amount
    }
    return clamp(asNumber(value, f.label), min, max)
  }

  // Снимок только затронутых ячеек. Входы и коллекции заменяются целиком.
  capture(field) {
    const tx = this.tx
    if (!tx || tx.saved.has(field)) return
    tx.saved.add(field)
    if (!field.def.calc) tx.modified.add(field.row)
    const { input, inputs, value, ready, min, max } = field
    tx.undo.push(() => {
      if (field.def.relation) assignLinks(field, input)
      field.input = input
      linkInputs(field, inputs)
      Object.assign(field, { value, ready, min, max })
    })
  }

  change(f, old, value) {
    if (!this.tx) return
    measure(old, this.spend, f.label)
    measure(value, this.spend, f.label)
    const before = encode(old),
      after = encode(value)
    this.tx.changes.push({ id: f.row.id, field: f.def.name, before, after })
    enqueue(this, f.row, { name: 'change', field: f.def.name, before, after })
  }

  write(field, raw, path = field.label) {
    if (field.def.calc) fail('ASSIGN', path, 'нельзя менять вычисляемое значение')
    const value = this.decode(raw, field.def.type, path)
    if (Object.is(field.input, value)) return
    this.capture(field)
    if (field.def.relation) assignLinks(field, value)
    else field.input = value
    this.graph.mark(field)
  }

  detach(id, replaceWith) {
    const row = this.row(id)
    const replacement = replaceWith === undefined ? null : this.row(replaceWith)
    if (replacement === row) fail('MISSING_REF', id, 'замена совпадает с удаляемой сущностью')
    for (const f of orderedCells(row.incoming)) {
      if (f.row === row) continue
      if (Array.isArray(f.input)) {
        const list = replacement
          ? f.input.map((r) => (r === row ? replacement : r))
          : f.input.filter((r) => r !== row)
        this.write(f, list)
      } else {
        if (!replacement && !optional(f.def.type)) {
          fail(
            'MISSING_REF',
            'entities.' + f.row.id + '.relations.' + f.def.name,
            'нужна замена обязательной ссылки',
            [f.label, id],
          )
        }
        this.write(f, replacement)
      }
    }
    for (const field of row.slots) {
      this.capture(field)
      linkInputs(field, new Set())
      if (field.def.relation) assignLinks(field, undefined)
      this.graph.pending.delete(field)
    }
    this.index.delete(id)
    this.rows[row.index] = null
    this.tx.modified.add(row)
    this.tx.undo.push(() => {
      this.index.set(id, row.index)
      this.rows[row.index] = row
    })
    this.graph.settle()
  }

  save() {
    return saveWorld(this)
  }

  roll({ count, sides, bonus }) {
    this.spend('roll', count)
    const dice = []
    for (let i = 0; i < count; i++) {
      this.seed = (this.seed + 0x6d2b79f5) >>> 0
      let x = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed)
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
      dice.push(1 + Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * sides))
    }
    const total = dice.reduce((n, x) => n + x, bonus)
    this.tx.rolls.push({ sides, dice, bonus, total })
    return total
  }

  step(path) {
    if (++this.tx.steps > this.maxSteps)
      fail('LIMIT', path, 'превышен бюджет команд и событий', this.tx.branch)
  }

  atomic(operation) {
    this.spend = budget(this.maxEvaluations)
    const seed = this.seed
    const tx = {
      undo: [],
      saved: new Set(),
      modified: new Set(),
      queue: [],
      branch: [],
      steps: 0,
      changes: [],
      recomputed: [],
      warnings: [],
      rolls: [],
      log: [],
      events: [],
      suppressed: [],
    }
    this.tx = tx
    try {
      operation()
      this.graph.settle()
      for (let i = 0; i < tx.queue.length; i++) dispatch(this, tx.queue[i])
      this.snapshotSize.commit(this, tx.modified)
      const { changes, recomputed, warnings, rolls, log, events, suppressed } = tx
      return { changes, recomputed, warnings, rolls, log, events, suppressed }
    } catch (error) {
      this.graph.pending.clear()
      for (let i = tx.undo.length - 1; i >= 0; i--) tx.undo[i]()
      this.seed = seed
      throw error
    } finally {
      this.tx = null
    }
  }
}
