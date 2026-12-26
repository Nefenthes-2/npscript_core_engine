import { fail } from './errors.js'
import { compilation, compileValue } from './expression.js'
import { compileBlock } from './effects.js'
import { budget, validateInput } from './limits.js'
import { dice } from './operators.js'
import { measure } from './types.js'

export { NPScriptError, diagnostic } from './errors.js'
export { parseExpression, parseStatement } from './parser.js'
export { parseLambda, formatLambda } from './authoring.js'
export { operators } from './operators.js'
export { commands } from './effects.js'
export { limits } from './limits.js'

export const parseDice = (notation) => dice(notation, 'notation')

function* checkedCommands(plan, spend) {
  for (const command of plan) {
    const data = command.op === 'log' ? command.parts : command.value
    measure(data, spend, command.path)
    yield command
  }
}

function standalone(category, source, tree = false) {
  if (!['expression', 'predicate', 'effect'].includes(category))
    fail('CATEGORY', '$', 'неизвестная категория функции')
  source = structuredClone(validateInput(source))
  const state = compilation(undefined, { open: true, random: category === 'effect' })
  const options = { state, env: new Map(), path: '$', tree, predicate: category === 'predicate' }
  const fn = category === 'effect' ? compileBlock(source, options) : compileValue(source, options)
  const run = (vars = {}, runtime = {}) => {
    const spend = budget(runtime.maxEvaluations)
    const result = fn({ ...runtime, vars, spend })
    if (category === 'effect') return checkedCommands(result, spend)
    measure(result, spend, '$')
    return result
  }
  return Object.assign(run, { category, tree: fn.tree, folded: state.folded })
}

export const compileExpression = (source) => standalone('expression', source)
export const compilePredicate = (source) => standalone('predicate', source)
export const compileEffects = (source) => standalone('effect', source)
export const describeLambda = (fn) => ({ category: fn.category, tree: structuredClone(fn.tree) })
export function compileLambda(description) {
  validateInput(description)
  return standalone(description?.category, description?.tree, true)
}
