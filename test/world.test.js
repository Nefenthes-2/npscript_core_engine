import test from 'node:test'
import assert from 'node:assert/strict'
import { compileProject, diagnostic } from '../src/index.js'

function assets() {
  return {
    functions: {
      rating: { params: { actor: 'Actor' }, calc: 'actor.STR * 2' },
      available: { params: { actor: 'Actor' }, when: 'actor.STR >= 4' },
    },
    types: {
      Actor: { abstract: true, fields: { STR: 4, enabled: true, title: 'участник' } },
      Player: { extends: 'Actor' },
      Guest: { extends: 'Actor', fields: { STR: 6 } },
      Card: {
        relations: { owner: 'Actor?' },
        fields: { power: { calc: 'self.owner == null ? 0 : rating(self.owner)' } },
      },
      Team: {
        relations: { members: 'Set<Actor>' },
        fields: {
          total: { calc: 'sum(filter(self.members, m => m.enabled), x => x.STR)' },
          ready: { calc: 'count(self.members, x => available(x))' },
        },
      },
    },
    entities: {
      card: { type: 'Card', relations: { owner: 'first' } },
      team: { type: 'Team', relations: { members: ['first', 'second', 'first'] } },
      first: { type: 'Player' },
      second: { type: 'Guest' },
    },
  }
}

test('Прямая и обратная индексация связей, смена владельца и удаление', () => {
  const model = compileProject(assets())
  assert.equal(model.get('card', 'power'), 8)
  const initialBuild = model.build
  model.set('first', 'STR', 5)
  assert.equal(model.get('card', 'power'), 10)
  model.set('card', 'owner', 'second')
  assert.deepEqual(model.describe('card', 'power').inputs, ['card.owner', 'second.STR'])
  assert.equal(model.get('card', 'power'), 12)
  assert.ok(!model.set('first', 'STR', 8).recomputed.includes('card.power'))
  model.set('second', 'STR', 7)
  assert.equal(model.get('card', 'power'), 14)
  model.remove('second')
  assert.equal(model.get('card', 'owner'), null)
  assert.equal(model.get('card', 'power'), 0)
  assert.deepEqual(model.describe('card', 'power').inputs, ['card.owner'])
  assert.deepEqual(model.get('team', 'members'), ['first'])
  assert.deepEqual(model.build, initialBuild)
  model.insert({ third: { type: 'Guest' } })
  model.set('card', 'owner', 'third')
  assert.equal(model.get('card', 'power'), 12)
})

test('Одинаковые значения у двух владельцев не мешают переносу подписки', () => {
  const model = compileProject(assets())
  model.set('first', 'STR', 6)
  model.set('card', 'owner', 'second')
  assert.deepEqual(model.describe('card', 'power').inputs, ['card.owner', 'second.STR'])
  model.set('second', 'STR', 9)
  assert.equal(model.get('card', 'power'), 18)
})

test('Отсутствующую обязательную ссылку видно при загрузке, можно удалить с заменой', () => {
  const project = assets()
  project.types.Card.relations.owner = 'EntityRef<Actor>'
  delete project.entities.card.relations.owner
  assert.throws(
    () => compileProject(project),
    (e) => e.path === 'entities.card.relations.owner' && e.code === 'MISSING_REF',
  )
  project.entities.card.relations.owner = 'gone'
  assert.throws(
    () => compileProject(project),
    (e) => e.trace.at(-1) === 'gone',
  )
  project.entities.card.relations.owner = 'first'
  const model = compileProject(project)
  assert.throws(() => model.set('card', 'owner', 'team'), { code: 'REF_TYPE' })
  assert.throws(() => model.remove('first'), { code: 'MISSING_REF' })
  assert.equal(model.get('card', 'power'), 8)
  model.remove('first', { replaceWith: 'second' })
  assert.equal(model.get('card', 'power'), 12)
  assert.deepEqual(model.get('team', 'members'), ['second'])
})

test('Необязательная ссылка без проверки даёт трейс и атомарный откат удаления', () => {
  const project = assets()
  project.types.Card.fields.power.calc = 'self.owner.STR'
  const model = compileProject(project)
  const before = model.save()
  assert.throws(
    () => model.remove('first'),
    (e) =>
      e.code === 'MISSING_REF' &&
      e.path.includes('Card.fields.power') &&
      e.trace.join(' ') === 'card.power self.owner.STR',
  )
  assert.deepEqual(model.save(), before)
  model.set('first', 'STR', 12)
  assert.equal(model.get('card', 'power'), 12)
  assert.equal(model.get('team', 'total'), 18)
})

test('Проверка null уточняет ссылку в выбранной ветке, но не в противоположной', () => {
  const project = assets()
  project.types.Card.fields.canUse = { type: 'Boolean', calc: 'self.owner != null && available(self.owner)' }
  const model = compileProject(project)
  assert.equal(model.get('card', 'canUse'), true)
  model.set('card', 'owner', null)
  assert.equal(model.get('card', 'canUse'), false)
  project.types.Card.fields.power.calc = 'self.owner == null ? rating(self.owner) : 0'
  assert.throws(
    () => compileProject(project),
    (e) => e.code === 'TYPE' && e.path.includes('rating[0]'),
  )
})

test('Коллекция следит за членством и только за реально прочитанными полями', () => {
  const model = compileProject(assets())
  assert.equal(model.get('team', 'total'), 10)
  assert.equal(model.get('team', 'ready'), 2)
  model.set('first', 'enabled', false)
  const result = model.set('first', 'STR', 1)
  assert.ok(!result.recomputed.includes('team.total'))
  assert.equal(model.get('team', 'ready'), 1)
  model.set('team', 'members', ['first'])
  assert.equal(model.get('team', 'total'), 0)
  model.set('first', 'enabled', true)
  assert.equal(model.get('team', 'total'), 1)
  const list = model.get('team', 'members')
  list.push('second')
  assert.deepEqual(model.get('team', 'members'), ['first'])
})

