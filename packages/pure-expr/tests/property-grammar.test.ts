import { describe, expect, test } from 'vitest'

import {
  compile,
  evaluate,
  JSParseError,
  parseBindingPattern,
  parseExpression,
  scanExpression,
} from '../src/index.js'

describe('property names and literal syntax', () => {
  test.each(['true', 'false', 'null', 'undefined', 'class', 'new', 'typeof', 'in'])(
    'accepts %s as an IdentifierName',
    (name) => {
      const o = { [name]: 42 }
      expect(evaluate('o.' + name, { o })).toBe(42)
      expect(compile('o?.' + name).evaluate({ o })).toBe(42)
      expect(evaluate('(({' + name + ': x})=>x)(o)', { o })).toBe(42)
      expect(parseExpression('({' + name + ':1})')).toMatchObject({
        properties: [{ key: { type: 'Identifier', name } }],
      })
    },
  )

  test('requires commas after object spread and permits trailing commas', () => {
    expect(() => parseExpression('({...x y:2})')).toThrow(JSParseError)
    expect(() => parseExpression('({...x ...y})')).toThrow(JSParseError)
    expect(evaluate('({...x, y:2, ...z,})', { x: { a: 1 }, z: { b: 3 } })).toEqual({
      a: 1,
      y: 2,
      b: 3,
    })
    expect(evaluate('({undefined})')).toEqual({ undefined })
  })

  test.each(['+', '/abc/', '`key`', '[a,b]'])(
    'rejects invalid literal and binding key %s',
    (key) => {
      const source = '{' + key + ': v}'
      expect(() => parseExpression(source)).toThrow(JSParseError)
      expect(() => parseBindingPattern(source)).toThrow(JSParseError)
    },
  )

  test('allows a parenthesized sequence for a computed key', () => {
    expect(evaluate('({[(1,2)]: 3})')).toEqual({ 2: 3 })
    expect(evaluate('(({[(1,2)]: x}) => x)(o)', { o: { 2: 3 } })).toBe(3)
  })

  test.each([
    String.raw`"\xZZ"`,
    String.raw`'\n\uZZZZ'`,
    String.raw`"\u{110000}"`,
    String.raw`'\8'`,
  ])('rejects invalid string escapes in %s', (literal) => {
    expect(() => parseExpression(literal)).toThrow('Invalid escape sequence')
    expect(() => compile('({' + literal + ': x})')).toThrow(JSParseError)
    expect(() => parseBindingPattern('{' + literal + ': x}')).toThrow(JSParseError)
    expect(() => scanExpression('x + ' + literal, { incomplete: 'rollback' })).toThrow(
      expect.objectContaining({ start: 4, end: 4 + literal.length }),
    )
  })
})
