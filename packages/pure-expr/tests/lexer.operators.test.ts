import { describe, expect, test } from 'vitest'

import { compile, evaluate, JSLexer, tokenizeExpression } from '../src/index.js'

describe('punctuator lookahead', () => {
  test('restricts the decimal lookahead to optional chaining', () => {
    expect(tokenizeExpression('null??0').map((t) => t.value)).toEqual(['null', '??', '0'])
    expect(evaluate('null??0')).toBe(0)
    expect(evaluate('x??=3', { x: null }, { writes: 'overlay' })).toBe(3)
    expect(evaluate('true?.3:0')).toBe(0.3)
    expect(evaluate('null?.x??.5')).toBe(0.5)
  })
})

describe('division and regular expression literals', () => {
  test.each([
    ['x++ / 2', 4],
    ['x-- / 2', 4],
    ['obj.of / 2', 3],
    ['obj?.typeof / 2', 5],
    ['obj.in /* comment */ / 2', 6],
    ['of / 2', 7],
    ['8 |> % / 2', 4],
    ['8 |> 18 % % / 2', 1],
    ['8 |> % % % / 2', 0],
  ] as const)('recognizes division in %s', (source, expected) => {
    const context = { x: 8, obj: { of: 6, typeof: 10, in: 12 }, of: 14 }
    const options = { writes: 'overlay' } as const
    expect(evaluate(source, context, options)).toBe(expected)
    expect(compile(source, options).evaluate(context)).toBe(expected)
  })

  test.each([
    'typeof /x/',
    'void /x/',
    'x instanceof /x/',
    'x in /x/',
    'item of /x/',
    'x % /x/',
    'x++ % /x/',
    '8 |> % % /x/',
    'x / /x/',
  ])('recognizes the regex operand in %s', (source) => {
    const last = tokenizeExpression(source).at(-1)
    expect(last).toMatchObject({ kind: 'regex', value: '/x/' })
  })

  test('preserves slash context across incremental reads and nested templates', () => {
    const lexer = new JSLexer('x++ / 2')
    expect(lexer.nextToken()?.value).toBe('x')
    expect(lexer.nextToken()?.value).toBe('++')
    expect(lexer.tokenize().map((token) => token.value)).toEqual(['/', '2'])
    const template = '`${x++ / 2}:${`${obj.of / 2}:${typeof /x/}`}`'
    expect(evaluate(template, { x: 8, obj: { of: 6 } }, { writes: 'overlay' })).toBe('4:3:object')
  })
})
