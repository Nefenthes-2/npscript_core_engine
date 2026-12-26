import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileProject,
  compileExpression,
  compileEffects,
  compileLambda,
  describeProject,
  parseExpression,
  limits,
  NPScriptError,
} from '../src/index.js'

function workload() {
  const values = Array.from({ length: 32 }, (_, i) => i)
  const nested = 'sum(self.values, x => sum(self.values, y => x * y))'
  return {
    types: {
      Master: { fields: { rank: 3 } },
      Tool: {
        fields: {
          charge: 4,
          roll: 0,
          values: { type: 'List<Number>', default: values },
          power: { calc: 'self.owner.rank * 2' },
        },
        relations: { owner: 'Master' },
        grantTo: 'owner',
        grants: { Use: { do: ['log(source.power)'] } },
        statuses: { Boost: { duration: 2, modifiers: [{ field: 'power', add: 2 }] } },
        actions: {
          Try: {
            params: { target: 'Master' },
            cost: { charge: 2 },
            do: [
              "self.roll = roll('d20')",
              'self.owner = target',
              "apply(self, 'Boost')",
              'self.charge += ' + nested,
            ],
          },
          Probe: { when: nested + ' > 0', do: [] },
          Empty: {
            do: [
              'self.charge -= 1',
              { for_each: 'self.values', as: 'x', do: [{ for_each: 'self.values', as: 'y', do: [] }] },
            ],
          },
          Roll: { do: ["self.roll = roll('d20')"] },
        },
      },
    },
    entities: {
      a: { type: 'Master' },
      b: { type: 'Master', fields: { rank: 4 } },
      tool: { type: 'Tool', relations: { owner: 'a' } },
    },
  }
}

test('Превышение бюджета после цены, броска, смены владельца и статуса возвращает и подписки', () => {
  const project = workload()
  const e = compileProject(project, { seed: 175, maxEvaluations: 250 })
  const before = e.save()
  const power = e.describe('tool', 'power')
  assert.throws(
    () => e.run('tool', 'Try', { target: 'b' }),
    (error) => error.code === 'LIMIT' && error.path.includes('Try.do[3]'),
  )
  assert.deepEqual(e.save(), before)
  assert.deepEqual(e.describe('tool', 'power'), power)
  assert.equal(e.actions('a')[0].via.source, 'tool')
  assert.deepEqual(e.actions('b'), [])
  const control = compileProject(project, { state: before })
  assert.deepEqual(e.run('tool', 'Roll'), control.run('tool', 'Roll'))
  e.set('a', 'rank', 7)
  assert.equal(e.get('tool', 'power'), 14)
  assert.equal(e.set('b', 'rank', 9).recomputed.includes('tool.power'), false)
  assert.doesNotThrow(() => control.run('tool', 'Try', { target: 'b' }))
})

test('Условия, пустые циклы и повторные вызовы получают отдельные бюджеты даже после reload', () => {
  const project = workload()
  const e = compileProject(project, { maxEvaluations: 250 })
  const before = e.save()
  e.reload(project)
  assert.equal(e.check('tool', 'Probe').code, 'LIMIT')
  assert.throws(() => e.run('tool', 'Empty'), { code: 'LIMIT' })
  assert.deepEqual(e.save(), before)
  for (let i = 0; i < 50; i++) assert.equal(e.check('tool', 'Roll').ok, true)
  for (const n of [0, -1, 0.1, Infinity]) {
    assert.throws(() => compileProject(project, { maxEvaluations: n }), { code: 'LIMIT' })
  }
})

test('Отдельное вычисление ограничивает разворачивание списков и ленивые циклы', () => {
  const values = Array.from({ length: 100 }, (_, i) => i)
  const opts = { maxEvaluations: 500 }
  const calc = compileExpression('map(values, x => values)')
  assert.throws(() => calc({ values }, opts), { code: 'LIMIT' })
  const report = compileEffects(['log(map(values, x => values))'])
  assert.throws(() => report({ values }, opts).next(), { code: 'LIMIT' })
  assert.equal(compileExpression('true ? 1 : sum(values)')({ values }, { maxEvaluations: 2 }), 1)
  const plan = compileEffects([
    { for_each: 'values', as: 'x', do: [{ for_each: 'values', as: 'y', do: [] }] },
  ])
  assert.throws(() => [...plan({ values }, opts)], { code: 'LIMIT' })
})

