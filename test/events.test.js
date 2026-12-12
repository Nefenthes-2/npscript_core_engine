import test from 'node:test'
import assert from 'node:assert/strict'
import { compileProject, createTurns } from '../src/index.js'

function devices() {
  return {
    priorities: { base: 10, bonus: 20, scale: 30, first: -1 },
    types: {
      Device: {
        fields: {
          value: 5,
          display: { calc: 'self.value * 2' },
          energy: { default: 6, min: 0 },
          count: 0,
          tags: { type: 'Set<String>' },
          storage: { type: 'List<Number>' },
        },
        relations: { peer: 'Device?' },
        statuses: {
          Double: { priority: 'scale', modifiers: [{ field: 'value', mul: 2 }] },
          Charge: {
            priority: 'bonus',
            maxStacks: 3,
            reapply: 'add',
            duration: 2,
            modifiers: [{ field: 'value', add: '2 * stacks' }],
            on_apply: ["log('start', stacks)"],
            on_tick: ['self.count += stacks'],
            on_expire: ["log('end')"],
            grants: { Boost: { do: ['self.energy += stacks'] } },
          },
          Lock: { priority: 'base', modifiers: [{ field: 'value', override: 1 }] },
        },
        actions: {
          Transfer: {
            params: { target: 'Device', amount: 'Number' },
            when: 'amount > 0',
            cost: { energy: 'amount' },
            do: ['target.energy += amount'],
          },
          Pair: { params: { target: 'Device' }, do: ['self.peer = target', 'target.peer = self'] },
          BothPay: {
            params: { target: 'Device' },
            cost: { energy: 4, 'target.energy': 4 },
            do: ["log('paid')"],
          },
          Mark: { do: ["give(self.tags, 'new')", "give(self.tags, 'new')", 'give(self.storage, 3)'] },
          Collect: {
            params: { group: 'List<Device>' },
            do: [{ for_each: 'group', as: 'x', do: ['x.count += 2'] }],
          },
        },
      },
      Tool: {
        fields: { size: 2 },
        relations: { owner: 'Device?' },
        grantTo: 'owner',
        grants: {
          'Adjust.Fine': { when: 'self.energy > 0', cost: { energy: 1 }, do: ['self.count += source.size'] },
        },
      },
    },
    entities: {
      a: { type: 'Device' },
      b: { type: 'Device' },
      tool: { type: 'Tool', relations: { owner: 'a' } },
    },
  }
}

test('Меньший приоритет срабатывает первым независимо от порядка прикрепления статусов', () => {
  const project = devices()
  const e = compileProject(project)
  e.apply('a', 'Double')
  assert.deepEqual(e.apply('a', 'Charge').log, ['start 1'])
  assert.equal(e.get('a', 'value'), 14)
  assert.equal(e.get('a', 'display'), 28)
  e.apply('a', 'Lock')
  assert.equal(e.get('a', 'value'), 6)
  e.set('a', 'value', 10)
  e.clear('a', 'Lock')
  assert.equal(e.get('a', 'value'), 24)
  e.clear('a', 'Double')
  assert.equal(e.get('a', 'value'), 12)
  e.clear('a', 'Charge')
  assert.equal(e.get('a', 'value'), 10)
  project.priorities.scale = 15
  e.reload(project)
  e.apply('a', 'Charge')
  e.apply('a', 'Double')
  assert.equal(e.get('a', 'value'), 22)
})

test('Одинаковые приоритеты стабильны, отдельная операция может переопределить порядок', () => {
  const p = devices()
  p.priorities.scale = 20
  const e = compileProject(p)
  e.apply('a', 'Double')
  e.apply('a', 'Charge')
  assert.equal(e.get('a', 'value'), 12)
  assert.equal(compileProject(p, { state: e.save() }).get('a', 'value'), 12)
  p.types.Device.statuses.Charge.modifiers[0].priority = 2
  e.reload(p)
  assert.equal(e.get('a', 'value'), 14)
})

test('Стаки, срок и grants переживают сохранение, последний тик снимает бонус и действие', () => {
  const project = devices()
  const e = compileProject(project)
  e.apply('a', 'Charge', 2)
  e.apply('a', 'Charge', 2)
  assert.equal(e.get('a', 'value'), 11)
  assert.ok(e.check('a', 'Boost').ok)
  e.run('a', 'Boost')
  assert.equal(e.get('a', 'energy'), 9)
  e.tick('a')
  assert.equal(e.get('a', 'count'), 3)
  const copy = compileProject(project, { state: JSON.parse(JSON.stringify(e.save())) })
  assert.deepEqual(copy.tick('a').log, ['end'])
  assert.equal(copy.get('a', 'count'), 6)
  assert.equal(copy.get('a', 'value'), 5)
  assert.equal(copy.check('a', 'Boost').code, 'ACTION')
  assert.deepEqual(copy.tick('a').log, [])
})

test('Действие инструмента меняет владельца без правок кода и исчезает вместе с источником', () => {
  const e = compileProject(devices())
  assert.equal(e.actions('a').find((a) => a.name === 'Adjust.Fine').via.source, 'tool')
  e.run('a', 'Adjust.Fine')
  assert.equal(e.get('a', 'count'), 2)
  e.set('tool', 'owner', 'b')
  assert.equal(e.check('a', 'Adjust.Fine').code, 'ACTION')
  e.set('tool', 'size', 4)
  e.run('b', 'Adjust.Fine')
  assert.equal(e.get('b', 'count'), 4)
  e.remove('tool')
  assert.throws(() => e.run('b', 'Adjust.Fine'), { code: 'ACTION' })
})

