import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compileProject } from '../src/index.js'

test('Автор переносит все три категории из редактора в проект вместе со строковыми литералами', () => {
  const project = {
    types: {
      Ticket: {
        fields: { label: { type: 'String', calc: "'entry'" }, uses: 1 },
        actions: {
          Show: {
            when: 'self.uses > 0',
            do: [{ let: { caption: "'self.label'" }, do: ['log(caption, self.label)', 'self.uses -= 1'] }],
          },
        },
      },
    },
    entities: { id: { type: 'Ticket' } },
  }
  const engine = compileProject(project)
  const type = project.types.Ticket
  type.fields.label.calc = engine.lambda('types.Ticket.fields.label.calc')
  type.actions.Show.when = engine.lambda('types.Ticket.actions.Show.when')
  type.actions.Show.do = engine.lambda('types.Ticket.actions.Show.do')
  const saved = JSON.parse(JSON.stringify(project))
  const copy = compileProject(saved)
  assert.deepEqual(copy.run('id', 'Show').log, ['self.label entry'])
  assert.equal(copy.check('id', 'Show').code, 'WHEN')
  type.actions.Show.when = type.actions.Show.do
  assert.throws(() => engine.reload(project), { code: 'CATEGORY' })
})

test('Поиск и изъятие структур из списка после обмена через JSON', () => {
  const project = {
    structs: { Token: { name: 'String', value: 'Number' } },
    types: {
      Pouch: {
        fields: {
          tokens: {
            type: 'List<Token>',
            default: [
              { name: 'a', value: 1 },
              { name: 'a', value: 1 },
            ],
          },
        },
        actions: {
          Spend: {
            params: { token: 'Token' },
            when: 'has(self.tokens, token)',
            do: ['take(self.tokens, token)'],
          },
        },
      },
    },
    entities: { bag: { type: 'Pouch' } },
  }
  const engine = compileProject(project)
  const token = JSON.parse(JSON.stringify(engine.get('bag', 'tokens')[0]))
  engine.run('bag', 'Spend', { token })
  assert.deepEqual(engine.get('bag', 'tokens'), [token])
  engine.run('bag', 'Spend', { token })
  assert.equal(engine.check('bag', 'Spend', { token }).code, 'WHEN')
})

test('Опубликованный пример с русскими именами работает как написано', () => {
  const project = JSON.parse(readFileSync(new URL('../examples/links.json', import.meta.url), 'utf8'))
  const engine = compileProject(project)
  assert.equal(engine.get('карта', 'уровень'), 20)
  engine.set('карта', 'owner', 'б')
  engine.apply('б', 'Удвоение')
  engine.apply('б', 'Бонус')
  assert.deepEqual(engine.run('б', 'Работа.Показать').log, ['Уровень 50'])
  engine.remove('б')
  assert.equal(engine.get('карта', 'уровень'), 0)
})

test('CLI проверяет правила из файла и показывает, куда указывает потерянная ссылка', () => {
  const run = (args) =>
    spawnSync(process.execPath, ['bin/check.js', ...args], {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      encoding: 'utf8',
    })
  const valid = run(['examples/links.json'])
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /NP Script OK/)
  const invalid = run(['test/fixtures/missing-owner.json', '--details'])
  assert.equal(invalid.status, 1, invalid.stderr)
  const report = JSON.parse(invalid.stderr)
  assert.equal(report.code, 'MISSING_REF')
  assert.equal(report.path, 'entities.key.relations.owner')
  assert.equal(report.trace.at(-1), 'previous')
})
