import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { compileProject, createTurns, NPScriptError } from '../src/index.js'

const project = JSON.parse(readFileSync(new URL('./barfight.npscript', import.meta.url), 'utf8'))
const play = process.argv.includes('--play')
const game = compileProject(project, { seed: play ? Date.now() : 175 })
const fighters = game.get('pub', 'fighters')
const turns = createTurns(game, fighters)
const standing = () => fighters.filter((id) => game.get(id, 'standing'))

function startTurn() {
  game.emit(turns.current, 'turn_start')
  console.log(`Раунд ${turns.round} · ход ${turns.current}`)
}

function show() {
  for (const id of turns.order) {
    const [x, y, hp, ap] = ['x', 'y', 'HP', 'AP'].map((key) => game.get(id, key))
    console.log(`  ${id} (${x},${y})  HP ${hp}  AP ${ap}`)
  }
}

function act(name, args) {
  const { rolls, log, changes } = turns.run(name, args)
  const dice = rolls.map((r) => `d${r.sides}=${r.total}`)
  const updates = changes.map((c) => `${c.id}.${c.field} ${c.before}→${c.after}`)
  console.log([name, ...dice, ...log, ...updates].join(' · '))
}

startTurn()
show()
if (!play) {
  act('Move.Walk', { x: 2, y: 2 })
  act('Move.Walk', { x: 2, y: 3 })
  act('Attack.Punch', { target: 'goblin' })
  turns.next()
  startTurn()
  act('Attack.Bite', { target: 'human' })
  show()
} else {
  const help = 'walk X Y  ·  punch ID  ·  bite ID  ·  end  ·  quit'
  console.log(help)
  const input = createInterface({ input: process.stdin, output: process.stdout })
  input.prompt()
  for await (const line of input) {
    const [command, a, b] = line.trim().split(/\s+/)
    if (command === 'quit') break
    try {
      if (command === 'end') {
        const active = standing()
        if (!active.length) break
        do {
          turns.next()
        } while (!active.includes(turns.current))
        startTurn()
      } else if (command === 'walk') act('Move.Walk', { x: Number(a), y: Number(b) })
      else if (command === 'punch') act('Attack.Punch', { target: a })
      else if (command === 'bite') act('Attack.Bite', { target: a })
      else console.log(help)
    } catch (error) {
      if (!(error instanceof NPScriptError)) throw error
      console.log(error.message)
    }
    show()
    const active = standing()
    if (active.length <= 1) {
      console.log(active.length ? 'На ногах остался ' + active[0] : 'Ничья')
      break
    }
    input.prompt()
  }
}
