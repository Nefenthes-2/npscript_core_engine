import test from 'node:test'
import assert from 'node:assert/strict'
import { compileProgram } from '../src/compiler/program.js'

function sample() {
  return {
    functions: { price: { params: { size: 'Number' }, calc: 'size * 2' } },
    types: {
      Container: {
        fields: { size: 2, capacity: { calc: 'self.size * 3' }, cost: { calc: 'price(self.size)' } },
        actions: { Grow: { when: 'self.size < 10', do: ['self.size += 1'] } },
      },
      Crate: { extends: 'Container', fields: { size: 4, color: 'brown' } },
      Tag: { relations: { parent: 'Container' }, fields: { value: { calc: 'self.parent.cost' } } },
    },
  }
}

test('Вариант контейнера сохраняет слоты родителя при добавлении полей', () => {
  const { model } = compileProgram(sample())
  assert.equal(
    model.types.get('Container').fields.get('size').slot,
    model.types.get('Crate').fields.get('size').slot,
  )
  assert.equal(model.types.get('Crate').fields.get('size').options.default, 4)
  assert.equal(model.types.get('Tag').fields.get('value').calc.category, 'expression')
  assert.equal(model.types.get('Crate').actions.get('Grow').when.category, 'predicate')
  assert.equal(model.types.get('Crate').actions.get('Grow').effect.category, 'effect')
})

test('Уточнение функции заменяет только её код, повторное использование подтверждено по ссылке', () => {
  const raw = sample()
  const a = compileProgram(raw)
  raw.functions.price.calc = 'size * 4'
  const b = compileProgram(raw, a)
  assert.deepEqual(b.report.compiled, ['functions.price.calc'])
  assert.equal(
    a.model.types.get('Container').fields.get('cost').calc,
    b.model.types.get('Container').fields.get('cost').calc,
  )
  assert.notEqual(a.model.functions.get('price').run, b.model.functions.get('price').run)
  raw.types.Tag.fields.value.calc = 'self.parent.cost * 2'
  assert.deepEqual(compileProgram(raw, b).report.compiled, ['types.Tag.fields.value.calc'])
})

test('Изменение раскладки цели требует пересвязать зависимый код, новая независимая сущность нет', () => {
  const raw = sample()
  const a = compileProgram(raw)
  raw.types.Other = { fields: { n: 2 } }
  assert.deepEqual(compileProgram(raw, a).report.compiled, [])
  raw.types.Container.fields = { serial: 0, ...raw.types.Container.fields }
  const b = compileProgram(raw, a)
  assert.ok(b.report.compiled.includes('types.Tag.fields.value.calc'))
  assert.ok(b.report.reused.includes('functions.price.calc'))
  delete raw.types.Container.fields.cost
  assert.throws(
    () => compileProgram(raw, b),
    (e) => e.code === 'FIELD' && e.path.includes('Tag.fields.value.calc'),
  )
})

test('Изменение сигнатуры и неверный аргумент видны в вызывающей формуле', () => {
  const raw = sample()
  const a = compileProgram(raw)
  raw.functions.price.params = { size: 'Number', rate: 'Number' }
  assert.throws(
    () => compileProgram(raw, a),
    (e) => e.code === 'ARITY' && e.path.includes('cost.calc.price'),
  )
  raw.functions.price.params = { size: 'String' }
  raw.functions.price.calc = '1'
  assert.throws(
    () => compileProgram(raw, a),
    (e) => e.code === 'TYPE' && e.path.includes('cost.calc.price'),
  )
})

test('Циклы расчёта, вызовов и наследования имеют отдельный путь и короткую цепочку', () => {
  const raw = sample()
  raw.types.Container.fields.cost.calc = 'self.capacity'
  raw.types.Container.fields.capacity.calc = 'self.cost'
  assert.throws(
    () => compileProgram(raw),
    (e) => e.code === 'CYCLE' && e.trace.join(' ') === 'capacity cost capacity',
  )
  const second = sample()
  second.functions.price.calc = 'price(size)'
  assert.throws(
    () => compileProgram(second),
    (e) => e.path === 'functions.price' && e.trace.length === 2,
  )
  const third = sample()
  third.types.Container.extends = 'Crate'
  assert.throws(
    () => compileProgram(third),
    (e) => e.path === 'types.Container.extends',
  )
})

test('Нельзя записать в формулу, выдать неизвестный статус или задать нечисловой приоритет', () => {
  const raw = sample()
  const action = raw.types.Container.actions.Grow
  action.do = ['self.capacity = 22']
  assert.throws(() => compileProgram(raw), { code: 'ASSIGN' })
  action.do = ["apply(self,'missing')"]
  assert.throws(() => compileProgram(raw), { code: 'STATUS' })
  action.do = []
  raw.priorities = { first: 'early' }
  assert.throws(
    () => compileProgram(raw),
    (e) => e.code === 'PRIORITY' && e.path === 'priorities.first',
  )
})
