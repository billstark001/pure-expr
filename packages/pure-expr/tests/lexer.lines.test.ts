import { describe, expect, test } from 'vitest'

import {
  allowAllCalls,
  compile,
  cookTemplate,
  evaluate,
  JSLexer,
  JSLexError,
  parseExpression,
} from '../src/index.js'

describe('ECMAScript whitespace and line terminators', () => {
  test('skips Unicode space separators and the BOM between tokens', () => {
    const spaces =
      '\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000\ufeff'
    for (const space of spaces) {
      expect(evaluate(space + '1' + space + '+ 2')).toBe(3)
    }
    for (const other of ['\u0085', '\u180e', '\u200b']) {
      expect(() => evaluate('1' + other + '+ 2')).toThrow(JSLexError)
    }
  })

  test.each(['\u2028', '\u2029'])('handles %j according to its lexical context', (separator) => {
    const text = 'a' + separator + 'b'
    expect(evaluate('"' + text + '"')).toBe(text)
    expect(evaluate("'" + text + "'")).toBe(text)
    expect(evaluate('`' + text + '`')).toBe(text)
    expect(evaluate('1 // comment' + separator + '+ 2')).toBe(3)
    expect(() => evaluate('/' + text + '/')).toThrow('Unterminated regex literal')
    expect(() => parseExpression('x' + separator + '=> x')).toThrow()
  })

  test.each(['\r', '\n', '\r\n'])('rejects physical %j inside quoted strings', (lineBreak) => {
    expect(() => evaluate('"a' + lineBreak + 'b"')).toThrow('Unterminated string literal')
  })

  test.each(['\r', '\n', '\r\n', '\u2028', '\u2029'])(
    'consumes escaped %j as a line continuation',
    (lineBreak) => {
      const content = 'a\\' + lineBreak + 'b'
      expect(evaluate('"' + content + '"')).toBe('ab')
      expect(evaluate('`' + content + '`')).toBe('ab')
    },
  )
})

describe('template line normalization', () => {
  test('preserves lexer spelling and offsets while normalizing AST values', () => {
    const source = '`a\r\n${x}b\r`'
    const [token] = new JSLexer(source, { raw: true }).tokenize()
    expect(token.raw).toBe(source)
    expect(token.value).toBe(source)
    expect(token.tmpl?.quasis).toEqual([
      { raw: 'a\r\n', cooked: 'a\n' },
      { raw: 'b\r', cooked: 'b\n' },
    ])
    expect(token.tmpl?.quasiRanges).toEqual([
      { start: 1, end: 4 },
      { start: 8, end: 10 },
    ])
    expect(token.tmpl?.exprTokens[0][0]).toMatchObject({ value: 'x', start: 6, end: 7 })
    expect(parseExpression(source, { locations: true })).toMatchObject({
      quasis: [
        {
          value: { raw: 'a\n', cooked: 'a\n' },
          loc: { start: { line: 1, column: 1 }, end: { line: 2, column: 0 } },
        },
        {
          value: { raw: 'b\n', cooked: 'b\n' },
          loc: { start: { line: 2, column: 4 }, end: { line: 3, column: 0 } },
        },
      ],
    })
    expect(evaluate(source, { x: 'x' })).toBe('a\nxb\n')
  })

  test('normalizes physical CR and CRLF before applying escapes to cooked text', () => {
    const tag = (strings: TemplateStringsArray) => [strings[0], strings.raw[0]]
    const options = { isCallableAllowed: allowAllCalls }
    const content = 'a\r\nb\rc\\\r\nd\\r\\u000d'
    const source = 'tag`' + content + '`'
    const expected = ['a\nb\ncd\r\r', 'a\nb\nc\\\nd\\r\\u000d']
    expect(cookTemplate(content)).toBe(expected[0])
    expect(evaluate(source, { tag }, options)).toEqual(expected)
    expect(compile(source, options).evaluate({ tag })).toEqual(expected)
    expect(evaluate('tag`a\r\n\\xGG`', { tag }, options)).toEqual([undefined, 'a\n\\xGG'])
  })
})
