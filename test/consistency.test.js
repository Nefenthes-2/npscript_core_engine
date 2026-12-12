import test from 'node:test'
import assert from 'node:assert/strict'
import { compileProject } from '../src/index.js'

// Источники и потребители могут объявляться в любом порядке. В каждом шаге
// сверяем ленивые зависимости и значения с новым миром из того же снимка.
function network() {
  const types = {
    Warehouse: {
      fields: { rating: 10, open: true, bonus: { calc: 'floor(self.rating / 2)' } },
      statuses: { extra: { modifiers: [{ field: 'rating', add: 2 }] } },
    },
    Employee: {
      relations: { office: 'Warehouse' },
      fields: { factor: 1, capacity: { calc: 'self.office.open ? self.office.bonus * self.factor : 0' } },
    },
    Shipment: {
      relations: { owner: 'Employee?', team: 'Set<Employee>' },
      fields: {
        limit: { calc: 'self.owner == null ? 0 : self.owner.capacity' },
        group: { calc: 'sum(self.team, x => x.capacity)' },
        total: { calc: 'self.group + self.limit' },
        visible: { type: 'Boolean', calc: 'self.total > 10' },
      },
    },
  }
  const entities = {}
  for (let i = 0; i < 5; i++) {
    entities['s' + i] = {
      type: 'Shipment',
      relations: { owner: 'e' + i, team: ['e' + i, 'e' + ((i + 1) % 5)] },
    }
    entities['e' + i] = { type: 'Employee', relations: { office: 'w' + i } }
    entities['w' + i] = { type: 'Warehouse', fields: { rating: 10 + i } }
  }
  return { types, entities }
}

test('Серия передач, пересекающиеся зависимости и статус дают тот же результат, что полная сборка', () => {
  const project = network()
  const e = compileProject(project)
  let seed = 9103
  const next = (limit) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((limit * seed) / 4294967296)
  }
  for (let i = 0; i < 120; i++) {
    const n = next(5),
      k = next(5)
    switch (i % 6) {
      case 0:
        e.update([
          { id: 'e' + n, field: 'office', value: 'w' + k },
          { id: 'w' + k, field: 'rating', value: next(21) },
        ])
        break
      case 1:
        e.update([
          { id: 's' + n, field: 'owner', value: 'e' + k },
          { id: 's' + n, field: 'team', value: ['e' + k, 'e' + next(5)] },
        ])
        break
      case 2:
        e.set('w' + k, 'open', !e.get('w' + k, 'open'))
        break
      case 3:
        e.set('e' + n, 'factor', next(4))
        break
      case 4:
        e.set('s' + k, 'owner', null)
        break
      case 5:
        if (next(2)) e.apply('w' + n, 'extra')
        else e.clear('w' + n, 'extra')
        break
    }
    const fresh = compileProject(project, { state: e.save() })
    for (let j = 0; j < 5; j++) {
      const row = 's' + j
      for (const field of ['limit', 'group', 'total', 'visible']) {
        assert.deepEqual(e.describe(row, field), fresh.describe(row, field), [i, row, field].join(' '))
      }
    }
  }
})

test('Успешная перестановка владельцев одним пакетом не создаёт промежуточный цикл', () => {
  const chain = {
    types: {
      Part: {
        relations: { next: 'Part?' },
        fields: { depth: { calc: 'self.next == null ? 1 : self.next.depth + 1' } },
      },
    },
    entities: {
      A: { type: 'Part', relations: { next: 'B' } },
      B: { type: 'Part', relations: { next: 'C' } },
      C: { type: 'Part' },
    },
  }
  const e = compileProject(chain)
  e.update([
    { id: 'C', field: 'next', value: 'A' },
    { id: 'A', field: 'next', value: null },
  ])
  assert.deepEqual(
    ['A', 'B', 'C'].map((id) => e.get(id, 'depth')),
    [1, 3, 2],
  )
})

test('Перестановка полей типа при reload сохраняет значения экземпляра по именам', () => {
  const p = network()
  const e = compileProject(p)
  e.set('w0', 'rating', 34)
  p.types.Warehouse.fields = { tag: 'active', ...p.types.Warehouse.fields }
  e.reload(p)
  assert.equal(e.get('s0', 'limit'), 17)
  assert.equal(e.get('w0', 'tag'), 'active')
  e.set('w0', 'open', false)
  assert.equal(e.get('s0', 'limit'), 0)
})
