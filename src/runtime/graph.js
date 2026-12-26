import { fail, NPScriptError } from '../language/errors.js'
import { depthLimit } from '../language/limits.js'
import { sameValue } from '../language/types.js'

// Рёбра чтения хранятся отдельно от связей сущностей. Для x = f(y)
// x.inputs содержит y, а y.users содержит x.
export function cell(row, def) {
  return {
    row,
    def,
    label: row.id + '.' + def.name,
    input: undefined,
    value: undefined,
    inputs: new Set(),
    users: new Set(),
    min: -Infinity,
    max: Infinity,
    ready: false,
  }
}

export function linkInputs(target, next) {
  for (const dep of target.inputs) if (!next.has(dep)) dep.users.delete(target)
  for (const dep of next) if (!target.inputs.has(dep)) dep.users.add(target)
  target.inputs = next
}

// Set хранит порядок подписки. При перепривязке и откате он меняется, в снимок не входит.
// Стабильный обход по экземпляру и слоту сохраняет получателей бросков в каскаде.
export function orderedCells(cells) {
  if (cells.size < 2) return cells
  return [...cells].sort((a, b) => a.row.index - b.row.index || a.def.slot - b.def.slot)
}

export class Graph {
  constructor(world) {
    this.world = world
    this.pending = new Map()
    this.stack = []
    this.active = new Set()
    this.collecting = null
  }

  // true — нужен расчёт, false — проверить, дошло ли до поля изменение.
  mark(root) {
    const queue = [root]
    while (queue.length) {
      const current = queue.pop()
      if (this.pending.has(current)) continue
      this.world.spend(current.label, 1 + current.users.size)
      this.pending.set(current, false)
      for (const user of orderedCells(current.users)) queue.push(user)
    }
    this.pending.set(root, true)
  }

  read(field) {
    this.collecting?.add(field)
    if (this.pending.has(field)) this.resolve(field)
    return field.value
  }

  resolve(field) {
    if (this.active.has(field)) {
      const trace = [...this.stack.slice(this.stack.indexOf(field)), field].map((f) => f.label)
      fail('CYCLE', field.def.calc?.path ?? field.label, 'цикл вычислений', trace)
    }
    depthLimit(this.stack.length + 1, field.label)
    this.stack.push(field)
    this.active.add(field)
    const outer = this.collecting
    try {
      if (!this.pending.get(field)) {
        for (const dep of field.inputs) {
          if (this.pending.has(dep)) this.resolve(dep)
          if (this.pending.get(field)) break
        }
      }
      if (this.pending.get(field)) {
        const { world } = this
        world.capture(field)
        const inputs = new Set()
        this.collecting = inputs
        const old = field.value
        const value = world.calculate(field)
        linkInputs(field, field.def.constant ? new Set() : inputs)
        if (!field.ready || !sameValue(old, value)) {
          field.value = value
          if (field.ready) world.change(field, old, value)
          for (const user of orderedCells(field.users)) this.pending.set(user, true)
        }
        field.ready = true
        world.tx?.recomputed.push(field.label)
      }
      this.pending.delete(field)
    } catch (error) {
      if (
        error instanceof NPScriptError &&
        error.code !== 'CYCLE' &&
        error.trace[0] !== this.stack[0].label
      ) {
        throw new NPScriptError(error.code, error.path, error.detail, [
          ...this.stack.map((f) => f.label),
          ...error.trace,
        ])
      }
      throw error
    } finally {
      this.stack.pop()
      this.active.delete(field)
      this.collecting = outer
    }
  }

  settle() {
    for (const field of this.pending.keys()) this.resolve(field)
  }
}
