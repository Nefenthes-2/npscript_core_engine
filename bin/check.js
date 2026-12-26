import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { compileProject, diagnostic, limits, NPScriptError } from '../src/index.js'

const help = 'node bin/check.js FILE.npscript|FILE.json [--details] [--out out/error.json]'

function check() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      details: { type: 'boolean' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(help)
  if (positionals.length !== 1) throw new Error(help)
  const [file] = positionals
  try {
    if (statSync(file).size > limits.fileBytes)
      throw new NPScriptError('LIMIT', file, 'размер файла превышает 16 МиБ')
    const source = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const engine = compileProject(source)
    console.log(
      'NP Script OK • ' + engine.ids.length + ' сущн. • ' + engine.build.compiled.length + ' функций',
    )
    for (const { path, message } of engine.warnings) console.warn(path + ' — ' + message)
  } catch (issue) {
    const error =
      issue instanceof NPScriptError
        ? issue
        : new NPScriptError(issue instanceof SyntaxError ? 'JSON' : 'FILE', file, issue.message)
    const details = diagnostic(error, true)
    console.error(values.details ? details : diagnostic(error))
    process.exitCode = 1
    if (values.out) {
      mkdirSync(dirname(values.out), { recursive: true })
      writeFileSync(values.out, details + '\n', { flag: 'wx' })
      console.error('Подробности в ' + values.out)
    }
  }
}

try {
  check()
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
