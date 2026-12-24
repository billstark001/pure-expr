import { describe, expect, test } from 'vitest'

import { validateSyntaxBudget } from '../src/embedded.js'
import {
  JSExpressionParser,
  JSLexError,
  JSParseError,
  JSParseLimitError,
  type JSParserOptions,
  parseBindingPattern,
  parseExpression,
  parseIterationClause,
  scanBindingPattern,
  scanExpression,
  tokenizeExpression,
} from '../src/index.js'

function parser(source: string, options: JSParserOptions) {
  return new JSExpressionParser(tokenizeExpression(source), options, source)
}

describe('syntax budgets', () => {
  test('distinguishes limit failures from invalid syntax without matching messages', () => {
    const options = { maxSourceLength: 1 }
    for (const run of [
      () => tokenizeExpression('xy', options),
      () => parseExpression('xy', options),
      () => parseBindingPattern('xy', options),
      () => scanExpression('xy', options),
      () => scanBindingPattern('xy', options),
    ]) {
      expect(run).toThrow(JSParseError)
      expect(run).toThrow(JSParseLimitError)
      expect(run).toThrow(expect.objectContaining({ label: 'source length', maximum: 1 }))
    }
    expect(() => parseExpression('a.b', { maxAstDepth: 1 })).toThrow(JSParseLimitError)
    expect(() => parseExpression('x + * y')).toThrow(JSParseError)
    expect(() => parseExpression('x + * y')).not.toThrow(JSParseLimitError)
  })

  test.each([
    ['({ x: 1 })', 4, 3],
    ['({ x })', 4, 3],
    ['({ ...o })', 3, 3],
    ['[...o]', 3, 3],
    ['`text`', 2, 2],
    ['tag`a${x}b`', 6, 3],
    ['({ x }) => x', 6, 4],
    ['a?.b.c', 6, 4],
    ['(((x)))', 1, 1],
    ['[,]', 1, 1],
  ] as const)('counts nodes and depth for %s', (source, count, depth) => {
    const ast = parseExpression(source, { maxAstNodes: count, maxAstDepth: depth, locations: true })
    expect(() => parseExpression(source, { maxAstNodes: count - 1 })).toThrow(
      'maximum AST node count',
    )
    expect(() => parseExpression(source, { maxAstDepth: depth - 1 })).toThrow('maximum AST depth')
    expect(() => validateSyntaxBudget(ast, { maxAstNodes: count - 1 }, 'expression')).toThrow(
      JSParseError,
    )
  })

  test('counts static keys in binding patterns at every entry point', () => {
    const source = '{x: y}'
    const options = { maxAstNodes: 3 }
    expect(() => parseBindingPattern(source, options)).toThrow('maximum AST node count')
    expect(() => scanBindingPattern(source, options)).toThrow('maximum AST node count')
    expect(() => parser(source, options).parseBindingPattern()).toThrow('maximum AST node count')
    expect(() => parser(source, options).parseBindingPrefix()).toThrow('maximum AST node count')
    expect(() => parseIterationClause(source + ' of rows', options)).toThrow(
      'maximum AST node count',
    )
    expect(() => parseIterationClause('x of {y: 1}', options)).toThrow('maximum AST node count')
    expect(parseBindingPattern(source, { maxAstNodes: 4, maxAstDepth: 3 }).type).toBe(
      'ObjectPattern',
    )
  })

  test.each([
    ['[1,2]', { maxArrayElements: 1 }, 'array element'],
    ['[,,]', { maxArrayElements: 1 }, 'array element'],
    ['{a,b}', { maxObjectProperties: 1 }, 'object property'],
    ['f(x,y)', { maxCallArguments: 1 }, 'call argument'],
    ['`a${x}b${y}`', { maxTemplateExpressions: 1 }, 'template expression'],
    ['`a${x+y}`', { maxAstNodes: 5 }, 'AST node'],
    ['x.y', { maxSourceLength: 2 }, 'source length'],
  ] as const)('checks complete and prefix parsers for %s', (source, options, label) => {
    expect(() => parser(source, options).parse()).toThrow('maximum ' + label)
    expect(() => parser(source, options).parsePrefix()).toThrow('maximum ' + label)
    expect(() => scanExpression(source, options)).toThrow('maximum ' + label)
  })

  test('checks source length relative to the token span in an embedded expression', () => {
    const source = 'host text: x + 1, more text'
    const result = scanExpression(source, {
      start: 11,
      profile: 'interpolation',
      maxSourceLength: 5,
    })
    expect(result.end).toBe(16)
  })

  test('rejects excessive nodes before recursive validation and finalization', () => {
    expect(() => parseExpression('x => arguments.a.b.c', { maxAstDepth: 2 })).toThrow(
      'maximum AST depth',
    )
    expect(() => parseExpression('x,y,z,', { maxAstNodes: 2 })).toThrow('maximum AST node count')
    expect(() => parseExpression('[a,b +', { maxArrayElements: 1 })).toThrow(
      'maximum array element count',
    )
  })

  test('rollback charges only the retained prefix', () => {
    const options = {
      incomplete: 'rollback',
      maxAstNodes: 1,
      maxAstDepth: 1,
      maxCallArguments: 0,
    } as const
    expect(scanExpression('x(a,b,', options).end).toBe(1)
    expect(scanExpression('x(`a${b+c}`,', options).end).toBe(1)
    expect(scanBindingPattern('x = a +', options).end).toBe(1)
    expect(() => scanExpression('x(a,b)', options)).toThrow(JSParseError)
  })

  test('bounds recursive syntax independently of ESTree depth', () => {
    const nested = (open: string, close: string) => open.repeat(300) + 'x' + close.repeat(300)
    expect(() => parseExpression(nested('(', ')'))).toThrow('maximum syntax nesting')
    expect(() => parseBindingPattern(nested('[', ']'))).toThrow('maximum syntax nesting')
    expect(() => parseExpression(nested('[', ']'), { maxAstDepth: 5 })).toThrow('maximum AST depth')
    expect(() => parseExpression(nested('`${', '}`'))).toThrow(JSLexError)
    expect(() => parseExpression('x' + '.y'.repeat(1100))).toThrow('maximum AST depth')
  })
})
