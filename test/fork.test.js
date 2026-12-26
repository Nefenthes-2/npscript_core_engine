import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileProject, Engine, NPScriptError } from '../src/index.js'
import { World } from '../src/runtime/world.js'

const example = (file) => JSON.parse(readFileSync(new URL('../examples/' + file, import.meta.url), 'utf8'))

function workshop() {
  const p = example('links.json')
  const master = p.types.Мастер
  master.fields.старт = { calc: 'self.опыт', constant: true }
  master.fields.метки = { type: 'List<String>', default: ['вход'] }
  master.triggers = {
    Ответ: { event: 'сигнал', do: ["self.энергия += roll('d6')", "give(self.метки, 'ответ')"] },
  }
  const bonus = master.statuses.Бонус
  bonus.on_apply = ['self.энергия += 1']
  bonus.on_expire = ["log('Конец', self.id)"]
  bonus.grants = { Вызов: { params: { цель: 'Мастер' }, do: ["emit(цель, 'сигнал')"] } }
  return p
}

// Защита для теста, без публикации программы через API Engine.
// Для Map и Set одного Object.freeze недостаточно.
function forbidWrites(value, seen = new WeakSet()) {
  if (value === null || !['object', 'function'].includes(typeof value) || seen.has(value)) return
  seen.add(value)
  if (value instanceof Map || value instanceof Set) {
    for (const child of value.values()) forbidWrites(child, seen)
    for (const key of ['clear', 'delete', value instanceof Map ? 'set' : 'add']) {
      Object.defineProperty(value, key, { value: () => assert.fail('Изменение общей программы: ' + key) })
    }
  } else {
    for (const child of Object.values(value)) forbidWrites(child, seen)
  }
  Object.freeze(value)
}

test('fork повторно использует программу только для чтения и создаёт собственный мир', (t) => {
  const probe = t.mock.method(World.prototype, 'insert')
  const project = workshop()
  const e = compileProject(project, { seed: 175 })
  const original = probe.mock.calls[0].this
  forbidWrites(original.program)
  e.apply('а', 'Бонус')
  e.tick()
  const child = e.fork()
  const branch = probe.mock.calls[1].this
  assert.ok(child instanceof Engine)
  assert.notEqual(branch, original)
  assert.equal(branch.program, original.program)
  assert.notEqual(branch.graph, original.graph)
  assert.notEqual(branch.spend, original.spend)
  assert.notEqual(branch.snapshotSize, original.snapshotSize)
  assert.deepEqual(child.save(), e.save())
  assert.deepEqual(child.schema(), e.schema())
  assert.deepEqual(child.build, e.build)
  assert.deepEqual(child.actions('а'), e.actions('а'))
  assert.deepEqual(child.run('а', 'Вызов', { цель: 'б' }), e.run('а', 'Вызов', { цель: 'б' }))
  assert.deepEqual(child.tick().log, ['Конец а'])
  child.reload(project)
  assert.notEqual(probe.mock.calls.at(-1).this.program, original.program)
  assert.equal(e.actions('а').some((a) => a.name === 'Вызов'), true)
})