test('Глубокий текст, дерево, тип и цепочка наследования отклоняются до переполнения стека', () => {
  const tooDeep = limits.depth + 1
  for (const input of [
    '('.repeat(tooDeep) + '1' + ')'.repeat(tooDeep),
    '!'.repeat(tooDeep) + 'true',
    '1 + '.repeat(tooDeep) + '1',
    ' '.repeat(limits.formula) + '1',
    '[' + '1,'.repeat(limits.tokens / 2) + '1]',
  ]) {
    assert.throws(() => parseExpression(input), { code: 'LIMIT' })
  }
  let tree = 1
  for (let i = 0; i < 5000; i++) tree = { abs: [tree] }
  assert.throws(() => compileLambda({ category: 'expression', tree }), { code: 'LIMIT' })
  const type = 'List<'.repeat(tooDeep) + 'Number' + '>'.repeat(tooDeep)
  assert.throws(() => describeProject({ types: { T: { fields: { x: { type } } } } }), { code: 'LIMIT' })
  const types = { T0: {} }
  for (let i = 1; i < tooDeep; i++) types['T' + i] = { extends: 'T' + (i - 1) }
  assert.throws(() => describeProject({ types }), { code: 'LIMIT' })
  assert.throws(() => describeProject({ types: Object.fromEntries(Object.entries(types).reverse()) }), {
    code: 'LIMIT',
  })
})

test('Большая загрузка, вставка, событие и изменение не портят рабочую сборку', () => {
  const e = compileProject(workload())
  const state = e.save()
  const huge = 'x'.repeat(limits.characters + 1)
  assert.throws(() => e.reload({ types: {}, name: huge }), { code: 'LIMIT' })
  assert.throws(() => e.insert({ x: { type: 'Tool', fields: { text: huge } } }), { code: 'LIMIT' })
  assert.throws(() => e.emit('a', 'ping', huge), { code: 'LIMIT' })
  assert.throws(() => e.set('tool', 'values', Array(limits.nodes).fill(1)), { code: 'LIMIT' })
  assert.equal(e.check('tool', 'Try', { target: huge }).code, 'LIMIT')
  assert.deepEqual(e.save(), state)
  assert.equal(e.run('a', 'Use').log[0], '6')
})

test('Строки документа не исполняют JS, объекты с кодом отклоняются до клонирования', () => {
  let called = false
  const get = () => { called = true }
  assert.throws(() => compileProject({ types: {}, name: get }), NPScriptError)
  assert.throws(() => describeProject(Object.defineProperty({}, 'types', { get, enumerable: true })), {
    code: 'TYPE',
  })
  assert.equal(called, false)
  for (const calc of ['eval("1")', 'process.exit()', "self.constructor('1')", "import('node:fs')"]) {
    assert.throws(() => describeProject({ types: { T: { fields: { x: { calc } } } } }), NPScriptError)
  }
  const value = 'process.exit()'
  const e = compileProject({ types: { T: { fields: { value } } }, entities: { x: { type: 'T' } } })
  assert.equal(e.get('x', 'value'), value)
})

test('Большая суммарная глубина коротких функций останавливается диагностикой LIMIT', () => {
  const functions = {}
  for (let i = 0; i < 80; i++) {
    const call = i ? 'f' + (i - 1) + '()' : '0'
    functions['f' + i] = { calc: '1+('.repeat(36) + call + ')'.repeat(36) }
  }
  const p = {
    functions,
    types: { T: { fields: { n: 1 }, actions: { Big: { do: ['self.n = 3', 'self.n = f79()'] } } } },
    entities: { x: { type: 'T' } },
  }
  const e = compileProject(p)
  assert.throws(() => e.run('x', 'Big'), { code: 'LIMIT' })
  assert.equal(e.get('x', 'n'), 1)
})

