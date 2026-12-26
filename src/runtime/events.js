import { fail, fields } from '../language/errors.js'
import { depthLimit } from '../language/limits.js'
import { asNumber } from '../language/operators.js'
import { encode, measure, reference, sameValue } from '../language/types.js'
import { ordered } from '../compiler/program.js'

export function enqueue(world, row, event) {
  world.step('events.' + event.name)
  const data = { field: '', before: null, after: null, value: null, ...event }
  world.tx.queue.push({ row, data, branch: world.tx.branch })
}

// Микрограф живёт одну транзакцию. Запрещён повтор обработчика на той же
// сущности в его собственной причинной цепочке. Соседние ветви независимы.
function visit(world, branch, id, path, field, callback) {
  const key = JSON.stringify([id, path, field])
  if (branch.includes(key)) {
    world.tx.suppressed.push({ id, path, field, trace: [...branch, key] })
    return
  }
  depthLimit(branch.length + 1, path)
  world.step(path)
  const parent = world.tx.branch
  world.tx.branch = [...branch, key]
  try {
    callback()
  } finally {
    world.tx.branch = parent
  }
}

function active(row) {
  return [...row.statuses.values()].sort((a, b) => ordered(a.def, b.def))
}

export function dispatch(world, { row, data, branch }) {
  if (!world.index.has(row.id)) return
  world.spend('events.' + data.name, row.statuses.size)
  world.tx.events.push({ id: row.id, ...data })
  const listeners = row.type.listeners.map((def) => ({ def, priority: def.priority }))
  for (const status of active(row)) {
    for (const def of status.def.listeners) listeners.push({ def, priority: def.priority, status })
  }
  world.spend('events.' + data.name, listeners.length)
  for (const { def, status } of listeners.sort(ordered)) {
    if (def.event !== data.name || (def.field !== undefined && def.field !== data.field)) continue
    const current = status && row.statuses.get(status.def.name)
    if (status && !current) continue
    const ctx = world.context({ self: row, event: data, stacks: current?.stacks })
    if (def.when && !def.when(ctx)) continue
    visit(world, branch, row.id, def.path, data.field, () => execute(world, def.effect, ctx))
  }
}

function hook(world, row, status, name) {
  const fn = status.def.handlers[name]
  if (!fn) return
  visit(world, world.tx.branch, row.id, fn.path, '', () => {
    execute(world, fn, world.context({ self: row, stacks: status.stacks }))
  })
}

function updateStatus(world, row, def, status) {
  world.tx.modified.add(row)
  world.spend(def.name, 1 + row.statuses.size)
  const previous = row.statuses
  world.tx.undo.push(() => {
    row.statuses = previous
  })
  row.statuses = new Map(previous)
  if (status) row.statuses.set(def.name, status)
  else row.statuses.delete(def.name)
  if (status?.stacks !== previous.get(def.name)?.stacks) {
    for (const mod of def.modifiers) world.graph.mark(row.slots[mod.slot])
    world.graph.settle()
  }
}

export function applyStatus(world, row, name, amount = 1) {
  if (typeof name !== 'string') fail('STATUS', row.id + '.statuses', 'нужно имя статуса')
  const def = row.type.statuses.get(name)
  const at = row.id + '.statuses.' + name
  if (!def) fail('STATUS', at, 'неизвестный статус')
  if (!Number.isSafeInteger(amount) || amount <= 0)
    fail('STACKS', at, 'нужно положительное целое число стаков')
  const old = row.statuses.get(name)
  if (old && def.reapply === 'ignore') return
  const n = old ? (def.reapply === 'add' ? old.stacks + amount : old.stacks) : amount
  const status = { def, stacks: Math.min(def.maxStacks, n), remaining: def.duration }
  updateStatus(world, row, def, status)
  hook(world, row, status, 'on_apply')
}

export function removeStatus(world, row, name) {
  if (typeof name !== 'string') fail('STATUS', row.id + '.statuses', 'нужно имя статуса')
  if (!row.type.statuses.has(name)) fail('STATUS', row.id + '.statuses.' + name, 'неизвестный статус')
  const old = row.statuses.get(name)
  if (!old) return
  updateStatus(world, row, old.def, null)
  hook(world, row, old, 'on_expire')
}

export function tick(world, rows) {
  for (const row of rows) world.spend('tick', 1 + row.statuses.size)
  const queue = rows.flatMap((row) =>
    active(row).map((status) => ({ row, status, priority: status.def.priority })),
  )
  for (const { row, status } of queue.sort(ordered)) {
    const { def, remaining } = status
    if (row.statuses.get(def.name) !== status) continue
    hook(world, row, status, 'on_tick')
    if (remaining === null || row.statuses.get(def.name) !== status) continue
    if (remaining === 1) removeStatus(world, row, def.name)
    else updateStatus(world, row, def, { ...status, remaining: remaining - 1 })
  }
}

