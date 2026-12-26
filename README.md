# NP Script

**English** · [Русский](README.ru.md)

NP Script is a language for writing tabletop RPG rules in JSON. The headless Node.js engine checks the rules, tracks which fields each formula reads, and recalculates affected values when the data changes. You define the entities, stats, and actions for your own system.

## Quick start

Use **Node.js 20 or later**. No packages to install. Run these commands from the project root.

```sh
node examples/run.js
node bin/check.js examples/links.json
node --test
```

The first command runs the [workshop demo](examples/run.js). The second validates its [rules and initial data](examples/links.json). The third runs the test suite.

In the demo, a pass grants its owner an action. Its level depends on the owner's experience. Watch the level change through **20 → 22 → 24 → 50 → 40 → 0**. The first owner gains experience and transfers the pass to another crafter, who receives two bonuses. Editing the formula brings the level down to 40. Removing the owner leaves the pass at 0. The demo prints its messages in Russian.

## Barfight

Open [barfight.npscript](examples/barfight.npscript) to edit the rules. The file is strict JSON. The [terminal runner](examples/barfight.js) plays a short encounter between a human, a goblin, and a bartender.

```sh
node bin/check.js examples/barfight.npscript
node examples/barfight.js
node examples/barfight.js --play
```

The replay uses seed 175. Both the human and the goblin finish the exchange at 10 HP. In `--play` mode you control all three characters and rolls vary. Try `walk 2 2`, `walk 2 3`, `punch goblin`, `end`, then `bite human`. Enter one command per line. Use `quit` to exit.

Each walk moves one square, including diagonals. Coordinates start at `(0,0)` in the top left. In `entities.pub.fields.tiles`, 0 blocks movement, 1 is floor and 2 is a puddle costing 2 AP. Each turn starts with 4 AP. A melee attack costs 2 AP.

The [VS Code extension](editors/vscode/package.json) highlights `.npscript` files. To build it locally, run `vsce package --no-dependencies --skip-license --allow-missing-repository` in `editors/vscode` with the VS Code packaging tool installed. Install the resulting VSIX using **Extensions → Install from VSIX…**.

## Write a rule

A training session costs one energy point and adds one experience point. The engine recalculates the rating automatically. Save the example as `training.mjs` in the project root and run `node training.mjs`.

```js
import { compileProject } from './src/index.js'

const engine = compileProject({
  types: {
    Crafter: {
      fields: {
        experience: 5,
        energy: 1,
        rating: { calc: '10 + self.experience * 2' },
      },
      actions: {
        Train: {
          when: 'self.energy > 0',
          do: ['self.energy -= 1', 'self.experience += 1'],
        },
      },
    },
  },
  entities: { sam: { type: 'Crafter' } },
})

console.log(engine.get('sam', 'rating'))       // 20
engine.run('sam', 'Train')
console.log(engine.get('sam', 'rating'))       // 22
console.log(engine.check('sam', 'Train').ok)   // false
```

| Key | Category | What it does here |
|---|---|---|
| `calc` | Expression | Calculates the rating from experience. |
| `when` | Predicate | Allows training while the crafter has energy. |
| `do` | Effect | Spends energy and increases experience in order. |

`self` refers to the entity running the rule, here `sam`. You choose names like `experience` and `Train`. If a step fails, the engine rolls back the entire action.

## Integrating NP Maker and NP Engine

Inspect the rules before creating any entities. During play, look up the actions granted to the current pass owner.

```js
import { readFileSync } from 'node:fs'
import { compileProject, describeProject, formatLambda } from './src/index.js'

const project = JSON.parse(readFileSync('examples/links.json', 'utf8'))
const schema = describeProject(project)
console.log(schema.types.Пропуск.fields.owner.type) // Мастер?

const engine = compileProject(project)
console.log(engine.actions('а')[0].via) // { source: 'карта' }
const path = 'functions.рейтинг.calc'
const form = engine.lambda(path)
form.tree['+'][0] = 12
console.log(engine.source(path)) // 10 + мастер.опыт * 2
project.functions.рейтинг.calc = formatLambda(form)
engine.reload(project)
console.log(engine.get('карта', 'уровень')) // 22

const preview = engine.fork()
preview.set('карта', 'owner', 'б')
console.log(preview.get('карта', 'уровень')) // 26
console.log(engine.get('карта', 'owner'))   // а
```

Use [`engine.fork()`](docs/api.md#независимая-ветвь-партии) to preview a turn. It reuses the compiled rules and rebuilds an independent world from the current snapshot with the same limits and random generator state. You can try several commands and discard the branch if one fails. Changes, rolls and `reload` in the branch leave the original game untouched.

`engine.schema()` returns the same type description as `describeProject(project)`. Reading a tree leaves the author's original text intact. A failed reload keeps the last working build available. See the [editor contract](docs/editor.md) and [execution limits](docs/limits.md).

## Guides for rule authors

The detailed guides are currently in Russian.

1. [Your first rule](docs/start.md) — a complete JSON project and how to run it.
2. [Types and templates](docs/types.md) — numbers, strings, enums, structs, collections, bounds, and inheritance.
3. [Expression operators](docs/operators.md) — purpose, precedence, arguments, examples, and empty collections.
4. [Functions and lambdas](docs/functions.md) — reusable formulas, conditions, queries, and variable capture.
5. [Relations and reactive updates](docs/relations.md) — ownership, groups, replacing references, cycles, and deletion.
6. [Commands and actions](docs/effects.md) — assignment, parameters, costs, branches, loops, dice rolls, and rollback.
7. [Priorities, statuses, and grants](docs/priorities.md) — modifier order, duration, and temporary actions.
8. [Events and optional turns](docs/events.md) — event chains, repeat protection, and rounds.
9. [Troubleshooting](docs/diagnostics.md) — file validation, error paths, and detailed reports.

## Developer reference

- [API and snapshots](docs/api.md) — integration, state changes, action checks, and execution.
- [Compiler and tree format](docs/compiler.md) — field slots, closures, dependencies, incremental compilation, and editor integration.
- [Tests and scenario reviews](docs/testing.md) — reproducible checks and the rationale for each batch.
- [Limitations and roadmap](docs/roadmap.md) — permissions, aliases, and planned extensions.

NP Script is under development. The 0.1.0 examples work without migration. Rules in `.npscript` use strict JSON. The engine never executes JavaScript from a project. Input, computation and cascade limits are built in. Hosts should isolate untrusted projects and handle UI, networking and player permissions separately.
