import { fail } from './language/errors.js'

// Отдельный координатор. Не навязывает действиям фаз, стоимости или лимита.
export function createTurns(engine, ids = engine.ids) {
  const members = [...ids]
  if (!members.length || new Set(members).size !== members.length)
    fail('TURNS', 'turns', 'нужен непустой список разных участников')
  const ordered = () => {
    const active = new Set(engine.ids)
    return members.filter((id) => active.has(id)).sort((a, b) => engine.priorityOf(a) - engine.priorityOf(b))
  }
  for (const id of members) engine.priorityOf(id)
  let order = ordered(),
    index = 0,
    round = 1
  const queue = {
    get current() {
      return order[index] ?? null
    },
    get round() {
      return round
    },
    get order() {
      return [...order]
    },
    run(name, args) {
      return engine.run(queue.current, name, args)
    },
    next({ tick = false } = {}) {
      const active = new Set(engine.ids)
      const result = tick && active.has(queue.current) ? engine.tick(queue.current) : null
      do {
        index++
      } while (index < order.length && !active.has(queue.current))
      if (index >= order.length) {
        order = ordered()
        index = 0
        round++
      }
      return { current: queue.current, round, result }
    },
  }
  return queue
}
