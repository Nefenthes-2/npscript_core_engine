// Локальная микропроверка. Время зависит от машины и нагрузки, поэтому порогов для CI здесь нет.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { compileProject, limits } from '../src/index.js'

const paths = process.argv.slice(2)
if (!paths.length) paths.push('examples/links.json', 'examples/barfight.npscript')
const warmup = 30
const samples = 151

function median(times) {
  return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
}

function measure(file) {
  if (statSync(file).size > limits.fileBytes) throw new Error('Слишком большой файл ' + file)
  const project = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  const engine = compileProject(project, { seed: 175 })
  const original = engine.save()
  const methods = [
    () => compileProject(project, { state: engine.save() }),
    () => engine.fork(),
  ]
  for (const create of methods) assert.deepEqual(create().save(), original)
  const times = [[], []]
  for (let i = 0; i < warmup + samples; i++) {
    // Время создания снимка входит в оба пути. Порядок замеров чередуется.
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now()
      methods[index]()
      const elapsed = performance.now() - start
      if (i >= warmup) times[index].push(elapsed)
    }
  }
  assert.deepEqual(engine.save(), original)
  const [full, fork] = times.map(median)
  const ratio = (full / fork).toFixed(2)
  console.log(file, '· полная сборка', full.toFixed(3), 'мс · fork', fork.toFixed(3), 'мс · ×' + ratio)
}

console.log('NP Script', process.version, '· медиана по', samples, 'парам после', warmup, 'пар прогрева')
for (const path of paths) measure(path)
