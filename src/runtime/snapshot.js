import { fail } from '../language/errors.js'
import { inputCounter, limits } from '../language/limits.js'
import { encode, sameValue } from '../language/types.js'

function saveRow(row) {
  const data = { type: row.type.name }
  for (const f of row.slots) {
    const { name, relation, constant, calc } = f.def
    if (calc && !constant) continue
    const section = constant ? 'constants' : relation ? 'relations' : 'fields'
    data[section] ??= {}
    data[section][name] = encode(constant ? f.value : f.input)
  }
  if (row.statuses.size) {
    data.statuses = Object.fromEntries(
      [...row.statuses].map(([key, { stacks, remaining }]) => [key, { stacks, remaining }]),
    )
  }
  return data
}

export function saveWorld(world) {
  const entries = []
  for (const row of world.rows) if (row) entries.push([row.id, saveRow(row)])
  const state = { entities: Object.fromEntries(entries), seed: world.seed }
  // JS перечисляет целочисленные ключи первыми, даже когда персонаж пришёл позже.
  if (Object.keys(state.entities).some((id, i) => entries[i][0] !== id))
    state.entityOrder = entries.map(([id]) => id)
  return state
}

// Значения по умолчанию и обрезка ресурсов уместны при создании экземпляров.
// В снимке пропущенная константа или тихо исправленное число означают потерю данных.
function verifyRestored(input, data, path) {
  for (const section of ['fields', 'relations', 'constants', 'statuses']) {
    for (const [name, value] of Object.entries(data[section] ?? {})) {
      if (!sameValue(input[section]?.[name], value))
        fail('STATE', path + '.' + section + '.' + name, 'снимок неполон или не соответствует правилам')
    }
  }
}

// Изменение не должно создавать мир, который уже не помещается на входе восстановления.
// Считаем только затронутые строки и резервируем место под порядок числовых ID.
export class SnapshotSize {
  #nodes = 4
  #characters = 'entitiesseedentityOrder'.length
  #sizes = new WeakMap()

  commit(world, rows, restored) {
    let nodes = this.#nodes
    let characters = this.#characters
    const next = new Map()
    for (const row of rows) {
      const previous = this.#sizes.get(row)
      if (previous) {
        nodes -= previous.nodes
        characters -= previous.characters
      }
      if (world.rows[row.index] !== row) continue
      const path = 'entities.' + row.id
      const data = saveRow(row)
      if (restored) verifyRestored(restored[row.id], data, path)
      const size = { nodes: 1, characters: row.id.length * 2 }
      inputCounter(size)(data, path, 2)
      nodes += size.nodes
      characters += size.characters
      next.set(row, size)
    }
    if (nodes > limits.nodes || characters > limits.characters)
      fail('LIMIT', 'entities', 'мир превышает допустимый размер снимка')
    for (const [row, size] of next) this.#sizes.set(row, size)
    this.#nodes = nodes
    this.#characters = characters
  }
}