test('Проверка условий и суммарной стоимости не изменяет данные, списание происходит один раз', () => {
  const e = compileProject(devices())
  assert.equal(e.check('a', 'Transfer', { target: 'b', amount: -1 }).code, 'WHEN')
  assert.equal(e.check('a', 'Transfer', { target: 'tool', amount: 2 }).code, 'REF_TYPE')
  assert.equal(e.check('a', 'BothPay', { target: 'a' }).code, 'COST')
  assert.equal(e.get('a', 'energy'), 6)
  assert.deepEqual(e.check('a', 'Transfer', { target: 'b', amount: 3 }).costs, [
    { id: 'a', field: 'energy', amount: 3 },
  ])
  e.run('a', 'Transfer', { target: 'b', amount: 3 })
  assert.equal(e.get('a', 'energy'), 3)
  assert.equal(e.get('b', 'energy'), 9)
})

test('Команды для списка и множества, for_each с типизированным параметром', () => {
  const p = devices()
  p.types.Device.actions.Unmark = { do: ["take(self.tags,'new')"] }
  const e = compileProject(p)
  e.run('a', 'Mark')
  e.run('a', 'Mark')
  assert.deepEqual(e.get('a', 'tags'), ['new'])
  assert.deepEqual(e.get('a', 'storage'), [3, 3])
  e.run('a', 'Unmark')
  assert.deepEqual(e.get('a', 'tags'), [])
  e.run('a', 'Collect', { group: ['a', 'b'] })
  assert.deepEqual(
    ['a', 'b'].map((id) => e.get(id, 'count')),
    [2, 2],
  )
})

test('Ошибка после броска, списания цены, выдачи статуса и смены связи возвращает всё состояние', () => {
  const p = devices()
  p.types.Device.actions.Risky = {
    params: { target: 'Device' },
    cost: { energy: 2 },
    do: [
      "self.count += roll('2d6+1')",
      "apply(self,'Charge')",
      'self.peer = target',
      'self.value = target.peer.value',
    ],
  }
  const e = compileProject(p, { seed: 123 })
  const before = e.save()
  assert.throws(() => e.run('a', 'Risky', { target: 'b' }), { code: 'MISSING_REF' })
  assert.deepEqual(e.save(), before)
  assert.equal(e.get('a', 'display'), 10)
  e.run('a', 'Pair', { target: 'b' })
  const result = e.run('a', 'Risky', { target: 'b' })
  assert.equal(result.rolls.length, 1)
  assert.equal(e.get('a', 'count'), result.rolls[0].total)
  assert.equal(e.get('a', 'energy'), 4)
})

test('Один источник запускает реакции по приоритету, показатель до и после доступен обработчику', () => {
  const p = devices()
  p.types.Device.triggers = {
    late: { event: 'change', field: 'energy', priority: 10, do: ["log('after',self.count)"] },
    early: {
      event: 'change',
      field: 'energy',
      when: 'event.after < event.before',
      priority: 'first',
      do: ['self.count += event.before - event.after'],
    },
  }
  p.types.Device.statuses.Charge.triggers = {
    watch: { event: 'change', field: 'energy', priority: 3, do: ["log('active',stacks)"] },
  }
  const e = compileProject(p)
  e.apply('a', 'Charge', 2)
  assert.deepEqual(e.set('a', 'energy', 3).log, ['active 2', 'after 3'])
  e.clear('a', 'Charge')
  assert.deepEqual(e.set('a', 'energy', 4).log, ['after 3'])
})

test('Две сущности пересылают событие по кругу, новая команда получает чистый граф', () => {
  const p = devices()
  p.types.Device.triggers = {
    forward: { event: 'relay', do: ['self.count += 1', "emit(self.peer,'relay',event.value)"] },
  }
  const e = compileProject(p)
  e.run('a', 'Pair', { target: 'b' })
  for (const n of [1, 2]) {
    const receipt = e.emit('a', 'relay', 1)
    assert.equal(receipt.suppressed.length, 1)
    assert.equal(receipt.suppressed[0].id, 'a')
    assert.deepEqual(
      ['a', 'b'].map((id) => e.get(id, 'count')),
      [n, n],
    )
  }
})

test('Две независимые доставки одного события не подавляются', () => {
  const p = devices()
  p.types.Device.triggers = {
    submit: { event: 'start', do: ["emit(self,'credit',2)", "emit(self,'credit',3)"] },
    receive: { event: 'credit', do: ['self.count += event.value'] },
  }
  const e = compileProject(p)
  assert.deepEqual(e.emit('a', 'start').suppressed, [])
  assert.equal(e.get('a', 'count'), 5)
})

test('Ограничение каскада отменяет изменения при слишком большом списке реакций', () => {
  const p = devices()
  p.types.Device.triggers = { receive: { event: 'change', field: 'count', do: ['self.value += 1'] } }
  const e = compileProject(p, { maxSteps: 5 })
  const state = e.save()
  assert.throws(() => e.run('a', 'Collect', { group: ['a', 'b'] }), { code: 'LIMIT' })
  assert.deepEqual(e.save(), state)
})

test('Очередь ходов подключается отдельно и учитывает приоритет, удаление, раунд и явный tick', () => {
  const p = devices()
  p.types.PriorityDevice = { extends: 'Device', turnPriority: 'first' }
  p.entities.c = { type: 'PriorityDevice' }
  const e = compileProject(p)
  e.apply('c', 'Charge')
  e.run('b', 'Mark')
  const turns = createTurns(e, ['a', 'b', 'c'])
  assert.deepEqual(turns.order, ['c', 'a', 'b'])
  turns.run('Mark')
  assert.deepEqual(e.get('c', 'tags'), ['new'])
  e.remove('a')
  assert.equal(turns.next({ tick: true }).current, 'b')
  assert.equal(e.get('c', 'count'), 1)
  assert.equal(turns.next().round, 2)
  assert.equal(turns.current, 'c')
})
