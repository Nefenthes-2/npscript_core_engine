import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileProject, describeProject } from '../src/index.js'

function workshop() {
  const project = JSON.parse(readFileSync(new URL('../examples/links.json', import.meta.url), 'utf8'))
  project.types.Мастер.actions = {
    'Группа.Собрать': { params: { кто: 'List<EntityRef<Мастер>>', запас: 'Number?' }, do: [] },
    Скрыть: { do: [] },
  }
  project.types.Мастер.statuses.Бонус.grants = { Проверка: { params: { ключ: 'Пропуск' }, do: [] } }
  project.types.Мастер.statuses.Бонус.on_tick = ["log('Бонус', stacks)"]
  project.types.Мастер.statuses.Бонус.triggers = { Наблюдать: { event: 'шум', do: [] } }
  project.types.Наставник = {
    extends: 'Мастер',
    fields: { энергия: { max: 'self.опыт' }, старт: { constant: true, calc: 'self.опыт' } },
    actions: { Скрыть: null },
  }
  project.types.Карта = { extends: 'Пропуск' }
  project.entities.а.type = 'Наставник'
  project.entities.карта.type = 'Карта'
  return project
}

test('Схема без запуска перечисляет унаследованные поля, пути ограничений и полные метки действий', () => {
  const project = workshop()
  const e = compileProject(project)
  const schema = describeProject(project)
  assert.equal(schema.schemaVersion, 1)
  assert.deepEqual(e.schema(), schema)
  assert.deepEqual(JSON.parse(JSON.stringify(schema)), schema)
  project.entities.карта.relations.owner = 'потерянный'
  assert.deepEqual(describeProject(project), schema)
  assert.throws(() => compileProject(project), { code: 'MISSING_REF' })
  const { Мастер, Наставник, Карта } = schema.types
  assert.equal(Мастер.extends, null)
  assert.equal(Наставник.extends, 'Мастер')
  assert.equal(Наставник.abstract, false)
  assert.equal(Наставник.fields.опыт.declaredIn, 'Мастер')
  const energy = Наставник.fields.энергия
  assert.deepEqual([energy.default, energy.min, energy.max], [3, 0, 'self.опыт'])
  assert.deepEqual(energy.paths, {
    default: 'types.Мастер.fields.энергия.default',
    min: 'types.Мастер.fields.энергия.min',
    max: 'types.Наставник.fields.энергия.max',
  })
  assert.equal(energy.writable, true)
  assert.equal(energy.required, false)
  assert.equal(Наставник.fields.старт.computed, true)
  assert.equal(Наставник.fields.старт.constant, true)
  assert.equal(Наставник.fields.старт.writable, false)
  assert.equal(Наставник.actions.Скрыть, undefined)
  const group = Наставник.actions['Группа.Собрать']
  assert.deepEqual(group.params, { кто: 'List<Мастер>', запас: 'Number?' })
  assert.equal(group.path, 'types.Мастер.actions.Группа.Собрать')
  assert.equal(Карта.fields.owner.type, 'Мастер?')
  assert.equal(Карта.fields.owner.relation, true)
  assert.equal(Карта.fields.owner.path, 'types.Пропуск.relations.owner')
  assert.equal(Карта.grantTo, 'owner')
  const show = Карта.grants['Работа.Показать']
  assert.equal(show.declaredIn, 'Пропуск')
  assert.equal(e.lambda(show.when).category, 'predicate')
  assert.equal(e.lambda(show.do).category, 'effect')
  assert.equal(e.lambda(show.cost.энергия).category, 'expression')
  const bonus = Наставник.statuses.Бонус
  assert.equal(bonus.duration, 2)
  assert.equal(bonus.priority, 10)
  assert.equal(bonus.modifiers[0].field, 'опыт')
  assert.equal(bonus.grants.Проверка.params.ключ, 'Пропуск')
  assert.deepEqual(e.source(bonus.handlers.on_tick), ["log('Бонус', stacks)"])
  assert.deepEqual(e.source(bonus.triggers.Наблюдать.do), [])
  assert.deepEqual(schema.functions.рейтинг.params, { мастер: 'Мастер' })
})

test('Описание экземпляра и выдача действий меняются с владельцем, схема остаётся независимой', () => {
  const p = workshop()
  const e = compileProject(p)
  const initial = e.schema()
  const available = (id, name = 'Работа.Показать') => e.actions(id).find((a) => a.name === name)
  assert.equal(initial.types.Наставник.actions['Работа.Показать'], undefined)
  assert.deepEqual(available('а').via, { source: 'карта' })
  assert.equal(available('б'), undefined)
  e.apply('а', 'Бонус')
  assert.deepEqual(available('а', 'Проверка').via, { status: 'Бонус' })
  e.set('карта', 'owner', 'б')
  assert.equal(available('а'), undefined)
  assert.equal(available('б').via.source, 'карта')
  assert.deepEqual(e.describe('карта', 'уровень').inputs, ['карта.owner', 'б.опыт'])
  e.remove('б', { replaceWith: 'а' })
  assert.equal(available('а').via.source, 'карта')
  e.remove('карта')
  assert.equal(available('а'), undefined)
  assert.deepEqual(e.schema(), initial)
  initial.types.Наставник.fields.энергия.min = 123
  initial.types.Наставник.actions['Группа.Собрать'].params.кто = 'Number'
  assert.deepEqual(e.schema(), describeProject(p))
})

test('В абстрактном типе видны обязательные поля, ссылки и пользовательские типы без экземпляров', () => {
  const { types, structs, enums } = describeProject({
    enums: { Kind: ['Free', 'Busy'] },
    structs: { Label: { text: 'String' } },
    types: {
      Base: { abstract: true, fields: { label: { type: 'Label' }, mode: { type: 'Kind' } } },
      Item: { extends: 'Base', relations: { owner: 'Base', peers: 'List<Base>' } },
    },
  })
  assert.equal(types.Base.abstract, true)
  assert.equal(types.Item.fields.label.required, true)
  assert.equal(types.Item.fields.owner.required, true)
  assert.equal(types.Item.fields.peers.required, false)
  assert.deepEqual(structs, { Label: { text: 'String' } })
  assert.deepEqual(enums.Kind, ['Free', 'Busy'])
})

test('Путь отказа указывает на реальное объявление, даже если формула перенесена без смены текста', () => {
  const p = workshop()
  p.types.Мастер.actions.Ожидать = { when: 'self.опыт < 0', do: [] }
  const e = compileProject(p)
  const child = 'types.Наставник.actions.Ожидать.when'
  const parent = 'types.Мастер.actions.Ожидать.when'
  assert.equal(e.check('а', 'Ожидать').path, parent)
  assert.deepEqual(e.lambda(child), e.lambda(parent))
  p.types.Наставник.actions.Ожидать = structuredClone(p.types.Мастер.actions.Ожидать)
  e.reload(p)
  assert.equal(e.check('а', 'Ожидать').path, child)
  assert.equal(e.schema().types.Наставник.actions.Ожидать.when, child)
  assert.equal(e.check('а', 'Группа.Собрать').path, 'types.Мастер.actions.Группа.Собрать.params.кто')
})
