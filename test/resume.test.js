import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileProject, createTurns, describeProject } from '../src/index.js'

const example = (file) => JSON.parse(readFileSync(new URL('../examples/' + file, import.meta.url), 'utf8'))
const resume = (project, e) => compileProject(project, { state: JSON.parse(JSON.stringify(e.save())) })

// Контрольная полоса y=1. Выбор сцены, очереди и управление игроками остаются у хоста.
function lighthouse() {
  return {
    types: {
      Объект: { abstract: true, fields: { x: { type: 'Number' } } },
      Техник: {
        extends: 'Объект',
        fields: {
          подготовка: 2,
          лимит: { calc: '2 + self.подготовка' },
          силы: { min: 0, max: 'self.лимит' },
        },
        triggers: { Отдых: { event: 'turn_start', do: ['self.силы = self.лимит'] } },
        actions: {
          Шаг: {
            params: { x: 'Number' },
            when: 'abs(x - self.x) == 1 && x >= 0 && x <= 2',
            cost: { силы: 'x == 1 ? 2 : 1' },
            do: ['self.x = x'],
          },
        },
      },
      Ключ: {
        relations: { owner: 'Техник' },
        grantTo: 'owner',
        grants: {
          Передать: {
            params: { кому: 'Техник' },
            when: 'кому != self && abs(кому.x - self.x) == 1',
            cost: { силы: 1 },
            do: ['source.owner = кому'],
          },
          Настроить: {
            params: { цель: 'Щит' },
            when: 'abs(цель.x - self.x) == 1 && !цель.горит',
            cost: { силы: 2 },
            do: ['цель.готовность += 1'],
          },
        },
      },
      Щит: {
        extends: 'Объект',
        fields: {
          готовность: { default: 0, min: 0, max: 2 },
          горит: { type: 'Boolean', calc: 'self.готовность >= 2' },
        },
      },
    },
    entities: {
      Ира: { type: 'Техник', fields: { x: 0 } },
      Лев: { type: 'Техник', fields: { x: 3 } },
      ключ: { type: 'Ключ', relations: { owner: 'Ира' } },
      щит: { type: 'Щит', fields: { x: 4 } },
    },
  }
}

test('A → B. Настройка после восстановления тратит последние силы без повторного начала хода', () => {
  const p = lighthouse()
  const e = compileProject(p)
  assert.equal(describeProject(p).types.Техник.fields.x.declaredIn, 'Объект')
  const turns = createTurns(e, ['Ира', 'Лев'])
  assert.deepEqual(turns.order, ['Ира', 'Лев'])
  const args = { цель: 'щит' }
  assert.equal(e.get('Ира', 'лимит'), 4)
  assert.equal(e.check('Ира', 'Настроить', args).code, 'WHEN')
  assert.equal(e.check('Ира', 'Шаг', { x: 1 }).costs[0].amount, 2)
  turns.run('Шаг', { x: 1 })
  turns.run('Шаг', { x: 2 })
  assert.equal(e.get('Ира', 'силы'), 1)
  assert.throws(() => turns.run('Передать', { кому: 'Ира' }), { code: 'WHEN' })
  turns.run('Передать', { кому: 'Лев' })
  assert.equal(e.get('Ира', 'силы'), 0)
  assert.equal(e.check('Ира', 'Настроить', args).code, 'ACTION')
  turns.next()
  assert.equal(turns.current, 'Лев')
  e.emit(turns.current, 'turn_start')
  turns.run('Настроить', args)
  const copy = resume(p, e)
  const branch = e.fork()
  assert.deepEqual(branch.save(), copy.save())
  assert.deepEqual(copy.save(), e.save())
  assert.equal(copy.get('Лев', 'силы'), 2)
  assert.equal(copy.get('ключ', 'owner'), 'Лев')
  assert.equal(copy.actions('Лев').find((a) => a.name === 'Настроить').via.source, 'ключ')
  assert.equal(copy.get('щит', 'готовность'), 1)
  assert.equal(copy.get('щит', 'горит'), false)
  const second = branch.run('Лев', 'Настроить', args)
  assert.equal(e.get('щит', 'готовность'), 1)
  assert.deepEqual(copy.run('Лев', 'Настроить', args), second)
  assert.deepEqual(turns.run('Настроить', args), second)
  assert.deepEqual(branch.save(), copy.save())
  assert.equal(copy.get('Лев', 'силы'), 0)
  assert.equal(copy.get('щит', 'горит'), true)
  assert.deepEqual(copy.save(), e.save())
  copy.emit('Лев', 'turn_start')
  const before = copy.save()
  assert.throws(() => copy.run('Лев', 'Настроить', args), { code: 'WHEN' })
  assert.deepEqual(copy.save(), before)
  assert.equal(compileProject(p).get('щит', 'готовность'), 0)
})

test('D. Срок в снимке при пустом changes и действие у нового владельца', () => {
  const p = example('links.json')
  const e = compileProject(p)
  e.set('карта', 'owner', 'б')
  e.apply('а', 'Бонус')
  assert.equal(e.save().entities.а.statuses.Бонус.remaining, 2)
  assert.deepEqual(e.tick('а').changes, [])
  const copy = resume(p, e)
  assert.equal(copy.save().entities.а.statuses.Бонус.remaining, 1)
  assert.equal(copy.get('а', 'опыт'), 8)
  assert.deepEqual(copy.actions('а'), [])
  assert.deepEqual(copy.actions('б')[0].via, { source: 'карта' })
  assert.deepEqual(copy.tick(), e.tick())
  assert.equal(copy.get('а', 'опыт'), 5)
  assert.deepEqual(copy.save(), e.save())
})