test('Передача, удаление, выдача, события и срок в ветви совпадают с полной загрузкой', () => {
  const p = workshop()
  const e = compileProject(p, { seed: 175 })
  e.set('а', 'опыт', 8)
  e.apply('а', 'Бонус')
  e.tick('а')
  e.insert({ 1: { type: 'Мастер' } })
  const state = e.save()
  const child = e.fork()
  const control = compileProject(p, { state })
  assert.deepEqual(child.ids, ['а', 'б', 'карта', '1'])
  assert.deepEqual(child.save(), control.save())
  assert.equal(child.get('а', 'старт'), 5)
  assert.equal(child.get('а', 'энергия'), 4)
  assert.equal(child.save().entities.а.statuses.Бонус.remaining, 1)
  const apply = (fn) => {
    assert.deepEqual(fn(child), fn(control))
    assert.deepEqual(child.save(), control.save())
    assert.deepEqual(e.save(), state)
  }
  apply((w) => w.run('а', 'Вызов', { цель: 'б' }))
  assert.deepEqual(child.get('б', 'метки'), ['вход', 'ответ'])
  assert.deepEqual(e.get('б', 'метки'), ['вход'])
  apply((w) => w.set('карта', 'owner', 'б'))
  assert.deepEqual(child.actions('б')[0].via, { source: 'карта' })
  assert.equal(e.check('б', 'Работа.Показать').code, 'ACTION')
  apply((w) => w.remove('б', { replaceWith: '1' }))
  apply((w) => w.tick())
  assert.equal(child.check('а', 'Вызов', { цель: '1' }).code, 'ACTION')
  assert.equal(e.check('а', 'Вызов', { цель: '1' }).ok, true)
  apply((w) => w.run('1', 'Работа.Показать'))
  const saved = child.save()
  e.set('а', 'опыт', 50)
  e.emit('а', 'сигнал')
  assert.deepEqual(child.save(), saved)
  assert.deepEqual(child.describe('карта', 'уровень').inputs, ['карта.owner', '1.опыт'])
})

test('Ветви используют собственные функции после reload, ошибка кандидата не портит ни одну сборку', () => {
  const p = workshop()
  const e = compileProject(p)
  const child = e.fork()
  const sibling = e.fork()
  const path = 'functions.рейтинг.calc'
  p.functions.рейтинг.calc = 'мастер.опыт * 10'
  assert.deepEqual(child.reload(p).compiled, [path])
  const grandchild = child.fork()
  assert.equal(grandchild.get('карта', 'уровень'), 50)
  assert.equal(grandchild.source(path), 'мастер.опыт * 10')
  assert.deepEqual(grandchild.build, child.build)
  assert.equal(e.get('карта', 'уровень'), 20)
  p.functions.рейтинг.calc = 'мастер.опыт +'
  assert.throws(() => child.reload(p), { code: 'SYNTAX' })
  p.functions.рейтинг.calc = '42'
  p.types.Мастер.fields.новое = { type: 'String' }
  assert.throws(() => child.reload(p), { code: 'REQUIRED' })
  delete p.types.Мастер.fields.новое
  e.reload(p)
  for (const [world, expected] of [[e, 42], [child, 60], [grandchild, 60], [sibling, 22]]) {
    world.set('а', 'опыт', 6)
    assert.equal(world.get('карта', 'уровень'), expected)
    assert.equal(world.fork().get('карта', 'уровень'), expected)
  }
})

test('Метаданные, входной документ и результаты API не выдают изменяемых ссылок на правила', () => {
  const p = workshop()
  const e = new Engine(p)
  const child = e.fork()
  const path = 'types.Пропуск.grants.Работа.Показать.do'
  const schema = e.schema()
  const state = e.save()
  p.types.Мастер.fields.метки.default.push('мутация')
  p.types.Пропуск.grants['Работа.Показать'].do.length = 0
  child.schema().types.Мастер.fields.метки.default[0] = 'мутация'
  child.source(path).length = 0
  child.lambda(path).tree.length = 0
  child.describe('карта', 'уровень').calc.tree.if.length = 0
  child.build.compiled.length = 0
  child.actions('а')[0].via.source = 'чужой'
  child.get('а', 'метки').push('мутация')
  child.save().entities.а.fields.метки.length = 0
  for (const world of [child, e, child.fork()]) {
    assert.deepEqual(world.schema(), schema)
    assert.deepEqual(world.save(), state)
    assert.equal(world.actions('а')[0].via.source, 'карта')
    assert.ok(world.build.compiled.includes(path))
    assert.deepEqual(world.run('а', 'Работа.Показать').log, ['Уровень 20'])
    world.insert({ новая: { type: 'Мастер' } })
    assert.deepEqual(world.get('новая', 'метки'), ['вход'])
  }
})

