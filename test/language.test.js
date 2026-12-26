import test from 'node:test'
import assert from 'node:assert/strict'
import { NPScriptError, parseDice } from '../src/index.js'
import {
  compileExpression,
  compilePredicate,
  compileEffects,
  compileLambda,
  describeLambda,
} from '../src/language/index.js'

const roundTrip = (fn) => compileLambda(JSON.parse(JSON.stringify(describeLambda(fn))))

test('Формулу из текста можно менять в виде дерева независимо от оригинала', () => {
  const calc = compileExpression('10 + self.сила * 2')
  const description = describeLambda(calc)
  assert.deepEqual(description, {
    category: 'expression',
    tree: { '+': [10, { '*': [{ var: 'self.сила' }, 2] }] },
  })
  description.tree['+'][0] = 15
  const vars = { self: { сила: 4 } }
  assert.equal(compileLambda(description)(vars), 23)
  assert.equal(calc(vars), 18)
  assert.equal(roundTrip(compileExpression("'self.сила'"))(), 'self.сила')
})

test('Условие использует только выбранную ветку, строка и число не считаются Boolean', () => {
  const can = roundTrip(compilePredicate('self.owner != null && self.owner.points > 0'))
  assert.equal(can({ self: { owner: null } }), false)
  assert.equal(can({ self: { owner: { points: 1 } } }), true)
  assert.throws(() => compilePredicate('self.name')({ self: { name: 'false' } }), { code: 'TYPE' })
  assert.throws(() => compilePredicate('self.points = 3'), { code: 'SYNTAX' })
  assert.throws(() => compilePredicate("roll('d6') > 3"), { code: 'RANDOM' })
})

test('Список можно отфильтровать и суммировать по полю с захватом внешнего значения', () => {
  const weight = compileExpression('sum(filter(self.items, item => item.packed), x => x.mass * factor)')
  const vars = {
    self: {
      items: [
        { mass: 3, packed: true },
        { mass: 7, packed: false },
        { mass: 2, packed: true },
      ],
    },
    factor: 2,
  }
  assert.equal(weight(vars), 10)
  assert.equal(roundTrip(weight)(vars), 10)
  assert.equal(compileExpression('max_by(self.items, x => x.mass).mass')(vars), 7)
  assert.equal(compileExpression('min_by([], x => x)')(), null)
})

test('Сортировка для списка выбора не меняет исходный порядок', () => {
  const items = Object.freeze([{ price: 5 }, { price: 2 }, { price: 5 }])
  const vars = { items, price: { tea: 3 } }
  assert.deepEqual(compileExpression('map(sort_by(items, x => x.price), y => y.price)')(vars), [2, 5, 5])
  assert.equal(compileExpression("price['tea'] + get(price,'cake',0)")(vars), 3)
  assert.equal(compileExpression('all(items, x => x.price > 0) && any(items, y => y.price <= 2)')(vars), true)
  assert.equal(compileExpression('count(items, x => x.price == 5)')(vars), 2)
})

test('Вычисление констант сохраняет порядок арифметики и ленивость деления', () => {
  const warnings = []
  const total = compileExpression('n == 0 ? 2 + 3 * 4 : clamp(round(17 / n), 1, 7)')
  assert.equal(total.folded, 2)
  assert.equal(total({ n: 0 }, { warn: (...w) => warnings.push(w) }), 14)
  assert.deepEqual(warnings, [])
  assert.equal(total({ n: 2 }), 7)
  assert.equal(compileExpression('2 % 0')({}, { warn: (...w) => warnings.push(w) }), 0)
  assert.equal(warnings.length, 1)
  assert.equal(compileExpression('abs(-1) + ceil(0.1) + floor(1.9) + trunc(-1.9)')(), 2)
})

test('Для ручного броска ведущий получает те же параметры, что и roll в действии', () => {
  for (const [notation, count, sides, bonus] of [
    ['d20', 1, 20, 0],
    ['2d6+1', 2, 6, 1],
    ['3D8-2', 3, 8, -2],
    ['100d1', 100, 1, 0],
  ]) {
    const parsed = parseDice(notation)
    assert.deepEqual(parsed, { count, sides, bonus })
    const effect = compileEffects([`log(roll('${notation}'))`])
    const roll = (spec) => {
      assert.deepEqual(spec, parsed)
      return spec.count + spec.bonus
    }
    assert.deepEqual(effect({}, { roll }).next().value.parts, [count + bonus])
  }
})

test('Ошибочная запись броска даёт диагностику DICE с указанием входного параметра', () => {
  const unsafe = Number.MAX_SAFE_INTEGER + 1
  const invalid = [null, 6, '', '0d6', '101d6', 'd0', '2d6+', '1d6+1d4', `d${unsafe}`, `d6-${unsafe}`]
  for (const notation of invalid) {
    assert.throws(
      () => parseDice(notation),
      (error) => error instanceof NPScriptError && error.code === 'DICE' && error.path === 'notation',
    )
  }
})

test('Один бросок в let и последовательное чтение уже изменённого значения', () => {
  const fn = compileEffects([
    {
      let: { n: "roll('1d6')", label: "'итог'" },
      do: [{ if: 'n >= 3', then: ['self.points += n'] }, 'log(label, self.points)'],
    },
  ])
  const self = { points: 1 }
  let rolls = 0
  const plan = roundTrip(fn)(
    { self },
    {
      roll: () => {
        rolls++
        return 4
      },
    },
  )
  const first = plan.next().value
  assert.equal(first.op, 'add')
  assert.equal(self.points, 1)
  self.points += first.value
  assert.deepEqual(plan.next().value.parts, ['итог', 5])
  assert.equal(rolls, 1)
  assert.ok(plan.next().done)
  assert.throws(() => compileEffects(['self.points+1']), { code: 'EFFECT' })
})

test('Опечатка в пути или синтаксисе видна до выполнения действия', () => {
  assert.throws(
    () => compileExpression('self.points +'),
    (err) => err.code === 'SYNTAX' && err.position === 13,
  )
  assert.throws(
    () => compileExpression('roun(self.points)'),
    (err) => err.path === '$.roun',
  )
  assert.throws(() => compileExpression('clamp(2, 4)'), { code: 'ARITY' })
  assert.throws(() => compileExpression('sum(items, i.value)'), { code: 'LAMBDA' })
})
