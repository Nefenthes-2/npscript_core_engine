import { compilation, compileValue } from '../language/expression.js'
import { compileBlock } from '../language/effects.js'
import { bare, collection, element } from '../language/types.js'
import { fail, fields } from '../language/errors.js'

// Кеш принадлежит одному проекту. Сравнение идёт только с последней удачной сборкой.
// Код захватывает индексы полей, а новые реализации функций получает через контекст.
export class Units {
  constructor(model, previous) {
    this.model = model
    this.previous = previous?.model.valuesKey === model.valuesKey ? previous.units : null
    this.index = new Map()
    this.report = { compiled: [], reused: [], folded: 0 }
  }

  build(category, source, env, path, expected) {
    const key = JSON.stringify([category, source, [...env], expected])
    const old = this.previous?.get(path)
    if (
      old &&
      old.key === key &&
      old.layouts.every(([name, layout]) => this.model.types.get(name)?.layout === layout) &&
      old.signatures.every(([name, signature]) => this.model.functions.get(name)?.signature === signature)
    ) {
      this.index.set(path, old)
      this.report.reused.push(path)
      return old.fn
    }
    // Оболочка различает строковый литерал дерева и текст программы, включая let.
    const tree = source != null && typeof source === 'object' && Object.hasOwn(source, 'category')
    if (tree) {
      fields(source, ['category', 'tree'], path)
      if (source.category !== category || !Object.hasOwn(source, 'tree')) {
        fail('CATEGORY', path, 'ожидалось дерево категории ' + category)
      }
    }
    const body = tree ? source.tree : source
    const state = compilation(this.model, { random: category === 'effect' })
    const fn =
      category === 'effect'
        ? compileBlock(body, { env, state, path, tree })
        : compileValue(body, { env, state, path, tree, predicate: category === 'predicate', expected })
    for (let t of env.values()) {
      while (collection(t)) t = element(t)
      if (this.model.types.has(bare(t))) state.touched.add(bare(t))
    }
    const layouts = [...state.touched].map((name) => [name, this.model.types.get(name).layout])
    const signatures = [...state.calls].map((name) => [name, this.model.functions.get(name).signature])
    fn.reads = [...state.reads]
    fn.calls = [...state.calls]
    this.index.set(path, { key, fn, layouts, signatures })
    this.report.compiled.push(path)
    this.report.folded += state.folded
    return fn
  }
}
