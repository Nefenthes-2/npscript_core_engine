import { fail } from './errors.js'
import { compilation, compileValue } from './expression.js'
import { compileBlock } from './effects.js'

export { NPScriptError, diagnostic } from './errors.js'
export { parseExpression, parseStatement } from './parser.js'
export { operators } from './operators.js'
export { commands } from './effects.js'

function standalone(category, source, tree = false) {
  if (!['expression', 'predicate', 'effect'].includes(category))
    fail('CATEGORY', '$', 'неизвестная категория функции')
  const state = compilation(undefined, { open: true, random: category === 'effect' })
  const options = { state, env: new Map(), path: '$', tree, predicate: category === 'predicate' }
  const fn = category === 'effect' ? compileBlock(source, options) : compileValue(source, options)
  const run = (vars = {}, runtime = {}) => fn({ ...runtime, vars })
  return Object.assign(run, { category, tree: fn.tree, folded: state.folded })
}

export const compileExpression = (source) => standalone('expression', source)
export const compilePredicate = (source) => standalone('predicate', source)
export const compileEffects = (source) => standalone('effect', source)
export const describeLambda = (fn) => ({ category: fn.category, tree: structuredClone(fn.tree) })
export const compileLambda = (description) =>
  standalone(description?.category, structuredClone(description?.tree), true)