test('Barfight. Ответвление перед броском сохраняет независимую последовательность кубиков', () => {
  const p = example('barfight.npscript')
  const e = compileProject(p, { seed: 175 })
  e.run('human', 'Move.Walk', { x: 2, y: 2 })
  e.run('human', 'Move.Walk', { x: 2, y: 3 })
  e.run('human', 'Attack.Punch', { target: 'goblin' })
  const state = e.save()
  const child = e.fork()
  const bite = (w) => w.run('goblin', 'Attack.Bite', { target: 'human' })
  const first = bite(child)
  assert.deepEqual(first.rolls.map((r) => r.total), [20, 3])
  assert.deepEqual(e.save(), state)
  const next = child.fork()
  const second = bite(next)
  assert.deepEqual(second.rolls.map((r) => r.total), [3, 1])
  assert.deepEqual(bite(e), first)
  assert.deepEqual(bite(e), second)
  assert.deepEqual(bite(child), second)
  assert.deepEqual(e.save(), next.save())
})

test('Оба бюджета сохраняются, отказ после броска и смены состояния изолирован', () => {
  const p = {
    types: {
      T: {
        fields: { n: 1, data: { type: 'List<Number>', default: Array(12).fill(1) } },
        actions: {
          Costly: { when: 'sum(self.data, a => sum(self.data, b => a*b)) > 0', do: [] },
          Risk: { do: ["self.n += roll('d6')", "emit(self,'again')"] },
          Roll: { do: ["self.n += roll('d6')"] },
        },
        triggers: { repeat: { event: 'again', do: ['self.n += 1'] } },
      },
    },
    entities: { x: { type: 'T' } },
  }
  const options = { seed: 9, maxSteps: 4, maxEvaluations: 100 }
  const e = compileProject(p, options)
  const child = e.fork()
  const state = e.save()
  const full = compileProject(p, { ...options, state })
  assert.equal(child.check('x', 'Costly').code, 'LIMIT')
  assert.deepEqual(child.check('x', 'Costly'), full.check('x', 'Costly'))
  assert.throws(() => child.run('x', 'Risk'), { code: 'LIMIT', path: 'types.T.triggers.repeat' })
  assert.deepEqual(e.save(), state)
  assert.deepEqual(child.save(), state)
  assert.deepEqual(child.run('x', 'Roll'), full.run('x', 'Roll'))
  assert.deepEqual(e.save(), state)
  assert.doesNotThrow(() => compileProject(p).run('x', 'Risk'))
})

test('Если снимок вырос сверх бюджета загрузки, fork отклоняется так же, как полная загрузка', () => {
  const p = { types: { T: { fields: { n: 1 } } }, entities: { a: { type: 'T' } } }
  const options = { maxEvaluations: 5 }
  const e = compileProject(p, options)
  e.insert({ b: { type: 'T' } })
  const state = e.save()
  const rejection = (fn) => {
    try {
      fn()
    } catch (error) {
      assert.ok(error instanceof NPScriptError)
      assert.equal(error.code, 'LIMIT')
      return error.toJSON()
    }
    assert.fail('Ожидался отказ при восстановлении')
  }
  assert.deepEqual(rejection(() => e.fork()), rejection(() => compileProject(p, { ...options, state })))
  assert.deepEqual(e.save(), state)
  e.remove('b')
  assert.deepEqual(e.fork().save(), e.save())
})

test('Предупреждения пересчитываются по текущему снимку и остаются в своём мире', () => {
  const p = {
    types: { T: { fields: { n: 0, inverse: { calc: '1 / self.n' } } } },
    entities: { x: { type: 'T' } },
  }
  const e = compileProject(p)
  const child = e.fork()
  assert.equal(child.warnings.length, 1)
  child.warnings[0].message = 'мутация'
  assert.deepEqual(child.warnings, e.warnings)
  e.set('x', 'n', 2)
  const next = e.fork()
  const full = compileProject(p, { state: e.save() })
  assert.deepEqual(next.warnings, full.warnings)
  assert.deepEqual(next.warnings, [])
  assert.equal(child.get('x', 'inverse'), 0)
  assert.equal(next.get('x', 'inverse'), 0.5)
  assert.equal(child.warnings.length, 1)
})