test('Ошибки формы JSON не пробрасывают TypeError и не оставляют первую правку из пакета', () => {
  const e = compileProject(workload())
  const bad = { toString: null }
  assert.throws(() => e.update([{ id: 'a', field: 'rank', value: 9 }, null]), { code: 'SHAPE' })
  assert.throws(() => e.set('a', 'rank', bad), { code: 'TYPE' })
  assert.throws(() => e.set('tool', 'owner', bad), { code: 'MISSING_REF' })
  assert.throws(() => e.insert({ x: { type: bad } }), { code: 'TYPE' })
  assert.equal(e.check('a', bad).code, 'ACTION')
  assert.equal(e.get('a', 'rank'), 3)
})

test('Многократная подсветка действия не накапливает предупреждения в мире', () => {
  const p = workload()
  p.types.Tool.actions.Warning = { when: 'self.roll / 0 == 0', do: [] }
  const e = compileProject(p)
  for (let i = 0; i < 10; i++) assert.equal(e.check('tool', 'Warning').ok, true)
  assert.deepEqual(e.warnings, [])
  assert.equal(e.run('tool', 'Warning').warnings.length, 1)
})

test('Развёрнутые значения по умолчанию и последовательные вставки не переполняют будущий снимок', () => {
  const text = 'x'.repeat(Math.floor(limits.characters / 3) + 1)
  const p = {
    types: { T: { fields: { note: text } } },
    entities: { a: { type: 'T' }, b: { type: 'T' } },
  }
  const e = compileProject(p)
  const before = e.save()
  for (let i = 0; i < 2; i++) {
    assert.throws(() => e.insert({ c: { type: 'T' } }), { code: 'LIMIT' })
    assert.deepEqual(e.save(), before)
  }
  e.remove('a')
  e.insert({ c: { type: 'T' } })
  assert.deepEqual(compileProject(p, { state: e.save() }).save(), e.save())
  p.entities.c = { type: 'T' }
  assert.throws(() => compileProject(p), { code: 'LIMIT' })
})

test('Длинный каскад между разными сущностями прерывается по глубине и не расходует броски', () => {
  const count = limits.depth + 5
  const p = {
    types: {
      Relay: {
        fields: { signal: 0 },
        relations: { next: 'Relay' },
        triggers: {
          forward: { event: 'pulse', do: ["self.signal += roll('d6')", "emit(self.next, 'pulse')"] },
          local: { event: 'ping', do: ["self.signal += roll('d6')"] },
        },
      },
    },
    entities: Object.fromEntries(Array.from({ length: count }, (_, i) => [
      'r' + i, { type: 'Relay', relations: { next: 'r' + ((i + 1) % count) } },
    ])),
  }
  const e = compileProject(p)
  const before = e.save()
  assert.throws(() => e.emit('r0', 'pulse'), { code: 'LIMIT' })
  assert.deepEqual(e.save(), before)
  assert.deepEqual(e.emit('r0', 'ping'), compileProject(p).emit('r0', 'ping'))
})

test('Ограничения действуют после раскрытия наследования и пустых структур', () => {
  const fields = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['n' + i, 0]))
  const types = { Parent: { fields } }
  for (let i = 0; i < 200; i++) types['Child' + i] = { extends: 'Parent' }
  assert.throws(() => describeProject({ types }), { code: 'LIMIT' })
  const optional = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['n' + i, 'Number?']))
  const p = {
    structs: { Entry: optional },
    types: { T: { fields: { data: { type: 'List<Entry>' } } } },
    entities: { x: { type: 'T' } },
  }
  const e = compileProject(p, { maxEvaluations: 500 })
  assert.throws(() => e.set('x', 'data', Array.from({ length: 20 }, () => ({}))), { code: 'LIMIT' })
  assert.deepEqual(e.get('x', 'data'), [])
})