test('Barfight. После загрузки перед каждым броском совпадают кубики, цена, последствия и seed', () => {
  const p = example('barfight.npscript')
  const e = compileProject(p, { seed: 175 })
  e.run('human', 'Move.Walk', { x: 2, y: 2 })
  e.run('human', 'Move.Walk', { x: 2, y: 3 })
  for (const [id, action, target, dice] of [
    ['human', 'Attack.Punch', 'goblin', [4]],
    ['goblin', 'Attack.Bite', 'human', [20, 3]],
    ['goblin', 'Attack.Bite', 'human', [3, 1]],
  ]) {
    const copy = resume(p, e)
    const result = e.run(id, action, { target })
    assert.deepEqual(result.rolls.map((r) => r.total), dice)
    assert.deepEqual(copy.run(id, action, { target }), result)
    assert.deepEqual(copy.save(), e.save())
  }
})

test('Равные приоритеты статусов сохраняют порядок активации и выбор grants после записи JSON', () => {
  const p = example('links.json')
  p.priorities.множитель = p.priorities.прибавка
  for (const [name, status] of Object.entries(p.types.Мастер.statuses)) {
    status.grants = { Источник: { do: ["log('" + name + "')"] } }
    status.on_tick = ["log('" + name + "')"]
  }
  for (const [first, second, result] of [['Удвоение', 'Бонус', 13], ['Бонус', 'Удвоение', 16]]) {
    const e = compileProject(p)
    e.apply('а', first)
    e.apply('а', second)
    const copy = resume(p, e)
    assert.equal(copy.get('а', 'опыт'), result)
    assert.deepEqual(copy.run('а', 'Источник').log, [first])
    assert.deepEqual(copy.tick('а').log, [first, second])
  }
})

test('Каскад с превышением maxSteps сохраняет очередь и срок при отказе от перехода хода', () => {
  const p = example('links.json')
  p.types.Мастер.statuses.Бонус.on_tick = ["self.энергия += roll('d6')", "emit(self,'запуск')"]
  p.types.Мастер.triggers = { Цепь: { event: 'запуск', do: ['self.опыт += 1'] } }
  const e = compileProject(p, { maxSteps: 4 })
  const turns = createTurns(e, ['а', 'б'])
  e.apply('а', 'Бонус')
  const before = e.save()
  assert.throws(() => turns.next({ tick: true }), { code: 'LIMIT' })
  assert.equal(turns.current, 'а')
  assert.equal(turns.round, 1)
  assert.deepEqual(e.save(), before)
  assert.deepEqual(turns.run('Работа.Показать').log, ['Уровень 26'])
})

test('Числовой ID, добавленный в ходе игры, не перескакивает в начало общей очереди тиков', () => {
  const p = example('links.json')
  p.types.Мастер.statuses.Бонус.on_tick = ["log(self.id, roll('d20'))"]
  const e = compileProject(p, { seed: 175 })
  e.insert({ 1: { type: 'Мастер' } })
  for (const id of ['а', 'б', '1']) e.apply(id, 'Бонус')
  const copy = resume(p, e)
  assert.deepEqual(copy.ids, e.ids)
  e.reload(p)
  assert.deepEqual(e.tick(), copy.tick())
  const bad = e.save()
  bad.entityOrder[0] = '1'
  assert.throws(() => compileProject(p, { state: bad }), { code: 'STATE' })
})

test('Откат связи и загрузка не меняют получателей случайных результатов в соседних реакциях', () => {
  const p = {
    types: {
      Master: { fields: { rank: 1 } },
      Card: {
        relations: { owner: 'Master', fallback: 'Master?' },
        fields: { level: { calc: 'self.owner.rank' } },
        actions: {
          Retry: {
            params: { target: 'Master' },
            do: ['self.owner = target', 'self.owner.rank += self.fallback.rank'],
          },
        },
        triggers: { Level: { event: 'change', field: 'level', do: ["log(self.id, roll('d20'))"] } },
      },
    },
    entities: {
      first: { type: 'Master' },
      second: { type: 'Master' },
      a: { type: 'Card', relations: { owner: 'first' } },
      b: { type: 'Card', relations: { owner: 'first' } },
    },
  }
  const control = compileProject(p)
  const e = compileProject(p)
  assert.throws(() => e.run('a', 'Retry', { target: 'second' }), { code: 'MISSING_REF' })
  assert.deepEqual(e.set('first', 'rank', 2), control.set('first', 'rank', 2))
  e.set('a', 'owner', 'second')
  e.set('a', 'owner', 'first')
  const copy = resume(p, e)
  assert.deepEqual(e.set('first', 'rank', 3), copy.set('first', 'rank', 3))
})

test('Повреждённые константа, ресурс, срок и seed не исправляются молча при загрузке', () => {
  const p = example('links.json')
  p.types.Мастер.fields.старт = { calc: 'self.опыт', constant: true }
  const e = compileProject(p, { seed: 13 })
  e.apply('а', 'Бонус')
  const good = e.save()
  for (const [path, corrupt] of [
    ['entities.а.constants.старт', (s) => { delete s.entities.а.constants.старт }],
    ['entities.а.fields.энергия', (s) => { s.entities.а.fields.энергия = -1 }],
    ['entities.а.statuses.Бонус', (s) => { delete s.entities.а.statuses.Бонус.remaining }],
    ['state', (s) => { s.seed = -1 }],
  ]) {
    const state = structuredClone(good)
    corrupt(state)
    assert.throws(() => compileProject(p, { state }), { code: 'STATE', path })
  }
  assert.deepEqual(e.save(), good)
  assert.deepEqual(resume(p, e).save(), good)
})
