import { fail, fields, identifier, object } from './errors.js'
import { bare, element, expectType } from './types.js'
import { parseEffectTree } from './authoring.js'
import { limits } from './limits.js'
import { arity, asBool } from './operators.js'
import { bindPath, compileValue, expression } from './expression.js'

export const commands = Object.freeze(['set', 'add', 'sub', 'give', 'take', 'apply', 'remove', 'emit', 'log'])

export function writable(ref, env, state, path) {
  if (typeof ref !== 'string' || !ref.includes('.')) fail('ASSIGN', path, 'ожидался путь вида self.value')
  if (ref.length > limits.formula) fail('LIMIT', path, 'слишком длинный путь')
  const parts = ref.split('.'),
    name = identifier(parts.pop(), path)
  const owner = bindPath(parts.join('.'), env, state, path)
  const type = bare(owner.type)
  state.touched.add(type)
  const def = state.model.types.get(type)?.fields.get(name)
  if (!state.open && !def) fail('ASSIGN', path, 'у ' + type + ' нет поля "' + name + '"')
  if (def?.calc !== undefined) fail('ASSIGN', path, 'нельзя присвоить значение вычисляемому полю ' + ref)
  return { owner: owner.run, slot: def?.slot, name, type: def?.type ?? 'Any' }
}

function simple(tree, env, state, path) {
  const keys = Object.keys(tree),
    op = keys[0]
  if (keys.length !== 1 || !commands.includes(op))
    fail('EFFECT', path, 'нужна команда изменения, получено ' + op)
  const args = tree[op],
    at = path + '.' + op
  const expr = (i) => expression(args[i], env, state, at + '[' + i + ']')
  if (['set', 'add', 'sub', 'give', 'take'].includes(op)) {
    arity(args, 2, 2, at)
    if (Object.keys(object(args[0], at)).length !== 1) fail('ASSIGN', at, 'ожидался узел var')
    const { owner, slot, name, type } = writable(args[0].var, env, state, at + '[0]')
    const amount = expr(1)
    if (op === 'add' || op === 'sub') expectType('Number', type, state.model, at)
    let targetType = type
    if (op === 'take' || op === 'give') {
      if (type !== 'Any' && !/^(List|Set)</.test(type)) fail('TYPE', at, 'нужен List или Set')
      targetType = type === 'Any' ? 'Any' : element(type)
    }
    expectType(targetType, amount.type, state.model, at + '[1]')
    return (ctx) => ({ op, owner: owner(ctx), slot, name, value: amount.run(ctx), path: at })
  }
  if (op === 'log') {
    arity(args, 1, Infinity, at)
    const parts = args.map((_, i) => expr(i))
    return (ctx) => ({ op, parts: parts.map((p) => p.run(ctx)), path: at })
  }
  arity(args, 2, op === 'remove' ? 2 : 3, at)
  const target = expr(0),
    type = bare(target.type)
  if (!state.open && !state.model.types.has(type)) fail('TYPE', at, 'нужна ссылка на сущность')
  state.touched.add(type)
  const name = identifier(args[1], at + '[1]')
  if (op !== 'emit' && !state.open && !state.model.types.get(type).statusNames.has(name)) {
    fail('STATUS', at, 'неизвестный статус ' + name + ' для ' + type)
  }
  const value = args.length === 3 ? expr(2) : null
  if (value && op === 'apply') expectType('Number', value.type, state.model, at)
  return (ctx) => ({ op, owner: target.run(ctx), name, value: value ? value.run(ctx) : null, path: at })
}

function block(list, env, state, path) {
  if (!Array.isArray(list)) fail('SHAPE', path, 'do должен быть списком команд')
  const steps = list.map((input, i) => {
    const at = path + '[' + i + ']'
    const node = object(input, at)
    const value = (source, key, local = env, predicate = false) => {
      const inner = { ...state, random: !predicate }
      const fn = compileValue(source, { env: local, state: inner, tree: true, path: at + '.' + key, predicate })
      state.folded = inner.folded
      return fn
    }
    if (Object.hasOwn(node, 'if')) {
      fields(node, ['if', 'then', 'else'], at)
      const condition = value(node.if, 'if', env, true)
      const yes = block(node.then, env, state, at + '.then')
      const no = block(node.else ?? [], env, state, at + '.else')
      return {
        tree: { if: condition.tree, then: yes.tree, else: no.tree },
        run: (ctx) => (asBool(condition(ctx), at) ? yes : no).run(ctx),
      }
    }
    if (Object.hasOwn(node, 'let')) {
      fields(node, ['let', 'do'], at)
      const inner = new Map(env)
      const bindings = Object.entries(object(node.let, at + '.let')).map(([name, source]) => {
        identifier(name, at + '.let')
        if (inner.has(name)) fail('NAME', at, 'имя занято: ' + name)
        const fn = value(source, 'let.' + name, inner)
        inner.set(name, fn.type)
        return [name, fn]
      })
      const body = block(node.do, inner, state, at + '.do')
      return {
        tree: { let: Object.fromEntries(bindings.map(([k, f]) => [k, f.tree])), do: body.tree },
        run(ctx) {
          ctx.spend(at, Object.keys(ctx.vars).length)
          const local = { ...ctx, vars: { ...ctx.vars } }
          for (const [k, f] of bindings) {
            ctx.spend(f.path)
            local.vars[k] = f(local)
          }
          return body.run(local)
        },
      }
    }
    if (Object.hasOwn(node, 'for_each')) {
      fields(node, ['for_each', 'as', 'do'], at)
      const name = identifier(node.as, at + '.as')
      if (env.has(name)) fail('NAME', at, 'имя занято: ' + name)
      const source = value(node.for_each, 'for_each')
      if (source.type !== 'Any' && !/^(List|Set)</.test(source.type)) fail('TYPE', at, 'нужна коллекция')
      const inner = new Map(env).set(name, source.type === 'Any' ? 'Any' : element(source.type))
      const body = block(node.do, inner, state, at + '.do')
      return {
        tree: { for_each: source.tree, as: name, do: body.tree },
        *run(ctx) {
          const items = source(ctx)
          if (!Array.isArray(items)) fail('TYPE', at, 'ожидалась коллекция')
          const itemCost = 1 + Object.keys(ctx.vars).length
          for (const item of items) {
            ctx.spend(at, itemCost)
            yield* body.run({ ...ctx, vars: { ...ctx.vars, [name]: item } })
          }
        },
      }
    }
    const command = simple(node, env, state, at)
    return {
      tree: node,
      *run(ctx) {
        yield command(ctx)
      },
    }
  })
  return {
    tree: steps.map((s) => s.tree),
    *run(ctx) {
      for (const step of steps) {
        ctx.spend(path)
        yield* step.run(ctx)
      }
    },
  }
}

export function compileBlock(list, { env, state, path, tree = false }) {
  const plan = block(tree ? list : parseEffectTree(list, path), env, state, path)
  return Object.assign(plan.run, { category: 'effect', tree: plan.tree, path })
}
