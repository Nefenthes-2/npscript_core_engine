import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileProject, createTurns } from '../src/index.js'

const project = JSON.parse(readFileSync(new URL('../examples/barfight.npscript', import.meta.url), 'utf8'))

test('Barfight · два шага, удар, критический укус и восстановление AP на новом ходу', () => {
  const game = compileProject(project, { seed: 175 })
  const turns = createTurns(game, game.get('pub', 'fighters').reverse())
  assert.deepEqual(turns.order, ['human', 'goblin', 'bartender'])
  const punch = () => turns.run('Attack.Punch', { target: 'goblin' })
  assert.throws(punch, { code: 'WHEN' })
  assert.equal(game.get('human', 'AP'), 4)
  turns.run('Move.Walk', { x: 2, y: 2 })
  turns.run('Move.Walk', { x: 2, y: 3 })
  assert.equal(game.get('human', 'AP'), 2)
  assert.equal(punch().rolls[0].total, 4)
  assert.equal(game.get('goblin', 'HP'), 10)
  assert.equal(game.get('human', 'AP'), 0)
  assert.throws(punch, { code: 'COST' })

  turns.next()
  const bite = turns.run('Attack.Bite', { target: 'human' })
  assert.deepEqual(
    bite.rolls.map((r) => r.total),
    [20, 3],
  )
  assert.deepEqual(bite.log, ['Крит!'])
  assert.equal(game.get('human', 'HP'), 10)
  assert.equal(game.get('goblin', 'AP'), 2)
  turns.next()
  assert.equal(game.get(turns.current, 'ATK'), 3)
  assert.ok(game.actions(turns.current).some((a) => a.name === 'Attack.Punch'))
  turns.next()
  game.emit(turns.current, 'turn_start')
  assert.equal(turns.round, 2)
  assert.equal(game.get('human', 'AP'), 4)
  assert.equal(game.get('human', 'HP'), 10)
})

test('Barfight · лужа стоит 2 AP, прыжок, стол и занятая клетка недоступны', () => {
  const game = compileProject(project)
  const walk = (x, y) => game.run('human', 'Move.Walk', { x, y })
  assert.throws(() => walk(2, 3), { code: 'WHEN' })
  walk(1, 2)
  assert.equal(game.get('human', 'AP'), 2)
  walk(2, 3)
  assert.throws(() => walk(3, 3), { code: 'WHEN' })
  assert.throws(() => walk(3, 4), { code: 'WHEN' })
  assert.equal(game.get('human', 'AP'), 1)
  assert.deepEqual(
    ['x', 'y'].map((k) => game.get('human', k)),
    [2, 3],
  )
})

test('Barfight · обычный укус, нокаут и запрет действий при нулевом HP', () => {
  const game = compileProject(project, { seed: 1 })
  game.run('human', 'Move.Walk', { x: 2, y: 2 })
  game.run('human', 'Move.Walk', { x: 2, y: 3 })
  const bite = () => game.run('goblin', 'Attack.Bite', { target: 'human' })
  const first = bite()
  assert.ok(first.rolls[0].total < 20)
  assert.deepEqual(first.log, [])
  assert.equal(game.get('human', 'HP'), 20 - first.rolls[1].total - 2)
  game.set('human', 'HP', 1)
  bite()
  assert.equal(game.get('human', 'HP'), 0)
  assert.equal(game.check('human', 'Attack.Punch', { target: 'goblin' }).code, 'WHEN')
  assert.equal(game.check('human', 'Move.Walk', { x: 2, y: 2 }).code, 'WHEN')
})
