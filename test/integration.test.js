import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { compileProject, createTurns, commands, operators } from '../src/index.js'

test('Правка из редактора в сохранённой сессии и отказ от несовместимой схемы не обнуляют срок статуса', () => {
  const project = JSON.parse(readFileSync(new URL('../examples/links.json', import.meta.url), 'utf8'))
  const engine = compileProject(project)
  engine.apply('а', 'Удвоение')
  engine.apply('а', 'Бонус')
  const turns = createTurns(engine, ['а', 'б'])
  turns.run('Работа.Показать')
  turns.next({ tick: true })
  const state = JSON.parse(JSON.stringify(engine.save()))
  const restored = compileProject(project, { state })
  assert.equal(restored.get('а', 'энергия'), 2)
  assert.equal(restored.get('карта', 'уровень'), 42)

  const edited = restored.lambda('functions.рейтинг.calc')
  edited.tree['+'][0] = 11
  project.functions.рейтинг.calc = edited
  const report = restored.reload(project)
  assert.deepEqual(report.compiled, ['functions.рейтинг.calc'])
  assert.equal(restored.get('карта', 'уровень'), 43)

  const snapshot = restored.save()
  const incompatible = structuredClone(project)
  incompatible.types.Мастер.fields.новое = { type: 'String' }
  assert.throws(() => restored.reload(incompatible), { code: 'REQUIRED' })
  assert.deepEqual(restored.save(), snapshot)
  restored.tick('а')
  assert.equal(restored.get('карта', 'уровень'), 31)
  restored.set('карта', 'owner', 'б')
  assert.equal(restored.check('а', 'Работа.Показать').ok, false)
  assert.equal(restored.check('б', 'Работа.Показать').ok, true)
})

test('Полные проекты в руководстве компилируются, команды и операторы имеют записи в справочнике', () => {
  const folder = new URL('../docs/', import.meta.url)
  for (const name of readdirSync(folder).filter((n) => n.endsWith('.md'))) {
    const text = readFileSync(new URL(name, folder), 'utf8')
    for (const match of text.matchAll(/^\x60{3}json\r?\n([\s\S]*?)^\x60{3}/gm)) {
      const sample = JSON.parse(match[1])
      if (sample.types) assert.doesNotThrow(() => compileProject(sample), name)
    }
  }
  for (const [name, names] of [
    ['operators.md', operators],
    ['effects.md', commands],
  ]) {
    const doc = readFileSync(new URL(name, folder), 'utf8')
    for (const op of names) {
      assert.ok(doc.includes('\x60' + op + '\x60') || doc.includes('\x60' + op + '('), name + ' — ' + op)
    }
  }
})