function format(v) {
  const value = encode(v)
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function writeCommand(world, cmd) {
  const { op, owner, slot, value, path } = cmd
  const field = owner.slots[slot]
  let next = value
  if (op === 'add' || op === 'sub') {
    next = field.input + (op === 'add' ? 1 : -1) * asNumber(value, path)
  } else if (op === 'give') {
    if (!Array.isArray(field.input)) fail('TYPE', path, 'нельзя пополнить пустую ссылку на коллекцию')
    next = [...field.input, value]
  } else if (op === 'take') {
    if (!Array.isArray(field.input)) fail('TYPE', path, 'нельзя взять из пустой ссылки на коллекцию')
    const index = field.input.findIndex((item) => {
      measure(item, world.spend, path)
      measure(value, world.spend, path)
      return sameValue(item, value)
    })
    if (index < 0) fail('MISSING_ITEM', path, 'в коллекции нет этого значения')
    next = field.input.toSpliced(index, 1)
  }
  world.write(field, next, path)
  world.graph.settle()
}

export function execute(world, fn, ctx) {
  for (const cmd of fn(ctx)) {
    world.step(cmd.path)
    if (cmd.op === 'log') {
      measure(cmd.parts, world.spend, cmd.path)
      world.tx.log.push(cmd.parts.map(format).join(' '))
      continue
    }
    const { owner, name, value } = cmd
    if (!owner?.[reference]) fail('MISSING_REF', cmd.path, 'команда требует существующую сущность')
    if (cmd.op === 'emit') measure(value, world.spend, cmd.path)
    if (cmd.op === 'apply') applyStatus(world, owner, name, value ?? 1)
    else if (cmd.op === 'remove') removeStatus(world, owner, name)
    else if (cmd.op === 'emit') enqueue(world, owner, { name, value: encode(value) })
    else writeCommand(world, cmd)
  }
}

// Полная метка действия однозначна. Статические варианты и grants не копируют
// состояние друг друга, доступность выводится из текущего набора источников.
export function resolveActions(row, spend) {
  const available = new Map()
  spend(row.id + '.actions', row.incoming.size + row.statuses.size)
  const add = (actions, vars, via) => {
    spend(row.id + '.actions', actions.size)
    for (const [name, action] of actions) {
      if (!available.has(name)) available.set(name, { action, vars, via })
    }
  }
  add(row.type.actions, { self: row }, null)
  for (const { def, stacks } of active(row)) add(def.grants, { self: row, stacks }, { status: def.name })
  const items = [...row.incoming].filter((f) => f.row.type.grantSlot === f.def.slot)
  items.sort((a, b) => (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0))
  for (const { row: item } of items) add(item.type.grants, { self: row, source: item }, { source: item.id })
  return available
}

export function prepareAction(world, row, name, args) {
  if (typeof name !== 'string') fail('ACTION', row.id + '.actions', 'нужно имя действия')
  const offer = resolveActions(row, world.spend).get(name)
  if (!offer) fail('ACTION', row.id + '.actions.' + name, 'действие недоступно')
  const { action, vars } = offer
  fields(args, [...action.params.keys()], action.path + '.params')
  for (const [key, type] of action.params) {
    const path = action.path + '.params.' + key
    if (!Object.hasOwn(args, key)) fail('ARGUMENT', path, 'нужно значение')
    vars[key] = world.decode(args[key], type, path)
  }
  const ctx = world.context(vars)
  // Предпросмотр не должен накапливать предупреждения в живом мире.
  if (!world.tx) ctx.warn = undefined
  if (action.when && !action.when(ctx)) fail('WHEN', action.when.path, 'условие действия не выполнено')
  const costs = new Map()
  for (const spec of action.costs) {
    const holder = spec.owner(ctx)
    if (!holder) fail('MISSING_REF', spec.path, 'плательщик не задан')
    const field = holder.slots[spec.slot]
    const amount = asNumber(spec.amount(ctx), spec.path)
    if (amount < 0) fail('COST', spec.path, 'стоимость не может быть отрицательной')
    const total = (costs.get(field) ?? 0) + amount
    if (field.input - total < Math.max(0, field.min))
      fail('COST', spec.path, 'недостаточно ' + field.def.name)
    costs.set(field, total)
  }
  return { action, ctx, costs }
}

export function runAction(world, row, name, args) {
  const { action, ctx, costs } = prepareAction(world, row, name, args)
  for (const [field, total] of costs) world.write(field, field.input - total)
  world.graph.settle()
  execute(world, action.effect, ctx)
}
