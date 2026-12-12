import { readFileSync } from 'node:fs'
import { compileProject } from '../src/index.js'

const project = JSON.parse(readFileSync(new URL('./links.json', import.meta.url), 'utf8'))
const engine = compileProject(project)
const show = (label) => console.log(label, engine.get('карта', 'уровень'))

show('Исходное значение')
engine.set('а', 'опыт', 6)
show('После изменения опыта')
engine.set('карта', 'owner', 'б')
show('После передачи пропуска')
console.log('Читаемые поля', engine.describe('карта', 'уровень').inputs)
engine.apply('б', 'Удвоение')
engine.apply('б', 'Бонус')
show('Оба бонуса, сначала (7 + 3), затем × 2')
console.log('Журнал', engine.run('б', 'Работа.Показать').log)
project.functions.рейтинг.calc = 'мастер.опыт * 2'
console.log('Пересобраны только', engine.reload(project).compiled)
show('После правки формулы')
engine.remove('б')
show('Пропуск без владельца')
