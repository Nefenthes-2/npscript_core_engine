# NP Script в редакторе правил

## Что передать NP Project

Из `src/index.js` экспортируется `formatVersions`. У правил (`rules`), описания типов (`schema`), деревьев (`lambda`) и снимка (`snapshot`) свои версии. Сейчас у каждого формата номер 1. Хост может записать их в метаданные сборки. Номер формата независим от `project.version`, версии кампании и версии пакета. В файле `.npscript` остаётся строгий JSON. Примеры 0.1.0 `links.json` и `barfight.npscript` открываются без преобразования.

Путь в ядре начинается с раздела документа правил. Хост добавляет к нему путь файла и слой проекта. Точки внутри полной метки действия или имени плательщика — часть ключа. Например, `types.Пропуск.grants.Работа.Показать.do` означает `project.types.Пропуск.grants['Работа.Показать'].do`. Не разбивай весь путь на сегменты вслепую. Для чтения функции из сборки передай путь целиком в `engine.source(path)` или `engine.lambda(path)`.

## Что увидит NP Maker

`describeProject(project)` проверяет правила, имена, типы и статические циклы. Экземпляры не создаются. Можно строить формы ещё до заполнения ссылок. Проверки конкретных ID, зависимостей между экземплярами и текущих пределов выполняются при `compileProject`. Метод `engine.schema()` описывает ту же схему уже работающего мира. Оба вызова синхронные и возвращают независимые от движка данные JSON.

```js
import { readFileSync } from 'node:fs'
import { describeProject, compileProject } from './src/index.js'

const project = JSON.parse(readFileSync('examples/barfight.npscript', 'utf8'))
const { types } = describeProject(project)
const human = types.Human
console.log(human.extends)                        // Animate
console.log(human.fields.HP.paths.max)            // types.Animate.fields.HP.max
console.log(human.fields.STR.paths.default)       // types.Human.fields.STR
console.log(human.actions['Move.Walk'].params)    // { x: 'Number', y: 'Number' }
console.log(human.actions['Move.Walk'].declaredIn) // Animate

const engine = compileProject(project)
console.log(engine.describe('human', 'HP').max)   // 20
```

| Раздел | Содержимое |
|---|---|
| `schemaVersion`, `types` | Номер формата и словарь типов по именам |
| `enums`, `structs` | Варианты перечислений и словари полей структур. Внутренний тип события скрыт |
| `functions` | `params`, `returns`, `category`, путь объявления `path` и путь тела `body` |
| `types[T]` | `abstract`, `extends` (у корня `null`), `turnPriority`, `path`, `fields`, `actions`, `grants`, `grantTo`, `statuses` и `triggers` |
| `fields[name]` | Строка `type`, флаги `relation`, `computed`, `constant`, `writable`, `required`. Заданные автором `default`, `min`, `max`, `calc` сохраняют исходное представление |
| `actions[name]`, `grants[name]` | `params` сопоставляет имя строке типа. `do` и необязательный `when` содержат пути функций. `cost` сопоставляет имя плательщика пути формулы |
| `statuses[name]` | Числовой `priority`, `duration`, `maxStacks`, `reapply`, `handlers`, `triggers`, `grants` и массив `modifiers` с полем, приоритетом, операцией и путём |
| `triggers[name]` | Событие, приоритет, необязательное поле, пути условия и эффекта |

У полей, действий, триггеров и статусов `declaredIn` указывает имя типа, `path` — место правки. Унаследованные записи уже включены, снятые через `null` отсутствуют. При частичном переопределении поля `paths` хранит отдельные пути его параметров. Например, минимум может принадлежать родителю, а максимум — потомку. Встроенное краткое значение `"STR": 5` имеет путь `...fields.STR` без суффикса `.default`.

Типы нормализованы, включая `Мастер?`, `List<Мастер>` и `Map<String,Number>`. Ссылка `EntityRef<Мастер>` записывается в схеме как `Мастер`. В форме `required` означает необходимость задать начальное значение. Число с `max` может начать с максимума, коллекция — пустой. `writable` отражает возможность записи по правилам ядра. У вычисляемых полей и констант она отключена. Права участника проверяет хост.

## Текст и форма

Храни авторский документ отдельно от черновика формы. Пока автор не применил смену представления, запись с пробелами и кавычками остаётся нетронутой. При чтении `engine.source` возвращает исходник последней рабочей сборки. Для редактирования можно взять её `engine.lambda` или вызвать `parseLambda(category, source, path)` на черновике без экземпляров. Это синтаксический разбор. Имена функций и соответствие типов проверяй через `describeProject` либо `reload`.

```js
import { parseLambda, formatLambda, compileLambda } from './src/index.js'

const text = ' (2 + sum(self.team, x => x.rank)) * self.factor '
const form = parseLambda('expression', text)
form.tree['*'][0]['+'][0] = 3
const changed = formatLambda(form)
const edited = parseLambda('expression', changed)
const vars = { self: { team: [{ rank: 4 }], factor: 2 } }
console.log(compileLambda(edited)(vars)) // 14
```

Положение в документе определяет категорию. Для `calc`, предела или цены используй `expression`, для `when` — `predicate`, для `do` — `effect`. Можно вернуть `{category,tree}` непосредственно на место исходника. Внутри дерева строка всегда литерал. В исходнике `do` — массив команд, где `let`, `if` и `for_each` остаются блоками с вложенными командами.

`formatLambda` выдаёт каноническую запись, повторно разбирает её и сравнивает деревья. При невозможности точной записи, например у произвольного узла `{"+":[1,2,3]}` с тремя операндами, оставь форму в виде дерева. Код `FORMAT` сообщает об этом без изменения исходника. Для пользовательских функций проверяй результат в составе проекта. Отдельная `compileLambda` не знает проектных типов и имён.

В `engine.reload(candidate)` передавай копию проекта с применённой правкой. Обновляй рабочий документ только после успешной сборки. При ошибке черновик может остаться в NP Maker, а `engine.source`, `engine.schema` и сама партия остаются в последней рабочей версии. [Диагностика](diagnostics.md) показывает место ошибки, позицию в строке и цепочку зависимостей.

## Что передать NP Engine

Объявленные `grants` находятся в схеме источника. Для текущего исполнителя вызывай `engine.actions(id)`. В `via` возвращается `null`, `{source: id}` или `{status: name}`. После смены владельца, снятия статуса или удаления предмета перечитай действия. `engine.check` даёт предварительный ответ, `engine.run` повторяет проверку и применяет результат целиком. Сокращение срока статуса может оставить `changes` пустым. Для продолжения партии используй [снимок мира](api.md), включая остатки сроков и генератор.

[Проверки](testing.md) · [К содержанию](../README.ru.md)
