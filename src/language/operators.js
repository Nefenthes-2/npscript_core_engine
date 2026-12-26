import { fail } from './errors.js'
import { limits } from './limits.js'

export const math = {
  '+': [2, Infinity, (...args) => args.reduce((a, b) => a + b)],
  '-': [1, 2, (a, b) => (b === undefined ? -a : a - b)],
  '*': [2, Infinity, (...args) => args.reduce((a, b) => a * b)],
  '/': [2, 2, (a, b) => a / b],
  '%': [2, 2, (a, b) => a % b],
  '<': [2, 2, (a, b) => a < b],
  '<=': [2, 2, (a, b) => a <= b],
  '>': [2, 2, (a, b) => a > b],
  '>=': [2, 2, (a, b) => a >= b],
  min: [1, Infinity, Math.min],
  max: [1, Infinity, Math.max],
  abs: [1, 1, Math.abs],
  floor: [1, 1, Math.floor],
  ceil: [1, 1, Math.ceil],
  round: [1, 1, Math.round],
  trunc: [1, 1, Math.trunc],
  clamp: [3, 3, (x, lo, hi) => Math.min(hi, Math.max(lo, x))],
}

export const selectors = ['map', 'filter', 'sum', 'count', 'any', 'all', 'min_by', 'max_by', 'sort_by']
export const operators = Object.freeze([
  ...Object.keys(math),
  '==',
  '!=',
  'and',
  'or',
  'not',
  'if',
  'get',
  'has',
  'roll',
  ...selectors,
])

export function arity(args, min, max, path) {
  if (Array.isArray(args) && args.length > limits.tokens) fail('LIMIT', path, 'слишком много аргументов')
  if (!Array.isArray(args) || args.length < min || args.length > max) {
    const expected = min === max ? min : max === Infinity ? 'от ' + min : min + '–' + max
    fail('ARITY', path, 'ожидалось аргументов ' + expected)
  }
}

export function asBool(value, path) {
  if (typeof value !== 'boolean') fail('TYPE', path, 'условие должно вернуть Boolean')
  return value
}
export function asNumber(value, path) {
  if (!Number.isFinite(value)) fail('TYPE', path, 'ожидалось конечное число')
  return value
}

export function dice(notation, path) {
  const match = typeof notation === 'string' && /^(\d*)[dD](\d+)([+-]\d+)?$/.exec(notation)
  if (!match) fail('DICE', path, 'ожидалась запись вроде 2d6+1')
  const count = Number(match[1] || 1),
    sides = Number(match[2]),
    bonus = Number(match[3] || 0)
  if (count < 1 || count > 100 || sides < 1 || !Number.isSafeInteger(sides) || !Number.isSafeInteger(bonus)) {
    fail('DICE', path, 'нужно от 1 до 100 кубиков с целым положительным числом граней')
  }
  return { count, sides, bonus }
}
