import { compilation, compileValue } from '../language/expression.js'
import { compileBlock } from '../language/effects.js'
import { bare, collection, element } from '../language/types.js'
import { fail, fields } from '../language/errors.js'
import { inputCounter, limits } from '../language/limits.js'

// Кеш принадлежит одному проекту. Сравнение идёт только с последней удачной сборкой.
// Код захватывает индексы полей, а новые реализации функций получает через контекст.
export class Units {
  constructor(model, previous) {
    this.model = model
    this.previous = previous?.model.valuesKey === model.valuesKey ? previous.units : null
    this.index = new Map()
    this.countTree = inputCounter()
    this.keySize = 0
    this.report = { compiled: [], reused: [], folded: 0 }
  }

  // В диагностике указываем объявление, а в индексе сохраняем путь потомка из API 0.1.0.
  scope(declared, effective) {
    if (declared === effective) return this
    return {
      model: this.model,
      build: (category, source, env, path, expected) =>
        this.build(category, source, env, path, expected, effective + path.slice(declared.length)),
    }
  }

  build(category, source, env, path, expected, indexPath = path) {
    const key = JSON.stringify([category, source, [...env], expected])
    this.keySize += key.length
    if (this.keySize > limits.characters * 2) fail('LIMIT', path, 'слишком большой объём кода')
    const old = this.previous?.get(indexPath)
    if (
      old &&
      old.fn.path === path &&
      old.key === key &&
      old.layouts.every(([name, layout]) => this.model.types.get(name)?.layout === layout) &&
      old.signatures.every(([name, signature]) => this.model.functions.get(name)?.signature === signature)
    ) {
      this.countTree(old.fn.tree, path)
      this.index.set(indexPath, old)
      this.report.reused.push(indexPath)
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
    this.countTree(fn.tree, path)
    for (let t of env.values()) {
      while (collection(t)) t = element(t)
      if (this.model.types.has(bare(t))) state.touched.add(bare(t))
    }
    const layouts = [...state.touched].map((name) => [name, this.model.types.get(name).layout])
    const signatures = [...state.calls].map((name) => [name, this.model.functions.get(name).signature])
    fn.reads = [...state.reads]
    fn.calls = [...state.calls]
    this.index.set(indexPath, { key, fn, layouts, signatures, source })
    this.report.compiled.push(indexPath)
    this.report.folded += state.folded
    return fn
  }
}
