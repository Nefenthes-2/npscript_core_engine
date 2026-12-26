import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  compileProject,
  compileLambda,
  parseLambda,
  formatLambda,
  diagnostic,
} from '../src/index.js'

test('Правка числа в форме с выборкой и ссылкой совпадает с правкой текста и сохраняет исходник', () => {
  const original = ' ( 2 + sum(filter(self.team, p => p.ready), t => t.rank) ) * self.owner.rank  '
  const path = 'types.Group.fields.score.calc'
  const project = {
    types: {
      Actor: { fields: { rank: 3, ready: true } },
      Group: {
        relations: { owner: 'Actor', team: 'List<Actor>' },
        fields: { score: { calc: original } },
      },
    },
    entities: {
      a: { type: 'Actor' },
      b: { type: 'Actor', fields: { rank: 4, ready: false } },
      g: { type: 'Group', relations: { owner: 'a', team: ['a', 'b'] } },
    },
  }
  const engine = compileProject(project)
  assert.equal(engine.get('g', 'score'), 15)
  const form = JSON.parse(JSON.stringify(engine.lambda(path)))
  assert.deepEqual(form, parseLambda('expression', original))
  form.tree['*'][0]['+'][0] = 3
  assert.equal(engine.source(path), original)
  assert.equal(project.types.Group.fields.score.calc, original)
  const other = structuredClone(project)
  other.types.Group.fields.score.calc = original.replace('2', '3')
  const fromText = compileProject(other)
  project.types.Group.fields.score.calc = form
  engine.reload(project)
  assert.equal(engine.get('g', 'score'), 18)
  assert.deepEqual(engine.describe('g', 'score'), fromText.describe('g', 'score'))
  const source = engine.source(path)
  assert.deepEqual(source, form)
  source.tree = 0
  assert.deepEqual(engine.source(path), form)
  const canonical = formatLambda(form)
  assert.deepEqual(parseLambda('expression', canonical), form)
  project.types.Group.fields.score.calc = canonical
  engine.reload(project)
  for (const e of [engine, fromText]) {
    e.set('g', 'owner', 'b')
    e.set('b', 'ready', true)
    assert.equal(e.get('g', 'score'), 40)
    e.remove('b', { replaceWith: 'a' })
    assert.equal(e.get('g', 'score'), 27)
  }
  assert.deepEqual(engine.describe('g', 'score'), fromText.describe('g', 'score'))
})

test('Ошибка текста и цикл сохраняют рабочее правило, путь, позицию и полную цепочку', () => {
  const path = 'types.Unit.fields.hi.calc'
  const p = {
    types: { Unit: { fields: { x: 2, hi: { calc: 'self.x  +  3' }, lo: { calc: 'self.hi - 1' } } } },
    entities: { u: { type: 'Unit' } },
  }
  const e = compileProject(p)
  const before = e.save()
  const old = e.lambda(path)
  const field = p.types.Unit.fields.hi
  field.calc = 'self.x +'
  assert.throws(() => e.reload(p), (error) => {
    const details = JSON.parse(diagnostic(error, true))
    assert.equal(details.code, 'SYNTAX')
    assert.equal(details.position, field.calc.length)
    assert.equal(details.path, path)
    assert.ok(diagnostic(error).includes('символ'))
    return true
  })
  assert.equal(e.source(path), 'self.x  +  3')
  field.calc = 'self.lo + 1'
  assert.throws(() => e.reload(p), (error) => {
    assert.equal(error.code, 'CYCLE')
    assert.equal(error.path, 'types.Unit.fields.hi')
    assert.deepEqual(error.trace, ['hi', 'lo', 'hi'])
    return true
  })
  assert.deepEqual(e.save(), before)
  assert.deepEqual(e.lambda(path), old)
  e.set('u', 'x', 7)
  assert.equal(e.get('u', 'hi'), 10)
})

test('В обе стороны проходят три категории всех единиц из мастерской и Barfight версии 0.1.0', () => {
  const categories = new Set()
  for (const file of ['links.json', 'barfight.npscript']) {
    const p = JSON.parse(readFileSync(new URL('../examples/' + file, import.meta.url), 'utf8'))
    const e = compileProject(p)
    for (const path of e.build.compiled) {
      const description = e.lambda(path)
      const { category } = description
      categories.add(category)
      const source = e.source(path)
      assert.deepEqual(parseLambda(category, source), description, path)
      assert.deepEqual(parseLambda(category, description), description, path)
      assert.deepEqual(parseLambda(category, formatLambda(description)), description, path)
      assert.deepEqual(e.source(path), source)
    }
  }
  assert.deepEqual([...categories].sort(), ['effect', 'expression', 'predicate'])
})

test('Скобки, дроби, строковые литералы и вложенные команды не меняют смысл после обмена', () => {
  for (const s of [
    'x - (y - z)', 'x / (y * z)', '(x > 0 ? y : z) + x', '!(x == y || y >= z)',
    'x ? y ? 1 : 2 : 3', '1e-8 + 1e24', 'a[0].price', "['a', 'b', 'c']",
    "get(prices, 'tea', 0)", "items.count(x => x.active)", String.raw`'a\'b\\c'`,
  ]) {
    const ast = parseLambda('expression', s)
    assert.deepEqual(parseLambda('expression', formatLambda(ast)), ast, s)
  }
  const program = [
    { let: { label: "'self.x'" }, do: [
      { for_each: 'items', as: 'i', do: [
        { if: 'i > 0', then: ['self.x *= i', 'log(label)'], else: ['self.x -= 1'] },
      ] },
    ] },
  ]
  const ast = parseLambda('effect', program)
  const restored = parseLambda('effect', formatLambda(ast))
  assert.deepEqual(restored, ast)
  const commands = [...compileLambda(restored)({ items: [2, 0], self: { x: 5 } })]
  assert.deepEqual(commands.map((c) => c.op), ['set', 'log', 'sub'])
  assert.equal(commands[0].value, 10)
  assert.deepEqual(commands[1].parts, ['self.x'])
  assert.throws(() => formatLambda({ category: 'expression', tree: { '+': [1, 2, 3] } }), { code: 'FORMAT' })
})