test('Петля связей допустима, а цикл вычислений с конкретными ID отклоняется', () => {
  const raw = {
    types: {
      Node: {
        relations: { next: 'Node?' },
        fields: { local: 1, depth: { calc: 'self.next == null ? 1 : self.next.depth + 1' } },
      },
    },
    entities: {
      a: { type: 'Node', relations: { next: 'b' } },
      b: { type: 'Node', relations: { next: 'a' } },
    },
  }
  assert.throws(
    () => compileProject(raw),
    (e) =>
      e.code === 'CYCLE' &&
      e.trace.join(' ') === 'a.depth b.depth a.depth' &&
      diagnostic(e).includes('a.depth') &&
      JSON.parse(diagnostic(e, true)).trace.length === 3,
  )
  raw.entities.b.relations.next = null
  const model = compileProject(raw)
  assert.throws(() => model.set('b', 'next', 'a'), { code: 'CYCLE' })
  assert.equal(model.get('a', 'depth'), 2)
  assert.equal(model.get('b', 'next'), null)
  raw.types.Node.fields.depth.calc = 'self.next == null ? 0 : self.next.local'
  raw.entities.b.relations.next = 'a'
  const cyclic = compileProject(raw)
  cyclic.set('b', 'local', 17)
  assert.equal(cyclic.get('a', 'depth'), 17)
})

test('Составные типы, перечисления и числовые пределы сохраняются в JSON без слотов', () => {
  const project = {
    enums: { Mode: ['Active', 'Paused'] },
    structs: {
      Options: { names: 'List<String>', rates: 'Map<String,Number>', mode: 'Mode', note: 'String?' },
    },
    types: {
      Profile: {
        fields: {
          settings: { type: 'Options', default: { names: ['a', 'b'], rates: { normal: 2 }, mode: 'Active' } },
          active: { type: 'Boolean', calc: 'self.settings.mode == Mode.Active' },
          total: { calc: "count(self.settings.names) * self.settings.rates['normal']" },
          marker: { type: 'Null', default: null },
          charge: { min: 0, max: 'self.total' },
          born: { constant: true, calc: 'self.total' },
        },
      },
    },
    entities: { p: { type: 'Profile' } },
  }
  const model = compileProject(project)
  assert.equal(model.get('p', 'total'), 4)
  assert.equal(model.get('p', 'active'), true)
  assert.equal(model.get('p', 'charge'), 4)
  assert.equal(model.get('p', 'marker'), null)
  const options = model.get('p', 'settings')
  assert.equal(options.note, null)
  assert.throws(() => model.set('p', 'settings', { ...options, mode: 'Typo' }), { code: 'ENUM' })
  model.set('p', 'settings', { ...options, mode: 'Paused', names: ['a'] })
  assert.equal(model.get('p', 'charge'), 2)
  assert.equal(model.get('p', 'active'), false)
  const state = JSON.parse(JSON.stringify(model.save()))
  assert.equal(state.entities.p.fields.total, undefined)
  const copy = compileProject(project, { state })
  assert.equal(copy.get('p', 'born'), 4)
  assert.equal(copy.get('p', 'charge'), 2)
  assert.equal(copy.get('p', 'total'), 2)
})

test('Пакет изменений не дублирует расчёт общего потомка и не задевает далёкую ветку', () => {
  const project = {
    types: {
      Quote: {
        fields: {
          price: 5,
          count: 2,
          total: { calc: 'self.price * self.count' },
          fee: { calc: 'floor(self.price/10)' },
          final: { calc: 'self.total + self.fee' },
          badge: { calc: 'self.fee + 1' },
        },
      },
    },
    entities: { q: { type: 'Quote' } },
  }
  const engine = compileProject(project)
  const result = engine.update([
    { id: 'q', field: 'price', value: 7 },
    { id: 'q', field: 'count', value: 3 },
  ])
  assert.equal(engine.get('q', 'final'), 21)
  assert.equal(result.recomputed.filter((k) => k === 'q.final').length, 1)
  assert.ok(!result.recomputed.includes('q.badge'))
  assert.deepEqual(engine.set('q', 'price', 7).recomputed, [])
})

test('Смена тела именованной функции сохраняет состояние, ошибка перезагрузки оставляет старую версию', () => {
  const raw = assets()
  const e = compileProject(raw)
  e.set('first', 'STR', 9)
  raw.functions.rating.calc = 'actor.STR * 3'
  assert.deepEqual(e.reload(raw).compiled, ['functions.rating.calc'])
  assert.equal(e.get('card', 'power'), 27)
  raw.functions.rating.calc = 'actor.missing'
  assert.throws(() => e.reload(raw), { code: 'FIELD' })
  e.set('first', 'STR', 5)
  assert.equal(e.get('card', 'power'), 15)
  const saved = e.save()
  const restored = compileProject(assets(), { state: saved })
  assert.equal(restored.get('card', 'power'), 10)
  assert.deepEqual(restored.describe('card', 'power').inputs, ['card.owner', 'first.STR'])
})

test('Ошибка добавления пакета не оставляет лишних ID и обратных связей', () => {
  const e = compileProject(assets())
  const before = e.save()
  assert.throws(
    () =>
      e.insert({
        spare: { type: 'Card', relations: { owner: 'first' } },
        extra: { type: 'Card', relations: { owner: 'absent' } },
      }),
    { code: 'MISSING_REF' },
  )
  assert.deepEqual(e.save(), before)
  assert.ok(!e.set('first', 'STR', 17).recomputed.includes('spare.power'))
})
